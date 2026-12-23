/**
 * Películas y series en .mkv en el iPhone. Safari no abre ese envoltorio, pero sí casi todo lo que
 * lleva dentro (H.264, HEVC, AAC, Dolby). Aquí se lee el fichero a medida que se ve, directo del
 * servidor, y se cambia el envoltorio a MP4 por trozos. No se vuelve a codificar nada: ni pierde
 * calidad ni calienta el móvil.
 *
 * Imagen y sonido van en dos búferes, cada uno contando desde cero y colocado con `timestampOffset`:
 * así se puede empezar en cualquier minuto y cambiar de idioma.
 *
 * mediabunny lee el MKV y escribe la cabecera del MP4; los trozos los escribe `fragment()`. Los de
 * mediabunny van de imagen completa a imagen completa, y en muchas películas hay una cada 10 segundos:
 * había que bajar 10 segundos enteros antes de ver nada, en cada salto.
 */
import {
    ALL_FORMATS,
    AppendOnlyStreamTarget,
    EncodedAudioPacketSource,
    type EncodedPacket,
    EncodedPacketSink,
    EncodedVideoPacketSource,
    Input,
    type InputAudioTrack,
    type InputVideoTrack,
    Mp4OutputFormat,
    Output,
    UrlSource,
} from 'mediabunny';
import { MkvSubtitles, type MkvCue, type MkvSubtitle } from './mkv-subs';

/**
 * Segundos que se tienen por delante, y los que se guardan de lo ya visto. Se carga hasta AHEAD y no se vuelve
 * a pedir hasta que quedan REFILL: así son pocas peticiones largas en vez de muchas pequeñas.
 */
const AHEAD = 45;
const REFILL = 20;
const BEHIND = 20;
/** Lo que se carga por delante nunca pasa de esto: al iPhone no le cabe mucho más. */
const AHEAD_BYTES = 40e6;
/** Imágenes que pueden venir desordenadas (lo máximo que admiten H.264 y HEVC). */
const REORDER = 16;
/** Segundos por trozo. El primero es más corto, para arrancar antes. */
const PIECE = 1;
const FIRST_PIECE = 0.4;

export interface MkvAudio {
    index: number;
    language: string;
    name: string;
    codec: string;
    channels: number;
    /** Este aparato sabe reproducirlo (DTS y TrueHD, por ejemplo, no). */
    playable: boolean;
}
export interface MkvInfo {
    duration: number;
    width: number;
    height: number;
    video: string;
    videoPlayable: boolean;
    audios: MkvAudio[];
    subtitles: MkvSubtitle[];
}

type MediaSourceClass = typeof MediaSource;
const scope = globalThis as unknown as { ManagedMediaSource?: MediaSourceClass; MediaSource?: MediaSourceClass };
const Source = scope.ManagedMediaSource ?? scope.MediaSource;
export const canPlayMkv = (): boolean => !!Source;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Un búfer del reproductor: las órdenes van de una en una, que es como las admite. */
class Track {
    private queue: Promise<unknown> = Promise.resolve();
    constructor(
        readonly buffer: SourceBuffer,
        private readonly alive: () => boolean
    ) {}
    private run(order: () => void): Promise<void> {
        const turn = this.queue.then(async () => {
            if (!this.alive()) return;
            await new Promise<void>((done, fail) => {
                const end = (error?: Error) => {
                    this.buffer.removeEventListener('updateend', ok);
                    this.buffer.removeEventListener('error', bad);
                    if (error) fail(error);
                    else done();
                };
                const ok = () => end();
                const bad = () => end(new Error('el reproductor no admite este vídeo'));
                this.buffer.addEventListener('updateend', ok);
                this.buffer.addEventListener('error', bad);
                try {
                    order();
                    if (!this.buffer.updating) end();
                } catch (error) {
                    end(error as Error);
                }
            });
        });
        this.queue = turn.catch(() => undefined);
        return turn;
    }
    /** Si al iPhone no le cabe más, se tira lo ya visto (`old`) y se espera a que haya sitio. */
    async append(data: Uint8Array, current: () => boolean, old: () => number): Promise<void> {
        while (current()) {
            try {
                await this.run(() => {
                    if (current()) this.buffer.appendBuffer(data as BufferSource);
                });
                this.noRoom = false;
                return;
            } catch (error) {
                if ((error as Error).name !== 'QuotaExceededError') throw error;
                this.full++;
                this.noRoom = true;
                await this.remove(0, old());
                await sleep(500);
            } finally {
                if (!current()) this.noRoom = false;
            }
        }
    }
    /** Veces que se ha llenado, y si ahora mismo está esperando sitio. */
    full = 0;
    noRoom = false;
    remove(from: number, to: number): Promise<void> {
        return this.run(() => {
            if (to > from) this.buffer.remove(from, to);
        });
    }
    /** Empieza de cero en `at`: lo de antes ya no vale. Si entre tanto ha habido otro salto, no toca nada. */
    async restart(at: number, type: string, current: () => boolean): Promise<void> {
        await this.run(() => {
            if (current()) this.buffer.remove(0, Infinity);
        });
        await this.run(() => {
            if (!current()) return;
            this.buffer.abort();
            this.buffer.changeType?.(type);
            this.buffer.timestampOffset = at;
        });
    }
}

export class MkvPlayer {
    info!: MkvInfo;
    audio = -1;
    /** Un fallo que no tiene arreglo aquí: quien llama puede ofrecer VLC. */
    onError: (error: Error) => void = () => undefined;

    /** Cada frase, según se va leyendo la película: puede llegar antes o después de `start`. */
    onCue: (subtitle: number, cue: MkvCue) => void = () => undefined;

    private readonly subtitles = new MkvSubtitles();
    private readonly input: Input;
    private videoTrack!: InputVideoTrack;
    private audioTracks: InputAudioTrack[] = [];
    private media: MediaSource | null = null;
    private url = '';
    private picture!: Track;
    private sound: Track | null = null;
    /** Cada salto o cambio de idioma sube el turno; lo que siga leyendo del anterior se para. */
    private turn = 0;
    /** Hasta dónde se ha pasado al reproductor en este turno, y desde dónde. */
    private from = 0;
    private closed = false;
    private stuck = 0;
    private timer = 0;
    /** Minutos en que hay una imagen completa: solo se puede tirar lo anterior a una de ellas. */
    private keys: number[] = [];
    private frozen = { time: 0, frames: 0, seconds: 0, tries: 0 };
    private loads = 0;
    private cramped = 0;
    private tries = 0;
    private bytes = 0;

    constructor(
        private readonly element: HTMLVideoElement,
        url: string
    ) {
        this.input = new Input({
            // Una sola conexión: las líneas suelen tener una o dos.
            source: new UrlSource(url, {
                parallelism: 1,
                maxCacheSize: 24 * 1024 * 1024,
                getRetryDelay: (tries) => (this.closed || tries >= 5 ? null : Math.min(1 + tries, 4)),
            }),
            formats: ALL_FORMATS,
        });
    }

    private readonly begun = performance.now();
    /** Lee solo la cabecera del fichero. */
    async open(): Promise<MkvInfo> {
        this.subtitles.onCue = (index, cue) => this.onCue(index, cue);
        await this.subtitles.attach(this.input).catch(() => undefined);
        const video = await this.input.getPrimaryVideoTrack();
        if (!video) throw new Error('el fichero no trae imagen');
        this.videoTrack = video;
        this.audioTracks = await this.input.getAudioTracks();
        const videoType = await this.type(video);
        const audios = await Promise.all(
            this.audioTracks.map(async (track, index): Promise<MkvAudio> => ({
                index,
                language: await track.getLanguageCode(),
                name: (await track.getName()) ?? '',
                codec: (await track.getCodec()) ?? 'desconocido',
                channels: await track.getNumberOfChannels(),
                playable: supported(await this.type(track)),
            }))
        );
        this.info = {
            duration: (await this.input.getDurationFromMetadata()) ?? (await this.input.computeDuration()),
            width: await video.getDisplayWidth(),
            height: await video.getDisplayHeight(),
            video: (await video.getCodec()) ?? 'desconocido',
            videoPlayable: supported(videoType),
            audios,
            subtitles: this.subtitles.list,
        };
        return this.info;
    }

    private async type(track: InputVideoTrack | InputAudioTrack): Promise<string> {
        const codec = await track.getCodecParameterString();
        if (!codec) return '';
        // Dentro del MP4 se escribe siempre hvc1, que es el que quiere Apple.
        return `${track.isVideoTrack() ? 'video' : 'audio'}/mp4; codecs="${codec.replace(/^hev1/, 'hvc1')}"`;
    }

    /** Empieza a verse desde `at` segundos con la pista de audio elegida (-1: sin sonido). */
    async start(at = 0, audio = this.bestAudio()): Promise<void> {
        if (!Source) throw new Error('hace falta iOS 17.1 o más');
        if (!this.info.videoPlayable) throw new Error(`este aparato no puede con el vídeo ${this.info.video}`);
        const media = new Source();
        this.media = media;
        this.audio = audio;
        // El iPhone solo da este reproductor si la página renuncia a AirPlay en él.
        this.element.disableRemotePlayback = true;
        this.url = URL.createObjectURL(media);
        const opened = new Promise<void>((done) => media.addEventListener('sourceopen', () => done(), { once: true }));
        this.element.src = this.url;
        await opened;
        if (this.closed) return;
        media.duration = this.info.duration;
        const alive = () => !this.closed && media.readyState !== 'closed';
        this.picture = new Track(media.addSourceBuffer(await this.type(this.videoTrack)), alive);
        if (audio >= 0) this.sound = new Track(media.addSourceBuffer(await this.type(this.audioTracks[audio])), alive);
        this.element.addEventListener('seeking', this.onSeeking);
        this.timer = window.setInterval(() => this.watch(), 1000);
        if (at > 0) this.element.currentTime = at;
        void this.load(at);
        // Cambiar de vídeo lo deja en pausa. Si el iPhone no deja arrancar solo, queda el botón de siempre.
        this.element.play().catch(() => undefined);
    }

    /** El español primero; si no, el que marque el fichero. */
    bestAudio(language = /^(es|spa|esp|cas)/i): number {
        const ok = this.info.audios.filter((a) => a.playable);
        return (ok.find((a) => language.test(a.language)) ?? ok[0])?.index ?? -1;
    }

    setAudio(index: number): void {
        if (index === this.audio || !this.sound || !this.info.audios[index]?.playable) return;
        this.audio = index;
        void this.load(this.element.currentTime);
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.turn++;
        clearInterval(this.timer);
        this.element.removeEventListener('seeking', this.onSeeking);
        this.input.dispose();
        if (this.url) URL.revokeObjectURL(this.url);
    }

    private readonly onSeeking = () => {
        // Empezar en un minuto concreto también avisa de un salto: ya se está cargando.
        if (Math.abs(this.element.currentTime - this.target) < 0.5) return;
        if (this.aheadOf(this.element.currentTime) <= 0) void this.load(this.element.currentTime);
    };

    /** Segundos seguidos que ya hay desde `at` (imagen y sonido a la vez). */
    private aheadOf(at: number): number {
        const { buffered } = this.element;
        for (let i = 0; i < buffered.length; i++)
            if (at >= buffered.start(i) - 0.3 && at < buffered.end(i)) return buffered.end(i) - at;
        return 0;
    }

    private watch(): void {
        const { element } = this;
        const now = element.currentTime;
        if (this.skipGap(now) || this.unfreeze(now)) return;
        // El iPhone puede tirar trozos ya cargados si anda justo de memoria: si falta el que toca, se vuelve a pedir.
        const cramped = this.picture.noRoom || !!this.sound?.noRoom;
        const waiting = !element.ended && now < this.info.duration - 1 && this.aheadOf(now) < 0.2 && (this.sent > now + 1 || cramped);
        this.stuck = waiting ? this.stuck + 1 : 0;
        if (this.stuck < 3) return;
        this.stuck = 0;
        // No le cabe ni lo justo para seguir: volver a cargar lo mismo no lo arregla.
        this.tries = cramped && now - this.cramped < 5 ? this.tries + 1 : 0;
        this.cramped = now;
        if (this.tries > 1) return this.fail(new Error('al iPhone no le cabe esta película'));
        void this.load(now);
    }

    /** Ficheros en los que la imagen o el sonido empiezan un poco tarde, o les falta un trozo: Safari se queda esperando. */
    private skipGap(now: number): boolean {
        const { element } = this;
        if (element.seeking && element.readyState > 1 && this.stuck) return false;
        if (this.aheadOf(now) > 0) return false;
        const { buffered } = element;
        for (let i = 0; i < buffered.length; i++) {
            const start = buffered.start(i);
            if (start <= now || start - now > 5 || start - now < 0.001) continue;
            element.currentTime = start + 0.02;
            return true;
        }
        return false;
    }

    /** Suena pero la imagen se ha quedado parada: se vuelve a cargar por donde va. */
    private unfreeze(now: number): boolean {
        const { element, frozen } = this;
        const frames = element.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
        const step = now - frozen.time;
        const still =
            frames > 0 && frames === frozen.frames && step > 0.5 && step < 3 &&
            !element.paused && !element.seeking && document.visibilityState === 'visible';
        frozen.seconds = still ? frozen.seconds + 1 : 0;
        frozen.time = now;
        frozen.frames = frames;
        if (frozen.seconds < 3 || frozen.tries >= 3) return false;
        frozen.seconds = 0;
        frozen.tries++;
        void this.load(now);
        return true;
    }

    /** Hasta dónde se ha leído y hasta dónde se ha entregado ya al reproductor. */
    private passed = 0;
    private sent = 0;
    /** Donde se pidió empezar este turno. */
    private target = -1;

    /** Para mirar qué ha pasado cuando algo no va. No lleva nada del servidor. */
    state(): string {
        const { element, info } = this;
        const f = (n: number) => n.toFixed(1);
        const parts = Array.from({ length: element.buffered.length }, (_, i) => `${f(element.buffered.start(i))}-${f(element.buffered.end(i))}`);
        const gaps = this.keys.slice(1).map((key, i) => key - this.keys[i]);
        const own = (track: Track | null) =>
            track ? Array.from({ length: track.buffer.buffered.length }, (_, i) => f(track.buffer.buffered.start(i))).join('/') || 'nada' : 'no hay';
        return [
            `va por ${f(element.currentTime)}`,
            `listo ${element.readyState}`,
            `cargado ${parts.join(', ') || 'nada'}`,
            `imagen desde ${own(this.picture)}`,
            `sonido desde ${own(this.sound)}`,
            `leído ${f(this.passed)}`,
            `entregado ${f(this.sent)}`,
            `imagen completa cada ${gaps.length ? f(Math.max(...gaps)) : '?'}`,
            `${f(this.bytes / 1e6)} MB`,
            `cargas ${this.loads}`,
            `lleno ${this.picture?.full ?? 0}`,
            `parada ${this.frozen.tries}`,
            `imágenes ${element.getVideoPlaybackQuality?.().totalVideoFrames ?? '?'}`,
            `dura ${f(info.duration)}`,
        ].join(' · ');
    }

    private fail(error: Error): void {
        this.turn++;
        this.onError(error);
    }

    private async load(at: number): Promise<void> {
        this.target = at;
        this.loads++;
        const turn = ++this.turn;
        const current = () => turn === this.turn && !this.closed;
        try {
            await this.pump(Math.min(at, Math.max(0, this.info.duration - 1)), current);
        } catch (error) {
            if (current()) this.fail(error as Error);
        }
    }

    private async pump(at: number, current: () => boolean): Promise<void> {
        const videoSink = new EncodedPacketSink(this.videoTrack);
        // Desde el principio se pide la primera sin buscar: buscar lee varios segundos de más.
        const key = (at > 0.5 ? await videoSink.getKeyPacket(at) : null) ?? (await videoSink.getFirstKeyPacket());
        if (!key) throw new Error('no se encuentra la imagen');
        if (!current()) return;
        this.from = this.passed = this.sent = key.timestamp;
        this.keys = [];
        this.bytes = 0;

        const lanes = [await this.lane(this.videoTrack, this.picture, key, current)];
        const track = this.audioTracks[this.audio];
        if (track && this.sound) {
            const sink = new EncodedPacketSink(track);
            const first = (at > 0.5 ? await sink.getPacket(key.timestamp) : null) ?? (await sink.getFirstPacket());
            if (!current()) return;
            if (first) lanes.push(await this.lane(track, this.sound, first, current));
        }

        while (current()) {
            const lane = lanes.filter((l) => l.next).sort((a, b) => a.at - b.at)[0];
            if (!lane) break;
            await lane.step();
            this.passed = Math.min(...lanes.map((l) => (l.next ? l.at : this.info.duration)));
            this.sent = Math.min(...lanes.map((l) => (l.next ? l.sent : this.info.duration)));
            // Con bastante por delante, se espera. La hora sale de lo que se está viendo.
            const ahead = () => this.passed - Math.max(this.element.currentTime, this.from);
            const most = Math.min(AHEAD, (AHEAD_BYTES * (this.passed - this.from)) / (this.bytes || 1));
            if (lanes.some((l) => l.next) && ahead() > Math.max(4, most))
                while (current() && ahead() > Math.max(3, Math.min(REFILL, most / 2))) {
                    await this.tidy();
                    await sleep(500);
                }
        }
        if (!current()) return;
        await Promise.all(lanes.map((l) => l.end()));
        if (current() && this.media?.readyState === 'open') this.media.endOfStream();
    }

    /**
     * Lo que se puede tirar sin estropear lo que se está viendo. Al quitar una imagen el navegador quita también
     * las que dependen de ella, hasta la siguiente completa: si se corta por en medio, la película sigue sonando
     * con la imagen parada. El segundo de margen es por las que se ven antes que la completa y dependen de ella.
     */
    private old(seconds: number): number {
        const key = this.keys.findLast((time) => time <= this.element.currentTime - seconds);
        return key === undefined ? 0 : Math.max(0, key - 1);
    }

    private async tidy(): Promise<void> {
        const old = this.old(BEHIND);
        const { buffered } = this.element;
        if (!buffered.length || buffered.start(0) > old - 10) return;
        await Promise.all([this.picture.remove(0, old), this.sound?.remove(0, old)]);
    }

    /** Una pista en marcha: lee sus imágenes o su sonido, los envuelve en trozos de MP4 y se los pasa a su búfer. */
    private async lane(track: InputVideoTrack | InputAudioTrack, target: Track, first: EncodedPacket, current: () => boolean) {
        const start = first.timestamp;
        const isVideo = track.isVideoTrack();
        const header = await mp4Header(track, first);
        const packets = new EncodedPacketSink(track).packets(first);
        const read = async () => (await packets.next()).value as EncodedPacket | undefined;

        // Las imágenes vienen en el orden en que se descodifican, no en el que se ven. La hora de descodificar
        // no está en el MKV: es la que toca al ordenarlas, y para saberla hay que mirar unas pocas más allá.
        const depth = isVideo ? REORDER : 1;
        const waiting: EncodedPacket[] = [];
        let next = await read();
        const take = async () => {
            const packet = next;
            if (!packet) return;
            // Tras un salto puede haber imágenes sueltas de antes del punto de entrada: no se pueden ver.
            if (packet.timestamp >= start) waiting.push(packet);
            next = await read();
        };
        while (next && waiting.length <= depth) await take();
        const order = waiting.map((packet) => packet.timestamp).sort((a, b) => a - b);
        const delay = Math.max(0, ...waiting.map((packet, i) => order[i] - packet.timestamp));

        await target.restart(start - delay, await this.type(track), current);
        await target.append(header.data, current, () => 0);

        const ticks = (seconds: number) => Math.round((seconds - start) * header.scale);
        let last = -1;
        let piece: Sample[] = [];
        let number = 0;
        const flush = async (until: number) => {
            if (!piece.length) return;
            piece[piece.length - 1].duration = Math.max(1, until - piece[piece.length - 1].decode);
            const data = fragment(++number, header.id, piece);
            piece = [];
            if (isVideo) this.bytes += data.length;
            await target.append(data, current, () => (isVideo ? this.old(1) : this.element.currentTime - 1));
            lane.sent = start + until / header.scale;
        };
        /** La primera de las que esperan ya tiene hora: pasa al trozo que se está formando. */
        const settle = async () => {
            const packet = waiting.shift();
            if (!packet) return;
            const earliest = order.shift() ?? packet.timestamp;
            const decode = Math.max(last + 1, ticks(earliest));
            if (piece.length) piece[piece.length - 1].duration = decode - piece[piece.length - 1].decode;
            if (piece.length && decode - piece[0].decode >= (number ? PIECE : FIRST_PIECE) * header.scale) await flush(decode);
            last = decode;
            const key = !isVideo || packet.type === 'key';
            if (isVideo && key) this.keys.push(packet.timestamp);
            piece.push({ data: packet.data, decode, show: ticks(packet.timestamp + delay), key, duration: 1 });
        };

        const lane = {
            at: start,
            sent: start,
            get next() {
                return next;
            },
            step: async () => {
                const size = waiting.length;
                await take();
                if (waiting.length > size) {
                    const { timestamp } = waiting[waiting.length - 1];
                    order.splice(order.findLastIndex((other) => other <= timestamp) + 1, 0, timestamp);
                    lane.at = Math.max(lane.at, timestamp);
                }
                if (waiting.length > depth) await settle();
            },
            end: async () => {
                while (waiting.length && current()) await settle();
                const usual = piece.length > 1 ? piece[0].duration : header.scale / 25;
                await flush(last + Math.round(usual));
            },
        };
        return lane;
    }
}

interface Sample {
    data: Uint8Array;
    decode: number;
    show: number;
    duration: number;
    key: boolean;
}

/** La cabecera del MP4 (ftyp y moov) para esta pista. La escribe mediabunny a partir de una sola imagen. */
async function mp4Header(track: InputVideoTrack | InputAudioTrack, first: EncodedPacket) {
    const codec = (await track.getCodec()) as never;
    const parts: Uint8Array[] = [];
    const output = new Output({
        format: new Mp4OutputFormat({ fastStart: 'fragmented' }),
        target: new AppendOnlyStreamTarget(new WritableStream<Uint8Array>({ write: (data) => void parts.push(data.slice()) })),
    });
    const source = track.isVideoTrack() ? new EncodedVideoPacketSource(codec) : new EncodedAudioPacketSource(codec);
    if (source instanceof EncodedVideoPacketSource) output.addVideoTrack(source);
    else output.addAudioTrack(source);
    await output.start();
    await source.add(first.clone({ timestamp: 0 }), { decoderConfig: await track.getDecoderConfig() } as never);
    await output.finalize();

    const all = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
    const view = new DataView(all.buffer);
    const find = (name: string, from: number, to: number): [number, number] => {
        for (let at = from; at < to; at += view.getUint32(at))
            if (String.fromCharCode(...all.subarray(at + 4, at + 8)) === name) return [at + 8, at + view.getUint32(at)];
        throw new Error(`falta ${name}`);
    };
    const moov = find('moov', 0, all.length);
    const trak = find('trak', ...moov);
    const [mdhd] = find('mdhd', ...find('mdia', ...trak));
    const [tkhd] = find('tkhd', ...trak);
    return {
        data: all.slice(0, moov[1]),
        scale: view.getUint32(mdhd + (all[mdhd] ? 20 : 12)),
        id: view.getUint32(tkhd + (all[tkhd] ? 20 : 12)),
    };
}

/** Un trozo de MP4 (moof y mdat). */
function fragment(number: number, id: number, samples: Sample[]): Uint8Array {
    const trun = 20 + samples.length * 16;
    const traf = 8 + 16 + 20 + trun;
    const moof = 8 + 16 + traf;
    const size = moof + 8 + samples.reduce((sum, sample) => sum + sample.data.length, 0);
    const all = new Uint8Array(size);
    const view = new DataView(all.buffer);
    let at = 0;
    const word = (value: number) => {
        view.setUint32(at, value >>> 0);
        at += 4;
    };
    const box = (length: number, name: string) => {
        word(length);
        for (const letter of name) all[at++] = letter.charCodeAt(0);
    };
    box(moof, 'moof');
    box(16, 'mfhd');
    word(0);
    word(number);
    box(traf, 'traf');
    box(16, 'tfhd');
    word(0x020000); // las posiciones cuentan desde este moof
    word(id);
    box(20, 'tfdt');
    word(0x01000000);
    word(Math.floor(samples[0].decode / 2 ** 32));
    word(samples[0].decode);
    box(trun, 'trun');
    word(0x01000f01); // cada imagen con su duración, tamaño, tipo y desfase
    word(samples.length);
    word(moof + 8);
    for (const sample of samples) {
        word(sample.duration);
        word(sample.data.length);
        word(sample.key ? 0x02000000 : 0x01010000);
        word(sample.show - sample.decode);
    }
    box(size - moof, 'mdat');
    for (const sample of samples) {
        all.set(sample.data, at);
        at += sample.data.length;
    }
    return all;
}

function supported(type: string): boolean {
    return !!type && !!Source?.isTypeSupported(type);
}
