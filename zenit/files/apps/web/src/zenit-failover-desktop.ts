/**
 * Zenit Play (Mac y Windows): si el servidor del proveedor se cae mientras
 * ves algo, se pasa al siguiente de la lista del panel y se sigue viendo lo
 * mismo, sin salir.
 *
 * - Lo que se abre a partir de ahí (vídeos, lista, guía) ya va al servidor
 *   que funciona: lo usan xtream-url.service.ts y xtream-api.service.ts con
 *   window.__zenitServer.
 * - Reproductor de siempre (Video.js) y HTML5: si el vídeo falla o se queda
 *   cargando, se comprueba el servidor y se vuelve a abrir en el nuevo, en
 *   el mismo minuto.
 * - MPV integrado (Mac): ya reconecta solo; el proceso principal le cambia
 *   el servidor (zenit-failover.ts de electron-backend).
 */
import type { Injector } from '@angular/core';
import { XtreamConnectionTestService } from '@iptvnator/services';
import {
    nextWorkingServer,
    onServer,
    rememberServer,
    serverOf,
    trimServer,
} from './zenit-servers';

interface Bridge {
    zenitSetServers?(servers: string[], active: string): void;
    onZenitServerChanged?(callback: (server: string) => void): void;
}
const electronApi = () => (window as unknown as { electron?: Bridge }).electron;
const bridge = () => {
    const api = electronApi();
    return api?.zenitSetServers
        ? {
              setServers: (servers: string[], active: string) => api.zenitSetServers?.(servers, active),
              onServerChanged: (cb: (server: string) => void) => api.onZenitServerChanged?.(cb),
          }
        : undefined;
};

let servers: string[] = [];
let active = '';
let accepts: (server: string) => Promise<boolean> = async () => false;
let installed = false;

export function setDesktopServers(
    injector: Injector,
    list: string[],
    chosen: string,
    username: string,
    password: string
): void {
    servers = list.map(trimServer).filter(Boolean);
    active = trimServer(chosen);
    const tester = injector.get(XtreamConnectionTestService);
    accepts = (server) =>
        Promise.race([
            tester
                .test({ serverUrl: server, username, password })
                .then((r) => r.status === 'active')
                .catch(() => false),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000)),
        ]);
    (window as unknown as { __zenitServer?: (u: string) => string }).__zenitServer = (url) =>
        active ? onServer(url, servers, active) : url;
    bridge()?.setServers(servers, active);
    if (!installed) {
        installed = true;
        bridge()?.onServerChanged((server) => {
            active = trimServer(server);
            rememberServer(active);
            toast('Cambiado a otro servidor del proveedor');
        });
        installWebPlayerFailover();
    }
}

let checking: Promise<string | null> | null = null;
let lastCheck = 0;

/** Un vídeo de este servidor ha fallado: si el servidor no responde, otro. */
function serverTrouble(url: string): Promise<string | null> {
    if (checking) return checking;
    if (Date.now() - lastCheck < 10_000 || servers.length < 2) return Promise.resolve(null);
    const current = serverOf(url, servers) ?? active;
    checking = nextWorkingServer(current, servers, accepts)
        .then((next) => {
            if (next) {
                active = next;
                rememberServer(next);
                bridge()?.setServers(servers, active);
            }
            return next;
        })
        .catch(() => null)
        .finally(() => {
            checking = null;
            lastCheck = Date.now();
        });
    return checking;
}

// ------------------------------------------------- reproductores web

interface VjsPlayer {
    on(event: string, cb: () => void): void;
    one(event: string, cb: () => void): void;
    currentSrc(): string;
    currentType(): string;
    currentTime(t?: number): number;
    duration(): number;
    paused(): boolean;
    error(e?: null): unknown;
    src(source: { src: string; type?: string }): void;
    play(): Promise<void> | undefined;
    isDisposed?(): boolean;
}

const STALL_MS = 20_000;
const watched = new WeakSet<object>();

function watchVideoJs(player: VjsPlayer): void {
    if (watched.has(player)) return;
    watched.add(player);
    let stall: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let tries = 0;
    let goodSince = 0;
    const clear = () => {
        clearTimeout(stall);
        stall = undefined;
    };
    const recover = async () => {
        const src = player.currentSrc();
        if (busy || tries >= 3 || !serverOf(src, servers)) return;
        busy = true;
        tries += 1;
        clear();
        const t = player.currentTime() || 0;
        const live = !Number.isFinite(player.duration());
        // Si el canal se vuelve a pedir en .ts (zenit-live-ts.ts), este reproductor se quita enseguida.
        if (player.error()) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            if (player.isDisposed?.()) return;
        }
        toast('Reconectando…');
        const next = await serverTrouble(src);
        busy = false;
        if (player.isDisposed?.() || player.currentSrc() !== src || !next) return;
        toast('Cambiado a otro servidor del proveedor');
        const type = player.currentType();
        player.error(null);
        player.src({ src: onServer(src, servers, next), type });
        if (!live && t > 3) player.one('loadedmetadata', () => player.currentTime(t - 2));
        void player.play()?.catch(() => undefined);
    };
    player.on('error', () => void recover());
    player.on('waiting', () => {
        if (!stall) stall = setTimeout(() => !player.paused() && void recover(), STALL_MS);
    });
    for (const ev of ['playing', 'pause', 'loadstart']) player.on(ev, clear);
    player.on('playing', () => {
        if (!goodSince) goodSince = Date.now();
        else if (Date.now() - goodSince > 60_000) tries = 0;
    });
}

/** <video> sin Video.js (HTML5): solo si la dirección es directa (no blob:). */
function onMediaError(event: Event): void {
    const el = event.target;
    if (!(el instanceof HTMLVideoElement) || el.closest('.video-js')) return;
    const src = el.currentSrc || el.src;
    if (!serverOf(src, servers)) return;
    const t = el.currentTime;
    toast('Reconectando…');
    void serverTrouble(src).then((next) => {
        if (!next || (el.currentSrc || el.src) !== src) return;
        toast('Cambiado a otro servidor del proveedor');
        el.src = onServer(src, servers, next);
        if (t > 3) el.addEventListener('loadedmetadata', () => (el.currentTime = t - 2), { once: true });
        void el.play().catch(() => undefined);
    });
}

function scan(root: ParentNode): void {
    root.querySelectorAll('.video-js').forEach((node) => {
        const player = (node as unknown as { player?: VjsPlayer }).player;
        if (player) watchVideoJs(player);
    });
}

function installWebPlayerFailover(): void {
    document.addEventListener('error', onMediaError, true);
    scan(document);
    // Video.js se monta un poco después del elemento: una pasada por cuadro.
    let queued = false;
    new MutationObserver(() => {
        if (queued) return;
        queued = true;
        setTimeout(() => {
            queued = false;
            scan(document);
        }, 300);
    }).observe(document.body, { childList: true, subtree: true });
}

// ------------------------------------------------------------- aviso

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string): void {
    let el = document.getElementById('zenit-net-toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'zenit-net-toast';
        el.setAttribute('role', 'status');
        el.style.cssText =
            'position:fixed;top:24px;left:50%;transform:translateX(-50%);z-index:100000;' +
            'padding:10px 22px;border-radius:999px;background:rgba(20,16,40,.92);color:#fff;' +
            'font:600 14px/1.3 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4);' +
            'pointer-events:none;transition:opacity .25s;opacity:0';
        document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el && (el.style.opacity = '0'), 4000);
}
