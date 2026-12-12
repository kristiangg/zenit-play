/**
 * Zenit Play: recordatorios desde la guía de programación (tele, Mac y Windows).
 *
 * Desde la guía se marca un programa que aún no ha empezado. Cuando va a
 * empezar (1 minuto antes) sale un aviso con «Ver ahora», que pone el canal.
 * Se guardan en cada aparato (solo avisan con la app abierta).
 */
export interface Reminder {
    id: string;
    title: string;
    channelTitle: string;
    /** "live:<id>" del canal (la misma clave en la tele y en el escritorio). */
    channelKey?: string;
    start: number;
    end: number;
    /** Lo que necesita cada app para poner el canal (p. ej. el Media de la tele). */
    extra?: unknown;
}

const user = (): string => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const key = () => `zenit.reminders:${user()}`;
const EARLY = 60 * 1000;

export const reminderId = (channelTitle: string, start: number): string =>
    `${channelTitle.trim().toLowerCase()}|${start}`;

export function reminders(): Reminder[] {
    try {
        const list = JSON.parse(localStorage.getItem(key()) || '[]') as Reminder[];
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function save(list: Reminder[]): void {
    try {
        localStorage.setItem(key(), JSON.stringify(list.slice(-100)));
    } catch {
        /* sin espacio */
    }
    window.dispatchEvent(new Event('zenit-reminders-changed'));
}

export const hasReminder = (id: string): boolean => reminders().some((r) => r.id === id);

/** Pone o quita el recordatorio. Devuelve true si queda puesto. */
export function toggleReminder(r: Omit<Reminder, 'id'> & { id?: string }): boolean {
    const id = r.id ?? reminderId(r.channelTitle, r.start);
    const list = reminders();
    if (list.some((x) => x.id === id)) {
        save(list.filter((x) => x.id !== id));
        return false;
    }
    if (r.start <= Date.now()) return false;
    save([...list, { ...r, id }].sort((a, b) => a.start - b.start));
    return true;
}

export function removeReminder(id: string): void {
    save(reminders().filter((r) => r.id !== id));
}

function hhmm(t: number): string {
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** «Recordatorio puesto: te aviso a las 21:00 (mañana).» */
export function reminderSetText(r: { start: number }): string {
    const tomorrow = new Date(r.start).toDateString() !== new Date().toDateString();
    return `Te aviso cuando empiece, a las ${hhmm(r.start)}${tomorrow ? ' (otro día)' : ''}.`;
}

export function reminderText(r: Reminder): string {
    const started = r.start <= Date.now();
    return started
        ? `Ya ha empezado «${r.title}» en ${r.channelTitle} (${hhmm(r.start)}).`
        : `«${r.title}» empieza a las ${hhmm(r.start)} en ${r.channelTitle}.`;
}

/**
 * Mira cada 15 s si toca avisar. `notify` enseña el aviso (con «Ver ahora»).
 * Lo que ya terminó sin avisar (app cerrada) se borra.
 */
export function installReminders(notify: (r: Reminder) => void): void {
    const check = () => {
        const now = Date.now();
        const list = reminders();
        const due = list.filter((r) => r.start - EARLY <= now && r.end > now);
        const keep = list.filter((r) => r.start - EARLY > now);
        if (keep.length !== list.length) save(keep);
        for (const r of due) notify(r);
    };
    setTimeout(check, 5000);
    setInterval(check, 15000);
}
