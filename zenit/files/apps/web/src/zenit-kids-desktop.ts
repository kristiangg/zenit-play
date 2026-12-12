/**
 * Zenit Play (Mac y Windows): "Modo peques", igual que en la tele.
 *
 * - Las categorías para peques (👶) se eligen en Ajustes → Mis categorías y
 *   canales, y se sincronizan con las teles del mismo usuario.
 * - El modo se pone en cada aparato: en este ordenador solo se ven esas
 *   categorías (zenit-desktop-lists.ts filtra las listas) y desaparecen
 *   Inicio, buscar, favoritos, historial, descargas y novedades.
 * - Para salir hace falta el PIN del control parental.
 */
import { inject } from '@angular/core';
import { Router, type CanActivateChildFn } from '@angular/router';
import { desktopOrg, saveDesktopOrg, type CatType } from './zenit-org-desktop';

interface ParentalSvc {
    initialize(): Promise<void>;
    enabled?: () => boolean;
    setupPin?(): Promise<boolean>;
    confirmPin?(options?: Record<string, unknown>): Promise<boolean>;
    persistEnabled?(v: boolean): Promise<boolean>;
    lock(): void;
}
interface Parental {
    service: ParentalSvc;
    storage: { readPinHash(): Promise<{ hash: string | null } | null> };
}

const user = () => localStorage.getItem('family.user') ?? '';
const kidsKey = () => `zenit.kids:${user()}`;
const parental = () => (window as unknown as { __zenitParental?: Parental }).__zenitParental;

export const kidsKindOf = (type: CatType | string) =>
    type === 'movies' || type === 'vod' ? 'movie' : type === 'series' ? 'series' : 'live';

export function kidsCats(): Record<string, string> {
    return (desktopOrg() as { kidsCats?: Record<string, string> }).kidsCats ?? {};
}

export function kidsOnDesktop(): boolean {
    try {
        return localStorage.getItem(kidsKey()) === '1' && Object.keys(kidsCats()).length > 0;
    } catch {
        return false;
    }
}

function applyKidsClass(): void {
    document.body?.classList.toggle('zenit-kids', kidsOnDesktop());
}

/** Marca o desmarca una categoría como "para peques" (va a todos los aparatos). */
export function toggleKidsCategory(type: CatType, xtreamId: number, name: string): void {
    const key = `${kidsKindOf(type)}:${xtreamId}`;
    saveDesktopOrg((o) => {
        const org = o as typeof o & { kidsCats?: Record<string, string> };
        org.kidsCats = { ...(org.kidsCats ?? {}) };
        if (key in org.kidsCats) delete org.kidsCats[key];
        else org.kidsCats[key] = name;
    });
}

export type KidsResult = 'ok' | 'no-cats' | 'no-pin' | 'cancel';

/** Poner o quitar el modo peques en este ordenador. */
export async function setKidsDesktop(on: boolean): Promise<KidsResult> {
    const p = parental();
    if (on) {
        if (!Object.keys(kidsCats()).length) return 'no-cats';
        if (!p) return 'no-pin';
        await p.service.initialize();
        const hasPin = !!(await p.storage.readPinHash())?.hash;
        if (!hasPin) {
            // Como en la tele: si no hay PIN, se crea ahora.
            if (!(await p.service.setupPin?.())) return 'no-pin';
        } else if (p.service.enabled && !p.service.enabled()) {
            await p.service.persistEnabled?.(true);
        }
    } else {
        if (!p) return 'cancel';
        await p.service.initialize();
        const ok = await p.service.confirmPin?.({
            titleKey: 'Salir del modo peques',
        });
        if (!ok) return 'cancel';
    }
    try {
        if (on) localStorage.setItem(kidsKey(), '1');
        else localStorage.removeItem(kidsKey());
    } catch {
        return 'cancel';
    }
    if (on) p?.service.lock();
    applyKidsClass();
    window.dispatchEvent(new Event('zenit-desktop-org-changed'));
    return 'ok';
}

/** Adónde ir en modo peques: la primera sección con categorías para peques. */
export function kidsHome(): string {
    const pid = localStorage.getItem('family.playlistId') ?? '';
    const keys = Object.keys(kidsCats());
    const section = keys.some((k) => k.startsWith('live:'))
        ? 'live'
        : keys.some((k) => k.startsWith('movie:'))
          ? 'vod'
          : 'series';
    return pid ? `/workspace/xtreams/${pid}/${section}` : '/workspace/settings';
}

const ALLOWED = [
    /^\/workspace\/settings(\/|\?|$)/,
    /^\/workspace\/xtreams\/[^/?]+\/?(\?|$)/,
    /^\/workspace\/xtreams\/[^/?]+\/(live|vod|series)(\/|\?|$)/,
];

/** En modo peques, fuera de lo permitido se vuelve a las categorías para peques. */
export const zenitKidsGuard: CanActivateChildFn = (_route, state) => {
    if (!kidsOnDesktop()) return true;
    if (ALLOWED.some((re) => re.test(state.url))) return true;
    const home = kidsHome();
    return state.url === home ? true : inject(Router).parseUrl(home);
};

const STYLE = `
body.zenit-kids .app-rail a.portal-rail-link:not([href$="/vod"]):not([href$="/live"]):not([href$="/series"]),
body.zenit-kids .app-rail .rail-divider { display: none !important; }
body.zenit-kids::after {
    content: '👶 Modo peques'; position: fixed; right: 18px; bottom: 14px; z-index: 9999;
    padding: 6px 14px; border-radius: 999px; background: #f5c451; color: #1b1530;
    font: 600 13px/1.2 system-ui, sans-serif; pointer-events: none;
}`;

/** Al arrancar: la clase del modo y los estilos. */
export function installKidsDesktop(): void {
    if (!document.getElementById('zenit-kids-style')) {
        const el = document.createElement('style');
        el.id = 'zenit-kids-style';
        el.textContent = STYLE;
        document.head.appendChild(el);
    }
    applyKidsClass();
    window.addEventListener('zenit-desktop-org-changed', applyKidsClass);
}
