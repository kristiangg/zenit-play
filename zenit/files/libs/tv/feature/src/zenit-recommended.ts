/**
 * Zenit Play: «Recomendaciones para ti» en Inicio, solo con lo que está en la
 * lista. Parte de las tres últimas películas o series que ha visto este perfil,
 * como en Mac y Windows (dashboard-recommendations.service.ts).
 */
import { useMemo } from 'preact/hooks';
import { extractYear } from '@iptvnator/shared/tmdb';
import {
    normalizeTitleKeys,
    type ZenitWantedTitle,
} from '@iptvnator/shared/interfaces';
import { TvMetadata } from '@iptvnator/tv/data-access';
import type { Media, UserData } from '@iptvnator/tv/util';
import type { TvModel } from './use-tv';
import {
    useZenitRow,
    zenitUser,
    type FoundItem,
    type Kind,
    type ListClient,
} from './zenit-row';

const SEEDS = 3;
/** Con menos, la fila no sale: dos carátulas sueltas parecen un fallo. */
const MIN = 5;
const LIMIT = 18;
/** Se guardan más de las que se ven: lo que se vaya viendo desaparece. */
const KEEP = 30;

const kindOf = (item: Media): Kind =>
    item.kind === 'movie' ? 'movie' : 'series';
const titleKey = (item: Media) =>
    `${kindOf(item)}:${normalizeTitleKeys(item.seriesTitle || item.title).base}`;

/** Lo último visto, sin repetir: varios capítulos de una serie cuentan una vez. */
export function recommendationSeeds(history: UserData['history']): Media[] {
    const seeds = new Map<string, Media>();
    for (const { item } of [...history].sort((a, b) => b.updated - a.updated)) {
        if (item.kind === 'live') continue;
        if (item.kind === 'episode' && !item.seriesTitle) continue;
        const key = titleKey(item);
        if (!seeds.has(key)) seeds.set(key, item);
        if (seeds.size === SEEDS) break;
    }
    return [...seeds.values()];
}

/** Una de cada título visto, por turnos, para que ninguno se quede toda la fila. */
export async function findRecommended(
    client: ListClient,
    metadata: Pick<TvMetadata, 'recommended'>,
    seeds: readonly Media[],
    signal: AbortSignal
): Promise<FoundItem[] | undefined> {
    const lists = await Promise.all(
        seeds.map((seed) => metadata.recommended(seed, signal))
    );
    // Sin internet o sin TMDB: se prueba otra vez al volver a Inicio.
    if (signal.aborted || lists.every((list) => !list)) return undefined;
    const wanted: Record<Kind, (ZenitWantedTitle & { rank: number })[]> = {
        movie: [],
        series: [],
    };
    const seen = new Set<string>();
    const longest = Math.max(...lists.map((list) => list?.length ?? 0));
    let rank = 0;
    for (let i = 0; i < longest; i++) {
        seeds.forEach((seed, index) => {
            const result = lists[index]?.[i];
            const kind = kindOf(seed);
            if (!result || seen.has(`${kind}:${result.id}`)) return;
            seen.add(`${kind}:${result.id}`);
            const year = extractYear(
                result.release_date ?? result.first_air_date
            );
            const title = result.title ?? result.name ?? '';
            // Muchas listas llevan el título original en vez del traducido.
            const original = result.original_title ?? result.original_name;
            for (const name of new Set([title, original || title]))
                wanted[kind].push({
                    title: name,
                    year,
                    series: kind === 'series',
                    rank,
                });
            rank++;
        });
    }
    const found = new Map<string, { item: FoundItem; rank: number }>();
    for (const kind of ['movie', 'series'] as const) {
        if (!wanted[kind].length) continue;
        const ids = await client.zenitMatch?.(
            kind,
            wanted[kind],
            () => signal.aborted
        );
        // Primero el título traducido: van seguidos y con el mismo puesto.
        [...(ids ?? [])]
            .sort(([a], [b]) => a - b)
            .forEach(([index, id]) => {
                const at = wanted[kind][index].rank;
                const twice = [...found.values()].some(
                    (held) => held.rank === at
                );
                if (!twice && !found.has(`${kind}:${id}`))
                    found.set(`${kind}:${id}`, { item: [kind, id], rank: at });
            });
    }
    if (signal.aborted) return undefined;
    return [...found.values()]
        .sort((a, b) => a.rank - b.rank)
        .slice(0, KEEP)
        .map(({ item }) => item);
}

const profile = () => {
    try {
        return (
            window as unknown as {
                __zenitProfiles?: { state(): { active: { id: string } } };
            }
        ).__zenitProfiles?.state().active.id;
    } catch {
        return '';
    }
};

export function useZenitRecommended(
    tv: Pick<
        TvModel,
        'data' | 'guideClient' | 'home' | 'playing' | 'favoriteItems'
    >
): Media[] {
    const { history, tmdb, activeId } = tv.data;
    const { enabled, apiKey, language } = tmdb;
    const seeds = useMemo(() => recommendationSeeds(history), [history]);
    const metadata = useMemo(
        () => new TvMetadata({ enabled, apiKey, language }),
        [enabled, apiKey, language]
    );
    const items = useZenitRow(tv, {
        store: `zenit.recommended:${zenitUser()}:${profile() ?? ''}`,
        of: `${activeId} ${language} ${seeds.map(titleKey).join('|')}`,
        ready: seeds.length > 0,
        // Después de «Tendencias», para no coincidir.
        wait: 14_000,
        find: (client, signal) =>
            findRecommended(client, metadata, seeds, signal),
    });
    const favorites = tv.favoriteItems();
    return useMemo(() => {
        if (!items.length) return items;
        const known = new Set(
            [...history.map(({ item }) => item), ...favorites]
                .filter((item) => item.kind !== 'live')
                .map(titleKey)
        );
        const fresh = items.filter((item) => !known.has(titleKey(item)));
        return fresh.length < MIN ? [] : fresh.slice(0, LIMIT);
    }, [items, history, tv.data.favorites, tv.data.sharedFavorites]);
}
