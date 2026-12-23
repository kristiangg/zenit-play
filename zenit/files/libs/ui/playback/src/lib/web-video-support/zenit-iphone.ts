import type { PlayerTrack } from '../player-controls/player-controls.model';

/**
 * Zenit Play en el iPhone: la web abierta desde la pantalla de inicio. Lo marca
 * `apps/web/src/zenit-iphone.ts` antes de arrancar.
 */
interface ZenitIphone {
    /** Idioma del audio elegido en Ajustes («es», «en»…); vacío, el del fichero. */
    audioLanguage(): string;
    /** Ajustes → Idioma: cuándo poner subtítulos y en qué idioma. */
    subtitles(): { mode: 'forced' | 'always' | 'off'; language: string };
}

const iphone = (): ZenitIphone | undefined =>
    (globalThis as { __zenitIphone?: ZenitIphone }).__zenitIphone;

export const isZenitIphone = (): boolean => !!iphone();

/** Lo que usa la app de `zenit-mkv.js` (rama principal: `iphone/src/zenit-mkv.ts`). */
interface MkvAudio {
    index: number;
    language: string;
    name: string;
    codec: string;
    channels: number;
    playable: boolean;
}
interface MkvSubtitle {
    index: number;
    language: string;
    name: string;
    forced: boolean;
    text: boolean;
}
interface MkvCue {
    start: number;
    end: number;
    text: string;
}
interface MkvPlayer {
    readonly info: {
        videoPlayable: boolean;
        audios: MkvAudio[];
        subtitles: MkvSubtitle[];
    };
    onCue: (subtitle: number, cue: MkvCue) => void;
    readonly audio: number;
    onError: (error: Error) => void;
    open(): Promise<unknown>;
    start(at: number, audio: number): Promise<void>;
    bestAudio(language?: RegExp): number;
    setAudio(index: number): void;
    close(): void;
}
interface MkvLibrary {
    canPlayMkv(): boolean;
    MkvPlayer: new (element: HTMLVideoElement, url: string) => MkvPlayer;
}

let library: Promise<MkvLibrary> | undefined;

/** Se pide solo la primera vez que hace falta: quien ve canales no lo descarga. */
function loadLibrary(): Promise<MkvLibrary> {
    library ??= new Promise<MkvLibrary>((done, fail) => {
        const script = document.createElement('script');
        script.src = 'zenit-mkv.js';
        script.onload = () =>
            done((globalThis as unknown as { ZenitMkv: MkvLibrary }).ZenitMkv);
        script.onerror = () => {
            library = undefined;
            script.remove();
            fail(new Error('zenit-mkv'));
        };
        document.head.append(script);
    });
    return library;
}

const LANGUAGES: Record<string, [name: string, codes: RegExp]> = {
    es: ['Español', /^(es|spa|esp|cas)/i],
    en: ['Inglés', /^(en|eng)/i],
    fr: ['Francés', /^(fr|fre|fra)/i],
    it: ['Italiano', /^(it|ita)/i],
    pt: ['Portugués', /^(pt|por)/i],
    de: ['Alemán', /^(de|ger|deu)/i],
    ca: ['Catalán', /^(ca|cat)/i],
};

export const zenitLanguageName = (code: string): string | undefined =>
    Object.values(LANGUAGES).find(([, codes]) => codes.test(code))?.[0];

function subtitleLabel(subtitle: MkvSubtitle, all: MkvSubtitle[]): string {
    const language =
        zenitLanguageName(subtitle.language) ??
        (subtitle.name || subtitle.language || `Pista ${subtitle.index + 1}`);
    if (subtitle.forced) return `${language} (forzados)`;
    const twins = all.filter((one) => one.language === subtitle.language);
    return twins.length > 1 && subtitle.name && subtitle.name !== language
        ? `${language} · ${subtitle.name}`
        : language;
}

/** Una pista por <video>: las que se añaden a mano no se pueden quitar. */
const ownTracks = new WeakMap<HTMLVideoElement, TextTrack>();
const isOwn = new WeakSet<TextTrack>();
/** La que usa el .mkv del iPhone: no es de las que trae el vídeo. */
export const isZenitTextTrack = (track: TextTrack): boolean => isOwn.has(track);

function ownTrack(video: HTMLVideoElement): TextTrack {
    let track = ownTracks.get(video);
    if (!track) {
        track = video.addTextTrack('subtitles', 'Zenit');
        ownTracks.set(video, track);
        isOwn.add(track);
    }
    return track;
}

function audioLabel(audio: MkvAudio): string {
    const unknown = !audio.language || audio.language === 'und';
    const language =
        zenitLanguageName(audio.language) ??
        (unknown ? audio.name || `Pista ${audio.index + 1}` : audio.language);
    return audio.channels > 2 ? `${language} (${audio.channels - 1}.1)` : language;
}

/** Fallo de lo que trae el fichero: este iPhone no puede con él. */
export class ZenitUnsupported extends Error {}

/**
 * Una película o serie en .mkv: Safari no abre ese envoltorio, así que se le
 * cambia a medida que se ve (sin volver a codificar) y se le pasa por trozos.
 */
export class ZenitMkvSession {
    private player: MkvPlayer | null = null;
    private closed = false;
    /** Lo leído hasta ahora de cada pista de subtítulos. */
    private readonly cues = new Map<number, MkvCue[]>();
    private subtitle = -1;

    constructor(
        private readonly video: HTMLVideoElement,
        private readonly url: string,
        private readonly events: {
            /** Ya se sabe qué audios trae. */
            ready: () => void;
            failed: (error: Error) => void;
        }
    ) {}

    async start(at: number): Promise<void> {
        try {
            const { MkvPlayer, canPlayMkv } = await loadLibrary();
            if (this.closed) return;
            if (!canPlayMkv()) throw new ZenitUnsupported('iOS');
            const player = new MkvPlayer(this.video, this.url);
            this.player = player;
            player.onError = (error) => this.fail(error);
            player.onCue = (index, cue) => this.addCue(index, cue);
            await player.open();
            if (this.closed) return;
            const { videoPlayable, audios } = player.info;
            if (!videoPlayable) throw new ZenitUnsupported('vídeo');
            // Con sonido que el iPhone no sabe leer (DTS, TrueHD) se vería mudo: mejor en VLC.
            if (audios.length && !audios.some((audio) => audio.playable))
                throw new ZenitUnsupported('sonido');
            const wanted = LANGUAGES[iphone()?.audioLanguage() ?? 'es'];
            const audio = player.bestAudio(wanted?.[1] ?? /(?!)/);
            this.setSubtitleTrack(this.wantedSubtitle(audio));
            await player.start(at, audio);
            if (!this.closed) this.events.ready();
        } catch (error) {
            this.fail(error as Error);
        }
    }

    getAudioTracks(): PlayerTrack[] {
        const player = this.player;
        if (!player?.info) return [];
        return player.info.audios
            .filter((audio) => audio.playable)
            .map((audio) => ({
                id: audio.index,
                label: audioLabel(audio),
                selected: audio.index === player.audio,
            }));
    }

    setAudioTrack(id: number): void {
        this.player?.setAudio(id);
    }

    getSubtitleTracks(): PlayerTrack[] {
        const all = this.textSubtitles();
        return all.map((subtitle) => ({
            id: subtitle.index,
            label: subtitleLabel(subtitle, all),
            selected: subtitle.index === this.subtitle,
        }));
    }

    setSubtitleTrack(id: number): void {
        this.subtitle = id;
        if (id < 0 && !ownTracks.has(this.video)) return;
        const track = ownTrack(this.video);
        // Con la pista apagada no deja tocar lo que tiene dentro.
        track.mode = 'hidden';
        for (const cue of Array.from(track.cues ?? [])) track.removeCue(cue);
        for (const cue of this.cues.get(id) ?? []) show(track, cue);
        track.mode = id < 0 ? 'disabled' : 'showing';
    }

    private textSubtitles(): MkvSubtitle[] {
        return (this.player?.info?.subtitles ?? []).filter((one) => one.text);
    }

    private addCue(index: number, cue: MkvCue): void {
        if (this.closed) return;
        const cues = this.cues.get(index);
        if (cues) cues.push(cue);
        else this.cues.set(index, [cue]);
        if (index === this.subtitle) show(ownTrack(this.video), cue);
    }

    /**
     * Lo mismo que en el Mac y en la tele: «forzados automáticos» pone los que
     * vienen marcados o, si hay dos en el idioma del audio, los primeros.
     */
    private wantedSubtitle(audio: number): number {
        const { mode, language } = iphone()?.subtitles() ?? {
            mode: 'forced',
            language: 'es',
        };
        const all = this.textSubtitles();
        if (mode === 'off') return -1;
        const inLanguage = (code: string) =>
            all.filter((one) =>
                (LANGUAGES[code]?.[1] ?? /(?!)/).test(one.language)
            );
        if (mode === 'always') {
            const same = inLanguage(language);
            return ([...same].reverse().find((one) => !one.forced) ?? same[0])?.index ?? -1;
        }
        const heard = this.player?.info.audios[audio]?.language ?? '';
        const code =
            Object.keys(LANGUAGES).find((key) => LANGUAGES[key][1].test(heard)) ??
            iphone()?.audioLanguage() ??
            'es';
        const same = inLanguage(code || 'es');
        return (
            same.find((one) => one.forced) ??
            (same.length > 1 ? same[0] : undefined)
        )?.index ?? -1;
    }

    close(): void {
        if (!this.closed) this.setSubtitleTrack(-1);
        this.closed = true;
        this.player?.close();
        this.player = null;
    }

    private fail(error: Error): void {
        if (this.closed) return;
        this.close();
        this.events.failed(error);
    }
}

function show(track: TextTrack, cue: MkvCue): void {
    track.addCue(new VTTCue(cue.start, cue.end, cue.text));
}

/** Abre el vídeo en VLC, si está instalado (es gratis en la App Store). */
export function openInVlc(url: string): void {
    location.href = `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}`;
}

/** Lo que se está viendo, para pasarlo a VLC desde la ventana flotante. */
let playing: { url: string; stop: () => void } | null = null;

export function zenitPlaying(url: string, stop: () => void): void {
    playing = { url, stop };
}

// Lo pide la descarga (apps/web/src/zenit-downloads-iphone.ts) antes de irse a
// VLC: muchas cuentas solo dejan una conexión.
if (typeof window !== 'undefined')
    window.addEventListener('zenit-stop-playing', () => playing?.stop());

/**
 * Abierta desde el icono, el iPhone no deja sacar el vídeo a una ventana
 * flotante aunque diga que sí (fallo de Apple, bugs.webkit.org 303885).
 */
export function zenitCannotFloat(video: HTMLVideoElement): boolean {
    const { webkitSupportsPresentationMode } = video as HTMLVideoElement & {
        webkitSupportsPresentationMode?: (mode: string) => boolean;
    };
    return (
        isZenitIphone() &&
        webkitSupportsPresentationMode?.call(video, 'picture-in-picture') !==
            true
    );
}

/** El botón de la ventana flotante: por qué no se puede y cómo hacerlo con VLC. */
export function zenitFloatingHelp(video: HTMLVideoElement): void {
    const host = video.closest<HTMLElement>('.web-player-view');
    if (!host || host.querySelector('.zenit-float')) return;
    const box = document.createElement('div');
    box.className = 'zenit-float';
    const card = box.appendChild(document.createElement('div'));
    card.setAttribute('role', 'dialog');
    card.appendChild(document.createElement('strong')).textContent =
        'Ventana flotante';
    card.appendChild(document.createElement('p')).textContent =
        'El iPhone no la permite en las apps que se abren desde un icono. En VLC (gratis en la App Store) sí: ábrelo ahí y toca su botón de ventana flotante.';
    const row = card.appendChild(document.createElement('div'));
    const button = (text: string, run: () => void) => {
        const node = row.appendChild(document.createElement('button'));
        node.type = 'button';
        node.textContent = text;
        node.addEventListener('click', (event) => {
            event.stopPropagation();
            box.remove();
            run();
        });
    };
    button('Ahora no', () => undefined);
    const current = playing;
    if (current)
        button('Abrir en VLC', () => {
            // Muchas cuentas solo dejan una conexión: primero se suelta la nuestra.
            current.stop();
            openInVlc(current.url);
        });
    host.append(box);
}
