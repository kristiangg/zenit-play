/**
 * Zenit Play: enlace con Simkl (y, a través de Simkl, con Sofa Time y otras
 * apps de seguimiento). Común a la tele, Mac y Windows.
 *
 * - Cada perfil vincula SU cuenta de Simkl con un código (simkl.com/pin).
 * - Lo que se acaba de ver en Zenit se marca como visto en Simkl.
 * - Los favoritos de pelis y series pasan a «Pendientes» (Plan to Watch) de
 *   Simkl si allí no están ya en ninguna lista.
 * - Lo que hay en «Pendientes» de Simkl y está en tu lista pasa a favoritos.
 * - Solo se reflejan las bajas confirmadas. Nunca se borra el historial visto.
 *
 * El vínculo (el permiso que da Simkl) va dentro del documento sincronizado y
 * cifrado del perfil, así basta con vincular en un aparato. Todo va directo
 * del aparato a Simkl: el panel no ve nada. Se habla con Simkl después de cada
 * sincronización y como mucho cada 15 min (sus normas), salvo cuando hay algo
 * recién visto o se pide a mano.
 */
import { activeProfile, syncUser } from './zenit-profiles';
import { ZENIT_TMDB } from './zenit-build';

const CLIENT_ID = 'eefe5ee5a16265fe3b762605df4518bc049ac2d2a1e832da34f3cacebaeb7cd2';
const API = 'https://api.simkl.com';
const QUERY = `client_id=${CLIENT_ID}&app-name=zenit-play&app-version=1.0`;
const EVERY = 15 * 60 * 1000;
// Lo que no está en tu lista se vuelve a buscar una vez al día (por si lo han subido).
const RETRY_MISSING = 86400e3;
const MAP_MAX = 3000;

// ---------------------------------------------------------------- formato (igual en todas las apps)

/** Lo mínimo que hace falta de un elemento del documento sincronizado. */
export interface SimklMedia {
    id: string;
    kind: string;
    title: string;
    year?: string;
    seriesTitle?: string;
    seriesYear?: string;
    season?: number;
    episode?: number;
    parentSeries?: { title?: string; year?: string; raw?: Record<string, unknown> };
    raw?: Record<string, unknown>;
}
export interface SimklProgress {
    item: SimklMedia;
    seconds: number;
    duration: number;
    updated: number;
    watched?: boolean;
    reset?: boolean;
}
export interface SimklDoc {
    favorites: Record<string, { on: boolean; at: number; media?: SimklMedia }>;
    positions: Record<string, SimklProgress>;
    history: SimklProgress[];
}

/** Lo que va en el documento sincronizado del perfil. */
export interface SimklShared {
    /** Hora del último vincular / desvincular (gana la más reciente). */
    at: number;
    tok?: { a: string; r: string; e: number } | null;
    name?: string;
    /** Vistos enviados por la primera versión (ya no se usa: ver `done`). */
    sent?: Record<string, number>;
    /** Vistos ya enviados a Simkl (id → hora). Solo los que Simkl reconoció. */
    done?: Record<string, number>;
    /** Favoritos ya tratados (id → hora). */
    fav?: Record<string, number>;
    /** Pendientes de Simkl ya pasados a favoritos (id de Simkl → hora). */
    imp?: Record<string, number>;
}

/** Un título del catálogo de este aparato, para pasar pendientes a favoritos. */
export interface SimklCandidate {
    title: string;
    year?: string | number;
    tmdb?: number;
    /** Lo pone en favoritos (false si no se ha podido). */
    add(): Promise<boolean>;
}
export type SimklCatalog = (kind: 'movie' | 'series') => Promise<SimklCandidate[]>;

// ---------------------------------------------------------------- guardado local

const key = () => `zenit.simkl:${syncUser()}`;
// «2»: la primera versión bajaba la biblioteca sin títulos (ids_only) y daba por
// no encontrado casi todo; con claves nuevas se vuelve a mirar todo.
const libKey = () => `zenit.simkl.lib2:${syncUser()}`;
const missKey = () => `zenit.simkl.miss2:${syncUser()}`;
// «2»: la primera versión no probaba con TMDB y apuntaba como «no está» títulos en español.
const OLD_ID_CACHE = 'zenit.simkl.ids';
const ID_CACHE = 'zenit.simkl.ids2';
const wmissKey = () => `zenit.simkl.wmiss:${syncUser()}`;

function readJson<T>(k: string, fallback: T): T {
    try {
        return (JSON.parse(localStorage.getItem(k) || 'null') as T) ?? fallback;
    } catch {
        return fallback;
    }
}
const ES_KEY = 'zenit.simkl.es';

/**
 * Títulos en español (y el original) de TMDB, para encontrar en tu lista lo que
 * en Simkl sale con otro nombre («Avengers» → «Vengadores»). Se guardan para no
 * volver a preguntar. Sin clave de TMDB en la compilación no hace nada.
 */
async function spanishTitles(kind: 'movie' | 'series', tmdb: number): Promise<string[]> {
    if (!ZENIT_TMDB || !tmdb) return [];
    const cache = readJson<Record<string, string[]>>(ES_KEY, {});
    const k = `${kind === 'movie' ? 'm' : 't'}${tmdb}`;
    if (cache[k]) return cache[k];
    const bearer = ZENIT_TMDB.startsWith('eyJ');
    const url =
        `https://api.themoviedb.org/3/${kind === 'movie' ? 'movie' : 'tv'}/${tmdb}?language=es-ES` +
        (bearer ? '' : `&api_key=${encodeURIComponent(ZENIT_TMDB)}`);
    let titles: string[] = [];
    try {
        const r = await fetch(url, bearer ? { headers: { Authorization: `Bearer ${ZENIT_TMDB}` } } : {});
        if (!r.ok) return [];
        const j = (await r.json()) as Record<string, unknown>;
        titles = [j.title, j.name, j.original_title, j.original_name].filter(
            (t, i, all): t is string => typeof t === 'string' && !!t && all.indexOf(t) === i
        );
    } catch {
        return [];
    }
    const keys = Object.keys(cache);
    if (keys.length >= 3000) for (const old of keys.slice(0, 500)) delete cache[old];
    cache[k] = titles;
    writeJson(ES_KEY, cache);
    return titles;
}

function writeJson(k: string, value: unknown): void {
    try {
        if (value === undefined) localStorage.removeItem(k);
        else localStorage.setItem(k, JSON.stringify(value));
    } catch {
        /* sin espacio */
    }
}

const readState = (): SimklShared | undefined => readJson<SimklShared | undefined>(key(), undefined);
function writeState(s: SimklShared, local = true): void {
    writeJson(key(), s);
    window.dispatchEvent(new Event('zenit-simkl-state'));
    // Cambio de aquí: que se suba con la sincronización.
    if (local) window.dispatchEvent(new Event('zenit-simkl-changed'));
}

function capped(map: Record<string, number>): Record<string, number> {
    const entries = Object.entries(map);
    if (entries.length <= MAP_MAX) return map;
    entries.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    const out: Record<string, number> = {};
    for (const [k, v] of entries.slice(0, MAP_MAX)) out[k] = v;
    return out;
}
function unite(a?: Record<string, number>, b?: Record<string, number>) {
    if (!a && !b) return undefined;
    const out: Record<string, number> = { ...(a ?? {}) };
    for (const [k, v] of Object.entries(b ?? {})) if (!(k in out) || v > out[k]) out[k] = v;
    return capped(out);
}

export function localSimkl(): SimklShared | undefined {
    return readState();
}

export function mergeSimkl(a?: SimklShared, b?: SimklShared): SimklShared | undefined {
    if (!a) return b;
    if (!b) return a;
    const link = (b.at ?? 0) > (a.at ?? 0) ? b : a;
    const out: SimklShared = { at: link.at, tok: link.tok ?? null, name: link.name ?? '' };
    // Mismo vínculo en los dos con distinto permiso: el que caduque más tarde.
    if (a.at === b.at && a.tok && b.tok) out.tok = a.tok.e >= b.tok.e ? a.tok : b.tok;
    const sent = unite(a.sent, b.sent);
    const fav = unite(a.fav, b.fav);
    const imp = unite(a.imp, b.imp);
    const done = unite(a.done, b.done);
    if (done) out.done = done;
    if (sent) out.sent = sent;
    if (fav) out.fav = fav;
    if (imp) out.imp = imp;
    return out;
}

export function applyRemoteSimkl(remote?: SimklShared): void {
    if (!remote) return;
    const merged = mergeSimkl(readState(), remote)!;
    if (simklPrint(merged) !== simklPrint(readState())) writeState(merged, false);
}

export function simklPrint(s?: SimklShared): string {
    if (!s) return '';
    const n = (m?: Record<string, number>) => {
        const v = Object.values(m ?? {});
        return `${v.length}.${v.reduce((x, y) => Math.max(x, y), 0)}`;
    };
    return `${s.at}:${s.tok?.e ?? 0}:${n(s.sent)}:${n(s.done)}:${n(s.fav)}:${n(s.imp)}`;
}

// ---------------------------------------------------------------- estado para las pantallas

export interface SimklStatus {
    linked: boolean;
    name: string;
    busy: boolean;
    error: string;
    last: number;
    /** Mientras se vincula: el código y dónde meterlo. */
    code?: { user: string; url: string };
}
const ui = { busy: false, error: '', last: 0, code: undefined as SimklStatus['code'] };
const kidsNow = () => !!activeProfile()?.kids;

export function simklStatus(): SimklStatus {
    const s = readState();
    return {
        linked: !!s?.tok,
        name: s?.name ?? '',
        busy: ui.busy,
        error: ui.error,
        last: ui.last,
        code: ui.code,
    };
}
const changed = () => window.dispatchEvent(new Event('zenit-simkl-state'));

// ---------------------------------------------------------------- Simkl

class SimklError extends Error {
    constructor(
        message: string,
        readonly status = 0
    ) {
        super(message);
    }
}

async function form(path: string, data: Record<string, string>) {
    const res = await fetch(`${API}${path}?${QUERY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: Object.entries(data)
            .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
            .join('&'),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, body };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let tokenPromise: Promise<string> | null = null;
/** El permiso vigente (lo renueva si va a caducar). */
function token(): Promise<string> {
    tokenPromise ??= (async () => {
        const s = readState();
        if (!s?.tok) throw new SimklError('Sin vincular');
        if (s.tok.e - Date.now() > 86400e3) return s.tok.a;
        const { status, body } = await form('/oauth2/token', {
            grant_type: 'refresh_token',
            client_id: CLIENT_ID,
            refresh_token: s.tok.r,
        });
        const a = typeof body.access_token === 'string' ? body.access_token : '';
        if (!a) {
            // Aún vale un rato: se usa y se reintenta renovar la próxima vez.
            if (s.tok.e > Date.now() && status !== 400 && status !== 401) return s.tok.a;
            throw new SimklError('Simkl ha cerrado el vínculo: vuelve a vincular.', 401);
        }
        const now = readState() ?? s;
        now.tok = {
            a,
            r: typeof body.refresh_token === 'string' ? body.refresh_token : s.tok.r,
            e: Date.now() + (Number(body.expires_in) || 7 * 86400) * 1000,
        };
        writeState(now);
        return a;
    })().finally(() => {
        tokenPromise = null;
    });
    return tokenPromise;
}

async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const res = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}${QUERY}`, {
            method,
            headers: {
                Authorization: `Bearer ${await token()}`,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        if (res.ok) {
            try {
                return (text ? JSON.parse(text) : null) as T;
            } catch {
                return null as T;
            }
        }
        if (res.status === 429 || text.includes('rate_limit')) {
            await sleep(5000 * (attempt + 1));
            continue;
        }
        if (res.status === 401) throw new SimklError('Simkl ha cerrado el vínculo: vuelve a vincular.', 401);
        throw new SimklError(`Simkl no responde (${res.status})`, res.status);
    }
    throw new SimklError('Simkl va saturado, se reintentará');
}

// ---------------------------------------------------------------- títulos

const TAGS =
    /\b(4k|uhd|fhd|hd|sd|hevc|h26[45]|x26[45]|multi|dual|vose|vos|vo|lat|latino|cast|castellano|esp|spa|sub|subs|subtitulad[ao]|3d|hdr|imax|extended|remastered)\b/gi;
const PREFIX =
    /^\s*(?:(?:\[[^\]]{1,12}\]|\((?:es|en|lat|vose?|4k)\)|(?:es|esp|spa|en|eng|lat|latam|cast|vo|vose|mx|ar|co|cl|us|uk|fr|it|de|pt|br|4k|uhd|fhd|nf|netflix|amz|hbo|max|dsnp|d\+|apple|movistar|m\+)\s*(?:[-|:•]\s*)+))+/i;

/** «ES - Dune: Parte Dos (2024) [4K]» → { title: «Dune: Parte Dos», year: «2024» }. */
export function cleanTitle(raw: string, knownYear?: string | number): { title: string; year?: string } {
    let t = String(raw || '').replace(PREFIX, '');
    let year = String(knownYear ?? '').match(/(19|20)\d\d/)?.[0];
    const bracketYear = t.match(/[([]\s*((?:19|20)\d\d)\s*[)\]]/);
    const dashYear = t.match(/\s[-|]\s*((?:19|20)\d\d)\s*$/);
    year ??= bracketYear?.[1] ?? dashYear?.[1];
    t = t
        .replace(/[([][^)\]]*[)\]]/g, ' ')
        .replace(/\s[-|]\s*(?:19|20)\d\d\s*$/, ' ')
        .replace(TAGS, ' ')
        .replace(/\s+[-|:]\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
    return { title: t || String(raw || '').trim(), ...(year ? { year } : {}) };
}

/** Para comparar títulos: sin tildes, mayúsculas, signos ni «the/el/la» delante. */
export function plainTitle(text: string): string {
    return text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim()
        .replace(/^(the|el|la|los|las) /, '');
}

const yearOk = (a?: string | number, b?: string | number) => {
    const x = Number(String(a ?? '').slice(0, 4));
    const y = Number(String(b ?? '').slice(0, 4));
    return !x || !y || Math.abs(x - y) <= 1;
};

interface SearchHit {
    title?: string;
    title_en?: string;
    year?: number;
    ids?: { simkl?: number; simkl_id?: number };
}

/** Id de Simkl de una peli o serie (o 0 si Simkl no la reconoce). Se recuerda. */
/** Busca en TMDB (en español) un título de tu lista: su número de TMDB, o 0. */
async function tmdbSearch(type: 'movie' | 'tv', title: string, year?: string): Promise<number> {
    if (!ZENIT_TMDB) return 0;
    const bearer = ZENIT_TMDB.startsWith('eyJ');
    const url =
        `https://api.themoviedb.org/3/search/${type}?language=es-ES&query=${encodeURIComponent(title)}` +
        (year ? `&${type === 'movie' ? 'year' : 'first_air_date_year'}=${year}` : '') +
        (bearer ? '' : `&api_key=${encodeURIComponent(ZENIT_TMDB)}`);
    try {
        const r = await fetch(url, bearer ? { headers: { Authorization: `Bearer ${ZENIT_TMDB}` } } : {});
        if (!r.ok) return 0;
        const j = (await r.json()) as { results?: Record<string, unknown>[] };
        const q = plainTitle(title);
        const hit = (j.results ?? []).find((x) =>
            [x.title, x.name, x.original_title, x.original_name].some(
                (t) => typeof t === 'string' && plainTitle(t) === q
            )
        );
        return Number(hit?.id) || 0;
    } catch {
        return 0;
    }
}

async function resolve(type: 'movie' | 'tv', raw: string, rawYear?: string, tmdb?: number): Promise<number> {
    const { title, year } = cleanTitle(raw, rawYear);
    const q = plainTitle(title);
    if (!q && !tmdb) return 0;
    const cacheKey = `${type}|${q}|${year ?? ''}|${tmdb ?? ''}`;
    const cache = readJson<Record<string, number>>(ID_CACHE, {});
    if (cacheKey in cache) return cache[cacheKey];
    let id = 0;
    if (tmdb) {
        const hits = await api<SearchHit[] | SearchHit | null>(
            'GET',
            `/search/id?tmdb=${tmdb}&type=${type === 'tv' ? 'show' : 'movie'}`
        ).catch(() => null);
        const list = Array.isArray(hits) ? hits : hits ? [hits] : [];
        id = list.map((h) => h.ids?.simkl ?? h.ids?.simkl_id ?? 0).find(Boolean) ?? 0;
    }
    if (!id && q) {
        for (const kind of type === 'tv' ? ['tv', 'anime'] : ['movie']) {
            const hits =
                (await api<SearchHit[] | null>(
                    'GET',
                    `/search/${kind}?q=${encodeURIComponent(title)}&limit=10`
                ).catch(() => null)) ?? [];
            const same = hits.filter(
                (h) =>
                    (plainTitle(h.title ?? '') === q || plainTitle(h.title_en ?? '') === q) &&
                    yearOk(year, h.year)
            );
            const best = same.find((h) => !year || String(h.year) === year) ?? same[0];
            id = best?.ids?.simkl ?? best?.ids?.simkl_id ?? 0;
            if (id) break;
        }
    }
    // Con el título de tu lista (a menudo en español): TMDB lo encuentra y Simkl
    // lo reconoce por el número de TMDB.
    if (!id && q) {
        const found = await tmdbSearch(type, title, year);
        if (found && found !== tmdb) {
            const hits = await api<SearchHit[] | SearchHit | null>(
                'GET',
                `/search/id?tmdb=${found}&type=${type === 'tv' ? 'show' : 'movie'}`
            ).catch(() => null);
            const list = Array.isArray(hits) ? hits : hits ? [hits] : [];
            id = list.map((h) => h.ids?.simkl ?? h.ids?.simkl_id ?? 0).find(Boolean) ?? 0;
        }
    }
    cache[cacheKey] = id;
    const keys = Object.keys(cache);
    if (keys.length > 4000) for (const k of keys.slice(0, keys.length - 4000)) delete cache[k];
    writeJson(ID_CACHE, cache);
    return id;
}

// ---------------------------------------------------------------- biblioteca de Simkl

interface LibItem {
    s: number;
    k: 'movie' | 'show';
    st: string;
    t: string;
    y?: number;
    tmdb?: number;
}
interface Lib {
    act: string;
    at: number;
    items: LibItem[];
    removed?: RemovalActivity;
}
interface AllItems {
    movies?: { status?: string; movie?: SimklEntity }[];
    shows?: { status?: string; show?: SimklEntity }[];
    anime?: { status?: string; show?: SimklEntity }[];
}
interface SimklEntity {
    title?: string;
    year?: number;
    ids?: { simkl?: number; tmdb?: number | string };
}
const removalTypes = ['movies', 'tv_shows', 'anime'] as const;
type RemovalActivity = Partial<Record<(typeof removalTypes)[number], string>>;
type Activities = { all?: string } &
    Partial<Record<(typeof removalTypes)[number], { removed_from_list?: string }>>;

async function library(force: boolean): Promise<Lib> {
    const saved = readJson<Lib | null>(libKey(), null);
    const act = await api<Activities | null>('GET', '/sync/activities').catch(() => null);
    const stamp = act?.all ?? '';
    if (saved && !force && stamp && saved.act === stamp && saved.removed) return saved;
    const all = (await api<AllItems | null>('GET', '/sync/all-items/')) ?? {};
    const removed: RemovalActivity = {};
    for (const type of removalTypes) {
        const bucket = act?.[type];
        if (bucket && typeof bucket === 'object')
            removed[type] = typeof bucket.removed_from_list === 'string' ? bucket.removed_from_list : '';
    }
    const items: LibItem[] = [];
    const push = (k: 'movie' | 'show', status: string | undefined, e?: SimklEntity) => {
        if (!e?.ids?.simkl) return;
        items.push({
            s: e.ids.simkl,
            k,
            st: status ?? '',
            t: e.title ?? '',
            ...(e.year ? { y: e.year } : {}),
            ...(Number(e.ids.tmdb) ? { tmdb: Number(e.ids.tmdb) } : {}),
        });
    };
    for (const m of all.movies ?? []) push('movie', m.status, m.movie);
    for (const s of all.shows ?? []) push('show', s.status, s.show);
    for (const s of all.anime ?? []) push('show', s.status, s.show);
    const lib = { act: stamp, at: Date.now(), items, removed };
    writeJson(libKey(), lib);
    return lib;
}

// ---------------------------------------------------------------- vincular

let linking: AbortController | null = null;

/** Pide un código a Simkl y espera a que lo aprueben en simkl.com/pin. */
export async function simklLink(): Promise<boolean> {
    if (kidsNow()) return false;
    linking?.abort();
    const stop = new AbortController();
    linking = stop;
    ui.error = '';
    try {
        const dev = await form('/oauth2/device', {
            client_id: CLIENT_ID,
            scope: 'media:read media:write',
        });
        const code = typeof dev.body.user_code === 'string' ? dev.body.user_code : '';
        const device = typeof dev.body.device_code === 'string' ? dev.body.device_code : '';
        if (!code || !device) throw new SimklError('Simkl no ha dado código, prueba otra vez.');
        ui.code = {
            user: code,
            url: String(dev.body.verification_uri || 'https://simkl.com/pin').replace(/^https?:\/\//, ''),
        };
        changed();
        let wait = (Number(dev.body.interval) || 5) * 1000;
        const until = Date.now() + (Number(dev.body.expires_in) || 900) * 1000;
        while (Date.now() < until && !stop.signal.aborted) {
            await sleep(wait);
            if (stop.signal.aborted) break;
            const t = await form('/oauth2/token', {
                grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
                client_id: CLIENT_ID,
                device_code: device,
            }).catch(() => ({ status: 0, body: { error: 'authorization_pending' } as Record<string, unknown> }));
            const a = typeof t.body.access_token === 'string' ? t.body.access_token : '';
            if (a) {
                const s: SimklShared = {
                    ...(readState() ?? {}),
                    at: Date.now(),
                    tok: {
                        a,
                        r: typeof t.body.refresh_token === 'string' ? t.body.refresh_token : '',
                        e: Date.now() + (Number(t.body.expires_in) || 7 * 86400) * 1000,
                    },
                    name: '',
                };
                writeState(s);
                ui.code = undefined;
                const me = await api<{ user?: { name?: string } } | null>('POST', '/users/settings').catch(() => null);
                const named = readState();
                if (named && me?.user?.name) {
                    named.name = me.user.name;
                    writeState(named);
                }
                changed();
                void simklRun({ force: true });
                return true;
            }
            const err = String(t.body.error ?? '');
            if (err === 'slow_down') wait += 5000;
            else if (err && err !== 'authorization_pending')
                throw new SimklError(err === 'access_denied' ? 'No has dado permiso en Simkl.' : 'El código ha caducado, prueba otra vez.');
        }
        if (!stop.signal.aborted) throw new SimklError('El código ha caducado, prueba otra vez.');
        return false;
    } catch (e) {
        ui.error = e instanceof Error ? e.message : String(e);
        return false;
    } finally {
        if (linking === stop) linking = null;
        ui.code = undefined;
        changed();
    }
}

export function simklCancelLink(): void {
    linking?.abort();
}

/** Quita el vínculo en todos los aparatos del perfil (no borra nada en Simkl). */
export function simklUnlink(): void {
    const s = readState() ?? { at: 0 };
    s.at = Date.now();
    s.tok = null;
    s.name = '';
    writeState(s);
    writeJson(libKey(), undefined);
    ui.error = '';
    changed();
}

// ---------------------------------------------------------------- sincronizar

let lastDoc: SimklDoc | null = null;
let catalog: SimklCatalog | null = null;
let running: Promise<void> | null = null;
let lastRun = 0;

/** Cada app dice cómo buscar en su catálogo (para pasar pendientes a favoritos). */
export function setSimklCatalog(fn: SimklCatalog): void {
    catalog = fn;
}

/** Quita un favorito de la app (id del documento sincronizado). */
export type SimklFavRemover = (id: string, media: SimklMedia) => Promise<boolean>;
let removeFav: SimklFavRemover | null = null;
export function setSimklFavRemover(fn: SimklFavRemover): void {
    removeFav = fn;
}
/** Estado de cada título en Simkl la última vez (para ver qué ha cambiado allí). */
const stKey = () => `zenit.simkl.st:${syncUser()}`;
const removedActivityKey = () => `zenit.simkl.removed:${syncUser()}`;
/** Favoritos quitados en Zenit ya tratados (id → hora). */
const unfKey = () => `zenit.simkl.unf:${syncUser()}`;
/** Título de cada favorito (al quitarlo, el documento ya no lo trae). */
const fmKey = () => `zenit.simkl.fm:${syncUser()}`;
const ACTIVE = new Set(['plantowatch', 'watching', 'hold']);
const INACTIVE = new Set(['completed', 'dropped']);
/** Lo que se pasa a favoritos: Pendientes y lo que estás viendo. */
const NOW = new Set(['plantowatch', 'watching']);

/**
 * Lo que hace Sofa Time lo hace Zenit:
 * - Si en Simkl algo sale de Pendientes / Viendo (lo acabas, lo abandonas o lo
 *   quitas), deja de ser favorito en Zenit.
 * - Si quitas un favorito en Zenit y en Simkl seguía en Pendientes (sin ver),
 *   se quita de Pendientes. Nunca se toca lo visto.
 * - Lo que vuelve a Viendo / Pendientes (una serie acabada que estrena
 *   temporada, o una que empiezas allí) se devuelve para que vuelva a favoritos.
 * La primera vez solo se apunta cómo está todo (no quita nada).
 */
/** ¿Hay un vídeo sonando (tele, película o serie)? */
function videoPlaying(): boolean {
    try {
        return Array.from(document.querySelectorAll('video')).some((v) => !v.paused && !v.ended);
    } catch {
        return false;
    }
}

/** Confirma las bajas de Simkl con la lista de identificadores. */
async function confirmedMissing(ids: string[], activity?: RemovalActivity): Promise<Set<number>> {
    const key = removedActivityKey();
    const previous = readJson<RemovalActivity>(key, {});
    const changed = removalTypes.some((type) => {
        const value = activity?.[type];
        return !!value && previous[type] !== undefined && value !== previous[type];
    });
    if (!changed || !ids.length) {
        writeJson(key, { ...previous, ...activity });
        return new Set();
    }
    const inventory = await api<AllItems | null>('GET', '/sync/all-items?extended=simkl_ids_only');
    // Si la respuesta está incompleta, conserva el último estado conocido.
    if (!Array.isArray(inventory?.movies) || !Array.isArray(inventory.shows) || !Array.isArray(inventory.anime))
        return new Set();
    const current = [
        ...inventory.movies.map((entry) => Number(entry?.movie?.ids?.simkl)),
        ...inventory.shows.map((entry) => Number(entry?.show?.ids?.simkl)),
        ...inventory.anime.map((entry) => Number(entry?.show?.ids?.simkl)),
    ];
    if (current.length >= 60_000 || current.some((id) => !Number.isSafeInteger(id) || id <= 0))
        return new Set();
    const present = new Set(current);
    writeJson(key, { ...previous, ...activity });
    return new Set(ids.map(Number).filter((id) => !present.has(id)));
}

async function mirror(doc: SimklDoc, lib: Lib, fav: Record<string, number>): Promise<Set<number>> {
    const prev = readJson<Record<string, string> | null>(stKey(), null);
    const now: Record<string, string> = {};
    for (const i of lib.items) now[i.s] = i.st;
    const sidOf = (m: SimklMedia) =>
        resolve(m.kind === 'movie' ? 'movie' : 'tv', m.title, m.year, tmdbOf(m));
    const known = readJson<Record<string, SimklMedia>>(fmKey(), {});
    for (const [id, f] of Object.entries(doc.favorites ?? {}))
        if (f.on && f.media && (f.media.kind === 'movie' || f.media.kind === 'series')) {
            const t = tmdbOf(f.media);
            known[id] = {
                id,
                kind: f.media.kind,
                title: f.media.title,
                ...(f.media.year ? { year: f.media.year } : {}),
                ...(t ? { raw: { tmdb: t } } : {}),
            };
        }
    const entries = Object.entries(doc.favorites ?? {})
        .map(([id, f]) => [id, { ...f, media: f.media ?? known[id] }] as const)
        .filter(([, f]) => f.media && (f.media.kind === 'movie' || f.media.kind === 'series'));

    // Simkl → Zenit: lo que vuelve (o empieza) a estar activo allí.
    const back = new Set<number>();
    if (prev)
        for (const [s, st] of Object.entries(now))
            if (ACTIVE.has(st) && !ACTIVE.has(prev[s] ?? '')) back.add(Number(s));
    // Simkl → Zenit: lo que deja de estar activo allí.
    const previousStatuses = prev ?? {};
    const missing = Object.keys(previousStatuses).filter(
        (s) => ACTIVE.has(previousStatuses[s]) && !now[s]
    );
    const confirmed = await confirmedMissing(missing, lib.removed);
    if (prev && removeFav) {
        const gone = new Set(confirmed);
        for (const [id, status] of Object.entries(prev))
            if (ACTIVE.has(status) && INACTIVE.has(now[id])) gone.add(Number(id));
        if (gone.size)
            for (const [id, f] of entries) {
                if (!f.on) continue;
                const sid = await sidOf(f.media!);
                if (sid && gone.has(sid)) await removeFav(id, f.media!).catch(() => false);
            }
    }

    // Zenit → Simkl
    const unf = readJson<Record<string, number>>(unfKey(), {});
    const movies: { ids: { simkl: number } }[] = [];
    const shows: { ids: { simkl: number } }[] = [];
    for (const [id, f] of entries) {
        if (f.on || !(id in fav) || f.at <= fav[id] || (unf[id] ?? 0) >= f.at) continue;
        unf[id] = f.at;
        const sid = await sidOf(f.media!);
        if (sid && now[sid] === 'plantowatch') {
            (f.media!.kind === 'movie' ? movies : shows).push({ ids: { simkl: sid } });
            delete now[sid];
        }
    }
    if (movies.length || shows.length) {
        await api('POST', '/sync/history/remove', {
            ...(movies.length ? { movies } : {}),
            ...(shows.length ? { shows } : {}),
        });
        writeJson(libKey(), { ...lib, act: '' });
    }
    writeJson(unfKey(), unf);
    for (const s of missing) if (!confirmed.has(Number(s))) now[s] = previousStatuses[s];
    writeJson(stKey(), now);
    // Solo se guardan los que siguen siendo favoritos o se han quitado hace poco.
    for (const id of Object.keys(known)) if (!(id in (doc.favorites ?? {}))) delete known[id];
    writeJson(fmKey(), known);
    return back;
}

/**
 * Visto: marcado a mano, el 90 %, o desde el 70 % si solo quedan los créditos
 * (15 min en películas, 5 min en capítulos), que mucha gente no ve.
 */
const finished = (p: SimklProgress) => {
    if (p.reset || (p.item.kind !== 'movie' && p.item.kind !== 'episode')) return false;
    if (p.watched === true) return true;
    if (!(p.duration > 60)) return false;
    const ratio = p.seconds / p.duration;
    const left = p.duration - p.seconds;
    return ratio >= 0.9 || (ratio >= 0.7 && left <= (p.item.kind === 'movie' ? 15 * 60 : 5 * 60));
};

/** Lo ya enviado, más lo que Simkl no reconoció hace menos de un día. */
function sentNow(): Record<string, number> {
    const s = readState();
    const out: Record<string, number> = { ...(s?.done ?? s?.sent ?? {}) };
    const wm = readJson<Record<string, number>>(wmissKey(), {});
    for (const [id, at] of Object.entries(wm)) if (Date.now() - at < RETRY_MISSING) out[id] = at;
    return out;
}

/**
 * Una vez: de lo que envió la primera versión, se queda como enviado solo lo
 * que Simkl reconoció; lo demás (series con el título en español…) se reintenta.
 */
function migrateSent(
    doc: SimklDoc,
    state: () => SimklShared,
    write: (s: SimklShared) => void
): void {
    const s = state();
    const old = readJson<Record<string, number>>(OLD_ID_CACHE, {});
    const failed = (type: string, raw: string, rawYear?: string, tmdb?: number) => {
        const { title, year } = cleanTitle(raw, rawYear);
        return old[`${type}|${plainTitle(title)}|${year ?? ''}|${tmdb ?? ''}`] === 0;
    };
    const items = new Map<string, SimklMedia>();
    for (const p of [...Object.values(doc.positions ?? {}), ...(doc.history ?? [])]) items.set(p.item.id, p.item);
    const done: Record<string, number> = {};
    for (const [id, at] of Object.entries(s.sent ?? {})) {
        const m = items.get(id);
        if (m?.kind === 'movie' && failed('movie', m.title, m.year, tmdbOf(m))) continue;
        if (m?.kind === 'episode') {
            const series = m.seriesTitle || m.parentSeries?.title || '';
            if (!series || failed('tv', series, m.seriesYear || m.parentSeries?.year)) continue;
        }
        done[id] = at;
    }
    write({ ...s, done: { ...done, ...(s.done ?? {}) } });
}

function pendingWatched(doc: SimklDoc, sent: Record<string, number>): SimklProgress[] {
    const byId = new Map<string, SimklProgress>();
    for (const p of [...Object.values(doc.positions ?? {}), ...(doc.history ?? [])])
        if (finished(p) && !(p.item.id in sent)) {
            const seen = byId.get(p.item.id);
            if (!seen || p.updated > seen.updated) byId.set(p.item.id, p);
        }
    return [...byId.values()].sort((a, b) => a.updated - b.updated);
}

const tmdbOf = (m: { raw?: Record<string, unknown> }): number | undefined => {
    const v = Number((m.raw ?? {}).tmdb_id ?? (m.raw ?? {}).tmdb);
    return Number.isFinite(v) && v > 0 ? v : undefined;
};

/**
 * Llamada tras cada sincronización con el documento ya juntado. Trabaja en
 * segundo plano y no espera a nadie.
 */
export function simklAfterSync(doc: SimklDoc): void {
    lastDoc = doc;
    void simklRun();
}

/** Habla con Simkl ya (botón «Sincronizar ahora»). */
/**
 * Lo visto en este aparato, sin esperar a la sincronización con el panel: si
 * acabas algo, va a Simkl enseguida. Mirarlo es solo recorrer la lista local;
 * solo se habla con Simkl si hay algo nuevo acabado.
 */
export function simklCheckWatched(local: Pick<SimklDoc, 'positions' | 'history'>): void {
    const s = readState();
    if (!s?.tok || !lastDoc || kidsNow()) return;
    const doc: SimklDoc = {
        ...lastDoc,
        positions: { ...(lastDoc.positions ?? {}), ...(local.positions ?? {}) },
        history: local.history ?? lastDoc.history,
    };
    if (!pendingWatched(doc, sentNow()).length) return;
    lastDoc = doc;
    void simklRun();
}

export function simklNow(): Promise<void> {
    return simklRun({ force: true });
}

function simklRun(opts: { force?: boolean } = {}): Promise<void> {
    const s = readState();
    if (!s?.tok || kidsNow() || !lastDoc) return Promise.resolve();
    const fresh = pendingWatched(lastDoc, sentNow()).length > 0;
    if (!opts.force && !fresh && Date.now() - lastRun < EVERY) return Promise.resolve();
    running ??= (async () => {
        ui.busy = true;
        changed();
        try {
            await runOnce(lastDoc!, !!opts.force);
            ui.error = '';
            ui.last = Date.now();
        } catch (e) {
            ui.error = e instanceof Error ? e.message : String(e);
        } finally {
            lastRun = Date.now();
            ui.busy = false;
            running = null;
            changed();
        }
    })();
    return running;
}

async function runOnce(doc: SimklDoc, force: boolean): Promise<void> {
    const state = () => readState() ?? { at: 0 };
    const mark = (field: 'done' | 'fav' | 'imp', ids: (string | number)[]) => {
        if (!ids.length) return;
        const s = state();
        const map = { ...(s[field] ?? {}) };
        const now = Date.now();
        for (const id of ids) map[String(id)] = now;
        s[field] = capped(map);
        writeState(s);
    };

    // 1) Lo visto en Zenit → visto en Simkl.
    if (!state().done) migrateSent(doc, state, writeState);
    const todo = pendingWatched(doc, sentNow()).slice(0, 150);
    if (todo.length) {
        const movies: { ids: { simkl: number }; watched_at: string }[] = [];
        const shows = new Map<number, Map<number, { number: number; watched_at: string }[]>>();
        const done: string[] = [];
        // Lo que Simkl no reconoce se vuelve a probar al día siguiente.
        const missed: string[] = [];
        for (const p of todo) {
            const m = p.item;
            const at = new Date(p.updated).toISOString();
            if (m.kind === 'movie') {
                const id = await resolve('movie', m.title, m.year, tmdbOf(m));
                if (id) movies.push({ ids: { simkl: id }, watched_at: at });
                (id ? done : missed).push(m.id);
            } else if (m.episode) {
                const series = m.seriesTitle || m.parentSeries?.title || '';
                const id = series
                    ? await resolve('tv', series, m.seriesYear || m.parentSeries?.year, tmdbOf({ raw: m.parentSeries?.raw }))
                    : 0;
                (id ? done : missed).push(m.id);
                if (id) {
                    const seasons = shows.get(id) ?? new Map();
                    const season = m.season || 1;
                    const list = seasons.get(season) ?? [];
                    list.push({ number: m.episode, watched_at: at });
                    seasons.set(season, list);
                    shows.set(id, seasons);
                }
            }
            else done.push(m.id);
        }
        if (movies.length || shows.size)
            await api('POST', '/sync/history', {
                ...(movies.length ? { movies } : {}),
                ...(shows.size
                    ? {
                          shows: [...shows].map(([id, seasons]) => ({
                              ids: { simkl: id },
                              seasons: [...seasons].map(([number, episodes]) => ({ number, episodes })),
                          })),
                      }
                    : {}),
            });
        mark('done', done);
        if (missed.length) {
            const wm = readJson<Record<string, number>>(wmissKey(), {});
            for (const id of missed) wm[id] = Date.now();
            writeJson(wmissKey(), wm);
        }
    }

    // 2) Lo que hay en Simkl (solo se baja entero si ha cambiado algo allí).
    const favs = Object.entries(doc.favorites ?? {}).filter(
        ([id, f]) =>
            f.on &&
            f.media &&
            (f.media.kind === 'movie' || f.media.kind === 'series') &&
            // Nuevo, o vuelto a marcar después de quitarlo.
            !((state().fav ?? {})[id] >= f.at)
    );
    const importing = !!catalog;
    if (!favs.length && !importing && !force) return;
    const lib = await library(force);
    const inSimkl = new Set(lib.items.map((i) => i.s));

    // 3) Favoritos de Zenit → «Pendientes» de Simkl (si allí no están ya).
    if (favs.length) {
        const movies: { to: string; ids: { simkl: number } }[] = [];
        const shows: { to: string; ids: { simkl: number } }[] = [];
        const done: string[] = [];
        for (const [id, f] of favs.slice(0, 100)) {
            const m = f.media!;
            const sid = await resolve(m.kind === 'movie' ? 'movie' : 'tv', m.title, m.year, tmdbOf(m));
            if (sid && !inSimkl.has(sid)) {
                (m.kind === 'movie' ? movies : shows).push({ to: 'plantowatch', ids: { simkl: sid } });
                inSimkl.add(sid);
            }
            done.push(id);
        }
        if (movies.length || shows.length) {
            await api('POST', '/sync/add-to-list', {
                ...(movies.length ? { movies } : {}),
                ...(shows.length ? { shows } : {}),
            });
            writeJson(libKey(), { ...lib, act: '' });
        }
        mark('fav', done);
    }

    // 3b) Quitar en un lado quita en el otro (como Sofa Time).
    // Lo que vuelve a estar activo se intenta pasar a favoritos hasta 30 días
    // (por si aún no está en tu lista).
    const backKey = `zenit.simkl.back:${syncUser()}`;
    const backMap = readJson<Record<string, number>>(backKey, {});
    for (const s of await mirror(doc, lib, state().fav ?? {})) backMap[s] = Date.now();
    const active = new Map(lib.items.map((i) => [i.s, i.st]));
    for (const s of Object.keys(backMap))
        if (Date.now() - backMap[s] > 30 * 86400e3 || !ACTIVE.has(active.get(Number(s)) ?? '')) delete backMap[s];
    writeJson(backKey, backMap);
    const back = new Set(Object.keys(backMap).map(Number));

    // 4) «Pendientes» y «Viendo» de Simkl → favoritos (si está en tu lista),
    // como la lista de Sofa Time. Cada uno se pasa una vez: si luego lo quitas
    // de favoritos, no vuelve (salvo que allí lo acabes y vuelva a Viendo).
    // Recorrer tu lista entera es lo único que pesa: mientras se ve algo, espera.
    if (!catalog || videoPlaying()) return;
    const imp = state().imp ?? {};
    const miss = readJson<Record<string, number>>(missKey(), {});
    const wanted = lib.items.filter(
        (i) =>
            (back.has(i.s) || (NOW.has(i.st) && !(String(i.s) in imp))) &&
            Date.now() - (miss[i.s] ?? 0) > RETRY_MISSING
    );
    if (!wanted.length) return;
    const added: number[] = [];
    for (const kind of ['movie', 'series'] as const) {
        const want = wanted.filter((i) => (i.k === 'movie') === (kind === 'movie'));
        if (!want.length) continue;
        const list = await catalog(kind).catch(() => [] as SimklCandidate[]);
        if (!list.length) continue;
        const byTmdb = new Map<number, SimklCandidate>();
        const byTitle = new Map<string, { c: SimklCandidate; year?: string }[]>();
        for (const c of list) {
            if (c.tmdb && !byTmdb.has(c.tmdb)) byTmdb.set(c.tmdb, c);
            const { title, year } = cleanTitle(c.title, c.year);
            const k = plainTitle(title);
            if (!k) continue;
            const arr = byTitle.get(k) ?? [];
            arr.push({ c, year });
            byTitle.set(k, arr);
        }
        for (const i of want.slice(0, 60)) {
            let hit = i.tmdb ? byTmdb.get(i.tmdb) : undefined;
            const byName = (name: string) => {
                const same = (byTitle.get(plainTitle(name)) ?? []).filter((x) => yearOk(x.year, i.y));
                return (same.find((x) => i.y && x.year === String(i.y)) ?? same[0])?.c;
            };
            if (!hit && i.t) hit = byName(i.t);
            // Con otro nombre en tu lista: se prueba con el título en español de TMDB.
            if (!hit && i.tmdb)
                for (const name of await spanishTitles(kind, i.tmdb)) if ((hit = byName(name))) break;
            if (hit && (await hit.add().catch(() => false))) added.push(i.s);
            else miss[i.s] = Date.now();
        }
    }
    if (added.length) {
        for (const s of added) delete backMap[s];
        writeJson(backKey, backMap);
    }
    writeJson(missKey(), miss);
    mark('imp', added);
}
