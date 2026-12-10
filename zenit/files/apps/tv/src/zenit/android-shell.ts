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
            // Un mismo fallo puede llegar por <source> y por <video>.
            if (url === lastUrl && Date.now() - lastAt < 5000) return;
            lastUrl = url;
            lastAt = Date.now();
            openNativePlayer(url, video);
        },
        true
    );
}

export function openNativePlayer(url: string, video?: HTMLVideoElement): void {
    let path = '';
    try {
        path = new URL(url).pathname;
    } catch {
        return;
    }
    try {
        video?.pause();
    } catch {
        /* nada */
    }
    const id = crypto.randomUUID
        ? crypto.randomUUID()
        : '00000000-0000-4000-8000-' +
          Date.now().toString(16).padStart(12, '0').slice(-12);
    shellPost('playNative', id, {
        url,
        hls: /\.m3u8?$/i.test(path),
        live: /\/live\//i.test(path),
        requiresFreshStreamUrl: false,
        startTime: video && Number.isFinite(video.currentTime) ? video.currentTime : 0,
        headers: {},
        captions: false,
        volume: 1,
        audibleVolume: 1,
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

export function installAndroidShell(): void {
    if (!isAndroidShell()) return;
    const w = shellWindow();
    document.documentElement.classList.add('zenit-android');
    installDeviceService();
    installKeepScreenOn();
    installNativeFallback();
    installKeyboard();
    // En la pantalla principal, Atrás cierra la app (como en LG).
    w.webOS = { ...(w.webOS ?? {}), platformBack: () => shellPost('exitApp') };
    w.__tvShell = {
        back: () => pressKey('BrowserBack', 461),
        menu: () => true,
        media: (action: string) => {
            const key = MEDIA_KEYS[action];
            return key ? pressKey(key[0], key[1]) : false;
        },
        // Solo se usa con vídeo HTML a pantalla completa nativa (no es el caso).
        key: () => false,
    };
}
