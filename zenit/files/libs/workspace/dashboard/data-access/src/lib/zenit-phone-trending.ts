/**
 * Zenit Play (iPhone y móvil Android): «Tendencias de la semana» y
 * «Recomendaciones para ti» con lo que hay en la lista. Solo mira las listas ya cargadas en memoria; no pide ninguna.
 */
import type {
    IXtreamDataSource,
    XtreamContentItem,
} from '@iptvnator/portal/xtream/data-access';
import {
    matchTitlesInList,
    type CatalogTitleMatch,
    type PlaylistMeta,
} from '@iptvnator/shared/interfaces';

type Source = Pick<
    IXtreamDataSource,
    'getContent' | 'getPlaylist' | 'hasContent'
>;
type Kind = 'movie' | 'series';
export interface PhoneWantedTitle {
    readonly mediaType: 'movie' | 'tv';
    readonly title: string;
    readonly year: number | null;
}
const KINDS: readonly Kind[] = ['movie', 'series'];

const xtreamOnly = (playlists: readonly PlaylistMeta[]) =>
    playlists.filter((playlist) => !!playlist.serverUrl);

/** Las dos listas ya están: con una sola, la fila saldría coja y no se rehace. */
export async function hasPhoneCatalog(
    source: Source,
    playlists: readonly PlaylistMeta[]
): Promise<boolean> {
    const own = xtreamOnly(playlists);
    if (!own.length) return false;
    for (const playlist of own) {
        for (const kind of KINDS) {
            if (!(await source.hasContent(playlist._id, kind))) return false;
        }
    }
    return true;
}

export async function matchPhoneTitles(
    source: Source,
    playlists: readonly PlaylistMeta[],
    entries: readonly PhoneWantedTitle[]
): Promise<CatalogTitleMatch[]> {
    const matches: CatalogTitleMatch[] = [];
    for (const playlist of xtreamOnly(playlists)) {
        const credentials = await source.getPlaylist(playlist._id);
        if (!credentials) continue;
        for (const kind of KINDS) {
            const wanted = entries
                .filter(
                    (entry) =>
                        (entry.mediaType === 'movie') === (kind === 'movie')
                )
                .map(({ title, year }) => ({
                    title,
                    year,
                    series: kind === 'series',
                }));
            // Ya cargada: sale de memoria, sin lo oculto ni lo bloqueado.
            const rows = (await source.getContent(
                playlist._id,
                credentials,
                kind
            )) as XtreamContentItem[];
            const found = await matchTitlesInList(
                wanted,
                rows,
                (row) => row.title ?? ''
            );
            found.forEach(({ row, year }, index) =>
                matches.push({
                    queryTitle: wanted[index].title,
                    playlistId: playlist._id,
                    playlistName: playlist.title || 'Xtream',
                    categoryId: Number(row.category_id),
                    xtreamId: row.xtream_id,
                    type: kind,
                    // De una serie el año no descarta (temporadas posteriores).
                    trailingYear: kind === 'series' ? null : year,
                })
            );
        }
    }
    return matches;
}
