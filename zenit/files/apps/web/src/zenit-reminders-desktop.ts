/**
 * Zenit Play (Mac y Windows): recordatorios desde la guía (🔔 en los programas
 * que aún no han empezado). Al empezar sale un aviso con «Ver ahora», que abre
 * el canal en TV en directo.
 */
import type { ApplicationRef } from '@angular/core';
import { Router } from '@angular/router';
import { buildXtreamNavigationTarget } from '@iptvnator/portal/shared/util';
import {
    hasReminder,
    installReminders,
    reminderId,
    reminderSetText,
    reminderText,
    toggleReminder,
    type Reminder,
} from './zenit-reminders';
import { kidsOnDesktop } from './zenit-kids-desktop';
import { openSportsEvent } from './zenit-sports-desktop';
import type { SportsEvent } from './zenit-sports';

interface ContentRow {
    xtream_id: number;
    title: string;
    poster_url?: string | null;
}

const playlistId = () => {
    try {
        return localStorage.getItem('family.playlistId') ?? '';
    } catch {
        return '';
    }
};

async function findChannel(title: string): Promise<ContentRow | undefined> {
    const api = (
        window as unknown as {
            electron?: {
                dbGetContent?(id: string, type: string): Promise<ContentRow[]>;
            };
        }
    ).electron;
    const pid = playlistId();
    if (!pid || !api?.dbGetContent) return undefined;
    const rows = (await api.dbGetContent(pid, 'live').catch(() => [])) ?? [];
    const want = title.trim().toLowerCase();
    return rows.find((r) => String(r.title).trim().toLowerCase() === want);
}

function toast(
    html: string,
    actions: [string, () => void][] = [],
    ms = 4000
): void {
    const el = document.createElement('div');
    el.className = 'zenit-reminder-toast';
    el.innerHTML = `<div>${html}</div>`;
    const close = () => el.remove();
    if (actions.length) {
        const row = document.createElement('div');
        for (const [text, run] of actions) {
            const b = document.createElement('button');
            b.textContent = text;
            b.addEventListener('click', () => {
                close();
                run();
            });
            row.append(b);
        }
        el.append(row);
    }
    document.body.append(el);
    setTimeout(close, ms);
}

const esc = (t: string) =>
    t.replace(
        /[&<>"']/g,
        (c) =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;',
            })[c]!
    );

export function installRemindersDesktop(appRef: ApplicationRef): void {
    if (!(window as Window & { electron?: unknown }).electron) return;
    const router = appRef.injector.get(Router);
    const style = document.createElement('style');
    style.textContent = `.zenit-reminder-toast{position:fixed;right:24px;bottom:24px;z-index:10002;max-width:380px;display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:12px;background:rgba(20,16,40,.95);color:#fff;font:14px system-ui,-apple-system,Segoe UI,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.45)}.zenit-reminder-toast div:last-child{display:flex;gap:8px;justify-content:flex-end}.zenit-reminder-toast button{padding:6px 14px;border-radius:8px;border:1px solid #6d5dfc;background:#6d5dfc;color:#fff;font:inherit;cursor:pointer}.zenit-reminder-toast button+button{background:transparent;border-color:#555}.zenit-notice-modal{position:fixed;inset:0;z-index:10003;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}.zenit-notice-modal>div{background:#1b1d26;color:#eee;border-radius:14px;padding:22px;width:min(460px,90vw);font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}.zenit-notice-modal h3{margin:0 0 10px;font-size:18px}.zenit-notice-modal p{white-space:pre-wrap;margin:0 0 16px}.zenit-notice-modal button{float:right;padding:8px 18px;border-radius:8px;border:0;background:#6d5dfc;color:#fff;font:inherit;cursor:pointer}`;
    document.head.append(style);

    const watch = async (r: Reminder) => {
        // Partido de «Mis equipos»: como desde Deportes hoy.
        if (r.event) return openSportsEvent(r.event as SportsEvent);
        const extra = (r.extra ?? {}) as {
            xtreamId?: number;
            poster?: string | null;
        };
        // Puesto en otro aparato: la clave "live:<id>" es la misma en todos.
        const fromKey = /^live:(\d+)$/.exec(r.channelKey ?? '')?.[1];
        const id =
            extra.xtreamId ??
            (fromKey
                ? Number(fromKey)
                : (await findChannel(r.channelTitle))?.xtream_id);
        if (!id) return;
        const target = buildXtreamNavigationTarget({
            playlistId: playlistId(),
            type: 'live',
            itemId: id,
            title: r.channelTitle,
            imageUrl: extra.poster ?? null,
        });
        await router.navigate(target.link, {
            state: target.state,
            onSameUrlNavigation: 'reload',
        });
    };

    installReminders((r) =>
        // En modo peques no salen los partidos de «Mis equipos».
        r.team && kidsOnDesktop()
            ? undefined
            : toast(
                  `🔔 ${esc(reminderText(r))}`,
                  [
                      ['▶ Ver ahora', () => void watch(r)],
                      ['Cerrar', () => undefined],
                  ],
                  2 * 60 * 1000
              )
    );

    // Avisos del administrador (del panel).
    void import('./zenit-notices').then(({ installNotices }) =>
        installNotices((n, done) => {
            const back = document.createElement('div');
            back.className = 'zenit-notice-modal';
            back.innerHTML = `<div><h3>📢 Aviso</h3><p></p><button>Entendido</button></div>`;
            back.querySelector('p')!.textContent = n.text;
            back.querySelector('button')!.addEventListener('click', () => {
                back.remove();
                done();
            });
            document.body.append(back);
        })
    );

    (window as unknown as { __zenitReminders?: unknown }).__zenitReminders = {
        has: (channel: string, start: number) =>
            hasReminder(reminderId(channel, start)),
        toggle: async (
            channel: string,
            p: { title: string; start: number; end: number }
        ) => {
            if (p.start <= Date.now()) return false;
            const row = await findChannel(channel);
            const on = toggleReminder({
                title: p.title,
                channelTitle: channel,
                channelKey: row ? `live:${row.xtream_id}` : undefined,
                start: p.start,
                end: p.end,
                extra: row
                    ? { xtreamId: row.xtream_id, poster: row.poster_url }
                    : undefined,
            });
            toast(
                esc(on ? `🔔 ${reminderSetText(p)}` : 'Recordatorio quitado')
            );
            return on;
        },
    };
}
