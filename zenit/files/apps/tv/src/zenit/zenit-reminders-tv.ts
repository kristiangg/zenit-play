/**
 * Zenit Play (tele): recordatorios desde la guía de programación.
 * La guía (libs/tv/feature/src/zenit-reminder-button.tsx) llama aquí con
 * window.__zenitReminders. Al empezar, aviso con «Ver ahora» (OK) para cambiar.
 */
import type { Media } from '@iptvnator/tv/util';
import {
    hasReminder,
    installReminders,
    reminderId,
    reminderSetText,
    reminderText,
    toggleReminder,
    type Reminder,
} from '../../../web/src/zenit-reminders';
import { button, dialog, line } from './zenit-downloads';

const open = (item: Media) =>
    (window as unknown as { __zenitTv?: { open?: (m: Media) => void } }).__zenitTv?.open?.(item);

function osd(text: string): void {
    window.dispatchEvent(new CustomEvent('zenit-osd', { detail: text }));
    const el = document.createElement('div');
    el.className = 'zenit-sports-toast';
    el.setAttribute('role', 'status');
    el.textContent = text;
    // Fuera de pantalla completa no hay OSD: se enseña abajo.
    if (!document.querySelector('.native-player.fullscreen')) {
        document.body.append(el);
        setTimeout(() => el.remove(), 4000);
    }
}

function notify(r: Reminder): void {
    const { body, close } = dialog('🔔 Recordatorio');
    body.append(line(reminderText(r), ''));
    const row = document.createElement('div');
    row.className = 'zenit-update-actions';
    const watch = button('▶ Ver ahora', () => {
        close();
        if (r.extra) open(r.extra as Media);
    });
    row.append(watch, button('Cerrar', close));
    body.append(row);
    watch.focus();
    // Si nadie lo mira, se quita solo a los 2 minutos.
    setTimeout(() => body.isConnected && close(), 2 * 60 * 1000);
}

export function installRemindersTv(): void {
    installReminders(notify);
    (window as unknown as { __zenitReminders?: unknown }).__zenitReminders = {
        has: (channel: Media, start: number) => hasReminder(reminderId(channel.title, start)),
        toggle: (channel: Media, p: { title: string; start: number; end: number }) => {
            if (p.start <= Date.now()) return false;
            const on = toggleReminder({
                title: p.title,
                channelTitle: channel.title,
                channelKey: `live:${channel.providerId}`,
                start: p.start,
                end: p.end,
                extra: channel,
            });
            osd(on ? `🔔 ${reminderSetText(p)}` : 'Recordatorio quitado');
            return on;
        },
    };
}

/** Avisos del administrador: un cuadro con «Entendido». */
export function installNoticesTv(): void {
    void import('../../../web/src/zenit-notices').then(({ installNotices }) =>
        installNotices((n, done) => {
            const { body, close } = dialog('📢 Aviso');
            body.append(line(n.text, ''));
            const row = document.createElement('div');
            row.className = 'zenit-update-actions';
            const ok = button('Entendido', () => {
                close();
                done();
            });
            row.append(ok);
            body.append(row);
            ok.focus();
        })
    );
}
