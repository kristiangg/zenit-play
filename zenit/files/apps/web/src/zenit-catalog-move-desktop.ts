/**
 * Zenit Play (Mac y Windows): busca en la lista del proveedor nuevo lo que
 * estabas viendo (ver zenit-catalog-move.ts).
 *
 * Usa el buscador de la base de datos de la app (la lista ya importada), así
 * que no descarga listas enteras: una búsqueda por título y, en las series con
 * episodios a medias, la ficha de la serie.
 */
import {
    pickCandidate,
    titleKey,
    yearOf,
    type CatalogFinder,
    type EpisodeHit,
    type FindKind,
    type Hit,
} from './zenit-catalog-move';

type Row = Record<string, unknown>;

export interface DesktopCatalogApi {
    dbSearchContent?(playlistId: string, term: string, types: string[], excludeHidden?: boolean): Promise<Row[]>;
    dbGetContentByXtreamId(xtreamId: number, playlistId: string, type?: string): Promise<{ title?: string } | null>;
    dbGetPlaylist?(playlistId: string): Promise<{ serverUrl?: string; username?: string; password?: string } | null>;
    xtreamRequest?(payload: {
        url: string;
        params: Record<string, string>;
        suppressErrorLog?: boolean;
    }): Promise<{ payload?: unknown } | null>;
    /** Móvil: episodios de una serie («episodes» de get_series_info). */
    seriesEpisodes?(playlistId: string, seriesId: string): Promise<Record<string, unknown> | null>;
    /** Móvil: trae la lista de ese tipo antes de buscar (false si no se puede). */
    prepare?(playlistId: string, kind: FindKind): Promise<boolean>;
}

const STALE_KEY = 'zenit.catalog.stale';

/** El proveedor ha cambiado y la lista de este ordenador aún es la de antes. */
export function markCatalogStale(): void {
    try {
        localStorage.setItem(STALE_KEY, String(Date.now()));
    } catch {
        /* sin espacio */
    }
    window.dispatchEvent(new Event('zenit-catalog-stale'));
}
export function catalogStale(): boolean {
    try {
        return !!localStorage.getItem(STALE_KEY);
    } catch {
        return false;
    }
}
/** La lista ya es la del proveedor nuevo. */
export function markCatalogFresh(): void {
    const was = catalogStale();
    try {
        localStorage.removeItem(STALE_KEY);
    } catch {
        /* nada */
    }
    if (was) window.dispatchEvent(new Event('zenit-catalog-ready'));
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function desktopCatalogFinder(api: DesktopCatalogApi, pid: string): () => Promise<CatalogFinder | null> {
    return async () => {
        const ready = (window as unknown as { __zenitSourceReady?: boolean }).__zenitSourceReady;
        // En el móvil la lista se pide al proveedor en cada sesión: nunca es la de antes.
        const mobile = !!(api as { mobile?: boolean }).mobile;
        if (!ready || (!mobile && catalogStale()) || !api.dbSearchContent) return null;
        return {
            async find(kind: FindKind, wanted) {
                // Sin la lista entera no se busca: no se quita nada por no encontrarlo.
                if (api.prepare && !(await api.prepare(pid, kind).catch(() => false))) return null;
                const out = new Map<string, Hit>();
                let n = 0;
                for (const w of wanted) {
                    if (++n % 20 === 0) await pause(30);
                    const key = titleKey(w.title);
                    if (!key) continue;
                    // ¿El número de antes sigue siendo el mismo título?
                    const xid = Number(w.providerId);
                    if (Number.isFinite(xid) && xid > 0) {
                        const same = await api.dbGetContentByXtreamId(xid, pid, kind).catch(() => null);
                        if (same && titleKey(String(same.title ?? '')) === key) {
                            out.set(w.oldId, { providerId: String(xid) });
                            continue;
                        }
                    }
                    let rows = (await api.dbSearchContent!(pid, key, [kind]).catch(() => null)) ?? [];
                    if (!rows.length) {
                        const longest = key.split(' ').sort((a, b) => b.length - a.length)[0];
                        if (longest && longest.length > 2 && longest !== key)
                            rows = (await api.dbSearchContent!(pid, longest, [kind]).catch(() => null)) ?? [];
                    }
                    const candidates = rows
                        .filter((r) => titleKey(String(r.title ?? '')) === key)
                        .map((r) => ({ row: r, year: yearOf(r.year, r.title) }));
                    const chosen = pickCandidate(w, candidates);
                    if (chosen?.row.xtream_id != null) out.set(w.oldId, { providerId: String(chosen.row.xtream_id) });
                }
                return out;
            },
            async episodes(series: Hit): Promise<EpisodeHit[] | null> {
                const episodes = api.seriesEpisodes
                    ? await api.seriesEpisodes(pid, series.providerId).catch(() => null)
                    : await electronEpisodes(series);
                if (!episodes || typeof episodes !== 'object') return null;
                const out: EpisodeHit[] = [];
                for (const [seasonKey, list] of Object.entries(episodes)) {
                    if (!Array.isArray(list)) continue;
                    for (const r of list as Row[])
                        out.push({
                            providerId: String(r.id ?? ''),
                            season: Number(r.season ?? seasonKey),
                            episode: Number(r.episode_num),
                            seasonKey: String(Number(r.season ?? seasonKey) || seasonKey),
                        });
                }
                return out;
            },
        };
        async function electronEpisodes(series: Hit): Promise<Record<string, unknown> | null> {
            const playlist = await api.dbGetPlaylist?.(pid).catch(() => null);
            if (!playlist?.serverUrl || !api.xtreamRequest) return null;
            const reply = await api
                .xtreamRequest({
                    url: playlist.serverUrl,
                    params: {
                        username: playlist.username ?? '',
                        password: playlist.password ?? '',
                        action: 'get_series_info',
                        series_id: series.providerId,
                    },
                    suppressErrorLog: true,
                })
                .catch(() => null);
            return (reply?.payload as { episodes?: Record<string, unknown> } | undefined)?.episodes ?? null;
        }
    };
}
