/**
 * Zenit Play: recordatorios desde la guía de programación (tele, Mac y Windows).
 *
 * Desde la guía se marca un programa que aún no ha empezado. Cuando va a
 * empezar (1 minuto antes; los partidos de «Mis equipos», 5 minutos antes,
 * porque la hora de la agenda puede ir unos minutos desplazada) sale un aviso con «Ver ahora», que pone el canal.
 * Se guardan en la cuenta (cifrados, con la sincronización): el que se pone en
 * el Mac avisa también en la tele. Cada aparato avisa una vez y solo con la app
 * abierta; si se abre con el programa ya empezado, avisa al abrir.
 *
 * También los pone solos «Mis equipos» de Deportes hoy (campo `event`).
 */
import { appDay, appNow, appTimeText } from './zenit-now';

export interface Reminder {
    id: string;
    title: string;
    channelTitle: string;
    /** "live:<id>" del canal (la misma clave en la tele y en el escritorio). */
    channelKey?: string;
    start: number;
    end: number;
    /** Lo que necesita cada app para poner el canal (p. ej. el Media de la tele). No se sincroniza. */
    extra?: unknown;
    /** Evento de Deportes hoy (recordatorio de «Mis equipos»): se abre como desde Deportes hoy. */
    event?: unknown;
    /** Equipo favorito que lo puso. */
    team?: string;
}

/** Alta o baja con su hora (gana la más reciente entre aparatos). `r: null` = quitado. */
export interface ReminderEntry {
    at: number;
    r: Reminder | null;
    /** Fin del programa (para olvidar las bajas cuando ya no importan). */
    end: number;
}
export type ReminderEntries = Record<string, ReminderEntry>;

const user = (): string => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const key = () => `zenit.reminders:${user()}`;
const firedKey = () => `zenit.reminders.fired:${user()}`;
const EARLY = 60 * 1000;
/** Partidos de «Mis equipos»: 5 min antes (la agenda puede traer la hora con unos minutos de más). */
export const SPORT_EARLY = 5 * 60 * 1000;
const earlyFor = (r: Reminder): number => (r.event ? SPORT_EARLY : EARLY);

export const reminderId = (channelTitle: string, start: number): string =>
    `${channelTitle.trim().toLowerCase()}|${start}`;

/** Quita lo que ya terminó (y las bajas de programas ya terminados). */
function prune(entries: ReminderEntries, now = appNow()): ReminderEntries {
    const out: ReminderEntries = {};
    for (const [id, e] of Object.entries(entries)) {
        if (!e || typeof e.at !== 'number') continue;
        const end = e.r?.end ?? e.end;
        if (end > now) out[id] = e;
    }
    return out;
}

export function readEntries(): ReminderEntries {
    try {
        const raw = JSON.parse(
            localStorage.getItem(key()) || 'null'
        ) as unknown;
        // Formato antiguo: una lista solo de este aparato.
        if (Array.isArray(raw)) {
            const out: ReminderEntries = {};
            for (const r of raw as Reminder[])
                out[r.id] = { at: Date.now(), r, end: r.end };
            return prune(out);
        }
        if (raw && typeof raw === 'object')
            return prune(raw as ReminderEntries);
    } catch {
        /* nada */
    }
    return {};
}

/** `local` = cambio hecho aquí (hay que subirlo); si viene de otro aparato, no. */
function writeEntries(entries: ReminderEntries, local: boolean): void {
    const list = Object.entries(prune(entries))
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, 150);
    const out: ReminderEntries = {};
    for (const [id, e] of list) out[id] = e;
    try {
        localStorage.setItem(key(), JSON.stringify(out));
    } catch {
        /* sin espacio */
    }
    window.dispatchEvent(new Event('zenit-reminders-changed'));
    if (local) window.dispatchEvent(new Event('zenit-reminders-edited'));
}

export function reminders(): Reminder[] {
    return Object.values(readEntries())
        .map((e) => e.r)
        .filter((r): r is Reminder => !!r)
        .sort((a, b) => a.start - b.start);
}

export const hasReminder = (id: string): boolean => !!readEntries()[id]?.r;
/** ¿Se puso o se quitó alguna vez (en cualquier aparato)? */
export const knownReminder = (id: string): boolean => !!readEntries()[id];

export function addReminder(r: Reminder): void {
    const entries = readEntries();
    entries[r.id] = { at: Date.now(), r, end: r.end };
    writeEntries(entries, true);
}

export function removeReminder(id: string): void {
    const entries = readEntries();
    const old = entries[id];
    if (!old?.r) return;
    entries[id] = { at: Date.now(), r: null, end: old.r.end };
    writeEntries(entries, true);
}

/** Pone o quita el recordatorio. Devuelve true si queda puesto. */
export function toggleReminder(
    r: Omit<Reminder, 'id'> & { id?: string }
): boolean {
    const id = r.id ?? reminderId(r.channelTitle, r.start);
    if (hasReminder(id)) {
        removeReminder(id);
        return false;
    }
    if (r.start <= appNow()) return false;
    addReminder({ ...r, id });
    return true;
}

// ---------------------------------------------------------------- sincronización

/** Para el documento sincronizado (sin `extra`, que es de cada aparato). */
export function localReminders(): ReminderEntries | undefined {
    const entries = readEntries();
    const out: ReminderEntries = {};
    for (const [id, e] of Object.entries(entries)) {
        if (!e.r) {
            out[id] = e;
            continue;
        }
        const { extra: _extra, ...r } = e.r;
        out[id] = { ...e, r };
    }
    return Object.keys(out).length ? out : undefined;
}

export function mergeReminders(
    a: ReminderEntries | undefined,
    b: ReminderEntries | undefined
): ReminderEntries | undefined {
    const out: ReminderEntries = { ...(a ?? {}) };
    for (const [id, e] of Object.entries(b ?? {})) {
        if (!e || typeof e.at !== 'number') continue;
        if (!out[id] || e.at > out[id].at) out[id] = e;
    }
    const pruned = prune(out);
    return Object.keys(pruned).length ? pruned : undefined;
}

/** Lo que llega de otro aparato, guardando el `extra` de este. */
export function applyRemoteReminders(
    remote: ReminderEntries | undefined
): void {
    if (!remote) return;
    const mine = readEntries();
    let changed = false;
    for (const [id, e] of Object.entries(remote)) {
        const old = mine[id];
        if (old && old.at >= e.at) continue;
        const extra = old?.r && e.r ? old.r.extra : undefined;
        mine[id] = {
            ...e,
            r: e.r ? { ...e.r, ...(extra ? { extra } : {}) } : null,
        };
        changed = true;
    }
    if (changed) writeEntries(mine, false);
}

export function remindersPrint(entries: ReminderEntries | undefined): string {
    return Object.entries(entries ?? {})
        .map(([id, e]) => `${id}=${e.at}`)
        .sort()
        .join(',');
}

// ---------------------------------------------------------------- textos

// En la zona de verdad (en la tele, la del panel: hay teles con la zona mal).
const hhmm = (t: number): string => appTimeText(t);

/** «Te aviso cuando empiece, a las 21:00.» */
export function reminderSetText(r: { start: number }): string {
    const tomorrow =
        appDay(r.start) !== appDay(appNow());
    return `Te aviso cuando empiece, a las ${hhmm(r.start)}${tomorrow ? ' (otro día)' : ''}.`;
}

export function reminderText(r: Reminder): string {
    const started = r.start <= appNow();
    const fav = r.team ? `⭐ ${r.team}: ` : '';
    return started
        ? `${fav}Ya ha empezado «${r.title}» en ${r.channelTitle} (${hhmm(r.start)}).`
        : `${fav}«${r.title}» empieza a las ${hhmm(r.start)} en ${r.channelTitle}.`;
}

// ---------------------------------------------------------------- avisar

function readFired(): string[] {
    try {
        const v = JSON.parse(localStorage.getItem(firedKey()) || '[]');
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
}

/**
 * Mira cada 15 s si toca avisar. `notify` enseña el aviso (con «Ver ahora»).
 * Cada aparato avisa una vez de cada uno (aunque se abra con el programa ya empezado).
 */
let skip: (r: Reminder) => boolean = () => false;

/** Recordatorios que no deben avisar ahora (p. ej. «Mis equipos» con los avisos quitados). */
export function setReminderSkip(fn: (r: Reminder) => boolean): void {
    skip = fn;
}

export function installReminders(notify: (r: Reminder) => void): void {
    const check = () => {
        const now = appNow();
        const list = reminders();
        const fired = new Set(readFired());
        const due = list.filter(
            (r) =>
                r.start - earlyFor(r) <= now &&
                r.end > now &&
                !fired.has(r.id) &&
                !skip(r)
        );
        if (!due.length && fired.size <= 200) return;
        for (const r of due) fired.add(r.id);
        // Solo se guardan los que siguen en la lista.
        const ids = new Set(Object.keys(readEntries()));
        try {
            localStorage.setItem(
                firedKey(),
                JSON.stringify([...fired].filter((id) => ids.has(id)))
            );
        } catch {
            /* sin espacio */
        }
        for (const r of due) notify(r);
    };
    setTimeout(check, 5000);
    setInterval(check, 15000);
    // Al volver a la app (y tras bajar los de otros aparatos).
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') setTimeout(check, 1500);
    });
    window.addEventListener('zenit-reminders-changed', () =>
        setTimeout(check, 500)
    );
}
