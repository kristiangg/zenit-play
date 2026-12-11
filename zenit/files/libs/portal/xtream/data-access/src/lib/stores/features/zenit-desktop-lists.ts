/**
 * Zenit Play (Mac y Windows): "Mis categorías" y canales ocultos o bloqueados,
 * los mismos que en la tele. Los datos llegan sincronizados (zenit-org-desktop
 * en la app) y se guardan en el navegador; aquí solo se aplican a las listas.
 */
import { signal } from '@angular/core';
import type {
    XtreamSelectionCategory,
    XtreamSelectionItem,
} from './with-selection.models';

interface ZenitOrg {
    hiddenCh?: Record<string, string>;
    lockedCh?: Record<string, string>;
    mine?: { id: string; name: string; items: { key: string; title: string }[] }[];
}

interface ParentalHook {
    service?: { active?: () => boolean };
}

/** Id del canal en el proveedor (escritorio: xtream_id; web: stream_id). */
const streamId = (item: XtreamSelectionItem) => String(item['xtream_id'] ?? item['stream_id']);

const tick = signal(0);
if (typeof window !== 'undefined') {
    window.addEventListener('zenit-desktop-org-changed', () => tick.update((n) => n + 1));
}

let cache: { at: number; org: ZenitOrg | null } = { at: -1, org: null };

function org(): ZenitOrg | null {
    const at = tick();
    if (cache.at === at) return cache.org;
    let value: ZenitOrg | null = null;
    try {
        const user = localStorage.getItem('family.user') ?? '';
        value = JSON.parse(localStorage.getItem(`zenit.dorg:${user}`) || 'null')?.org ?? null;
    } catch {
        value = null;
    }
    cache = { at, org: value };
    return value;
}

/** Ids de las categorías propias: negativos, para no chocar con las reales. */
const MINE_BASE = -1000;

export function zenitMineCategories(): XtreamSelectionCategory[] {
    return (org()?.mine ?? []).map((m, i) => ({
        id: MINE_BASE - i,
        category_id: MINE_BASE - i,
        name: `★ ${m.name}`,
        category_name: `★ ${m.name}`,
        type: 'live' as const,
        hidden: false,
        zenitMine: m.id,
    }));
}

export function isZenitMineCategory(categoryId: number | null | undefined): boolean {
    return typeof categoryId === 'number' && categoryId <= MINE_BASE;
}

/** Los canales de una de "Mis categorías", en su orden. */
export function zenitMineItems(
    categoryId: number,
    live: XtreamSelectionItem[]
): XtreamSelectionItem[] {
    const mine = (org()?.mine ?? [])[MINE_BASE - categoryId];
    if (!mine) return [];
    const byId = new Map(live.map((item) => [streamId(item), item]));
    return mine.items
        .map((it) => byId.get(it.key.replace(/^live:/, '')))
        .filter((item): item is XtreamSelectionItem => !!item);
}

export function zenitMineCounts(live: XtreamSelectionItem[]): Map<number, number> {
    const counts = new Map<number, number>();
    (org()?.mine ?? []).forEach((_, i) =>
        counts.set(MINE_BASE - i, zenitMineItems(MINE_BASE - i, live).length)
    );
    return counts;
}

/**
 * Quita los canales ocultos, y los bloqueados mientras el control parental
 * esté puesto (al desbloquear con el PIN vuelven a salir).
 */
export function zenitFilterLive(items: XtreamSelectionItem[]): XtreamSelectionItem[] {
    const o = org();
    const hidden = o?.hiddenCh ?? {};
    const locked = o?.lockedCh ?? {};
    const parental = (window as unknown as { __zenitParental?: ParentalHook }).__zenitParental;
    const lockActive = parental?.service?.active?.() ?? Object.keys(locked).length > 0;
    if (!Object.keys(hidden).length && !(lockActive && Object.keys(locked).length)) return items;
    return items.filter((item) => {
        const key = `live:${streamId(item)}`;
        return !(key in hidden) && !(lockActive && key in locked);
    });
}
