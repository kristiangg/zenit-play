/**
 * Los subtítulos que trae un .mkv. mediabunny no los lee, pero sí pasa por delante de ellos al leer la
 * imagen y el sonido: aquí se recogen sin pedir nada más al servidor. Solo los de texto (SRT y ASS); los que
 * son una imagen (PGS, VobSub) se anotan, pero el iPhone no los puede pintar.
 */
import type { Input } from 'mediabunny';

export interface MkvSubtitle {
    index: number;
    language: string;
    name: string;
    forced: boolean;
    /** Se puede enseñar (es texto). */
    text: boolean;
}
export interface MkvCue {
    start: number;
    end: number;
    text: string;
}

/** Lo justo de las tripas de mediabunny (`matroska-demuxer.ts`, 1.66). */
interface Block {
    timestamp: number;
    duration: number;
    data: Uint8Array;
}
interface Cluster {
    timestamp: number;
}
interface Segment {
    timestampFactor: number;
}
interface Entry {
    id: number;
    codecId: string | null;
    name: string | null;
    languageCode: string;
    info: unknown;
    disposition: { forced?: boolean };
    decodingInstructions: { data: { type: string; algorithm?: number | null; settings?: Uint8Array | null } | null }[];
}
interface Demuxer {
    currentTrack: Entry | null;
    readCluster?(at: number, segment: Segment): Promise<Cluster>;
    getTrackDataInCluster(cluster: Cluster, track: number): unknown;
}

const ZLIB = 0;
const HEADER = 3;

export class MkvSubtitles {
    readonly list: MkvSubtitle[] = [];
    onCue: (index: number, cue: MkvCue) => void = () => undefined;

    private readonly tracks = new Map<number, { entry: Entry; index: number }>();
    private readonly found = new WeakMap<Cluster, Map<number, Block[]>>();
    private readonly seen = new Set<string>();

    /** Antes de leer nada del fichero. Si mediabunny cambia por dentro, se queda sin subtítulos y ya está. */
    async attach(input: Input): Promise<void> {
        const demuxer = (await (input as unknown as { _getDemuxer(): Promise<Demuxer> })._getDemuxer()) as Demuxer;
        if (typeof demuxer.readCluster !== 'function' || typeof demuxer.getTrackDataInCluster !== 'function') return;

        // Al terminar de leer cada pista la suelta; si es de subtítulos, la había descartado.
        let track: Entry | null = null;
        Object.defineProperty(demuxer, 'currentTrack', {
            configurable: true,
            get: () => track,
            set: (next: Entry | null) => {
                if (track && track !== next) this.keep(track);
                track = next;
            },
        });

        const data = demuxer.getTrackDataInCluster.bind(demuxer);
        demuxer.getTrackDataInCluster = (cluster, number) => {
            if (!this.tracks.has(number)) return data(cluster, number);
            let all = this.found.get(cluster);
            if (!all) this.found.set(cluster, (all = new Map()));
            let blocks = all.get(number);
            if (!blocks) all.set(number, (blocks = []));
            return { blocks };
        };

        const read = demuxer.readCluster.bind(demuxer);
        demuxer.readCluster = async (at, segment) => {
            const cluster = await read(at, segment);
            const all = this.found.get(cluster);
            if (all) {
                this.found.delete(cluster);
                for (const [number, blocks] of all)
                    for (const block of blocks) void this.cue(number, block, cluster, segment).catch(() => undefined);
            }
            return cluster;
        };
    }

    private keep(entry: Entry): void {
        const codec = entry.codecId ?? '';
        if (entry.info || !codec.startsWith('S_') || entry.id < 0 || this.tracks.has(entry.id)) return;
        const packed = entry.decodingInstructions.some(
            ({ data }) => data?.type !== 'decompress' || (data.algorithm !== ZLIB && data.algorithm !== HEADER)
        );
        const text = !packed && /^S_TEXT\/(UTF8|ASCII|ASS|SSA)|^S_(ASS|SSA)/.test(codec);
        const index = this.list.length;
        this.list.push({
            index,
            language: entry.languageCode,
            name: entry.name ?? '',
            forced: !!entry.disposition.forced || /forz|forced/i.test(entry.name ?? ''),
            text,
        });
        if (text) this.tracks.set(entry.id, { entry, index });
    }

    private async cue(number: number, block: Block, cluster: Cluster, segment: Segment): Promise<void> {
        const track = this.tracks.get(number);
        if (!track) return;
        const start = (cluster.timestamp + block.timestamp) / segment.timestampFactor;
        const key = `${number}:${start}`;
        if (this.seen.has(key)) return;
        this.seen.add(key);
        let bytes = block.data;
        for (const { data } of track.entry.decodingInstructions)
            bytes = data?.algorithm === ZLIB ? await inflate(bytes) : join(data?.settings, bytes);
        const text = clean(new TextDecoder().decode(bytes), /ASS|SSA/.test(track.entry.codecId ?? ''));
        if (!text) return;
        const seconds = block.duration / segment.timestampFactor;
        this.onCue(track.index, { start, end: start + (seconds > 0 ? seconds : 4), text });
    }
}

function join(before: Uint8Array | null | undefined, bytes: Uint8Array): Uint8Array {
    if (!before?.length) return bytes;
    const all = new Uint8Array(before.length + bytes.length);
    all.set(before);
    all.set(bytes, before.length);
    return all;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Deja solo lo que se lee, con la cursiva y la negrita. */
function clean(raw: string, ass: boolean): string {
    let text = raw.replace(/\0+$/, '').replace(/\r/g, '');
    if (ass) {
        // «orden,capa,estilo,nombre,margen,margen,margen,efecto,texto»
        text = text.split(',').slice(8).join(',');
        // Con \p1 no es texto: es un dibujo.
        if (/\\p[1-9]/.test(text)) return '';
        text = text.replace(/\\N|\\n/g, '\n').replace(/\\h/g, ' ');
    }
    return text
        .replace(/\{\\[^}]*\}/g, '')
        .replace(/<(?!\/?[ibu]>)[^>]*>/gi, '')
        .trim();
}
