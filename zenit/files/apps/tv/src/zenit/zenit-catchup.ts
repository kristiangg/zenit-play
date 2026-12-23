/**
 * Zenit Play: "Lo emitido" (catch-up) en la interfaz de TV de Android.
 *
 * La interfaz de TV de IPTVnator no tiene catch-up. Aquí se pide al proveedor
 * la programación pasada de un canal (get_simple_data_table, desde el propio
 * aparato) y, al elegir un programa, se abre su grabación (timeshift) en el
 * reproductor nativo de Android, con avance y retroceso.
 */
import { UserDataStorage } from '@iptvnator/tv/data-access';
import type { Source } from '@iptvnator/tv/util';
import { isAndroidShell, runNativePlayer } from './android-shell';
import { providerRequest } from './zenit-webtv';
import { setCatchup } from './zenit-video';

interface Listing {
    title?: string;
    description?: string;
    start?: string;
    start_timestamp?: string | number;
    stop_timestamp?: string | number;
    has_archive?: string | number;
}

interface Programme {
    title: string;
    startText: string;
    start: number;
    stop: number;
}

const MAX_DAYS = 7;

function decode(value: unknown): string {
    const text = typeof value === 'string' ? value : '';
    if (!text) return '';
    try {
        const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
        return new TextDecoder().decode(bytes).trim() || text;
    } catch {
        return text;
    }
}

async function activeSource(): Promise<Source | undefined> {
    const storage = new UserDataStorage();
    try {
        const data = await storage.read();
        return data.sources.find((s) => s.id === data.activeId);
    } finally {
        storage.close();
    }
}

/** Pide una acción de la API Xtream a través del backend local de la app. */
async function xtream(
    source: Source,
    params: Record<string, string>
): Promise<unknown> {
    if (!isAndroidShell()) return providerRequest(source, params);
    const target = await fetch('/api/provider-targets', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: source.url }),
    }).then((r) => r.json());
    if (!target?.targetId) throw new Error('target');
    const q = new URLSearchParams({
        targetId: target.targetId,
        username: source.username ?? '',
        password: source.password ?? '',
        ...params,
    });
    const reply = await fetch(`/api/xtream?${q}`).then((r) => r.json());
    return reply?.payload;
}

async function pastProgrammes(
    source: Source,
    streamId: string
): Promise<Programme[]> {
    const payload = await xtream(source, {
        action: 'get_simple_data_table',
        stream_id: streamId,
    });
    const list: Listing[] = Array.isArray(payload)
        ? payload
        : Array.isArray((payload as { epg_listings?: unknown })?.epg_listings)
          ? (payload as { epg_listings: Listing[] }).epg_listings
          : [];
    const now = Date.now() / 1000;
    const oldest = now - MAX_DAYS * 86400;
    const flagged = list.some((l) => l.has_archive !== undefined);
    return list
        .filter((l) => !flagged || Number(l.has_archive) === 1)
        .map((l) => ({
            title: decode(l.title) || 'Programa',
            startText: String(l.start ?? ''),
            start: Number(l.start_timestamp),
            stop: Number(l.stop_timestamp),
        }))
        .filter(
            (p) =>
                Number.isFinite(p.start) &&
                Number.isFinite(p.stop) &&
                p.start < now &&
                p.start > oldest &&
                /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(p.startText)
        )
        .sort((a, b) => b.start - a.start);
}

/** {servidor}/timeshift/{usuario}/{clave}/{minutos}/{AAAA-MM-DD:HH-MM}/{id}.ts */
function timeshiftUrl(source: Source, streamId: string, p: Programme, offset = 0): string {
    const base = source.url.replace(/\/+$/, '');
    const skip = Math.floor(Math.max(0, offset) / 60);
    const minutes = Math.max(1, Math.round((p.stop - p.start) / 60) - skip);
    // La hora va en la hora del servidor, que es la que trae "start"; se suma
    // el salto en minutos sin cambiar de zona horaria.
    const [d, t] = [p.startText.slice(0, 10), p.startText.slice(11, 16)];
    const at = new Date(`${d}T${t}:00Z`);
    at.setUTCMinutes(at.getUTCMinutes() + skip);
    const iso = at.toISOString();
    const when = `${iso.slice(0, 10)}:${iso.slice(11, 13)}-${iso.slice(14, 16)}`;
    const user = encodeURIComponent(source.username ?? '');
    const pass = encodeURIComponent(source.password ?? '');
    // Samsung y LG: por HLS, que es como su reproductor deja avanzar y retroceder.
    const type = isAndroidShell() ? 'ts' : 'm3u8';
    return `${base}/timeshift/${user}/${pass}/${minutes}/${when}/${streamId}.${type}`;
}

const DAY = new Intl.DateTimeFormat('es-ES', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
});
const TIME = new Intl.DateTimeFormat('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
});

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls?: string,
    text?: string
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}

let openModal: (() => void) | null = null;

function stopPreview(): void {
    document.querySelectorAll('video').forEach((video) => {
        try {
            video.pause();
            video.removeAttribute('src');
            video.querySelectorAll('source').forEach((s) => s.remove());
            video.load();
        } catch {
            /* nada */
        }
    });
}

export async function openCatchup(item: {
    providerId: string;
    title: string;
}): Promise<void> {
    openModal?.();
    const previousFocus = document.activeElement as HTMLElement | null;
    const backdrop = el('div', 'tv-dialog-backdrop zenit-catchup-backdrop');
    const dialog = el('div', 'tv-dialog zenit-catchup');
    dialog.setAttribute('data-tv-modal', '');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Lo emitido');
    const header = el('div', 'tv-dialog-header');
    header.append(el('h2', '', `Lo emitido · ${item.title}`));
    const close = el('button', '', 'Cerrar');
    header.append(close);
    const body = el('div', 'zenit-catchup-list');
    body.append(el('p', 'muted', 'Cargando lo emitido…'));
    dialog.append(header, body);
    backdrop.append(dialog);
    document.body.append(backdrop);
    close.focus();

    const onKey = (event: KeyboardEvent) => {
        const back =
            event.keyCode === 461 ||
            event.keyCode === 10009 ||
            event.key === 'Escape' ||
            event.key === 'BrowserBack';
        if (!back) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        dismiss();
    };
    const dismiss = () => {
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        openModal = null;
        previousFocus?.focus?.();
    };
    openModal = dismiss;
    document.addEventListener('keydown', onKey, true);
    close.addEventListener('click', dismiss);

    try {
        const source = await activeSource();
        if (!source || source.provider !== 'xtream') {
            body.replaceChildren(
                el('p', 'muted', 'Tu lista no permite ver lo emitido.')
            );
            return;
        }
        const programmes = await pastProgrammes(source, item.providerId);
        if (openModal !== dismiss) return;
        if (!programmes.length) {
            body.replaceChildren(
                el(
                    'p',
                    'muted',
                    'Este canal no guarda lo emitido (o tu lista no lo ofrece).'
                )
            );
            return;
        }
        body.replaceChildren();
        let day = '';
        let first: HTMLButtonElement | null = null;
        for (const p of programmes) {
            const date = new Date(p.start * 1000);
            const label = DAY.format(date);
            if (label !== day) {
                day = label;
                body.append(
                    el('h3', 'zenit-catchup-day', label[0].toUpperCase() + label.slice(1))
                );
            }
            const button = el('button', 'zenit-catchup-item');
            button.append(
                el('span', 'zenit-catchup-time', TIME.format(date)),
                el('span', 'zenit-catchup-title', p.title)
            );
            const now = Date.now() / 1000;
            if (p.stop > now)
                button.append(el('span', 'zenit-catchup-live', 'En emisión · desde el principio'));
            button.addEventListener('click', () => {
                dismiss();
                stopPreview();
                // En el reproductor de siempre: ◀▶ avanzan/retroceden, barra,
                // audio, subtítulos y "acabas a las" (pidiendo el trozo nuevo).
                const id = JSON.stringify(['zenit-local', 'catchup', item.providerId, String(p.start)]);
                const zenit = (
                    window as unknown as {
                        __zenitTv?: { playDirect?(item: unknown, url: string): Promise<boolean> };
                    }
                ).__zenitTv;
                if (zenit?.playDirect) {
                    setCatchup({
                        id,
                        duration: Math.max(60, p.stop - p.start),
                        available: () => Date.now() / 1000 - p.start,
                        build: (offset) => timeshiftUrl(source, item.providerId, p, offset),
                    });
                    void zenit.playDirect(
                        {
                            id,
                            sourceId: 'zenit-local',
                            providerId: item.providerId,
                            kind: 'movie',
                            title: `${item.title} · ${p.title}`,
                            raw: {},
                        },
                        timeshiftUrl(source, item.providerId, p)
                    );
                } else
                    void runNativePlayer(timeshiftUrl(source, item.providerId, p), {
                        live: false,
                    });
            });
            body.append(button);
            first ??= button;
        }
        first?.focus();
    } catch {
        if (openModal === dismiss)
            body.replaceChildren(
                el('p', 'muted', 'No se ha podido cargar lo emitido. Inténtalo otra vez.')
            );
    }
}

export function installCatchup(): void {
    (window as unknown as { __zenitCatchup?: unknown }).__zenitCatchup = {
        open: (item: { providerId: string; title: string }) =>
            void openCatchup(item),
    };
}
