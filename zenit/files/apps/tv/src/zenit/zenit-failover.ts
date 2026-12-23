/**
 * Zenit Play (tele): si el servidor del proveedor se cae mientras ves algo,
 * se pasa al siguiente de la lista del panel y se sigue viendo lo mismo.
 *
 * - zenit-start.ts dice qué servidores hay, cuál se ha elegido y cómo se
 *   comprueba uno (desde el propio aparato).
 * - zenit-video.ts avisa cuando un vídeo falla, se corta o se queda cargando.
 * - Los vídeos que se abran después ya van al servidor nuevo. La lista
 *   (categorías, guía…) se pasa al servidor nuevo en cuanto no estás viendo
 *   nada, para no cortarte el vídeo.
 */
import {
    nextWorkingServer,
    onServer,
    rememberServer,
    serverOf,
    trimServer,
} from '../../../web/src/zenit-servers';

let servers: string[] = [];
let active = '';
let accepts: (server: string) => Promise<boolean> = async () => false;
let idle: () => boolean = () => true;

/** Lo llama zenit-start.ts al entrar. */
export function setTvServers(
    list: string[],
    chosen: string,
    check: (server: string) => Promise<boolean>
): void {
    servers = list.map(trimServer).filter(Boolean);
    active = trimServer(chosen);
    accepts = check;
}

/** Lo llama zenit-video.ts: si ahora mismo no se ve nada. */
export function setIdleCheck(check: () => boolean): void {
    idle = check;
}

/** ¿Es una dirección de alguno de los servidores del proveedor? */
export const isProviderUrl = (url: string) => !!serverOf(url, servers);

/** La dirección en el servidor que se está usando ahora. */
export function tvRewrite(url: string): string {
    return active ? onServer(url, servers, active) : url;
}

/** La misma dirección en los demás servidores del proveedor (solo para ese vídeo: no se cambia de servidor). */
export function onOtherServers(url: string): string[] {
    const current = serverOf(url, servers);
    if (!current) return [];
    return servers.filter((s) => s !== current).map((s) => onServer(url, servers, s));
}

let checking: Promise<string | null> | null = null;
let lastCheck = 0;

/**
 * Un vídeo de este servidor ha fallado. Si el servidor ya no responde, se
 * busca otro que sí: devuelve el nuevo (o null si no hay que cambiar).
 */
export function serverTrouble(url: string): Promise<string | null> {
    if (checking) return checking;
    if (Date.now() - lastCheck < 10_000 || servers.length < 2) return Promise.resolve(null);
    const current = serverOf(url, servers) ?? active;
    checking = nextWorkingServer(current, servers, accepts)
        .then((next) => {
            if (next) {
                active = next;
                rememberServer(next);
                console.warn('[zenit] Servidor caído: paso al siguiente de la lista');
                switchSourceWhenIdle();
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

interface Repo {
    data: { sources: { id: string; url: string }[] };
    update(change: (d: Repo['data']) => Repo['data']): Promise<void>;
}

let switchTimer: ReturnType<typeof setInterval> | undefined;
/** La lista pasa al servidor nuevo cuando no estás viendo nada. */
function switchSourceWhenIdle(): void {
    if (switchTimer) return;
    switchTimer = setInterval(() => {
        if (!idle()) return;
        clearInterval(switchTimer);
        switchTimer = undefined;
        const repo = (window as unknown as { __zenitRepo?: Repo }).__zenitRepo;
        if (!repo) return;
        void repo
            .update((d) => ({
                ...d,
                sources: d.sources.map((s) =>
                    s.id === 'zenit' && isProviderUrl(s.url) ? { ...s, url: tvRewrite(s.url) } : s
                ),
            }))
            .catch(() => undefined);
    }, 3000);
}

// ---------------------------------------------------------------- aviso

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** Aviso corto arriba (también a pantalla completa). */
export function netToast(text: string, ms = 4000): void {
    let el = document.getElementById('zenit-net-toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'zenit-net-toast';
        el.setAttribute('role', 'status');
        document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el?.classList.remove('show'), ms);
}
