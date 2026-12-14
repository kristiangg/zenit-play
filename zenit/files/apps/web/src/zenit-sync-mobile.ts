/**
 * Zenit Play (móvil y tablet Android): favoritos, por dónde vas y el historial,
 * los mismos que en la tele, el Mac y Windows con tu usuario.
 *
 * El móvil usa la misma interfaz que Mac/Windows, pero sin Electron: lo suyo no
 * está en una base de datos SQLite, sino en el propio teléfono (la fuente de
 * datos «PWA» de IPTVnator). Aquí se traduce esa fuente al mismo formato que
 * usa zenit-sync-desktop.ts, que hace todo lo demás (también el paso a la
 * lista nueva al cambiar de proveedor).
 *
 * Las listas de películas, series y canales en el móvil se piden al proveedor
 * en cada sesión (no se guardan): solo se piden aquí cuando hace falta buscar
 * un título (una vez por sesión y tipo).
 */
import type { ApplicationRef } from '@angular/core';
import type { PlaybackPositionData } from '@iptvnator/shared/interfaces';
import { isInstalledApp } from './family-config';

type Kind = 'live' | 'movie' | 'series';
type Row = Record<string, unknown>;

interface DataSource {
    getPlaylist(id: string): Promise<{ serverUrl: string; username: string; password: string } | null>;
    hasContent(id: string, type: Kind): Promise<boolean>;
    getContent(id: string, credentials: unknown, type: Kind): Promise<unknown>;
    searchContent(id: string, term: string, types: string[], excludeHidden?: boolean): Promise<Row[]>;
    getFavorites(id: string): Promise<Row[]>;
    addFavorite(ref: { id: number; type: Kind }, id: string): Promise<void>;
    removeFavorite(ref: { id: number; type: Kind }, id: string): Promise<void>;
    getRecentItems(id: string, options?: { all: true }): Promise<Row[]>;
    addRecentItem(
        ref: { id: number; type: Kind },
        id: string,
        backdropUrl?: string,
        played?: unknown,
        viewedAt?: string
    ): Promise<void>;
    removeRecentItem(ref: { id: number; type: Kind }, id: string): Promise<void>;
    getContentByXtreamId(xtreamId: number, id: string, type?: Kind): Promise<Row | null>;
    getAllPlaybackPositions(id: string): Promise<PlaybackPositionData[]>;
    savePlaybackPosition(id: string, data: PlaybackPositionData): Promise<void>;
    clearPlaybackPosition(id: string, xtreamId: number, type: 'vod' | 'episode'): Promise<void>;
    clearPlaybackPositionsBatch(
        id: string,
        items: { contentXtreamId: number; contentType: 'vod' | 'episode' }[]
    ): Promise<void>;
}

interface SeriesApi {
    getSeriesInfo(credentials: unknown, seriesId: string | number): Promise<{ episodes?: Record<string, unknown> }>;
}

const isKind = (v: unknown): v is Kind => v === 'live' || v === 'movie' || v === 'series';

/**
 * Lo que espera zenit-sync-desktop.ts (los mismos nombres que en Electron).
 * Los números de fila son de esta sesión: apuntan a {número del proveedor, tipo}.
 */
export function mobileDb(ds: DataSource, api: SeriesApi) {
    const refs = new Map<number, { id: number; type: Kind }>();
    let next = 1;
    const token = (id: number, type: Kind) => {
        const n = next++;
        refs.set(n, { id, type });
        return n;
    };
    const loaded = new Map<string, Promise<void>>();
    const credentials = async (pid: string) => {
        const p = await ds.getPlaylist(pid);
        return p?.serverUrl ? { serverUrl: p.serverUrl, username: p.username, password: p.password } : null;
    };
    /** La lista de un tipo, pedida una vez por sesión (como cuando entras en ella). */
    const ensure = (pid: string, type: Kind) => {
        const key = `${pid}:${type}`;
        if (!loaded.has(key))
            loaded.set(
                key,
                (async () => {
                    if (await ds.hasContent(pid, type)) return;
                    const creds = await credentials(pid);
                    if (creds) await ds.getContent(pid, creds, type);
                })().catch((error) => {
                    loaded.delete(key);
                    throw error;
                })
            );
        return loaded.get(key)!;
    };
    const rowOf = (r: Row) => {
        const xid = Number(r.xtream_id);
        const type = isKind(r.type) ? r.type : 'movie';
        return { xid, type, title: String(r.title ?? r.name ?? ''), poster: (r.poster_url as string) ?? null };
    };
    return {
        mobile: true,
        dbGetPlaylist: (pid: string) => ds.getPlaylist(pid),
        async dbGetFavorites(pid: string) {
            return ((await ds.getFavorites(pid)) ?? []).map((r) => {
                const { xid, type, title, poster } = rowOf(r);
                return { favorite_id: token(xid, type), xtream_id: xid, type, title, poster_url: poster };
            });
        },
        async dbAddFavorite(contentId: number, pid: string) {
            const ref = refs.get(contentId);
            if (ref) await ds.addFavorite(ref, pid);
        },
        async dbRemoveFavorite(ref: { favoriteId: number }, pid: string) {
            const r = refs.get(ref.favoriteId);
            if (r) await ds.removeFavorite(r, pid);
        },
        async dbGetRecentItems(pid: string) {
            return ((await ds.getRecentItems(pid, { all: true })) ?? []).map((r) => {
                const { xid, type, title, poster } = rowOf(r);
                return {
                    id: token(xid, type),
                    xtream_id: xid,
                    type,
                    title,
                    poster_url: poster,
                    viewed_at: (r.viewed_at as string) ?? null,
                };
            });
        },
        async dbAddRecentItem(contentId: number, pid: string, backdrop?: string, viewedAt?: string) {
            const ref = refs.get(contentId);
            if (ref) await ds.addRecentItem(ref, pid, backdrop, undefined, viewedAt);
        },
        async dbRemoveRecentItem(contentId: number, pid: string) {
            const ref = refs.get(contentId);
            if (ref) await ds.removeRecentItem(ref, pid);
        },
        async dbGetContentByXtreamId(xtreamId: number, pid: string, type?: string) {
            const kind = isKind(type) ? type : 'movie';
            await ensure(pid, kind).catch(() => undefined);
            const row = await ds.getContentByXtreamId(xtreamId, pid, kind).catch(() => null);
            if (!row) return null;
            const { title, poster } = rowOf(row);
            return { id: token(xtreamId, kind), title, poster_url: poster };
        },
        async dbSearchContent(pid: string, term: string, types: string[]) {
            for (const t of types) if (isKind(t)) await ensure(pid, t);
            return ((await ds.searchContent(pid, term, types)) ?? []).map((r) => ({
                title: r.title ?? r.name,
                xtream_id: r.xtream_id,
                year: r.release_year ?? r.year,
            }));
        },
        dbGetAllPlaybackPositions: (pid: string) => ds.getAllPlaybackPositions(pid),
        dbSavePlaybackPosition: (pid: string, data: Record<string, unknown>) =>
            ds.savePlaybackPosition(pid, data as unknown as PlaybackPositionData),
        dbClearPlaybackPosition: (pid: string, xid: number, type: 'vod' | 'episode') =>
            ds.clearPlaybackPosition(pid, xid, type),
        async dbClearAllPlaybackPositions(pid: string) {
            const all = (await ds.getAllPlaybackPositions(pid)) ?? [];
            if (all.length)
                await ds.clearPlaybackPositionsBatch(
                    pid,
                    all.map((p) => ({ contentXtreamId: p.contentXtreamId, contentType: p.contentType }))
                );
        },
        async prepare(pid: string, kind: Kind) {
            await ensure(pid, kind);
            return true;
        },
        /** Episodios de una serie (para pasar los capítulos a medias al cambiar de proveedor). */
        async seriesEpisodes(pid: string, seriesId: string) {
            const creds = await credentials(pid);
            if (!creds) return null;
            return (await api.getSeriesInfo(creds, seriesId))?.episodes ?? null;
        },
    };
}

/** Móvil o tablet Android (la web dentro de la app, sin Electron). */
export async function installMobileSync(appRef: ApplicationRef): Promise<void> {
    const w = window as unknown as { electron?: unknown; __zenitMobileDb?: unknown };
    if (w.electron || !isInstalledApp()) return;
    const { XTREAM_DATA_SOURCE, XtreamApiService } = await import('@iptvnator/portal/xtream/data-access');
    w.__zenitMobileDb = mobileDb(
        appRef.injector.get(XTREAM_DATA_SOURCE) as unknown as DataSource,
        appRef.injector.get(XtreamApiService) as unknown as SeriesApi
    );
    const { installDesktopSync } = await import('./zenit-sync-desktop');
    installDesktopSync();
}
