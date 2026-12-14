/**
 * Zenit Play: «Seguir viendo», favoritos e historial cuando el administrador
 * cambia de proveedor a un usuario.
 *
 * Cada proveedor numera sus películas, series y canales a su manera: con el
 * proveedor nuevo, lo guardado apunta a números que ya no son (o que son otra
 * cosa). Aquí se busca cada título en la lista nueva (por nombre y año, y en
 * las series también temporada y episodio) y se cambia por el suyo, con el
 * mismo minuto. Lo que no está en la lista nueva se quita sin avisar.
 *
 * Se hace una sola vez por cambio y en segundo plano (la búsqueda va a trozos,
 * dejando respirar a la interfaz). El primer aparato que lo hace deja en el
 * documento sincronizado qué se ha cambiado por qué, y los demás lo reutilizan.
 *
 * Común a la tele (apps/tv/src/zenit/zenit-catalog-move-tv.ts) y a Mac/Windows
 * (zenit-catalog-move-desktop.ts).
 */
import { savedServerList } from './zenit-servers';

type Row = Record<string, unknown>;

/** Lo mínimo de un elemento guardado (igual en la tele y en el escritorio). */
export interface MoveMedia {
    id: string;
    providerId: string;
    kind: string;
    title: string;
    year?: string;
    seriesTitle?: string;
    seriesYear?: string;
    season?: number;
    episode?: number;
    parentId?: string;
    parentSeries?: { title?: string; year?: string };
    raw?: Row;
}

interface ProgressLike<M extends MoveMedia = MoveMedia> {
    item: M;
    updated: number;
    revision?: number;
}

interface FavLike<M extends MoveMedia = MoveMedia> {
    on: boolean;
    at: number;
    media?: M;
}

/** Qué lista es la de los datos y, tras un cambio, qué se cambió por qué. */
export interface CatalogMark {
    /** Servidores del proveedor (sin http ni puerto), separados por «|». */
    key: string;
    /** Lista de antes del último cambio. */
    from?: string;
    at: number;
    /** id de antes → id nuevo ('' = no está en la lista nueva). */
    moves?: Record<string, string>;
}

export interface MoveDoc<M extends MoveMedia = MoveMedia> {
    favorites: Record<string, FavLike<M>>;
    positions: Record<string, ProgressLike<M>>;
    history: ProgressLike<M>[];
    tombs?: { cleared: number; removed: Record<string, number> };
    src?: CatalogMark;
}

/** Lo que se busca en la lista nueva. */
export interface Wanted {
    oldId: string;
    providerId: string;
    title: string;
    year?: string;
    tmdb?: string;
}

/** Lo encontrado: su número en la lista nueva y, si hay, la fila o el elemento completo. */
export interface Hit {
    providerId: string;
    raw?: Row;
    media?: MoveMedia;
}

export interface EpisodeHit extends Hit {
    season: number;
    episode: number;
    /** Temporada tal como la numera el proveedor (forma parte del id). */
    seasonKey: string;
}

export type FindKind = 'movie' | 'series' | 'live';

export interface CatalogFinder {
    /** Busca en la lista nueva. null = ahora no se puede (se intentará más tarde). */
    find(kind: FindKind, wanted: Wanted[]): Promise<Map<string, Hit> | null>;
    /** Episodios de una serie de la lista nueva (null si no se pueden leer). */
    episodes(series: Hit): Promise<EpisodeHit[] | null>;
}

/** Nuevo destino de un elemento (null = no está en la lista nueva). */
export interface MoveRef {
    id: string;
    raw?: Row;
    media?: MoveMedia;
}
export type Moves = Record<string, MoveRef | null>;

const MAX_ITEMS = 600;
const MAX_SERIES = 60;
const MAX_MOVES_SAVED = 600;

// ---------------------------------------------------------------- qué lista es

const hostOf = (server: string): string => {
    try {
        return new URL(server).hostname.toLowerCase();
    } catch {
        return server.toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[:/].*$/, '');
    }
};

/** La lista actual de este aparato: los servidores del proveedor ('' si no es Xtream). */
export function catalogKeyOf(servers: string[]): string {
    return [...new Set(servers.map(hostOf).filter(Boolean))].sort().join('|');
}
export const currentCatalogKey = (): string => catalogKeyOf(savedServerList());

/**
 * Misma lista si comparten algún servidor: así añadir o quitar un servidor de
 * reserva del mismo proveedor no cuenta como cambio.
 */
export function sameCatalog(a: string | undefined, b: string | undefined): boolean {
    if (!a || !b) return true;
    if (a === b) return true;
    const mine = new Set(a.split('|'));
    return b.split('|').some((h) => mine.has(h));
}

const userKey = () => {
    try {
        return `zenit.catalog.key:${localStorage.getItem('family.user') ?? ''}`;
    } catch {
        return 'zenit.catalog.key:';
    }
};
/** La lista a la que pertenece lo guardado en este aparato. */
export function localCatalogKey(): string {
    try {
        return localStorage.getItem(userKey()) ?? '';
    } catch {
        return '';
    }
}
export function setLocalCatalogKey(key: string): void {
    try {
        localStorage.setItem(userKey(), key);
    } catch {
        /* sin espacio */
    }
}

// ---------------------------------------------------------------- títulos

const QUALITY =
    '4k|uhd|fhd|hd|sd|hq|lq|1080p?|720p?|2160p?|480p?|hevc|h\\.?265|x265|h\\.?264|x264|hdr|multi|multisub|dual|vose|vos|vo|sub|subs|subtitulad[ao]s?|lat|latino|cast|castellano|esp|espanol|spa|3d|imax';
const PREFIX = new RegExp(`^\\s*(?:[a-z]{2,3}|${QUALITY}|vip|new|nuevo|estreno)\\s*[-:|»]+\\s*`);
const SUFFIX = new RegExp(`[\\s\\-_.]+(?:${QUALITY})$`);
const YEAR = /\b(19[2-9]\d|20[0-4]\d)\b/;

/** Año de un texto («2019», «2019-05-12», «Título (2019)»). */
export function yearOf(...values: unknown[]): string | undefined {
    for (const v of values) {
        const m = typeof v === 'string' || typeof v === 'number' ? YEAR.exec(String(v)) : null;
        if (m) return m[1];
    }
    return undefined;
}

/**
 * Nombre comparable entre proveedores: sin tildes, sin «ES -», «[4K]»,
 * «(2019)», «|MULTI|», «HD» al final… Dos proveedores suelen escribir el mismo
 * título igual una vez quitado eso.
 */
export function titleKey(title: string): string {
    let t = String(title ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[‘’´`]/g, "'");
    t = t.replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}|\|[^|]*\|/g, ' ');
    for (let i = 0; i < 4; i++) {
        const before = t;
        t = t.replace(PREFIX, '');
        if (t === before) break;
    }
    t = t.replace(/&/g, ' y ').replace(/[^a-z0-9]+/g, ' ').trim();
    for (let i = 0; i < 4; i++) {
        const before = t;
        t = t.replace(SUFFIX, '').replace(/\s+(19[2-9]\d|20[0-4]\d)$/, '').trim();
        if (t === before) break;
    }
    return t;
}

/** Palabras para buscar en el buscador de la app (Mac/Windows). */
export const searchTerm = (title: string): string => titleKey(title);

/** Elige entre los de la lista nueva con el mismo nombre: TMDB, luego año. */
export function pickCandidate<T extends { year?: string; tmdb?: string }>(
    want: { year?: string; tmdb?: string },
    candidates: T[]
): T | undefined {
    if (!candidates.length) return undefined;
    if (want.tmdb) {
        const same = candidates.find((c) => c.tmdb && c.tmdb === want.tmdb);
        if (same) return same;
    }
    if (want.year) {
        const same = candidates.find((c) => c.year === want.year);
        if (same) return same;
        // Con año distinto puede ser otra versión (un remake): solo si no hay duda.
        const noYear = candidates.filter((c) => !c.year);
        return candidates.length === 1 && noYear.length === 1 ? noYear[0] : undefined;
    }
    return candidates[0];
}

const pause = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Busca lo pedido en una lista entera (la de la tele), a trozos para no
 * bloquear la interfaz. Si el número de antes sigue siendo el mismo título,
 * se queda tal cual.
 */
export async function matchRows(
    rows: Row[],
    kind: FindKind,
    wanted: Wanted[],
    signal?: AbortSignal
): Promise<Map<string, Hit>> {
    const idField = kind === 'series' ? 'series_id' : 'stream_id';
    const byOldPid = new Map<string, Wanted[]>();
    const byKey = new Map<string, Wanted[]>();
    for (const w of wanted) {
        const key = titleKey(w.title);
        if (!key) continue;
        byOldPid.set(w.providerId, [...(byOldPid.get(w.providerId) ?? []), w]);
        byKey.set(key, [...(byKey.get(key) ?? []), w]);
    }
    const same = new Map<string, Row>();
    const candidates = new Map<string, { row: Row; year?: string; tmdb?: string }[]>();
    const CHUNK = 1500;
    for (let i = 0; i < rows.length; i++) {
        if (i % CHUNK === CHUNK - 1) {
            await pause();
            if (signal?.aborted) throw new Error('cancelado');
        }
        const row = rows[i];
        const name = String(row.name ?? row.title ?? '');
        const pid = String(row[idField] ?? row.id ?? '');
        const old = byOldPid.get(pid);
        let key: string | undefined;
        if (old) {
            key = titleKey(name);
            for (const w of old) if (titleKey(w.title) === key) same.set(w.oldId, row);
        }
        if (!name) continue;
        key ??= titleKey(name);
        if (!byKey.has(key)) continue;
        const list = candidates.get(key) ?? [];
        list.push({
            row,
            year: yearOf(row.year, row.releaseDate, row.releasedate, name),
            tmdb: row.tmdb_id ? String(row.tmdb_id) : undefined,
        });
        candidates.set(key, list);
    }
    const out = new Map<string, Hit>();
    for (const w of wanted) {
        const kept = same.get(w.oldId);
        const chosen = kept ? { row: kept } : pickCandidate(w, candidates.get(titleKey(w.title)) ?? []);
        if (!chosen) continue;
        out.set(w.oldId, {
            providerId: String(chosen.row[idField] ?? chosen.row.id ?? ''),
            raw: chosen.row,
        });
    }
    return out;
}

// ---------------------------------------------------------------- ids

export const tvId = (kind: string, id: string | number): string =>
    JSON.stringify(['zenit', 'xtream', kind, String(id)]);

function partsOf(id: string): { kind: string; raw: string } | null {
    try {
        const p = JSON.parse(id) as string[];
        return Array.isArray(p) && p.length >= 4 ? { kind: String(p[2]), raw: String(p[3]) } : null;
    } catch {
        return null;
    }
}

function wantedOf(m: MoveMedia, oldId = m.id, providerId = m.providerId): Wanted {
    const raw = m.raw ?? {};
    return {
        oldId,
        providerId,
        title: m.title,
        year: yearOf(m.year, raw.year, raw.releaseDate, raw.releasedate, m.title),
        tmdb: raw.tmdb_id ? String(raw.tmdb_id) : undefined,
    };
}

/** Todo lo que hay que buscar de un documento (sin repetir). */
export function itemsOf(doc: MoveDoc): MoveMedia[] {
    const all = new Map<string, MoveMedia>();
    const add = (m?: MoveMedia) => {
        if (m?.id && !all.has(m.id)) all.set(m.id, m);
    };
    Object.values(doc.positions ?? {}).forEach((p) => add(p.item));
    (doc.history ?? []).forEach((p) => add(p.item));
    Object.values(doc.favorites ?? {}).forEach((f) => f.on && add(f.media));
    return [...all.values()].slice(0, MAX_ITEMS);
}

/**
 * Busca en la lista nueva cada elemento. Devuelve null si ahora no se puede
 * (sin conexión, lista sin cargar…): se intenta más tarde.
 */
export async function findMoves(
    items: MoveMedia[],
    finder: CatalogFinder,
    known: Record<string, string> = {}
): Promise<Moves | null> {
    const moves: Moves = {};
    const pending: MoveMedia[] = [];
    for (const m of items) {
        if (m.id in known) moves[m.id] = known[m.id] ? { id: known[m.id] } : null;
        else pending.push(m);
    }
    const wanted: Record<FindKind, Wanted[]> = { movie: [], series: [], live: [] };
    const episodes = new Map<string, MoveMedia[]>(); // id de la serie de antes → episodios
    const seriesInfo = new Map<string, MoveMedia>();
    for (const m of pending) {
        const parts = partsOf(m.id);
        if (!parts) continue;
        if (parts.kind === 'movie' || parts.kind === 'live') wanted[parts.kind].push(wantedOf(m));
        else if (parts.kind === 'series') {
            wanted.series.push(wantedOf(m));
            seriesInfo.set(m.providerId, m);
        } else if (parts.kind === 'episode') {
            const seriesPid = parts.raw.split(':')[0];
            if (!seriesPid) continue;
            episodes.set(seriesPid, [...(episodes.get(seriesPid) ?? []), m]);
        }
    }
    // Series de los episodios (con el nombre de la serie, no el del episodio).
    const seriesWanted = new Map(wanted.series.map((w) => [w.providerId, w]));
    for (const [seriesPid, eps] of [...episodes].slice(0, MAX_SERIES)) {
        if (seriesWanted.has(seriesPid)) continue;
        const e = eps.find((x) => x.seriesTitle || x.parentSeries?.title) ?? eps[0];
        const title = e.seriesTitle || e.parentSeries?.title || seriesInfo.get(seriesPid)?.title;
        if (!title) continue;
        const w: Wanted = {
            oldId: tvId('series', seriesPid),
            providerId: seriesPid,
            title,
            year: yearOf(e.seriesYear, e.parentSeries?.year, title),
        };
        seriesWanted.set(seriesPid, w);
        wanted.series.push(w);
    }
    const found = new Map<string, Hit>();
    for (const kind of ['series', 'movie', 'live'] as FindKind[]) {
        if (!wanted[kind].length) continue;
        const hits = await finder.find(kind, wanted[kind]);
        if (!hits) return null;
        hits.forEach((hit, oldId) => found.set(oldId, hit));
    }
    for (const m of pending) {
        const parts = partsOf(m.id);
        if (!parts || parts.kind === 'episode') continue;
        const hit = found.get(m.id);
        moves[m.id] = hit?.providerId ? { id: tvId(parts.kind, hit.providerId), raw: hit.raw, media: hit.media } : null;
    }
    // Episodios: misma temporada y número en la serie nueva.
    let fetched = 0;
    for (const [seriesPid, eps] of episodes) {
        const hit = found.get(tvId('series', seriesPid));
        let list: EpisodeHit[] | null = null;
        if (hit?.providerId && fetched < MAX_SERIES) {
            fetched++;
            list = await finder.episodes(hit).catch(() => null);
            await pause(150);
        }
        for (const e of eps) {
            const match = list?.find((x) => x.season === Number(e.season) && x.episode === Number(e.episode));
            moves[e.id] =
                match && hit
                    ? {
                          id:
                              match.media?.id ??
                              tvId('episode', `${hit.providerId}:${match.seasonKey}:${match.providerId}`),
                          raw: match.raw,
                          media: match.media,
                      }
                    : null;
        }
    }
    return moves;
}

// ---------------------------------------------------------------- cambiar los datos

/** El elemento con su número nuevo (y sin lo que traía del proveedor de antes). */
export function movedItem<M extends MoveMedia>(item: M, ref: MoveRef): M {
    const base = { ...item, parentSeries: undefined, metadata: undefined } as M & { metadata?: unknown };
    if (ref.media) {
        const media = { ...base, ...(ref.media as Partial<M>), id: ref.id } as M;
        // Lo que se ve (título del episodio, carátula) puede venir mejor de la lista nueva.
        if (!media.seriesTitle && item.seriesTitle) media.seriesTitle = item.seriesTitle;
        return media;
    }
    const parts = partsOf(ref.id);
    const raw = parts?.raw ?? '';
    const [series, , episode] = raw.split(':');
    const out = {
        ...base,
        id: ref.id,
        providerId: parts?.kind === 'episode' ? episode : raw,
        raw: ref.raw ?? {},
    } as M;
    if (parts?.kind === 'episode') out.parentId = tvId('series', series);
    delete (out as { parentSeries?: unknown }).parentSeries;
    delete (out as { metadata?: unknown }).metadata;
    return out;
}

const later = (a: { updated: number; revision?: number }, b?: { updated: number; revision?: number }) =>
    !b || ((a.revision ?? 0) !== (b.revision ?? 0) ? (a.revision ?? 0) > (b.revision ?? 0) : a.updated > b.updated);

/**
 * El documento con los números nuevos. Todo lo de la lista de antes que no
 * se ha encontrado se quita (con el proveedor nuevo no se podría ver, o sería
 * otra cosa).
 */
export function remapDoc<D extends MoveDoc>(doc: D, moves: Moves): D {
    const to = (id: string) => moves[id] ?? null;
    type P = D['history'][number];
    const positions: Record<string, P> = {};
    for (const [id, p] of Object.entries(doc.positions ?? {})) {
        const ref = to(id);
        if (!ref) continue;
        const moved = { ...p, item: movedItem(p.item, ref) };
        if (later(moved, positions[ref.id])) positions[ref.id] = moved;
    }
    const history = new Map<string, P>();
    for (const p of doc.history ?? []) {
        const ref = to(p.item.id);
        if (!ref) continue;
        const moved = { ...p, item: movedItem(p.item, ref) };
        if (later(moved, history.get(ref.id))) history.set(ref.id, moved);
    }
    type F = D['favorites'][string];
    const favorites: Record<string, F> = {};
    for (const [id, f] of Object.entries(doc.favorites ?? {})) {
        const ref = f.on && f.media ? to(id) : null;
        if (!ref || !f.media) continue;
        if (!favorites[ref.id] || favorites[ref.id].at < f.at)
            favorites[ref.id] = { ...f, media: movedItem(f.media, ref) } as F;
    }
    const out = {
        ...doc,
        favorites,
        positions,
        history: [...history.values()].sort((a, b) => b.updated - a.updated),
    } as D;
    if (doc.tombs) {
        const removed: Record<string, number> = {};
        for (const [id, at] of Object.entries(doc.tombs.removed ?? {})) {
            const ref = to(id);
            if (ref) removed[ref.id] = Math.max(removed[ref.id] ?? 0, at);
        }
        out.tombs = { cleared: doc.tombs.cleared ?? 0, removed };
    }
    return out;
}

function savedMoves(moves: Moves): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [id, ref] of Object.entries(moves).slice(0, MAX_MOVES_SAVED)) out[id] = ref?.id ?? '';
    return out;
}

export interface MoveResult<D> {
    mine: D;
    remote: D;
    /** Lo guardado en este aparato era de la lista de antes: hay que sustituirlo entero. */
    localMoved: boolean;
    /** Marca para el documento que se sube. */
    mark: CatalogMark;
    key: string;
}

/**
 * Antes de juntar lo de este aparato con lo del panel: si alguno es de la
 * lista de antes, se pasa a la nueva. 'wait' = hace falta buscar y ahora no
 * se puede (se sincroniza más tarde, sin mezclar listas).
 */
export async function moveIfNeeded<D extends MoveDoc>(
    mine: D,
    remote: D,
    key: string,
    finder: () => Promise<CatalogFinder | null>
): Promise<MoveResult<D> | 'wait'> {
    let localKey = localCatalogKey();
    if (!localKey) {
        // Primera vez con esta versión: lo guardado es de la lista actual.
        localKey = key;
        setLocalCatalogKey(key);
    }
    const remoteKey = remote.src?.key ?? localKey;
    const localOld = !sameCatalog(localKey, key);
    const remoteOld = !sameCatalog(remoteKey, key);
    if (!localOld && !remoteOld) {
        if (localKey !== key) setLocalCatalogKey(key);
        const mark: CatalogMark =
            remote.src && remote.src.key === key ? remote.src : { ...(remote.src ?? {}), key, at: remote.src?.at ?? Date.now() };
        return { mine, remote, localMoved: false, mark, key };
    }
    const f = await finder();
    if (!f) return 'wait';
    // Lo que ya buscó otro aparato desde la misma lista de antes.
    const reuse = (from: string) =>
        remote.src && !remoteOld && remote.src.moves && sameCatalog(remote.src.from, from) ? remote.src.moves : {};
    let localMoves: Moves = {};
    let remoteMoves: Moves = {};
    if (localOld && remoteOld && sameCatalog(localKey, remoteKey)) {
        const items = [...new Map([...itemsOf(mine), ...itemsOf(remote)].map((m) => [m.id, m])).values()];
        const moves = await findMoves(items, f);
        if (!moves) return 'wait';
        localMoves = remoteMoves = moves;
    } else {
        if (localOld) {
            const moves = await findMoves(itemsOf(mine), f, reuse(localKey));
            if (!moves) return 'wait';
            localMoves = moves;
        }
        if (remoteOld) {
            const moves = await findMoves(itemsOf(remote), f);
            if (!moves) return 'wait';
            remoteMoves = moves;
        }
    }
    const moves = { ...remoteMoves, ...localMoves };
    const found = Object.values(moves).filter(Boolean).length;
    console.info(`[zenit] Proveedor nuevo: ${found} de ${Object.keys(moves).length} encontrados en la lista nueva`);
    return {
        mine: localOld ? remapDoc(mine, localMoves) : mine,
        remote: remoteOld ? remapDoc(remote, remoteMoves) : remote,
        localMoved: localOld,
        mark: {
            key,
            from: localOld ? localKey : remoteKey,
            at: Date.now(),
            moves: savedMoves(localOld ? localMoves : remoteMoves),
        },
        key,
    };
}

/** Si el documento que se sube ha cambiado de lista o de marca. */
export const markChanged = (a?: CatalogMark, b?: CatalogMark): boolean =>
    (a?.key ?? '') !== (b?.key ?? '') || (a?.at ?? 0) !== (b?.at ?? 0);
