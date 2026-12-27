/**
 * Zenit Play: descargas de películas y episodios en Android TV.
 *
 * La descarga la hace la app Android (ZenitDownloads.java) en la tele, un pen
 * o una tarjeta. Aquí están el botón "Descargar" (elegir dónde guardarlo),
 * el estado que pinta la pantalla "Descargas" y la reproducción del fichero.
 */
import { ZENIT_DOWNLOADS } from '@iptvnator/shared/interfaces';
import { isAndroidShell, shellPost } from './android-shell';

export interface DownloadItem {
    id: string;
    title: string;
    status: 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'missing';
    done: number;
    total: number;
    error?: string | null;
    meta?: string | null;
    added: number;
    place: 'tele' | 'externo';
}

export interface DownloadVolume {
    index: number;
    label: string;
    removable: boolean;
    free: number;
    total: number;
}

interface DownloadsState {
    items: DownloadItem[];
    volumes: DownloadVolume[];
}

interface MediaLike {
    id: string;
    kind: string;
    title: string;
    season?: number;
    episode?: number;
    seriesTitle?: string;
}

let state: DownloadsState = { items: [], volumes: [] };
const listeners = new Set<(s: DownloadsState) => void>();

function send(op: string, data: Record<string, unknown> = {}): void {
    shellPost('zenitDownloads', op, data);
}

export function downloadsState(): DownloadsState {
    return state;
}

export function subscribe(listener: (s: DownloadsState) => void): () => void {
    listeners.add(listener);
    listener(state);
    return () => listeners.delete(listener);
}

/** ¿Está ya descargado y en su sitio este título? */
export function isDownloaded(id: string | undefined): boolean {
    return !!id && state.items.some((i) => i.id === id && i.status === 'done');
}

export function gb(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    return bytes >= 1e9
        ? `${(bytes / 1e9).toFixed(1).replace('.', ',')} GB`
        : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

function displayTitle(item: MediaLike): string {
    if (item.kind === 'episode' && item.season !== undefined)
        return `${item.seriesTitle ? `${item.seriesTitle} · ` : ''}T${item.season} E${item.episode ?? 1} · ${item.title}`;
    return item.title;
}

// ---------------------------------------------------------------- diálogo

/** Ventana de la tele. `onClose` se llama una vez, se cierre como se cierre. */
export function dialog(title: string, onClose?: () => void): {
    body: HTMLElement;
    close: () => void;
} {
    const previous = document.activeElement as HTMLElement | null;
    const backdrop = document.createElement('div');
    backdrop.className = 'tv-dialog-backdrop zenit-catchup-backdrop';
    const box = document.createElement('div');
    box.className = 'tv-dialog zenit-catchup zenit-download-dialog';
    box.setAttribute('data-tv-modal', '');
    box.setAttribute('role', 'dialog');
    const header = document.createElement('div');
    header.className = 'tv-dialog-header';
    const h = document.createElement('h2');
    h.textContent = title;
    const closeButton = document.createElement('button');
    closeButton.textContent = 'Cerrar';
    header.append(h, closeButton);
    const body = document.createElement('div');
    body.className = 'zenit-catchup-list';
    box.append(header, body);
    backdrop.append(box);
    document.body.append(backdrop);
    const onKey = (event: KeyboardEvent) => {
        const back =
            event.keyCode === 461 ||
            event.keyCode === 10009 ||
            event.key === 'Escape' ||
            event.key === 'BrowserBack';
        if (!back) return;
        // Con varias ventanas abiertas, Atrás cierra solo la de encima.
        if (!isTop()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
    };
    const isTop = () => {
        const all = document.querySelectorAll('.tv-dialog-backdrop');
        return all[all.length - 1] === backdrop;
    };
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        // Si lo que tenía el foco ya no está (otra ventana cerrada), el foco va
        // a la ventana que quede abierta; si no, el mando se quedaba sin foco.
        if (previous?.isConnected) previous.focus?.();
        else {
            const left = document.querySelectorAll('.tv-dialog-backdrop');
            const top = left[left.length - 1];
            (top?.querySelector('.zenit-catchup-list button, button') as HTMLElement | null)?.focus();
        }
        onClose?.();
    };
    document.addEventListener('keydown', onKey, true);
    closeButton.addEventListener('click', close);
    closeButton.focus();
    return { body, close };
}

export function line(text: string, cls = 'muted'): HTMLElement {
    const p = document.createElement('p');
    p.className = cls;
    p.textContent = text;
    return p;
}

export function button(text: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = 'zenit-catchup-item';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
}

/** Botón "Descargar": elegir dónde guardarlo y empezar. */
export async function requestDownload(item: MediaLike): Promise<void> {
    const name = displayTitle(item);
    const existing = state.items.find((i) => i.id === item.id);
    const { body, close } = dialog(`Descargar · ${name}`);
    if (existing && existing.status !== 'missing') {
        body.append(
            line(
                existing.status === 'done'
                    ? 'Ya está descargado. Lo tienes en «Descargas».'
                    : 'Ya está en «Descargas».'
            )
        );
        body.append(button('Cerrar', close));
        body.querySelector<HTMLElement>('button')?.focus();
        return;
    }
    body.append(line('Preparando…'));
    send('list');
    const resolve = (
        window as unknown as {
            __zenitTv?: { resolve(item: MediaLike): Promise<{ url: string } | undefined> };
        }
    ).__zenitTv?.resolve;
    let url = '';
    try {
        url = (await resolve?.(item))?.url ?? '';
    } catch {
        url = '';
    }
    await new Promise((r) => setTimeout(r, 300)); // que lleguen los almacenamientos
    body.replaceChildren();
    if (!/^https?:\/\//i.test(url)) {
        body.append(line('No se ha podido preparar la descarga. Inténtalo otra vez.'));
        return;
    }
    let ext = 'mkv';
    try {
        ext = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)?.[1] ?? 'mkv';
    } catch {
        /* nada */
    }
    body.append(line('¿Dónde lo guardo?'));
    const volumes = state.volumes.length
        ? state.volumes
        : [{ index: 0, label: 'Memoria de la tele', removable: false, free: 0, total: 0 }];
    let first: HTMLElement | null = null;
    for (const v of volumes) {
        const icon = v.removable ? '💾' : '📺';
        const b = button(
            `${icon} ${v.label}${v.free ? ` · ${gb(v.free)} libres` : ''}`,
            () => {
                send('start', {
                    id: item.id,
                    url,
                    title: name,
                    meta: JSON.stringify(item),
                    volume: v.index,
                    ext,
                });
                body.replaceChildren(
                    line('Descarga en marcha. La tienes en «Descargas».', ''),
                    button('Vale', close)
                );
                body.querySelector<HTMLElement>('button')?.focus();
            }
        );
        body.append(b);
        first ??= b;
    }
    if (volumes.length === 1)
        body.append(
            line('¿Tienes un pen o una tarjeta? Conéctalo a la tele y aparecerá aquí.')
        );
    first?.focus();
}

export function pauseDownload(id: string): void {
    send('pause', { id });
}
export function resumeDownload(id: string): void {
    send('resume', { id });
}
export function deleteDownload(id: string): void {
    send('delete', { id });
}

export function installDownloads(): void {
    if (!isAndroidShell()) return;
    const w = window as unknown as {
        __zenitDownloadsEvent?: (s: DownloadsState) => void;
        __zenitDownloads?: unknown;
    };
    let checked = false;
    w.__zenitDownloadsEvent = (next) => {
        // Quitado de la app: lo que estuviera a medias se para, porque ya no
        // hay dónde verlo ni pararlo. Lo ya descargado no se borra.
        if (!ZENIT_DOWNLOADS && !checked) {
            checked = true;
            (next?.items ?? [])
                .filter((i) => i.status === 'downloading' || i.status === 'queued')
                .forEach((i) => pauseDownload(i.id));
        }
        state = {
            items: (Array.isArray(next?.items) ? next.items : []).filter(
                (i) => ZENIT_DOWNLOADS || i.status === 'done'
            ),
            volumes: Array.isArray(next?.volumes) ? next.volumes : [],
        };
        listeners.forEach((l) => l(state));
    };
    if (ZENIT_DOWNLOADS) w.__zenitDownloads = {
        request: (item: MediaLike) => void requestDownload(item),
        subscribe,
        pause: pauseDownload,
        resume: resumeDownload,
        remove: deleteDownload,
        gb,
    };
    send('list');
}
