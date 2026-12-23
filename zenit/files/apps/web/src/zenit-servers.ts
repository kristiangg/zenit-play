/**
 * Zenit Play: cambio automático de servidor del proveedor.
 *
 * El panel da varias direcciones del mismo proveedor (por orden). La app entra
 * por la primera que responde; si esa se cae mientras ves algo, se prueba la
 * siguiente y se sigue viendo lo mismo por ella, sin salir. Todo se hace desde
 * el propio aparato: Cloudflare no ve ni las direcciones ni el vídeo.
 *
 * Aquí está lo común a la tele y al ordenador: reconocer de qué servidor es
 * una dirección, cambiarla a otro y comprobar si un servidor acepta la cuenta.
 */

export const trimServer = (server: string) => server.trim().replace(/\/+$/, '');

/**
 * Sin el puerto de siempre: «http://x:80/…» y «http://x/…» son lo mismo, y el
 * navegador quita el :80 al montar una dirección. Sin esto no se reconocía el
 * servidor y no había ni reintento ni cambio de servidor.
 */
const plain = (url: string) =>
    url
        .replace(/^(http:\/\/[^/?#]+?):80(?=[/?#]|$)/i, '$1')
        .replace(/^(https:\/\/[^/?#]+?):443(?=[/?#]|$)/i, '$1');

/** El servidor (de la lista) del que es esta dirección. */
export function serverOf(url: string, servers: string[]): string | undefined {
    const clean = plain(String(url || ''));
    let best: string | undefined;
    for (const s of servers) {
        const full = trimServer(s);
        const base = plain(full);
        if (!base) continue;
        if ((clean === base || clean.startsWith(`${base}/`) || clean.startsWith(`${base}?`)) &&
            (!best || base.length > plain(best).length))
            best = full;
    }
    return best;
}

/** La misma dirección, pero en otro servidor. */
export function onServer(url: string, servers: string[], target: string): string {
    const from = serverOf(url, servers);
    const to = trimServer(target);
    if (!from || !to || from === to) return url;
    return to + plain(url).slice(plain(from).length);
}

/** Usuario y contraseña que van dentro de una dirección de vídeo Xtream. */
export function credentialsIn(url: string, server: string): { u: string; p: string } | null {
    const rest = plain(url).slice(plain(trimServer(server)).length);
    const path = /^\/(?:live|movie|series|timeshift)\/([^/]+)\/([^/]+)\//.exec(rest);
    if (path) {
        try {
            return { u: decodeURIComponent(path[1]), p: decodeURIComponent(path[2]) };
        } catch {
            return { u: path[1], p: path[2] };
        }
    }
    try {
        const q = new URL(url).searchParams;
        const u = q.get('username');
        const p = q.get('password');
        if (u && p) return { u, p };
    } catch {
        /* no es una dirección */
    }
    return null;
}

/** ¿Este servidor acepta la cuenta? (player_api.php, como al entrar) */
export async function serverAccepts(
    server: string,
    u: string,
    p: string,
    fetchJson: (url: string, signal: AbortSignal) => Promise<unknown>,
    timeoutMs = 8000
): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const q = new URLSearchParams({ username: u, password: p });
        const data = (await fetchJson(
            `${trimServer(server)}/player_api.php?${q}`,
            controller.signal
        )) as { user_info?: { auth?: unknown } } | null;
        return Number(data?.user_info?.auth) === 1;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Lo que hay que hacer cuando un vídeo falla: si el servidor de ahora sigue
 * aceptando la cuenta, el problema es de ese canal o película (no se cambia);
 * si no, el primero de los demás que responda.
 */
export async function nextWorkingServer(
    current: string,
    servers: string[],
    accepts: (server: string) => Promise<boolean>
): Promise<string | null> {
    if (await accepts(current)) return null;
    const ordered = servers.map(trimServer).filter((s) => s && s !== trimServer(current));
    for (const candidate of ordered) if (await accepts(candidate)) return candidate;
    return null;
}

/** El servidor que funcionó la última vez (para empezar por él unas horas). */
const PREFERRED_HOURS = 6;
const preferredKey = () => {
    try {
        return `zenit.server:${localStorage.getItem('family.user') ?? ''}`;
    } catch {
        return 'zenit.server:';
    }
};
export function rememberServer(server: string): void {
    try {
        localStorage.setItem(preferredKey(), JSON.stringify({ server: trimServer(server), at: Date.now() }));
    } catch {
        /* sin espacio */
    }
}
/** Pone primero el servidor que funcionó hace poco (si sigue en la lista). */
export function preferRemembered(servers: string[]): string[] {
    try {
        const saved = JSON.parse(localStorage.getItem(preferredKey()) || 'null') as {
            server?: string;
            at?: number;
        } | null;
        if (!saved?.server || Date.now() - (saved.at ?? 0) > PREFERRED_HOURS * 3600e3) return servers;
        const i = servers.findIndex((s) => trimServer(s) === saved.server);
        if (i <= 0) return servers;
        const copy = [...servers];
        copy.unshift(...copy.splice(i, 1));
        return copy;
    } catch {
        return servers;
    }
}

/**
 * La lista de servidores del panel, guardada en el aparato: así el cambio
 * automático funciona también cuando la app arranca sin volver a pedir la
 * lista al panel.
 */
const listKey = () => {
    try {
        return `zenit.servers:${localStorage.getItem('family.user') ?? ''}`;
    } catch {
        return 'zenit.servers:';
    }
};
export function saveServerList(list: string[]): void {
    try {
        localStorage.setItem(listKey(), JSON.stringify(list.map(trimServer).filter(Boolean)));
    } catch {
        /* sin espacio */
    }
}
export function savedServerList(): string[] {
    try {
        const list = JSON.parse(localStorage.getItem(listKey()) || '[]');
        return Array.isArray(list) ? list.map((s) => trimServer(String(s))).filter(Boolean) : [];
    } catch {
        return [];
    }
}
