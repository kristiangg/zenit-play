/**
 * Zenit Play: favoritos, por dónde vas y el historial, iguales en todos los
 * Android TV / Fire TV donde entres con tu usuario.
 *
 * Se guardan cifrados (con la clave de la familia) en el panel: Cloudflare
 * solo ve texto ilegible. Cada aparato baja lo del panel, lo junta con lo
 * suyo (gana lo más reciente) y sube el resultado. Para no gastar, solo sube
 * cuando hay cambios y como mucho cada pocos minutos.
 */
import type { Media, Progress, UserData } from '@iptvnator/tv/util';
import { withAppId } from '../../../web/src/zenit-app-id';
import { familyApi } from '../../../web/src/family-config';
import { familyOpen, familySeal } from '../../../web/src/family-crypto';
import { getFamilyToken } from '../../../web/src/family-gate';
import { applyRemoteOrg, currentOrg, type Org } from './zenit-org';
import {
    emptyTombs,
    expired,
    forgotten,
    forgottenHistory,
    mergeTombs,
    seriesKey,
    type HistoryTombs,
} from '../../../web/src/zenit-history';
import {
    applyRemoteChoices,
    localChoices,
    newerChoices,
    type SportsChoices,
} from '../../../web/src/zenit-sports';
import {
    applyRemoteExtras,
    EXTRAS_EVENTS,
    extrasPrint,
    localExtras,
    mergeExtras,
    type SyncExtras,
} from '../../../web/src/zenit-sync-extras';
import {
    activeProfileId,
    applyRemoteProfiles,
    localProfiles,
    newerProfiles,
    syncAccount,
    syncPath,
    syncUser,
    type Profiles,
} from '../../../web/src/zenit-profiles';
import {
    setSimklCatalog,
    simklAfterSync,
    simklCancelLink,
    simklCheckWatched,
    setSimklFavRemover,
    simklLink,
    simklNow,
    simklStatus,
    simklUnlink,
    type SimklDoc,
} from '../../../web/src/zenit-simkl';
import {
    checkNewEpisodes,
    isFreshSeries,
    seriesIdOf,
    type NewEpisodesDeps,
    type NewEpisodesPosition,
} from '../../../web/src/zenit-new-episodes-check';

interface Repo {
    data: UserData;
    update(change: (data: UserData) => UserData): Promise<void>;
}

interface FavMark {
    on: boolean;
    at: number;
    media?: Media;
}

interface SyncDoc extends SyncExtras {
    v: 1;
    favorites: Record<string, FavMark>;
    positions: Record<string, Progress>;
    history: Progress[];
    /** Organizar y control parental (gana el cambio más reciente). */
    org?: Org;
    /** Lo borrado del historial (para que no vuelva desde otro aparato). */
    tombs?: HistoryTombs;
    /** Deportes hoy: canales elegidos a mano (gana el cambio más reciente). */
    sports?: SportsChoices;
    /** Perfiles de la cuenta (solo en el documento del perfil principal). */
    profiles?: Profiles;
}

const PULL_EVERY = 10 * 60 * 1000;
// Pocas escrituras en el panel (el plan gratuito de Cloudflare permite 1000 al
// día para todos): como mucho una cada 15 min mientras se ve algo, y al salir.
const PUSH_DEBOUNCE = 2 * 60 * 1000;
const PUSH_MIN_GAP = 15 * 60 * 1000;
const HISTORY_MAX = 120;
const POSITIONS_MAX = 400;
const TOMBSTONE_DAYS = 120;

const w = window as unknown as {
    __zenitRepo?: Repo;
    __zenitSyncChanged?: (data: UserData) => void;
    __zenitSync?: { last: number; error: string; now(): Promise<void> };
};

const user = (): string => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
// Cada perfil tiene lo suyo (zenit-profiles.ts): «usuario» o «usuario~perfil».
const metaKey = () => `zenit.sync.fav:${syncUser()}`;
const tombKey = () => `zenit.sync.hist:${syncUser()}`;

function readTombs(): HistoryTombs {
    try {
        return { ...emptyTombs(), ...JSON.parse(localStorage.getItem(tombKey()) || '{}') };
    } catch {
        return emptyTombs();
    }
}
function writeTombs(t: HistoryTombs): void {
    try {
        localStorage.setItem(tombKey(), JSON.stringify(t));
    } catch {
        /* sin espacio */
    }
}

function readMeta(): Record<string, { on: boolean; at: number }> {
    try {
        return JSON.parse(localStorage.getItem(metaKey()) || '{}');
    } catch {
        return {};
    }
}
function writeMeta(meta: Record<string, { on: boolean; at: number }>): void {
    try {
        localStorage.setItem(metaKey(), JSON.stringify(meta));
    } catch {
        /* sin espacio */
    }
}

let applying = false;
let running: Promise<void> | null = null;
let dirty = false;
let lastPush = 0;
let pushTimer: number | undefined;
let hideTimer: number | undefined;
const status = { last: 0, error: '' };

// ---------------------------------------------------------------- cambios locales

/** Apunta altas y bajas de favoritos con su hora (para que otro aparato las respete). */
function trackFavorites(data: UserData, initial = false): void {
    const meta = readMeta();
    const now = Date.now();
    const current = new Set(data.favorites.map((m) => m.id));
    let changed = false;
    for (const id of current) {
        if (!meta[id]?.on) {
            // Los que ya había antes de sincronizar cuentan como antiguos.
            meta[id] = { on: true, at: initial && !meta[id] ? 1 : now };
            changed = true;
        }
    }
    for (const [id, mark] of Object.entries(meta)) {
        if (mark.on && !current.has(id)) {
            meta[id] = { on: false, at: now };
            changed = true;
        }
    }
    if (changed) writeMeta(meta);
}

let simklTimer: number | undefined;
let simklData: UserData | null = null;

function onLocalChange(data: UserData): void {
    if (applying) return;
    trackFavorites(data);
    dirty = true;
    schedulePush();
    // Simkl: lo que acabas de ver va enseguida (como mucho cada 20 s, sin
    // esperar a la sincronización con el panel, que va cada 15 min).
    simklData = data;
    simklTimer ??= window.setTimeout(() => {
        simklTimer = undefined;
        const d = simklData;
        simklData = null;
        if (d)
            simklCheckWatched({
                positions: d.positions as unknown as SimklDoc['positions'],
                history: d.history as unknown as SimklDoc['history'],
            });
    }, 20_000);
}

function schedulePush(): void {
    clearTimeout(pushTimer);
    const wait = Math.max(PUSH_DEBOUNCE, lastPush + PUSH_MIN_GAP - Date.now());
    pushTimer = window.setTimeout(() => void sync(), wait);
}

// ---------------------------------------------------------------- documento

/** Lo que se guarda: sin fichas de reparto ni detalles pesados (se recargan solos). */
function slim(media: Media): Media {
    const { metadata: _m, parentSeries, ...rest } = media;
    const raw = rest.raw as Record<string, unknown> | undefined;
    const out: Media = { ...rest } as Media;
    if (raw && typeof raw === 'object' && 'details' in raw) {
        const { details: _d, ...light } = raw;
        (out as { raw?: unknown }).raw = light;
    }
    if (parentSeries) out.parentSeries = slim(parentSeries);
    return out;
}

function slimProgress(p: Progress): Progress {
    return { ...p, item: slim(p.item) };
}

const newer = (a?: Progress, b?: Progress): boolean => {
    if (!a) return false;
    if (!b) return true;
    const ra = a.revision ?? 0;
    const rb = b.revision ?? 0;
    return ra !== rb ? ra > rb : a.updated > b.updated;
};

function localDoc(data: UserData): SyncDoc {
    const meta = readMeta();
    const byId = new Map(data.favorites.map((m) => [m.id, m]));
    const favorites: Record<string, FavMark> = {};
    const oldest = Date.now() - TOMBSTONE_DAYS * 86400e3;
    for (const [id, mark] of Object.entries(meta)) {
        if (mark.on && byId.has(id)) favorites[id] = { ...mark, media: slim(byId.get(id)!) };
        else if (!mark.on && mark.at > oldest) favorites[id] = { on: false, at: mark.at };
    }
    const positions: Record<string, Progress> = {};
    const recent = Object.values(data.positions)
        .sort((a, b) => b.updated - a.updated)
        .slice(0, POSITIONS_MAX);
    for (const p of recent) positions[p.item.id] = slimProgress(p);
    // Organizar y la lista de perfiles son de la cuenta: van en el documento principal.
    const main = !activeProfileId();
    const org = main ? currentOrg() : ({ at: 0 } as Org);
    const profiles = main ? localProfiles() : undefined;
    const tombs = readTombs();
    const sports = localChoices();
    return {
        ...(profiles ? { profiles } : {}),
        v: 1,
        favorites,
        positions,
        history: data.history
            .filter((p) => !expired(p) && !forgottenHistory(tombs, p.item.id, p.updated))
            .slice(0, HISTORY_MAX)
            .map(slimProgress),
        ...(org.at ? { org } : {}),
        ...(tombs.cleared || Object.keys(tombs.removed).length ? { tombs } : {}),
        ...(sports ? { sports } : {}),
        ...localExtras(),
    };
}

function merge(a: SyncDoc, b: SyncDoc): SyncDoc {
    const favorites: Record<string, FavMark> = { ...a.favorites };
    for (const [id, mark] of Object.entries(b.favorites ?? {})) {
        const mine = favorites[id];
        if (!mine || mark.at > mine.at) favorites[id] = mark;
    }
    const positions: Record<string, Progress> = { ...a.positions };
    for (const [id, p] of Object.entries(b.positions ?? {}))
        if (newer(p, positions[id])) positions[id] = p;
    const history = new Map<string, Progress>();
    for (const p of [...(a.history ?? []), ...(b.history ?? [])]) {
        const seen = history.get(p.item.id);
        if (newer(p, seen)) history.set(p.item.id, p);
    }
    const org = (b.org?.at ?? 0) > (a.org?.at ?? 0) ? b.org : a.org;
    const tombs = mergeTombs(a.tombs, b.tombs);
    const sports = newerChoices(a.sports, b.sports);
    const profiles = newerProfiles(a.profiles, b.profiles);
    for (const [id, p] of Object.entries(positions))
        if (forgotten(tombs, id, p.updated)) delete positions[id];
    return {
        v: 1,
        ...(profiles ? { profiles } : {}),
        favorites,
        positions,
        history: [...history.values()]
            .filter((p) => !expired(p) && !forgottenHistory(tombs, p.item.id, p.updated))
            .sort((x, y) => y.updated - x.updated)
            .slice(0, HISTORY_MAX),
        ...(org ? { org } : {}),
        ...(tombs.cleared || Object.keys(tombs.removed).length ? { tombs } : {}),
        ...(sports ? { sports } : {}),
        ...mergeExtras(a, b),
    };
}

/**
 * El móvil, el iPhone y el ordenador guardan por dónde vas en cada capítulo, pero
 * no lo apuntan en el historial, que es de donde la tele saca «Seguir viendo».
 * Aquí se apunta el último capítulo de cada serie, si no estaba ya.
 */
function withSeriesHistory(doc: SyncDoc): SyncDoc {
    const known = new Set(doc.history.map((p) => p.item.id));
    const latest = new Map<string, Progress>();
    for (const p of Object.values(doc.positions)) {
        // Sin minutos vistos es un capítulo marcado a mano, no algo que se haya visto.
        if (p.item.kind !== 'episode' || p.reset || !(p.seconds > 60) || expired(p)) continue;
        const series = seriesKey(p.item.id);
        if (series && (latest.get(series)?.updated ?? 0) < p.updated) latest.set(series, p);
    }
    const removed = Object.entries(doc.tombs?.removed ?? {});
    const added = [...latest].filter(
        ([series, p]) =>
            !known.has(p.item.id) &&
            !forgottenHistory(doc.tombs, p.item.id, p.updated) &&
            // Quitado del historial capítulo a capítulo: no vuelve por otro de la misma serie.
            !removed.some(([id, at]) => at >= p.updated && seriesKey(id) === series)
    );
    if (!added.length) return doc;
    return {
        ...doc,
        history: [...doc.history, ...added.map(([, p]) => p)]
            .sort((x, y) => y.updated - x.updated)
            .slice(0, HISTORY_MAX),
    };
}

/** Clave estable para comparar documentos sin importar el orden. */
function fingerprint(doc: SyncDoc): string {
    const fav = Object.entries(doc.favorites)
        .map(([id, m]) => `${id}:${m.on ? 1 : 0}:${m.at}`)
        .sort()
        .join('|');
    const pos = Object.entries(doc.positions)
        .map(([id, p]) => `${id}:${p.revision ?? 0}:${p.updated}`)
        .sort()
        .join('|');
    const his = doc.history.map((p) => `${p.item.id}:${p.updated}`).join('|');
    const tomb = doc.tombs
        ? `${doc.tombs.cleared}:${Object.entries(doc.tombs.removed).map(([id, at]) => `${id}=${at}`).sort().join(',')}`
        : '';
    return `${fav}#${pos}#${his}#${doc.org?.at ?? 0}#${tomb}#${doc.sports?.at ?? 0}#${extrasPrint(doc)}#${doc.profiles?.at ?? 0}`;
}

/** Lleva el documento final a los datos de la TV, sin tocar lo que ya está igual. */
function apply(data: UserData, doc: SyncDoc, replace: boolean): UserData {
    const local = new Map(data.favorites.map((m) => [m.id, m]));
    const on = Object.entries(doc.favorites)
        .filter(([, m]) => m.on)
        .sort((x, y) => x[1].at - y[1].at);
    const onIds = new Set(on.map(([id]) => id));
    const favorites = [
        ...data.favorites.filter((m) => onIds.has(m.id)),
        ...on
            .filter(([id]) => !local.has(id))
            .map(([, m]) => m.media)
            .filter((m): m is Media => !!m),
    ];
    const keepItem = (p: Progress, mine?: Progress): Progress =>
        mine && mine.item.id === p.item.id ? { ...p, item: mine.item } : p;
    const positions: Record<string, Progress> = replace ? {} : { ...data.positions };
    for (const [id, p] of Object.entries(doc.positions)) {
        const mine = data.positions[id];
        if (replace || newer(p, mine)) positions[id] = keepItem(p, mine);
    }
    for (const [id, p] of Object.entries(positions))
        if (forgotten(doc.tombs, id, p.updated)) delete positions[id];
    const historyLocal = new Map(data.history.map((p) => [p.item.id, p]));
    const merged = new Map<string, Progress>();
    for (const p of [...doc.history, ...(replace ? [] : data.history)]) {
        const seen = merged.get(p.item.id);
        if (newer(p, seen)) merged.set(p.item.id, keepItem(p, historyLocal.get(p.item.id)));
    }
    const history = [...merged.values()]
        .filter((p) => !expired(p) && !forgottenHistory(doc.tombs, p.item.id, p.updated))
        .sort((x, y) => y.updated - x.updated)
        .slice(0, 200);
    return { ...data, favorites, positions, history };
}

// ---------------------------------------------------------------- panel

async function request(method: 'GET' | 'POST', body?: unknown) {
    const token = getFamilyToken();
    if (!token) throw new Error('Sin sesión');
    const res = await fetch(withAppId(familyApi(syncPath())), {
        method,
        cache: 'no-store',
        headers: {
            authorization: `Bearer ${token}`,
            ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as {
        rev?: number;
        blob?: string;
        error?: string;
    };
    return { status: res.status, data };
}

async function syncOnce(): Promise<void> {
    const repo = w.__zenitRepo;
    if (!repo || !user()) return;
    await syncProfile(repo);
    // Con otro perfil, Organizar y la lista de perfiles van al documento principal.
    if (activeProfileId()) await syncAccount(currentOrg(), applyRemoteOrg);
}

async function syncProfile(repo: Repo): Promise<void> {
    const main = !activeProfileId();
    let attempt = 0;
    while (attempt++ < 3) {
        const remote = await request('GET');
        if (remote.status !== 200) throw new Error(remote.data.error || `Error ${remote.status}`);
        const rev = remote.data.rev ?? 0;
        const remoteDoc =
            (await familyOpen<SyncDoc>(remote.data.blob)) ??
            ({ v: 1, favorites: {}, positions: {}, history: [] } as SyncDoc);
        if (!main) {
            delete remoteDoc.org;
            delete remoteDoc.profiles;
        }
        // Otro usuario (u otro perfil) usaba esta TV: lo de este manda (lo suyo está en lo suyo).
        let lastUser = '';
        try {
            lastUser = localStorage.getItem('zenit.sync.user') ?? '';
        } catch {
            /* nada */
        }
        const replace = !!lastUser && lastUser !== syncUser();
        if (replace) writeMeta({});
        const mine = replace
            ? ({ v: 1, favorites: {}, positions: {}, history: [] } as SyncDoc)
            : localDoc(repo.data);
        const merged = withSeriesHistory(merge(mine, remoteDoc));
        if (main && merged.org && (merged.org.at ?? 0) > (currentOrg().at ?? 0)) applyRemoteOrg(merged.org);
        if (main) applyRemoteProfiles(merged.profiles);
        applyRemoteChoices(merged.sports);
        applyRemoteExtras(merged);
        // Simkl (si este perfil lo ha vinculado), en segundo plano.
        simklAfterSync(merged as unknown as SimklDoc);
        // El historial local puede seguir pendiente de guardar aunque localDoc ya haya filtrado la baja.
        const staleHistory = merged.tombs && repo.data.history.some(
            ({ item, updated }) => forgottenHistory(merged.tombs, item.id, updated)
        );
        if (replace || staleHistory || fingerprint(merged) !== fingerprint(mine)) {
            applying = true;
            try {
                await repo.update((d) => apply(d, {
                    ...merged,
                    tombs: mergeTombs(merged.tombs, readTombs()),
                }, replace));
            } finally {
                applying = false;
            }
            const meta: Record<string, { on: boolean; at: number }> = {};
            for (const [id, m] of Object.entries(merged.favorites))
                meta[id] = { on: m.on, at: m.at };
            writeMeta(meta);
        }
        writeTombs(mergeTombs(merged.tombs, readTombs()));
        try {
            localStorage.setItem('zenit.sync.user', syncUser());
        } catch {
            /* nada */
        }
        if (fingerprint(merged) === fingerprint(remoteDoc) && remote.data.blob) {
            dirty = false;
            return;
        }
        const sent = await request('POST', { base: rev, blob: await familySeal(merged) });
        if (sent.status === 200) {
            lastPush = Date.now();
            dirty = false;
            return;
        }
        if (sent.status !== 409) throw new Error(sent.data.error || `Error ${sent.status}`);
        // Otro aparato ha guardado justo ahora: se vuelve a juntar.
    }
}

export function sync(): Promise<void> {
    running ??= syncOnce()
        .then(() => {
            status.last = Date.now();
            status.error = '';
        })
        .catch((e: unknown) => {
            status.error = e instanceof Error ? e.message : String(e);
            if (dirty) schedulePush();
        })
        .finally(() => {
            running = null;
        });
    return running;
}

/**
 * Borra del historial (y de "Seguir viendo") unas cosas o todo, aquí y en los
 * demás aparatos de la cuenta.
 */
export async function forgetHistory(ids: string[] | 'all'): Promise<void> {
    const repo = w.__zenitRepo;
    if (!repo) return;
    const now = Date.now();
    const tombs = readTombs();
    if (ids === 'all') tombs.cleared = now;
    else {
        const removed = new Set(ids);
        for (const id of removed) tombs.removed[id] = Math.max(now, tombs.removed[id] ?? 0);
        // Otro aparato puede haber guardado el progreso con un reloj adelantado.
        for (const { item, updated } of [...repo.data.history, ...Object.values(repo.data.positions)]) {
            const id = removed.has(item.id) ? item.id : seriesKey(item.id);
            if (id && removed.has(id)) tombs.removed[id] = Math.max(tombs.removed[id], updated);
        }
    }
    writeTombs(mergeTombs(tombs));
    await repo.update((d) => {
        const positions = { ...d.positions };
        for (const [id, p] of Object.entries(positions))
            if (forgotten(tombs, id, p.updated)) delete positions[id];
        return {
            ...d,
            positions,
            history: d.history.filter((p) => !forgottenHistory(tombs, p.item.id, p.updated)),
        };
    });
    dirty = true;
    schedulePush();
}

async function hideFromContinue(id: string): Promise<void> {
    const profile = syncUser();
    await forgetHistory([seriesKey(id) ?? id]);
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
        if (syncUser() === profile) void flushSync();
    }, 5000);
}

/** Sube lo pendiente ya; false si no se ha podido (sin conexión). */
export async function flushSync(): Promise<boolean> {
    await running?.catch(() => undefined);
    await sync();
    return !status.error;
}

/**
 * Tras cambiar de perfil: vacía favoritos, «Seguir viendo» e historial de la
 * tele y baja los del perfil nuevo.
 */
export async function loadProfileData(): Promise<void> {
    const repo = w.__zenitRepo;
    if (!repo) return;
    applying = true;
    try {
        await repo.update((d) => ({ ...d, favorites: [], positions: {}, history: [] }));
    } finally {
        applying = false;
    }
    dirty = false;
    clearTimeout(pushTimer);
    await running?.catch(() => undefined);
    await sync();
}

type ZenitTvSeries = {
    playing?: unknown;
    seriesInfo?: (seriesId: string) => Promise<unknown>;
};
const zenitTv = () => (window as unknown as { __zenitTv?: ZenitTvSeries }).__zenitTv;

const newEpisodesDeps: NewEpisodesDeps = {
    positions: () => w.__zenitRepo?.data.positions as unknown as Record<string, NewEpisodesPosition> | undefined,
    seriesInfo: async (id) => {
        const info = zenitTv()?.seriesInfo;
        if (!info) throw new Error('Sin lista');
        return info(id);
    },
    busy: () => document.visibilityState !== 'visible' || !!zenitTv()?.playing,
    // La serie vuelve arriba del historial; «Seguir viendo» ya enseña el capítulo siguiente.
    surface: async (_id, last) => {
        const repo = w.__zenitRepo;
        const pos = repo?.data.positions[last.item.id];
        if (!repo || !pos) return false;
        // Quitada del historial en otro aparato y sin volver a verla: no se le pone otra vez.
        if (forgottenHistory(readTombs(), last.item.id, pos.updated)) return true;
        const bumped: Progress = { ...pos, updated: Date.now() };
        await repo.update((d) => ({
            ...d,
            history: [bumped, ...d.history.filter((h) => h.item.id !== pos.item.id)].slice(0, 200),
        }));
        return true;
    },
};

export function installSync(): void {
    (window as unknown as { __zenitFreshSeries?: (id?: string) => boolean }).__zenitFreshSeries = (id) => {
        const series = seriesIdOf(id);
        return !!series && isFreshSeries(series);
    };
    (window as unknown as { __zenitHistory?: unknown }).__zenitHistory = {
        remove: (ids: string[]) => forgetHistory(ids),
        hide: hideFromContinue,
        clearAll: () => forgetHistory('all'),
    };
    w.__zenitSyncChanged = onLocalChange;
    (window as unknown as { __zenitSyncOrg?: () => void }).__zenitSyncOrg = () => {
        dirty = true;
        schedulePush();
    };
    for (const name of ['zenit-sports-changed', 'zenit-profiles-edited', ...EXTRAS_EVENTS])
        window.addEventListener(name, () => {
            dirty = true;
            schedulePush();
        });
    // Simkl: lo usa Mi cuenta (zenit-account.tsx).
    (window as unknown as { __zenitSimkl?: unknown }).__zenitSimkl = {
        status: simklStatus,
        link: simklLink,
        cancel: simklCancelLink,
        unlink: () => {
            simklUnlink();
            dirty = true;
            schedulePush();
        },
        // Primero sube y baja lo de los demás aparatos, luego habla con Simkl.
        now: async () => {
            await sync();
            await simklNow();
        },
    };
    // Simkl: lo que sale de Pendientes allí deja de ser favorito aquí.
    setSimklFavRemover(async (id) => {
        const tv = (
            window as unknown as {
                __zenitTv?: {
                    favorite?: (item: Media) => Promise<void> | void;
                    isFavorite?: (item: Media) => boolean;
                };
            }
        ).__zenitTv;
        const item = w.__zenitRepo?.data.favorites.find((m) => m.id === id);
        if (!item || !tv?.favorite || !tv.isFavorite) return false;
        if (tv.isFavorite(item)) await tv.favorite(item); // está marcado: al pulsar se quita
        return true;
    });
    // Simkl: sus «Pendientes» que estén en la lista pasan a favoritos.
    setSimklCatalog(async (kind) => {
        const tv = (
            window as unknown as {
                __zenitTv?: {
                    allTitles?: (kind: 'movie' | 'series') => Promise<Media[]>;
                    favorite?: (item: Media) => Promise<void> | void;
                    isFavorite?: (item: Media) => boolean;
                };
            }
        ).__zenitTv;
        const items = (await tv?.allTitles?.(kind)) ?? [];
        return items.map((m) => {
            // Las listas Xtream lo traen como tmdb_id o tmdb (en series, el id de TMDB de la serie).
            const raw = (m.raw ?? {}) as Record<string, unknown>;
            const tmdb = Number(raw.tmdb_id ?? raw.tmdb);
            return {
                title: m.title,
                year: m.year,
                ...(tmdb > 0 ? { tmdb } : {}),
                add: async () => {
                    const now = (window as unknown as { __zenitTv?: typeof tv }).__zenitTv;
                    if (!now?.favorite || !now.isFavorite) return false;
                    if (!now.isFavorite(m)) await now.favorite(m);
                    return true;
                },
            };
        });
    });
    w.__zenitSync = {
        get last() {
            return status.last;
        },
        get error() {
            return status.error;
        },
        now: sync,
    } as { last: number; error: string; now(): Promise<void> };
    // Espera a que la TV haya cargado sus datos.
    const start = () => {
        const repo = w.__zenitRepo as (Repo & { loaded?: boolean }) | undefined;
        // También espera a que se elija perfil («¿Quién está viendo?»).
        const picking = (window as unknown as { __zenitPicking?: boolean }).__zenitPicking;
        if (!repo || !(repo as unknown as { loaded: boolean }).loaded || picking) {
            setTimeout(start, 1000);
            return;
        }
        trackFavorites(repo.data, true);
        void sync();
        // Capítulos nuevos de series que tenías al día → «Seguir viendo».
        const checkEpisodes = () => void checkNewEpisodes(newEpisodesDeps).catch(() => undefined);
        setTimeout(checkEpisodes, 90_000);
        setInterval(checkEpisodes, 20 * 60 * 1000);
        setInterval(() => void sync(), PULL_EVERY);
        document.addEventListener('visibilitychange', () => {
            // Al volver a la app, baja lo de otros aparatos; al salir, sube lo pendiente.
            if (document.visibilityState === 'visible' || dirty) void sync();
        });
    };
    start();
}
