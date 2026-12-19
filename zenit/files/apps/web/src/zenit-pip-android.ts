/**
 * Zenit Play: ventana flotante (imagen en imagen) en el móvil y la tablet Android.
 *
 * Avisa a la app (puente `TvShell`, mensaje ["zenitPip","state",{playing,w,h}])
 * de si hay un vídeo sonando, para que al salir de la app siga en una ventana
 * flotante. Mientras está flotando (evento `zenit-pip` de la app) solo se ve el
 * vídeo; el botón de pausa de la ventana llega como `zenit-pip-toggle`.
 * La parte de Android está en `ZenitPip.java`; en la tele no se activa.
 */

type Shell = { postMessage(message: string): void };

const STYLE_ID = 'zenit-pip-style';
const CSS = `
html.zenit-pip, html.zenit-pip body { background: #000 !important; overflow: hidden !important; }
html.zenit-pip body * { visibility: hidden !important; }
html.zenit-pip .zenit-pip-up {
    transform: none !important; filter: none !important; contain: none !important;
    perspective: none !important; will-change: auto !important; clip-path: none !important;
}
html.zenit-pip video.zenit-pip-video {
    visibility: visible !important; position: fixed !important; inset: 0 !important;
    width: 100vw !important; height: 100vh !important; max-width: none !important;
    max-height: none !important; margin: 0 !important; object-fit: contain !important;
    background: #000 !important; transform: none !important; z-index: 2147483647 !important;
}`;

function shell(): Shell | null {
    const tv = (window as unknown as { TvShell?: { postMessage?: unknown } }).TvShell;
    return tv && typeof tv.postMessage === 'function' ? (tv as Shell) : null;
}

function area(video: HTMLVideoElement): number {
    const box = video.getBoundingClientRect();
    return box.width * box.height;
}

/** El vídeo que se está viendo: el que suena y, si hay varios, el más grande. */
function mainVideo(onlyPlaying: boolean): HTMLVideoElement | null {
    let best: HTMLVideoElement | null = null;
    for (const video of Array.from(document.querySelectorAll('video'))) {
        if (!video.isConnected || (!video.currentSrc && !video.srcObject)) continue;
        if (onlyPlaying && (video.paused || video.ended)) continue;
        if (!best || area(video) > area(best)) best = video;
    }
    return best;
}

export function installAndroidPip(): void {
    const bridge = shell();
    if (!bridge || !/Android/i.test(navigator.userAgent)) return;

    let last = '';
    let floating = false;
    let target: HTMLVideoElement | null = null;

    const report = (force = false) => {
        const video = mainVideo(true);
        const state = {
            playing: !!video,
            w: video?.videoWidth || 16,
            h: video?.videoHeight || 9,
        };
        const key = JSON.stringify(state);
        if (!force && key === last) return;
        last = key;
        bridge.postMessage(JSON.stringify(['zenitPip', 'state', state]));
    };

    const unmark = () => {
        document.querySelectorAll('.zenit-pip-up').forEach((el) => el.classList.remove('zenit-pip-up'));
        target?.classList.remove('zenit-pip-video');
        target = null;
    };

    const mark = () => {
        unmark();
        target = mainVideo(true) ?? mainVideo(false);
        if (!target) return;
        target.classList.add('zenit-pip-video');
        // Un antepasado con transform/filter haría que el vídeo no ocupara toda la ventana.
        for (let el = target.parentElement; el && el !== document.body; el = el.parentElement)
            el.classList.add('zenit-pip-up');
    };

    const setFloating = (on: boolean) => {
        floating = on;
        if (!document.getElementById(STYLE_ID)) {
            const style = document.createElement('style');
            style.id = STYLE_ID;
            style.textContent = CSS;
            document.head.appendChild(style);
        }
        if (on) mark();
        else unmark();
        document.documentElement.classList.toggle('zenit-pip', on);
    };

    for (const type of ['play', 'playing', 'pause', 'ended', 'emptied', 'loadedmetadata'])
        document.addEventListener(type, () => {
            report();
            // Cambio de canal mientras flota: el vídeo nuevo pasa a ocupar la ventana.
            if (floating && type === 'playing' && target !== mainVideo(true)) mark();
        }, true);
    // Al cerrar el reproductor el <video> desaparece sin evento: se mira cada poco.
    setInterval(() => report(), 2000);

    window.addEventListener('zenit-pip-report', () => report(true));
    window.addEventListener('zenit-pip', (event) =>
        setFloating((event as CustomEvent<boolean>).detail === true)
    );
    window.addEventListener('zenit-pip-toggle', () => {
        const video = target ?? mainVideo(false);
        if (!video) return;
        if (video.paused) void video.play().catch(() => undefined);
        else video.pause();
    });
    report(true);
}
