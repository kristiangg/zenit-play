/**
 * Zenit Play (Mac y Windows): "Organizar y control parental" igual que en la
 * tele. La app de escritorio ya trae (de IPTVnator) ocultar categorías y el
 * bloqueo parental con PIN; aquí se juntan con lo de la tele:
 *
 * - PIN: mismo formato en los dos (PBKDF2), así vale el mismo PIN.
 * - Categorías bloqueadas y ocultas: se leen y se escriben en la app de
 *   escritorio, con las mismas claves que la tele ("live:123", "movie:45"…).
 * - Canales ocultos y "Mis categorías": se guardan y se respetan aquí también
 *   (zenit-desktop-lists.ts los aplica a la lista de canales).
 */
import { zenitApi } from './zenit-phone-db';

export interface Org {
    v: 1;
    at: number;
    pin?: string;
    hiddenCats: Record<string, string>;
    lockedCats: Record<string, string>;
    hiddenCh: Record<string, string>;
    lockedCh: Record<string, string>;
    mine: { id: string; name: string; items: { key: string; title: string }[] }[];
}

interface CategoryRow {
    id: number;
    name: string;
    type: 'movies' | 'live' | 'series';
    xtream_id: number;
    hidden: boolean;
}

interface Parental {
    xtream?: { reloadCategories?(): Promise<void> };
    service: {
        confirmPin?(options?: Record<string, unknown>): Promise<boolean>;
        hasPin?(): boolean;
        locksFor(playlistId: string): { xtream: { categoryType: string; xtreamId: number }[] };
        setXtreamLocks(
            playlistId: string,
            type: string,
            ids: number[] | ((current: readonly number[]) => number[])
        ): Promise<boolean>;
        lock(): void;
        initialize(): Promise<void>;
    };
    storage: {
        readPinHash(): Promise<{ hash: string | null } | null>;
        writePinHash(hash: string): Promise<boolean>;
    };
}

interface Db {
    dbGetAllCategories(playlistId: string, type: string): Promise<CategoryRow[]>;
    dbUpdateCategoryVisibility(ids: number[], hidden: boolean, explicit?: boolean): Promise<unknown>;
}

const TYPES: ['live' | 'movies' | 'series', string][] = [
    ['live', 'live'],
    ['movies', 'movie'],
    ['series', 'series'],
];

export const emptyOrg = (): Org => ({
    v: 1,
    at: 0,
    hiddenCats: {},
    lockedCats: {},
    hiddenCh: {},
    lockedCh: {},
    mine: [],
});

const user = () => localStorage.getItem('family.user') ?? '';
const baseKey = () => `zenit.dorg:${user()}`;

function readBase(): { org: Org; fp: string } {
    try {
        const raw = JSON.parse(localStorage.getItem(baseKey()) || 'null');
        if (raw?.org) return { org: { ...emptyOrg(), ...raw.org }, fp: raw.fp ?? '' };
    } catch {
        /* nada */
    }
    return { org: emptyOrg(), fp: '' };
}

function writeBase(org: Org, fp: string): void {
    try {
        localStorage.setItem(baseKey(), JSON.stringify({ org, fp }));
    } catch {
        /* sin espacio */
    }
    window.dispatchEvent(new Event('zenit-desktop-org-changed'));
}

/** Lo que el escritorio guarda por cada cosa (para ocultar canales, etc.). */
export function desktopOrg(): Org {
    return readBase().org;
}

const parental = () => (window as unknown as { __zenitParental?: Parental }).__zenitParental;
const db = () => zenitApi<Db>();

interface Native {
    pin?: string;
    lockedCats: Record<string, string>;
    hiddenCats: Record<string, string>;
}

/** Lo que hay ahora mismo en la app de escritorio. */
async function readNative(playlistId: string): Promise<Native | null> {
    const p = parental();
    const api = db();
    if (!p || !api?.dbGetAllCategories) return null;
    await p.service.initialize();
    const pin = (await p.storage.readPinHash())?.hash ?? undefined;
    const locks = p.service.locksFor(playlistId).xtream;
    const lockedCats: Record<string, string> = {};
    const hiddenCats: Record<string, string> = {};
    for (const [type, kind] of TYPES) {
        const rows = (await api.dbGetAllCategories(playlistId, type)) ?? [];
        const names = new Map(rows.map((r) => [r.xtream_id, r.name]));
        for (const r of rows) if (r.hidden) hiddenCats[`${kind}:${r.xtream_id}`] = r.name;
        for (const l of locks)
            if (l.categoryType === type)
                lockedCats[`${kind}:${l.xtreamId}`] = names.get(l.xtreamId) ?? String(l.xtreamId);
    }
    return { pin: pin ?? undefined, lockedCats, hiddenCats };
}

const fpOf = (n: Native) =>
    JSON.stringify([n.pin ?? '', Object.keys(n.lockedCats).sort(), Object.keys(n.hiddenCats).sort()]);

/** La organización de este ordenador (con los cambios hechos aquí). */
export async function localOrg(playlistId: string): Promise<Org> {
    const base = readBase();
    const native = await readNative(playlistId);
    if (!native) return base.org;
    const fp = fpOf(native);
    if (fp === base.fp) return base.org;
    // Se ha cambiado algo en el escritorio desde la última vez.
    const org: Org = {
        ...base.org,
        pin: native.pin,
        lockedCats: native.lockedCats,
        hiddenCats: native.hiddenCats,
        at: base.fp ? Date.now() : base.org.at, // la primera vez no "gana" a la tele
    };
    if (!org.pin) delete org.pin;
    writeBase(org, fp);
    return org;
}

/** Lleva al escritorio lo que llega de otro aparato. */
export async function applyOrg(playlistId: string, org: Org): Promise<void> {
    const p = parental();
    const api = db();
    const native = await readNative(playlistId);
    if (p && api && native) {
        // PIN (mismo formato que la tele).
        if ((org.pin ?? '') !== (native.pin ?? '')) {
            if (org.pin) {
                await p.storage.writePinHash(org.pin);
                const svc = p.service as unknown as {
                    pinHash?: { set(v: string | null): void };
                    persistEnabled?(v: boolean): Promise<boolean>;
                };
                svc.pinHash?.set(org.pin);
                await svc.persistEnabled?.(true);
                p.service.lock();
            }
        }
        // Categorías bloqueadas.
        for (const [type, kind] of TYPES) {
            const want = Object.keys(org.lockedCats)
                .filter((k) => k.startsWith(`${kind}:`))
                .map((k) => Number(k.slice(kind.length + 1)))
                .filter(Number.isFinite)
                .sort();
            const have = Object.keys(native.lockedCats)
                .filter((k) => k.startsWith(`${kind}:`))
                .map((k) => Number(k.slice(kind.length + 1)))
                .sort();
            if (JSON.stringify(want) !== JSON.stringify(have) && (org.pin || native.pin))
                await p.service.setXtreamLocks(playlistId, type, want).catch(() => false);
            // Categorías ocultas.
            const rows = (await api.dbGetAllCategories(playlistId, type)) ?? [];
            const hide: number[] = [];
            const show: number[] = [];
            for (const r of rows) {
                const hidden = `${kind}:${r.xtream_id}` in org.hiddenCats;
                if (hidden && !r.hidden) hide.push(r.id);
                if (!hidden && r.hidden) show.push(r.id);
            }
            if (hide.length) await api.dbUpdateCategoryVisibility(hide, true, true).catch(() => undefined);
            if (show.length) await api.dbUpdateCategoryVisibility(show, false, true).catch(() => undefined);
        }
    }
    const after = await readNative(playlistId);
    writeBase(org, after ? fpOf(after) : '');
    await p?.xtream?.reloadCategories?.().catch(() => undefined);
}

export type CatType = 'live' | 'movies' | 'series';

export interface DesktopCategory {
    rowId: number;
    xtreamId: number;
    name: string;
    hidden: boolean;
    locked: boolean;
}

/** Las categorías de la lista en este ordenador, con su estado. */
export async function desktopCategories(type: CatType): Promise<DesktopCategory[]> {
    const api = db();
    const p = parental();
    const pid = localStorage.getItem('family.playlistId') ?? '';
    if (!api?.dbGetAllCategories || !pid) return [];
    const locked = new Set(
        (p?.service.locksFor(pid).xtream ?? [])
            .filter((l) => l.categoryType === type)
            .map((l) => l.xtreamId)
    );
    const rows = (await api.dbGetAllCategories(pid, type)) ?? [];
    return rows.map((r) => ({
        rowId: r.id,
        xtreamId: r.xtream_id,
        name: r.name,
        hidden: !!r.hidden,
        locked: locked.has(r.xtream_id),
    }));
}

/** Pide el PIN si hay uno puesto (como en la tele para cambiar algo). */
export async function confirmDesktopPin(): Promise<boolean> {
    const p = parental();
    if (!p) return false;
    const pin = (await p.storage.readPinHash())?.hash;
    if (!pin) return true;
    return (await p.service.confirmPin?.()) ?? false;
}

export async function hasDesktopPin(): Promise<boolean> {
    return !!(await parental()?.storage.readPinHash())?.hash;
}

/** Ocultar/mostrar una categoría aquí; luego se sincroniza con las teles. */
export async function setCategoryHidden(cat: DesktopCategory, hidden: boolean): Promise<void> {
    await db()?.dbUpdateCategoryVisibility([cat.rowId], hidden, true);
    await parental()?.xtream?.reloadCategories?.().catch(() => undefined);
}

/** Bloquear/desbloquear una categoría con el PIN. */
export async function setCategoryLocked(type: CatType, cat: DesktopCategory, locked: boolean): Promise<boolean> {
    const p = parental();
    const pid = localStorage.getItem('family.playlistId') ?? '';
    if (!p || !pid) return false;
    const ok = await p.service.setXtreamLocks(pid, type, (current: readonly number[]) =>
        locked ? [...current.filter((x) => x !== cat.xtreamId), cat.xtreamId] : current.filter((x) => x !== cat.xtreamId)
    );
    await p.xtream?.reloadCategories?.().catch(() => undefined);
    return ok;
}

/** Para "Mis categorías" y canales ocultos/bloqueados en el escritorio. */
export function saveDesktopOrg(change: (o: Org) => void): void {
    const base = readBase();
    const next: Org = JSON.parse(JSON.stringify(base.org));
    change(next);
    next.at = Date.now();
    writeBase(next, base.fp);
}
