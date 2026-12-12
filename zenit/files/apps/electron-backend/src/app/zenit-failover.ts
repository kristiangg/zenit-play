/**
 * Zenit Play (proceso principal): cambio de servidor del proveedor para el
 * reproductor MPV integrado.
 *
 * La app (zenit-failover-desktop.ts) manda aquí la lista de servidores del
 * panel y cuál se usa. MPV ya reconecta solo cuando se corta; antes de cada
 * reconexión se comprueba el servidor y, si se ha caído, la reconexión va al
 * siguiente que responda. Todo desde el propio ordenador.
 */
import { BrowserWindow, ipcMain } from 'electron';

let servers: string[] = [];
let active = '';

const trim = (s: string) => String(s || '').trim().replace(/\/+$/, '');

function serverOf(url: string): string | undefined {
    let best: string | undefined;
    for (const base of servers) {
        if ((url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`)) &&
            (!best || base.length > best.length))
            best = base;
    }
    return best;
}

/** La dirección, en el servidor que funciona ahora. */
export function zenitRewrite(url: string): string {
    if (!url || !active) return url;
    const from = serverOf(url);
    return from && from !== active ? active + url.slice(from.length) : url;
}

export function zenitRewritePlayback<T extends { streamUrl: string; liveAutoTsUrl?: string }>(
    playback: T
): T {
    if (!active) return playback;
    return {
        ...playback,
        streamUrl: zenitRewrite(playback.streamUrl),
        ...(playback.liveAutoTsUrl ? { liveAutoTsUrl: zenitRewrite(playback.liveAutoTsUrl) } : {}),
    };
}

function credentialsIn(url: string, server: string): { u: string; p: string } | null {
    const rest = url.slice(server.length);
    const m = /^\/(?:live|movie|series|timeshift)\/([^/]+)\/([^/]+)\//.exec(rest);
    if (m) {
        try {
            return { u: decodeURIComponent(m[1]), p: decodeURIComponent(m[2]) };
        } catch {
            return { u: m[1], p: m[2] };
        }
    }
    try {
        const q = new URL(url).searchParams;
        const u = q.get('username');
        const p = q.get('password');
        return u && p ? { u, p } : null;
    } catch {
        return null;
    }
}

async function accepts(server: string, u: string, p: string): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
        const q = new URLSearchParams({ username: u, password: p });
        const res = await fetch(`${server}/player_api.php?${q}`, { signal: controller.signal });
        const data = (await res.json().catch(() => null)) as { user_info?: { auth?: unknown } } | null;
        return Number(data?.user_info?.auth) === 1;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

let checking: Promise<boolean> | null = null;
let lastCheck = 0;

/**
 * Un vídeo se ha cortado o no arranca. Si su servidor ya no responde, se pasa
 * al siguiente que sí. Devuelve si ha cambiado.
 */
export function zenitStreamTrouble(url: string): Promise<boolean> {
    if (checking) return checking;
    if (servers.length < 2 || Date.now() - lastCheck < 10_000) return Promise.resolve(false);
    const current = serverOf(url) ?? active;
    const creds = current ? credentialsIn(url, current) : null;
    if (!current || !creds) return Promise.resolve(false);
    checking = (async () => {
        if (await accepts(current, creds.u, creds.p)) return false;
        for (const candidate of servers) {
            if (candidate === current) continue;
            if (await accepts(candidate, creds.u, creds.p)) {
                active = candidate;
                for (const win of BrowserWindow?.getAllWindows?.() ?? [])
                    win.webContents.send('zenit:server-changed', candidate);
                console.warn('[zenit] Servidor caído: paso al siguiente de la lista');
                return true;
            }
        }
        return false;
    })().finally(() => {
        checking = null;
        lastCheck = Date.now();
    });
    return checking;
}

ipcMain?.on?.('zenit:servers', (_event, list: unknown, current: unknown) => {
    if (!Array.isArray(list)) return;
    servers = list.map((s) => trim(String(s))).filter((s) => /^https?:\/\//i.test(s));
    const chosen = trim(String(current ?? ''));
    active = servers.includes(chosen) ? chosen : '';
});
