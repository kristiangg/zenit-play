/** Zenit Play: «Tendencias de la semana» en Inicio, solo con lo que está en la lista. */
import {
    extractYear,
    TmdbApiClient,
    toTmdbLanguage,
} from '@iptvnator/shared/tmdb';
import type { Media } from '@iptvnator/tv/util';
import type { TvModel } from './use-tv';
import {
    useZenitRow,
    zenitUser,
    type FoundItem,
    type Kind,
    type ListClient,
} from './zenit-row';

const LIMIT = 18;

/** Pide lo más visto y lo busca en la lista; nada si se corta o falla TMDB. */
export async function findTrending(
    client: ListClient,
    tmdb: { apiKey: string; language: string },
    signal: AbortSignal
): Promise<FoundItem[] | undefined> {
    const api = new TmdbApiClient(signal);
    const language = toTmdbLanguage(tmdb.language);
    const lists = await Promise.all(
        (['movie', 'tv'] as const).map((type) =>
            api.getTrending(type, language, tmdb.apiKey.trim())
        )
    );
    const ranked: { item: FoundItem; popularity: number }[] = [];
    for (const [i, results] of lists.entries()) {
        const kind: Kind = i === 0 ? 'movie' : 'series';
        const wanted = results.map((result) => ({
            title: result.title ?? result.name ?? '',
            year: extractYear(result.release_date ?? result.first_air_date),
            series: kind === 'series',
        }));
        const ids = await client.zenitMatch?.(
            kind,
            wanted,
            () => signal.aborted
        );
        ids?.forEach((id, index) =>
            ranked.push({
                item: [kind, id],
                popularity: results[index].popularity ?? 0,
            })
        );
    }
    if (signal.aborted) return undefined;
    return ranked
        .sort((a, b) => b.popularity - a.popularity)
        .slice(0, LIMIT)
        .map(({ item }) => item);
}

export function useZenitTrending(
    tv: Pick<TvModel, 'data' | 'guideClient' | 'home' | 'playing'>
): Media[] {
    const { apiKey, language } = tv.data.tmdb;
    return useZenitRow(tv, {
        store: `zenit.trending:${zenitUser()}`,
        of: `${tv.data.activeId} ${language}`,
        ready: true,
        wait: 8_000,
        find: (client, signal) =>
            findTrending(client, { apiKey, language }, signal),
    });
}
