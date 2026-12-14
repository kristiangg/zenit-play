/**
 * Zenit Play en el navegador del iPhone (y del iPad): la misma interfaz que Mac,
 * Windows y el móvil Android, servida por el panel en /app/ y añadida a la
 * pantalla de inicio desde Safari.
 *
 * El problema: la página va por https y los proveedores suelen ir por http, y
 * Safari no deja que una página https pida nada por http (ni la lista ni el
 * vídeo). Además el navegador no puede leer la API del proveedor si este no lo
 * permite (CORS). Por eso aquí todo lo del proveedor que vaya por http pasa por
 * el «puente» (zenit-proxy, un Worker aparte; ver panel/proxy/LEEME.md):
 *   - la API de Xtream, con el mismo contrato que el backend web de IPTVnator
 *     (BACKEND_URL = <puente>/k/<sesión>);
 *   - el vídeo por http: se cambia la dirección al vuelo. Las imágenes no
 *     (serían muchas peticiones): Safari las intenta por https y, si no, no salen.
 * Lo que ya va por https va directo.
 *
 * La dirección del puente la pone el panel en /app/assets/app-config.js
 * (window.__ZENIT_PROXY__), así se puede cambiar sin compilar.
 *
 * Pensado también para las teles Samsung/LG (otra web, mismo puente).
 */

const TOKEN_KEY = 'family.token';

/** ¿Es la app web (panel, /app/)? Ni Electron, ni la app de Android, ni la tele. */
export function isZenitWebApp(): boolean {
    if (typeof window === 'undefined') return false;
    const w = window as Window & { electron?: unknown; TvShell?: unknown };
    if (w.electron || w.TvShell || location.protocol === 'file:') return false;
    if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
        return location.port !== '43330' && !!proxyBase();
    }
    return location.pathname.startsWith('/app');
}

/** Dirección del puente, sin «/» al final ('' = sin puente). */
export function proxyBase(): string {
    const raw = (window as Window & { __ZENIT_PROXY__?: unknown }).__ZENIT_PROXY__;
    return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
}

function sessionToken(): string {
    try {
        return localStorage.getItem(TOKEN_KEY) || '';
    } catch {
        return '';
    }
}

/** Base del puente con la sesión (el puente la comprueba con el panel). */
export function proxyApiBase(): string {
    const base = proxyBase();
    return base ? `${base}/k/${encodeURIComponent(sessionToken() || '-')}` : '';
}

function b64u(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Hay que pasar por el puente: dirección http desde una página https. */
export function needsProxy(url: string): boolean {
    if (!url || location.protocol !== 'https:' || !proxyBase()) return false;
    if (!/^http:\/\//i.test(url)) return false;
    return !url.startsWith(proxyBase());
}

/** La misma dirección, a través del puente. */
export function proxied(url: string): string {
    return needsProxy(url) ? `${proxyApiBase()}/s/${b64u(url)}` : url;
}

let installed = false;

/**
 * Antes de arrancar Angular: el backend de IPTVnator apunta al puente y las
 * direcciones http de vídeo, imágenes y peticiones pasan por él.
 */
export function installZenitWeb(): void {
    if (installed || !isZenitWebApp()) return;
    installed = true;
    document.documentElement.classList.add('zenit-web');

    // BACKEND_URL se lee al crear el servicio (ya con la sesión iniciada).
    const w = window as Window & { __IPTVNATOR_CONFIG__?: Record<string, unknown> };
    const config: Record<string, unknown> = { ...(w.__IPTVNATOR_CONFIG__ ?? {}) };
    Object.defineProperty(config, 'BACKEND_URL', {
        enumerable: true,
        configurable: true,
        get: () => proxyApiBase() || undefined,
    });
    w.__IPTVNATOR_CONFIG__ = config;

    rewriteSrc(HTMLMediaElement.prototype, 'src');
    rewriteSrc(HTMLSourceElement.prototype, 'src');
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name: string, value: string) {
        const n = String(name).toLowerCase();
        if (n === 'src' && (this instanceof HTMLMediaElement || this instanceof HTMLSourceElement)) {
            value = proxied(String(value));
        }
        return setAttribute.call(this, name, value);
    };

    const open = XMLHttpRequest.prototype.open as (...args: unknown[]) => void;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
        if (typeof args[1] === 'string') args[1] = proxied(args[1]);
        else if (args[1] instanceof URL) args[1] = proxied(args[1].href);
        return open.apply(this, args);
    } as typeof XMLHttpRequest.prototype.open;

    const nativeFetch = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof input === 'string') return nativeFetch(proxied(input), init);
        if (input instanceof URL) return nativeFetch(proxied(input.href), init);
        if (input instanceof Request && needsProxy(input.url)) {
            return nativeFetch(new Request(proxied(input.url), input), init);
        }
        return nativeFetch(input, init);
    }) as typeof window.fetch;

    addHomeScreenTags();
}

function rewriteSrc(proto: object, prop: string): void {
    const desc = Object.getOwnPropertyDescriptor(proto, prop);
    if (!desc?.set || !desc.get) return;
    Object.defineProperty(proto, prop, {
        ...desc,
        set(this: Element, value: string) {
            desc.set!.call(this, proxied(String(value)));
        },
    });
}

/** Etiquetas para que «Añadir a pantalla de inicio» la abra como una app. */
function addHomeScreenTags(): void {
    const meta = (name: string, content: string) => {
        if (document.querySelector(`meta[name="${name}"]`)) return;
        const m = document.createElement('meta');
        m.name = name;
        m.content = content;
        document.head.appendChild(m);
    };
    meta('apple-mobile-web-app-capable', 'yes');
    meta('mobile-web-app-capable', 'yes');
    meta('apple-mobile-web-app-title', 'Zenit Play');
    meta('apple-mobile-web-app-status-bar-style', 'black-translucent');
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (viewport && !viewport.content.includes('viewport-fit')) {
        viewport.content += ', viewport-fit=cover';
    }
}

/** Abierta desde la pantalla de inicio (no en una pestaña de Safari). */
export function isStandalone(): boolean {
    const nav = navigator as Navigator & { standalone?: boolean };
    return nav.standalone === true || matchMedia('(display-mode: standalone)').matches;
}
