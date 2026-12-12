/**
 * Zenit Play: tiempo límite en el modo peques (tele, Mac y Windows).
 *
 * El límite (minutos al día) se elige en Organizar y vale para todos los
 * aparatos del usuario (va con «Organizar», sincronizado). El tiempo se cuenta
 * mientras la app está a la vista en modo peques y se suma entre todos los
 * aparatos de la cuenta (con la sincronización). Al llegar al límite se para lo
 * que se ve y hace falta el PIN para seguir; el permiso del PIN vale en todos.
 */
export const KIDS_LIMITS = [0, 30, 60, 90, 120, 180];

export function limitText(minutes: number): string {
    if (!minutes) return 'Sin límite';
    if (minutes < 60) return `${minutes} min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
}

interface Usage {
    day: string;
    /** Tiempo usado hoy en este aparato. */
    ms: number;
    /** Tiempo usado hoy en los demás aparatos de la cuenta (llega con la sincronización). */
    others: Record<string, number>;
    /** Hasta dónde se ha dejado seguir hoy con el PIN (0 = solo el límite; Infinity = sin límite hoy). */
    allow: number;
    /** Cuándo se dio ese permiso (gana el más reciente entre aparatos). */
    allowAt: number;
}

/** Lo que va en la sincronización: el tiempo de hoy de cada aparato y el permiso del PIN. */
export interface KidsShared {
    day: string;
    used: Record<string, number>;
    /** null = sin límite el resto del día. */
    allow: number | null;
    allowAt: number;
}

const user = (): string => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const key = () => `zenit.kids.time:${user()}`;
/** Día local, p. ej. «2026-12-12». */
const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Identificador de este aparato (al azar, solo para sumar tiempos). */
export function deviceId(): string {
    try {
        let id = localStorage.getItem('zenit.device');
        if (!id) {
            id =
                Math.random().toString(36).slice(2, 10) +
                Date.now().toString(36).slice(-4);
            localStorage.setItem('zenit.device', id);
        }
        return id;
    } catch {
        return 'aparato';
    }
}

function read(): Usage {
    try {
        const u = JSON.parse(localStorage.getItem(key()) || 'null') as
            (Omit<Usage, 'allow'> & { allow: number | null }) | null;
        if (u && u.day === today())
            return {
                day: u.day,
                ms: u.ms || 0,
                others:
                    u.others && typeof u.others === 'object' ? u.others : {},
                allow: u.allow === null ? Infinity : u.allow || 0,
                allowAt: u.allowAt || 0,
            };
    } catch {
        /* nada */
    }
    return { day: today(), ms: 0, others: {}, allow: 0, allowAt: 0 };
}

function write(u: Usage): void {
    try {
        localStorage.setItem(
            key(),
            JSON.stringify({
                ...u,
                allow: u.allow === Infinity ? null : u.allow,
            })
        );
    } catch {
        /* sin espacio */
    }
}

/** Tiempo de hoy sumando todos los aparatos. */
const total = (u: Usage) =>
    u.ms + Object.values(u.others).reduce((a, b) => a + (b || 0), 0);
const allowed = (u: Usage, limit: number) => Math.max(limit * 60000, u.allow);

/** Minutos que quedan hoy (o null si no hay límite). */
export function kidsMinutesLeft(limit: number): number | null {
    if (!limit) return null;
    const u = read();
    if (u.allow === Infinity) return null;
    return Math.max(0, Math.ceil((allowed(u, limit) - total(u)) / 60000));
}

/** Más tiempo hoy (con el PIN): `ms` desde ahora, o Infinity = sin límite el resto del día. Vale en todos los aparatos. */
export function grantKidsTime(ms: number): void {
    const u = read();
    u.allow = ms === Infinity ? Infinity : total(u) + ms;
    u.allowAt = Date.now();
    write(u);
    window.dispatchEvent(new Event('zenit-kids-changed'));
}

// ---------------------------------------------------------------- sincronización

/** Para el documento sincronizado: solo si hoy se ha usado o se ha dado permiso. */
export function localKids(): KidsShared | undefined {
    const u = read();
    if (!u.ms && !u.allowAt && !Object.keys(u.others).length) return undefined;
    const used: Record<string, number> = { ...u.others };
    // Redondeado al minuto: así no cambia el documento a cada momento.
    used[deviceId()] = Math.floor(u.ms / 60000) * 60000;
    return {
        day: u.day,
        used,
        allow: u.allow === Infinity ? null : u.allow,
        allowAt: u.allowAt,
    };
}

export function mergeKids(
    a: KidsShared | undefined,
    b: KidsShared | undefined
): KidsShared | undefined {
    if (!a?.day) return b?.day ? b : undefined;
    if (!b?.day || a.day !== b.day) return !b?.day || a.day > b.day ? a : b;
    const used: Record<string, number> = { ...a.used };
    for (const [id, ms] of Object.entries(b.used ?? {}))
        used[id] = Math.max(used[id] ?? 0, ms || 0);
    const grant = (b.allowAt ?? 0) > (a.allowAt ?? 0) ? b : a;
    return {
        day: a.day,
        used,
        allow: grant.allow,
        allowAt: grant.allowAt ?? 0,
    };
}

/** Lo que llega de otros aparatos (solo si es de hoy). */
export function applyRemoteKids(remote: KidsShared | undefined): void {
    if (!remote || remote.day !== today()) return;
    const u = read();
    const me = deviceId();
    let changed = false;
    for (const [id, ms] of Object.entries(remote.used ?? {})) {
        if (id === me) {
            if ((ms || 0) > u.ms) {
                u.ms = ms;
                changed = true;
            }
        } else if ((ms || 0) > (u.others[id] ?? 0)) {
            u.others[id] = ms;
            changed = true;
        }
    }
    if ((remote.allowAt ?? 0) > u.allowAt) {
        u.allow = remote.allow === null ? Infinity : remote.allow || 0;
        u.allowAt = remote.allowAt;
        changed = true;
    }
    if (changed) write(u);
}

export const kidsPrint = (k: KidsShared | undefined): string =>
    k
        ? `${k.day}:${Object.entries(k.used)
              .map(([id, ms]) => `${id}=${ms}`)
              .sort()
              .join(',')}:${k.allowAt}`
        : '';

export interface KidsTimer {
    on(): boolean;
    limit(): number;
    /** Se acabó: parar y pedir el PIN. */
    lock(): void;
    /** Aviso: quedan pocos minutos. */
    warn(text: string): void;
}

/** Cuenta el tiempo cada 20 s (solo con la app a la vista y en modo peques). */
export function installKidsTimer(t: KidsTimer): void {
    let last = Date.now();
    let warned = '';
    setInterval(() => {
        const now = Date.now();
        const step = Math.min(now - last, 60_000);
        last = now;
        const limit = t.limit();
        if (!t.on() || !limit || document.visibilityState !== 'visible') return;
        const u = read();
        u.ms += step;
        write(u);
        if (u.allow === Infinity) return;
        const left = allowed(u, limit) - total(u);
        if (left <= 0) {
            t.lock();
            return;
        }
        const mark = `${u.day}:${allowed(u, limit)}`;
        if (left <= 5 * 60000 && warned !== mark) {
            warned = mark;
            t.warn(`Quedan ${Math.ceil(left / 60000)} minutos por hoy.`);
        }
    }, 20_000);
}
