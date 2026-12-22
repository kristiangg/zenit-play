import { Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { RuntimeCapabilitiesService } from '@iptvnator/services';
import { NotificationService } from '@iptvnator/services/notifications';
import type { ResolvedPortalPlayback } from '@iptvnator/shared/interfaces';
import { AudioDecodeNoticeDirective } from './audio-decode-notice.directive';
import { AUDIO_DECODE_SAMPLE_MS } from './audio-decode-watch';
import { ZENIT_ANDROID_SOUND, ZenitAndroidSound } from './zenit-android-sound';

@Component({
    imports: [AudioDecodeNoticeDirective],
    template: `<div appAudioDecodeNotice><video></video></div>`,
})
class HostComponent {}

describe('Zenit Play: vídeo sin sonido en el móvil Android', () => {
    const playback = {
        streamUrl: 'http://media.example/movie/1.mkv',
        title: 'Película',
    } as ResolvedPortalPlayback;
    const state = { live: false, key: 'a', shell: true, audio: 0, width: 1920 };
    let time = 0;
    let open: jest.Mock;
    let info: jest.Mock;
    let sound: ZenitAndroidSound;
    let fixture: ComponentFixture<HostComponent>;

    async function play(): Promise<void> {
        fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const video = fixture.nativeElement.querySelector('video');
        Object.defineProperties(video, {
            currentSrc: { get: () => playback.streamUrl },
            currentTime: { get: () => time },
            paused: { get: () => false },
            seeking: { get: () => false },
            videoWidth: { get: () => state.width },
            webkitAudioDecodedByteCount: { get: () => state.audio },
            webkitVideoDecodedByteCount: { get: () => 64_000 },
        });
        for (let i = 0; i < 6; i++) {
            time += 1;
            jest.advanceTimersByTime(AUDIO_DECODE_SAMPLE_MS);
        }
        for (let i = 0; i < 5; i++) await Promise.resolve();
    }

    beforeEach(() => {
        jest.useFakeTimers();
        Object.assign(state, { live: false, key: 'a', shell: true, audio: 0, width: 1920 });
        time = 600;
        open = jest.fn();
        info = jest.fn();
        sound = new ZenitAndroidSound({
            android: () => ({
                isShell: state.shell,
                canOpen: () => state.shell,
                pending: (() => false) as never,
                open,
            }),
            playback: () => playback,
            live: () => state.live,
            captions: () => true,
            sessionKey: () => state.key,
            surface: document.createElement('div'),
        });
        TestBed.configureTestingModule({
            imports: [HostComponent],
            providers: [
                { provide: NotificationService, useValue: { info } },
                {
                    provide: RuntimeCapabilitiesService,
                    useValue: { supportsEmbeddedMpv: false },
                },
                { provide: ZENIT_ANDROID_SOUND, useValue: sound },
            ],
        });
    });

    afterEach(() => {
        fixture?.destroy();
        document.documentElement.classList.remove('zenit-pip');
        jest.useRealTimers();
    });

    it('pasa sola la película, por donde iba y sin aviso', async () => {
        await play();
        expect(open).toHaveBeenCalledTimes(1);
        const [sent, live, start, , , , external] = open.mock.calls[0];
        expect(sent).toBe(playback);
        expect(live).toBe(false);
        expect(start).toBeGreaterThan(600);
        expect(external).toBe('direct');
        expect(info).not.toHaveBeenCalled();
    });

    it('al volver al reproductor web no entra en bucle: avisa con un botón', async () => {
        await play();
        fixture.destroy();
        await play();
        expect(open).toHaveBeenCalledTimes(1);
        expect(info.mock.calls[0][2].action.labelKey).toBe('Abrir con sonido');
        info.mock.calls[0][2].action.run();
        expect(open).toHaveBeenCalledTimes(2);
    });

    it('el capítulo siguiente también pasa solo', async () => {
        await play();
        fixture.destroy();
        state.key = 'b';
        await play();
        expect(open).toHaveBeenCalledTimes(2);
    });

    it('en directo y en la ventana flotante no salta solo', async () => {
        state.live = true;
        await play();
        fixture.destroy();
        state.live = false;
        document.documentElement.classList.add('zenit-pip');
        await play();
        expect(open).not.toHaveBeenCalled();
        expect(info).toHaveBeenCalledTimes(2);
    });

    it('con sonido no hace nada', async () => {
        state.audio = 2048;
        await play();
        expect(open).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
    });

    it('fuera de la app de Android sigue el aviso de siempre', async () => {
        state.shell = false;
        await play();
        expect(open).not.toHaveBeenCalled();
        expect(info.mock.calls[0][0]).toBe(
            'PLAYBACK_DIAGNOSTICS.AUDIO_NOT_DECODED.TRY_EXTERNAL'
        );
    });

    it('con sonido pero sin imagen también pasa sola, salvo en directo', async () => {
        Object.assign(state, { audio: 2048, width: 0, live: true });
        await play();
        expect(open).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
        fixture.destroy();
        state.live = false;
        await play();
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][6]).toBe('direct');
    });

    it('lo que no arranca pasa una vez, comprobando antes el servidor', () => {
        sound.failed('network-error', 30);
        expect(open).not.toHaveBeenCalled();
        sound.failed('unsupported-container', 30);
        sound.failed('unsupported-container', 30);
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][2]).toBe(30);
        expect(open.mock.calls[0][6]).toBe('check');
    });
});
