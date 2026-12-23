import type { PlayerTrack } from '../player-controls/player-controls.model';
import { zenitLanguageName } from './zenit-iphone';

interface NativeAudioTrack {
    enabled: boolean;
    label: string;
    language: string;
}
interface NativeAudioTrackList extends EventTarget {
    readonly length: number;
    readonly [index: number]: NativeAudioTrack;
}

const EVENTS = ['addtrack', 'removetrack', 'change'] as const;

/**
 * Zenit Play, iPhone: los audios de un MP4 o de un canal HLS, que Safari abre
 * por sí mismo y ofrece en `video.audioTracks` (Chromium no lo tiene).
 */
export class WebVideoNativeAudioTracks {
    private readonly list: NativeAudioTrackList | undefined;
    private bound = false;

    constructor(
        video: HTMLVideoElement,
        private readonly refresh: () => void
    ) {
        this.list = (
            video as HTMLVideoElement & { audioTracks?: NativeAudioTrackList }
        ).audioTracks;
    }

    bind(): void {
        if (this.bound) return;
        this.bound = true;
        for (const event of EVENTS)
            this.list?.addEventListener(event, this.refresh);
    }

    clear(): void {
        this.bound = false;
        for (const event of EVENTS)
            this.list?.removeEventListener(event, this.refresh);
    }

    getAudioTracks(): PlayerTrack[] {
        return this.all().map((track, id) => ({
            id,
            label: this.name(track) || `Pista ${id + 1}`,
            selected: track.enabled,
        }));
    }

    setAudioTrack(id: number): void {
        this.all().forEach((track, index) => {
            track.enabled = index === id;
        });
        this.refresh();
    }

    private all(): NativeAudioTrack[] {
        return Array.from({ length: this.list?.length ?? 0 }, (_, i) => this.list?.[i])
            .filter((track): track is NativeAudioTrack => !!track);
    }

    private name(track: NativeAudioTrack): string {
        if (track.label) return track.label;
        const code = track.language;
        if (!code || code === 'und') return '';
        return zenitLanguageName(code) ?? code;
    }
}
