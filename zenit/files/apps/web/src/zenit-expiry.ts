/**
 * Zenit Play: cuándo caduca la línea del proveedor.
 *
 * La fecha la da el propio proveedor (user_info.exp_date de player_api.php),
 * que la app pide desde el aparato al entrar. Se guarda aquí para:
 * - avisar 3 días antes (una vez al día, al abrir la app),
 * - enseñarla en Ajustes,
 * - mandarla CIFRADA al panel, para que el administrador vea en su lista
 *   cuándo caduca cada uno (Cloudflare solo ve texto ilegible).
 * En la misma respuesta va en cuántos aparatos deja ver a la vez
 * (max_connections): lo usa zenit-watching.ts.
 */
import { familySeal } from './family-crypto';
import { familyApi } from './family-config';

const DAY = 86_400_000;
export const WARN_DAYS = 3;

interface Stored {
    /** ms; 0 = sin fecha de caducidad. */
    exp: number;
    /** "Active", "Expired"… tal como lo dice el proveedor. */
    status: string;
    at: number;
    /** Aparatos a la vez que permite la cuenta; 0 = no se sabe o sin límite. */
    max?: number;
}

const user = () => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const key = (name: string) => `zenit.${name}:${user()}`;
const readJson = <T>(k: string): T | null => {
    try {
        return JSON.parse(localStorage.getItem(k) || 'null') as T | null;
    } catch {
        return null;
    }
};
const write = (k: string, v: unknown) => {
    try {
        localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
    } catch {
        /* sin espacio */
    }
};

/** Lo que dice el proveedor de la cuenta (user_info). */
export function noteExpiry(
    info: { exp_date?: unknown; status?: unknown; max_connections?: unknown } | null | undefined
): void {
    if (!info) return;
    const raw = Number(info.exp_date);
    const exp = Number.isFinite(raw) && raw > 0 ? raw * 1000 : 0;
    const max = Math.max(0, Math.floor(Number(info.max_connections)) || 0);
    write(key('expiry'), { exp, status: String(info.status ?? ''), at: Date.now(), max } satisfies Stored);
}

/** En cuántos aparatos a la vez deja ver la cuenta; 0 = no se sabe o sin límite. */
export function maxConnections(): number {
    return expiry()?.max ?? 0;
}

export function expiry(): Stored | null {
    return readJson<Stored>(key('expiry'));
}

const fmt = (ms: number) =>
    new Date(ms).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });

/** Para Ajustes: "Caduca el 14 de enero de 2027" o "Sin fecha de caducidad". */
export function expiryText(): string {
    const e = expiry();
    if (!e) return 'Aún no se sabe';
    if (!e.exp) return 'Sin fecha de caducidad';
    return `${e.exp < Date.now() ? 'Caducó' : 'Caduca'} el ${fmt(e.exp)}`;
}

/** Días que faltan (redondeando hacia arriba); null si no caduca. */
export function daysLeft(now = Date.now()): number | null {
    const e = expiry();
    if (!e?.exp) return null;
    return Math.ceil((e.exp - now) / DAY);
}

/**
 * Aviso para hoy (una vez al día) si caduca en 3 días o menos, o ya ha
 * caducado. Devuelve el texto, o null si no hay que avisar.
 */
export function expiryWarning(now = Date.now()): string | null {
    const e = expiry();
    if (!e?.exp) return null;
    const left = e.exp - now;
    if (left > WARN_DAYS * DAY) return null;
    const today = new Date(now).toISOString().slice(0, 10);
    if (readJson<string>(key('expiry.warned')) === today) return null;
    write(key('expiry.warned'), JSON.stringify(today));
    if (left <= 0) return `Tu lista caducó el ${fmt(e.exp)}. Habla con quien te dio la cuenta para renovarla.`;
    const days = Math.ceil(left / DAY);
    const when = days <= 1 ? 'mañana' : `dentro de ${days} días`;
    const sameDay = new Date(e.exp).toDateString() === new Date(now).toDateString();
    return `Tu lista caduca ${sameDay ? 'hoy' : when} (${fmt(e.exp)}). Habla con quien te dio la cuenta para renovarla.`;
}

/**
 * Manda la fecha cifrada al panel, solo si ha cambiado desde la última vez
 * (así no gasta escrituras).
 */
export async function reportExpiry(token: string | null): Promise<void> {
    const e = expiry();
    if (!e || !token) return;
    const mark = `${e.exp}|${e.status}`;
    if (readJson<string>(key('expiry.sent')) === mark) return;
    const expEnc = await familySeal({ exp: e.exp, status: e.status });
    const res = await fetch(familyApi('api/account-info'), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ expEnc }),
    });
    if (res.ok) write(key('expiry.sent'), JSON.stringify(mark));
}

/** Aviso en Mac y Windows (en la tele es un diálogo con el mando). */
export function expiryBanner(text: string): void {
    document.getElementById('zenit-expiry-banner')?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-expiry-banner';
    box.setAttribute('role', 'alert');
    box.style.cssText =
        'position:fixed;top:20px;left:50%;transform:translateX(-50%);z-index:100000;max-width:560px;' +
        'display:flex;gap:16px;align-items:center;padding:14px 18px;border-radius:14px;' +
        'background:#1b1530;color:#fff;border:1px solid #f5c451;box-shadow:0 10px 30px rgba(0,0,0,.45);' +
        'font:500 14px/1.45 system-ui,sans-serif';
    const p = document.createElement('span');
    p.textContent = `⏳ ${text}`;
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.textContent = 'Entendido';
    ok.style.cssText =
        'flex:none;border:0;border-radius:999px;padding:7px 16px;background:#f5c451;color:#1b1530;font:600 14px system-ui;cursor:pointer';
    ok.addEventListener('click', () => box.remove());
    box.append(p, ok);
    document.body.appendChild(box);
}
