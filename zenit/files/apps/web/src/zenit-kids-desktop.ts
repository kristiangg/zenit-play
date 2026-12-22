/**
 * Zenit Play (Mac y Windows): "Modo peques", igual que en la tele.
 *
 * - Las categorías para peques (👶) se eligen en Ajustes → Mis categorías y
 *   canales, y se sincronizan con las teles del mismo usuario.
 * - Es un perfil «de peques» (zenit-profiles.ts): con él solo se ven esas
 *   categorías (zenit-desktop-lists.ts filtra las listas) y desaparecen
 *   Inicio, buscar, favoritos, historial, descargas y novedades.
 * - Para salir del perfil hace falta el PIN del control parental.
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
// La pone zenit-profiles.ts según el perfil activo (perfil de peques).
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

/**
 * Lo que hace falta para un perfil de peques (zenit-profiles-desktop.ts):
 * categorías marcadas 👶 y un PIN (si no lo hay, se crea ahora, como en la tele).
 */
export async function kidsReadyDesktop(): Promise<KidsResult> {
    const p = parental();
    if (!Object.keys(kidsCats()).length) return 'no-cats';
    if (!p) return 'no-pin';
    await p.service.initialize();
    const hasPin = !!(await p.storage.readPinHash())?.hash;
    if (!hasPin) {
        if (!(await p.service.setupPin?.())) return 'no-pin';
    } else if (p.service.enabled && !p.service.enabled()) {
        await p.service.persistEnabled?.(true);
    }
    return 'ok';
}

/** Recién abierta la app, espera a que esté listo el control parental (sin él no se pediría el PIN). */
export async function waitParentalDesktop(): Promise<void> {
    for (let i = 0; i < 40 && !parental(); i++) await new Promise((r) => setTimeout(r, 250));
}

/** Pide el PIN del control parental (si no hay PIN, vale sin pedir nada). */
export async function confirmPinDesktop(title: string): Promise<boolean> {
    const p = parental();
    if (!p) return true;
    await p.service.initialize();
    if (!(await p.storage.readPinHash())?.hash) return true;
    return !!(await p.service.confirmPin?.({ titleKey: title }));
}

/** Al entrar en un perfil de peques: lo desbloqueado se vuelve a bloquear. */
export function lockParentalDesktop(): void {
    parental()?.service.lock();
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
    content: '👶 Perfil de peques'; position: fixed; right: 18px; bottom: 14px; z-index: 9999;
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
    window.addEventListener('zenit-profiles-changed', applyKidsClass);
}
