/**
 * Zenit Play: avisos del administrador (tele, Mac y Windows).
 *
 * El administrador los escribe en el panel (cifrados en su navegador). La app
 * los pide al abrir y cada 30 minutos, y enseña los que aún no has visto hasta
 * que pulses «Entendido». Si caduca con el aviso en pantalla, se quita solo.
 */
import { familyApi } from './family-config';
import { familyOpen } from './family-crypto';
import { getFamilyToken } from './family-gate';
import { withAppId } from './zenit-app-id';
import { appNow } from './zenit-now';

export interface Notice {
    id: string;
    text: string;
    at: string;
    /** Cuándo deja de salir (null = sin fecha). */
    until: string | null;
}

const user = (): string => {
    try {
        return localStorage.getItem('family.user') ?? '';
    } catch {
        return '';
    }
};
const seenKey = () => `zenit.notices.seen:${user()}`;

function seen(): string[] {
    try {
        const v = JSON.parse(localStorage.getItem(seenKey()) || '[]');
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
}

export function markNoticeSeen(id: string): void {
    try {
        localStorage.setItem(seenKey(), JSON.stringify([...seen().filter((x) => x !== id), id].slice(-100)));
    } catch {
        /* sin espacio */
    }
}

/** Avisos para ti que aún no has visto (el más antiguo primero). */
export async function pendingNotices(): Promise<Notice[]> {
    const token = getFamilyToken();
    if (!token) return [];
    const res = await fetch(withAppId(familyApi('api/notices')), {
        cache: 'no-store',
        headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [];
    const body = (await res.json().catch(() => ({}))) as {
        notices?: { id: string; textEnc: string; at: string; until?: string | null }[];
    };
    const done = new Set(seen());
    const out: Notice[] = [];
    for (const n of body.notices ?? []) {
        if (!n?.id || done.has(n.id)) continue;
        const text = (await familyOpen<{ t?: string }>(n.textEnc))?.t;
        if (text) out.push({ id: n.id, text, at: n.at, until: n.until ?? null });
    }
    return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/**
 * Pide los avisos al abrir, cada 30 min y al volver a la app. `show` enseña uno,
 * llama a `done` al cerrarlo y devuelve cómo quitarlo de la pantalla.
 */
export function installNotices(show: (n: Notice, done: () => void) => () => void): void {
    let showing = false;
    const check = async () => {
        if (showing) return;
        const list = await pendingNotices().catch(() => []);
        const next = list[0];
        if (!next) return;
        showing = true;
        let timer: ReturnType<typeof setInterval> | undefined;
        const remove = show(next, () => {
            clearInterval(timer);
            markNoticeSeen(next.id);
            showing = false;
            // Si hay más, el siguiente.
            setTimeout(() => void check(), 800);
        });
        const until = Date.parse(next.until ?? '');
        // Cada minuto (y no un solo temporizador): vale aunque la tele se duerma.
        if (until) timer = setInterval(() => appNow() >= until && remove(), 60 * 1000);
    };
    setTimeout(() => void check(), 8000);
    setInterval(() => void check(), 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void check();
    });
}
