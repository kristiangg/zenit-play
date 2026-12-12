/**
 * Zenit Play (Mac y Windows): «Canal anterior», como en la tele.
 *
 * En TV en directo sale un botón «↩ Canal anterior · …» arriba a la derecha y
 * la tecla ⌫ (borrar) salta entre los dos últimos canales. Los dos últimos se
 * sacan de los vistos recientemente de la propia app (se apuntan al confirmar
 * que el canal se ve).
 */
import type { ApplicationRef } from '@angular/core';
import { Router } from '@angular/router';
import { buildXtreamNavigationTarget } from '@iptvnator/portal/shared/util';

interface RecentRow {
    xtream_id: number;
    type: string;
    title: string;
    poster_url?: string | null;
    viewed_at?: string | null;
}

const BTN = 'zenit-previous-btn';

const playlistId = () => {
    try {
        return localStorage.getItem('family.playlistId') ?? '';
    } catch {
        return '';
    }
};

const onLive = () => /\/xtreams\/[^/]+\/live(?:[/?#]|$)/.test(location.hash || location.pathname);

function time(value: string | null | undefined): number {
    if (!value) return 0;
    const sqlite = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value);
    const ms = Date.parse(sqlite ? value.replace(' ', 'T') + 'Z' : value);
    return Number.isFinite(ms) ? ms : 0;
}

/** El canal que se veía antes del actual (o nada). */
async function previousChannel(): Promise<RecentRow | undefined> {
    const api = (window as unknown as {
        electron?: { dbGetRecentItems?(id: string): Promise<RecentRow[]> };
    }).electron;
    const pid = playlistId();
    if (!pid || !api?.dbGetRecentItems) return undefined;
    const rows = ((await api.dbGetRecentItems(pid).catch(() => [])) ?? [])
        .filter((r) => r.type === 'live')
        .sort((a, b) => time(b.viewed_at) - time(a.viewed_at));
    const current = rows[0];
    return rows.find((r) => current && r.xtream_id !== current.xtream_id);
}

let last: RecentRow | undefined;

async function jump(router: Router): Promise<void> {
    const prev = last ?? (await previousChannel());
    if (!prev) return;
    const target = buildXtreamNavigationTarget({
        playlistId: playlistId(),
        type: 'live',
        itemId: prev.xtream_id,
        title: prev.title,
        imageUrl: prev.poster_url ?? null,
    });
    await router.navigate(target.link, {
        state: target.state,
        queryParamsHandling: 'preserve',
        onSameUrlNavigation: 'reload',
    });
    last = undefined;
    setTimeout(() => void refresh(), 1500);
}

let button: HTMLButtonElement | null = null;

async function refresh(): Promise<void> {
    if (!onLive()) {
        button?.classList.remove('on');
        return;
    }
    last = await previousChannel();
    if (!button) return;
    button.textContent = last ? `↩ Canal anterior · ${last.title}` : '';
    button.classList.toggle('on', !!last);
}

export function installPreviousChannelDesktop(appRef: ApplicationRef): void {
    if (!(window as Window & { electron?: unknown }).electron) return;
    const router = appRef.injector.get(Router);
    const style = document.createElement('style');
    style.textContent = `.${BTN}{position:fixed;top:12px;right:180px;z-index:900;display:none;max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:6px 14px;border-radius:999px;border:1px solid rgba(127,127,127,.4);background:rgba(20,16,40,.85);color:#fff;font:600 13px system-ui,-apple-system,Segoe UI,sans-serif;cursor:pointer}.${BTN}.on{display:block}.${BTN}:hover{border-color:#6d5dfc}`;
    document.head.append(style);
    button = document.createElement('button');
    button.className = BTN;
    button.title = 'Volver al canal anterior (tecla ⌫)';
    button.addEventListener('click', () => void jump(router));
    document.body.append(button);
    setInterval(() => void refresh(), 4000);
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Backspace' || event.ctrlKey || event.metaKey || event.altKey) return;
        const t = event.target as HTMLElement | null;
        if (t?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
        if (!onLive()) return;
        event.preventDefault();
        void jump(router);
    });
}
