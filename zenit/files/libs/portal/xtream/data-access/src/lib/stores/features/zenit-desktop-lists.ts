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
    kidsCats?: Record<string, string>;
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
/** «Con lo emitido»: los canales que guardan lo que ya se ha emitido. */
const ARCHIVE_ID = -999;
const hasArchive = (item: XtreamSelectionItem) => Number(item['tv_archive']) === 1;

export function zenitMineCategories(live: XtreamSelectionItem[] = []): XtreamSelectionCategory[] {
    const archive: XtreamSelectionCategory[] = live.some(hasArchive)
        ? [
              {
                  id: ARCHIVE_ID,
                  category_id: ARCHIVE_ID,
                  name: '⏪ Con lo emitido',
                  category_name: '⏪ Con lo emitido',
                  type: 'live' as const,
                  hidden: false,
              },
          ]
        : [];
    return [...archive, ...(org()?.mine ?? []).map((m, i) => ({
        id: MINE_BASE - i,
        category_id: MINE_BASE - i,
        name: `★ ${m.name}`,
        category_name: `★ ${m.name}`,
        type: 'live' as const,
        hidden: false,
        zenitMine: m.id,
    }))];
}

export function isZenitMineCategory(categoryId: number | null | undefined): boolean {
    return typeof categoryId === 'number' && (categoryId <= MINE_BASE || categoryId === ARCHIVE_ID);
}

/** Los canales de una de "Mis categorías", en su orden. */
export function zenitMineItems(
    categoryId: number,
    live: XtreamSelectionItem[]
): XtreamSelectionItem[] {
    if (categoryId === ARCHIVE_ID) return live.filter(hasArchive);
    const mine = (org()?.mine ?? [])[MINE_BASE - categoryId];
    if (!mine) return [];
    const byId = new Map(live.map((item) => [streamId(item), item]));
    return mine.items
        .map((it) => byId.get(it.key.replace(/^live:/, '')))
        .filter((item): item is XtreamSelectionItem => !!item);
}

export function zenitMineCounts(live: XtreamSelectionItem[]): Map<number, number> {
    const counts = new Map<number, number>();
    counts.set(ARCHIVE_ID, live.filter(hasArchive).length);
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

// ------------------------------------------------------------ modo peques

/** Modo peques puesto en este ordenador (solo las categorías marcadas 👶). */
export function zenitKidsActive(): boolean {
    const kids = org()?.kidsCats ?? {};
    try {
        const user = localStorage.getItem('family.user') ?? '';
        return localStorage.getItem(`zenit.kids:${user}`) === '1' && Object.keys(kids).length > 0;
    } catch {
        return false;
    }
}

const kidsKind = (type: string) =>
    type === 'vod' || type === 'movies' || type === 'movie' ? 'movie' : type === 'series' ? 'series' : 'live';

/** Id de la categoría en el proveedor (escritorio: xtream_id; web: category_id). */
const catXtreamId = (c: XtreamSelectionCategory) => String(c['xtream_id'] ?? c.category_id ?? c.id);

/** En modo peques, solo las categorías marcadas para peques. */
export function zenitKidsCategories(
    type: string,
    categories: XtreamSelectionCategory[]
): XtreamSelectionCategory[] {
    if (!zenitKidsActive()) return categories;
    const kids = org()?.kidsCats ?? {};
    const kind = kidsKind(type);
    return categories.filter(
        (c) => !isZenitMineCategory(Number(c.id)) && `${kind}:${catXtreamId(c)}` in kids
    );
}

/** En modo peques, solo lo que está en categorías para peques. */
export function zenitKidsItems(
    type: string,
    items: XtreamSelectionItem[],
    categories: XtreamSelectionCategory[]
): XtreamSelectionItem[] {
    if (!zenitKidsActive()) return items;
    const allowed = new Set(
        zenitKidsCategories(type, categories).map((c) => Number(c.category_id ?? c.id))
    );
    return items.filter((item) => allowed.has(Number(item.category_id)));
}
