/**
 * Zenit Play: «Deportes hoy» (tele, Mac y Windows).
 *
 * - La agenda la da el panel (/api/agenda), que la saca del Worker de la agenda
 *   deportiva: las apps no llaman a ningún otro dominio.
 * - Los canales de la agenda («M+ LaLiga», «DAZN 1»…) se buscan en la lista de
 *   cada uno dentro del propio aparato: el panel no sabe qué canales tiene nadie.
 * - Si no se encuentra uno, se elige a mano una vez y se guarda en la cuenta
 *   (cifrado, con la sincronización de favoritos), así vale en todos sus aparatos.
 */
import { syncUser } from './zenit-profiles';
import { familyApi } from './family-config';
import { getFamilyToken } from './family-gate';
import { withAppId } from './zenit-app-id';
import {
    addReminder,
    knownReminder,
    readEntries,
    removeReminder,
    setReminderSkip,
    SPORT_EARLY,
} from './zenit-reminders';
import { appDay, appNow } from './zenit-now';

export interface SportsEvent {
    id: string;
    fecha: string;
    hora: string;
    /** Hora de inicio en milisegundos (puede faltar). */
    start: number | null;
    deporte: string;
    emoji: string;
    titulo: string;
    competicion: string;
    canales: string[];
}

export interface SportsAgenda {
    fecha: string;
    at: number;
    stale?: boolean;
    sports: { name: string; emoji: string; count: number }[];
    events: SportsEvent[];
}

/** Un canal de la lista: clave "live:<id>" (la misma en la tele y en el escritorio). */
export interface ChannelRef {
    key: string;
    title: string;
}

/** Canales elegidos a mano: nombre de la agenda (normalizado) → canal de la lista. */
export interface SportsChoices {
    at: number;
    map: Record<string, ChannelRef>;
    /** «Mis equipos»: sus partidos salen primero y con recordatorio. */
    teams?: string[];
    /**
     * Nombres de la agenda (normalizados) que se prefieren cuando un evento va
     * por varios: el último elegido con «Cambiar canal», el primero.
     */
    prefer?: string[];
    /** Avisar antes de los partidos de «Mis equipos» (si falta, sí). */
    notify?: boolean;
}

const user = (): string => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};

// ---------------------------------------------------------------- agenda

const AGENDA_FRESH = 10 * 60 * 1000;
let memory: { at: number; user: string; data: SportsAgenda } | null = null;
let loading: Promise<SportsAgenda | null> | null = null;

export class SportsUnavailable extends Error {}

/** Agenda de hoy (como mucho una petición cada 10 minutos). */
export function loadAgenda(force = false): Promise<SportsAgenda | null> {
    if (
        !force &&
        memory &&
        memory.user === user() &&
        Date.now() - memory.at < AGENDA_FRESH
    )
        return Promise.resolve(memory.data);
    loading ??= (async () => {
        const token = getFamilyToken();
        if (!token) return null;
        const res = await fetch(withAppId(familyApi('api/agenda')), {
            cache: 'no-store',
            headers: { authorization: `Bearer ${token}` },
        });
        const body = (await res
            .json()
            .catch(() => ({}))) as Partial<SportsAgenda> & {
            error?: string;
        };
        // Sin agenda configurada en el panel: no se enseña nada.
        if (res.status === 503) throw new SportsUnavailable(body.error || '');
        if (!res.ok || !Array.isArray(body.events))
            throw new Error(body.error || `Error ${res.status}`);
        const data = body as SportsAgenda;
        memory = { at: Date.now(), user: user(), data };
        return data;
    })().finally(() => {
        loading = null;
    });
    return loading;
}

/** Lo que aún interesa: lo que no ha empezado y lo que empezó hace menos de 2 h 30. */
export function upcoming(
    events: SportsEvent[],
    now = appNow()
): SportsEvent[] {
    return events.filter(
        (e) => e.start == null || e.start > now - 150 * 60 * 1000
    );
}

export function isLive(e: SportsEvent, now = appNow()): boolean {
    return e.start != null && e.start <= now && e.start > now - 150 * 60 * 1000;
}

/** «21:00», «En directo · 21:00» o «Mañana 00:30». */
export function whenText(e: SportsEvent, now = appNow()): string {
    if (isLive(e, now)) return `En directo · ${e.hora}`;
    if (e.start != null) {
        if (appDay(e.start) !== appDay(now)) return `Mañana ${e.hora}`;
    }
    return e.hora;
}

// ---------------------------------------------------------------- canales

const QUALITY =
    /\b(?:fhd|uhd|hd|sd|4k|8k|hevc|h\.?26[45]|1080p?|720p?|2160p?|50fps|60fps|vip|plus\+?|backup|alt|raw|multi|multiaudio|live|directo|tv)\b/g;
const OTHER_COUNTRIES =
    /^(?:uk|gb|us|usa|fr|de|it|pt|nl|be|pl|tr|ar|mx|co|cl|br|ca|au|ru|ro|gr|al|se|dk|no|fi|ch|at|ie|ex?yu|arab|ar?ab|latam|lat)$/;

/** Nombre de canal comparable: sin tildes, sin calidad, «M+» = «Movistar»… */
export function channelWords(name: string): string[] {
    let t = String(name ?? '')
        // NFKD: «M＋», «ᴴᴰ» y letras «de adorno» de algunas listas pasan a normales.
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[\u{1F000}-\u{1FFFF}☀-➿]/gu, ' ')
        .replace(/[«»"'`´]/g, '');
    // «ES:», «ES |», «[ES]» delante: es el país, no el nombre.
    t = t.replace(
        /^\s*[[(]?\s*([a-z]{2,4})\s*[\])|:\-]+\s*/,
        (all, c: string) =>
            OTHER_COUNTRIES.test(c)
                ? ` zz${c} `
                : c === 'es' || c === 'esp' || c === 'spain'
                  ? ' '
                  : all
    );
    t = t
        // «M Laligatv FHD», «LaLigaTV Bar»: «laligatv» pegado = «laliga tv».
        .replace(/\blaligatv\b/g, 'laliga tv')
        // «FHD OP1», «FHD OPC 1», «Opción 2»: es la copia del canal, no su número
        // («M+ Liga de Campeones 3 FHD OPC 1» es la 3, no la 1).
        .replace(/\bop(?:c|cion)?\s*\.?\s*\d+\b/g, ' ')
        .replace(
            /\bm\s*\+|\bm\s*plus\b|\bmovistar\s*\+|\bmovistar\s*plus\+?/g,
            ' movistar '
        )
        // Listas que lo escriben sin «+»: «M LaLiga», «M. LaLiga», «MLALIGA»,
        // «MOV LALIGA»…: también es Movistar.
        .replace(
            /\b(?:m\s*\.?|mov\.?)\s*(?=(?:la\s*liga|liga|campeones|champions|deportes|vamos|golf|ellas|copa|futbol|f1|motogp)\b)/g,
            ' movistar '
        )
        .replace(/\blaliga\b/g, ' la liga ')
        .replace(
            /\bliga de campeones\b|\bchampions league\b|\bchampions\b/g,
            ' campeones '
        )
        // «LaLiga TV Hypermotion», «M+ LaLiga Hypermotion», «Liga Hypermotion»,
        // «Hypermotion 1» o el nombre antiguo «LaLiga SmartBank»: el mismo canal.
        .replace(
            /\b(?:(?:la\s+)?liga\s+(?:tv\s+)?)?(?:hyper\s*motion|smartbank)\b/g,
            ' la liga hypermotion '
        )
        .replace(/\bgol\s*play\b/g, ' gol ')
        .replace(/\besport\s*3\b/g, ' esport3 ')
        .replace(/\bvamos\b/g, ' vamos ')
        .replace(/\bea\s*sports?\b/g, ' ')
        .replace(/\bdeportes\b/g, ' deportes ')
        .replace(QUALITY, ' ')
        .replace(/[^a-z0-9z]+/g, ' ');
    return t
        .split(' ')
        .map((w) => w.trim())
        .filter((w) => w && !['de', 'del', 'el', 'en', 'y', 'the'].includes(w));
}

export const choiceKey = (agendaChannel: string): string =>
    channelWords(agendaChannel).join(' ');

/**
 * Qué tal encaja un canal de la lista con un nombre de la agenda: 0 = nada.
 * Tienen que estar todas las palabras de la agenda (los números, exactos) y se
 * prefiere el que tiene menos palabras de más y no es de otro país.
 */
export function channelScore(agendaChannel: string, listTitle: string): number {
    const want = channelWords(agendaChannel);
    if (!want.length) return 0;
    const have = channelWords(listTitle);
    if (!have.length) return 0;
    const set = new Set(have);
    for (const w of want) if (!set.has(w)) return 0;
    // «DAZN 1» no puede ser «DAZN 10», ni «La 1» ser «La 2»: números de más, fuera.
    const isNum = (w: string) => /^\d+$/.test(w);
    const nums = have.filter((w) => isNum(w) && !want.includes(w));
    if (nums.length && want.some(isNum)) return 0;
    const extraWords = have.filter(
        (w) => !isNum(w) && !w.startsWith('zz') && !want.includes(w)
    );
    // Un nombre de una palabra («Eurosport», «Movistar Plus+») no vale para
    // «Eurosport Golf» ni «M+ Liga de Campeones»; sí para «Eurosport 1».
    if (want.length === 1 && extraWords.length) return 0;
    let score =
        100 -
        extraWords.length * 8 -
        nums.length * 15 -
        (nums[0] === '1' ? 0 : nums.length * 2);
    if (have.some((w) => w.startsWith('zz'))) score -= 60;
    return Math.max(1, score);
}

/** El mejor canal de la lista para un nombre de la agenda, o nada. */
export function bestChannel<T extends { title: string }>(
    agendaChannel: string,
    list: T[]
): T | undefined {
    let best: T | undefined;
    let top = 0;
    for (const item of list) {
        const s = channelScore(agendaChannel, item.title);
        if (s > top) {
            top = s;
            best = item;
        }
    }
    return best;
}

/** Canales parecidos para elegir a mano (los más parecidos primero). */
export function similarChannels<T extends { title: string }>(
    agendaChannel: string,
    list: T[],
    max = 30
): T[] {
    const want = channelWords(agendaChannel);
    const scored = list
        .map((item) => {
            const have = new Set(channelWords(item.title));
            const hits = want.filter((w) => have.has(w)).length;
            return { item, hits, extra: have.size - hits };
        })
        .filter((x) => x.hits > 0)
        .sort(
            (a, b) =>
                b.hits - a.hits ||
                a.extra - b.extra ||
                a.item.title.localeCompare(b.item.title)
        );
    return scored.slice(0, max).map((x) => x.item);
}

// ---------------------------------------------------------------- elegidos a mano

// Mis equipos y canales elegidos: de cada perfil (zenit-profiles.ts).
const choicesKey = () => `zenit.sports:${syncUser()}`;

export function readChoices(): SportsChoices {
    try {
        const v = JSON.parse(
            localStorage.getItem(choicesKey()) || 'null'
        ) as SportsChoices | null;
        if (v && typeof v.at === 'number' && v.map && typeof v.map === 'object')
            return v;
    } catch {
        /* nada */
    }
    return { at: 0, map: {} };
}

function writeChoices(c: SportsChoices): void {
    try {
        localStorage.setItem(choicesKey(), JSON.stringify(c));
    } catch {
        /* sin espacio */
    }
}

/** Guarda el canal elegido para un nombre de la agenda (y avisa para sincronizar). */
export function saveChoice(
    agendaChannel: string,
    channel: ChannelRef | null
): void {
    const c = readChoices();
    const k = choiceKey(agendaChannel);
    if (channel) c.map[k] = { key: channel.key, title: channel.title };
    else delete c.map[k];
    c.at = Date.now();
    writeChoices(c);
    window.dispatchEvent(new Event('zenit-sports-changed'));
}

export function choiceFor(agendaChannel: string): ChannelRef | undefined {
    return readChoices().map[choiceKey(agendaChannel)];
}

/** Lo que llega de otro aparato: gana lo más reciente. */
export function applyRemoteChoices(remote: SportsChoices | undefined): boolean {
    if (!remote || typeof remote.at !== 'number') return false;
    if (remote.at <= readChoices().at) return false;
    writeChoices({
        at: remote.at,
        map: { ...(remote.map ?? {}) },
        ...(Array.isArray(remote.teams) ? { teams: [...remote.teams] } : {}),
        ...(Array.isArray(remote.prefer)
            ? { prefer: [...remote.prefer] }
            : {}),
        ...(typeof remote.notify === 'boolean'
            ? { notify: remote.notify }
            : {}),
    });
    window.dispatchEvent(new Event('zenit-sports-remote'));
    return true;
}

export const newerChoices = (
    a: SportsChoices | undefined,
    b: SportsChoices | undefined
): SportsChoices | undefined => ((b?.at ?? 0) > (a?.at ?? 0) ? b : a);

/** Para el documento sincronizado: solo si hay algo. */
export function localChoices(): SportsChoices | undefined {
    const c = readChoices();
    return c.at ? c : undefined;
}

/**
 * Los canales «Bar» (LaLiga TV Bar…) son para bares: si el evento también va
 * por otro (DAZN LaLiga, Movistar LaLiga…), ese va antes. Si solo va por el
 * de bares, se usa ese.
 */
export const isBarChannel = (name: string): boolean =>
    channelWords(name).some((w) => w === 'bar' || w === 'bares');

/**
 * Canal guardado a mano para un nombre de la agenda, si sigue en la lista. Un
 * canal de bares guardado para un nombre que no es de bares («M+ LaLiga» →
 * «LaLiga TV Bar», de buscar a mano) no vale: llevaría siempre al de bares.
 */
function savedHit<T extends { key: string; title: string }>(
    name: string,
    byKey: Map<string, T>
): T | undefined {
    const chosen = choiceFor(name);
    const hit = chosen && byKey.get(chosen.key);
    if (!hit) return undefined;
    if (isBarChannel(hit.title) && !isBarChannel(name)) return undefined;
    return hit;
}

/**
 * Nombre de la agenda al que corresponde un canal de la lista elegido a mano
 * (con «Buscar otro canal…»): el del evento que encaja con él; si es de bares,
 * el de bares del evento; si no, el primero.
 */
export function agendaNameFor(
    event: SportsEvent,
    channel: { title: string }
): string {
    const names = preferredChannels(event);
    let best = '';
    let top = 0;
    for (const n of names) {
        const s = channelScore(n, channel.title);
        if (s > top) {
            top = s;
            best = n;
        }
    }
    if (best) return best;
    if (isBarChannel(channel.title)) {
        const bar = names.find((n) => isBarChannel(n));
        if (bar) return bar;
    }
    return names.find((n) => !isBarChannel(n)) ?? names[0] ?? event.titulo;
}

/**
 * El evento va por un canal normal (M+ LaLiga, DAZN…) que no está en la lista y
 * se ha tenido que usar el de bares: para avisar.
 */
export function fellBackToBar(
    event: SportsEvent,
    agendaChannel: string
): string | undefined {
    if (!isBarChannel(agendaChannel)) return undefined;
    return event.canales.find((n) => !isBarChannel(n));
}

/**
 * Canales del evento por grupos: primero los elegidos con «Cambiar canal» (el
 * último elegido delante), después los demás y al final los de bares.
 */
function channelTiers(event: SportsEvent): string[][] {
    const prefer = readChoices().prefer ?? [];
    const rank = (n: string) => prefer.indexOf(choiceKey(n));
    const chosen = event.canales
        .filter((n) => rank(n) >= 0)
        .sort((a, b) => rank(a) - rank(b));
    const rest = event.canales.filter((n) => rank(n) < 0);
    return [
        chosen,
        rest.filter((n) => !isBarChannel(n)),
        rest.filter((n) => isBarChannel(n)),
    ];
}

/** Canales del evento en orden de preferencia (el de bares, al final). */
export function preferredChannels(event: SportsEvent): string[] {
    // Sin .flat(): la versión web compila para un lib antiguo.
    return ([] as string[]).concat(...channelTiers(event));
}

/**
 * Canal de la lista para un evento: primero lo elegido a mano, después el que
 * mejor encaja, mirando sus canales en orden (los de bares solo si no hay otro).
 */
export function channelForEvent<T extends { key: string; title: string }>(
    event: SportsEvent,
    list: T[]
): { channel: T; agendaChannel: string } | undefined {
    const byKey = new Map(list.map((c) => [c.key, c]));
    for (const names of channelTiers(event)) {
        for (const name of names) {
            const hit = savedHit(name, byKey);
            if (hit) return { channel: hit, agendaChannel: name };
        }
        for (const name of names) {
            const hit = bestChannel(name, list);
            if (hit) return { channel: hit, agendaChannel: name };
        }
    }
    return undefined;
}

/** Una opción de «Cambiar canal»: un canal de la lista y el nombre de la agenda al que corresponde. */
export interface EventChannelOption<T> {
    agendaChannel: string;
    channel: T;
    /** Es el que se pone ahora con OK. */
    current: boolean;
}

/**
 * «Cambiar canal» de un evento: por cada canal de la agenda que lo echa, los
 * de tu lista que encajan (FHD, HD, otra versión…), el que se pone ahora el
 * primero. Sin repetir canales.
 */
export function eventChannelOptions<T extends { key: string; title: string }>(
    event: SportsEvent,
    list: T[],
    perName = 5
): EventChannelOption<T>[] {
    const now = channelForEvent(event, list);
    const byKey = new Map(list.map((c) => [c.key, c]));
    const seen = new Set<string>();
    const out: EventChannelOption<T>[] = [];
    const add = (agendaChannel: string, channel: T) => {
        if (seen.has(channel.key)) return;
        seen.add(channel.key);
        out.push({
            agendaChannel,
            channel,
            current: channel.key === now?.channel.key,
        });
    };
    if (now) add(now.agendaChannel, now.channel);
    for (const name of preferredChannels(event)) {
        const hit = savedHit(name, byKey);
        if (hit) add(name, hit);
        list.map((c) => ({ c, s: channelScore(name, c.title) }))
            .filter((x) => x.s > 0)
            .sort((a, b) => b.s - a.s || a.c.title.localeCompare(b.c.title))
            .slice(0, perName)
            .forEach((x) => add(name, x.c));
    }
    return out;
}

/**
 * Elegido con «Cambiar canal»: ese canal de la lista para ese nombre de la
 * agenda y, si un evento va por varios, ese nombre primero. Se guarda en la
 * cuenta (vale en todos los aparatos).
 */
export function preferChannel(agendaChannel: string, channel: ChannelRef): void {
    const c = readChoices();
    const k = choiceKey(agendaChannel);
    c.map[k] = { key: channel.key, title: channel.title };
    c.prefer = [k, ...(c.prefer ?? []).filter((x) => x !== k)].slice(0, 40);
    c.at = Date.now();
    writeChoices(c);
    window.dispatchEvent(new Event('zenit-sports-changed'));
}

/** Deporte elegido en el selector (en este aparato). */
const sportKey = () => `zenit.sports.filter:${syncUser()}`;
export function readSportFilter(): string {
    try {
        return localStorage.getItem(sportKey()) ?? '';
    } catch {
        return '';
    }
}
export function writeSportFilter(name: string): void {
    try {
        if (name) localStorage.setItem(sportKey(), name);
        else localStorage.removeItem(sportKey());
    } catch {
        /* nada */
    }
}

/** Nombres de canal de la agenda, sin repetir y por orden alfabético. */
export function agendaChannelNames(events: SportsEvent[]): string[] {
    const all: string[] = [];
    for (const e of events) all.push(...e.canales);
    return Array.from(new Set(all)).sort((a, b) => a.localeCompare(b, 'es'));
}

// ---------------------------------------------------------------- mis equipos

const plain = (text: string): string =>
    text
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

/** Equipos de un partido («Real Madrid - Barcelona»); vacío si no es de dos equipos. */
export function eventTeams(e: SportsEvent): string[] {
    const parts = e.titulo
        .split(' - ')
        .map((t) => t.trim())
        .filter(Boolean);
    return parts.length === 2 ? parts : [];
}

export function readTeams(): string[] {
    return readChoices().teams ?? [];
}

/** Guarda «Mis equipos» (en la cuenta, para todos los aparatos). */
export function saveTeams(teams: string[]): void {
    const c = readChoices();
    const before = c.teams ?? [];
    c.teams = Array.from(
        new Set(teams.map((t) => t.trim()).filter(Boolean))
    ).slice(0, 30);
    c.at = Date.now();
    writeChoices(c);
    // Quitar un equipo quita sus recordatorios pendientes.
    const gone = new Set(before.filter((t) => !c.teams!.includes(t)));
    if (gone.size)
        for (const e of Object.values(readEntries()))
            if (e.r?.team && gone.has(e.r.team)) removeReminder(e.r.id);
    window.dispatchEvent(new Event('zenit-sports-changed'));
}

/**
 * Palabras que, justo detrás del equipo, indican cantera, filial o sección
 * femenina («Real Madrid Academy», «Real Madrid Castilla», «Sevilla Atlético»,
 * «Barcelona Sub-19»…). Con «Real Madrid» en Mis equipos solo cuenta el primer
 * equipo; quien quiera también esos puede añadirlos con su nombre completo.
 */
const NOT_FIRST_TEAM = new Set([
    'academy',
    'academia',
    'youth',
    'juvenil',
    'juveniles',
    'cadete',
    'infantil',
    'alevin',
    'castilla',
    'promesas',
    'atletic',
    'atletico',
    'athletic',
    'mestalla',
    'b',
    'c',
    'ii',
    'sub',
    'u17',
    'u18',
    'u19',
    'u20',
    'u21',
    'u23',
    'reserves',
    'reservas',
    'filial',
    'femenino',
    'fem',
    'women',
    'w',
    'next',
    'futures',
]);

/** ¿«nombre» es el equipo «fav» (y no su cantera o filial)? Ambos ya en `plain`. */
function sameTeam(name: string, fav: string): boolean {
    if (name === fav) return true;
    if (!name.startsWith(`${fav} `)) return false;
    const next = name.slice(fav.length + 1).split(' ')[0];
    return !NOT_FIRST_TEAM.has(next) && !/^(sub|u)\d+$/.test(next);
}

/** El equipo de «Mis equipos» que juega este evento (o undefined). */
export function favoriteOf(
    e: SportsEvent,
    teams = readTeams()
): string | undefined {
    if (!teams.length) return undefined;
    const names = eventTeams(e).map(plain);
    const title = plain(e.titulo);
    return teams.find((fav) => {
        const f = plain(fav);
        if (!f) return false;
        if (names.length) return names.some((t) => sameTeam(t, f));
        // Sin «A - B»: buscar el nombre dentro del título.
        const words = title.split(' ');
        const fw = f.split(' ').length;
        for (let i = 0; i + fw <= words.length; i++)
            if (sameTeam(words.slice(i).join(' '), f)) return true;
        return false;
    });
}

/** Los de mis equipos primero (sin cambiar el orden del resto). */
export function favoritesFirst(events: SportsEvent[]): SportsEvent[] {
    const teams = readTeams();
    if (!teams.length) return events;
    const fav = events.filter((e) => favoriteOf(e, teams));
    return fav.length
        ? [...fav, ...events.filter((e) => !fav.includes(e))]
        : events;
}

/** Equipos que juegan hoy (para elegir), por orden alfabético. */
export function teamsToday(events: SportsEvent[]): string[] {
    const all: string[] = [];
    for (const e of events) all.push(...eventTeams(e));
    return Array.from(new Set(all)).sort((a, b) => a.localeCompare(b, 'es'));
}

/** Equipos que han salido alguna vez en la agenda (los guarda el panel). */
export interface KnownTeam {
    name: string;
    sport: string;
}
let knownTeams: { at: number; list: KnownTeam[] } | null = null;

export async function loadKnownTeams(): Promise<KnownTeam[]> {
    if (knownTeams && Date.now() - knownTeams.at < 30 * 60 * 1000)
        return knownTeams.list;
    try {
        const token = getFamilyToken();
        if (!token) return [];
        const res = await fetch(withAppId(familyApi('api/agenda/teams')), {
            cache: 'no-store',
            headers: { authorization: `Bearer ${token}` },
        });
        const body = (await res.json().catch(() => ({}))) as {
            teams?: KnownTeam[];
        };
        const list = Array.isArray(body.teams) ? body.teams : [];
        knownTeams = { at: Date.now(), list };
        return list;
    } catch {
        return knownTeams?.list ?? [];
    }
}

/** Equipos que coinciden con lo escrito (de hoy y de otros días), con su deporte. */
export function searchTeams(
    query: string,
    known: KnownTeam[],
    events: SportsEvent[]
): KnownTeam[] {
    const q = plain(query);
    const all = new Map<string, KnownTeam>();
    for (const t of known) all.set(t.name, t);
    for (const e of events)
        for (const name of eventTeams(e))
            all.set(name, { name, sport: e.deporte });
    const hits = [...all.values()].filter(
        (t) => !q || ` ${plain(t.name)}`.includes(` ${q}`)
    );
    // Primero los que empiezan por lo escrito.
    return hits
        .sort(
            (a, b) =>
                Number(!plain(b.name).startsWith(q)) -
                    Number(!plain(a.name).startsWith(q)) ||
                a.name.localeCompare(b.name, 'es')
        )
        .slice(0, 60);
}

const sportReminderId = (e: SportsEvent) => `sport|${e.id}`;

/**
 * Pone solos los recordatorios de los partidos de «Mis equipos» (una vez cada
 * uno: si se quita, no vuelve). Lo hace cualquier aparato y va a todos.
 */
export function remindFavorites(events: SportsEvent[], now = appNow()): void {
    const teams = readTeams();
    if (!teams.length) return;
    for (const e of events) {
        if (e.start == null || e.start - SPORT_EARLY <= now) continue;
        const team = favoriteOf(e, teams);
        if (!team) continue;
        const id = sportReminderId(e);
        if (knownReminder(id)) continue;
        addReminder({
            id,
            title: e.titulo,
            channelTitle: preferredChannels(e)[0] ?? '',
            start: e.start,
            end: e.start + 150 * 60 * 1000,
            event: e,
            team,
        });
    }
}

/** Cada 15 min (y al cambiar «Mis equipos») mira la agenda para poner recordatorios. */
/** ¿Avisar antes de los partidos de «Mis equipos»? (en la cuenta, para todos los aparatos) */
export function favoriteAlerts(): boolean {
    return readChoices().notify !== false;
}

export function setFavoriteAlerts(on: boolean): void {
    const c = readChoices();
    c.notify = on;
    c.at = Date.now();
    writeChoices(c);
    window.dispatchEvent(new Event('zenit-sports-changed'));
}

export function installFavoriteReminders(): void {
    // Con los avisos quitados, los de «Mis equipos» se quedan callados (los
    // puestos a mano desde la guía siguen avisando).
    // Los puestos antes por error (p. ej. «Real Madrid Academy» con «Real
    // Madrid» elegido) tampoco avisan.
    setReminderSkip(
        (r) =>
            !!r.team &&
            (!favoriteAlerts() ||
                (!!r.event &&
                    !favoriteOf(r.event as SportsEvent, [r.team])))
    );
    const run = () => {
        if (!readTeams().length) return;
        void loadAgenda()
            .then((a) => a && remindFavorites(a.events))
            .catch(() => undefined);
    };
    setTimeout(run, 20_000);
    setInterval(run, 15 * 60 * 1000);
    window.addEventListener('zenit-sports-changed', () =>
        setTimeout(run, 1000)
    );
    window.addEventListener('zenit-sports-remote', () => setTimeout(run, 1000));
}
