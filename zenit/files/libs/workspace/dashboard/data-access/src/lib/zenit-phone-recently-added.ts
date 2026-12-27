/**
 * Zenit Play (iPhone y móvil Android): la fila «Añadidos recientemente» de Inicio.
 *
 * Mac y Windows la sacan de su base de datos. El móvil no tiene: la lista de
 * películas y series solo está en memoria desde que se abre una de esas
 * secciones. Por eso aquí se usa lo que ya esté cargado, y solo se pide al
 * proveedor (`download`) cuando sin esta fila Inicio saldría en blanco.
 */
import type {
    IXtreamDataSource,
    XtreamContentItem,
} from '@iptvnator/portal/xtream/data-access';
import {
    toXtreamRecentlyAddedTimestamp,
    type PlaylistMeta,
    type PortalAddedItem,
} from '@iptvnator/shared/interfaces';

type Source = Pick<
    IXtreamDataSource,
    'getContent' | 'getPlaylist' | 'hasContent'
>;
type Kind = 'movie' | 'series';
interface Dated {
    row: XtreamContentItem;
    at: number;
}

/** Los `limit` más nuevos, sin ordenar la lista entera (puede traer decenas de miles). */
function newest(rows: readonly XtreamContentItem[], limit: number): Dated[] {
    const now = Date.now();
    const top: Dated[] = [];
    for (const row of rows) {
        const at = toXtreamRecentlyAddedTimestamp(row.added, now);
        if (top.length >= limit && at <= top[top.length - 1].at) continue;
        let i = top.length;
        while (i > 0 && top[i - 1].at < at) i--;
        top.splice(i, 0, { row, at });
        if (top.length > limit) top.pop();
    }
    return top;
}

/** Sin las categorías ocultas ni bloqueadas: `getContent` ya las quita. */
async function newestOf(
    source: Source,
    playlist: PlaylistMeta,
    kind: Kind,
    options: { limit: number; download: boolean; signal?: AbortSignal }
): Promise<PortalAddedItem[]> {
    const { limit, download, signal } = options;
    try {
        if (!download && !(await source.hasContent(playlist._id, kind))) {
            return [];
        }
        const credentials = await source.getPlaylist(playlist._id);
        if (!credentials || signal?.aborted) return [];
        const rows = (await source.getContent(
            playlist._id,
            credentials,
            kind,
            undefined,
            undefined,
            { signal }
        )) as XtreamContentItem[];
        return newest(rows, limit).map(({ row, at }) => ({
            id: row.id,
            title: row.title,
            type: kind,
            playlist_id: playlist._id,
            playlist_name: playlist.title || 'Xtream',
            added_at: at ? new Date(at).toISOString() : '',
            category_id: row.category_id,
            xtream_id: row.xtream_id,
            poster_url: row.poster_url,
            source: 'xtream',
        }));
    } catch (e) {
        if (!signal?.aborted) {
            console.warn(
                '[zenit-inicio]',
                kind,
                e instanceof Error ? e.message : e
            );
        }
        return [];
    }
}

export async function loadPhoneRecentlyAdded(
    source: Source,
    playlists: readonly PlaylistMeta[],
    options: { limit: number; download: boolean; signal?: AbortSignal }
): Promise<PortalAddedItem[]> {
    const lists = await Promise.all(
        playlists.reduce<Promise<PortalAddedItem[]>[]>(
            (all, playlist) =>
                all.concat(
                    newestOf(source, playlist, 'movie', options),
                    newestOf(source, playlist, 'series', options)
                ),
            []
        )
    );
    return lists
        .reduce<PortalAddedItem[]>((all, items) => all.concat(items), [])
        .sort(
            (a, b) =>
                (Date.parse(b.added_at) || 0) - (Date.parse(a.added_at) || 0)
        )
        .slice(0, options.limit);
}
