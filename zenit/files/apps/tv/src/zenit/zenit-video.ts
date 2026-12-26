/**
 * Zenit Play: el <video> de la interfaz de TV, movido al reproductor de Android.
 *
 * La interfaz de TV maneja un único <video> (player.ts). En Android TV ese
 * <video> no reproduce los canales del proveedor, así que aquí se le cambian
 * las piezas que usa (src, play, pause, currentTime, duration, eventos…) por
 * órdenes al reproductor de Android (ExoPlayer, ZenitVideo.java), que pinta el
 * vídeo DETRÁS de la página. La página deja transparente ese hueco y dibuja
 * sus controles encima, igual que con un <video> normal.
 */
import { isAndroidShell, shellPost } from './android-shell';
import { isDownloaded } from './zenit-downloads';
import { gatePlayback, recordingOf, subscribeRecordings } from './zenit-recordings';
import { askPin, channelNeedsPin } from './zenit-org';
import { isProviderUrl, netToast, onOtherServers, serverTrouble, setIdleCheck, tvRewrite } from './zenit-failover';
import type { ZenitWatching } from '../../../web/src/zenit-watching';

export interface AudioTrack {
    group: number;
    track: number;
    label?: string | null;
    language?: string | null;
    channels?: number;
    codec?: string | null;
    selected: boolean;
    supported: boolean;
}

interface NativeState {
    type: string;
    url?: string | null;
    positionMs?: number;
    durationMs?: number;
    playing?: boolean;
    playWhenReady?: boolean;
    seekable?: boolean;
    started?: boolean;
    audio?: AudioTrack[];
    subs?: SubTrack[];
    message?: string;
    /** Código del fallo en Media3 (5002, 4003…): se enseña para saber qué pasó. */
    code?: number;
    /** Lo que contestó el servidor, si el fallo es suyo (403, 404…). */
    http?: number;
    /** Si antes ya había fallado por el aparato, con qué código. */
    device?: number;
    /** Con 429 («demasiadas peticiones»): los segundos que pide esperar el servidor. */
    retryAfter?: number;
    /** 'busy': lo que Android va a esperar antes de pedirlo otra vez. */
    waitMs?: number;
    /** 'external': otro reproductor instalado (VLC, MX Player…) que lo ha abierto. */
    app?: string;
    /** El aparato no puede con este vídeo: 'codec' (no arranca) o 'audio' (sin sonido). */
    unplayable?: string;
    why?: string;
}

export interface SubTrack {
    group: number;
    track: number;
    label?: string | null;
    language?: string | null;
    codec?: string | null;
    forced?: boolean;
    selected: boolean;
    supported: boolean;
}

const st = {
    src: '',
    loadedUrl: '',
    sent: false,
    paused: true,
    ended: false,
    time: 0,
    duration: NaN,
    readyState: 0,
    seeking: false,
    seekable: false,
    error: null as null | { code: number; message: string },
    audio: [] as AudioTrack[],
    subs: [] as SubTrack[],
};

let element: HTMLVideoElement | null = null;

/** Ajustes → Audio y subtítulos (los guarda zenit-subtitle-settings.tsx). */
export interface SubsPrefs {
    /** "es", "en"…; vacío = el audio que traiga el vídeo. */
    audioLang: string;
    /** forced = forzados automáticos; always = siempre en subLang; off = nunca. */
    subMode: 'forced' | 'always' | 'off';
    subLang: string;
    scale: number;
    color: string;
    box: boolean;
}
export const SUBS_DEFAULTS: SubsPrefs = {
    audioLang: 'es',
    subMode: 'forced',
    subLang: 'es',
    scale: 1.3,
    color: '#FFFFFF',
    box: false,
};
/**
 * Cada perfil tiene sus ajustes de audio y subtítulos: el principal usa la
 * clave de siempre y los demás «<clave>:usuario~perfil» (como en zenit-profiles.ts).
 */
function profileKey(base: string): string {
    try {
        const user = localStorage.getItem('family.user') ?? '';
        const id = localStorage.getItem(`zenit.profile:${user}`) ?? '';
        return id ? `${base}:${user}~${id}` : base;
    } catch {
        return base;
    }
}
const SUBS_KEY = () => profileKey('zenit.subs');

export function subsPrefs(): SubsPrefs {
    try {
        return { ...SUBS_DEFAULTS, ...JSON.parse(localStorage.getItem(SUBS_KEY()) || '{}') };
    } catch {
        return { ...SUBS_DEFAULTS };
    }
}

/** A quién van las órdenes: Android, o la propia tele (zenit-webtv-video.ts). */
type VideoSink = (op: string, data: Record<string, unknown>) => void;
let sink: VideoSink = (op, data) => shellPost('zenitVideo', op, data);

export function setVideoSink(next: VideoSink): void {
    sink = next;
}

function video(op: string, data?: Record<string, unknown>): void {
    // Cada vídeo nuevo lleva los ajustes de idioma y subtítulos.
    const payload =
        op === 'load' || op === 'loadLocal' ? { ...(data ?? {}), prefs: subsPrefs() } : (data ?? {});
    sink(op, payload);
}

function fire(name: string): void {
    element?.dispatchEvent(new Event(name));
}

function isLive(url: string): boolean {
    try {
        return /\/live\//i.test(new URL(url).pathname);
    } catch {
        return false;
    }
}

/** Canal en directo en .ts: ExoPlayer solo ve todas las pistas de audio así. */
function playableUrl(url: string): string {
    try {
        const parsed = new URL(url);
        if (/\/live\//i.test(parsed.pathname) && /\.m3u8$/i.test(parsed.pathname))
            parsed.pathname = parsed.pathname.replace(/\.m3u8$/i, '.ts');
        return parsed.toString();
    } catch {
        return url;
    }
}

/**
 * Lo emitido (catch-up): el proveedor da cada trozo con una hora de inicio, así
 * que avanzar o retroceder es volver a pedirlo desde otro minuto. Aquí se
 * lleva la cuenta para que la barra muestre el programa entero.
 */
export interface CatchupSession {
    id: string;
    /** Duración del programa (segundos). */
    duration: number;
    /** Hasta dónde se puede ir (lo ya emitido, en segundos desde el inicio). */
    available(): number;
    /** Dirección empezando "offset" segundos después del inicio (minutos enteros). */
    build(offset: number): string;
}
let catchup: CatchupSession | null = null;
let catchupActive = false;
let catchupBase = 0;
let catchupReloading = false;

export function setCatchup(session: CatchupSession | null): void {
    catchup = session;
}

/** Título que se va a abrir (lo dice player.ts): para usar su descarga. */
let opening: { url: string; id?: string } | undefined;
/** URL que debe contar Android; 'local' = un fichero descargado. */
let expected = '';

function resetState(): void {
    st.paused = true;
    st.ended = false;
    st.time = 0;
    st.duration = NaN;
    st.readyState = 0;
    st.seeking = false;
    st.seekable = false;
    st.error = null;
    st.audio = [];
    st.subs = [];
}

const ADOPTED = new Set<string>();

/** Cambia las piezas del <video> que usa la interfaz de TV. */
function adopt(el: HTMLVideoElement): void {
    if ((el as unknown as { __zenitNative?: boolean }).__zenitNative) return;
    element = el;
    // Android pinta un botón de "play" gris en los <video> sin imagen: fuera.
    el.setAttribute(
        'poster',
        'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
    );
    const define = (name: string, descriptor: PropertyDescriptor) => {
        ADOPTED.add(name);
        Object.defineProperty(el, name, { configurable: true, ...descriptor });
    };
    define('__zenitNative', { value: true });
    define('src', {
        get: () => st.src,
        set: (value: unknown) => {
            st.src = value ? String(value) : '';
        },
    });
    define('currentSrc', { get: () => st.loadedUrl });
    define('paused', { get: () => st.paused });
    define('ended', { get: () => st.ended });
    define('readyState', { get: () => st.readyState });
    define('seeking', { get: () => st.seeking });
    define('error', { get: () => st.error });
    define('duration', { get: () => st.duration });
    define('seekable', {
        get: () => {
            const ok = st.seekable && Number.isFinite(st.duration) && st.duration > 0;
            return {
                length: ok ? 1 : 0,
                start: () => 0,
                end: () => st.duration,
            };
        },
    });
    define('currentTime', {
        get: () => st.time,
        set: (value: number) => {
            if (!Number.isFinite(value) || !st.loadedUrl) return;
            if (catchupActive && catchup) {
                const limit = Math.max(0, Math.min(catchup.duration, catchup.available()) - 5);
                const t = Math.min(Math.max(0, value), limit);
                st.time = t;
                st.seeking = true;
                fire('seeking');
                const base = Math.floor(t / 60) * 60;
                if (base === catchupBase) {
                    video('seek', { ms: Math.round((t - base) * 1000) });
                } else {
                    catchupBase = base;
                    catchupReloading = true;
                    expected = catchup.build(base);
                    video('load', { url: expected, live: false, startMs: Math.round((t - base) * 1000) });
                }
                return;
            }
            st.time = Math.max(0, value);
            st.seeking = true;
            video('seek', { ms: Math.round(st.time * 1000) });
            fire('seeking');
        },
    });
    const getAttribute = el.getAttribute.bind(el);
    const removeAttribute = el.removeAttribute.bind(el);
    define('getAttribute', {
        value: (name: string) =>
            name.toLowerCase() === 'src' ? st.src || null : getAttribute(name),
    });
    define('removeAttribute', {
        value: (name: string) => {
            if (name.toLowerCase() === 'src') st.src = '';
            else removeAttribute(name);
        },
    });
    define('load', {
        value: () => {
            resetState();
            resetRecovery();
            if (st.src) {
                st.loadedUrl = st.src;
                st.sent = false;
                // Película o episodio: "0:00" mientras carga, no "EN DIRECTO".
                if (!isLive(st.src)) st.duration = 0;
            } else {
                if (st.loadedUrl) video('stop');
                st.loadedUrl = '';
                st.sent = false;
            }
            sync();
        },
    });
    define('play', {
        value: () => {
            if (!st.loadedUrl) return Promise.resolve();
            st.paused = false;
            st.ended = false;
            fire('play');
            if (!st.sent) {
                st.sent = true;
                const id =
                    opening && opening.url === st.loadedUrl ? opening.id : undefined;
                catchupActive = !!catchup && !!id && id === catchup.id;
                catchupBase = 0;
                catchupReloading = false;
                if (id && !isLive(st.loadedUrl) && isDownloaded(id)) {
                    // Ya descargado: se ve desde la tele/pen, sin internet.
                    expected = 'local';
                    video('loadLocal', { id, startMs: 0 });
                } else {
                    // Mientras se graba: el mismo canal se ve desde la grabación
                    // y para otra cosa se avisa antes (una sola conexión).
                    const loaded = st.loadedUrl;
                    const live = isLive(loaded);
                    // Al servidor que funciona ahora (por si se cayó el primero).
                    expected = playableUrl(tvRewrite(loaded));
                    const current = (
                        window as unknown as {
                            __zenitTv?: { current?: { id: string; providerId: string; raw?: Record<string, unknown> } };
                        }
                    ).__zenitTv?.current;
                    const locked =
                        live && !!current && current.id === id &&
                        channelNeedsPin(current.raw, current.providerId);
                    void (locked ? askPin('Este canal está bloqueado') : Promise.resolve(true))
                        .then((ok) => (ok ? gatePlayback(id, expected) : null))
                        .then((url) => {
                        if (st.loadedUrl !== loaded) return; // ya se ha abierto otra cosa
                        if (url === null) {
                            st.sent = false;
                            (window as unknown as { __tvShell?: { back(): void } }).__tvShell?.back();
                            return;
                        }
                        expected = url;
                        video('load', { url, live, startMs: 0 });
                    });
                }
            } else video('play');
            sync();
            return Promise.resolve();
        },
    });
    define('pause', {
        value: () => {
            if (!st.loadedUrl) return;
            if (st.sent) video('pause');
            if (!st.paused) {
                st.paused = true;
                fire('pause');
            }
        },
    });
}

/** Samsung: este vídeo lo pone el reproductor de la tele, no el <video>. */
export function adoptVideo(el: HTMLVideoElement): void {
    resetState();
    st.src = st.loadedUrl = '';
    st.sent = false;
    adopt(el);
    document.documentElement.classList.add('zenit-native-video');
    mountBackground();
}

/** Deshace `adoptVideo`: el <video> vuelve a funcionar por sí mismo. */
export function releaseVideo(): { element: HTMLVideoElement; src: string; paused: boolean } | null {
    const el = element;
    if (!el) return null;
    const was = { element: el, src: st.loadedUrl, paused: st.paused };
    resetRecovery();
    st.src = st.loadedUrl = '';
    st.sent = false;
    lastRect = 'hidden';
    video('rect', { w: 0, h: 0 });
    // Las piezas cambiadas están en el propio elemento: al quitarlas quedan las suyas.
    for (const name of ADOPTED) delete (el as unknown as Record<string, unknown>)[name];
    el.removeAttribute('poster');
    element = null;
    document.documentElement.classList.remove('zenit-native-video', 'zenit-video', 'zenit-video-fs');
    background.remove();
    hooks?.released();
    return was;
}

type Failure = Pick<NativeState, 'code' | 'http' | 'device' | 'retryAfter'>;

/** « (código 5002)» o « (código 5001 y 2004-429/30)» al final de un aviso, para saber qué ha fallado. */
const codeText = ({ code, http, device, retryAfter }: Failure) =>
    code
        ? ` (código ${device && device !== code ? `${device} y ` : ''}${code}${http ? `-${http}` : ''}${
              retryAfter ? `/${retryAfter}` : ''
          })`
        : '';

/** Lo que cuenta el reproductor de Android (o el de la tele Samsung). */
export function nativeEvent(state: NativeState): void {
    if (!element || !st.loadedUrl) return;
    if (
        state.url &&
        (expected === 'local'
            ? !state.url.startsWith('file:')
            : state.url !== expected)
    )
        return; // de otro vídeo
    if (typeof state.positionMs === 'number' && !st.seeking)
        st.time = state.positionMs / 1000;
    if (typeof state.durationMs === 'number')
        st.duration = state.durationMs > 0 ? state.durationMs / 1000 : NaN;
    if (catchupActive && catchup) {
        if (typeof state.positionMs === 'number' && !st.seeking)
            st.time = catchupBase + state.positionMs / 1000;
        st.duration = catchup.duration;
        state.seekable = true;
        if (catchupReloading && (state.type === 'playing' || state.type === 'ready')) {
            catchupReloading = false;
            st.seeking = false;
            if (typeof state.positionMs === 'number')
                st.time = catchupBase + state.positionMs / 1000;
            fire('seeked');
            fire('timeupdate');
        }
    }
    if (typeof state.seekable === 'boolean') st.seekable = state.seekable;
    if (Array.isArray(state.audio)) {
        st.audio = state.audio;
        refreshAudioDialog();
    }
    if (Array.isArray(state.subs)) {
        st.subs = state.subs;
        refreshAudioDialog();
    }
    switch (state.type) {
        case 'ready':
            clearStall();
            if (st.readyState < 4) {
                st.readyState = 4;
                fire('loadedmetadata');
                fire('durationchange');
                fire('canplay');
            }
            break;
        case 'playing':
            clearStall();
            healthy();
            st.readyState = 4;
            st.paused = false;
            st.ended = false;
            fire('playing');
            break;
        case 'pause':
            clearStall();
            if (!st.paused) {
                st.paused = true;
                fire('pause');
            }
            break;
        case 'waiting':
            armStall();
            fire('waiting');
            break;
        case 'ended':
            // Un directo no acaba nunca: si "acaba", es que se ha cortado.
            if (canRecover() && isLive(st.loadedUrl)) {
                void recover('ended');
                break;
            }
            st.ended = true;
            st.paused = true;
            fire('ended');
            break;
        case 'seeked':
            st.seeking = false;
            if (typeof state.positionMs === 'number')
                st.time = (catchupActive ? catchupBase : 0) + state.positionMs / 1000;
            fire('seeked');
            fire('timeupdate');
            break;
        case 'timeupdate':
            if (state.playing) fire('timeupdate');
            break;
        case 'safe':
            // Ha fallado y Android lo vuelve a abrir solo (modo compatible, o pedido como VLC).
            clearStall();
            console.warn('[zenit] Segundo intento');
            break;
        case 'busy':
            // «Demasiadas peticiones»: Android espera y sigue solo; reabrirlo lo alargaría.
            clearStall();
            netToast('El servidor está ocupado. Espera un momento…', (state.waitMs ?? 5000) + 3000);
            break;
        case 'external':
            // Este aparato no podía con el vídeo y se ha abierto en VLC / MX Player.
            clearStall();
            netToast(
                `Este vídeo no se puede ver con el reproductor de Zenit Play en este aparato: se ha abierto en ${state.app ?? 'otro reproductor'}. Al terminar, pulsa Atrás.`,
                10000
            );
            console.warn(`[zenit] Abierto en otro reproductor (${state.why ?? '?'})`);
            if (!st.paused) {
                st.paused = true;
                fire('pause');
            }
            break;
        case 'noaudio':
            netToast(
                'Este aparato no tiene sonido para este vídeo. Instala VLC (gratis, en la tienda de apps) y se abrirá allí solo.',
                12000
            );
            break;
        case 'error':
            if (state.unplayable) {
                // Es el aparato, no el servidor: reintentar o cambiar de servidor no sirve.
                clearStall();
                netToast(
                    `Este aparato no puede reproducir este vídeo. Instala VLC (gratis, en la tienda de apps) y se abrirá allí solo.${codeText(state)}`,
                    12000
                );
                st.error = { code: 4, message: state.message ?? 'error' };
                fire('error');
                break;
            }
            if (canRecover()) {
                void recover('error', state);
                break;
            }
            st.error = { code: 4, message: state.message ?? 'error' };
            fire('error');
            break;
        default:
            break;
    }
}

// ----------------------------------------------------- servidor caído

/**
 * Si el vídeo falla, se corta o se queda cargando, se comprueba el servidor:
 * si se ha caído se pasa al siguiente de la lista y se sigue por donde ibas;
 * si no, se reintenta una vez (el problema puede ser solo de ese canal).
 */
const STALL_MS = 20_000;
let stallTimer: ReturnType<typeof setTimeout> | undefined;
let attempts = 0;
let recovering = false;
let playingSince = 0;
/** La misma película en otra dirección de la lista (ver currentCopy). */
let copyUrl = '';
/** Direcciones de este vídeo que el servidor ya ha rechazado. */
let refused: string[] = [];
let deviceFailure: number | undefined;

interface ListedMovie {
    kind: string;
    providerId: string;
    title: string;
    raw?: Record<string, unknown>;
}

/**
 * El servidor rechaza esta película. Lo guardado en favoritos o «Seguir
 * viendo» lleva la dirección de cuando se guardó: si el proveedor la ha subido
 * otra vez, ya no vale. Se busca la misma en la lista de ahora.
 */
async function currentCopy(loaded: string): Promise<string | null> {
    const parts = /^(.*\/movie\/[^/]+\/[^/]+\/)([^/.]+)(?:\.([a-z0-9]+))?$/i.exec(loaded);
    const tv = (
        window as unknown as {
            __zenitTv?: {
                current?: ListedMovie;
                allTitles?: (kind: 'movie') => Promise<ListedMovie[]>;
            };
        }
    ).__zenitTv;
    const item = tv?.current;
    if (!parts || copyUrl || item?.kind !== 'movie' || item.providerId !== parts[2]) return null;
    const extension = (m: ListedMovie) => String(m.raw?.container_extension ?? '').trim();
    const name = (m: ListedMovie) => m.title.toLowerCase().replace(/\s+/g, ' ').trim();
    const tmdb = (m: ListedMovie) => Number(m.raw?.tmdb_id) || 0;
    const url = (m: ListedMovie) => `${parts[1]}${m.providerId}.${extension(m)}`;
    try {
        const movies = ((await tv?.allTitles?.('movie')) ?? []).filter((m) => extension(m));
        const same = movies.find((m) => m.providerId === item.providerId);
        if (same && url(same) !== loaded) return url(same);
        const wanted = same ?? item;
        const other = movies.find(
            (m) =>
                m.providerId !== item.providerId &&
                name(m) === name(wanted) &&
                (!tmdb(m) || !tmdb(wanted) || tmdb(m) === tmdb(wanted))
        );
        return other ? url(other) : null;
    } catch {
        return null;
    }
}

function resetRecovery(): void {
    clearStall();
    copyUrl = '';
    refused = [];
    deviceFailure = undefined;
    attempts = 0;
    recovering = false;
    playingSince = 0;
}
function clearStall(): void {
    clearTimeout(stallTimer);
    stallTimer = undefined;
}
function armStall(): void {
    if (stallTimer || !canRecover()) return;
    stallTimer = setTimeout(() => {
        stallTimer = undefined;
        if (!st.paused) void recover('stall');
    }, STALL_MS);
}
/** Tras un rato viéndose bien, un corte nuevo vuelve a tener reintentos. */
function healthy(): void {
    if (!playingSince) playingSince = Date.now();
    else if (Date.now() - playingSince > 60_000) attempts = 0;
}
function canRecover(): boolean {
    return (
        !recovering &&
        attempts < 3 &&
        !!st.loadedUrl &&
        !catchupActive &&
        expected !== 'local' &&
        isProviderUrl(expected)
    );
}

async function recover(
    reason: 'error' | 'ended' | 'stall',
    failure: Failure = {}
): Promise<void> {
    const { code, http } = failure;
    // El primer fallo del aparato se recuerda aunque luego se pruebe otra dirección.
    deviceFailure = failure.device ?? deviceFailure;
    const loaded = st.loadedUrl;
    const failed = expected;
    const live = isLive(loaded);
    const busy = http === 429 && !live;
    const at = st.time;
    recovering = true;
    attempts += 1;
    playingSince = 0;
    clearStall();
    netToast('Reconectando…', 8000);
    // Un servidor ocupado responde: ni se comprueba ni se busca nada en él.
    // A la vez se mira si en otro aparato han pulsado «Ver aquí»: entonces no se reconecta.
    const [next, mine] = await Promise.all([
        busy ? null : serverTrouble(failed),
        (window as unknown as { __zenitWatching?: ZenitWatching }).__zenitWatching?.stillMine() ?? true,
    ]);
    if (!mine) return;
    const copy = !next && !busy && !live && http ? await currentCopy(loaded) : null;
    recovering = false;
    if (st.loadedUrl !== loaded || expected !== failed) return; // ya se ve otra cosa
    if (copy) copyUrl = copy;
    // Rechazada dos veces: el mismo vídeo en otro servidor del proveedor.
    if (http && !live) refused.push(failed);
    const elsewhere =
        http && !live && !next && !copy && attempts === (busy ? 1 : 2)
            ? onOtherServers(failed).find((url) => !refused.includes(url))
            : undefined;
    if (!copy && !next && !elsewhere && reason === 'error' && (attempts > 1 || busy)) {
        // El servidor responde: es este canal o película. Se avisa como siempre.
        const text = codeText({ ...failure, device: deviceFailure });
        netToast(
            busy
                ? `El servidor está ocupado ahora mismo. Espera un minuto y pulsa Reintentar${text}`
                : `No se puede ver ahora mismo${text}`,
            code ? 8000 : 3000
        );
        st.error = { code: 4, message: 'error' };
        fire('error');
        return;
    }
    if (next) netToast('Cambiado a otro servidor del proveedor');
    expected = elsewhere ?? playableUrl(tvRewrite(copyUrl || loaded));
    video('load', { url: expected, live, startMs: live ? 0 : Math.max(0, Math.round(at * 1000) - 3000) });
    if (st.paused) video('pause');
    // Para el registro técnico (sin direcciones).
    console.warn(`[zenit] Vídeo recuperado (${reason}${next ? ', otro servidor' : copy ? ', dirección nueva' : elsewhere ? ', solo este vídeo en otro servidor' : ''})`);
}

setIdleCheck(() => !st.loadedUrl);

// ---------------------------------------------------------------- foco

/**
 * A pantalla completa la página está oculta (visibility) y no se le puede dar
 * el foco: al volver, si el foco se ha quedado en el aire, se devuelve a donde
 * estabas (el canal, la ficha…).
 */
let lastFocus: HTMLElement | null = null;
document.addEventListener(
    'focusin',
    (event) => {
        const el = event.target as HTMLElement;
        if (el?.closest?.('.native-player, [data-tv-modal]')) return;
        lastFocus = el;
    },
    true
);

function refocusAfterFullscreen(): void {
    const attempt = (left: number) =>
        requestAnimationFrame(() => {
            const active = document.activeElement as HTMLElement | null;
            const lost =
                !active ||
                active === document.body ||
                !active.offsetWidth ||
                !!active.closest('.native-player.fullscreen');
            if (!lost) return;
            const candidates = [
                lastFocus,
                document.querySelector<HTMLElement>('.channel-pane .channel[aria-pressed="true"]'),
                document.querySelector<HTMLElement>('[data-focus="detail-play"]'),
                document.querySelector<HTMLElement>('main button'),
            ];
            const target = candidates.find((c) => c?.isConnected && c.offsetWidth);
            target?.focus();
            if (document.activeElement !== target && left > 0) attempt(left - 1);
        });
    attempt(5);
}

// ---------------------------------------------------------------- el hueco

let lastRect = '';

/** Coloca el vídeo de Android en el sitio del reproductor de la página. */
function sync(): void {
    const frame = document.querySelector<HTMLElement>('.native-player');
    const root = document.documentElement;
    const rect = frame?.getBoundingClientRect();
    const visible =
        !!st.loadedUrl &&
        !!frame &&
        !!rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        getComputedStyle(frame).display !== 'none';
    const fullscreen = visible && !!frame?.classList.contains('fullscreen');
    const wasFullscreen = root.classList.contains('zenit-video-fs');
    root.classList.toggle('zenit-video', visible);
    root.classList.toggle('zenit-video-fs', fullscreen);
    if (wasFullscreen && !fullscreen) refocusAfterFullscreen();
    const key = visible
        ? [rect!.left, rect!.top, rect!.width, rect!.height, innerWidth]
              .map((n) => Math.round(n))
              .join(',')
        : 'hidden';
    if (key === lastRect) return;
    lastRect = key;
    if (visible) {
        root.style.setProperty('--zx', `${rect!.left}px`);
        root.style.setProperty('--zy', `${rect!.top}px`);
        root.style.setProperty('--zw', `${rect!.width}px`);
        root.style.setProperty('--zh', `${rect!.height}px`);
        video('rect', {
            x: rect!.left,
            y: rect!.top,
            w: rect!.width,
            h: rect!.height,
            vw: innerWidth,
        });
    } else video('rect', { w: 0, h: 0 });
}

// ---------------------------------------------------------------- audio

const LANGUAGES: Record<string, string> = {
    spa: 'Español', es: 'Español', esp: 'Español', cat: 'Catalán', ca: 'Catalán',
    glg: 'Gallego', eus: 'Euskera', baq: 'Euskera', eng: 'Inglés', en: 'Inglés',
    fra: 'Francés', fre: 'Francés', fr: 'Francés', deu: 'Alemán', ger: 'Alemán',
    de: 'Alemán', ita: 'Italiano', it: 'Italiano', por: 'Portugués', pt: 'Portugués',
    und: 'Sin idioma', mul: 'Varios idiomas', esa: 'Español', esl: 'Español',
};

function audioName(t: AudioTrack, n: number): string {
    const code = (t.language ?? '').trim();
    const label = (t.label ?? '').trim();
    let name: string;
    if (label && !/^q[a-t][a-z]$/i.test(label)) name = label;
    else if (/^q[a-t][a-z]$/i.test(code || label))
        name = `Audio ${n} (${(code || label).toLowerCase()})`;
    else name = LANGUAGES[code.toLowerCase()] ?? (code ? code : `Audio ${n}`);
    const ch =
        t.channels === 1 ? 'mono' : t.channels === 2 ? 'estéreo' : t.channels && t.channels >= 6 ? `${t.channels === 6 ? '5.1' : t.channels === 8 ? '7.1' : `${t.channels} canales`}` : '';
    return ch ? `${name} · ${ch}` : name;
}

/** Samsung y LG (zenit-webtv-video.ts): pistas del <video> y avisos. */
interface WebTvHooks {
    /** Vuelve a mirar las pistas del vídeo que se está viendo. */
    tracks(kind: 'audio' | 'subs'): void;
    /** Con qué se está viendo, para saber qué pasa si faltan pistas. Vacío: nada que contar. */
    note(): string;
    /** Aún se está mirando qué subtítulos trae. */
    looking(): boolean;
    released(): void;
    /** Canal que puede traer más audios de los que ve el <video>. */
    search(): (() => void) | null;
    /** Película que se puede abrir en otro reproductor que sí pone subtítulos. */
    withSubs(): (() => void) | null;
}
let hooks: WebTvHooks | undefined;

export function setTracks(audio: AudioTrack[], subs: SubTrack[]): void {
    const now = JSON.stringify([audio, subs]);
    if (now === JSON.stringify([st.audio, st.subs])) {
        const box = audioDialog?.body;
        const note = box?.querySelector('.zenit-tracks-note');
        if (note) note.textContent = tracksNote();
        // Las pistas son las mismas, pero ya se sabe que hace falta el otro reproductor.
        const ready = !!hooks?.withSubs();
        if (audioDialog?.kind === 'subs' && ready !== !!box?.querySelector('[data-zenit-track="msx"]'))
            refreshAudioDialog();
        else if (audioDialog?.kind === 'subs' && !subs.length && !hooks?.looking()) {
            const looking = box?.querySelector('.zenit-tracks-none');
            if (looking) refreshAudioDialog();
        }
        return;
    }
    st.audio = audio;
    st.subs = subs;
    refreshAudioDialog();
}

let audioDialog: { body: HTMLElement; close: () => void; kind: 'audio' | 'subs' } | null = null;

function subName(t: SubTrack, n: number): string {
    const code = (t.language ?? '').trim().toLowerCase();
    const label = (t.label ?? '').trim();
    const lang = LANGUAGES[code] ?? LANGUAGES[code.split('-')[0]] ?? (code && code !== 'und' ? code : '');
    let name = label || lang || `Subtítulos ${n}`;
    if (label && lang && !label.toLowerCase().includes(lang.toLowerCase())) name = `${lang} · ${label}`;
    if (t.forced) name += ' (forzados)';
    return name;
}

function refreshSubsDialog(body: HTMLElement, close: () => void): void {
    const tracks = st.subs.filter((t) => t.supported !== false);
    const keep = document.activeElement?.getAttribute('data-zenit-track');
    const none = !tracks.some((t) => t.selected);
    const off = document.createElement('button');
    off.className = 'zenit-catchup-item';
    off.setAttribute('data-zenit-track', 'off');
    off.textContent = `${none ? '✓ ' : ''}Sin subtítulos`;
    off.addEventListener('click', () => {
        video('subtitles', { off: true });
        close();
    });
    body.append(off);
    if (keep === 'off' || (!keep && none)) off.focus();
    const other = tracks.length ? null : hooks?.withSubs();
    if (other) {
        const b = document.createElement('button');
        b.className = 'zenit-catchup-item';
        b.setAttribute('data-zenit-track', 'msx');
        b.textContent = '💬 Ver con subtítulos';
        b.addEventListener('click', () => {
            close();
            other();
        });
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent =
            'Se abre en el reproductor de Media Station X, por donde ibas. Tarda unos segundos. Pulsa Atrás para volver a Zenit Play.';
        body.append(b, p);
        b.focus();
    } else if (!tracks.length) {
        const p = document.createElement('p');
        p.className = hooks?.looking() ? 'muted zenit-tracks-none' : 'muted';
        p.textContent = st.subs.length
            ? 'Los subtítulos de este vídeo no se pueden mostrar en esta tele.'
            : hooks?.looking()
              ? 'Mirando si trae subtítulos…'
              : hooks
              ? 'Este vídeo no trae subtítulos que se puedan poner en esta tele.'
              : 'Este vídeo no trae subtítulos.';
        body.append(p);
    }
    tracks.forEach((t, i) => {
        const b = document.createElement('button');
        b.className = 'zenit-catchup-item';
        b.setAttribute('data-zenit-track', `${t.group}:${t.track}`);
        b.textContent = `${t.selected ? '✓ ' : ''}${subName(t, i + 1)}`;
        b.addEventListener('click', () => {
            video('subtitles', { group: t.group, track: t.track });
            close();
        });
        body.append(b);
        if (keep === `${t.group}:${t.track}` || (!keep && t.selected)) b.focus();
    });
    if (!body.contains(document.activeElement)) off.focus();
}

function refreshAudioDialog(): void {
    if (!audioDialog) return;
    const { body, close, kind } = audioDialog;
    const searching = document.activeElement?.getAttribute('data-zenit-track') === 'search';
    fillAudioDialog(audioDialog);
    if (!hooks) return;
    const search = kind === 'audio' ? hooks.search() : null;
    if (search) {
        const b = document.createElement('button');
        b.className = 'zenit-catchup-item';
        b.setAttribute('data-zenit-track', 'search');
        b.textContent = '🔍 Buscar otros audios (fútbol con la radio…)';
        b.addEventListener('click', () => {
            close();
            search();
        });
        body.append(b);
        if (searching || !body.contains(document.activeElement)) b.focus();
    }
    if (!hooks.note()) return;
    const p = document.createElement('p');
    p.className = 'muted zenit-tracks-note';
    p.textContent = tracksNote();
    audioDialog.body.append(p);
}

const tracksNote = () =>
    `audios: ${st.audio.length} · subtítulos: ${st.subs.length} · ${hooks?.note()}`;

function fillAudioDialog({ body, close, kind }: NonNullable<typeof audioDialog>): void {
    if (kind === 'subs') {
        body.replaceChildren();
        refreshSubsDialog(body, close);
        return;
    }
    body.replaceChildren();
    const tracks = st.audio.filter((t) => t.supported !== false);
    if (!tracks.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = hooks
            ? 'No hay otras pistas de audio para elegir.'
            : 'Este canal no trae otras pistas de audio.';
        body.append(p);
        return;
    }
    const keep = document.activeElement?.getAttribute('data-zenit-track');
    tracks.forEach((t, i) => {
        const b = document.createElement('button');
        b.className = 'zenit-catchup-item';
        b.setAttribute('data-zenit-track', `${t.group}:${t.track}`);
        b.textContent = `${t.selected ? '✓ ' : ''}${audioName(t, i + 1)}`;
        b.addEventListener('click', () => {
            video('audio', { group: t.group, track: t.track });
            close();
        });
        body.append(b);
        if (keep === `${t.group}:${t.track}` || (!keep && t.selected)) b.focus();
    });
    if (!body.contains(document.activeElement))
        body.querySelector<HTMLElement>('button')?.focus();
}

export function openSubtitles(): void {
    openAudio('subs');
}

export function openAudio(kind: 'audio' | 'subs' = 'audio'): void {
    audioDialog?.close();
    const previous = document.activeElement as HTMLElement | null;
    const backdrop = document.createElement('div');
    backdrop.className = 'tv-dialog-backdrop zenit-catchup-backdrop';
    const dialog = document.createElement('div');
    dialog.className = 'tv-dialog zenit-catchup zenit-audio';
    dialog.setAttribute('data-tv-modal', '');
    dialog.setAttribute('role', 'dialog');
    const header = document.createElement('div');
    header.className = 'tv-dialog-header';
    const h = document.createElement('h2');
    h.textContent = kind === 'subs' ? 'Subtítulos' : 'Audio';
    const closeButton = document.createElement('button');
    closeButton.textContent = 'Cerrar';
    header.append(h, closeButton);
    const body = document.createElement('div');
    body.className = 'zenit-catchup-list';
    dialog.append(header, body);
    backdrop.append(dialog);
    document.body.append(backdrop);
    const onKey = (event: KeyboardEvent) => {
        const back =
            event.keyCode === 461 ||
            event.keyCode === 10009 ||
            event.key === 'Escape' ||
            event.key === 'BrowserBack';
        if (!back) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
    };
    const watching = hooks && setInterval(() => hooks?.tracks(kind), 1000);
    const close = () => {
        clearInterval(watching);
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        audioDialog = null;
        previous?.focus?.();
    };
    document.addEventListener('keydown', onKey, true);
    closeButton.addEventListener('click', close);
    audioDialog = { body, close, kind };
    hooks?.tracks(kind);
    refreshAudioDialog();
    if (!body.contains(document.activeElement)) closeButton.focus();
}

// ---------------------------------------------------------------- arranque

const background = document.createElement('div');
background.id = 'zenit-bg';
function mountBackground(): void {
    if (!background.isConnected) document.body.prepend(background);
}

export function installNativeVideo(): boolean {
    if (!isAndroidShell()) return false;
    const w = window as unknown as { __zenitVideoEvent?: (state: NativeState) => void };
    w.__zenitVideoEvent = nativeEvent;
    // Si empiezas a grabar el canal que estás viendo, la imagen pasa a salir de
    // la grabación: así no se usan dos conexiones a la vez.
    subscribeRecordings(() => {
        if (!st.sent || !st.loadedUrl || !isLive(st.loadedUrl)) return;
        const rec = recordingOf(opening?.url === st.loadedUrl ? opening.id : undefined);
        if (rec?.tail && expected !== rec.tail) {
            expected = rec.tail;
            video('load', { url: rec.tail, live: true, startMs: 0 });
        }
    });
    const player = (window as unknown as { __zenitPlayer?: { current?: unknown } })
        .__zenitPlayer;
    if (player)
        Object.assign(player, {
            current: (_kind: string, url: string, id?: string) => openingVideo(url, id),
            downloaded: isDownloaded,
        });
    document.documentElement.classList.add('zenit-native-video');
    startNativeVideo();
    return true;
}

/** Título que se va a abrir (lo dice player.ts antes de cada vídeo). */
export function openingVideo(url: string, id?: string): void {
    opening = { url, id };
}

/** Botones de audio y subtítulos y el hueco del vídeo, en Android y en Samsung/LG. */
export function startNativeVideo(webTv?: WebTvHooks): void {
    hooks = webTv;
    const w = window as unknown as { __zenitAudio?: unknown; __zenitSubs?: unknown };
    w.__zenitAudio = { open: () => openAudio('audio') };
    w.__zenitSubs = {
        open: openSubtitles,
        // Al cambiar el tamaño o el color en Ajustes, se aplica al momento.
        changed: () => video('subStyle', { prefs: subsPrefs() }),
    };
    const mount = () => {
        // En Samsung solo algunos vídeos van detrás de la página: lo decide adoptVideo.
        if (webTv) return;
        mountBackground();
        const el = document.querySelector<HTMLVideoElement>('.native-player video');
        if (el && el !== element) adopt(el);
    };
    let queued = false;
    const queue = () => {
        if (queued || (webTv && !element)) return;
        queued = true;
        requestAnimationFrame(() => {
            queued = false;
            mount();
            sync();
        });
    };
    const start = () => {
        mount();
        new MutationObserver(queue).observe(document.body, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['class', 'style'],
        });
        setInterval(queue, 400);
        addEventListener('resize', queue);
        document.addEventListener('scroll', queue, true);
    };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
}
