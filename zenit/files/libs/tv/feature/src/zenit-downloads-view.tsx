/**
 * Zenit Play: botón "Descargar" y lista de descargas (Android TV / Fire TV).
 * La lógica vive en apps/tv/src/zenit/zenit-downloads.ts (window.__zenitDownloads).
 */
import { useEffect, useState } from 'preact/hooks';
import type { Media } from '@iptvnator/tv/util';
import type { TvModel } from './use-tv';

interface DownloadItem {
    id: string;
    title: string;
    status: 'queued' | 'downloading' | 'paused' | 'done' | 'error' | 'missing';
    done: number;
    total: number;
    error?: string | null;
    meta?: string | null;
    place: 'tele' | 'externo';
}

interface DownloadsState {
    items: DownloadItem[];
    volumes: { label: string; free: number }[];
}

interface DownloadsApi {
    request(item: Media): void;
    subscribe(listener: (s: DownloadsState) => void): () => void;
    pause(id: string): void;
    resume(id: string): void;
    remove(id: string): void;
    gb(bytes: number): string;
}

function api(): DownloadsApi | undefined {
    return (window as unknown as { __zenitDownloads?: DownloadsApi })
        .__zenitDownloads;
}

export function downloadsAvailable(): boolean {
    return !!api();
}

function useDownloads(): DownloadsState {
    const [state, setState] = useState<DownloadsState>({ items: [], volumes: [] });
    useEffect(() => api()?.subscribe(setState), []);
    return state;
}

/** Botón de descarga para películas y episodios. */
export function DownloadButton({
    item,
    focusKey,
    onDone,
    initial = false,
}: {
    item: Media;
    focusKey?: string;
    onDone?: () => void;
    initial?: boolean;
}) {
    const state = useDownloads();
    if (!api() || (item.kind !== 'movie' && item.kind !== 'episode')) return null;
    const entry = state.items.find((i) => i.id === item.id);
    const label = !entry
        ? '⬇ Descargar'
        : entry.status === 'done'
          ? '✓ Descargado'
          : entry.status === 'downloading'
            ? `⬇ Descargando ${percent(entry)}`
            : entry.status === 'error'
              ? '⚠ Descarga fallida'
              : '⬇ En descargas';
    return (
        <button
            data-focus={focusKey}
            {...(initial ? { 'data-dialog-initial': true } : {})}
            onClick={() => {
                onDone?.();
                api()?.request(item);
            }}
        >
            {label}
        </button>
    );
}

function percent(entry: DownloadItem): string {
    return entry.total > 0
        ? `${Math.min(100, Math.floor((entry.done / entry.total) * 100))} %`
        : api()?.gb(entry.done) ?? '';
}

function statusText(entry: DownloadItem, gb: (n: number) => string): string {
    const size = entry.total > 0 ? gb(entry.total) : gb(entry.done);
    const where = entry.place === 'tele' ? 'En la tele' : 'En el pen/tarjeta';
    switch (entry.status) {
        case 'done':
            return `${where} · ${size}`;
        case 'downloading':
            return `Descargando ${percent(entry)}${entry.total > 0 ? ` de ${gb(entry.total)}` : ''}`;
        case 'queued':
            return 'En cola';
        case 'paused':
            return `En pausa${entry.total > 0 ? ` · ${percent(entry)}` : ''}`;
        case 'missing':
            return 'No se encuentra: ¿has quitado el pen o la tarjeta?';
        default:
            return entry.error || 'Error en la descarga';
    }
}

/** Pantalla "Descargas" (dentro de la página de la cuenta). */
export function DownloadsList({ tv }: { tv: TvModel }) {
    const state = useDownloads();
    const downloads = api();
    if (!downloads) return null;
    const open = (entry: DownloadItem) => {
        try {
            const item = JSON.parse(entry.meta || '') as Media;
            const zenit = (
                window as unknown as { __zenitTv?: { open(item: Media): void } }
            ).__zenitTv;
            if (zenit) zenit.open({ ...item, sourceId: tv.data.activeId ?? item.sourceId });
        } catch {
            /* sin datos del título */
        }
    };
    return (
        <section class="zenit-downloads">
            {state.items.length === 0 ? (
                <p class="muted">
                    Aún no tienes descargas. En una película o un episodio pulsa
                    «⬇ Descargar» y elige si lo guardas en la tele, en un pen o en
                    una tarjeta.
                </p>
            ) : (
                <ul class="zenit-downloads-list">
                    {state.items.map((entry) => (
                        <li key={entry.id} class={`zenit-download ${entry.status}`}>
                            <div class="zenit-download-info">
                                <strong>{entry.title}</strong>
                                <span class="muted">
                                    {statusText(entry, downloads.gb)}
                                </span>
                                {entry.status === 'downloading' ||
                                entry.status === 'paused' ? (
                                    <progress
                                        max={100}
                                        value={
                                            entry.total > 0
                                                ? (entry.done / entry.total) * 100
                                                : 0
                                        }
                                    />
                                ) : null}
                            </div>
                            <div class="zenit-download-actions">
                                {entry.status === 'done' ? (
                                    <button
                                        data-focus={`dl:${entry.id}:play`}
                                        onClick={() => open(entry)}
                                    >
                                        ▶ Ver
                                    </button>
                                ) : null}
                                {entry.status === 'downloading' ||
                                entry.status === 'queued' ? (
                                    <button
                                        data-focus={`dl:${entry.id}:pause`}
                                        onClick={() => downloads.pause(entry.id)}
                                    >
                                        ⏸ Pausar
                                    </button>
                                ) : null}
                                {entry.status === 'paused' ||
                                entry.status === 'error' ? (
                                    <button
                                        data-focus={`dl:${entry.id}:resume`}
                                        onClick={() => downloads.resume(entry.id)}
                                    >
                                        {entry.status === 'error'
                                            ? '↻ Reintentar'
                                            : '⬇ Continuar'}
                                    </button>
                                ) : null}
                                <DeleteButton
                                    id={entry.id}
                                    onDelete={() => downloads.remove(entry.id)}
                                />
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {state.volumes.length ? (
                <p class="muted">
                    Espacio libre:{' '}
                    {state.volumes
                        .map((v) => `${v.label} ${downloads.gb(v.free)}`)
                        .join(' · ')}
                </p>
            ) : null}
        </section>
    );
}

function DeleteButton({ id, onDelete }: { id: string; onDelete: () => void }) {
    const [sure, setSure] = useState(false);
    return sure ? (
        <>
            <button data-focus={`dl:${id}:yes`} onClick={onDelete}>
                Sí, borrar
            </button>
            <button data-focus={`dl:${id}:no`} onClick={() => setSure(false)}>
                No
            </button>
        </>
    ) : (
        <button data-focus={`dl:${id}:delete`} onClick={() => setSure(true)}>
            🗑 Borrar
        </button>
    );
}
