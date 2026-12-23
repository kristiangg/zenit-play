import type { PlayerTrack } from '../player-controls/player-controls.model';

/**
 * Zenit Play en el iPhone: la web abierta desde la pantalla de inicio. Lo marca
 * `apps/web/src/zenit-iphone.ts` antes de arrancar.
 */
interface ZenitIphone {
    /** Idioma del audio elegido en Ajustes («es», «en»…); vacío, el del fichero. */
    audioLanguage(): string;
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
interface MkvPlayer {
    readonly info: { videoPlayable: boolean; audios: MkvAudio[] };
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

function audioLabel(audio: MkvAudio): string {
    const known = Object.values(LANGUAGES).find(([, codes]) =>
        codes.test(audio.language)
    );
    const unknown = !audio.language || audio.language === 'und';
    const language =
        known?.[0] ??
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
            await player.open();
            if (this.closed) return;
            const { videoPlayable, audios } = player.info;
            if (!videoPlayable) throw new ZenitUnsupported('vídeo');
            // Con sonido que el iPhone no sabe leer (DTS, TrueHD) se vería mudo: mejor en VLC.
            if (audios.length && !audios.some((audio) => audio.playable))
                throw new ZenitUnsupported('sonido');
            const wanted = LANGUAGES[iphone()?.audioLanguage() ?? 'es'];
            const audio = player.bestAudio(wanted?.[1] ?? /(?!)/);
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

    close(): void {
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

/** Abre el vídeo en VLC, si está instalado (es gratis en la App Store). */
export function openInVlc(url: string): void {
    location.href = `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}`;
}
