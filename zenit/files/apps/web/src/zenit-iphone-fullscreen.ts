/**
 * Pantalla completa en el iPhone. Safari no la deja en el iPhone para un trozo de
 * la página (solo para su propio reproductor, sin nuestros botones), así que aquí
 * se imita lo que usa la app: `requestFullscreen`, `exitFullscreen`,
 * `fullscreenElement` y `fullscreenchange`. El reproductor pasa a la capa de
 * arriba del navegador (Popover) y ocupa toda la pantalla; con el móvil derecho
 * se pinta tumbado. Al tumbar el móvil con un vídeo en marcha se pone solo, y al
 * enderezarlo se quita.
 *
 * Los ajustes del vídeo (audio, subtítulos…) no caben en el reproductor pequeño:
 * mientras están abiertos ocupa toda la pantalla, sin tumbarse. Ya en pantalla
 * completa salen a la derecha, para que se siga viendo el vídeo.
 */
const CSS = `
.zenit-fullscreen {
    position: fixed !important; inset: 0 auto auto 0 !important;
    width: 100vw !important; height: 100dvh !important;
    max-width: none !important; max-height: none !important;
    min-width: 0 !important; min-height: 0 !important;
    margin: 0 !important; padding: 0 !important; border: 0 !important;
    border-radius: 0 !important; overflow: hidden !important;
    background: #000 !important; color: inherit;
}
.zenit-fullscreen.zenit-sheet video { object-position: 50% 8% !important; }
.zenit-fullscreen .player-settings--sheet {
    padding-bottom: max(16px, env(safe-area-inset-bottom)) !important;
}
/* Tumbado, Safari agranda por su cuenta algunos textos. */
html.zenit-iphone { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
.zenit-fullscreen:not(.zenit-sheet) .player-settings--sheet {
    inset: 8px max(12px, env(safe-area-inset-right)) 8px auto !important;
    width: min(340px, 48%) !important; max-height: none !important;
    padding: 12px 14px !important; border-radius: 16px !important;
    border-bottom: 1px solid var(--pc-glass-border, rgb(255 255 255 / .09)) !important;
    animation-name: none !important;
}
.zenit-fullscreen:not(.zenit-sheet) .player-settings--sheet .player-settings__group {
    display: flex !important; flex-direction: column; align-items: stretch !important;
}
.zenit-fullscreen:not(.zenit-sheet) .player-settings--sheet .player-settings__grip { display: none; }
.zenit-fullscreen .player-settings--sheet :is(.player-settings__option, .player-settings__seg-item) {
    height: 32px !important;
}
/* El volumen del iPhone va con sus botones: Safari no deja cambiarlo. */
html.zenit-iphone .player-controls__volume { display: none !important; }
@container player-controls (max-width: 719px) {
    html.zenit-iphone .player-controls__row {
        display: flex !important; justify-content: space-between !important;
    }
    html.zenit-iphone .player-controls__actions { flex-wrap: nowrap !important; }
}
.zenit-fullscreen::backdrop { background: #000; }
html.zenit-fullscreen-on, html.zenit-fullscreen-on body {
    background: #000 !important; overflow: hidden !important;
}
.zenit-float {
    position: absolute; inset: 0; z-index: 60; display: grid; place-items: center;
    padding: 8px; background: rgb(0 0 0 / .72); overflow: auto;
}
.zenit-float > div {
    max-width: 380px; padding: 12px 14px; border-radius: 14px; color: #fff;
    background: #1d1830; font: 400 13px/1.35 system-ui, -apple-system, sans-serif;
}
.zenit-float strong { font-size: 15px; }
.zenit-float p { margin: 4px 0 10px; }
.zenit-float div div { display: flex; gap: 8px; justify-content: flex-end; }
.zenit-float button {
    min-height: 38px; padding: 0 14px; border: 0; border-radius: 10px;
    color: #fff; background: rgb(255 255 255 / .14); font: inherit; font-weight: 600;
}
.zenit-float button:last-child { background: #7c4dff; }
@media (orientation: portrait) {
    .zenit-fullscreen:not(.zenit-sheet) {
        left: 100vw !important;
        width: 100dvh !important; height: 100vw !important;
        transform-origin: 0 0 !important; transform: rotate(90deg) !important;
    }
}`;

const settingsOpen = (view: HTMLElement) =>
    !!view.querySelector('.player-settings--sheet');

type FullscreenDocument = Document & Record<string, unknown>;

export function installIphoneFullscreen(): void {
    // El iPad sí la tiene de verdad.
    if (typeof Element.prototype.requestFullscreen === 'function') return;
    const doc = document as unknown as FullscreenDocument;
    const root = document.documentElement;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);

    let current: HTMLElement | null = null;
    /** Está así solo para ver los ajustes: para la app no es pantalla completa. */
    let sheet = false;
    let watch: ReturnType<typeof setInterval> | undefined;

    const changed = () =>
        document.dispatchEvent(new Event('fullscreenchange', { bubbles: true }));

    const leave = (): void => {
        const element = current;
        if (!element) return;
        current = null;
        clearInterval(watch);
        root.classList.remove('zenit-fullscreen-on');
        element.classList.remove('zenit-fullscreen', 'zenit-sheet');
        try {
            if (element.isConnected) element.hidePopover?.();
        } catch {
            /* ya estaba fuera */
        }
        element.removeAttribute('popover');
        if (!sheet) changed();
        sheet = false;
    };

    const enter = (element: HTMLElement, forSettings = false): void => {
        if (current === element && sheet === forSettings) return;
        leave();
        current = element;
        sheet = forSettings;
        element.classList.add('zenit-fullscreen');
        element.classList.toggle('zenit-sheet', sheet);
        root.classList.add('zenit-fullscreen-on');
        if (typeof element.showPopover === 'function') {
            element.setAttribute('popover', 'manual');
            element.showPopover();
        } else {
            element.style.zIndex = '2147483647';
        }
        // Al cerrar el vídeo desde dentro el elemento desaparece sin avisar.
        watch = setInterval(() => {
            if (!element.isConnected || (sheet && !settingsOpen(element))) leave();
        }, 250);
        if (!sheet) changed();
    };

    const define = (target: object, name: string, get: () => unknown) =>
        Object.defineProperty(target, name, { configurable: true, get });
    define(doc, 'fullscreenEnabled', () => true);
    define(doc, 'fullscreenElement', () => (sheet ? null : current));
    Element.prototype.requestFullscreen = async function (this: Element) {
        enter(this as HTMLElement);
    };
    document.exitFullscreen = async () => leave();

    document.addEventListener('click', () =>
        setTimeout(() => {
            if (current) return;
            for (const view of Array.from(document.querySelectorAll<HTMLElement>('.web-player-view')))
                if (settingsOpen(view)) return enter(view, true);
        })
    );

    matchMedia('(orientation: landscape)').addEventListener('change', (event) => {
        if (!event.matches) {
            leave();
            return;
        }
        if (current && !sheet) return;
        // El teclado abierto también puede dejar la página más ancha que alta.
        if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')) return;
        for (const video of Array.from(document.querySelectorAll('video'))) {
            const view = video.closest<HTMLElement>('.web-player-view');
            if (view && !video.paused && video.offsetWidth > 0) {
                enter(view);
                return;
            }
        }
    });
}
