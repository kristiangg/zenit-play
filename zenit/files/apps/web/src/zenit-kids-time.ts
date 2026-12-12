/**
 * Zenit Play: tiempo límite en el modo peques (tele, Mac y Windows).
 *
 * El límite (minutos al día) se elige en Organizar y vale para todos los
 * aparatos del usuario (va con «Organizar», sincronizado). El tiempo se cuenta
 * en cada aparato mientras la app está a la vista en modo peques. Al llegar al
 * límite se para lo que se ve y hace falta el PIN para seguir.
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
    /** Hasta dónde se ha dejado seguir hoy con el PIN (0 = solo el límite; Infinity = sin límite hoy). */
    allow: number;
}

const user = (): string => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const key = () => `zenit.kids.time:${user()}`;
const today = () => new Date().toDateString();

function read(): Usage {
    try {
        const u = JSON.parse(localStorage.getItem(key()) || 'null') as
            | (Omit<Usage, 'allow'> & { allow: number | null })
            | null;
        if (u && u.day === today()) return { day: u.day, ms: u.ms || 0, allow: u.allow === null ? Infinity : u.allow || 0 };
    } catch {
        /* nada */
    }
    return { day: today(), ms: 0, allow: 0 };
}

function write(u: Usage): void {
    try {
        localStorage.setItem(key(), JSON.stringify({ ...u, allow: u.allow === Infinity ? null : u.allow }));
    } catch {
        /* sin espacio */
    }
}

const allowed = (u: Usage, limit: number) => Math.max(limit * 60000, u.allow);

/** Minutos que quedan hoy (o null si no hay límite). */
export function kidsMinutesLeft(limit: number): number | null {
    if (!limit) return null;
    const u = read();
    if (u.allow === Infinity) return null;
    return Math.max(0, Math.ceil((allowed(u, limit) - u.ms) / 60000));
}

/** Más tiempo hoy (con el PIN): `ms` desde ahora, o Infinity = sin límite el resto del día. */
export function grantKidsTime(ms: number): void {
    const u = read();
    u.allow = ms === Infinity ? Infinity : u.ms + ms;
    write(u);
}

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
        const left = allowed(u, limit) - u.ms;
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
