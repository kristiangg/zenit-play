import mpegts from 'mpegts.js';

/**
 * Zenit Play, canales en el iPhone. Con HLS el iPhone no empieza hasta tener
 * varios trozos bajados (5 o 6 segundos); en .ts, como lo pide la tele, empieza
 * con lo primero que llega. Se abre en .ts y, si ese canal no va así, en HLS.
 * También vuelve a abrirlo solo si se corta, y suelta la conexión en pausa.
 */
export interface ZenitLiveHooks {
    /** Quién lo reproduce ahora (para los controles). */
    source(kind: 'native' | 'mpegts'): void;
    play(): void;
    /** No va de ninguna manera. */
    failed(): void;
}

const START_MS = 7000;
const HLS_START_MS = 25_000;
const STALL_MS = 8000;
const PAUSE_MS = 10_000;
const RETRY_MS = [300, 1000, 2000, 4000, 8000];
/** Sonido que el iPhone solo abre bien en HLS. */
const HLS_AUDIO = /^(mp3|mp2|mpeg|\.mp3)/i;

/** Canales que esta vez no han ido en .ts: se abren directamente en HLS. */
const onlyHls = new Set<string>();

const formats = (url: string): { ts: string; hls: string } | null => {
    const match = /^([^?#]*\/live\/[^/]+\/[^/]+\/\d+)\.(m3u8|ts)([?#].*)?$/i.exec(url);
    if (!match) return null;
    const rest = match[3] ?? '';
    return { ts: `${match[1]}.ts${rest}`, hls: `${match[1]}.m3u8${rest}` };
};

export class ZenitLiveSession {
    /** `null` si no es un canal Xtream (se abre como siempre). */
    static for(
        video: HTMLVideoElement,
        url: string,
        hooks: ZenitLiveHooks
    ): ZenitLiveSession | null {
        const urls = formats(url);
        return urls && mpegts.isSupported()
            ? new ZenitLiveSession(video, urls, hooks)
            : null;
    }

    private player: mpegts.Player | null = null;
    private mode: 'ts' | 'hls' | null = null;
    private started = false;
    private closed = false;
    /** En pausa mucho rato: sin conexión hasta que se le dé a seguir. */
    private released = false;
    private retries = 0;
    private openedAt = 0;
    private movedAt = 0;
    private lastTime = -1;
    private pausedAt = 0;
    private hiddenPlaying = false;
    private retry: ReturnType<typeof setTimeout> | undefined;
    private readonly clock: ReturnType<typeof setInterval>;

    private constructor(
        private readonly video: HTMLVideoElement,
        private readonly urls: { ts: string; hls: string },
        private readonly hooks: ZenitLiveHooks
    ) {
        this.clock = setInterval(() => this.watch(), 500);
        video.addEventListener('playing', this.onStarted);
        video.addEventListener('loadeddata', this.onStarted);
        video.addEventListener('play', this.onPlay);
        document.addEventListener('visibilitychange', this.onVisibility);
    }

    start(): void {
        if (onlyHls.has(this.urls.hls)) this.openHls();
        else this.openTs();
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.clock);
        clearTimeout(this.retry);
        this.video.removeEventListener('playing', this.onStarted);
        this.video.removeEventListener('loadeddata', this.onStarted);
        this.video.removeEventListener('play', this.onPlay);
        document.removeEventListener('visibilitychange', this.onVisibility);
        this.unload();
    }

    /** Fallo del propio <video>: `true` si se arregla aquí. */
    videoFailed(): boolean {
        if (this.closed || !this.mode) return false;
        if (this.mode === 'ts') this.lost();
        else if (this.started && this.retries < RETRY_MS.length) this.reopen();
        else return false;
        return true;
    }

    private openTs(): void {
        this.begin('ts');
        // Sin esto Safari no abre el reproductor por trozos.
        this.video.disableRemotePlayback = true;
        const player = mpegts.createPlayer(
            { type: 'mpegts', isLive: true, url: this.urls.ts },
            {
                // Empieza a leer con lo primero que llega, no con 384 KB.
                stashInitialSize: 64 * 1024,
                autoCleanupSourceBuffer: true,
                autoCleanupMaxBackwardDuration: 60,
                autoCleanupMinBackwardDuration: 30,
            }
        );
        this.player = player;
        const mine = (run: () => void) => () => {
            if (this.player === player && !this.closed) run();
        };
        player.attachMediaElement(this.video);
        this.hooks.source('mpegts');
        // Fuera de su propio aviso: no se puede destruir desde dentro.
        const lost = mine(() => queueMicrotask(mine(() => this.lost())));
        player.on(mpegts.Events.ERROR, lost);
        player.on(mpegts.Events.LOADING_COMPLETE, () => {
            if (this.started) lost();
        });
        player.on(
            mpegts.Events.MEDIA_INFO,
            (info: { audioCodec?: string } | undefined) => {
                if (HLS_AUDIO.test(info?.audioCodec ?? ''))
                    queueMicrotask(mine(() => this.toHls()));
            }
        );
        player.load();
        this.hooks.play();
    }

    private openHls(): void {
        this.begin('hls');
        this.video.disableRemotePlayback = false;
        this.video.src = this.urls.hls;
        this.hooks.source('native');
        this.video.load();
        this.hooks.play();
    }

    private begin(mode: 'ts' | 'hls'): void {
        this.unload();
        this.mode = mode;
        this.released = false;
        this.openedAt = this.movedAt = Date.now();
        this.lastTime = -1;
        this.pausedAt = 0;
    }

    private unload(): void {
        const player = this.player;
        this.player = null;
        this.mode = null;
        if (player) {
            try {
                player.pause();
                player.unload();
                player.detachMediaElement();
                player.destroy();
            } catch {
                /* ya estaba cerrado */
            }
        } else if (this.video.hasAttribute('src')) {
            this.video.removeAttribute('src');
            this.video.load();
        }
    }

    private toHls(): void {
        this.started = false;
        this.openHls();
    }

    /** El .ts se ha cortado o no arranca. */
    private lost(): void {
        if (!this.started) this.toHls();
        else if (this.retries < RETRY_MS.length) this.reopen();
        else this.giveUp();
    }

    private giveUp(): void {
        this.close();
        this.hooks.failed();
    }

    private reopen(): void {
        const mode = this.mode ?? 'ts';
        this.unload();
        clearTimeout(this.retry);
        this.retry = setTimeout(() => {
            if (this.closed) return;
            if (mode === 'ts') this.openTs();
            else this.openHls();
        }, RETRY_MS[this.retries]);
        this.retries++;
    }

    private readonly onStarted = (): void => {
        if (!this.mode) return;
        this.started = true;
        if (this.mode === 'hls') onlyHls.add(this.urls.hls);
    };

    private readonly onPlay = (): void => {
        if (!this.released || this.closed) return;
        this.released = false;
        // Tras la pausa se sigue por el directo, no por donde se quedó.
        this.openTs();
    };

    private readonly onVisibility = (): void => {
        if (this.mode !== 'ts' && !this.released) return;
        if (document.hidden) {
            this.hiddenPlaying = !this.video.paused;
        } else if (this.hiddenPlaying) {
            this.hiddenPlaying = false;
            // Con el móvil bloqueado o en otra app se corta la conexión.
            if (this.video.paused || this.released) this.openTs();
        }
    };

    private watch(): void {
        const now = Date.now();
        const { video } = this;
        if (this.closed || !this.mode || document.hidden) return;
        if (!this.started) {
            const waited = now - this.openedAt;
            if (this.mode === 'ts' && waited > START_MS) this.toHls();
            else if (waited > HLS_START_MS) this.giveUp();
            return;
        }
        if (video.paused) {
            this.movedAt = now;
            this.pausedAt ||= now;
            if (
                this.mode === 'ts' &&
                !this.released &&
                now - this.pausedAt > PAUSE_MS
            ) {
                this.released = true;
                this.player?.unload();
            }
            return;
        }
        this.pausedAt = 0;
        if (video.currentTime !== this.lastTime) {
            this.lastTime = video.currentTime;
            this.movedAt = now;
            if (now - this.openedAt > 30_000) this.retries = 0;
            return;
        }
        if (this.mode !== 'ts') return;
        // Un hueco en lo que manda el canal: se salta.
        const { buffered } = video;
        for (let i = 0; i < buffered.length; i++) {
            const gap = buffered.start(i) - video.currentTime;
            if (gap > 0 && gap < 5 && now - this.movedAt > 700) {
                video.currentTime = buffered.start(i) + 0.05;
                return;
            }
        }
        if (now - this.movedAt > STALL_MS) this.lost();
    }
}
