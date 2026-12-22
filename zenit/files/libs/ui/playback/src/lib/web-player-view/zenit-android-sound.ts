import { InjectionToken } from '@angular/core';
import {
    PlaybackDiagnosticCode,
    type PlaybackDiagnosticCode as DiagnosticCode,
} from '@iptvnator/playback/util';
import type { ResolvedPortalPlayback } from '@iptvnator/shared/interfaces';
import type { ZenitExternal } from './android-native-playback-request';
import type { AndroidTvPlayback } from './android-tv-playback';

/** Segundos sonando sin imagen antes de darlo por no compatible. */
const NO_PICTURE_SECONDS = 4;

/** El aparato no puede con el vídeo (o no se sabe): los fallos de red no están. */
const DEVICE_FAILURES: ReadonlySet<DiagnosticCode> = new Set<DiagnosticCode>([
    PlaybackDiagnosticCode.UnsupportedContainer,
    PlaybackDiagnosticCode.UnsupportedCodec,
    PlaybackDiagnosticCode.MediaDecodeError,
    PlaybackDiagnosticCode.UnknownPlaybackError,
]);

interface ZenitAndroidSoundDeps {
    readonly android: () => Pick<
        AndroidTvPlayback,
        'isShell' | 'canOpen' | 'pending' | 'open'
    >;
    readonly playback: () => ResolvedPortalPlayback;
    readonly live: () => boolean;
    readonly captions: () => boolean;
    readonly sessionKey: () => string;
    readonly surface: HTMLElement;
}

/**
 * Zenit Play, móvil y tablet Android: un vídeo que se ve pero no suena (Dolby
 * o DTS, que el WebView no decodifica) se abre en VLC o MX Player si están
 * instalados y, si no, en el reproductor nativo de la app, que trae esos
 * decodificadores. Lo elige `MainActivity.playNative` (`zenitExternal`).
 *
 * Las películas y series pasan solas, una vez por vídeo (si se vuelve al
 * reproductor web no se repite en bucle). Los canales en directo no: al hacer
 * zapping sería peor que el aviso, que lleva un botón.
 *
 * Lo mismo con lo que no arranca (`failed`) o suena con la pantalla en negro
 * (`watchNoPicture`), que es lo que hace el WebView con un vídeo HEVC que no
 * puede decodificar.
 */
export class ZenitAndroidSound {
    private movedKey: string | null = null;

    constructor(private readonly deps: ZenitAndroidSoundDeps) {}

    /** Hay otro reproductor al que pasar este vídeo. */
    canMove(): boolean {
        const android = this.deps.android();
        return (
            android.isShell &&
            !android.pending() &&
            android.canOpen(this.deps.playback())
        );
    }

    /** Pasar solo, sin preguntar. Nunca en la ventana flotante. */
    isAutomatic(): boolean {
        return (
            !this.deps.live() &&
            this.movedKey !== this.deps.sessionKey() &&
            !document.documentElement.classList.contains('zenit-pip')
        );
    }

    /** @param positionSeconds por dónde iba el reproductor web */
    move(positionSeconds: number): void {
        this.open(positionSeconds, 'direct');
    }

    /**
     * El vídeo ha fallado. Android comprueba antes que el servidor lo da: si
     * no, sería abrir VLC para nada y se queda el aviso con botones.
     */
    failed(code: DiagnosticCode, positionSeconds: number): void {
        if (!DEVICE_FAILURES.has(code)) return;
        if (this.canMove() && this.isAutomatic())
            this.open(positionSeconds, 'check');
    }

    /** Avisa una vez por vídeo si suena pero no hay imagen. Devuelve cómo pararlo. */
    watchNoPicture(host: HTMLElement, onNoPicture: () => void): () => void {
        if (!this.deps.android().isShell) return () => undefined;
        let src = '';
        let played = 0;
        let last = 0;
        const timer = setInterval(() => {
            const video = host.querySelector('video');
            if (!video?.currentSrc || this.deps.live()) return;
            if (video.currentSrc !== src) {
                src = video.currentSrc;
                played = 0;
                last = video.currentTime;
                return;
            }
            const step = video.currentTime - last;
            last = video.currentTime;
            if (played >= NO_PICTURE_SECONDS) return;
            if (video.videoWidth > 0) {
                played = NO_PICTURE_SECONDS; // hay imagen: no se mira más
                return;
            }
            if (video.paused || video.seeking || step <= 0 || step > 2.5) return;
            played += step;
            if (played >= NO_PICTURE_SECONDS) onNoPicture();
        }, 1000);
        return () => clearInterval(timer);
    }

    private open(positionSeconds: number, how: ZenitExternal): void {
        const { android, playback, live, captions, surface, sessionKey } =
            this.deps;
        this.movedKey = sessionKey();
        const current = playback();
        android().open(
            current,
            live(),
            live() || !Number.isFinite(positionSeconds) ? 0 : positionSeconds,
            captions(),
            surface,
            false,
            how
        );
    }
}

export const ZENIT_ANDROID_SOUND = new InjectionToken<ZenitAndroidSound>(
    'Zenit Play: pasa a otro reproductor de Android un vídeo sin sonido'
);
