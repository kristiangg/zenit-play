/**
 * Zenit Play: descargas en el móvil y la tablet Android.
 *
 * Allí la app abre esta interfaz (la de Mac/Windows) sin Electron, así que
 * IPTVnator escondía el botón «Descargar» y la pantalla «Descargas». Este puente
 * imita los métodos `downloads*` de Electron y los pasa a la app Android
 * (`ZenitDownloads.java`, el mismo que usa la tele) por el puente `TvShell`:
 * ["zenitDownloads", orden, datos]. El estado vuelve en
 * `window.__zenitDownloadsEvent`. Se guarda en la memoria del móvil y, ya
 * descargado, se abre con el reproductor de vídeo del aparato.
 * `libs/services/.../zenit-downloads-bridge.ts` lo usa cuando no hay Electron.
 */

import { ZENIT_DOWNLOADS } from '@iptvnator/shared/interfaces';

type Shell = { postMessage(message: string): void };

interface NativeItem {
    id: string;
    title: string;
    status: 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'missing';
    done: number;
    total: number;
    error?: string | null;
    meta?: string | null;
    added: number;
}

interface WebMeta {
    zenitWeb: 1;
    playlistId: string;
    xtreamId: number;
    contentType: string;
    title: string;
    url: string;
    posterUrl?: string;
    seriesXtreamId?: number;
    seasonNumber?: number;
    episodeNumber?: number;
    episodeIdentityScope?: string;
    catchup?: unknown;
}

interface StartPayload {
    playlistId: string;
    xtreamId: number;
    contentType: string;
    title: string;
    url: string;
    posterUrl?: string;
    seriesXtreamId?: number;
    seasonNumber?: number;
    episodeNumber?: number;
    episodeIdentityScope?: string;
    catchup?: unknown;
}

const FOLDER = 'Memoria del móvil';

function shell(): Shell | null {
    const tv = (window as unknown as { TvShell?: { postMessage?: unknown } }).TvShell;
    return tv && typeof tv.postMessage === 'function' ? (tv as Shell) : null;
}

/** Número fijo para cada descarga (IPTVnator usa números; la app Android, textos). */
function numericId(id: string): number {
    let h = 5381;
    for (let i = 0; i < id.length; i++) h = ((h * 33) ^ id.charCodeAt(i)) >>> 0;
    return (h % 2147483646) + 1;
}

function nativeId(data: { playlistId: string; contentType: string; xtreamId: number }): string {
    return `web|${data.playlistId}|${data.contentType}|${data.xtreamId}`;
}

function parseMeta(item: NativeItem): WebMeta | null {
    try {
        const meta = JSON.parse(item.meta ?? '') as WebMeta;
        return meta && meta.zenitWeb === 1 ? meta : null;
    } catch {
        return null;
    }
}

function filePathOf(id: string): string {
    return `zenit-descarga:${id}`;
}

function toElectron(item: NativeItem, meta: WebMeta) {
    const status =
        item.status === 'done' || item.status === 'missing'
            ? 'completed'
            : item.status === 'error'
              ? 'failed'
              : item.status;
    const completed = status === 'completed';
    return {
        id: numericId(item.id),
        playlistId: meta.playlistId,
        xtreamId: meta.xtreamId,
        contentType: meta.contentType,
        catchup: meta.catchup ?? null,
        seriesXtreamId: meta.seriesXtreamId,
        seasonNumber: meta.seasonNumber,
        episodeNumber: meta.episodeNumber,
        episodeIdentityScope: meta.episodeIdentityScope ?? null,
        title: meta.title || item.title,
        url: meta.url,
        fileName: item.title,
        filePath: completed ? filePathOf(item.id) : undefined,
        fileAvailability: completed
            ? item.status === 'missing'
                ? 'missing'
                : 'available'
            : 'not-applicable',
        posterUrl: meta.posterUrl,
        status,
        bytesDownloaded: item.done,
        totalBytes: item.total > 0 ? item.total : undefined,
        errorMessage: item.error ?? undefined,
        createdAt: new Date(item.added || Date.now()).toISOString(),
        updatedAt: new Date().toISOString(),
    };
}

export function installAndroidDownloads(): void {
    const bridge = shell();
    if (!bridge || !/Android/i.test(navigator.userAgent)) return;
    const w = window as unknown as {
        electron?: unknown;
        __zenitDownloadsBridge?: unknown;
        __zenitDownloadsEvent?: (state: { items?: NativeItem[] }) => void;
    };
    if (w.electron) return;

    let items: NativeItem[] = [];
    let ready = false;
    const waiting: Array<() => void> = [];
    const listeners = new Set<() => void>();

    const send = (op: string, data: Record<string, unknown> = {}) => {
        try {
            bridge.postMessage(JSON.stringify(['zenitDownloads', op, data]));
        } catch {
            /* el puente puede no estar mientras se cierra la página */
        }
    };

    if (!ZENIT_DOWNLOADS) {
        // Quitado de la app: lo que estuviera a medias se para, porque ya no
        // hay dónde verlo ni pararlo. Lo ya descargado no se borra.
        w.__zenitDownloadsEvent = (state) => {
            w.__zenitDownloadsEvent = undefined;
            (state?.items ?? [])
                .filter((i) => i.status === 'downloading' || i.status === 'queued')
                .forEach((i) => send('pause', { id: i.id }));
        };
        send('list');
        return;
    }

    w.__zenitDownloadsEvent = (state) => {
        items = Array.isArray(state?.items) ? state.items : [];
        ready = true;
        waiting.splice(0).forEach((resolve) => resolve());
        listeners.forEach((listener) => {
            try {
                listener();
            } catch {
                /* nada */
            }
        });
    };

    /** Espera al primer estado de la app (como mucho 3 s). */
    const loaded = (): Promise<void> =>
        ready
            ? Promise.resolve()
            : new Promise((resolve) => {
                  waiting.push(resolve);
                  setTimeout(resolve, 3000);
              });

    const mine = () =>
        items
            .map((item) => ({ item, meta: parseMeta(item) }))
            .filter((x): x is { item: NativeItem; meta: WebMeta } => !!x.meta);

    const byNumber = (id: number) => mine().find((x) => numericId(x.item.id) === id);

    const ok = { success: true };
    const fail = (error: string) => ({ success: false, error });

    const start = async (data: StartPayload) => {
        await loaded();
        if (!/^https?:\/\//i.test(data?.url ?? '')) return fail('No se ha podido preparar la descarga');
        const id = nativeId(data);
        const existing = items.find((i) => i.id === id);
        if (existing) {
            if (existing.status === 'done')
                return { success: false, id: numericId(id), reason: 'already-downloaded' };
            if (existing.status !== 'missing' && existing.status !== 'error')
                return { success: false, id: numericId(id), reason: 'already-in-progress' };
            send('delete', { id });
        }
        let ext = 'mkv';
        try {
            ext = /\.([a-z0-9]{2,5})$/i.exec(new URL(data.url).pathname)?.[1] ?? 'mkv';
        } catch {
            /* nada */
        }
        const meta: WebMeta = {
            zenitWeb: 1,
            playlistId: data.playlistId,
            xtreamId: data.xtreamId,
            contentType: data.contentType,
            title: data.title,
            url: data.url,
            posterUrl: data.posterUrl,
            seriesXtreamId: data.seriesXtreamId,
            seasonNumber: data.seasonNumber,
            episodeNumber: data.episodeNumber,
            episodeIdentityScope: data.episodeIdentityScope,
            catchup: data.catchup ?? undefined,
        };
        const title =
            data.contentType === 'episode' && data.seasonNumber !== undefined
                ? `T${data.seasonNumber} E${data.episodeNumber ?? 1} · ${data.title}`
                : data.title;
        send('start', {
            id,
            url: data.url,
            title: title || 'Vídeo',
            meta: JSON.stringify(meta),
            volume: 0,
            ext,
        });
        return { success: true, id: numericId(id) };
    };

    const withItem = async (
        downloadId: number,
        run: (id: string, entry: { item: NativeItem; meta: WebMeta }) => unknown
    ) => {
        await loaded();
        const entry = byNumber(downloadId);
        if (!entry) return fail('Download not found');
        const result = run(entry.item.id, entry);
        return result && typeof result === 'object' ? result : ok;
    };

    const fromPath = (filePath: string) =>
        filePath.startsWith('zenit-descarga:') ? filePath.slice('zenit-descarga:'.length) : '';

    w.__zenitDownloadsBridge = {
        downloadsStart: start,
        downloadsCancel: (id: number) => withItem(id, (nid) => send('delete', { id: nid })),
        downloadsPause: (id: number) => withItem(id, (nid) => send('pause', { id: nid })),
        downloadsResume: (id: number) => withItem(id, (nid) => send('resume', { id: nid })),
        downloadsRetry: (id: number) => withItem(id, (nid) => send('resume', { id: nid })),
        downloadsRedownloadMissing: (id: number) =>
            withItem(id, (nid, { meta }) => {
                send('delete', { id: nid });
                void start(meta as unknown as StartPayload);
                return { success: true, recovered: true };
            }),
        downloadsRemove: (id: number) => withItem(id, (nid) => send('delete', { id: nid })),
        downloadsGetList: async (playlistId?: string) => {
            await loaded();
            return mine()
                .filter(({ meta }) => !playlistId || meta.playlistId === playlistId)
                .map(({ item, meta }) => toElectron(item, meta));
        },
        downloadsGet: async (id: number) => {
            await loaded();
            const entry = byNumber(id);
            return entry ? toElectron(entry.item, entry.meta) : null;
        },
        downloadsUpdateMetadata: async () => ok,
        downloadsGetDefaultFolder: async () => FOLDER,
        downloadsSelectFolder: async () => FOLDER,
        downloadsRevealFile: async (filePath: string) => {
            const id = fromPath(filePath);
            if (!id) return fail('File not found');
            send('open', { id });
            return ok;
        },
        downloadsPlayFile: async (filePath: string) => {
            await loaded();
            const id = fromPath(filePath);
            const item = items.find((i) => i.id === id);
            if (!item || item.status !== 'done') return fail('File not found');
            send('open', { id });
            return ok;
        },
        // Solo quita las que fallaron: lo descargado se borra una a una.
        downloadsClearCompleted: async (playlistId?: string) => {
            await loaded();
            mine()
                .filter(
                    ({ item, meta }) =>
                        item.status === 'error' &&
                        (!playlistId || meta.playlistId === playlistId)
                )
                .forEach(({ item }) => send('delete', { id: item.id }));
            return ok;
        },
        onDownloadsUpdate: (callback: () => void) => {
            listeners.add(callback);
            return () => listeners.delete(callback);
        },
    };
    // En el móvil no hay carpetas que elegir ni que «mostrar».
    const style = document.createElement('style');
    style.textContent = `
html.zenit-android-downloads .downloads__header-actions > button:not([data-test-id]),
html.zenit-android-downloads button[aria-label^="Mostrar en carpeta"],
html.zenit-android-downloads button[aria-label^="Show in folder"] { display: none !important; }`;
    document.head.append(style);
    document.documentElement.classList.add('zenit-android-downloads');
    send('list');
}
