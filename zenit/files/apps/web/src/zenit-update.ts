/**
 * Zenit Play: aviso de versión nueva.
 *
 * En el panel (Versiones de las apps) pones, para cada plataforma, el número de
 * la última compilación y el enlace para descargarla. Cada app compara con su
 * propio número y, si hay una más nueva, lo avisa al abrirse.
 */
import { familyApi, isInstalledApp } from './family-config';
import { ZENIT_ARCH, ZENIT_BUILD } from './zenit-build';

export type UpdatePlatform = 'android' | 'mac' | 'macx64' | 'windows';

interface AndroidUpdateEvent {
    state: string;
    done?: number;
    total?: number;
    message?: string;
}

export interface UpdateInfo {
    build: number;
    url?: string;
    code?: string;
    notes?: string;
    /** Novedades de las últimas compilaciones (las pone zenit/publish.mjs). */
    changes?: { build: number; notes: string }[];
    /**
     * Versión importante (casilla del admin): quien tenga una más antigua que
     * esta ve el aviso siempre al abrir, sin esperar las 24 h.
     */
    urgent?: number;
}

/**
 * Novedades entre dos compilaciones (después de `from`, hasta `to` incluida),
 * una por línea y sin repetir. Si no hay historial, las notas de la última.
 */
export function notesBetween(info: UpdateInfo, from: number, to: number): string[] {
    const lines: string[] = [];
    const changes = Array.isArray(info.changes) ? info.changes : [];
    const picked = changes
        .filter((c) => Number(c.build) > from && Number(c.build) <= to)
        .sort((a, b) => Number(b.build) - Number(a.build));
    const texts = picked.length
        ? picked.map((c) => String(c.notes || ''))
        : Number(info.build) > from && Number(info.build) <= to
          ? [String(info.notes || '')]
          : [];
    for (const text of texts)
        for (const raw of text.split('\n')) {
            const line = raw.replace(/^\s*[-•·]\s*/, '').trim();
            if (line && !lines.includes(line)) lines.push(line);
        }
    return lines.slice(0, 12);
}

async function fetchVersions(): Promise<Record<string, UpdateInfo> | null> {
    try {
        const res = await fetch(familyApi('api/app-version'), { cache: 'no-store' });
        if (!res.ok) return null;
        return (await res.json()) as Record<string, UpdateInfo>;
    } catch {
        return null;
    }
}

const SEEN_KEY = 'zenit.update.seen';

/**
 * Al abrir la app ya actualizada: las novedades desde la versión que tenía
 * (una sola vez). La primera vez que se instala no enseña nada.
 */
export async function newsSinceLastOpen(
    platform: UpdatePlatform
): Promise<{ build: number; lines: string[] } | null> {
    if (!ZENIT_BUILD || !isInstalledApp()) return null;
    let seen = 0;
    try {
        seen = Number(localStorage.getItem(SEEN_KEY) || 0);
    } catch {
        return null;
    }
    if (seen >= ZENIT_BUILD) return null;
    const data = await fetchVersions();
    // Sin panel: se vuelve a probar la próxima vez.
    if (!data) return null;
    localStorage.setItem(SEEN_KEY, String(ZENIT_BUILD));
    if (!seen) return null;
    const info = data[platform];
    if (!info) return null;
    const lines = notesBetween(info, seen, ZENIT_BUILD);
    return lines.length ? { build: ZENIT_BUILD, lines } : null;
}

const SNOOZE_KEY = 'zenit.update.snooze';
// «Más tarde» calla el aviso 24 h, aunque haya varias versiones nuevas ese día
// («Buscar actualizaciones» siempre mira al momento). Cerrar la app sin contestar
// no cuenta: el aviso vuelve a salir al abrirla.
const SNOOZE_MS = 24 * 60 * 60 * 1000;

export function currentBuild(): number {
    return ZENIT_BUILD;
}

/** La versión nueva para esta plataforma, o null si estás al día. */
export async function checkForUpdate(
    platform: UpdatePlatform,
    { ignoreSnooze = false } = {}
): Promise<UpdateInfo | null> {
    if (!ZENIT_BUILD || !isInstalledApp()) return null;
    const data = await fetchVersions();
    const info = data?.[platform];
    const build = Number(info?.build);
    if (!info || !Number.isFinite(build) || build <= ZENIT_BUILD) return null;
    const urgent = Number(info.urgent) > ZENIT_BUILD;
    if (!ignoreSnooze && !urgent && isSnoozed(build)) return null;
    return { ...info, build };
}

/** ¿Pulsaron «Más tarde» hace menos de 24 h? Vale para cualquier versión. */
function isSnoozed(_build: number): boolean {
    try {
        const saved = JSON.parse(localStorage.getItem(SNOOZE_KEY) || 'null') as {
            build: number;
            until: number;
        } | null;
        return !!saved && saved.until > Date.now();
    } catch {
        return false;
    }
}

export function snoozeUpdate(build: number): void {
    try {
        localStorage.setItem(
            SNOOZE_KEY,
            JSON.stringify({ build, until: Date.now() + SNOOZE_MS })
        );
    } catch {
        /* sin almacenamiento */
    }
}

/** ¿El enlace es el propio archivo de instalación? */
export function isDirectFile(url: string | undefined, ext: string): boolean {
    if (!url) return false;
    try {
        return new URL(url).pathname.toLowerCase().endsWith(ext);
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------- Mac / Windows

/**
 * Móvil o tablet Android: la app de Android abre ahí esta misma interfaz (la
 * de la tele es solo para aparatos con mando), servida desde la propia app y
 * con el puente `TvShell` para descargar e instalar la versión nueva.
 */
function androidShell(): { postMessage(message: string): void } | null {
    const shell = (window as unknown as { TvShell?: { postMessage?: unknown } }).TvShell;
    if (!shell || typeof shell.postMessage !== 'function') return null;
    if (!/Android/i.test(navigator.userAgent) || !isInstalledApp()) return null;
    return shell as { postMessage(message: string): void };
}

export function isAndroidPhone(): boolean {
    return !!androidShell();
}

/** Dropbox: el enlace para compartir (dl=0) abre una web; dl=1 da el archivo. */
function directUrl(url: string | undefined): string | undefined {
    if (!url) return url;
    try {
        const u = new URL(url);
        if (/(^|\.)dropbox\.com$/i.test(u.hostname)) {
            u.searchParams.set('dl', '1');
            return u.toString();
        }
        return url;
    } catch {
        return url;
    }
}

function desktopPlatform(): UpdatePlatform | null {
    if (androidShell()) return 'android';
    const w = window as Window & { electron?: unknown };
    if (!w.electron && location.protocol !== 'file:') return null;
    const ua = navigator.userAgent;
    if (/Windows/i.test(ua)) return 'windows';
    if (/Mac OS|Macintosh/i.test(ua)) return ZENIT_ARCH === 'x64' ? 'macx64' : 'mac';
    return null;
}

/** Mac y Windows: aviso discreto abajo a la derecha con enlace de descarga. */
export async function desktopUpdateCheck({ manual = false } = {}): Promise<boolean> {
    const platform = desktopPlatform();
    if (!platform) return false;
    // Recién actualizada: primero lo nuevo de esta versión.
    if (!manual && (await desktopWhatsNew().catch(() => false))) return false;
    const info = await checkForUpdate(platform, { ignoreSnooze: manual });
    if (!info) {
        if (manual) toast(`Tienes la última versión (compilación ${ZENIT_BUILD}).`);
        return false;
    }
    const shown = document.getElementById('zenit-update');
    // Ya está puesto (quizá descargando): la comprobación automática no lo toca.
    if (shown && !manual) return true;
    shown?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-update';
    box.setAttribute(
        'style',
        [
            'position:fixed',
            'right:20px',
            'bottom:20px',
            'z-index:100000',
            'max-width:min(380px, calc(100vw - 40px))',
            'padding:16px 18px',
            'border-radius:14px',
            'background:#1b1530',
            'color:#fff',
            'box-shadow:0 10px 40px rgba(0,0,0,.45)',
            'font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif',
        ].join(';')
    );
    const title = document.createElement('strong');
    title.textContent = 'Hay una versión nueva de Zenit Play';
    title.style.cssText = 'display:block;font-size:15px;margin-bottom:4px;color:#f5c451';
    const text = document.createElement('div');
    text.textContent = `Compilación ${info.build} (tienes la ${ZENIT_BUILD}).`;
    text.style.cssText = 'opacity:.85;margin-bottom:12px';
    const news = notesBetween(info, ZENIT_BUILD, info.build);
    if (news.length) text.style.marginBottom = '6px';
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
    const button = (label: string, primary: boolean, onClick: () => void) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.style.cssText = `border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font:inherit;${primary ? 'background:#f5c451;color:#1b1530;font-weight:600' : 'background:rgba(255,255,255,.12);color:#fff'}`;
        b.addEventListener('click', onClick);
        actions.append(b);
        return b;
    };
    button('Más tarde', false, () => {
        snoozeUpdate(info.build);
        box.remove();
    });
    const status = document.createElement('div');
    status.style.cssText = 'color:#f5c451;font-weight:600;margin-bottom:10px';
    status.hidden = true;
    const shell = platform === 'android' ? androidShell() : null;
    const apk = directUrl(info.url);
    if (shell && apk && isDirectFile(apk, '.apk')) {
        // Móvil Android: la descarga y el instalador los hace la app, como en la tele.
        let busy = false;
        let downloaded = false;
        const say = (message: string) => {
            status.textContent = message;
            status.hidden = !message;
        };
        const post = (op: string) => {
            try {
                shell.postMessage(JSON.stringify(['zenitUpdate', op, { url: apk }]));
            } catch {
                busy = false;
                say('No se ha podido actualizar. Inténtalo otra vez.');
            }
        };
        let update: HTMLButtonElement;
        (window as unknown as { __zenitUpdateEvent?: (e: AndroidUpdateEvent) => void }).__zenitUpdateEvent =
            (e) => {
                if (e.state === 'downloading') {
                    const pct =
                        e.total && e.total > 0
                            ? ` ${Math.floor(((e.done ?? 0) / e.total) * 100)} %`
                            : '';
                    say(`Descargando la versión nueva…${pct}`);
                } else if (e.state === 'ready') {
                    downloaded = true;
                    say('Descargada. Abriendo el instalador…');
                } else if (e.state === 'permission') {
                    busy = false;
                    say('Solo la primera vez, Android pide permiso: activa Zenit Play y vuelve atrás con el mando. La actualización sigue sola (si no, pulsa otra vez «Actualizar ahora»).');
                } else if (e.state === 'installing') {
                    busy = false;
                    update.textContent = 'Abrir el instalador';
                    say('Sigue los pasos del instalador y pulsa «Actualizar». Si no lo ves, pulsa «Abrir el instalador».');
                } else if (e.state === 'error') {
                    busy = false;
                    say(`${e.message || 'No se ha podido actualizar'}. Inténtalo otra vez.`);
                }
            };
        update = button('Actualizar ahora', true, () => {
            if (busy) return;
            busy = true;
            if (downloaded) {
                say('Abriendo el instalador…');
                post('open');
                return;
            }
            say('Descargando la versión nueva…');
            post('install');
        });
    } else if (info.url)
        button('Descargar', true, () => {
            window.open(info.url, '_blank');
            box.remove();
        });
    box.append(title, text);
    if (news.length) box.append(newsList('Qué trae:', news));
    box.append(status, actions);
    document.body.append(box);
    return true;
}

function newsList(heading: string, lines: string[]): HTMLElement {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin-bottom:12px';
    const h = document.createElement('div');
    h.textContent = heading;
    h.style.cssText = 'font-weight:600;margin-bottom:4px';
    const ul = document.createElement('ul');
    ul.style.cssText = 'margin:0;padding-left:18px;max-height:220px;overflow-y:auto';
    for (const line of lines) {
        const li = document.createElement('li');
        li.textContent = line;
        li.style.cssText = 'margin:2px 0';
        ul.append(li);
    }
    wrap.append(h, ul);
    return wrap;
}

/** Mac y Windows: una vez, al abrir ya actualizada, «Novedades de esta versión». */
export async function desktopWhatsNew(): Promise<boolean> {
    const platform = desktopPlatform();
    if (!platform) return false;
    const news = await newsSinceLastOpen(platform);
    if (!news) return false;
    document.getElementById('zenit-update')?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-update';
    box.setAttribute(
        'style',
        'position:fixed;right:20px;bottom:20px;z-index:100000;max-width:min(380px, calc(100vw - 40px));padding:16px 18px;border-radius:14px;background:#1b1530;color:#fff;box-shadow:0 10px 40px rgba(0,0,0,.45);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif'
    );
    const title = document.createElement('strong');
    title.textContent = 'Zenit Play se ha actualizado';
    title.style.cssText = 'display:block;font-size:15px;margin-bottom:8px;color:#f5c451';
    const ok = document.createElement('button');
    ok.textContent = 'Vale';
    ok.style.cssText = 'border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font:inherit;background:#f5c451;color:#1b1530;font-weight:600;float:right';
    ok.addEventListener('click', () => box.remove());
    box.append(title, newsList('Novedades:', news.lines), ok);
    document.body.append(box);
    return true;
}

function toast(message: string): void {
    document.getElementById('zenit-update-toast')?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-update-toast';
    box.textContent = message;
    box.setAttribute(
        'style',
        'position:fixed;right:20px;bottom:20px;z-index:100000;padding:12px 16px;border-radius:12px;background:#1b1530;color:#fff;box-shadow:0 10px 40px rgba(0,0,0,.45);font:14px/1.4 system-ui,-apple-system,Segoe UI,sans-serif'
    );
    document.body.append(box);
    setTimeout(() => box.remove(), 4000);
}

/** Al volver a la ventana tras un rato fuera, se mira si hay versión nueva. */
export function installDesktopResumeCheck(): void {
    let hiddenAt = 0;
    let lastCheck = Date.now();
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            hiddenAt = Date.now();
            return;
        }
        if (hiddenAt && Date.now() - lastCheck >= 10 * 60 * 1000) {
            lastCheck = Date.now();
            void desktopUpdateCheck().catch(() => undefined);
        }
        hiddenAt = 0;
    });
}
