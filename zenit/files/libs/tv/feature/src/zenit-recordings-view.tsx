/**
 * Zenit Play: botón "Grabar" en la TV en directo y lista de grabaciones en
 * "Descargas" (Android TV / Fire TV). La lógica está en
 * apps/tv/src/zenit/zenit-recordings.ts (window.__zenitRecord).
 */
import { useEffect, useState } from 'preact/hooks';
import type { Media } from '@iptvnator/tv/util';

interface RecordingItem {
    id: string;
    channelId: string;
    title: string;
    status: 'scheduled' | 'recording' | 'done' | 'error' | 'missing';
    startAt: number;
    endAt: number;
    bytes: number;
    error?: string | null;
    place: 'tele' | 'externo';
}

interface Programme {
    start: number;
    end: number;
    title: string;
}

interface RecordApi {
    open(channel: Media, epg: Programme[]): void;
    subscribe(listener: (items: RecordingItem[]) => void): () => void;
    stop(id: string): void;
    remove(id: string): void;
    play(item: RecordingItem, live?: boolean): void;
    when(t: number): string;
    hhmm(t: number): string;
    gb(bytes: number): string;
}

const api = () => (window as unknown as { __zenitRecord?: RecordApi }).__zenitRecord;

function useRecordings(): RecordingItem[] {
    const [items, setItems] = useState<RecordingItem[]>([]);
    useEffect(() => api()?.subscribe(setItems), []);
    return items;
}

export function RecordButton({ channel, epg }: { channel?: Media; epg: Programme[] }) {
    const items = useRecordings();
    const rec = api();
    if (!rec || !channel || channel.kind !== 'live') return null;
    const running = items.find(
        (i) => i.channelId === channel.id && i.status === 'recording'
    );
    const scheduled = items.filter(
        (i) => i.channelId === channel.id && i.status === 'scheduled'
    ).length;
    return (
        <button
            data-focus="live-record"
            class={running ? 'zenit-recording-on' : ''}
            onClick={() => rec.open(channel, epg)}
        >
            {running
                ? `⏺ Grabando${running.endAt ? ` · hasta ${rec.hhmm(running.endAt)}` : ''}`
                : `⏺ Grabar${scheduled ? ` (${scheduled} programada${scheduled > 1 ? 's' : ''})` : ''}`}
        </button>
    );
}

function statusText(item: RecordingItem, rec: RecordApi): string {
    const where = item.place === 'tele' ? 'En la tele' : 'En el pen/tarjeta';
    switch (item.status) {
        case 'scheduled':
            return `Programada · ${rec.when(item.startAt)}–${item.endAt ? rec.hhmm(item.endAt) : '…'}`;
        case 'recording':
            return `● Grabando · ${rec.gb(item.bytes)}${item.endAt ? ` · hasta las ${rec.hhmm(item.endAt)}` : ' · hasta que la pares'}${item.error ? ` · ${item.error}` : ''}`;
        case 'done':
            return `${where} · ${rec.gb(item.bytes)} · ${rec.when(item.startAt)}`;
        case 'missing':
            return 'No se encuentra: ¿has quitado el pen o la tarjeta?';
        default:
            return item.error || 'No se ha podido grabar';
    }
}

/** Lista de grabaciones (en la pantalla "Descargas"). */
export function RecordingsList() {
    const items = useRecordings();
    const rec = api();
    if (!rec) return null;
    return (
        <section class="zenit-downloads zenit-recordings">
            <h2>Grabaciones</h2>
            {items.length === 0 ? (
                <p class="muted">
                    Aún no hay grabaciones. En TV en directo, elige un canal y pulsa
                    «⏺ Grabar»: puedes grabar ahora o programarlo desde la guía.
                </p>
            ) : (
                <ul class="zenit-downloads-list">
                    {items.map((item) => (
                        <li key={item.id} class={`zenit-download ${item.status}`}>
                            <div class="zenit-download-info">
                                <strong>{item.title}</strong>
                                <span class="muted">{statusText(item, rec)}</span>
                            </div>
                            <div class="zenit-download-actions">
                                {item.status === 'recording' ? (
                                    <>
                                        <button
                                            data-focus={`rec:${item.id}:live`}
                                            onClick={() => rec.play(item, true)}
                                        >
                                            ▶ En directo
                                        </button>
                                        <button
                                            data-focus={`rec:${item.id}:start`}
                                            onClick={() => rec.play(item)}
                                        >
                                            ⏮ Desde el principio
                                        </button>
                                        <button
                                            data-focus={`rec:${item.id}:stop`}
                                            onClick={() => rec.stop(item.id)}
                                        >
                                            ⏹ Parar
                                        </button>
                                    </>
                                ) : null}
                                {item.status === 'done' ? (
                                    <button
                                        data-focus={`rec:${item.id}:play`}
                                        onClick={() => rec.play(item)}
                                    >
                                        ▶ Ver
                                    </button>
                                ) : null}
                                {item.status === 'scheduled' ? (
                                    <button
                                        data-focus={`rec:${item.id}:cancel`}
                                        onClick={() => rec.stop(item.id)}
                                    >
                                        ✕ Cancelar
                                    </button>
                                ) : (
                                    <DeleteRecording id={item.id} remove={rec.remove} />
                                )}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function DeleteRecording({ id, remove }: { id: string; remove: (id: string) => void }) {
    const [sure, setSure] = useState(false);
    return sure ? (
        <>
            <button data-focus={`rec:${id}:yes`} onClick={() => remove(id)}>
                Sí, borrar
            </button>
            <button data-focus={`rec:${id}:no`} onClick={() => setSure(false)}>
                No
            </button>
        </>
    ) : (
        <button data-focus={`rec:${id}:delete`} onClick={() => setSure(true)}>
            🗑 Borrar
        </button>
    );
}
