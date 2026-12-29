/**
 * Zenit Play (Mac, Windows, móvil Android y iPhone): favoritos, por dónde vas y el historial, los
 * mismos que en los Android TV / Fire TV con el mismo usuario.
 *
 * Usa el mismo documento cifrado del panel que la app de la tele
 * (apps/tv/src/zenit/zenit-sync.ts) y lo traduce a la base de datos de la app
 * de escritorio (en el móvil, zenit-phone-db.ts). Cloudflare solo ve texto ilegible.
 */
import { familyApi } from './family-config';
import {
    isZenitPhone,
    PHONE_RECENT_MAX,
    type PhoneName,
    refreshPhone,
    zenitApi,
    zenitSyncs,
} from './zenit-phone-db';
import { withAppId } from './zenit-app-id';
import {
    emptyTombs,
    expired,
    forgotten,
    forgottenHistory,
    mergeTombs,
    seriesKey,
    type HistoryTombs,
} from './zenit-history';
import { familyOpen, familySeal } from './family-crypto';
import { getFamilyToken } from './family-gate';
import { applyOrg, emptyOrg, localOrg, type Org } from './zenit-org-desktop';
import {
    applyRemoteChoices,
    localChoices,
    newerChoices,
    type SportsChoices,
} from './zenit-sports';
import {
    applyRemoteExtras,
    EXTRAS_EVENTS,
    extrasPrint,
    localExtras,
    mergeExtras,
    type SyncExtras,
} from './zenit-sync-extras';
import {
    activeProfileId,
    applyRemoteProfiles,
    localProfiles,
    newerProfiles,
    syncAccount,
    syncPath,
    syncUser,
    type Profiles,
} from './zenit-profiles';
import { setSimklCatalog, setSimklFavRemover, simklAfterSync, simklStatus, type SimklDoc } from './zenit-simkl';

const simklLinked = () => simklStatus().linked;

// ---------------------------------------------------------------- formato común (igual que la tele)

interface Media {
    id: string;
    sourceId: string;
    providerId: string;
    kind: string;
    title: string;
    poster?: string;
    parentId?: string;
    seriesTitle?: string;
    season?: number;
    episode?: number;
    raw: Record<string, unknown>;
}

interface Progress {
    item: Media;
    seconds: number;
    duration: number;
    updated: number;
    watched?: boolean;
    reset?: boolean;
    revision?: number;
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

const empty = (): SyncDoc => ({ v: 1, favorites: {}, positions: {}, history: [] });
const HISTORY_MAX = 120;
/** Con qué lista de este aparato se sincronizó la última vez. */
const LIST_KEY = 'zenit.dsync.list';
// Pocas escrituras en el panel (plan gratuito de Cloudflare: 1000 al día).
const SYNC_EVERY = 15 * 60 * 1000;

/** Mismo identificador que usa la tele: ["zenit","xtream",tipo,id]. */
const tvId = (kind: string, id: string | number) =>
    JSON.stringify(['zenit', 'xtream', kind, String(id)]);

type FavoriteMarks = Record<string, Pick<FavMark, 'on' | 'at'>>;
const favoriteMetaKey = (owner: string) => `zenit.dsync.fav:${owner}`;

function markPhoneFavoriteRemoved(owner: string, ids: string[]): void {
    if (!ids.length) return;
    const key = favoriteMetaKey(owner);
    const marks = readJson<FavoriteMarks>(key, {});
    for (const id of ids) marks[id] = { on: false, at: Math.max(Date.now(), (marks[id]?.at ?? 0) + 1) };
    writeJson(key, marks);
}

const newer = (a?: Progress, b?: Progress): boolean => {
    if (!a) return false;
    if (!b) return true;
    const ra = a.revision ?? 0;
    const rb = b.revision ?? 0;
    return ra !== rb ? ra > rb : a.updated > b.updated;
};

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
        if (newer(p, history.get(p.item.id))) history.set(p.item.id, p);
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
            .filter((p) => !expired(p) && !forgotten(tombs, p.item.id, p.updated))
            .sort((x, y) => y.updated - x.updated)
            .slice(0, HISTORY_MAX),
        ...(org ? { org } : {}),
        ...(tombs.cleared || Object.keys(tombs.removed).length ? { tombs } : {}),
        ...(sports ? { sports } : {}),
        ...mergeExtras(a, b),
    };
}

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

// ---------------------------------------------------------------- base de datos del escritorio

interface FavoriteRow {
    favorite_id: number;
    xtream_id: number;
    type: 'live' | 'movie' | 'series';
    title: string;
    poster_url?: string | null;
}

interface RecentRow {
    id: number;
    xtream_id: number;
    type: 'live' | 'movie' | 'series';
    title: string;
    poster_url?: string | null;
    viewed_at?: string | null;
}

interface PositionRow {
    contentXtreamId: number;
    contentType: 'vod' | 'episode';
    seriesXtreamId?: number | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    positionSeconds: number;
    durationSeconds?: number | null;
    updatedAt?: string | null;
}

interface ContentRow {
    id: number;
    title?: string;
    poster_url?: string | null;
    posterUrl?: string | null;
}

interface DesktopDb {
    dbGetFavorites(playlistId: string): Promise<FavoriteRow[]>;
    dbAddFavorite(contentId: number, playlistId: string): Promise<unknown>;
    dbRemoveFavorite(ref: { favoriteId: number }, playlistId: string): Promise<unknown>;
    dbGetRecentItems(playlistId: string, options?: { all?: boolean }): Promise<RecentRow[]>;
    dbAddRecentItem(contentId: number, playlistId: string, backdropUrl?: string, viewedAt?: string): Promise<unknown>;
    dbGetAllPlaybackPositions(playlistId: string): Promise<PositionRow[]>;
    dbSavePlaybackPosition(playlistId: string, data: Record<string, unknown>): Promise<unknown>;
    dbGetContentByXtreamId(xtreamId: number, playlistId: string, type?: string): Promise<ContentRow | null>;
    dbRemoveRecentItem?(contentId: number, playlistId: string): Promise<unknown>;
    /** Solo en el móvil: títulos y carátulas de lo que llega (allí no está el catálogo guardado). */
    zenitNames?(list: PhoneName[]): void;
    dbClearPlaybackPosition?(playlistId: string, contentXtreamId: number, contentType: 'vod' | 'episode'): Promise<unknown>;
}

const db = () => zenitApi<DesktopDb>();

function readJson<T>(key: string, fallback: T): T {
    try {
        return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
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

const user = () => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const playlistId = () => {
    try {
        return localStorage.getItem('family.playlistId') ?? '';
    } catch {
        return '';
    }
};

/** Fecha de SQLite ("2026-12-11 14:03:00", UTC) o ISO → milisegundos. */
function time(value: string | null | undefined): number {
    if (!value) return 0;
    const sqlite = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value);
    const ms = Date.parse(sqlite ? value.replace(' ', 'T') + 'Z' : value);
    return Number.isFinite(ms) ? ms : 0;
}

/** Datos guardados para no confundir lo que vino de otro aparato con cambios de aquí. */
interface PosMeta {
    s: number; // segundos tal como se guardaron
    u: number; // hora real del cambio
    t?: string; // título
    p?: string; // carátula
    st?: string; // título de la serie
}

async function localDoc(api: DesktopDb, pid: string): Promise<{
    doc: SyncDoc;
    favorites: FavoriteRow[];
    recent: RecentRow[];
    positions: Map<string, PositionRow>;
}> {
    // Cada perfil tiene lo suyo (zenit-profiles.ts): «usuario» o «usuario~perfil».
    const k = syncUser();
    const favMetaKey = favoriteMetaKey(k);
    const posMetaKey = `zenit.dsync.pos:${k}`;
    const favorites = ((await api.dbGetFavorites(pid)) ?? []).filter((f) =>
        ['live', 'movie', 'series'].includes(f.type)
    );
    const firstRun = localStorage.getItem(favMetaKey) === null;
    const favMeta = readJson<FavoriteMarks>(favMetaKey, {});
    const posMeta = readJson<Record<string, PosMeta>>(posMetaKey, {});
    const now = Date.now();

    const favIds = new Set<string>();
    const doc = empty();
    for (const f of favorites) {
        const id = tvId(f.type, f.xtream_id);
        favIds.add(id);
        const previous = favMeta[id];
        if (!previous?.on)
            favMeta[id] = { on: true, at: firstRun ? 1 : Math.max(now, (previous?.at ?? 0) + 1) };
        doc.favorites[id] = {
            ...favMeta[id],
            media: {
                id,
                sourceId: 'zenit',
                providerId: String(f.xtream_id),
                kind: f.type,
                title: f.title,
                poster: f.poster_url ?? undefined,
                raw: {},
            },
        };
    }
    for (const [id, mark] of Object.entries(favMeta)) {
        // En el móvil una lectura parcial no prueba que el usuario
        // haya quitado nada. Las bajas se apuntan en la propia acción.
        if (!api.zenitNames && mark.on && !favIds.has(id)) favMeta[id] = { on: false, at: now };
        if (!favMeta[id].on) doc.favorites[id] = { on: false, at: favMeta[id].at };
    }
    writeJson(favMetaKey, favMeta);

    const positions = new Map<string, PositionRow>();
    for (const row of (await api.dbGetAllPlaybackPositions(pid)) ?? []) {
        const id =
            row.contentType === 'vod'
                ? tvId('movie', row.contentXtreamId)
                : row.seriesXtreamId
                  ? tvId('episode', `${row.seriesXtreamId}:${row.seasonNumber ?? 1}:${row.contentXtreamId}`)
                  : '';
        if (!id) continue;
        positions.set(id, row);
        const meta = posMeta[id];
        const updated =
            meta && meta.s === Math.round(row.positionSeconds) ? meta.u : time(row.updatedAt);
        let title = meta?.t;
        let poster = meta?.p;
        let seriesTitle = meta?.st;
        if (!title) {
            // Título y carátula: del catálogo del escritorio (una vez).
            const lookup = await api
                .dbGetContentByXtreamId(
                    row.contentType === 'vod' ? row.contentXtreamId : Number(row.seriesXtreamId),
                    pid,
                    row.contentType === 'vod' ? 'movie' : 'series'
                )
                .catch(() => null);
            const name = lookup?.title ?? '';
            poster = lookup?.poster_url ?? lookup?.posterUrl ?? undefined;
            if (row.contentType === 'vod') title = name || 'Película';
            else {
                seriesTitle = name;
                title = `Episodio ${row.episodeNumber ?? ''}`.trim();
            }
            posMeta[id] = { s: Math.round(row.positionSeconds), u: updated, t: title, p: poster, st: seriesTitle };
        }
        const item: Media =
            row.contentType === 'vod'
                ? { id, sourceId: 'zenit', providerId: String(row.contentXtreamId), kind: 'movie', title: title!, poster, raw: {} }
                : {
                      id,
                      sourceId: 'zenit',
                      providerId: String(row.contentXtreamId),
                      kind: 'episode',
                      title: title!,
                      poster,
                      parentId: tvId('series', row.seriesXtreamId!),
                      seriesTitle,
                      season: row.seasonNumber ?? undefined,
                      episode: row.episodeNumber ?? undefined,
                      raw: {},
                  };
        const duration = row.durationSeconds ?? 0;
        doc.positions[id] = {
            item,
            seconds: row.positionSeconds,
            duration,
            updated,
            ...(duration > 0 && row.positionSeconds / duration > 0.95 ? { watched: true } : {}),
        };
    }
    writeJson(posMetaKey, posMeta);

    const recentRows = (await api.dbGetRecentItems(pid, { all: true })) ?? [];
    const recent = recentRows.filter(
        (r) => r.type === 'movie' || r.type === 'live' || r.type === 'series'
    );
    // Lo que había en el historial de este ordenador y ya no está: se ha
    // borrado aquí, así que se apunta para borrarlo en los demás aparatos.
    const histKey = `zenit.dsync.hist:${k}`;
    const hist = readJson<{ tombs: HistoryTombs; seen: Record<string, number> }>(histKey, {
        tombs: emptyTombs(),
        seen: {},
    });
    const nowIds = new Map(recent.map((r) => [tvId(r.type, r.xtream_id), time(r.viewed_at)]));
    // En el móvil solo caben unos cuantos: los que se caen por el final no se han borrado.
    const oldest =
        api.zenitNames && recentRows.length >= PHONE_RECENT_MAX
            ? Math.min(...recentRows.map((r) => time(r.viewed_at)))
            : 0;
    for (const [id, at] of Object.entries(hist.seen))
        if (!nowIds.has(id) && at > oldest && at > (hist.tombs.removed[id] ?? 0) && at > hist.tombs.cleared)
            hist.tombs.removed[id] = now;
    hist.tombs = mergeTombs(hist.tombs);
    hist.seen = {};
    for (const [id, at] of nowIds) hist.seen[id] = at;
    writeJson(histKey, hist);
    if (hist.tombs.cleared || Object.keys(hist.tombs.removed).length) doc.tombs = hist.tombs;
    // Las series van por sus capítulos («positions»), no como tales.
    for (const r of recent.filter((one) => one.type !== 'series').slice(0, HISTORY_MAX)) {
        const id = tvId(r.type, r.xtream_id);
        const pos = doc.positions[id];
        doc.history.push({
            item: pos?.item ?? {
                id,
                sourceId: 'zenit',
                providerId: String(r.xtream_id),
                kind: r.type,
                title: r.title,
                poster: r.poster_url ?? undefined,
                raw: {},
            },
            seconds: pos?.seconds ?? 0,
            duration: pos?.duration ?? 0,
            updated: time(r.viewed_at),
        });
    }
    doc.history = doc.history.filter(
        (p) => !expired(p) && !forgotten(doc.tombs, p.item.id, p.updated)
    );
    return { doc, favorites, recent, positions };
}

/** Cómo se llama cada cosa del documento (de un capítulo, su serie). */
function namesOf(doc: SyncDoc): PhoneName[] {
    const media = [
        ...Object.values(doc.favorites).map((mark) => mark.media),
        ...Object.values(doc.positions).map((p) => p.item),
        ...doc.history.map((p) => p.item),
    ];
    return media
        .filter((item): item is Media => !!item)
        .map((item) => {
            const [, , kind, raw] = JSON.parse(item.id) as string[];
            return kind === 'episode'
                ? { key: `series:${raw.split(':')[0]}`, title: item.seriesTitle ?? '', poster: item.poster }
                : { key: `${kind}:${raw}`, title: item.title, poster: item.poster };
        });
}

/** Lo empezado en otros aparatos que se pone en los vistos de una vez, como mucho. */
const STARTED_MAX = 60;
/** Móvil: los que ya habían entrado antes de esto lo reciben todo una vez. */
const fillKey = () => `zenit.dsync.fill:${syncUser()}`;
const needsFill = (api: DesktopDb) => !!api.zenitNames && !localStorage.getItem(fillKey());

/** Lleva al escritorio lo que llega de otros aparatos. */
async function applyToDesktop(
    api: DesktopDb,
    pid: string,
    merged: SyncDoc,
    local: Awaited<ReturnType<typeof localDoc>>
): Promise<void> {
    const k = syncUser();
    api.zenitNames?.(namesOf(merged));
    const favMeta: FavoriteMarks = {};
    const key = favoriteMetaKey(k);
    const before = api.zenitNames ? readJson<FavoriteMarks>(key, {}) : undefined;
    const byId = new Map(local.favorites.map((f) => [tvId(f.type, f.xtream_id), f]));
    for (const [id, mark] of Object.entries(merged.favorites)) {
        const [, , kind, raw] = JSON.parse(id) as string[];
        if (!['live', 'movie', 'series'].includes(kind)) continue;
        const have = byId.get(id);
        const pending = before?.[id];
        if (pending && !pending.on && pending.at > mark.at) continue;
        let ok = true;
        if (mark.on && !have) {
            ok = false;
            const content = await api.dbGetContentByXtreamId(Number(raw), pid, kind).catch(() => null);
            if (content?.id)
                ok = await api
                    .dbAddFavorite(content.id, pid)
                    .then(() => true)
                    .catch(() => false);
        } else if (!mark.on && have) {
            ok = await api
                .dbRemoveFavorite({ favoriteId: have.favorite_id }, pid)
                .then(() => true)
                .catch(() => false);
        }
        // Lo que no se ha podido aplicar aquí no se apunta: así no se "deshace" en los demás.
        if (ok) favMeta[id] = { on: mark.on, at: mark.at };
    }
    // Conserva una baja hecha mientras se aplicaban los cambios del panel.
    if (before) {
        const latest = readJson<FavoriteMarks>(key, {});
        for (const [id, mark] of Object.entries(latest)) {
            const applied = merged.favorites[id];
            if (!mark.on && (mark.at > (applied?.at ?? 0) || mark.at > (before[id]?.at ?? 0)))
                favMeta[id] = mark;
        }
    }
    writeJson(key, favMeta);

    const posMetaKey = `zenit.dsync.pos:${k}`;
    const posMeta = readJson<Record<string, PosMeta>>(posMetaKey, {});
    // Lo empezado en otro aparato va también a los vistos: «Seguir viendo» sale
    // de ahí, y el historial compartido no trae las series de Mac, Windows y móvil.
    const started = new Map<string, { type: string; xid: number; at: number }>();
    const fill = needsFill(api);
    for (const [id, p] of Object.entries(merged.positions)) {
        const news = newer(p, local.doc.positions[id]);
        if ((news || fill) && !p.reset && !expired(p) && !forgottenHistory(merged.tombs, id, p.updated)) {
            const [, , kind, raw] = JSON.parse(id) as string[];
            const type = kind === 'episode' ? 'series' : kind;
            const xid = Number(raw.split(':')[0]);
            const done = p.watched || (p.duration > 0 && p.seconds / p.duration > 0.95);
            const key = tvId(type, xid);
            if ((type === 'series' || (type === 'movie' && !done)) && p.updated > (started.get(key)?.at ?? 0))
                started.set(key, { type, xid, at: p.updated });
        }
        if (!news) continue;
        const [, , kind, raw] = JSON.parse(id) as string[];
        const duration = Math.round(p.duration || 0);
        const seconds = Math.round(p.reset ? 0 : p.watched && duration ? duration : p.seconds);
        let data: Record<string, unknown> | null = null;
        if (kind === 'movie')
            data = { contentXtreamId: Number(raw), contentType: 'vod', positionSeconds: seconds, durationSeconds: duration || undefined };
        if (kind === 'episode') {
            const [series, season, episode] = raw.split(':');
            if (series && episode)
                data = {
                    contentXtreamId: Number(episode),
                    contentType: 'episode',
                    seriesXtreamId: Number(series),
                    seasonNumber: Number(season) || p.item.season,
                    episodeNumber: p.item.episode,
                    positionSeconds: seconds,
                    durationSeconds: duration || undefined,
                };
        }
        if (!data) continue;
        if (api.zenitNames) data['updatedAt'] = new Date(p.updated).toISOString();
        await api.dbSavePlaybackPosition(pid, data).catch(() => undefined);
        posMeta[id] = { s: seconds, u: p.updated, t: p.item.title, p: p.item.poster, st: p.item.seriesTitle };
    }
    writeJson(posMetaKey, posMeta);

    // Lo borrado en otro aparato (o que lleva meses sin verse), fuera también aquí.
    const tombs = merged.tombs;
    const dropped: string[] = [];
    for (const r of local.recent) {
        const id = tvId(r.type, r.xtream_id);
        const at = time(r.viewed_at);
        const pos = local.doc.positions[id];
        const gone = r.type !== 'series' && expired({ updated: at, item: { kind: r.type }, seconds: pos?.seconds, duration: pos?.duration });
        if (forgotten(tombs, id, at) || gone) {
            await api.dbRemoveRecentItem?.(r.id, pid).catch(() => undefined);
            dropped.push(id);
        }
    }
    for (const [id, row] of local.positions) {
        const p = local.doc.positions[id];
        if (p && forgotten(tombs, id, p.updated))
            await api
                .dbClearPlaybackPosition?.(pid, row.contentXtreamId, row.contentType)
                .catch(() => undefined);
    }
    const histKey = `zenit.dsync.hist:${k}`;
    const hist = readJson<{ tombs: HistoryTombs; seen: Record<string, number> }>(histKey, {
        tombs: emptyTombs(),
        seen: {},
    });
    hist.tombs = mergeTombs(hist.tombs, tombs);
    for (const id of dropped) delete hist.seen[id];
    writeJson(histKey, hist);
    const recentAt = new Map(local.recent.map((r) => [tvId(r.type, r.xtream_id), time(r.viewed_at)]));
    // Una serie quitada aquí o en otro aparato no vuelve por los capítulos que quedan en el historial de la tele.
    const kept = merged.history.filter((h) => !forgottenHistory(tombs, h.item.id, h.updated));
    const seen = kept.slice(0, 40).map((h) => {
        const [, , kind, raw] = JSON.parse(h.item.id) as string[];
        const type = kind === 'episode' ? 'series' : kind;
        return { type, xid: Number(kind === 'episode' ? raw.split(':')[0] : raw), at: h.updated };
    });
    const more = [...started.values()].sort((a, b) => b.at - a.at).slice(0, STARTED_MAX);
    for (const { type, xid, at } of [...seen, ...more]) {
        const key = tvId(type, xid);
        if ((recentAt.get(key) ?? 0) >= at) continue;
        if (!['live', 'movie', 'series'].includes(type)) continue;
        const content = await api.dbGetContentByXtreamId(xid, pid, type).catch(() => null);
        // Lo que se pone aquí cuenta ya como visto: si se quita antes de la próxima vez, se nota.
        if (content?.id)
            await api
                .dbAddRecentItem(content.id, pid, undefined, new Date(at).toISOString())
                .then(() => (hist.seen[key] = at))
                .catch(() => undefined);
        recentAt.set(key, at);
    }
    writeJson(histKey, hist);
    if (fill) writeJson(fillKey(), 1);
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
    const data = (await res.json().catch(() => ({}))) as { rev?: number; blob?: string; error?: string };
    return { status: res.status, data };
}

let running: Promise<void> | null = null;
/** «Por dónde vas» de la última sincronización (para los capítulos nuevos). */
let lastPositions: SyncDoc['positions'] | undefined;
export const syncedPositions = () => (wiping ? undefined : lastPositions);

/**
 * Capítulos nuevos: la serie vuelve arriba en los vistos de este ordenador; el
 * «Seguir viendo» de IPTVnator mira entonces sus capítulos y enseña el siguiente.
 */
export async function bumpSeriesRecent(seriesId: string): Promise<boolean> {
    const api = db();
    const pid = playlistId();
    if (!api?.dbAddRecentItem || !pid) return false;
    // La ha quitado del historial y no ha vuelto a verla: no se le pone otra vez.
    const { tombs } = readJson<{ tombs?: HistoryTombs }>(`zenit.dsync.hist:${syncUser()}`, {});
    const last = Object.entries(lastPositions ?? {})
        .filter(([id]) => seriesKey(id) === tvId('series', seriesId))
        .reduce((max, [, p]) => Math.max(max, p.updated), 0);
    if (forgotten(tombs, tvId('series', seriesId), last)) return true;
    const content = await api.dbGetContentByXtreamId(Number(seriesId), pid, 'series').catch(() => null);
    if (!content?.id) return false;
    await api.dbAddRecentItem(content.id, pid, undefined, new Date().toISOString());
    return true;
}
/** Mientras se vacía el ordenador al cambiar de perfil, no se sincroniza. */
let wiping = false;

async function syncOnce(): Promise<void> {
    const api = db();
    const pid = playlistId();
    if (!api?.dbGetFavorites || !pid || !user() || wiping) return;
    await syncProfile(api, pid);
    // Con otro perfil, Organizar y la lista de perfiles van al documento principal.
    if (activeProfileId())
        await syncAccount(await localOrg(pid).catch(() => undefined), (o) =>
            applyOrg(pid, o).catch((e) => console.warn('[zenit-org]', e))
        );
}

async function syncProfile(api: DesktopDb, pid: string): Promise<void> {
    const main = !activeProfileId();
    for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await request('GET');
        if (remote.status !== 200) throw new Error(remote.data.error || `Error ${remote.status}`);
        const rev = remote.data.rev ?? 0;
        const remoteDoc = (await familyOpen<SyncDoc>(remote.data.blob)) ?? empty();
        if (!main) {
            delete remoteDoc.org;
            delete remoteDoc.profiles;
        }
        const lastUser = localStorage.getItem('zenit.dsync.user') ?? '';
        // Ha entrado otra cuenta: nada de la anterior se queda aquí ni se sube a la nueva.
        const newAccount = !!lastUser && lastUser !== user() && !lastUser.startsWith(`${user()}~`);
        if (newAccount) await forgetAccount(api, pid);
        // La lista se quitó y se ha vuelto a poner («Cerrar sesión» en su menú, o se perdió): está
        // vacía porque es nueva, no porque se haya borrado nada. Lo de la cuenta se baja otra vez.
        const lastList = localStorage.getItem(LIST_KEY);
        if (lastList && lastList !== pid) forgetMarks();
        const local = await localDoc(api, pid);
        const org = main ? await localOrg(pid).catch(() => undefined) : undefined;
        if (org?.at) local.doc.org = org;
        const profiles = main ? localProfiles() : undefined;
        if (profiles) local.doc.profiles = profiles;
        const sports = localChoices();
        if (sports) local.doc.sports = sports;
        Object.assign(local.doc, localExtras());
        // Otro usuario (u otro perfil) usaba este ordenador: no se sube lo suyo aquí.
        const mine = lastUser && lastUser !== syncUser() ? empty() : local.doc;
        const merged = merge(mine, remoteDoc);
        if (merged.org && (merged.org.at ?? 0) > (local.doc.org?.at ?? 0))
            await applyOrg(pid, merged.org).catch((e) => console.warn('[zenit-org]', e));
        if (main) applyRemoteProfiles(merged.profiles);
        applyRemoteChoices(merged.sports);
        applyRemoteExtras(merged);
        // Simkl (si este perfil lo ha vinculado), en segundo plano.
        simklAfterSync(merged as unknown as SimklDoc);
        lastPositions = merged.positions;
        if (fingerprint(merged) !== fingerprint(local.doc) || needsFill(api)) {
            await applyToDesktop(api, pid, merged, local);
            refreshPhone();
        }
        localStorage.setItem('zenit.dsync.user', syncUser());
        localStorage.setItem(LIST_KEY, pid);
        if (newAccount) refreshViews();
        if (remote.data.blob && fingerprint(merged) === fingerprint(remoteDoc)) return;
        const sent = await request('POST', { base: rev, blob: await familySeal(merged) });
        if (sent.status === 200) return;
        if (sent.status !== 409) throw new Error(sent.data.error || `Error ${sent.status}`);
    }
}

export function syncDesktop(): Promise<void> {
    running ??= syncOnce()
        .catch((error: unknown) => console.warn('[zenit-sync]', error))
        .finally(() => {
            running = null;
        });
    return running;
}

/** Sube lo pendiente ya; false si no se ha podido (sin conexión). */
export async function flushDesktopSync(): Promise<boolean> {
    await running?.catch(() => undefined);
    let ok = true;
    running = syncOnce()
        .catch((error: unknown) => {
            ok = false;
            console.warn('[zenit-sync]', error);
        })
        .finally(() => {
            running = null;
        });
    await running;
    return ok;
}

/**
 * Tras cambiar de perfil: vacía favoritos, vistos y «por dónde vas» de este
 * ordenador y baja los del perfil nuevo.
 */
export async function loadDesktopProfile(): Promise<void> {
    const api = db();
    const pid = playlistId();
    if (!api?.dbGetFavorites || !pid) return;
    await running?.catch(() => undefined);
    lastPositions = undefined;
    wiping = true;
    try {
        await wipeDesktop(api, pid);
    } finally {
        wiping = false;
    }
    await flushDesktopSync();
}

async function wipeDesktop(api: DesktopDb, pid: string): Promise<void> {
    for (const f of (await api.dbGetFavorites(pid).catch(() => [])) ?? [])
        await api.dbRemoveFavorite({ favoriteId: f.favorite_id }, pid).catch(() => undefined);
    for (const r of (await api.dbGetRecentItems(pid, { all: true }).catch(() => [])) ?? [])
        await api.dbRemoveRecentItem?.(r.id, pid).catch(() => undefined);
    for (const p of (await api.dbGetAllPlaybackPositions(pid).catch(() => [])) ?? [])
        await api.dbClearPlaybackPosition?.(pid, p.contentXtreamId, p.contentType).catch(() => undefined);
    // Lo apuntado de este perfil en este ordenador ya no vale (se ha vaciado):
    // si no, lo que falta se tomaría por borrado y se borraría en los demás.
    forgetMarks();
    localStorage.removeItem('zenit.dsync.user');
}

/** Olvida lo que había aquí la última vez: lo que ahora falte no cuenta como borrado. */
function forgetMarks(): void {
    const k = syncUser();
    for (const key of [`zenit.dsync.fav:${k}`, `zenit.dsync.pos:${k}`, `zenit.dsync.hist:${k}`])
        localStorage.removeItem(key);
}

interface ParentalPin {
    service: {
        initialize(): Promise<void>;
        pinHash?: { set(v: string | null): void };
        persistEnabled?(v: boolean): Promise<boolean>;
        setXtreamLocks(playlistId: string, type: string, ids: number[]): Promise<boolean>;
    };
    storage: { writePinHash(hash: string): Promise<boolean> };
}

/**
 * Al entrar otra cuenta en este aparato la lista es la misma y solo cambian sus
 * datos, así que lo guardado en ella (favoritos, vistos, categorías ocultas o
 * bloqueadas y el PIN) sería el de la cuenta anterior: se vacía. Lo suyo sigue
 * en el panel por si vuelve a entrar.
 */
async function forgetAccount(api: DesktopDb, pid: string): Promise<void> {
    const parental = () => (window as unknown as { __zenitParental?: ParentalPin }).__zenitParental;
    for (let i = 0; i < 20 && !parental(); i++) await new Promise((r) => setTimeout(r, 500));
    const p = parental();
    // Sin esto no se puede quitar el PIN: se intenta entero la próxima vez.
    if (!p) throw new Error('Control parental sin cargar');
    await p.service.initialize();
    // Primero el PIN: con él puesto, la app no deja quitar bloqueos.
    await p.storage.writePinHash('');
    p.service.pinHash?.set(null);
    await p.service.persistEnabled?.(false);
    for (const type of ['live', 'movies', 'series']) await p.service.setXtreamLocks(pid, type, []);
    // Lo último, para que esto no cuente como un cambio hecho por la cuenta nueva.
    await applyOrg(pid, emptyOrg());
    lastPositions = undefined;
    await wipeDesktop(api, pid);
}

/** Lo que ya está pintado en pantalla se vuelve a leer. */
function refreshViews(): void {
    for (const name of ['iptvnator-history-changed', 'iptvnator-favorites-changed'])
        window.dispatchEvent(new Event(name));
    void import('@iptvnator/services/activity-changes').then((m) => m.announceActivityChange());
}

/** Mac y Windows: al abrir, cada 5 minutos y al volver a la ventana. */
export function installDesktopSync(): void {
    if (!zenitSyncs()) return;
    if (isZenitPhone())
        window.addEventListener('zenit-phone-favorites-removed', (event) => {
            const detail = (event as CustomEvent<{ playlistId: string; keys: (string | number)[] }>).detail;
            if (!detail || detail.playlistId !== playlistId() || !user() || wiping) return;
            const ids: string[] = [];
            for (const key of detail.keys) {
                const match = /^(live|movie|series):(\d+)$/.exec(String(key));
                if (match) ids.push(tvId(match[1], match[2]));
            }
            markPhoneFavoriteRemoved(syncUser(), ids);
        });
    // Espera a que se elija perfil («¿Quién está viendo?», zenit-profiles-desktop.ts).
    const first = () =>
        (window as unknown as { __zenitPicking?: boolean }).__zenitPicking
            ? setTimeout(first, 1000)
            : void syncDesktop();
    setTimeout(first, 4000);
    let orgTimer: ReturnType<typeof setTimeout> | undefined;
    window.addEventListener('zenit-desktop-org-changed', () => {
        clearTimeout(orgTimer);
        orgTimer = setTimeout(() => void syncDesktop(), 20_000);
    });
    for (const name of ['zenit-sports-changed', 'zenit-profiles-edited', ...EXTRAS_EVENTS])
        window.addEventListener(name, () => {
            clearTimeout(orgTimer);
            orgTimer = setTimeout(() => void syncDesktop(), 20_000);
        });
    setInterval(() => void syncDesktop(), SYNC_EVERY);
    // Simkl: al parar o acabar un vídeo, sincroniza al poco para que lo visto
    // llegue enseguida (no cada 15 min).
    let watchTimer: ReturnType<typeof setTimeout> | undefined;
    for (const name of ['ended', 'pause', 'emptied'])
        document.addEventListener(
            name,
            (e) => {
                if (!(e.target instanceof HTMLMediaElement) || !simklLinked()) return;
                clearTimeout(watchTimer);
                watchTimer = setTimeout(() => void syncDesktop(), 30_000);
            },
            true
        );
    // Simkl: lo que sale de Pendientes allí deja de ser favorito aquí.
    setSimklFavRemover(async (id) => {
        const api = db();
        const pid = playlistId();
        const owner = syncUser();
        if (!api?.dbGetFavorites || !pid) return false;
        const [, , kind, raw] = JSON.parse(id) as string[];
        const row = ((await api.dbGetFavorites(pid).catch(() => [])) ?? []).find(
            (f) => f.type === kind && String(f.xtream_id) === String(raw)
        );
        if (!row || owner !== syncUser() || pid !== playlistId()) return false;
        await api.dbRemoveFavorite({ favoriteId: row.favorite_id }, pid);
        if (api.zenitNames && owner === syncUser() && pid === playlistId())
            markPhoneFavoriteRemoved(owner, [id]);
        return true;
    });
    // Simkl: sus «Pendientes» que estén en la lista pasan a favoritos.
    setSimklCatalog(async (kind) => {
        const api = db() as (DesktopDb & {
            dbGetContent?(id: string, type: string): Promise<(ContentRow & { xtream_id?: number })[]>;
        }) | undefined;
        const pid = playlistId();
        if (!api?.dbGetContent || !pid) return [];
        const rows = (await api.dbGetContent(pid, kind).catch(() => [])) ?? [];
        let favs: Set<number> | null = null;
        return rows
            .filter((r) => r && r.id && r.title)
            .map((r) => ({
                title: r.title!,
                add: async () => {
                    favs ??= new Set(
                        ((await api.dbGetFavorites(pid).catch(() => [])) ?? []).map((f) => f.xtream_id)
                    );
                    if (r.xtream_id != null && favs.has(r.xtream_id)) return true;
                    return api
                        .dbAddFavorite(r.id, pid)
                        .then(() => {
                            if (r.xtream_id != null) favs!.add(r.xtream_id);
                            return true;
                        })
                        .catch(() => false);
                },
            }));
    });
    let lastFocus = 0;
    const back = () => {
        if (Date.now() - lastFocus < 10 * 60_000) return;
        lastFocus = Date.now();
        void syncDesktop();
    };
    window.addEventListener('focus', back);
    if (isZenitPhone()) syncOnLeave(back);
}

/**
 * El móvil cierra la app en cuanto se sale de ella: lo que se acaba de ver se
 * manda al salir (una sola vez, y solo si se ha visto algo).
 */
function syncOnLeave(back: () => void): void {
    let watched = false;
    for (const name of ['pause', 'ended', 'emptied'])
        document.addEventListener(name, () => (watched = true), true);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) return back();
        if (!watched) return;
        watched = false;
        void syncDesktop();
    });
}
