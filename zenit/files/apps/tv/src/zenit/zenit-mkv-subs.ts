/**
 * Subtítulos de dentro de un .mkv o .mp4, leídos a trocitos (Samsung y LG).
 *
 * El <video> de esas teles no enseña los subtítulos que van dentro del fichero.
 * Un .mkv lleva un índice (Cues) que dice en qué punto está cada frase, así que
 * se piden solo esos trozos (unos 2 KB por frase), sin bajar la película otra
 * vez. En un .mp4 el índice (moov) es de todo el vídeo y está al principio o al
 * final; lo demás es igual. Aquí no hay nada de la página: solo leer el fichero.
 */
export type ReadBytes = (from: number, length: number) => Promise<Uint8Array>;

export interface MkvTrack {
    number: number;
    codec: string;
    language: string;
    name: string;
    forced: boolean;
    /** Se puede leer: es texto y está en el índice. */
    readable: boolean;
    cues: MkvCue[];
    zlib: boolean;
    prefix: Uint8Array | null;
}
export interface MkvCue {
    start: number;
    end: number;
    /** Posición en el fichero, sin contar la cabecera del bloque de datos. */
    at: number;
    text?: string;
}

const ID = {
    EBML: 0x1a45dfa3,
    Segment: 0x18538067,
    SeekHead: 0x114d9b74,
    Seek: 0x4dbb,
    SeekID: 0x53ab,
    SeekPosition: 0x53ac,
    Info: 0x1549a966,
    Scale: 0x2ad7b1,
    Tracks: 0x1654ae6b,
    Entry: 0xae,
    Number: 0xd7,
    Type: 0x83,
    Codec: 0x86,
    Language: 0x22b59c,
    LanguageBcp: 0x22b59d,
    Name: 0x536e,
    Forced: 0x55aa,
    Encodings: 0x6d80,
    Encoding: 0x6240,
    Compression: 0x5034,
    Algo: 0x4254,
    Settings: 0x4255,
    Cues: 0x1c53bb6b,
    CuePoint: 0xbb,
    CueTime: 0xb3,
    Positions: 0xb7,
    CueTrack: 0xf7,
    CueCluster: 0xf1,
    CueRelative: 0xf0,
    CueDuration: 0xb2,
    Cluster: 0x1f43b675,
    Group: 0xa0,
    Block: 0xa1,
    Simple: 0xa3,
    Duration: 0x9b,
};
const HEAD = 64 * 1024;
const MAX_INDEX = 6 * 1024 * 1024;
const PIECE = 2048;

interface Element {
    id: number;
    data: number;
    size: number;
}

/** Un elemento EBML (número, tamaño y dónde empiezan sus datos), o null si no cabe. */
function element(b: Uint8Array, at: number): Element | null {
    const first = b[at];
    if (!first) return null;
    const idLength = Math.clz32(first) - 23;
    if (idLength > 4 || at + idLength >= b.length) return null;
    let id = 0;
    for (let i = 0; i < idLength; i++) id = id * 256 + b[at + i];
    const size = vint(b, at + idLength);
    return size
        ? { id, data: at + idLength + size.length, size: size.value }
        : null;
}

function vint(
    b: Uint8Array,
    at: number
): { value: number; length: number } | null {
    const first = b[at];
    if (!first) return null;
    const length = Math.clz32(first) - 23;
    if (at + length > b.length) return null;
    let value = first & (0xff >> length);
    let unknown = value === 0xff >> length;
    for (let i = 1; i < length; i++) {
        value = value * 256 + b[at + i];
        unknown = unknown && b[at + i] === 0xff;
    }
    return { value: unknown ? Infinity : value, length };
}

function children(
    b: Uint8Array,
    from: number,
    to: number,
    each: (e: Element) => void
): void {
    let at = from;
    while (at < to) {
        const e = element(b, at);
        if (!e || e.data + e.size > to) return;
        each(e);
        at = e.data + e.size;
    }
}

function uint(b: Uint8Array, e: Element): number {
    let value = 0;
    for (let i = 0; i < e.size; i++) value = value * 256 + b[e.data + i];
    return value;
}
const bytes = (b: Uint8Array, e: Element) =>
    b.subarray(e.data, e.data + e.size);
const utf8 = (b: Uint8Array) =>
    new TextDecoder('utf-8').decode(b).replace(/\0+$/, '');

/** Lo mismo para los dos formatos. */
export interface FileSubtitles {
    readonly kind: 'mkv' | 'mp4' | 'srt';
    readonly tracks: MkvTrack[];
    loadNext(track: MkvTrack, from: number, to: number): Promise<boolean>;
}

export async function openSubtitles(read: ReadBytes): Promise<FileSubtitles> {
    const head = await read(0, HEAD);
    if (name4(head, 4) === 'ftyp') return Mp4Subtitles.open(read, head);
    return MkvSubtitles.open(read, head);
}

export class MkvSubtitles implements FileSubtitles {
    readonly kind = 'mkv';
    readonly tracks: MkvTrack[] = [];
    /** Lo que ocupa la cabecera de cada bloque de datos: se averigua con el primero. */
    private lead = 0;

    private constructor(private read: ReadBytes) {}

    static async open(
        read: ReadBytes,
        head: Uint8Array
    ): Promise<MkvSubtitles> {
        const file = new MkvSubtitles(read);
        const ebml = element(head, 0);
        if (ebml?.id !== ID.EBML) throw new Error('ni mkv ni mp4');
        const segment = element(head, ebml.data + ebml.size);
        if (segment?.id !== ID.Segment) throw new Error('mkv raro');
        const base = segment.data;
        const where: Record<number, number> = {};
        for (let at = base; at < head.length;) {
            const e = element(head, at);
            if (!e || e.id === ID.Cluster) break;
            if (!where[e.id]) where[e.id] = at;
            if (e.id === ID.SeekHead && e.data + e.size <= head.length)
                children(head, e.data, e.data + e.size, (seek) => {
                    let id = 0;
                    let position = -1;
                    children(head, seek.data, seek.data + seek.size, (x) => {
                        if (x.id === ID.SeekID) id = uint(head, x);
                        if (x.id === ID.SeekPosition) position = uint(head, x);
                    });
                    if (id && position >= 0 && !where[id])
                        where[id] = base + position;
                });
            at = e.data + e.size;
        }
        const whole = async (id: number): Promise<Uint8Array | null> => {
            const at = where[id];
            if (at === undefined) return null;
            let part =
                at + 32 < head.length
                    ? head.subarray(at)
                    : await read(at, PIECE);
            const e = element(part, 0);
            if (!e || e.id !== id || e.size > MAX_INDEX) return null;
            if (e.data + e.size > part.length)
                part = await read(at, e.data + e.size);
            return part.subarray(e.data, e.data + e.size);
        };
        let scale = 1e6;
        const info = await whole(ID.Info);
        if (info)
            children(info, 0, info.length, (e) => {
                if (e.id === ID.Scale) scale = uint(info, e);
            });
        const tracks = await whole(ID.Tracks);
        if (!tracks) throw new Error('mkv sin pistas');
        children(tracks, 0, tracks.length, (e) => {
            if (e.id === ID.Entry) file.addTrack(tracks, e);
        });
        if (!file.tracks.length) return file;
        const cues = await whole(ID.Cues);
        if (cues) file.addCues(cues, base, scale / 1e6);
        for (const t of file.tracks)
            t.readable =
                /^S_TEXT\/(UTF8|ASCII|ASS|SSA|WEBVTT)$/.test(t.codec) &&
                t.cues.length > 0;
        return file;
    }

    private addTrack(b: Uint8Array, entry: Element): void {
        const t: MkvTrack = {
            number: 0,
            codec: '',
            language: 'eng',
            name: '',
            forced: false,
            readable: false,
            cues: [],
            zlib: false,
            prefix: null,
        };
        let type = 0;
        let bcp = '';
        children(b, entry.data, entry.data + entry.size, (e) => {
            if (e.id === ID.Number) t.number = uint(b, e);
            else if (e.id === ID.Type) type = uint(b, e);
            else if (e.id === ID.Codec) t.codec = utf8(bytes(b, e));
            else if (e.id === ID.Language) t.language = utf8(bytes(b, e));
            else if (e.id === ID.LanguageBcp) bcp = utf8(bytes(b, e));
            else if (e.id === ID.Name) t.name = utf8(bytes(b, e));
            else if (e.id === ID.Forced) t.forced = uint(b, e) === 1;
            else if (e.id === ID.Encodings)
                children(b, e.data, e.data + e.size, (one) => {
                    children(b, one.data, one.data + one.size, (x) => {
                        if (x.id !== ID.Compression) return;
                        let algo = 0;
                        let settings: Uint8Array | null = null;
                        children(b, x.data, x.data + x.size, (y) => {
                            if (y.id === ID.Algo) algo = uint(b, y);
                            if (y.id === ID.Settings)
                                settings = bytes(b, y).slice();
                        });
                        if (algo === 0) t.zlib = true;
                        if (algo === 3) t.prefix = settings;
                    });
                });
        });
        if (bcp) t.language = bcp;
        if (type === 17) this.tracks.push(t);
    }

    private addCues(b: Uint8Array, base: number, scale: number): void {
        children(b, 0, b.length, (point) => {
            if (point.id !== ID.CuePoint) return;
            let time = 0;
            children(b, point.data, point.data + point.size, (e) => {
                if (e.id === ID.CueTime) time = uint(b, e) * scale;
                if (e.id !== ID.Positions) return;
                let track = 0;
                let cluster = -1;
                let relative = -1;
                let duration = 0;
                children(b, e.data, e.data + e.size, (x) => {
                    if (x.id === ID.CueTrack) track = uint(b, x);
                    else if (x.id === ID.CueCluster) cluster = uint(b, x);
                    else if (x.id === ID.CueRelative) relative = uint(b, x);
                    else if (x.id === ID.CueDuration)
                        duration = uint(b, x) * scale;
                });
                if (cluster < 0 || relative < 0) return;
                const owner = this.tracks.filter((t) => t.number === track)[0];
                owner?.cues.push({
                    start: time,
                    end: duration ? time + duration : 0,
                    at: base + cluster + relative,
                });
            });
        });
        for (const t of this.tracks) {
            t.cues.sort((x, y) => x.start - y.start);
        }
    }

    /** Baja la siguiente frase que falte entre `from` y `to` (ms). false = ya están. */
    async loadNext(
        track: MkvTrack,
        from: number,
        to: number
    ): Promise<boolean> {
        const cue = track.cues.filter(
            (c) => c.text === undefined && c.start >= from && c.start <= to
        )[0];
        if (!cue) return false;
        // Si la siguiente está pegada a esta, vienen en el mismo trozo.
        const near = track.cues.filter(
            (c) =>
                c.text === undefined &&
                c.at >= cue.at &&
                c.at < cue.at + 32 * 1024
        );
        const last = Math.max(...near.map((c) => c.at));
        const start = cue.at + 5;
        let piece = await this.read(start, last - cue.at + PIECE);
        for (const c of near) {
            let need = this.decode(track, c, piece, c.at - start);
            if (need > piece.length && need < 256 * 1024) {
                piece = await this.read(start, need);
                need = this.decode(track, c, piece, c.at - start);
            }
            if (c.text === undefined) c.text = ''; // no se entiende: no pedirlo otra vez
        }
        return true;
    }

    /** Devuelve cuántos bytes harían falta si el bloque no cabe entero (0 = hecho). */
    private decode(
        track: MkvTrack,
        cue: MkvCue,
        b: Uint8Array,
        offset: number
    ): number {
        const leads = this.lead ? [this.lead] : [12, 5, 6, 7, 8, 9, 10, 11];
        for (const lead of leads) {
            const at = offset + lead;
            const outer = at >= 0 ? element(b, at) : null;
            if (!outer || (outer.id !== ID.Group && outer.id !== ID.Simple))
                continue;
            const inner =
                outer.id === ID.Simple ? outer : element(b, outer.data);
            const number = inner && vint(b, inner.data);
            if (!inner || !number || number.value !== track.number) continue;
            if (outer.id === ID.Group && inner.id !== ID.Block) continue;
            const end = outer.data + outer.size;
            if (end > b.length) return end;
            this.lead = lead;
            if (outer.id === ID.Group)
                children(b, outer.data, end, (e) => {
                    if (e.id === ID.Duration && !cue.end)
                        cue.end = cue.start + uint(b, e);
                });
            if (!(cue.end > cue.start)) cue.end = cue.start + 4000;
            let data = b.subarray(
                inner.data + number.length + 3,
                inner.data + inner.size
            );
            if (track.zlib) data = inflate(data.subarray(2));
            else if (track.prefix) {
                const joined = new Uint8Array(
                    track.prefix.length + data.length
                );
                joined.set(track.prefix);
                joined.set(data, track.prefix.length);
                data = joined;
            }
            const text = utf8(data);
            // ASS: ocho campos antes del texto.
            cue.text = /ASS|SSA/.test(track.codec)
                ? text.split(',').slice(8).join(',')
                : text;
            return 0;
        }
        return 0;
    }
}

// ------------------------------------------------------------------------ srt

const SRT_TIME =
    /(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/;

/** Un .srt entero. Vacío si no lo es (una página de error, por ejemplo). */
export function parseSrt(bytes: Uint8Array): MkvCue[] {
    let text = utf8(bytes);
    // Muchos .srt en español vienen en la codificación antigua de Windows.
    if (text.indexOf('\ufffd') >= 0)
        text = new TextDecoder('windows-1252').decode(bytes);
    const cues: MkvCue[] = [];
    for (const block of text.replace(/\r/g, '').split(/\n[ \t]*\n/)) {
        const lines = block.split('\n');
        const at = lines.map((line) => SRT_TIME.test(line)).indexOf(true);
        if (at < 0) continue;
        const t = (SRT_TIME.exec(lines[at]) as RegExpExecArray)
            .slice(1)
            .map(Number);
        const ms = (i: number) =>
            ((t[i] * 60 + t[i + 1]) * 60 + t[i + 2]) * 1000 + t[i + 3];
        const words = lines
            .slice(at + 1)
            .join('\n')
            .trim();
        if (words) cues.push({ start: ms(0), end: ms(4), at: 0, text: words });
    }
    return cues;
}

/** El servidor da los subtítulos numerados, sin decir el idioma: se mira el texto. */
const COMMON: [string, RegExp][] = [
    ['spa', /\b(que|los|una|por|pero|está|qué|esto|muy)\b/gi],
    ['eng', /\b(the|you|and|that|what|this|have|with)\b/gi],
    ['fre', /\b(les|vous|est|pas|une|c'est|dans|avec)\b/gi],
    ['por', /\b(não|você|uma|isso|está|com|mas|ele)\b/gi],
    ['ita', /\b(che|non|sono|una|cosa|perché|della|questo)\b/gi],
    ['ger', /\b(ich|nicht|das|und|ist|sie|wir|ein)\b/gi],
];
function guessLanguage(cues: MkvCue[]): string {
    const sample = cues
        .slice(0, 400)
        .map((c) => c.text)
        .join(' ');
    let best = '';
    let most = Math.max(3, cues.length / 20);
    for (const [language, words] of COMMON) {
        const count = (sample.match(words) ?? []).length;
        if (count > most) [best, most] = [language, count];
    }
    return best;
}

/** Los subtítulos sueltos que da el servidor (uno por fichero, ya enteros). */
export class ServerSubtitles implements FileSubtitles {
    readonly kind = 'srt';
    readonly tracks: MkvTrack[] = [];

    add(number: number, cues: MkvCue[]): void {
        this.tracks.push({
            number,
            codec: 'srt',
            language: guessLanguage(cues),
            name: '',
            // Los forzados son solo las frases en otro idioma: muy pocas.
            forced: cues.length < 60,
            readable: true,
            cues,
            zlib: false,
            prefix: null,
        });
    }

    loadNext(): Promise<boolean> {
        return Promise.resolve(false);
    }
}

// ------------------------------------------------------------------------ mp4

/** El índice de una película larga puede pasar de 6 MB; más, no merece la pena. */
const MAX_MOOV = 16 * 1024 * 1024;
const name4 = (b: Uint8Array, at: number) =>
    String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const u32 = (b: Uint8Array, at: number) =>
    b[at] * 0x1000000 + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]);
const u64 = (b: Uint8Array, at: number) =>
    u32(b, at) * 0x100000000 + u32(b, at + 4);

interface Box {
    name: string;
    data: number;
    end: number;
}
function box(b: Uint8Array, at: number): Box | null {
    if (at + 16 > b.length) return null;
    const size = u32(b, at);
    const long = size === 1;
    const length = long ? u64(b, at + 8) : size;
    if (length < 8)
        return size === 0
            ? { name: name4(b, at + 4), data: at + 8, end: Infinity }
            : null;
    return {
        name: name4(b, at + 4),
        data: at + (long ? 16 : 8),
        end: at + length,
    };
}
/** La primera caja que hay al bajar por esos nombres («mdia», «minf»…). */
function inside(b: Uint8Array, parent: Box, ...names: string[]): Box | null {
    let current: Box | null = parent;
    for (const name of names) {
        const found: Box | null =
            current && boxes(b, current).filter((x) => x.name === name)[0];
        current = found ?? null;
    }
    return current;
}
function boxes(b: Uint8Array, parent: Box): Box[] {
    const list: Box[] = [];
    for (let at = parent.data; at + 8 <= parent.end;) {
        // Las cajas del final pueden medir solo 8 bytes: se mira con margen.
        const size = u32(b, at);
        const one = at + 16 <= b.length ? box(b, at) : null;
        if (!one || size < 8 || one.end > parent.end) break;
        list.push(one);
        at = one.end;
    }
    return list;
}

export class Mp4Subtitles implements FileSubtitles {
    readonly kind = 'mp4';
    readonly tracks: MkvTrack[] = [];
    private sizes = new Map<MkvCue, number>();

    private constructor(private read: ReadBytes) {}

    static async open(
        read: ReadBytes,
        head: Uint8Array
    ): Promise<Mp4Subtitles> {
        const file = new Mp4Subtitles(read);
        let at = 0;
        // ftyp, (free), mdat enorme y moov, o moov antes: se va saltando de una a otra.
        for (let step = 0; step < 12; step++) {
            const part =
                at + 16 <= head.length
                    ? head.subarray(at, at + 16)
                    : await read(at, 16);
            const one = box(part, 0);
            if (!one) break;
            if (one.name !== 'moov') {
                at += one.end;
                continue;
            }
            if (one.end > MAX_MOOV)
                throw new Error('índice mp4 demasiado grande');
            const moov =
                at + one.end <= head.length
                    ? head.subarray(at, at + one.end)
                    : await read(at, one.end);
            for (const trak of boxes(moov, { ...one, end: moov.length }))
                if (trak.name === 'trak') file.addTrack(moov, trak);
            return file;
        }
        throw new Error('mp4 sin índice');
    }

    private addTrack(b: Uint8Array, trak: Box): void {
        const mdia = inside(b, trak, 'mdia');
        const handler = mdia && inside(b, mdia, 'hdlr');
        const mdhd = mdia && inside(b, mdia, 'mdhd');
        const stbl = mdia && inside(b, mdia, 'minf', 'stbl');
        if (!mdia || !handler || !mdhd || !stbl) return;
        if (!/^(sbtl|text|subt|subp|clcp)$/.test(name4(b, handler.data + 8)))
            return;
        const table = (name: string) => inside(b, stbl, name);
        const stsd = table('stsd');
        const codec = stsd ? name4(b, stsd.data + 12) : '';
        const wide = b[mdhd.data] === 1;
        const scale = u32(b, mdhd.data + (wide ? 20 : 12));
        const packed = u32(b, mdhd.data + (wide ? 32 : 20)) >>> 16;
        const track: MkvTrack = {
            number: this.tracks.length,
            codec,
            language: [10, 5, 0]
                .map((n) => String.fromCharCode(((packed >> n) & 31) + 0x60))
                .join(''),
            name: '',
            forced: false,
            readable: false,
            cues: [],
            zlib: false,
            prefix: null,
        };
        // tx3g: las marcas de «forzado» van en la descripción de la muestra.
        if (codec === 'tx3g' && stsd)
            track.forced = (u32(b, stsd.data + 24) & 0xc0000000) !== 0;
        this.tracks.push(track);

        const stts = table('stts');
        const stsz = table('stsz');
        const stsc = table('stsc');
        const chunks = table('stco') ?? table('co64');
        if (!stts || !stsz || !stsc || !chunks || !scale) return;
        const fixed = u32(b, stsz.data + 4);
        const total = u32(b, stsz.data + 8);
        const size = (i: number) => fixed || u32(b, stsz.data + 12 + i * 4);
        const times: number[] = [];
        let clock = 0;
        for (
            let i = 0;
            i < u32(b, stts.data + 4) && times.length <= total;
            i++
        ) {
            const delta = u32(b, stts.data + 12 + i * 8);
            for (
                let n = u32(b, stts.data + 8 + i * 8);
                n > 0 && times.length <= total;
                n--
            ) {
                times.push(clock);
                clock += delta;
            }
        }
        times.push(clock);
        const runs = u32(b, stsc.data + 4);
        const count = u32(b, chunks.data + 4);
        let sample = 0;
        for (let run = 0; run < runs; run++) {
            const at = stsc.data + 8 + run * 12;
            const until = run + 1 < runs ? u32(b, at + 12) - 1 : count;
            for (let c = u32(b, at) - 1; c < until && c < count; c++) {
                let offset =
                    chunks.name === 'co64'
                        ? u64(b, chunks.data + 8 + c * 8)
                        : u32(b, chunks.data + 8 + c * 4);
                for (
                    let n = u32(b, at + 4);
                    n > 0 && sample < total;
                    n--, sample++
                ) {
                    const length = size(sample);
                    // Entre frase y frase hay muestras vacías (2 bytes a cero).
                    if (length > 2) {
                        const cue: MkvCue = {
                            start: (times[sample] / scale) * 1000,
                            end:
                                ((times[sample + 1] ?? times[sample]) / scale) *
                                1000,
                            at: offset,
                        };
                        this.sizes.set(cue, length);
                        track.cues.push(cue);
                    }
                    offset += length;
                }
            }
        }
        track.readable = codec === 'tx3g' && track.cues.length > 0;
    }

    async loadNext(
        track: MkvTrack,
        from: number,
        to: number
    ): Promise<boolean> {
        const cue = track.cues.filter(
            (c) => c.text === undefined && c.start >= from && c.start <= to
        )[0];
        if (!cue) return false;
        const near = track.cues.filter(
            (c) =>
                c.text === undefined &&
                c.at >= cue.at &&
                c.at < cue.at + 32 * 1024
        );
        const end = Math.max(
            ...near.map((c) => c.at + (this.sizes.get(c) ?? 0))
        );
        const piece = await this.read(cue.at, end - cue.at);
        for (const c of near) {
            const at = c.at - cue.at;
            const length = (piece[at] << 8) | piece[at + 1];
            c.text = utf8(piece.subarray(at + 2, at + 2 + length));
        }
        return true;
    }
}

// ------------------------------------------------------------ descomprimir

const LENGTHS = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67,
    83, 99, 115, 131, 163, 195, 227, 258,
];
const LENGTH_BITS = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5,
    5, 5, 5, 0,
];
const DISTANCES = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513,
    769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const ORDER = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

/** Descomprime (deflate): las teles de antes de 2020 no traen DecompressionStream. */
export function inflate(source: Uint8Array): Uint8Array {
    const out: number[] = [];
    let at = 0;
    let bit = 0;
    const bits = (n: number) => {
        let value = 0;
        for (let i = 0; i < n; i++) {
            if (at >= source.length) throw new Error('cortado');
            value |= ((source[at] >> bit) & 1) << i;
            if (++bit === 8) {
                bit = 0;
                at++;
            }
        }
        return value;
    };
    const table = (lengths: number[]) => {
        const count = new Array<number>(16).fill(0);
        lengths.forEach((l) => count[l]++);
        count[0] = 0;
        const next = [0, 0];
        for (let i = 1; i < 15; i++) next[i + 1] = next[i] + count[i];
        const symbols: number[] = [];
        lengths.forEach((l, s) => l && (symbols[next[l]++] = s));
        return { count, symbols };
    };
    const symbol = (t: { count: number[]; symbols: number[] }) => {
        let code = 0;
        let first = 0;
        let index = 0;
        for (let l = 1; l < 16; l++) {
            code |= bits(1);
            if (code - t.count[l] < first)
                return t.symbols[index + code - first];
            index += t.count[l];
            first = (first + t.count[l]) << 1;
            code <<= 1;
        }
        throw new Error('dañado');
    };
    for (let last = 0; !last;) {
        last = bits(1);
        const type = bits(2);
        if (type === 0) {
            if (bit) {
                bit = 0;
                at++;
            }
            const length = source[at] | (source[at + 1] << 8);
            at += 4;
            for (let i = 0; i < length; i++) out.push(source[at++]);
            continue;
        }
        if (type === 3) throw new Error('dañado');
        let codes: number[] = [];
        let distances: number[] = [];
        if (type === 1) {
            for (let i = 0; i < 288; i++)
                codes.push(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
            distances = new Array<number>(30).fill(5);
        } else {
            const literals = bits(5) + 257;
            const total = literals + bits(5) + 1;
            const small = new Array<number>(19).fill(0);
            const used = bits(4) + 4;
            for (let i = 0; i < used; i++) small[ORDER[i]] = bits(3);
            const t = table(small);
            const all: number[] = [];
            while (all.length < total) {
                const s = symbol(t);
                if (s < 16) all.push(s);
                else {
                    const value = s === 16 ? all[all.length - 1] : 0;
                    let times =
                        s === 16
                            ? 3 + bits(2)
                            : s === 17
                              ? 3 + bits(3)
                              : 11 + bits(7);
                    while (times--) all.push(value);
                }
            }
            codes = all.slice(0, literals);
            distances = all.slice(literals);
        }
        const main = table(codes);
        const far = table(distances);
        for (;;) {
            const s = symbol(main);
            if (s === 256) break;
            if (s < 256) {
                out.push(s);
                continue;
            }
            const length = LENGTHS[s - 257] + bits(LENGTH_BITS[s - 257]);
            const d = symbol(far);
            const distance = DISTANCES[d] + bits(d < 2 ? 0 : (d >> 1) - 1);
            for (let i = 0; i < length; i++)
                out.push(out[out.length - distance]);
        }
    }
    return Uint8Array.from(out);
}
