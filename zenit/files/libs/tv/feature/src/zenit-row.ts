/**
 * Zenit Play: filas de Inicio que salen de TMDB y enseñan solo lo que está en
 * la lista («Tendencias de la semana» y «Recomendaciones para ti»).
 *
 * Se piden un poco después de que Inicio esté cargado y se buscan en la lista
 * que la tele ya tiene en memoria. Se guardan solo los números de lo
 * encontrado: al abrir otra vez ese día la fila sale al momento, sin pedir ni
 * buscar nada.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ZenitWantedTitle } from '@iptvnator/shared/interfaces';
import type { Media, ProviderClient } from '@iptvnator/tv/util';
import type { TvModel } from './use-tv';

const DAY = 24 * 60 * 60_000;

export type Kind = 'movie' | 'series';
/** Lo encontrado, por orden: `['movie', '123']`. */
export type FoundItem = [Kind, string];
interface Found {
    at: number;
    /** Lista, idioma y lo demás con lo que se buscó. */
    of: string;
    items: FoundItem[];
}
export type ListClient = ProviderClient & {
    zenitMatch?(
        kind: Kind,
        wanted: readonly ZenitWantedTitle[],
        stopped: () => boolean
    ): Promise<Map<number, string>>;
    zenitByIds?(kind: Kind, ids: readonly string[]): Media[];
};

interface RowSource {
    /** Nombre con el que se guarda, distinto para cada fila y usuario. */
    store: string;
    /** Si cambia, lo guardado ya no vale. */
    of: string;
    /** Falso si no hay nada que pedir. */
    ready: boolean;
    wait: number;
    find(
        client: ListClient,
        signal: AbortSignal
    ): Promise<FoundItem[] | undefined>;
}

export const zenitUser = () => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};

function read(store: string, of: string): Found | undefined {
    try {
        const kept = JSON.parse(
            localStorage.getItem(store) || 'null'
        ) as Found | null;
        return kept?.of === of && Array.isArray(kept.items) ? kept : undefined;
    } catch {
        return undefined;
    }
}

function write(store: string, found: Found): void {
    try {
        localStorage.setItem(store, JSON.stringify(found));
    } catch {
        /* sin espacio: se buscará otra vez al abrir */
    }
}

export function useZenitRow(
    tv: Pick<TvModel, 'data' | 'guideClient' | 'home' | 'playing'>,
    { store, of, ready, wait, find }: RowSource
): Media[] {
    const client = tv.guideClient as ListClient | undefined;
    const { enabled, apiKey } = tv.data.tmdb;
    const on = ready && enabled && !!apiKey.trim() && !!client?.zenitMatch;
    // Con lo de Inicio en pantalla, las listas ya están en memoria.
    const loaded =
        tv.home.some((m) => m.kind === 'movie') &&
        tv.home.some((m) => m.kind === 'series');
    const [found, setFound] = useState(() => read(store, of));
    const playing = !!tv.playing;

    useEffect(() => {
        const kept = read(store, of);
        setFound(kept);
        if (!on || !client || !loaded || playing) return;
        const age = Date.now() - (kept?.at ?? 0);
        // Un reloj que se ha movido hacia atrás también cuenta como caducado.
        if (kept && age >= 0 && age < DAY) return;
        const job = new AbortController();
        const timer = setTimeout(() => {
            void find(client, job.signal)
                .then((items) => {
                    if (!items || job.signal.aborted) return;
                    const next = { at: Date.now(), of, items };
                    write(store, next);
                    setFound(next);
                })
                .catch(() => undefined);
        }, wait);
        return () => {
            clearTimeout(timer);
            job.abort();
        };
    }, [client, on, store, of, apiKey, loaded, playing]);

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
