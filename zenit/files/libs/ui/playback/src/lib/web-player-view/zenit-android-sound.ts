import { InjectionToken } from '@angular/core';
import type { ResolvedPortalPlayback } from '@iptvnator/shared/interfaces';
import type { AndroidTvPlayback } from './android-tv-playback';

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
            true
        );
    }
}

export const ZENIT_ANDROID_SOUND = new InjectionToken<ZenitAndroidSound>(
    'Zenit Play: pasa a otro reproductor de Android un vídeo sin sonido'
);
