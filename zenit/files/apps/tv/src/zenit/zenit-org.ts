/**
 * Zenit Play: organizar la lista y control parental.
 *
 * - Ocultar categorías (TV, películas, series) y canales sueltos.
 * - Bloquear categorías o canales con un PIN (se pide al entrar o al verlo;
 *   se vuelve a bloquear al salir de la app).
 * - "Mis categorías": categorías tuyas con los canales que elijas.
 *
 * Se guarda por usuario y se sincroniza cifrado con el resto de tus aparatos
 * (zenit-sync.ts). El PIN solo se guarda como huella (hash), nunca tal cual.
 *
 * La lista del proveedor (libs/tv/data-access/src/xtream.ts) pregunta aquí
 * qué enseñar mediante window.__zenitOrg.
 */
import { hashParentalLockPin, verifyParentalLockPin } from '@iptvnator/shared/interfaces';
import { button, dialog, line } from './zenit-downloads';

export interface MineItem {
    key: string; // "live:<stream_id>"
    title: string;
}
export interface MineCategory {
    id: string;
    name: string;
    items: MineItem[];
}
export interface Org {
    v: 1;
    at: number;
    pin?: string;
    hiddenCats: Record<string, string>;
    lockedCats: Record<string, string>;
    hiddenCh: Record<string, string>;
    lockedCh: Record<string, string>;
    mine: MineCategory[];
    /** Categorías que se ven en "Modo peques". */
    kidsCats?: Record<string, string>;
    /** Modo peques: minutos al día (0 o nada = sin límite). */
    kidsLimit?: number;
}

type Row = Record<string, unknown>;

export const MINE_PREFIX = 'zenit:mine:';

const empty = (): Org => ({
    v: 1,
    at: 0,
    hiddenCats: {},
    lockedCats: {},
    hiddenCh: {},
    lockedCh: {},
    mine: [],
});

const user = () => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const key = () => `zenit.org:${user()}`;

let org: Org = empty();
let unlocked = false;

// ---------------------------------------------------------------- modo peques
// Se enciende en cada tele (no en toda la cuenta): en la de los niños solo se
// ven las categorías marcadas "Peques". Para salir hace falta el PIN.
const kidsKey = () => `zenit.kids:${user()}`;
export function kidsOn(): boolean {
    try {
        return localStorage.getItem(kidsKey()) === '1';
    } catch {
        return false;
    }
}
function applyKidsClass(): void {
    document.body?.classList.toggle('zenit-kids', kidsOn());
}
export async function setKids(on: boolean): Promise<boolean> {
    if (on) {
        if (!Object.keys(org.kidsCats ?? {}).length) return false;
        if (!org.pin && !(await createPin())) return false;
    } else if (!(await askPin('Introduce el PIN para salir del modo peques'))) return false;
    try {
        if (on) localStorage.setItem(kidsKey(), '1');
        else localStorage.removeItem(kidsKey());
    } catch {
        return false;
    }
    if (on) unlocked = false;
    applyKidsClass();
    notify();
    return true;
}
/** Tiempo al día en modo peques (pide el PIN si ya hay uno). */
export async function setKidsLimit(minutes: number): Promise<void> {
    if (org.pin && !(await askPin('Introduce el PIN para cambiar el tiempo'))) return;
    saveOrg((o) => {
        if (minutes > 0) o.kidsLimit = minutes;
        else delete o.kidsLimit;
    });
}
export async function toggleKidsCat(kind: string, id: string, name: string): Promise<void> {
    if (!(await askPin('Introduce el PIN para cambiar la lista'))) return;
    saveOrg((o) => {
        const k = catKey(kind, id);
        o.kidsCats = { ...(o.kidsCats ?? {}) };
        if (k in o.kidsCats) delete o.kidsCats[k];
        else o.kidsCats[k] = name;
    });
}
/** Para Ajustes: ver todas las categorías aunque estén ocultas. */
let bypass = false;

export function readOrg(): Org {
    try {
        org = { ...empty(), ...JSON.parse(localStorage.getItem(key()) || '{}') };
    } catch {
        org = empty();
    }
    return org;
}

export function currentOrg(): Org {
    return org;
}

function notify(): void {
    window.dispatchEvent(new Event('zenit-org-changed'));
}

/** Guarda un cambio hecho aquí (y avisa a la sincronización). */
export function saveOrg(change: (o: Org) => void): void {
    const next: Org = JSON.parse(JSON.stringify(org));
    change(next);
    next.at = Date.now();
    org = next;
    try {
        localStorage.setItem(key(), JSON.stringify(org));
    } catch {
        /* sin espacio */
    }
    (window as unknown as { __zenitSyncOrg?: () => void }).__zenitSyncOrg?.();
    notify();
}

/** Lo que llega de otro aparato (más reciente). */
export function applyRemoteOrg(remote: Org): void {
    org = { ...empty(), ...remote };
    try {
        localStorage.setItem(key(), JSON.stringify(org));
    } catch {
        /* sin espacio */
    }
    notify();
}

// ---------------------------------------------------------------- claves

const kindOf = (kind: string) => (kind === 'movie' ? 'movie' : kind === 'series' ? 'series' : 'live');
export const catKey = (kind: string, id: string) => `${kindOf(kind)}:${id}`;
const rowId = (kind: string, r: Row) =>
    String(kind === 'series' ? (r.series_id ?? r.stream_id) : r.stream_id ?? '');
export const chKey = (id: string) => `live:${id}`;

export function isLockedCat(kind: string, id: string): boolean {
    return !!org.pin && catKey(kind, id) in org.lockedCats;
}

/** ¿Hace falta el PIN para ver esto ahora? */
export function needsPin(kind: string, category: string): boolean {
    return !unlocked && isLockedCat(kind, category);
}

// ---------------------------------------------------------------- lo que ve la lista

/** Categorías a enseñar: sin las ocultas, con 🔒 y con "Mis categorías" en TV. */
function categories(kind: string, list: { id: string; name: string }[]) {
    if (bypass) return list;
    if (kidsOn())
        return list.filter((c) => catKey(kind, c.id) in (org.kidsCats ?? {}));
    const out = list
        .filter((c) => !(catKey(kind, c.id) in org.hiddenCats))
        .map((c) => (isLockedCat(kind, c.id) ? { ...c, name: `🔒 ${c.name}` } : c));
    if (kindOf(kind) === 'live' && org.mine.length) {
        const at = out[0]?.id?.startsWith('zenit:') ? 1 : 0; // después de "Con lo emitido"
        out.splice(at, 0, ...org.mine.map((m) => ({ id: MINE_PREFIX + m.id, name: `★ ${m.name}` })));
    }
    return out;
}

/** Filas a enseñar de una categoría (o de "Mis categorías"). */
function items(kind: string, category: string, rows: Row[], all: () => Row[]): Row[] {
    if (bypass) return rows;
    const k = kindOf(kind);
    if (kidsOn()) {
        const kids = org.kidsCats ?? {};
        return rows.filter(
            (r) =>
                catKey(kind, String(r.category_id ?? '')) in kids &&
                !(k === 'live' && chKey(rowId(kind, r)) in org.hiddenCh)
        );
    }
    if (k === 'live' && category.startsWith(MINE_PREFIX)) {
        const mine = org.mine.find((m) => MINE_PREFIX + m.id === category);
        if (!mine) return [];
        const byId = new Map(all().map((r) => [rowId(kind, r), r]));
        return mine.items
            .map((i) => byId.get(i.key.slice(5)))
            .filter((r): r is Row => !!r)
            .filter((r) => unlocked || !(chKey(rowId(kind, r)) in org.lockedCh) || !org.pin);
    }
    if (needsPin(kind, category)) return [];
    return rows.filter((r) => {
        const cat = catKey(kind, String(r.category_id ?? ''));
        if (cat in org.hiddenCats) return false;
        if (k === 'live' && chKey(rowId(kind, r)) in org.hiddenCh) return false;
        if (!unlocked && org.pin) {
            if (cat in org.lockedCats && cat !== catKey(kind, category)) return false;
            if (k === 'live' && chKey(rowId(kind, r)) in org.lockedCh) return false;
        }
        return true;
    });
}

// ---------------------------------------------------------------- PIN

/**
 * Mismo formato de PIN que la app de escritorio (PBKDF2 con sal,
 * "v1$iteraciones$sal$huella"): así vale el mismo PIN en la tele y en el Mac.
 */
const hash = (pin: string) => hashParentalLockPin(pin);
const pinMatches = (pin: string) =>
    org.pin ? verifyParentalLockPin(pin, org.pin).catch(() => false) : Promise.resolve(false);

/** Teclado numérico en pantalla (los mandos de Fire TV no tienen números). */
function pinPad(title: string, hint: string): Promise<string | null> {
    return new Promise((resolve) => {
        const { body, close } = dialog(title);
        let value = '';
        let settled = false;
        const finish = (v: string | null) => {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', digits, true);
            close();
            resolve(v);
        };
        const observer = new MutationObserver(() => {
            if (!body.isConnected) {
                observer.disconnect();
                if (!settled) {
                    settled = true;
                    document.removeEventListener('keydown', digits, true);
                    resolve(null);
                }
            }
        });
        observer.observe(document.body, { childList: true });
        body.append(line(hint));
        const shown = document.createElement('div');
        shown.className = 'zenit-pin-dots';
        const render = () => (shown.textContent = value ? '● '.repeat(value.length).trim() : '— — — —');
        render();
        body.append(shown);
        const pad = document.createElement('div');
        pad.className = 'zenit-pin-pad';
        const press = (d: string) => {
            if (value.length < 8) value += d;
            render();
            if (value.length >= 4) ok.classList.add('ready');
        };
        for (const d of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK']) {
            const b = document.createElement('button');
            b.textContent = d;
            if (d === '⌫')
                b.addEventListener('click', () => {
                    value = value.slice(0, -1);
                    render();
                });
            else if (d === 'OK') b.addEventListener('click', () => value.length >= 4 && finish(value));
            else b.addEventListener('click', () => press(d));
            pad.append(b);
        }
        const ok = pad.lastElementChild as HTMLElement;
        body.append(pad, line('Mínimo 4 números'));
        // Mandos con números o teclado.
        const digits = (event: KeyboardEvent) => {
            if (/^[0-9]$/.test(event.key)) {
                event.preventDefault();
                press(event.key);
            } else if (event.key === 'Backspace') {
                value = value.slice(0, -1);
                render();
            }
        };
        document.addEventListener('keydown', digits, true);
        (pad.children[4] as HTMLElement).focus(); // el 5, en el centro
    });
}

/** Pide el PIN; true si es correcto (y desbloquea hasta salir de la app). */
export async function askPin(reason = 'Introduce el PIN'): Promise<boolean> {
    if (!org.pin || unlocked) return true;
    for (let tries = 0; tries < 3; tries++) {
        const pin = await pinPad('🔒 Contenido bloqueado', tries ? 'PIN incorrecto. Prueba otra vez.' : reason);
        if (pin === null) return false;
        if (await pinMatches(pin)) {
            unlocked = true;
            notify();
            return true;
        }
    }
    return false;
}

export async function createPin(): Promise<boolean> {
    if (org.pin && !(await askPin('Introduce el PIN actual'))) return false;
    const first = await pinPad('Nuevo PIN', 'Elige un PIN de 4 a 8 números');
    if (!first) return false;
    const second = await pinPad('Repite el PIN', 'Vuelve a escribirlo para confirmarlo');
    if (second !== first) {
        // Se espera a que lo cierre: si no, la ventana de después lo tapaba.
        await new Promise<void>((resolve) => {
            const { body, close } = dialog('Los PIN no coinciden');
            const observer = new MutationObserver(() => {
                if (body.isConnected) return;
                observer.disconnect();
                resolve();
            });
            observer.observe(document.body, { childList: true });
            body.append(line('No se ha cambiado nada. Inténtalo otra vez.'), button('Vale', close));
            (body.querySelector('button') as HTMLElement)?.focus();
        });
        return false;
    }
    const pin = await hash(first);
    saveOrg((o) => {
        o.pin = pin;
    });
    unlocked = true;
    return true;
}

export async function removePin(): Promise<boolean> {
    if (!(await askPin('Introduce el PIN para quitarlo'))) return false;
    saveOrg((o) => {
        delete o.pin;
        o.lockedCats = {};
        o.lockedCh = {};
    });
    return true;
}

export function lockNow(): void {
    unlocked = false;
    notify();
}

export const isUnlocked = () => unlocked;

// ---------------------------------------------------------------- acciones

export async function toggleHiddenCat(kind: string, id: string, name: string): Promise<void> {
    if (!(await askPin('Introduce el PIN para cambiar la lista'))) return;
    saveOrg((o) => {
        const k = catKey(kind, id);
        if (k in o.hiddenCats) delete o.hiddenCats[k];
        else o.hiddenCats[k] = name;
    });
}

export async function toggleLockedCat(kind: string, id: string, name: string): Promise<void> {
    if (!org.pin && !(await createPin())) return;
    if (!(await askPin('Introduce el PIN para cambiar el bloqueo'))) return;
    saveOrg((o) => {
        const k = catKey(kind, id);
        if (k in o.lockedCats) delete o.lockedCats[k];
        else o.lockedCats[k] = name;
    });
}

export async function toggleHiddenChannel(id: string, name: string): Promise<void> {
    if (!(await askPin('Introduce el PIN para cambiar la lista'))) return;
    saveOrg((o) => {
        const k = chKey(id);
        if (k in o.hiddenCh) delete o.hiddenCh[k];
        else o.hiddenCh[k] = name;
    });
}

export async function toggleLockedChannel(id: string, name: string): Promise<void> {
    if (!org.pin && !(await createPin())) return;
    if (!(await askPin('Introduce el PIN para cambiar el bloqueo'))) return;
    saveOrg((o) => {
        const k = chKey(id);
        if (k in o.lockedCh) delete o.lockedCh[k];
        else o.lockedCh[k] = name;
    });
}

export function createMine(name: string): MineCategory | null {
    const clean = name.trim().slice(0, 40);
    if (!clean) return null;
    const cat: MineCategory = { id: Date.now().toString(36), name: clean, items: [] };
    saveOrg((o) => {
        o.mine.push(cat);
    });
    return cat;
}

export function renameMine(id: string, name: string): void {
    const clean = name.trim().slice(0, 40);
    if (!clean) return;
    saveOrg((o) => {
        const m = o.mine.find((x) => x.id === id);
        if (m) m.name = clean;
    });
}

export function deleteMine(id: string): void {
    saveOrg((o) => {
        o.mine = o.mine.filter((m) => m.id !== id);
    });
}

export function toggleInMine(mineId: string, channelId: string, title: string): void {
    saveOrg((o) => {
        const m = o.mine.find((x) => x.id === mineId);
        if (!m) return;
        const k = chKey(channelId);
        if (m.items.some((i) => i.key === k)) m.items = m.items.filter((i) => i.key !== k);
        else m.items.push({ key: k, title });
    });
}

export function moveInMine(mineId: string, channelKey: string, delta: number): void {
    saveOrg((o) => {
        const m = o.mine.find((x) => x.id === mineId);
        if (!m) return;
        const i = m.items.findIndex((x) => x.key === channelKey);
        const j = i + delta;
        if (i < 0 || j < 0 || j >= m.items.length) return;
        [m.items[i], m.items[j]] = [m.items[j], m.items[i]];
    });
}

/** ¿Hace falta el PIN para ver este canal (canal o su categoría bloqueados)? */
export function channelNeedsPin(raw: Row | undefined, id: string | undefined): boolean {
    if (unlocked || !org.pin || !id) return false;
    if (chKey(id) in org.lockedCh) return true;
    return catKey('live', String(raw?.category_id ?? '')) in org.lockedCats;
}

// ---------------------------------------------------------------- instalar

export function installOrg(): void {
    readOrg();
    (window as unknown as { __zenitOrg?: unknown }).__zenitOrg = {
        categories,
        items,
        needsPin,
        askPin,
        get bypass() {
            return bypass;
        },
        set bypass(v: boolean) {
            bypass = v;
        },
        // Para la interfaz (botones y Ajustes).
        channelOptions: openChannelOptions,
        state: () => org,
        unlocked: () => unlocked,
        createPin,
        removePin,
        lockNow,
        toggleHiddenCat,
        toggleLockedCat,
        toggleHiddenChannel,
        toggleLockedChannel,
        createMine: async () => {
            const name = await promptText('Nueva categoría');
            if (name) createMine(name);
        },
        renameMine: async (id: string) => {
            const m = org.mine.find((x) => x.id === id);
            const name = await promptText('Cambiar nombre', m?.name ?? '');
            if (name) renameMine(id, name);
        },
        deleteMine,
        toggleInMine,
        moveInMine,
        kidsOn,
        setKids,
        toggleKidsCat,
        setKidsLimit,
    };
    applyKidsClass();
    // Al salir de la app, lo bloqueado se vuelve a bloquear.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden' && unlocked) {
            unlocked = false;
            notify();
        }
    });
}

// ---------------------------------------------------------------- diálogos

/** Escribir un nombre (con el teclado de la tele). */
export function promptText(title: string, initial = ''): Promise<string | null> {
    return new Promise((resolve) => {
        const { body, close } = dialog(title);
        let settled = false;
        const finish = (v: string | null) => {
            if (settled) return;
            settled = true;
            close();
            resolve(v);
        };
        const observer = new MutationObserver(() => {
            if (!body.isConnected) {
                observer.disconnect();
                if (!settled) {
                    settled = true;
                    resolve(null);
                }
            }
        });
        observer.observe(document.body, { childList: true });
        const input = document.createElement('input');
        input.type = 'text';
        input.value = initial;
        input.maxLength = 40;
        input.className = 'zenit-text-input';
        input.placeholder = 'Nombre';
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && input.value.trim() && document.activeElement === input && input.dataset.typed) {
                event.preventDefault();
                finish(input.value);
            }
        });
        input.addEventListener('input', () => (input.dataset.typed = '1'));
        body.append(line('Pulsa OK para escribir con el teclado de la tele.'), input);
        const row = document.createElement('div');
        row.className = 'zenit-update-actions';
        row.append(
            button('Guardar', () => input.value.trim() && finish(input.value)),
            button('Cancelar', () => finish(null))
        );
        body.append(row);
        input.focus();
    });
}

export function choose(title: string, options: string[], intro = ''): Promise<number> {
    return new Promise((resolve) => {
        const { body, close } = dialog(title);
        let settled = false;
        const observer = new MutationObserver(() => {
            if (!body.isConnected) {
                observer.disconnect();
                if (!settled) {
                    settled = true;
                    resolve(-1);
                }
            }
        });
        observer.observe(document.body, { childList: true });
        if (intro) body.append(line(intro));
        options.forEach((text, i) =>
            body.append(
                button(text, () => {
                    settled = true;
                    close();
                    resolve(i);
                })
            )
        );
        (body.querySelector('button') as HTMLElement | null)?.focus();
    });
}

/** "⋯ Canal" en TV en directo: Mis categorías, ocultar, bloquear. */
export async function openChannelOptions(channel: { providerId: string; title: string }): Promise<void> {
    const id = channel.providerId;
    const k = chKey(id);
    const hidden = k in org.hiddenCh;
    const locked = k in org.lockedCh;
    const i = await choose(channel.title, [
        '★ Añadir a Mis categorías…',
        hidden ? '👁 Volver a mostrar este canal' : '🙈 Ocultar este canal',
        locked ? '🔓 Quitar el bloqueo con PIN' : '🔒 Bloquear con PIN',
    ]);
    if (i === 0) await addToMine(id, channel.title);
    if (i === 1) await toggleHiddenChannel(id, channel.title);
    if (i === 2) await toggleLockedChannel(id, channel.title);
}

async function addToMine(id: string, title: string): Promise<void> {
    const k = chKey(id);
    const options = org.mine.map((m) => `${m.items.some((x) => x.key === k) ? '✓ ' : ''}${m.name} (${m.items.length})`);
    const i = await choose('Mis categorías', [...options, '＋ Nueva categoría…'], `Marca dónde quieres «${title}». Si ya está (✓), se quita.`);
    if (i < 0) return;
    if (i === org.mine.length) {
        const name = await promptText('Nueva categoría');
        if (!name) return;
        const cat = createMine(name);
        if (cat) toggleInMine(cat.id, id, title);
        return;
    }
    toggleInMine(org.mine[i].id, id, title);
}
