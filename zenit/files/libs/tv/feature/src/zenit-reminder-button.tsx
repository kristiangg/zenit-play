/**
 * Zenit Play: botón «🔔 Recordar» de la guía para un programa que aún no ha
 * empezado (apps/tv/src/zenit/zenit-reminders-tv.ts).
 */
import { useEffect, useState } from 'preact/hooks';
import type { Media } from '@iptvnator/tv/util';

interface Api {
    has(channel: Media, start: number): boolean;
    toggle(channel: Media, p: { title: string; start: number; end: number }): boolean;
}
const api = () => (window as unknown as { __zenitReminders?: Api }).__zenitReminders;

export function ZenitReminderButton({
    channel,
    program,
}: {
    channel?: Media;
    program?: { title: string; start: number; end: number };
}) {
    const reminders = api();
    const [, redraw] = useState(0);
    useEffect(() => {
        const on = () => redraw((n) => n + 1);
        window.addEventListener('zenit-reminders-changed', on);
        return () => window.removeEventListener('zenit-reminders-changed', on);
    }, []);
    if (!reminders || !channel || !program || program.start <= Date.now()) return null;
    const on = reminders.has(channel, program.start);
    return (
        <button
            data-focus="grid-reminder"
            aria-pressed={on}
            onClick={() =>
                reminders.toggle(channel, {
                    title: program.title,
                    start: program.start,
                    end: program.end,
                })
            }
        >
            {on ? '🔕 Quitar recordatorio' : '🔔 Recordar'}
        </button>
    );
}
