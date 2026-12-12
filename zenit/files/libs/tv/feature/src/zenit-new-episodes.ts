/**
 * Zenit Play: "Nuevos capítulos" de las series que tienes en favoritos.
 *
 * El proveedor apunta cuándo se actualizó cada serie. Cuando una serie de tus
 * favoritos se actualiza después de la última vez que la abriste, sale en
 * Inicio. Al abrirla deja de salir. Se guarda en esta tele.
 */
import type { Media } from '@iptvnator/tv/util';

const key = () => {
    try {
        return `zenit.seriesSeen:${localStorage.getItem('family.user') ?? ''}`;
    } catch {
        return 'zenit.seriesSeen:';
    }
};

function read(): Record<string, number> {
    try {
        return JSON.parse(localStorage.getItem(key()) || '{}');
    } catch {
        return {};
    }
}

function write(seen: Record<string, number>): void {
    try {
        localStorage.setItem(key(), JSON.stringify(seen));
    } catch {
        /* sin espacio */
    }
}

/** Series actualizadas más recientemente (las primeras páginas del catálogo). */
let recentSeries: Media[] = [];
export const setRecentSeries = (items: Media[]) => {
    recentSeries = items;
};

/** Al abrir una serie, deja de salir como "nuevos capítulos". */
export function markSeriesSeen(item: Media): void {
    if (item.kind !== 'series') return;
    const seen = read();
    const fresh = recentSeries.find((s) => s.id === item.id)?.addedAt;
    seen[item.id] = Math.max(seen[item.id] ?? 0, item.addedAt ?? 0, fresh ?? 0) || Date.now();
    write(seen);
}

/** Las series de favoritos con capítulos nuevos desde la última vez. */
export function newEpisodeSeries(favorites: Media[]): Media[] {
    const favIds = new Set(favorites.filter((m) => m.kind === 'series').map((m) => m.id));
    if (!favIds.size || !recentSeries.length) return [];
    const seen = read();
    let changed = false;
    const out: Media[] = [];
    for (const series of recentSeries) {
        if (!favIds.has(series.id) || !series.addedAt) continue;
        if (seen[series.id] === undefined) {
            // La primera vez que se ve: punto de partida, sin avisar.
            seen[series.id] = series.addedAt;
            changed = true;
        } else if (series.addedAt > seen[series.id]) out.push(series);
    }
    if (changed) write(seen);
    return out;
}
