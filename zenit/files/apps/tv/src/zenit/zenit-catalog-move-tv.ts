/**
 * Zenit Play (tele): busca en la lista del proveedor nuevo lo que estabas
 * viendo (ver apps/web/src/zenit-catalog-move.ts).
 *
 * Usa las mismas listas que la app ya baja y guarda para Películas, Series y
 * TV en directo: no descarga nada aparte. Solo se usa una vez por cambio de
 * proveedor.
 */
import type { Kind, Media, ProviderClient } from '@iptvnator/tv/util';
import {
    matchRows,
    yearOf,
    type CatalogFinder,
    type EpisodeHit,
    type FindKind,
    type Hit,
} from '../../../web/src/zenit-catalog-move';

type Row = Record<string, unknown>;

/** El proveedor Xtream de la app (lo deja en window use-provider.ts al conectar). */
interface ZenitXtream extends ProviderClient {
    zenitRows(kind: Kind, signal: AbortSignal): Promise<Row[]>;
    zenitMedia(raw: Row, kind: Kind): Media;
}

const provider = (): ZenitXtream | undefined => {
    const p = (globalThis as unknown as { __zenitProvider?: ZenitXtream }).__zenitProvider;
    return p && typeof p.zenitRows === 'function' ? p : undefined;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Espera (hasta 1 min) a que la app esté conectada con el proveedor. */
export async function tvCatalogFinder(): Promise<CatalogFinder | null> {
    for (let i = 0; i < 60 && !provider(); i++) await wait(1000);
    const p = provider();
    if (!p) return null;
    // Que primero se pinte Inicio con calma.
    await wait(5000);
    const signal = new AbortController().signal;
    return {
        async find(kind: FindKind, wanted) {
            const now = provider();
            if (!now) return null;
            let rows: Row[];
            try {
                rows = await now.zenitRows(kind, signal);
            } catch (error) {
                console.warn('[zenit] No se ha podido leer la lista nueva', error);
                return null;
            }
            const hits = await matchRows(rows ?? [], kind, wanted);
            for (const hit of hits.values()) if (hit.raw) hit.media = now.zenitMedia(hit.raw, kind);
            return hits;
        },
        async episodes(series: Hit): Promise<EpisodeHit[] | null> {
            const now = provider();
            if (!now || !series.raw) return null;
            const media = series.media ? (series.media as Media) : now.zenitMedia(series.raw, 'series');
            const list = await now.episodes(media, signal);
            return list.map((e) => {
                const parts = JSON.parse(e.id) as string[];
                const seasonKey = String(parts[3] ?? '').split(':')[1] ?? String(e.season ?? '');
                return {
                    providerId: e.providerId,
                    season: Number(e.season),
                    episode: Number(e.episode),
                    seasonKey,
                    raw: e.raw,
                    media: { ...e, seriesYear: e.seriesYear ?? yearOf(media.year) },
                };
            });
        },
    };
}
