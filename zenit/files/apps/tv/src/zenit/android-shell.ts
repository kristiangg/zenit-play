/**
 * Zenit Play: une la interfaz de TV (pensada para LG/Samsung) con la app de
 * Android TV / Fire TV de IPTVnator (tv-shell).
 *
 * La app Android carga esta interfaz en un WebView desde su servidor local
 * (http://127.0.0.1:43330) y habla con ella por `window.TvShell.postMessage`.
 * A la inversa, llama a `window.__tvShell.back()/menu()/media()` cuando se
 * pulsan Atrás, Menú o las teclas multimedia del mando.
 */

type ShellWindow = Window & {
    TvShell?: { postMessage(message: string): void };
    __tvShell?: Record<string, unknown>;
    __zenitDeviceService?: unknown;
    __zenitPlayer?: unknown;
    webOS?: { platformBack?: () => void };
    webapis?: unknown;
};

const shellWindow = () => window as ShellWindow;

export function isAndroidShell(): boolean {
    return typeof shellWindow().TvShell?.postMessage === 'function';
}

export function shellPost(...message: unknown[]): void {
    try {
        shellWindow().TvShell?.postMessage(JSON.stringify(message));
    } catch {
        /* el puente puede no existir mientras se cierra la página */
    }
}

/** La app Android muestra un error si la página no avisa de que ha arrancado. */
export function signalShellReady(): void {
    shellPost('onReady');
}

function keyTarget(): EventTarget {
    const active = document.activeElement;
    return active instanceof HTMLElement ? active : document.body;
}

/** Simula una tecla del mando; la interfaz de TV escucha `keydown`. */
function pressKey(key: string, keyCode: number): boolean {
    const target = keyTarget();
    const down = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
    });
    Object.defineProperty(down, 'keyCode', { get: () => keyCode });
    Object.defineProperty(down, 'which', { get: () => keyCode });
    target.dispatchEvent(down);
    const up = new KeyboardEvent('keyup', { key, bubbles: true });
    Object.defineProperty(up, 'keyCode', { get: () => keyCode });
    target.dispatchEvent(up);
    return true;
}

const MEDIA_KEYS: Record<string, [string, number]> = {
    playpause: ['MediaPlayPause', 10252],
    play: ['MediaPlay', 415],
    pause: ['MediaPause', 19],
    stop: ['MediaStop', 413],
    rewind: ['MediaRewind', 412],
    fastforward: ['MediaFastForward', 417],
};

/** Localizador del "servicio del dispositivo": el backend Java de la app. */
function installDeviceService(): void {
    const service = {
        url: `${location.origin}/api`,
        // El backend local no pide token; la interfaz exige uno no vacío.
        token: 'zenit-local',
    };
    shellWindow().__zenitDeviceService = {
        locate: (signal: AbortSignal) =>
            signal.aborted
                ? Promise.reject(new DOMException('Aborted', 'AbortError'))
                : Promise.resolve(service),
        invalidate: () => undefined,
    };
}

/**
 * Pantalla encendida mientras se ve vídeo. La interfaz de TV ya avisa al
 * "salvapantallas" de Samsung (webapis.appcommon); aquí ese aviso se traduce
 * al de Android.
 */
function installKeepScreenOn(): void {
    const w = shellWindow();
    if (w.webapis) return;
    w.webapis = {
        appcommon: {
            AppCommonScreenSaverState: { SCREEN_SAVER_ON: 1, SCREEN_SAVER_OFF: 0 },
            setScreenSaver: (
                state: number,
                success: () => void
            ) => {
                shellPost('setKeepScreenOn', state === 0);
                success();
            },
        },
    };
}

/**
 * Si el WebView no puede reproducir un vídeo (p. ej. un .ts en directo o un
 * .mkv con audio AC3), se abre en el reproductor nativo de Android, que
 * entiende muchos más formatos y deja elegir pista de audio.
 */
function installNativeFallback(): void {
    let lastUrl = '';
    let lastAt = 0;
    document.addEventListener(
        'error',
        (event) => {
            const target = event.target;
            if (
                !(target instanceof HTMLVideoElement) &&
                !(target instanceof HTMLSourceElement)
            )
                return;
            const video =
                target instanceof HTMLVideoElement
                    ? target
                    : (target.parentElement as HTMLVideoElement | null);
            const url =
                target instanceof HTMLSourceElement
                    ? target.src
                    : target.currentSrc || target.src;
            if (!video || !/^https?:\/\//i.test(url)) return;
            if (nativeFailed.has(url)) return;
            // Solo a pantalla completa: un fallo en una vista previa no abre nada.
            if (!video.closest('.native-player.fullscreen')) return;
            // Un mismo fallo puede llegar por <source> y por <video>.
            if (url === lastUrl && Date.now() - lastAt < 5000) return;
            lastUrl = url;
            lastAt = Date.now();
            openNativePlayer(url, video);
        },
        true
    );
}

export interface NativeResult {
    positionMs: number;
    durationMs: number;
    playedMs?: number;
    started: boolean;
    ended: boolean;
    failed: boolean;
}

/** Direcciones con las que el reproductor nativo ya falló (no repetir). */
const nativeFailed = new Set<string>();

function newId(): string {
    if (crypto.randomUUID) return crypto.randomUUID();
    const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
        b.toString(16).padStart(2, '0')
    ).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Abre el reproductor nativo de Android (Media3) y resuelve cuando se cierra.
 * Resuelve null si no se pudo abrir.
 */
export function runNativePlayer(
    url: string,
    options: { live: boolean; startSeconds?: number }
): Promise<NativeResult | null> {
    let path = '';
    try {
        path = new URL(url).pathname;
    } catch {
        return Promise.resolve(null);
    }
    const id = newId();
    return new Promise((resolve) => {
        const onResult = (event: Event) => {
            const detail = (event as CustomEvent<{ id?: string; result?: NativeResult | null }>)
                .detail;
            if (detail?.id !== id) return;
            window.removeEventListener('iptvnator:android-playback-result', onResult);
            const result = detail.result ?? null;
            if (!result || (result.failed && !result.started)) nativeFailed.add(url);
            resolve(result);
        };
        window.addEventListener('iptvnator:android-playback-result', onResult);
        shellPost('playNative', id, {
            url,
            hls: /\.m3u8?$/i.test(path),
            live: options.live,
            requiresFreshStreamUrl: false,
            startTime: options.live ? 0 : (options.startSeconds ?? 0),
            headers: {},
            captions: false,
            volume: 1,
            audibleVolume: 1,
        });
    });
}

/** Para el vídeo de la página: el proveedor suele permitir una sola conexión. */
function stopPageVideo(video: HTMLVideoElement | null | undefined): void {
    if (!video) return;
    try {
        video.pause();
        video.removeAttribute('src');
        video.querySelectorAll('source').forEach((source) => source.remove());
        video.load();
    } catch {
        /* nada */
    }
}

/** Sale de la pantalla completa de la interfaz (como pulsar Atrás). */
function leaveFullscreen(): void {
    setTimeout(() => {
        if (document.querySelector('.native-player.fullscreen'))
            pressKey('BrowserBack', 461);
    }, 60);
}

export function openNativePlayer(url: string, video?: HTMLVideoElement): void {
    const live = /\/live\//i.test(url);
    const start = video && !live && Number.isFinite(video.currentTime) ? video.currentTime : 0;
    stopPageVideo(video);
    void runNativePlayer(url, { live, startSeconds: start }).then(() => {
        if (live) leaveFullscreen();
    });
}

/**
 * En directo, el reproductor de Android solo ve una pista de audio si el canal
 * llega como HLS (.m3u8): ExoPlayer no admite varias pistas de audio dentro de
 * un mismo HLS. Pidiendo el canal en .ts aparecen todas (qha, qhb, qla…).
 * Si el proveedor no da .ts, se vuelve a la dirección original.
 */
function liveAsTs(url: string): string | null {
    try {
        const parsed = new URL(url);
        if (!/\/live\//i.test(parsed.pathname) || !/\.m3u8$/i.test(parsed.pathname))
            return null;
        parsed.pathname = parsed.pathname.replace(/\.m3u8$/i, '.ts');
        return parsed.toString();
    } catch {
        return null;
    }
}

async function playLive(url: string): Promise<NativeResult | null> {
    const ts = liveAsTs(url);
    if (ts && !nativeFailed.has(ts)) {
        const result = await runNativePlayer(ts, { live: true });
        if (result && (result.started || !result.failed)) return result;
    }
    return runNativePlayer(url, { live: true });
}

/**
 * El reproductor de la interfaz llama aquí (parche en player.ts): películas y
 * episodios van al reproductor nativo; los canales en directo, al ponerlos a
 * pantalla completa (la vista previa pequeña sigue siendo de la página).
 */
function installNativePlayer(): void {
    let current: { kind: string; url: string } | null = null;
    shellWindow().__zenitPlayer = {
        livePreview: false,
        current: (kind: string, url: string) => {
            current = { kind, url };
        },
        play: (url: string, startSeconds: number) =>
            nativeFailed.has(url)
                ? Promise.resolve(null)
                : runNativePlayer(url, { live: false, startSeconds }),
        leave: leaveFullscreen,
    };
    let handing = false;
    const check = () => {
        const box = document.querySelector('.native-player.fullscreen');
        if (!box || handing || current?.kind !== 'live') return;
        const url = current.url;
        if (nativeFailed.has(url)) return;
        handing = true;
        stopPageVideo(box.querySelector('video'));
        void playLive(url).then(() => {
            handing = false;
            // De vuelta del reproductor nativo: a la lista de canales.
            leaveFullscreen();
        });
    };
    new MutationObserver(() => setTimeout(check, 250)).observe(document.documentElement, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
    });
}

/** Abre el teclado de Android al pulsar OK sobre un campo de texto. */
function installKeyboard(): void {
    document.addEventListener(
        'keydown',
        (event) => {
            if (event.key !== 'Enter') return;
            const el = event.target;
            if (
                el instanceof HTMLTextAreaElement ||
                (el instanceof HTMLInputElement &&
                    !['button', 'submit', 'checkbox', 'radio', 'range'].includes(
                        el.type
                    ))
            )
                shellPost('showKeyboard');
        },
        true
    );
}

/**
 * inlineVideo: el vídeo lo pinta el reproductor de Android incrustado detrás
 * de la página (zenit-video.ts). Si no, películas y pantalla completa se abren
 * en el reproductor de Android aparte (NativePlayerActivity).
 */
export function installAndroidShell(inlineVideo = false): void {
    if (!isAndroidShell()) return;
    const w = shellWindow();
    document.documentElement.classList.add('zenit-android');
    installDeviceService();
    installKeepScreenOn();
    if (inlineVideo) {
        shellWindow().__zenitPlayer = { inline: true, current: () => undefined };
    } else {
        installNativeFallback();
        installNativePlayer();
    }
    installKeyboard();
    // En la pantalla principal, Atrás cierra la app (como en LG).
    w.webOS = { ...(w.webOS ?? {}), platformBack: () => shellPost('exitApp') };
    w.__tvShell = {
        back: () => pressKey('BrowserBack', 461),
        // ≡ en directo: al canal anterior (salta entre los dos últimos).
        menu: () => {
            const z = (window as unknown as {
                __zenitTv?: { playing?: { kind: string }; previousChannel?: () => string | undefined };
            }).__zenitTv;
            if (z?.playing?.kind !== 'live') return true;
            const title = z.previousChannel?.();
            window.dispatchEvent(
                new CustomEvent('zenit-osd', {
                    detail: title ? `↩ ${title}` : 'Aún no hay canal anterior',
                })
            );
            return true;
        },
        media: (action: string) => {
            const key = MEDIA_KEYS[action];
            return key ? pressKey(key[0], key[1]) : false;
        },
        // Solo se usa con vídeo HTML a pantalla completa nativa (no es el caso).
        key: () => false,
    };
}
