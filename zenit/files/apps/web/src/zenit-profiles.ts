/**
 * Zenit Play: perfiles dentro de cada cuenta (como en Netflix).
 *
 * Cada perfil tiene sus favoritos, «Seguir viendo», historial, Mis equipos y
 * recordatorios, en su propio documento cifrado del panel (`/api/sync?p=<id>`).
 * El perfil principal (id "") usa el documento de siempre, que además guarda
 * la lista de perfiles y Organizar (PIN, bloqueos, categorías de peques), que
 * son de toda la cuenta.
 *
 * Un perfil «de peques» es el antiguo modo peques: solo se ven las categorías
 * marcadas 👶 Peques y para salir de él hace falta el PIN.
 *
 * En cada aparato se guarda el perfil activo y si al abrir hay que preguntar
 * «¿Quién está viendo?» o entrar directamente con uno.
 *
 * Lo usan la tele (apps/tv/src/zenit/zenit-profiles-tv.ts) y Mac/Windows
 * (zenit-profiles-desktop.ts).
 */
import { familyApi } from './family-config';
import { familyOpen, familySeal } from './family-crypto';
import { getFamilyToken } from './family-gate';
import { withAppId } from './zenit-app-id';

export interface Profile {
    id: string;
    name: string;
    /** Posición en COLORS. */
    color: number;
    kids?: boolean;
}

export interface Profiles {
    at: number;
    list: Profile[];
}

export const MAX_PROFILES = 5;
export const COLORS = ['#f5c451', '#4fc3f7', '#ef6c6c', '#66bb6a', '#b388ff', '#ff9e5e'];

const read = (key: string): string | null => {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
};
const write = (key: string, value: string | null): void => {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    } catch {
        /* sin espacio */
    }
};

const user = () => read('family.user') ?? '';
const listKey = () => `zenit.profiles:${user()}`;
const activeKey = () => `zenit.profile:${user()}`;
const autoKey = () => `zenit.profile.auto:${user()}`;
/** «Entrar siempre como…» elegido a propósito (ver autoDoubtful). */
const autoSureKey = () => `zenit.profile.autook:${user()}`;
/** La marca que ya miraba el modo peques (tele, escritorio y listas). */
const kidsKey = () => `zenit.kids:${user()}`;

// ---------------------------------------------------------------- lista

/** Lo guardado en este aparato (sin nada si aún no se ha creado ningún perfil). */
export function localProfiles(): Profiles | undefined {
    try {
        const v = JSON.parse(read(listKey()) || 'null') as Profiles | null;
        return v && Array.isArray(v.list) ? v : undefined;
    } catch {
        return undefined;
    }
}

/** Perfiles de la cuenta; siempre está el principal (id ""), el primero. */
export function profiles(): Profile[] {
    const list = (localProfiles()?.list ?? []).filter(
        (p) => p && typeof p.id === 'string' && typeof p.name === 'string'
    );
    const main = list.find((p) => p.id === '') ?? { id: '', name: user() || 'Yo', color: 0 };
    return [main, ...list.filter((p) => p.id !== '')].slice(0, MAX_PROFILES);
}

export function activeProfileId(): string {
    const id = read(activeKey()) ?? '';
    return profiles().some((p) => p.id === id) ? id : '';
}

export function activeProfile(): Profile {
    const id = activeProfileId();
    return profiles().find((p) => p.id === id) ?? profiles()[0];
}

export const hasProfiles = (): boolean => profiles().length > 1;

/**
 * Para las claves locales de cada perfil (favoritos, recordatorios, Mis
 * equipos…): el usuario tal cual en el principal, «usuario~perfil» en los demás.
 */
export function syncUser(): string {
    const id = activeProfileId();
    return id ? `${user()}~${id}` : user();
}

/** Para pedir al panel el documento del perfil activo. */
export function syncPath(): string {
    const id = activeProfileId();
    return id ? `api/sync?p=${id}` : 'api/sync';
}

function notify(name: string): void {
    window.dispatchEvent(new Event(name));
}

/** Pone la marca del modo peques según el perfil activo. */
export function applyKidsFlag(): void {
    write(kidsKey(), activeProfile().kids ? '1' : null);
    document.body?.classList.toggle('zenit-kids', !!activeProfile().kids);
}

function store(list: Profile[], at = Date.now()): void {
    write(listKey(), JSON.stringify({ at, list }));
}

/** Cambio hecho aquí: se guarda y se sube con la sincronización. */
export function saveProfiles(list: Profile[]): void {
    store(list);
    applyKidsFlag();
    notify('zenit-profiles-edited');
    notify('zenit-profiles-changed');
}

/** Lo que llega del panel (gana lo más reciente). */
export function applyRemoteProfiles(remote: Profiles | undefined): void {
    if (!remote || !Array.isArray(remote.list)) return;
    if ((remote.at ?? 0) <= (localProfiles()?.at ?? 0)) return;
    const before = activeProfileId();
    store(remote.list, remote.at);
    // Si han borrado el perfil que se usaba aquí, se vuelve al principal.
    if (read(activeKey()) && !remote.list.some((p) => p.id === read(activeKey()))) {
        write(activeKey(), null);
        if (before) notify('zenit-profile-lost');
    }
    if (autoProfile() === null && read(autoKey())) write(autoKey(), null);
    applyKidsFlag();
    notify('zenit-profiles-changed');
}

export function newerProfiles(a?: Profiles, b?: Profiles): Profiles | undefined {
    if (!a) return b;
    if (!b) return a;
    return (b.at ?? 0) > (a.at ?? 0) ? b : a;
}

const newId = (): string => {
    const taken = new Set(profiles().map((p) => p.id));
    for (;;) {
        const id = Math.random().toString(36).slice(2, 8);
        if (/^[a-z0-9]{6}$/.test(id) && !taken.has(id)) return id;
    }
};

export function createProfile(name: string, kids: boolean): Profile | null {
    const list = profiles();
    if (list.length >= MAX_PROFILES) return null;
    const used = new Set(list.map((p) => p.color));
    const color = COLORS.findIndex((_, i) => !used.has(i));
    const profile: Profile = {
        id: newId(),
        name: name.trim().slice(0, 20),
        color: color < 0 ? list.length % COLORS.length : color,
        ...(kids ? { kids: true } : {}),
    };
    saveProfiles([...list, profile]);
    return profile;
}

export function renameProfile(id: string, name: string): void {
    const clean = name.trim().slice(0, 20);
    if (!clean) return;
    saveProfiles(profiles().map((p) => (p.id === id ? { ...p, name: clean } : p)));
}

export function setProfileKids(id: string, kids: boolean): void {
    saveProfiles(
        profiles().map((p) => {
            if (p.id !== id) return p;
            const { kids: _k, ...rest } = p;
            return kids ? { ...rest, kids: true } : rest;
        })
    );
}

/** Borra un perfil (no el principal) y su documento del panel. */
export async function deleteProfile(id: string): Promise<void> {
    if (!id) return;
    if (activeProfileId() === id) write(activeKey(), null);
    if (read(autoKey()) === id) write(autoKey(), null);
    saveProfiles(profiles().filter((p) => p.id !== id));
    const token = getFamilyToken();
    if (token)
        await fetch(withAppId(familyApi(`api/sync?p=${id}`)), {
            method: 'DELETE',
            headers: { authorization: `Bearer ${token}` },
        }).catch(() => undefined);
}

// ---------------------------------------------------------------- modo peques de antes

const kidsDoneKey = () => `zenit.profiles.kidsdone:${user()}`;

/**
 * ¿Este aparato tenía encendido el modo peques de antes (sin perfiles)?
 * Con un perfil de peques activo la marca la ha puesto applyKidsFlag(): eso no
 * es el modo de antes (hasta el 22-12-2026 se confundían, y al reabrir la app
 * el aparato se quedaba en «entrar siempre como» el perfil de peques).
 */
export function oldKidsModeOn(): boolean {
    return read(kidsKey()) === '1' && read(kidsDoneKey()) === null && !activeProfile().kids;
}

/**
 * El modo peques de antes pasa a ser un perfil «Peques» (el mismo en todos los
 * aparatos que lo tenían) y este aparato entra siempre con él, para que los
 * niños no vean de repente todo lo demás. Devuelve su id.
 */
export function migrateOldKidsMode(): string {
    write(kidsDoneKey(), '1');
    const list = profiles();
    let kids = list.find((p) => p.kids);
    if (!kids) {
        const used = new Set(list.map((p) => p.color));
        kids = { id: 'peques', name: 'Peques', color: Math.max(0, COLORS.findIndex((_, i) => !used.has(i))), kids: true };
        saveProfiles([...list.slice(0, MAX_PROFILES - 1), kids]);
    }
    write(autoKey(), kids.id);
    write(autoSureKey(), '1');
    return kids.id;
}

// ---------------------------------------------------------------- en este aparato

/** Pone el perfil activo de este aparato (sin tocar los datos). */
export function setActiveProfile(id: string): void {
    write(activeKey(), id || null);
    applyKidsFlag();
    notify('zenit-profiles-changed');
}

/** Perfil con el que se entra sin preguntar en este aparato (null = preguntar). */
export function autoProfile(): string | null {
    const id = read(autoKey());
    if (id === null) return null;
    return profiles().some((p) => p.id === id) ? id : null;
}

export function setAutoProfile(id: string | null): void {
    write(autoKey(), id);
    write(autoSureKey(), '1');
    notify('zenit-profiles-changed');
}

/** Al abrir la app: ¿hay que preguntar quién está viendo? */
export const needsPicker = (): boolean => hasProfiles() && autoProfile() === null;

/**
 * Aparatos que pudieron quedarse en «entrar siempre como» el perfil de peques
 * sin que nadie lo eligiera (el fallo de oldKidsModeOn). No se distinguen de los
 * que lo eligieron, así que se vuelve a preguntar al abrir hasta que alguien
 * entre con otro perfil (con el PIN: puede ser la tele de los niños) o elija
 * otra vez qué hacer al abrir.
 */
export function autoDoubtful(): boolean {
    const auto = autoProfile();
    return (
        auto !== null &&
        read(kidsDoneKey()) === '1' &&
        read(autoSureKey()) === null &&
        !!profiles().find((p) => p.id === auto)?.kids
    );
}

/**
 * Con qué perfil se entra al abrir la app: pregunta «¿Quién está viendo?» si
 * hace falta. `pin` pide el PIN para salir del perfil de peques.
 */
export async function profileAtStart(pin: () => Promise<boolean>, where: string): Promise<string> {
    if (needsPicker()) return pickProfile();
    const auto = autoProfile();
    if (auto === null) return activeProfileId();
    if (!autoDoubtful()) return auto;
    const id = await pickProfile({
        hint: `Para entrar siempre con el mismo perfil, sin preguntar: ${where} → Al abrir la app…`,
    });
    if (profiles().find((p) => p.id === id)?.kids) return id;
    if (!(await pin())) return auto;
    setAutoProfile(null);
    return id;
}

// ---------------------------------------------------------------- aviso de la novedad

const introKey = () => `zenit.profiles.intro:${user()}`;

/**
 * Tras actualizar, una vez en cada aparato: si la cuenta aún no tiene perfiles,
 * se ofrece crearlos (aviso «Novedad: perfiles»).
 */
export const introPending = (): boolean => !hasProfiles() && read(introKey()) === null;

export function markIntroDone(): void {
    write(introKey(), '1');
}

export const INTRO_TITLE = '👥 Novedad: perfiles';
export const INTRO_TEXT =
    'Ahora cada persona puede tener su perfil, con sus favoritos, «Seguir viendo» e historial (hasta 5 por cuenta). ' +
    'Al abrir la app se elige quién está viendo. También puedes crear un perfil de peques.';

/** Espera a que no haya otra ventana abierta (novedades, actualizar…), como mucho 2 min. */
export async function whenQuiet(selector: string): Promise<boolean> {
    for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if (i >= 2 && !document.querySelector(selector)) return true;
    }
    return false;
}

// ---------------------------------------------------------------- documento principal

interface AccountDoc {
    v: 1;
    favorites: Record<string, unknown>;
    positions: Record<string, unknown>;
    history: unknown[];
    org?: { at?: number };
    profiles?: Profiles;
    [key: string]: unknown;
}

async function request(method: 'GET' | 'POST', body?: unknown) {
    const token = getFamilyToken();
    if (!token) throw new Error('Sin sesión');
    const res = await fetch(withAppId(familyApi('api/sync')), {
        method,
        cache: 'no-store',
        headers: {
            authorization: `Bearer ${token}`,
            ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as { rev?: number; blob?: string; error?: string };
    return { status: res.status, data };
}

/** Baja la lista de perfiles del panel (al abrir la app, antes de preguntar). */
export async function fetchProfiles(): Promise<void> {
    const remote = await request('GET');
    if (remote.status !== 200) throw new Error(remote.data.error || `Error ${remote.status}`);
    const doc = await familyOpen<AccountDoc>(remote.data.blob);
    applyRemoteProfiles(doc?.profiles);
}

/**
 * Con un perfil que no es el principal: lleva la lista de perfiles y
 * Organizar al documento principal (y trae lo de otros aparatos), sin tocar
 * los favoritos ni el historial del perfil principal.
 */
export async function syncAccount<O extends { at?: number }>(
    org: O | undefined,
    applyOrg: (org: O) => void | Promise<void>
): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const remote = await request('GET');
        if (remote.status !== 200) throw new Error(remote.data.error || `Error ${remote.status}`);
        const doc: AccountDoc = (await familyOpen<AccountDoc>(remote.data.blob)) ?? {
            v: 1,
            favorites: {},
            positions: {},
            history: [],
        };
        applyRemoteProfiles(doc.profiles);
        const mine = localProfiles();
        const remoteOrg = doc.org as O | undefined;
        if (remoteOrg && (remoteOrg.at ?? 0) > (org?.at ?? 0)) await applyOrg(remoteOrg);
        const orgNewer = !!org && (org.at ?? 0) > (remoteOrg?.at ?? 0);
        const listNewer = !!mine && (mine.at ?? 0) > (doc.profiles?.at ?? 0);
        if (!orgNewer && !listNewer) return;
        if (orgNewer) doc.org = org;
        if (listNewer) doc.profiles = mine;
        const sent = await request('POST', { base: remote.data.rev ?? 0, blob: await familySeal(doc) });
        if (sent.status === 200) return;
        if (sent.status !== 409) throw new Error(sent.data.error || `Error ${sent.status}`);
    }
}

// ---------------------------------------------------------------- «¿Quién está viendo?»

const STYLE = `
.zenit-who{position:fixed;top:0;right:0;bottom:0;left:0;z-index:10050;background:#0d0f16;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4vh;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#eee}
.zenit-who h1{margin:0;font-size:clamp(24px,4.2vw,52px);font-weight:600}
.zenit-who .zw-row{display:flex;gap:3vw;flex-wrap:wrap;justify-content:center;max-width:94vw}
.zenit-who button{background:none;border:0;color:#ccc;display:flex;flex-direction:column;align-items:center;gap:12px;cursor:pointer;padding:8px;border-radius:14px;font:inherit;outline:none}
.zenit-who .zw-face{width:clamp(84px,11vw,150px);height:clamp(84px,11vw,150px);border-radius:16px;display:flex;align-items:center;justify-content:center;font-size:clamp(38px,5vw,68px);font-weight:700;color:#14121c;border:4px solid transparent;transition:transform .12s}
.zenit-who .zw-name{font-size:clamp(15px,1.7vw,24px);max-width:12em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.zenit-who button:focus .zw-face,.zenit-who button:hover .zw-face{border-color:#fff;transform:scale(1.07)}
.zenit-who button:focus .zw-name,.zenit-who button:hover .zw-name{color:#fff}
.zenit-who .zw-hint{opacity:.6;font-size:clamp(13px,1.4vw,18px);margin:0;text-align:center;padding:0 16px}
`;

export function profileInitial(p: Profile): string {
    return p.kids ? '👶' : (p.name.trim()[0] ?? '?').toUpperCase();
}

/**
 * Pantalla «¿Quién está viendo?». Se maneja con el mando (flechas y OK), el
 * teclado o el ratón. Devuelve el id elegido.
 */
export function pickProfile(opts: { hint?: string } = {}): Promise<string> {
    if (!document.getElementById('zenit-who-style')) {
        const style = document.createElement('style');
        style.id = 'zenit-who-style';
        style.textContent = STYLE;
        document.head.append(style);
    }
    document.querySelector('.zenit-who')?.remove();
    return new Promise((resolve) => {
        const box = document.createElement('div');
        box.className = 'zenit-who';
        box.setAttribute('data-tv-modal', '');
        box.setAttribute('role', 'dialog');
        const title = document.createElement('h1');
        title.textContent = '¿Quién está viendo?';
        const row = document.createElement('div');
        row.className = 'zw-row';
        const list = profiles();
        const current = activeProfileId();
        const buttons = list.map((p) => {
            const b = document.createElement('button');
            b.type = 'button';
            const face = document.createElement('span');
            face.className = 'zw-face';
            face.style.background = COLORS[p.color % COLORS.length] ?? COLORS[0];
            face.textContent = profileInitial(p);
            const name = document.createElement('span');
            name.className = 'zw-name';
            name.textContent = p.name;
            b.append(face, name);
            b.addEventListener('click', () => done(p.id));
            row.append(b);
            return b;
        });
        box.append(title, row);
        if (opts.hint) {
            const hint = document.createElement('p');
            hint.className = 'zw-hint';
            hint.textContent = opts.hint;
            box.append(hint);
        }
        const onKey = (event: KeyboardEvent) => {
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const move = (d: number) => {
                event.preventDefault();
                buttons[(Math.max(i, 0) + d + buttons.length) % buttons.length]?.focus();
            };
            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(1);
            else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(-1);
            else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                (i >= 0 ? buttons[i] : buttons[0])?.click();
            } else if (
                event.key === 'Escape' ||
                event.key === 'Backspace' ||
                event.key === 'BrowserBack' ||
                event.keyCode === 461 ||
                event.keyCode === 10009
            )
                event.preventDefault(); // hay que elegir uno
            else return;
            event.stopImmediatePropagation();
        };
        const done = (id: string) => {
            document.removeEventListener('keydown', onKey, true);
            box.remove();
            resolve(id);
        };
        document.addEventListener('keydown', onKey, true);
        document.body.append(box);
        (buttons[Math.max(0, list.findIndex((p) => p.id === current))] ?? buttons[0])?.focus();
    });
}
