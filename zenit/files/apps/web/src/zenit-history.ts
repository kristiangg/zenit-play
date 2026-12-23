/**
 * Zenit Play: borrar del historial (una cosa, varias o todo) y que se borre
 * también en los demás aparatos. Como cada aparato junta lo suyo con lo del
 * panel, un borrado se apunta con su hora ("lápida"): todo lo visto antes de
 * esa hora no vuelve. Lo visto después, sí (es una visita nueva).
 *
 * Además el historial se limpia solo: los canales y lo ya terminado se van a
 * las 2 semanas; lo que dejaste a medias (Seguir viendo) aguanta 2 meses.
 */
export interface HistoryTombs {
    /** "Borrar todo": todo lo visto hasta esta hora fuera. */
    cleared: number;
    /** Borrados sueltos: id → hora del borrado. */
    removed: Record<string, number>;
}

/** Canales y lo ya terminado. */
export const HISTORY_KEEP_DAYS = 14;
/** Películas y capítulos a medias ("Seguir viendo"). */
export const UNFINISHED_KEEP_DAYS = 60;
const DAY = 86_400_000;

export const emptyTombs = (): HistoryTombs => ({ cleared: 0, removed: {} });

export function mergeTombs(a?: HistoryTombs, b?: HistoryTombs): HistoryTombs {
    const out: HistoryTombs = {
        cleared: Math.max(a?.cleared ?? 0, b?.cleared ?? 0),
        removed: { ...(a?.removed ?? {}) },
    };
    for (const [id, at] of Object.entries(b?.removed ?? {}))
        if (at > (out.removed[id] ?? 0)) out.removed[id] = at;
    return pruneTombs(out);
}

/** Las lápidas viejas (o tapadas por un "borrar todo") ya no hacen falta. */
export function pruneTombs(t: HistoryTombs): HistoryTombs {
    const oldest = Date.now() - UNFINISHED_KEEP_DAYS * DAY;
    const removed: Record<string, number> = {};
    for (const [id, at] of Object.entries(t.removed))
        if (at > oldest && at > t.cleared) removed[id] = at;
    return { cleared: t.cleared, removed };
}

/** ¿Está borrado lo visto a esta hora? */
export function forgotten(t: HistoryTombs | undefined, id: string, updated: number): boolean {
    if (!t) return false;
    return updated <= t.cleared || updated <= (t.removed[id] ?? 0);
}

/** De un capítulo, la clave de su serie (la que se borra al quitar una serie del historial). */
export function seriesKey(id: string): string | undefined {
    const [app, source, kind, raw] = JSON.parse(id) as string[];
    return kind === 'episode' ? JSON.stringify([app, source, 'series', raw.split(':')[0]]) : undefined;
}

/**
 * Fuera del historial: borrado suelto, o quitada su serie entera. Una serie se
 * quita solo del historial y de «Seguir viendo»: sus capítulos siguen vistos.
 */
export function forgottenHistory(t: HistoryTombs | undefined, id: string, updated: number): boolean {
    const series = t && seriesKey(id);
    return forgotten(t, id, updated) || (!!series && forgotten(t, series, updated));
}

export interface HistoryLike {
    updated: number;
    seconds?: number;
    duration?: number;
    item: { kind: string };
}

/** Película o capítulo empezado y sin terminar. */
export function unfinished(p: HistoryLike): boolean {
    if (p.item.kind !== 'movie' && p.item.kind !== 'episode') return false;
    const s = p.seconds ?? 0;
    const d = p.duration ?? 0;
    return s > 60 && (d <= 0 || s / d < 0.92);
}

/** Más viejo que lo que se guarda en el historial. */
export function expired(p: HistoryLike): boolean {
    const days = unfinished(p) ? UNFINISHED_KEEP_DAYS : HISTORY_KEEP_DAYS;
    return p.updated < Date.now() - days * DAY;
}
