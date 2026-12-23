/**
 * Películas y series en .mkv en el iPhone. Safari no abre ese envoltorio, pero sí casi todo lo que
 * lleva dentro (H.264, HEVC, AAC, Dolby). Aquí se lee el fichero a medida que se ve, directo del
 * servidor, y se cambia el envoltorio a MP4 por trozos. No se vuelve a codificar nada: ni pierde
 * calidad ni calienta el móvil.
 *
 * Imagen y sonido van en dos búferes, cada uno contando desde cero y colocado con `timestampOffset`:
 * así se puede empezar en cualquier minuto y cambiar de idioma.
 */
import {
    ALL_FORMATS,
    AppendOnlyStreamTarget,
    EncodedAudioPacketSource,
    EncodedPacket,
    EncodedPacketSink,
    EncodedVideoPacketSource,
    Input,
    type InputAudioTrack,
    type InputVideoTrack,
    Mp4OutputFormat,
    Output,
    UrlSource,
} from 'mediabunny';

/**
 * Segundos que se tienen por delante, y los que se guardan de lo ya visto. Se carga hasta AHEAD y no se vuelve
 * a pedir hasta que quedan REFILL: así son pocas peticiones largas en vez de muchas pequeñas.
 */
const AHEAD = 45;
const REFILL = 20;
const BEHIND = 20;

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
    /** Si al iPhone no le cabe más, se tira lo ya visto y se espera a que haya sitio. */
    async append(data: Uint8Array, current: () => boolean, now: () => number): Promise<void> {
        while (current()) {
            try {
                return await this.run(() => this.buffer.appendBuffer(data as BufferSource));
            } catch (error) {
                if ((error as Error).name !== 'QuotaExceededError') throw error;
                await this.remove(0, now() - 3);
                await sleep(1000);
            }
        }
    }
    remove(from: number, to: number): Promise<void> {
        return this.run(() => {
            if (to > from) this.buffer.remove(from, to);
        });
    }
    /** Empieza de cero en `at`: lo de antes ya no vale. */
    restart(at: number, type: string): Promise<void> {
        return this.remove(0, Infinity).then(() =>
            this.run(() => {
                this.buffer.abort();
                this.buffer.changeType?.(type);
                this.buffer.timestampOffset = at;
            })
        );
    }
}

export class MkvPlayer {
    info!: MkvInfo;
    audio = -1;
    /** Un fallo que no tiene arreglo aquí: quien llama puede ofrecer VLC. */
    onError: (error: Error) => void = () => undefined;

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

    /** Lee solo la cabecera del fichero. */
    async open(): Promise<MkvInfo> {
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
        if (this.aheadOf(this.element.currentTime) <= 0) void this.load(this.element.currentTime);
    };

    /** Segundos seguidos que ya hay desde `at` (imagen y sonido a la vez). */
    private aheadOf(at: number): number {
        const { buffered } = this.element;
        for (let i = 0; i < buffered.length; i++)
            if (at >= buffered.start(i) - 0.3 && at < buffered.end(i)) return buffered.end(i) - at;
        return 0;
    }

    /** El iPhone puede tirar trozos ya cargados si anda justo de memoria: si falta el que toca, se vuelve a pedir. */
    private watch(): void {
        const { element } = this;
        const now = element.currentTime;
        const waiting = !element.ended && now < this.info.duration - 1 && this.aheadOf(now) < 0.2 && this.passed > now + 1;
        this.stuck = waiting ? this.stuck + 1 : 0;
        if (this.stuck < 3) return;
        this.stuck = 0;
        void this.load(now);
    }
    private passed = 0;

    private async load(at: number): Promise<void> {
        const turn = ++this.turn;
        const current = () => turn === this.turn && !this.closed;
        try {
            await this.pump(Math.min(at, Math.max(0, this.info.duration - 1)), current);
        } catch (error) {
            if (current()) this.onError(error as Error);
        }
    }

    private async pump(at: number, current: () => boolean): Promise<void> {
        const videoSink = new EncodedPacketSink(this.videoTrack);
        const key = (await videoSink.getKeyPacket(at)) ?? (await videoSink.getFirstKeyPacket());
        if (!key) throw new Error('no se encuentra la imagen');
        if (!current()) return;
        this.from = key.timestamp;
        this.passed = key.timestamp;

        const picture = await this.lane(this.videoTrack, this.picture, key, current);
        const lanes = [picture];
        const track = this.audioTracks[this.audio];
        if (track && this.sound) {
            const first = await new EncodedPacketSink(track).getPacket(key.timestamp).then(
                async (packet) => packet ?? (await new EncodedPacketSink(track).getFirstPacket())
            );
            if (!current()) return;
            if (first) lanes.push(await this.lane(track, this.sound, first, current));
        }

        while (current()) {
            const lane = lanes.filter((l) => l.next).sort((a, b) => a.at - b.at)[0];
            if (!lane) break;
            await lane.step();
            this.passed = Math.min(...lanes.map((l) => (l.next ? l.at : this.info.duration)));
            // Con bastante por delante, se espera. La hora sale de lo que se está viendo.
            const ahead = () => this.passed - Math.max(this.element.currentTime, this.from);
            if (lanes.some((l) => l.next) && ahead() > AHEAD)
                while (current() && ahead() > REFILL) {
                    await this.tidy();
                    await sleep(500);
                }
        }
        if (!current()) return;
        await Promise.all(lanes.map((l) => l.end()));
        if (current() && this.media?.readyState === 'open') this.media.endOfStream();
    }

    private async tidy(): Promise<void> {
        const old = this.element.currentTime - BEHIND;
        const { buffered } = this.element;
        if (!buffered.length || buffered.start(0) > old - 10) return;
        await Promise.all([this.picture.remove(0, old), this.sound?.remove(0, old)]);
    }

    /** Una pista en marcha: lee sus trozos, los mete en un MP4 y se los pasa a su búfer. */
    private async lane(track: InputVideoTrack | InputAudioTrack, target: Track, first: EncodedPacket, current: () => boolean) {
        const start = first.timestamp;
        const isVideo = track.isVideoTrack();
        const codec = await track.getCodec();
        const config = await track.getDecoderConfig();
        await target.restart(start, await this.type(track));

        const output = new Output({
            format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1 }),
            target: new AppendOnlyStreamTarget(
                new WritableStream<Uint8Array>({
                    write: (data) => target.append(data.slice(), current, () => this.element.currentTime),
                })
            ),
        });
        const source = isVideo ? new EncodedVideoPacketSource(codec as never) : new EncodedAudioPacketSource(codec as never);
        if (isVideo) output.addVideoTrack(source as EncodedVideoPacketSource);
        else output.addAudioTrack(source as EncodedAudioPacketSource);
        await output.start();

        const packets = new EncodedPacketSink(track).packets(first);
        const lane = {
            at: start,
            next: (await packets.next()).value as EncodedPacket | undefined,
            step: async () => {
                const packet = lane.next;
                if (!packet) return;
                // Tras un salto puede haber imágenes sueltas de antes del punto de entrada: no se pueden ver.
                if (packet.timestamp >= start)
                    await source.add(packet.clone({ timestamp: packet.timestamp - start }), { decoderConfig: config } as never);
                lane.at = Math.max(lane.at, packet.timestamp);
                lane.next = (await packets.next()).value as EncodedPacket | undefined;
            },
            end: () => output.finalize(),
        };
        return lane;
    }
}

function supported(type: string): boolean {
    return !!type && !!Source?.isTypeSupported(type);
}
