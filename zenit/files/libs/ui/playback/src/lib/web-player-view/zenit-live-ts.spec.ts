import { Component, Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
    PlaybackDiagnosticCode,
    PlaybackDiagnosticSource,
    type PlaybackDiagnostic,
} from '@iptvnator/playback/util';
import {
    VideoPlayer,
    type ResolvedPortalPlayback,
} from '@iptvnator/shared/interfaces';
import { WebPlayerLiveAutoFormat } from './web-player-live-auto-format';
import { zenitLiveTsUrl } from './zenit-live-ts';

@Component({ template: '' })
class Host {}

const HLS = 'http://prueba.test:80/live/u/c/12.m3u8';
const TS = 'http://prueba.test/live/u/c/12.ts';
const issue: PlaybackDiagnostic = {
    code: PlaybackDiagnosticCode.UnknownPlaybackError,
    source: PlaybackDiagnosticSource.Native,
    sourceUrl: '',
    container: 'm3u8',
    player: 'videojs',
    nativeErrorCode: 4,
    audioCodecs: [],
    videoCodecs: [],
};
const live: ResolvedPortalPlayback = {
    streamUrl: HLS,
    title: 'Canal',
    isLive: true,
};

describe('Zenit Play: canal que no arranca en HLS', () => {
    let fixture: ReturnType<typeof TestBed.createComponent<Host>>;
    let format: WebPlayerLiveAutoFormat;
    const playback = signal<ResolvedPortalPlayback | null>(live);

    function create(app: boolean): void {
        playback.set({ ...live });
        fixture = TestBed.createComponent(Host);
        format = new WebPlayerLiveAutoFormat({
            playback,
            sessionKey: signal('lista/12'),
            player: signal(VideoPlayer.VideoJs),
            intent: () => 0,
            autoEnabled: () => true,
            injector: fixture.debugElement.injector.get(Injector),
            zenitApp: () => app,
        });
        fixture.detectChanges();
    }
    afterEach(() => {
        format.destroy();
        fixture.destroy();
    });

    it('en las apps lo prueba una sola vez en .ts', async () => {
        create(true);
        expect(format.playback()?.streamUrl).toBe(HLS);
        expect(format.tryFallback(issue)).toBe(true);
        fixture.detectChanges();
        await fixture.whenStable();
        expect(format.playback()?.streamUrl).toBe(TS);
        expect(format.tryFallback(issue)).toBe(false);
    });

    it('no toca el canal que ya ha arrancado en HLS', () => {
        create(true);
        format.started();
        expect(format.tryFallback(issue)).toBe(false);
        expect(format.playback()?.streamUrl).toBe(HLS);
    });

    it('fuera de las apps sigue como IPTVnator', () => {
        create(false);
        expect(format.tryFallback(issue)).toBe(false);
    });

    it('solo vale para canales Xtream en directo', () => {
        create(true);
        expect(zenitLiveTsUrl(live)).toBe(TS);
        expect(zenitLiveTsUrl({ ...live, isLive: false })).toBeUndefined();
        expect(
            zenitLiveTsUrl({ ...live, streamUrl: 'http://a.test/x.m3u8' })
        ).toBeUndefined();
    });
});
