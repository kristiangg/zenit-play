/**
 * Zenit Play en el móvil (Android) y en el iPhone: la misma «base de datos» que
 * tiene la app de Mac y Windows (`window.electron.db…`), pero sobre lo que guarda
 * aquí la app (`pwa-collection-storage.ts` y compañía, en localStorage). Con esto
 * la sincronización, los perfiles y Organizar son el mismo código en todos.
 *
 * Los números de fila de Mac y Windows son aquí la clave que ya usa la app:
 * «movie:123» para el contenido y tipo×10⁹+id para las categorías.
 */
import type { Injector } from '@angular/core';
import { isZenitIphone } from './zenit-iphone';
import { isAndroidPhone } from './zenit-update';

type Kind = 'live' | 'movie' | 'series';
type CatKind = 'live' | 'movies' | 'series';

interface Item {
    id: number;
    xtream_id: number;
    type: Kind;
    category_id: string;
    title: string;
    poster_url: string;
    rating: string;
    added: string;
    backdrop_url?: string;
}
interface Recent {
    id: string | number;
    viewedAt: string;
    backdropUrl?: string;
    collectionItem?: Item;
}
interface Position {
    contentXtreamId: number;
    contentType: 'vod' | 'episode';
    updatedAt?: string;
}
/** Título y carátula de algo que llega de otro aparato. */
export interface PhoneName {
    key: string;
    title: string;
    poster?: string;
}

const CAT_KINDS: CatKind[] = ['live', 'movies', 'series'];
const CAT_BASE = 1e9;
/** Los vistos que se guardan (`pwa-recent-write.ts` corta por el mismo número). */
export const PHONE_RECENT_MAX = 150;

let phone: Record<string, unknown> | undefined;

/** La de Mac y Windows o la del móvil; nada en la web normal. */
export function zenitApi<T>(): T | undefined {
    return ((window as unknown as { electron?: unknown }).electron ?? phone) as T | undefined;
}

export const isZenitPhone = (): boolean => isZenitIphone() || isAndroidPhone();

/** Este aparato comparte favoritos, historial y perfiles con los demás. */
export const zenitSyncs = (): boolean => !!zenitApi();

export async function installPhoneDb(injector: Injector): Promise<void> {
    if (!isZenitPhone() || (window as unknown as { electron?: unknown }).electron) return;
    const [services, xtream] = await Promise.all([
        import('@iptvnator/services'),
        import('@iptvnator/portal/xtream/data-access'),
    ]);
    const KEYS = services.XTREAM_USER_DATA_KEYS;
    const storage = injector.get(services.USER_DATA_STORAGE);
    const source = injector.get(xtream.PwaXtreamDataSource);
    const names = new Map<string, PhoneName>();

    const read = <T>(key: string): Record<string, T> => {
        try {
            const all = JSON.parse(storage.getItem(key) || '{}');
            return all && typeof all === 'object' ? all : {};
        } catch {
            return {};
        }
    };
    const write = (key: string, all: Record<string, unknown>) =>
        services.writeXtreamUserDataMap(storage, key, all);

    const parse = (key: unknown): { kind: Kind; id: number } | null => {
        const [, kind, id] = /^(live|movie|series):(\d+)$/.exec(String(key)) ?? [];
        return kind ? { kind: kind as Kind, id: Number(id) } : null;
    };

    /** Lo que se sabe de algo: del catálogo si ya está cargado, de lo guardado o de otro aparato. */
    const find = async (key: string, pid: string): Promise<Item | null> => {
        const ref = parse(key);
        if (!ref) return null;
        const live = await source
            .getContentByXtreamId(ref.id, pid, ref.kind)
            .catch(() => null);
        if (live) return live as unknown as Item;
        const saved = read<Record<string, Item>>(KEYS.collectionItems)[pid]?.[key];
        if (saved?.title) return saved;
        const name = names.get(key);
        return name?.title
            ? {
                  id: ref.id,
                  xtream_id: ref.id,
                  type: ref.kind,
                  category_id: '',
                  title: name.title,
                  poster_url: name.poster ?? '',
                  rating: '',
                  added: '',
              }
            : null;
    };
    const keep = (key: string, pid: string, item: Item): void => {
        const all = read<Record<string, Item>>(KEYS.collectionItems);
        if (all[pid]?.[key]?.title) return;
        all[pid] = { ...all[pid], [key]: item };
        storage.setItem(KEYS.collectionItems, JSON.stringify(all));
    };
    const row = (key: string, item: Item | null | undefined) => {
        const ref = parse(key)!;
        return {
            xtream_id: ref.id,
            type: ref.kind,
            title: item?.title ?? '',
            poster_url: item?.poster_url || null,
        };
    };

    phone = {
        /** Lo que trae la sincronización, por si aquí aún no se ha cargado el catálogo. */
        zenitNames: (list: PhoneName[]) => {
            for (const one of list) if (one.title) names.set(one.key, one);
        },
        dbGetFavorites: async (pid: string) => {
            const saved = read<Record<string, Item>>(KEYS.collectionItems)[pid] ?? {};
            return (read<unknown[]>(KEYS.favorites)[pid] ?? [])
                .map(String)
                .filter(parse)
                .map((key) => ({ favorite_id: key, ...row(key, saved[key]) }));
        },
        dbAddFavorite: async (key: string, pid: string) => {
            const item = await find(key, pid);
            if (!item) throw new Error('No está en la lista');
            keep(key, pid, item);
            const all = read<unknown[]>(KEYS.favorites);
            if (!(all[pid] ?? []).includes(key))
                write(KEYS.favorites, { ...all, [pid]: [...(all[pid] ?? []), key] });
        },
        dbRemoveFavorite: async (ref: { favoriteId: string }, pid: string) => {
            const all = read<unknown[]>(KEYS.favorites);
            write(KEYS.favorites, {
                ...all,
                [pid]: (all[pid] ?? []).filter((key) => key !== ref.favoriteId),
            });
        },
        dbGetRecentItems: async (pid: string) => {
            const saved = read<Record<string, Item>>(KEYS.collectionItems)[pid] ?? {};
            return (read<Recent[]>(KEYS.recentItems)[pid] ?? [])
                .filter((one) => parse(one.id))
                .map((one) => ({
                    id: one.id,
                    ...row(String(one.id), one.collectionItem ?? saved[String(one.id)]),
                    viewed_at: one.viewedAt,
                }));
        },
        dbAddRecentItem: async (key: string, pid: string, backdrop?: string, viewedAt?: string) => {
            const item = await find(key, pid);
            if (!item) throw new Error('No está en la lista');
            keep(key, pid, item);
            const all = read<Recent[]>(KEYS.recentItems);
            const list = all[pid] ?? [];
            const before = list.find((one) => one.id === key);
            const next = [
                {
                    ...before,
                    id: key,
                    viewedAt: viewedAt ?? new Date().toISOString(),
                    ...(backdrop ? { backdropUrl: backdrop } : {}),
                },
                ...list.filter((one) => one.id !== key),
            ]
                .sort((a, b) => Date.parse(b.viewedAt) - Date.parse(a.viewedAt))
                .slice(0, PHONE_RECENT_MAX);
            write(KEYS.recentItems, { ...all, [pid]: next });
        },
        dbRemoveRecentItem: async (key: string, pid: string) => {
            const all = read<Recent[]>(KEYS.recentItems);
            write(KEYS.recentItems, {
                ...all,
                [pid]: (all[pid] ?? []).filter((one) => one.id !== key),
            });
        },
        dbGetAllPlaybackPositions: (pid: string) => source.getAllPlaybackPositions(pid),
        dbSavePlaybackPosition: async (pid: string, data: Position) => {
            const all = read<Position[]>(KEYS.playbackPositions);
            write(KEYS.playbackPositions, {
                ...all,
                [pid]: [
                    ...(all[pid] ?? []).filter(
                        (one) =>
                            one.contentXtreamId !== data.contentXtreamId ||
                            one.contentType !== data.contentType
                    ),
                    { ...data, updatedAt: data.updatedAt ?? new Date().toISOString() },
                ],
            });
        },
        dbClearPlaybackPosition: (pid: string, id: number, type: 'vod' | 'episode') =>
            source.clearPlaybackPosition(pid, id, type),
        dbGetContentByXtreamId: async (id: number, pid: string, type?: string) => {
            const key = `${type ?? 'movie'}:${id}`;
            const item = await find(key, pid);
            return item && { id: key, title: item.title, poster_url: item.poster_url || null };
        },
        /** Solo los canales: bajar aquí todas las películas para esto sería demasiado. */
        dbGetContent: async (pid: string, type: string) => {
            const list = type === 'live' ? await source.getPlaylist(pid) : null;
            if (!list) return [];
            const { serverUrl, username, password } = list;
            const rows = await source.getContent(pid, { serverUrl, username, password }, 'live');
            return (rows as unknown as Item[])
                .filter((one) => one?.xtream_id != null)
                .map((one) => ({ ...one, id: `live:${one.xtream_id}` }));
        },
        dbGetAllCategories: async (pid: string, type: CatKind) => {
            const rows = await source.getAllCategories(pid, type);
            // Sin respuesta no es «no hay nada oculto»: se dejaría todo a la vista en los demás.
            if (!rows.length) throw new Error('Sin categorías');
            const base = CAT_KINDS.indexOf(type) * CAT_BASE;
            return rows.map((one) => ({ ...one, id: base + one.xtream_id }));
        },
        dbUpdateCategoryVisibility: async (ids: number[], hidden: boolean) => {
            const pid = localStorage.getItem('family.playlistId') ?? '';
            CAT_KINDS.forEach((type, i) => {
                const mine = ids.filter((id) => Math.floor(id / CAT_BASE) === i);
                services.editPwaXtreamVisibility(
                    storage,
                    pid,
                    type,
                    new Map(mine.map((id) => [id % CAT_BASE, !hidden]))
                );
            });
        },
    };
}

/** Lo que ha llegado de otro aparato, a la vista sin tener que salir y entrar. */
export function refreshPhone(): void {
    if (!isZenitPhone()) return;
    for (const name of ['iptvnator-history-changed', 'iptvnator-favorites-changed'])
        window.dispatchEvent(new Event(name));
    void import('@iptvnator/services/activity-changes').then((m) => m.announceActivityChange());
}
