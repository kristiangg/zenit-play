/**
 * Zenit Play: «Tendencias de la semana» en Inicio, solo con lo que está en la lista.
 *
 * Lo más visto lo dice TMDB. Se pide una vez al día, un poco después de que
 * Inicio esté cargado, y se busca en la lista que la tele ya tiene en memoria.
 * Se guardan solo los números de lo encontrado: al abrir otra vez ese día la
 * fila sale al momento, sin pedir ni buscar nada.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import {
    extractYear,
    TmdbApiClient,
    toTmdbLanguage,
} from '@iptvnator/shared/tmdb';
import type { ZenitWantedTitle } from '@iptvnator/shared/interfaces';
import type { Media, ProviderClient } from '@iptvnator/tv/util';
import type { TvModel } from './use-tv';

const DAY = 24 * 60 * 60_000;
const WAIT = 8_000;
const LIMIT = 18;

type Kind = 'movie' | 'series';
/** Lo encontrado, lo más visto primero: `['movie', '123']`. */
export interface TrendingFound {
    at: number;
    /** Lista e idioma con los que se buscó. */
    of: string;
    items: [Kind, string][];
}
type Client = ProviderClient & {
    zenitMatch?(
        kind: Kind,
        wanted: readonly ZenitWantedTitle[],
        stopped: () => boolean
    ): Promise<Map<number, string>>;
    zenitByIds?(kind: Kind, ids: readonly string[]): Media[];
};

const storageKey = () => {
    try {
        return `zenit.trending:${localStorage.getItem('family.user') ?? ''}`;
    } catch {
        return 'zenit.trending:';
    }
};

function read(of: string): TrendingFound | undefined {
    try {
        const kept = JSON.parse(
            localStorage.getItem(storageKey()) || 'null'
        ) as TrendingFound | null;
        return kept?.of === of && Array.isArray(kept.items) ? kept : undefined;
    } catch {
        return undefined;
    }
}

function write(found: TrendingFound): void {
    try {
        localStorage.setItem(storageKey(), JSON.stringify(found));
    } catch {
        /* sin espacio: se buscará otra vez al abrir */
    }
}

/** Pide lo más visto y lo busca en la lista; nada si se corta o falla TMDB. */
export async function findTrending(
    client: Client,
    tmdb: { apiKey: string; language: string },
    signal: AbortSignal
): Promise<[Kind, string][] | undefined> {
    const api = new TmdbApiClient(signal);
    const language = toTmdbLanguage(tmdb.language);
    const lists = await Promise.all(
        (['movie', 'tv'] as const).map((type) =>
            api.getTrending(type, language, tmdb.apiKey.trim())
        )
    );
    const ranked: { item: [Kind, string]; popularity: number }[] = [];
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
    const client = tv.guideClient as Client | undefined;
    const { enabled, apiKey, language } = tv.data.tmdb;
    const of = `${tv.data.activeId} ${language}`;
    const on = enabled && !!apiKey.trim() && !!client?.zenitMatch;
    // Con lo de Inicio en pantalla, las listas ya están en memoria.
    const loaded =
        tv.home.some((m) => m.kind === 'movie') &&
        tv.home.some((m) => m.kind === 'series');
    const [found, setFound] = useState(() => read(of));
    const playing = !!tv.playing;

    useEffect(() => {
        const kept = read(of);
        setFound(kept);
        if (!on || !loaded || playing) return;
        const age = Date.now() - (kept?.at ?? 0);
        // Un reloj que se ha movido hacia atrás también cuenta como caducado.
        if (kept && age >= 0 && age < DAY) return;
        const job = new AbortController();
        const timer = setTimeout(() => {
            void findTrending(client, { apiKey, language }, job.signal)
                .then((items) => {
                    if (!items) return;
                    const next = { at: Date.now(), of, items };
                    write(next);
                    setFound(next);
                })
                .catch(() => undefined);
        }, WAIT);
        return () => {
            clearTimeout(timer);
            job.abort();
        };
    }, [client, on, of, apiKey, language, loaded, playing]);

    const revisions = `${client?.revision?.('movie')} ${client?.revision?.('series')}`;
    return useMemo(() => {
        if (!on || !loaded || !client?.zenitByIds || found?.of !== of)
            return [];
        const media = new Map<string, Media>();
        for (const kind of ['movie', 'series'] as const) {
            const ids = found.items
                .filter((item) => item[0] === kind)
                .map((item) => item[1]);
            for (const item of client.zenitByIds(kind, ids))
                media.set(`${kind}:${item.providerId}`, item);
        }
        return found.items
            .map(([kind, id]) => media.get(`${kind}:${id}`))
            .filter((item): item is Media => !!item);
    }, [client, on, of, loaded, found, revisions]);
}
