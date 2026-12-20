/**
 * Zenit Play: capítulos nuevos en «Seguir viendo» (tele, Mac y Windows).
 *
 * Si de una serie viste el último capítulo que había (el último de la última
 * temporada) y después llegan capítulos nuevos, la serie vuelve sola a «Seguir
 * viendo» con el capítulo siguiente. Solo esas: si la dejaste a medias o te
 * saltaste capítulos, no se toca (de eso ya se encarga «Seguir viendo»).
 *
 * Cómo se sabe que estabas al día: o ya se vio aquí que no había más (`d: 1`),
 * o el capítulo siguiente lo subió el proveedor después de que vieras el último
 * (campo `added` de `get_series_info`).
 *
 * Para que la app no vaya peor: se mira como mucho cada 6 horas, nunca mientras
 * se ve algo, una serie cada vez con pausa entre una y otra, como mucho 15 series
 * por vuelta, y una serie al día se vuelve a mirar como mucho cada 12 horas. Las
 * que ya se sabe que no estaban al día no se vuelven a mirar hasta que veas otro
 * capítulo. Lo que se apunta va en este aparato (`zenit.aldia:<usuario~perfil>`);
 * lo que vuelve a «Seguir viendo» llega a los demás con la sincronización.
 */
import { syncUser } from './zenit-profiles';

export interface NewEpisodesPosition {
    item: { id: string; kind: string };
    seconds: number;
    duration: number;
    updated: number;
    watched?: boolean;
    reset?: boolean;
}

export interface NewEpisodesDeps {
    /** «Por dónde vas» de todo lo visto (el documento sincronizado). */
    positions(): Record<string, NewEpisodesPosition> | undefined;
    /** Respuesta de `get_series_info` del proveedor para esa serie. */
    seriesInfo(seriesId: string): Promise<unknown>;
    /** Se está viendo algo (o la app no está a la vista): no se mira ahora. */
    busy(): boolean;
    /** Vuelve a poner la serie en «Seguir viendo». */
    surface(seriesId: string, last: NewEpisodesPosition): Promise<boolean>;
}

interface SeriesMark {
    /** Último capítulo visto cuando se miró. */
    e: string;
    /** 1 = estaba al día (no había más); 0 = no hay que avisar. */
    d: 0 | 1;
    /** Cuándo se miró. */
    c: number;
}

interface State {
    run: number;
    s: Record<string, SeriesMark>;
}

const HOUR = 3_600_000;
const RUN_EVERY = 6 * HOUR;
const RECHECK = 12 * HOUR;
const MAX_FETCH = 15;
const MAX_SURFACE = 3;
const GAP_MS = 3_000;
/** Series vistas por última vez hace más de esto no se miran. */
const MAX_AGE = 400 * 24 * HOUR;
/** Cuánto se marca la tarjeta como «capítulo nuevo». */
const FRESH_FOR = 14 * 24 * HOUR;

const stateKey = () => `zenit.aldia:${syncUser()}`;
const freshKey = () => `zenit.aldia.nuevo:${syncUser()}`;

function readJson<T>(key: string, fallback: T): T {
    try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
        return fallback;
    }
}

function writeJson(key: string, value: unknown): void {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* sin espacio */
    }
}

/** ["zenit","xtream","episode","serie:temporada:capítulo"] → partes. */
export function parseEpisodeId(id: string): { series: string; season: number; episode: string } | undefined {
    try {
        const parts = JSON.parse(id) as unknown[];
        if (!Array.isArray(parts) || parts[2] !== 'episode') return undefined;
        const [series, season, episode] = String(parts[3] ?? '').split(':');
        if (!series || !episode) return undefined;
        return { series, season: Number(season) || 0, episode };
    } catch {
        return undefined;
    }
}

export function isWatched(p: NewEpisodesPosition): boolean {
    if (p.reset) return false;
    if (p.watched) return true;
    if (!(p.duration > 0) || !Number.isFinite(p.seconds)) return false;
    return Math.round((p.seconds / p.duration) * 100) >= 90;
}

export interface SeriesEpisode {
    id: string;
    season: number;
    episode: number;
    /** Cuándo lo subió el proveedor (ms); 0 si no lo dice. */
    added: number;
}

/** Los capítulos de `get_series_info` en orden (sin especiales si hay temporadas). */
export function orderedEpisodes(info: unknown): SeriesEpisode[] {
    const seasons = ((info ?? {}) as { episodes?: unknown }).episodes;
    if (!seasons || typeof seasons !== 'object') return [];
    const out: SeriesEpisode[] = [];
    for (const [key, list] of Object.entries(seasons as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        for (const row of list as Record<string, unknown>[]) {
            if (!row || typeof row !== 'object' || row.id == null) continue;
            const added = Number(row.added);
            out.push({
                id: String(row.id),
                season: Number(row.season ?? key) || 0,
                episode: Number(row.episode_num) || 0,
                added: Number.isFinite(added) && added > 0 ? (added < 1e12 ? added * 1000 : added) : 0,
            });
        }
    }
    out.sort((a, b) => a.season - b.season || a.episode - b.episode);
    return out.some((e) => e.season > 0) ? out.filter((e) => e.season !== 0) : out;
}

/**
 * ¿Hay que avisar? `last` es el último capítulo visto de la serie, `mark` lo
 * apuntado la vez anterior. Devuelve el resultado y lo que se apunta ahora.
 */
export function judgeSeries(
    last: NewEpisodesPosition,
    episodes: SeriesEpisode[],
    mark: SeriesMark | undefined,
    now = Date.now()
): { surface: boolean; mark: SeriesMark } | undefined {
    const parsed = parseEpisodeId(last.item.id);
    if (!parsed || !episodes.length) return undefined;
    const index = episodes.findIndex((e) => e.id === parsed.episode);
    if (index < 0) return { surface: false, mark: { e: last.item.id, d: 0, c: now } };
    const after = episodes.slice(index + 1);
    if (!after.length) return { surface: false, mark: { e: last.item.id, d: 1, c: now } };
    const wasUpToDate = mark?.e === last.item.id && mark.d === 1;
    const addedLater = after[0].added > 0 && after[0].added > last.updated;
    return { surface: wasUpToDate || addedLater, mark: { e: last.item.id, d: 0, c: now } };
}

/** El último capítulo visto (terminado) de cada serie. */
export function lastWatchedBySeries(
    positions: Record<string, NewEpisodesPosition>,
    now = Date.now()
): [string, NewEpisodesPosition][] {
    const newest = new Map<string, NewEpisodesPosition>();
    for (const p of Object.values(positions)) {
        if (p?.item?.kind !== 'episode' || p.reset) continue;
        const parsed = parseEpisodeId(p.item.id);
        if (!parsed) continue;
        const have = newest.get(parsed.series);
        if (!have || p.updated > have.updated) newest.set(parsed.series, p);
    }
    return [...newest]
        .filter(([, p]) => isWatched(p) && p.updated > now - MAX_AGE && parseEpisodeId(p.item.id)!.season !== 0)
        .sort((a, b) => b[1].updated - a[1].updated);
}

let running = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Una vuelta (si toca). */
export async function checkNewEpisodes(deps: NewEpisodesDeps): Promise<void> {
    if (running || !syncUser()) return;
    const state = readJson<State>(stateKey(), { run: 0, s: {} });
    const now = Date.now();
    if (now - (state.run || 0) < RUN_EVERY || deps.busy()) return;
    const positions = deps.positions();
    if (!positions) return;
    running = true;
    let pending = false;
    try {
        const series = lastWatchedBySeries(positions, now);
        let fetched = 0;
        let surfaced = 0;
        for (const [id, last] of series) {
            const mark = state.s[id];
            if (mark && mark.e === last.item.id && (mark.d === 0 || now - mark.c < RECHECK)) continue;
            if (fetched >= MAX_FETCH || surfaced >= MAX_SURFACE || deps.busy()) {
                pending = true;
                break;
            }
            if (fetched) await sleep(GAP_MS);
            if (deps.busy()) {
                pending = true;
                break;
            }
            fetched++;
            let episodes: SeriesEpisode[];
            try {
                episodes = orderedEpisodes(await deps.seriesInfo(id));
            } catch {
                continue; // sin conexión o la serie ya no está: se intenta otra vez más adelante
            }
            const verdict = judgeSeries(last, episodes, mark, Date.now());
            if (!verdict) continue;
            if (verdict.surface) {
                const ok = await deps.surface(id, last).catch(() => false);
                if (!ok) continue;
                surfaced++;
                const fresh = readJson<Record<string, number>>(freshKey(), {});
                fresh[id] = Date.now();
                for (const [k, at] of Object.entries(fresh)) if (Date.now() - at > FRESH_FOR) delete fresh[k];
                writeJson(freshKey(), fresh);
            }
            state.s[id] = verdict.mark;
        }
        // Lo que ya no se ve (borrado o muy viejo) no hace falta guardarlo.
        const keep = new Set(series.map(([id]) => id));
        for (const id of Object.keys(state.s)) if (!keep.has(id)) delete state.s[id];
        // Si quedan series por mirar, la siguiente vuelta va dentro de 15 min.
        state.run = pending ? now - RUN_EVERY + 15 * 60_000 : now;
        writeJson(stateKey(), state);
    } finally {
        running = false;
    }
}

/** ¿Esta serie ha vuelto a «Seguir viendo» por un capítulo nuevo hace poco? */
export function isFreshSeries(seriesId: string): boolean {
    const at = readJson<Record<string, number>>(freshKey(), {})[seriesId];
    return !!at && Date.now() - at < FRESH_FOR;
}

/** Id de serie a partir del id de la serie o de un capítulo. */
export function seriesIdOf(id: string | undefined): string | undefined {
    if (!id) return undefined;
    try {
        const parts = JSON.parse(id) as unknown[];
        if (parts[2] === 'series') return String(parts[3]);
        if (parts[2] === 'episode') return String(parts[3] ?? '').split(':')[0] || undefined;
    } catch {
        /* nada */
    }
    return undefined;
}
