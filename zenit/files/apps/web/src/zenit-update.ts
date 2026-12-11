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

export interface UpdateInfo {
    build: number;
    url?: string;
    code?: string;
    notes?: string;
}

const SNOOZE_KEY = 'zenit.update.snooze';
const SNOOZE_MS = 20 * 60 * 60 * 1000; // "Más tarde": se vuelve a avisar al día siguiente

export function currentBuild(): number {
    return ZENIT_BUILD;
}

/** La versión nueva para esta plataforma, o null si estás al día. */
export async function checkForUpdate(
    platform: UpdatePlatform,
    { ignoreSnooze = false } = {}
): Promise<UpdateInfo | null> {
    if (!ZENIT_BUILD || !isInstalledApp()) return null;
    let data: Record<string, UpdateInfo> | null = null;
    try {
        const res = await fetch(familyApi('api/app-version'), { cache: 'no-store' });
        if (!res.ok) return null;
        data = (await res.json()) as Record<string, UpdateInfo>;
    } catch {
        return null;
    }
    const info = data?.[platform];
    const build = Number(info?.build);
    if (!info || !Number.isFinite(build) || build <= ZENIT_BUILD) return null;
    if (!ignoreSnooze && isSnoozed(build)) return null;
    return { ...info, build };
}

function isSnoozed(build: number): boolean {
    try {
        const saved = JSON.parse(localStorage.getItem(SNOOZE_KEY) || 'null') as {
            build: number;
            until: number;
        } | null;
        return !!saved && saved.build === build && saved.until > Date.now();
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

function desktopPlatform(): UpdatePlatform | null {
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
    const info = await checkForUpdate(platform, { ignoreSnooze: manual });
    if (!info) {
        if (manual) toast(`Tienes la última versión (compilación ${ZENIT_BUILD}).`);
        return false;
    }
    document.getElementById('zenit-update')?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-update';
    box.setAttribute(
        'style',
        [
            'position:fixed',
            'right:20px',
            'bottom:20px',
            'z-index:100000',
            'max-width:380px',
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
    text.textContent = `Compilación ${info.build} (tienes la ${ZENIT_BUILD}).${info.notes ? ` ${info.notes}` : ''}`;
    text.style.cssText = 'opacity:.85;margin-bottom:12px';
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
    const button = (label: string, primary: boolean, onClick: () => void) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.style.cssText = `border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font:inherit;${primary ? 'background:#f5c451;color:#1b1530;font-weight:600' : 'background:rgba(255,255,255,.12);color:#fff'}`;
        b.addEventListener('click', onClick);
        actions.append(b);
    };
    button('Más tarde', false, () => {
        snoozeUpdate(info.build);
        box.remove();
    });
    if (info.url)
        button('Descargar', true, () => {
            window.open(info.url, '_blank');
            box.remove();
        });
    box.append(title, text, actions);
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
