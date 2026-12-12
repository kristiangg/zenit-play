/**
 * Zenit Play: borrar del historial (una cosa, varias o todo) y que se borre
 * también en los demás aparatos. Como cada aparato junta lo suyo con lo del
 * panel, un borrado se apunta con su hora ("lápida"): todo lo visto antes de
 * esa hora no vuelve. Lo visto después, sí (es una visita nueva).
 *
 * Además el historial se limpia solo: lo que lleva más de 4 meses sin verse
 * desaparece.
 */
export interface HistoryTombs {
    /** "Borrar todo": todo lo visto hasta esta hora fuera. */
    cleared: number;
    /** Borrados sueltos: id → hora del borrado. */
    removed: Record<string, number>;
}

export const HISTORY_KEEP_DAYS = 120;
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
    const oldest = Date.now() - HISTORY_KEEP_DAYS * DAY;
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

/** Más viejo que lo que se guarda en el historial. */
export const expired = (updated: number) => updated < Date.now() - HISTORY_KEEP_DAYS * DAY;
