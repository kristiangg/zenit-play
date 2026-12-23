/**
 * Audio y subtítulos en teles Samsung y LG (zenit-webtv.ts).
 *
 * - Samsung, películas y series: el <video> de la página no deja ver ni elegir
 *   los subtítulos que van dentro del fichero, así que se usa el reproductor de
 *   la propia tele (AVPlay) por el mismo camino que el de Android
 *   (zenit-video.ts): la página manda órdenes y el vídeo va detrás. Los
 *   subtítulos los pinta la página, con el tamaño y color de Ajustes. Si AVPlay
 *   no está o no puede con un vídeo, se sigue con el <video> de siempre.
 * - Si AVPlay no está (entrando por Media Station X la tele puede no darlo), los
 *   subtítulos de un .mkv o .mp4 se leen del propio fichero (zenit-mkv-subs.ts).
 * - Directo y «lo emitido», y todo en LG: el <video> de siempre. El audio se
 *   elige con audioTracks y en LG también se pregunta a su servicio de vídeo.
 * - Samsung, canales con varios audios (fútbol con la radio): en .m3u8 la tele
 *   puede no verlos todos. «Buscar otros audios» vuelve a abrir ESE canal en
 *   .ts con AVPlay; los demás canales siguen como siempre.
 */
import { fromMsx, openInMsx } from './zenit-msx';
import {
    isProviderUrl,
    netToast,
    serverTrouble,
    tvRewrite,
} from './zenit-failover';
import { openSubtitles, parseSrt, ServerSubtitles } from './zenit-mkv-subs';
import type { FileSubtitles, MkvCue, MkvTrack } from './zenit-mkv-subs';
import {
    adoptVideo,
    nativeEvent,
    openAudio,
    openingVideo,
    releaseVideo,
    setTracks,
    setVideoSink,
    startNativeVideo,
    subsPrefs,
} from './zenit-video';
import type { AudioTrack, SubTrack } from './zenit-video';

interface AvTrack {
    index: number;
    type: 'VIDEO' | 'AUDIO' | 'TEXT';
    extra_info?: string;
}
interface AvPlay {
    open(url: string): void;
    close(): void;
    stop(): void;
    play(): void;
    pause(): void;
    suspend(): void;
    restore(): void;
    prepareAsync(ok: () => void, fail: (error: unknown) => void): void;
    seekTo(ms: number, ok: () => void, fail: (error: unknown) => void): void;
    getDuration(): number;
    getTotalTrackInfo(): AvTrack[];
    getCurrentStreamInfo(): AvTrack[];
    setSelectTrack(type: 'AUDIO' | 'TEXT', index: number): void;
    setSilentSubtitle(silent: boolean): void;
    setDisplayRect(x: number, y: number, w: number, h: number): void;
    setDisplayMethod(mode: string): void;
    setListener(listener: Record<string, (...args: never[]) => void>): void;
}
interface ScreenSaver {
    AppCommonScreenSaverState: {
        SCREEN_SAVER_ON: number;
        SCREEN_SAVER_OFF: number;
    };
    setScreenSaver(state: number, ok: () => void, fail: () => void): void;
}
type TvWindow = Window & {
    webapis?: { avplay?: AvPlay; appcommon?: ScreenSaver };
    PalmServiceBridge?: new () => {
        onservicecallback: (message: string) => void;
        call(uri: string, payload: string): void;
    };
    __zenitPlayer?: unknown;
};
const tv = () => window as unknown as TvWindow;
const nothing = () => undefined;

/** Una orden que la tele puede rechazar según el momento: nunca rompe la página. */
function attempt<T>(run: () => T): T | undefined {
    try {
        return run();
    } catch {
        return undefined;
    }
}

const SHORT: Record<string, string> = {
    spa: 'es',
    esp: 'es',
    esa: 'es',
    esl: 'es',
    eng: 'en',
    fra: 'fr',
    fre: 'fr',
    ita: 'it',
    por: 'pt',
    deu: 'de',
    ger: 'de',
    cat: 'ca',
};
function lang(code?: string | null): string {
    const c = (code ?? '').trim().toLowerCase();
    return SHORT[c] ?? c.split(/[-_]/)[0];
}

// ------------------------------------------------------------ Samsung (AVPlay)

/** Lo que tarda como mucho en abrir antes de pasar al <video> de siempre. */
const OPEN_MS = 12_000;
/** Algunas teles no avisan de que han terminado de saltar. */
const SEEK_MS = 12_000;

let screen: HTMLElement | undefined;
let subsBox: HTMLElement | undefined;
let subsTimer: ReturnType<typeof setTimeout> | undefined;
let rect = { x: 0, y: 0, w: 0, h: 0, vw: 1920 };

const av = {
    /** Cambia con cada vídeo: lo que llegue de uno anterior no cuenta. */
    turn: 0,
    url: '',
    ready: false,
    started: false,
    /** Mientras abre o salta, AVPlay no admite otra orden: espera aquí. */
    busy: false,
    want: true,
    seek: undefined as number | undefined,
    pickAudio: undefined as number | undefined,
    /** Subtítulos elegidos; undefined = sin subtítulos. */
    text: undefined as number | undefined,
    lastTime: 0,
    /** Última señal de vida (para notar que se ha quedado parado). */
    alive: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
};
/** Vídeos que AVPlay no ha podido abrir: directamente al <video>. */
const refused = new Set<string>();
/** Canales en los que se han pedido «otros audios»: esos van por AVPlay. */
const wide = new Set<string>();
/** Al arrancar, enseñar los audios que se han encontrado. */
let showAudio = false;

const avplay = () => tv().webapis?.avplay;

/** Qué da la tele a esta página, para el aviso del menú (mientras se prueba). */
let asked = 'no pedido';
/** Por qué AVPlay no ha podido con lo último, también para ese aviso. */
let avNote = '';
/** Sin direcciones: el aviso sale en pantalla. */
const reason = (error: unknown): string => {
    const e = error as { name?: string; message?: string } | undefined;
    return (
        typeof error === 'string'
            ? error
            : `${e?.name ?? ''} ${e?.message ?? ''}`
    )
        .replace(/\w+:\/\/\S+/g, '…')
        .slice(0, 90);
};
function probe(): string {
    const w = window as unknown as { tizen?: object; webapis?: object };
    const version = /Tizen (\d+(\.\d+)?)/.exec(navigator.userAgent)?.[1] ?? '?';
    const has = (value?: object) =>
        value ? Object.keys(value).length || 'sí' : 'no';
    const inside = window.top === window ? '' : ', dentro de otra';
    const parts = avplay()
        ? `AVPlay sí: ${avNote || 'sin usar'}`
        : 'sin AVPlay';
    return `Tizen ${version}, tizen ${has(w.tizen)}, webapis ${has(w.webapis)}, ${asked}${inside}, ${parts}, msx ${fromMsx() ? 'sí' : 'no'}`;
}

function report(type: string, more: Record<string, unknown> = {}): void {
    nativeEvent({ type, url: av.url, ...more });
}

function awake(on: boolean): void {
    const saver = tv().webapis?.appcommon;
    if (!saver) return;
    const state = saver.AppCommonScreenSaverState;
    attempt(() =>
        saver.setScreenSaver(
            on ? state.SCREEN_SAVER_OFF : state.SCREEN_SAVER_ON,
            nothing,
            nothing
        )
    );
}

function place(): void {
    if (!screen) return;
    screen.style.display = rect.w > 0 ? 'block' : 'none';
    if (!(rect.w > 0)) return;
    screen.style.left = `${rect.x}px`;
    screen.style.top = `${rect.y}px`;
    screen.style.width = `${rect.w}px`;
    screen.style.height = `${rect.h}px`;
    // AVPlay mide siempre en 1920 × 1080, sea cual sea el tamaño de la página.
    const k = 1920 / rect.vw;
    if (av.url)
        attempt(() =>
            avplay()?.setDisplayRect(
                Math.round(rect.x * k),
                Math.round(rect.y * k),
                Math.round(rect.w * k),
                Math.round(rect.h * k)
            )
        );
    placeSubs();
}

function info(track: AvTrack): Record<string, string> {
    return (
        attempt(
            () => JSON.parse(track.extra_info || '{}') as Record<string, string>
        ) ?? {}
    );
}

function readTracks(): { audio: AudioTrack[]; subs: SubTrack[] } {
    const all = attempt(() => avplay()?.getTotalTrackInfo()) ?? [];
    const now = attempt(() => avplay()?.getCurrentStreamInfo()) ?? [];
    const audioNow = now.filter((t) => t.type === 'AUDIO')[0]?.index;
    const audio = all
        .filter((t) => t.type === 'AUDIO')
        .map((t, i) => {
            const extra = info(t);
            return {
                group: 0,
                track: t.index,
                language: extra.language,
                channels: Number(extra.channels) || undefined,
                codec: extra.fourCC,
                selected:
                    audioNow === undefined ? i === 0 : t.index === audioNow,
                supported: true,
            };
        });
    const subs = all
        .filter((t) => t.type === 'TEXT')
        .map((t) => {
            const extra = info(t);
            return {
                group: 0,
                track: t.index,
                language: extra.track_lang ?? extra.language,
                codec: extra.fourCC,
                selected: t.index === av.text,
                supported: true,
            };
        });
    return { audio, subs };
}

function selectText(index: number | undefined): void {
    av.text = index;
    showSub('');
    if (index === undefined) return;
    attempt(() => avplay()?.setSilentSubtitle(false));
    attempt(() => avplay()?.setSelectTrack('TEXT', index));
}

/** Idioma de audio y subtítulos de Ajustes, al empezar cada vídeo. */
function applyPrefs(): void {
    const prefs = subsPrefs();
    const { audio, subs } = readTracks();
    const current = audio.filter((t) => t.selected)[0];
    const wanted = audio.filter(
        (t) => !!prefs.audioLang && lang(t.language) === prefs.audioLang
    )[0];
    if (wanted && lang(current?.language) !== prefs.audioLang)
        av.pickAudio = wanted.track;
    if (prefs.subMode === 'always') {
        const sub = subs.filter((t) => lang(t.language) === prefs.subLang)[0];
        if (sub) selectText(sub.track);
    }
}

/** Lo que se pidió mientras la tele estaba ocupada, de uno en uno. */
function flush(): void {
    const player = avplay();
    if (!player || !av.ready || av.busy) return;
    if (av.seek !== undefined) {
        const target = av.seek;
        const turn = av.turn;
        av.seek = undefined;
        av.busy = true;
        showSub('');
        let over = false;
        const done = () => {
            if (over || turn !== av.turn) return;
            over = true;
            clearTimeout(av.timer);
            av.busy = false;
            // La tele salta a la imagen completa más cercana (puede variar unos
            // segundos): se da el salto por hecho y luego llega la hora real.
            if (av.seek === undefined) report('seeked', { positionMs: target });
            flush();
        };
        av.timer = setTimeout(done, SEEK_MS);
        try {
            player.seekTo(target, done, done);
        } catch {
            done();
        }
        return;
    }
    if (av.want) {
        attempt(() => player.play());
        if (av.pickAudio !== undefined) {
            const index = av.pickAudio;
            av.pickAudio = undefined;
            attempt(() => player.setSelectTrack('AUDIO', index));
        }
    } else attempt(() => player.pause());
}

/** AVPlay no puede con este vídeo: el <video> de siempre, sin que se note. */
function fallBack(): void {
    closeAv();
    const opened = releaseVideo();
    if (!opened) return;
    refused.add(opened.src);
    if (showAudio)
        netToast('No se han encontrado otros audios en este canal', 5000);
    showAudio = false;
    console.warn('[zenit] AVPlay no ha podido: reproductor normal');
    opened.element.src = opened.src;
    opened.element.load();
    if (!opened.paused) opened.element.play().catch(nothing); // el fallo lo cuenta «error»
}

function closeAv(): void {
    const was = av.url;
    av.turn += 1;
    clearTimeout(av.timer);
    av.url = '';
    av.ready = av.started = av.busy = false;
    av.seek = av.pickAudio = av.text = undefined;
    showSub('');
    if (!was) return;
    attempt(() => avplay()?.stop());
    attempt(() => avplay()?.close());
    awake(false);
}

/** `url` es la que conoce la página; `real`, la que se abre de verdad. */
function openAv(url: string, startMs: number, live: boolean, real = url): void {
    closeAv();
    const player = avplay();
    const turn = av.turn;
    av.url = url;
    av.busy = true;
    av.want = true;
    const mine = () => turn === av.turn;
    const failed = (error?: unknown) => {
        if (!mine()) return;
        avNote = reason(error ?? 'no arranca a tiempo') || 'fallo';
        if (av.started) report('error', { message: 'avplay' });
        else if (live && /\.ts$/i.test(real))
            openAv(url, 0, true, real.replace(/\.ts$/i, '.m3u8'));
        else fallBack();
    };
    if (!player) return failed();
    av.timer = setTimeout(() => failed(), OPEN_MS);
    try {
        player.open(real);
        player.setListener({
            onbufferingstart: () => mine() && av.started && report('waiting'),
            onbufferingcomplete: () =>
                mine() && av.started && av.want && report('playing'),
            oncurrentplaytime: (ms: number) => {
                if (Number(ms) !== av.lastTime) av.alive = Date.now();
                if (!mine() || av.busy || Math.abs(ms - av.lastTime) < 250)
                    return;
                av.lastTime = ms;
                if (av.text !== undefined) placeSubs();
                report('timeupdate', { positionMs: Number(ms), playing: true });
            },
            onstreamcompleted: () => mine() && report('ended'),
            onerror: failed,
            onsubtitlechange: (duration: string, text: string) => {
                if (mine() && av.text !== undefined)
                    showSub(text, Number(duration));
            },
        });
        place();
        attempt(() =>
            player.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX')
        );
        player.prepareAsync(() => {
            if (!mine()) return;
            clearTimeout(av.timer);
            avNote = 'va bien';
            av.ready = av.started = true;
            av.alive = Date.now();
            av.busy = false;
            if (startMs > 0) av.seek = startMs;
            report('ready', {
                durationMs: live ? 0 : Number(player.getDuration()) || 0,
                seekable: !live,
            });
            attempt(() => player.play());
            applyPrefs();
            flush();
            awake(av.want);
            report(av.want ? 'playing' : 'pause', readTracks());
            // Alguna tele tarda un poco en dar todas las pistas.
            setTimeout(() => mine() && report('tracks', readTracks()), 2500);
            if (showAudio) openAudio();
            showAudio = false;
        }, failed);
    } catch (error) {
        failed(error);
    }
}

function avCommand(op: string, data: Record<string, unknown>): void {
    switch (op) {
        case 'load':
            openAv(String(data.url), Number(data.startMs) || 0, !!data.live);
            break;
        case 'stop':
            closeAv();
            break;
        case 'play':
        case 'pause':
            av.want = op === 'play';
            flush();
            awake(av.want);
            if (av.ready) report(av.want ? 'playing' : 'pause');
            break;
        case 'seek':
            av.seek = Number(data.ms) || 0;
            flush();
            break;
        case 'audio':
            av.pickAudio = Number(data.track);
            flush();
            setTimeout(() => av.ready && report('tracks', readTracks()), 1000);
            break;
        case 'subtitles':
            selectText(data.off ? undefined : Number(data.track));
            report('tracks', readTracks());
            break;
        default:
            break;
    }
}

// ---------------------------------------------------- subtítulos en la página

/** Solo el texto: «<br>» es otra línea y las etiquetas y códigos se quitan. */
function subLines(raw: string): string[] {
    const plain = raw
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/\\N/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/\{\\[^}]*\}/g, '');
    const text = document.createElement('textarea');
    text.innerHTML = plain; // «&amp;» y compañía; un textarea no crea elementos
    return text.value
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
}

function placeSubs(): void {
    if (!subsBox) return;
    // Con los botones a la vista, por encima de ellos.
    const controls = document.querySelector(
        '.native-player.fullscreen .player-controls:not(.dormant)'
    );
    subsBox.style.left = `${rect.x}px`;
    subsBox.style.width = `${rect.w}px`;
    subsBox.style.bottom = `${innerHeight - rect.y - rect.h + rect.h * (controls ? 0.42 : 0.07)}px`;
    subsBox.style.fontSize = `${Math.round(rect.h * 0.042 * subsPrefs().scale)}px`;
}

function showSub(raw: string, ms = 0): void {
    clearTimeout(subsTimer);
    if (!subsBox) return;
    subsBox.replaceChildren();
    const lines = raw ? subLines(raw) : [];
    if (!lines.length) return;
    const prefs = subsPrefs();
    placeSubs();
    for (const line of lines) {
        const row = document.createElement('div');
        const span = document.createElement('span');
        span.textContent = line;
        span.style.color = prefs.color;
        span.className = prefs.box ? 'box' : '';
        row.append(span);
        subsBox.append(row);
    }
    if (ms > 0) subsTimer = setTimeout(() => showSub(''), ms);
}

// --------------------------------------------------- el <video> de siempre

interface HtmlAudioTrack {
    enabled: boolean;
    language?: string;
    label?: string;
}
interface LgTrack {
    language?: string;
    channels?: number;
}
const page = () =>
    document.querySelector<HTMLVideoElement>('.native-player video');
const htmlAudio = (el: HTMLVideoElement | null): HtmlAudioTrack[] =>
    Array.prototype.slice.call(
        (el as unknown as { audioTracks?: ArrayLike<HtmlAudioTrack> } | null)
            ?.audioTracks ?? []
    );

/** LG: lo que cuenta su servicio de vídeo de lo que se está viendo. */
const lg = {
    id: '',
    audio: [] as LgTrack[],
    subs: [] as LgTrack[],
    audioOn: 0,
    subOn: -1,
};
const bridges: unknown[] = [];

function luna(
    method: string,
    payload: Record<string, unknown>,
    answer?: (data: unknown) => void
): void {
    const Bridge = tv().PalmServiceBridge;
    if (!Bridge) return;
    attempt(() => {
        const bridge = new Bridge();
        if (answer) {
            bridges.splice(0, bridges.length, bridge); // que no se pierda mientras avisa
        }
        bridge.onservicecallback = (message) =>
            answer?.(attempt(() => JSON.parse(message)));
        bridge.call(
            `luna://com.webos.media/${method}`,
            JSON.stringify(payload)
        );
    });
}

function watchLg(): void {
    const id = (page() as unknown as { mediaId?: string } | null)?.mediaId;
    if (!id || id === lg.id || !tv().PalmServiceBridge) return;
    Object.assign(lg, { id, audio: [], subs: [], audioOn: 0, subOn: -1 });
    luna('subscribe', { mediaId: id, subscribe: true }, (data) => {
        const source = (
            data as { sourceInfo?: Record<string, unknown> } | undefined
        )?.sourceInfo;
        if (!source || lg.id !== id) return;
        const program =
            (
                source.programInfo as Record<string, unknown>[] | undefined
            )?.[0] ?? source;
        lg.audio = (program.audioTrackInfo as LgTrack[] | undefined) ?? [];
        lg.subs = (program.subtitleTrackInfo as LgTrack[] | undefined) ?? [];
        // Los ajustes de idioma, igual que en las demás teles.
        const prefs = subsPrefs();
        const find = (list: LgTrack[], want: string) =>
            list.map((t) => lang(t.language)).indexOf(want);
        const audio = prefs.audioLang ? find(lg.audio, prefs.audioLang) : -1;
        if (audio > 0 && lang(lg.audio[0].language) !== prefs.audioLang)
            pageAudio(audio);
        const sub =
            prefs.subMode === 'always' ? find(lg.subs, prefs.subLang) : -1;
        if (sub >= 0) pageSubs(sub);
        pageTracks();
    });
}

function pageAudio(index: number): void {
    const tracks = htmlAudio(page());
    if (lg.audio.length) {
        lg.audioOn = index;
        luna('selectTrack', { mediaId: lg.id, type: 'audio', index });
    } else if (tracks[index]) {
        tracks[index].enabled = true;
        tracks.forEach((t, i) => i !== index && (t.enabled = false));
    }
}

function pageSubs(index: number): void {
    if (!lg.subs.length) {
        file.on = readable()[index];
        file.shown = '';
        file.failures = 0;
        showSub('');
        pageTracks();
        return;
    }
    lg.subOn = index;
    if (index >= 0)
        luna('selectTrack', { mediaId: lg.id, type: 'text', index });
    luna('setSubtitleEnable', { mediaId: lg.id, enable: index >= 0 });
}

function pageTracks(): void {
    const audio = lg.audio.length
        ? lg.audio.map((t, i) => ({
              ...t,
              label: '',
              selected: i === lg.audioOn,
          }))
        : htmlAudio(page()).map((t) => ({
              language: t.language,
              label: t.label,
              selected: t.enabled,
          }));
    setTracks(
        audio.map((t, i) => ({ supported: true, group: 0, track: i, ...t })),
        lg.subs.length
            ? lg.subs.map((t, i) => ({
                  group: 0,
                  track: i,
                  language: t.language,
                  selected: i === lg.subOn,
                  supported: true,
              }))
            : readable().map((t, i) => ({
                  group: 0,
                  track: i,
                  language: t.language,
                  label: t.name,
                  codec: t.codec,
                  forced: t.forced,
                  selected: t === file.on,
                  supported: true,
              }))
    );
}

// --------------------------------------------- subtítulos leídos del fichero

const file = {
    url: '',
    /** Adonde manda el servidor, si pedírselo a él no vale. */
    real: '',
    /** Cambia con cada película: lo que llegue de otra no cuenta. */
    turn: 0,
    mkv: undefined as FileSubtitles | undefined,
    on: undefined as MkvTrack | undefined,
    shown: '',
    loading: false,
    failures: 0,
    note: '',
    failed: false,
};
/** El servidor no deja leer los ficheros: se sabe desde la primera película. */
let noRead = false;
const readable = () => file.mkv?.tracks.filter((t) => t.readable) ?? [];

function resetFile(url: string): void {
    file.turn += 1;
    file.real = '';
    file.failed = false;
    Object.assign(file, {
        url,
        mkv: undefined,
        on: undefined,
        shown: '',
        loading: false,
        failures: 0,
        note: '',
    });
    showSub('');
}

/** Un trozo del fichero. Nunca se baja entero: si el servidor no da trozos, se deja. */
async function part(
    url: string,
    from: number,
    length: number
): Promise<Uint8Array> {
    const stop =
        typeof AbortController === 'function'
            ? new AbortController()
            : undefined;
    const timer = setTimeout(() => stop?.abort(), 15_000);
    try {
        const answer = await fetch(url, {
            headers: { Range: `bytes=${from}-${from + length - 1}` },
            signal: stop?.signal,
        });
        if (answer.status !== 206) {
            stop?.abort();
            throw new Error(`respuesta ${answer.status}`);
        }
        return new Uint8Array(await answer.arrayBuffer());
    } finally {
        clearTimeout(timer);
    }
}

/** Pide algo sin cabeceras especiales, que es lo que los servidores dejan a una página. */
async function plain(
    url: string
): Promise<{ answer: Response; stop: () => void }> {
    const control =
        typeof AbortController === 'function'
            ? new AbortController()
            : undefined;
    const stop = () => control?.abort();
    const timer = setTimeout(stop, 15_000);
    try {
        return { answer: await fetch(url, { signal: control?.signal }), stop };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Hay servidores que mandan el vídeo a otra máquina, y pedir un trozo a través
 * de ese salto no se le deja a una página: se averigua dónde acaba y se le pide
 * a esa directamente.
 */
async function readPart(
    url: string,
    from: number,
    length: number
): Promise<Uint8Array> {
    if (!file.real)
        try {
            return await part(url, from, length);
        } catch (error) {
            if (file.mkv || (error as Error).name !== 'TypeError') throw error;
        }
    if (!file.real) {
        const { answer, stop } = await plain(url).catch(() => {
            throw new Error('no deja leer');
        });
        stop();
        if (!answer.ok) throw new Error(`directo ${answer.status}`);
        if (answer.url === url) throw new Error('no deja trozos');
        file.real = answer.url;
    }
    return part(file.real, from, length).catch((error: Error) => {
        file.real = '';
        throw new Error(`con salto: ${error.message}`);
    });
}

/**
 * Muchos servidores sacan aparte los subtítulos de cada película o capítulo:
 * /subtitle/usuario/clave/0/ID.srt, 1, 2… No gasta conexión ni toca el vídeo.
 */
async function serverSubs(url: string): Promise<ServerSubtitles | string> {
    const m =
        /^(\w+:\/\/[^/]+)\/(?:movie|series)\/([^/]+\/[^/]+)\/([^/.?]+)/.exec(
            url
        );
    if (!m) return 'otra dirección';
    const found = new ServerSubtitles();
    let missed = 0;
    let why = '';
    for (let i = 0; i < 12 && missed < 2; i++) {
        let cues: MkvCue[] = [];
        try {
            const { answer } = await plain(
                `${m[1]}/subtitle/${m[2]}/${i}/${m[3]}.srt`
            );
            const bytes = new Uint8Array(await answer.arrayBuffer());
            if (answer.ok) cues = parseSrt(bytes);
            why = `${answer.status}/${bytes.length}`;
        } catch (error) {
            why = reason(error);
        }
        if (cues.length) found.add(i, cues);
        else missed += 1;
    }
    return found.tracks.length ? found : why;
}

/** Mira qué subtítulos trae la película. Solo al abrir el menú de subtítulos. */
function searchFile(): void {
    const { url, turn } = file;
    if (!url || file.note || lg.subs.length) return;
    // Este servidor ya ha dicho que no: ni se le pregunta otra vez, ni se hace esperar.
    if (noRead && fromMsx() && !avplay()) return;
    file.note = 'mirando el fichero…';
    let server = '';
    serverSubs(url)
        .then((found): FileSubtitles | Promise<FileSubtitles> => {
            if (typeof found !== 'string') return found;
            server = `servidor ${found} · `;
            if (turn !== file.turn) throw new Error('otra');
            return openSubtitles((from, length) => readPart(url, from, length));
        })
        .then((mkv) => {
            if (turn !== file.turn) return;
            file.mkv = mkv;
            const all = mkv.tracks.map(
                (t) => t.codec.replace('S_', '') + (t.readable ? '' : ' no')
            );
            file.note = `${server}${mkv.kind}: ${all.join(', ') || 'sin subtítulos'}`;
        })
        .catch((error: Error) => {
            if (turn !== file.turn) return;
            file.note = `${server}fichero: ${error.message || error.name}`;
            file.failed = noRead = true;
        })
        .then(() => turn === file.turn && pageTracks());
}

/** Pone la frase que toca y va pidiendo las del minuto siguiente, de una en una. */
function fileSubs(el: HTMLVideoElement): void {
    const { on, mkv, turn } = file;
    if (!on || !mkv) return;
    const now = el.currentTime * 1000;
    const text = on.cues
        .filter((c) => c.text && c.start <= now && c.end > now)
        .map((c) => c.text)
        .join('\n');
    if (text) placePage();
    if (text !== file.shown) {
        file.shown = text;
        showSub(text);
    }
    if (file.loading || file.failures > 4 || el.seeking) return;
    file.loading = true;
    mkv.loadNext(on, now - 8_000, now + 60_000)
        .then((more) => {
            file.failures = 0;
            return more ? 100 : 1000;
        })
        .catch((error: Error) => {
            file.failures += 1;
            if (turn === file.turn) file.note += ` · ${error.message}`;
            return 3000;
        })
        .then((wait) =>
            setTimeout(() => turn === file.turn && (file.loading = false), wait)
        );
}

/** Dónde está el <video> en la página, para poner debajo los subtítulos. */
function placePage(): void {
    const box = page()?.getBoundingClientRect();
    if (box)
        rect = {
            x: box.left,
            y: box.top,
            w: box.width,
            h: box.height,
            vw: innerWidth,
        };
    placeSubs();
}

/** Samsung, película con el <video>: el idioma de audio de Ajustes, si lo trae. */
function preferAudio(): void {
    const want = subsPrefs().audioLang;
    const tracks = htmlAudio(page());
    if (!want || tracks.length < 2) return;
    const langs = tracks.map((t) => lang(t.language));
    const now = tracks.map((t) => t.enabled).indexOf(true);
    if (langs[now] !== want && langs.indexOf(want) >= 0)
        pageAudio(langs.indexOf(want));
}

// ------------------------------------------------------- canales parados

/**
 * A veces la tele se queda con la imagen parada en un canal y no avisa de nada:
 * había que salir y volver a entrar. En Android ya se vigila (zenit-video.ts);
 * aquí se hace lo mismo con el <video>: si un canal que se estaba viendo deja
 * de avanzar, se vuelve a abrir solo. Mientras va bien no se toca nada.
 */
const FROZEN_MS = 8_000;
const FROZEN_MAX_MS = 60_000;
/** AVPlay avisa cuando está cargando: esto es solo por si no dice nada. */
const AV_FROZEN_MS = 20_000;
/** Sin empezar a verse en este tiempo, se prueba el otro formato. */
const START_MS = 12_000;
const live = {
    url: '',
    /** El canal tal y como lo pide la página, aunque se vea por otro formato. */
    item: '',
    id: undefined as string | undefined,
    /** 0 = como siempre, 1 = otro formato, 2 = AVPlay (Samsung). */
    stage: 0,
    played: false,
    time: 0,
    frames: 0,
    moved: 0,
    drawn: 0,
    since: 0,
    tries: 0,
    busy: false,
};

/**
 * Hay proveedores que dicen dar los canales en .m3u8 y mandan .ts: no arrancan.
 * Solo si un canal no llega a verse se prueba en el otro formato, y si así va,
 * ese servidor se queda apuntado para abrir los demás directamente. A los que
 * funcionan en .m3u8 no les cambia nada.
 */
const TS_KEY = 'zenit.live.ts';
const goodHls = new Set<string>();
const hostOf = (url: string) => attempt(() => new URL(url).host) ?? '';
const tsHosts = (): string[] =>
    attempt(
        () => JSON.parse(localStorage.getItem(TS_KEY) || '[]') as string[]
    ) ?? [];

function rememberFormat(url: string): void {
    const host = hostOf(url);
    const known = tsHosts();
    const rest = known.filter((h) => h !== host);
    const ts = /\.ts$/i.test(url);
    if (!ts) goodHls.add(host);
    const next = ts && !goodHls.has(host) ? [...rest, host] : ts ? known : rest;
    if (next.join() !== known.join())
        attempt(() => localStorage.setItem(TS_KEY, JSON.stringify(next)));
}

const otherFormat = (url: string) =>
    /\.m3u8$/i.test(url)
        ? url.replace(/\.m3u8$/i, '.ts')
        : url.replace(/\.ts$/i, '.m3u8');

/** Cambia la dirección del <video> sin perder los avisos que escucha la página. */
function setSource(el: HTMLVideoElement, url: string): void {
    const source = el.querySelector('source');
    if (!source) {
        el.src = url;
        return;
    }
    source.src = url;
    // Con el tipo de .ts puesto, algunas teles ni lo intentan: que lo miren ellas.
    if (/\.m3u8$/i.test(url)) source.type = 'application/vnd.apple.mpegurl';
    else source.removeAttribute('type');
}

/** Un canal que no arranca: el siguiente modo. false = ya no quedan. */
function nextWay(el: HTMLVideoElement): boolean {
    const url = live.url;
    if (live.stage === 0 && /\.(m3u8|ts)$/i.test(url)) {
        live.stage = 1;
        live.url = otherFormat(url);
        live.since = Date.now();
        setSource(el, live.url);
        el.load();
        el.play().catch(nothing);
        console.warn('[zenit] El canal no arranca: pruebo el otro formato');
        return true;
    }
    if (live.stage < 2 && canWiden(live.item)) {
        live.stage = 2;
        openWide(el, live.item);
        return true;
    }
    live.stage = 3;
    return false;
}

function canWiden(url: string): boolean {
    return !!url && !!avplay() && !refused.has(url) && isProviderUrl(url);
}

function liveUrl(el: HTMLVideoElement): string {
    const url = el.querySelector('source')?.src || el.getAttribute('src') || '';
    return /\/live\//i.test(url) ? url : '';
}

function framesOf(el: HTMLVideoElement): number {
    const quality = attempt(
        () => el.getVideoPlaybackQuality?.().totalVideoFrames
    );
    return (
        quality ||
        (el as unknown as { webkitDecodedFrameCount?: number })
            .webkitDecodedFrameCount ||
        0
    );
}

function watchLive(el: HTMLVideoElement): void {
    const url = liveUrl(el);
    const now = Date.now();
    if (url !== live.url)
        Object.assign(live, {
            url,
            played: false,
            tries: 0,
            busy: false,
            since: Date.now(),
        });
    if (!url || live.busy) return;
    if (el.paused || document.hidden) {
        live.moved = live.drawn = live.since = now;
        return;
    }
    const time = el.currentTime;
    const frames = framesOf(el);
    if (!live.played) {
        if (!(el.readyState > 2 && time > 0)) {
            if (
                el.readyState < 2 &&
                live.stage < 3 &&
                now - live.since > START_MS
            )
                nextWay(el);
            return;
        }
        rememberFormat(url);
        Object.assign(live, {
            played: true,
            time,
            frames,
            moved: now,
            drawn: now,
            since: now,
        });
        return;
    }
    if (time !== live.time) live.moved = now;
    // Teles que no cuentan los fotogramas (o canales de radio): solo vale la hora.
    if (frames !== live.frames || !frames) live.drawn = now;
    live.time = time;
    live.frames = frames;
    const still = now - Math.min(live.moved, live.drawn);
    if (still > Math.min(FROZEN_MS * 2 ** live.tries, FROZEN_MAX_MS))
        void reopenLive(el, 'parado');
    else if (still < 2000 && now - live.since > 60_000) live.tries = 0;
}

async function reopenLive(el: HTMLVideoElement, why: string): Promise<void> {
    const { url } = live;
    live.busy = true;
    live.tries += 1;
    netToast('Reconectando…', 4000);
    const other = await serverTrouble(url);
    if (live.url !== url || liveUrl(el) !== url || el.paused) {
        live.busy = false;
        return; // ya se ve otra cosa o está en pausa
    }
    const next = other ? tvRewrite(url) : url;
    setSource(el, next);
    const now = Date.now();
    Object.assign(live, {
        url: next,
        time: 0,
        frames: 0,
        moved: now,
        drawn: now,
        since: now,
        busy: false,
    });
    el.load();
    el.play().catch(nothing);
    console.warn(
        `[zenit] Canal vuelto a abrir (${why}${other ? ', otro servidor' : ''})`
    );
}

/** Un canal que se estaba viendo no «acaba» ni falla: se ha cortado. */
function onCut(event: Event): void {
    const el = page();
    const target = event.target as Node | null;
    if (!el || !(target === el || target?.parentNode === el)) return;
    if (!liveUrl(el) || live.tries > 2) return;
    if (liveUrl(el) !== live.url)
        Object.assign(live, {
            url: liveUrl(el),
            played: false,
            tries: 0,
            busy: false,
        });
    if (!live.played) {
        if (event.type === 'error' && nextWay(el))
            event.stopImmediatePropagation();
        return;
    }
    event.stopImmediatePropagation();
    if (!live.busy) void reopenLive(el, event.type);
}

// -------------------------------------------------------------------- arranque

/** Películas y series en Samsung, si la tele deja usar AVPlay. */
function wantsAvPlay(kind: string, url: string): boolean {
    if (!avplay() || refused.has(url) || !isProviderUrl(url)) return false;
    return kind === 'live' ? wide.has(url) : /\/(movie|series)\//i.test(url);
}

/** Lo que se está viendo, como sale en pantalla (serie y capítulo). */
function titleNow(): string {
    const box = document.querySelector('.native-player .player-bottom');
    const texts = ['h1', 'h1 ~ p:not(.player-source-name):not([role])'].map(
        (part) => box?.querySelector(part)?.textContent?.trim() || ''
    );
    return texts.filter(Boolean).join(' · ') || 'Zenit Play';
}

/** El vídeo de ahora va por AVPlay y no por el <video>. */
let native = false;

/** Vuelve a abrir este canal con AVPlay (y las próximas veces también). */
function openWide(el: HTMLVideoElement, url: string): void {
    wide.add(url);
    // Primero se suelta el canal: la lista solo deja ver una cosa a la vez.
    el.pause();
    el.removeAttribute('src');
    el.querySelectorAll('source').forEach((source) => source.remove());
    el.load();
    adoptVideo(el);
    native = true;
    openingVideo(url, live.id);
    el.src = url;
    el.load();
    void el.play();
}

export function installWebTvVideo(samsung: boolean): void {
    setVideoSink((op, data) => {
        if (op === 'rect') {
            rect = { ...rect, x: 0, y: 0, ...(data as Partial<typeof rect>) };
            place();
        } else if (op === 'subStyle') placeSubs();
        else if (native) avCommand(op, data);
        else if (op === 'audio') pageAudio(Number(data.track));
        else if (op === 'subtitles')
            pageSubs(data.off ? -1 : Number(data.track));
    });
    startNativeVideo({
        tracks: (kind) => {
            if (native) return;
            if (kind === 'subs') searchFile();
            pageTracks();
        },
        note: () =>
            native && av.url
                ? 'Reproductor de la tele'
                : `Reproductor normal (${samsung ? probe() : 'LG'})${file.note ? ` · ${file.note}` : ''}`,
        released: () => {
            native = false;
        },
        withSubs: () => withSubs(),
        search: () => {
            const el = page();
            const url = live.item;
            if (
                native ||
                !el ||
                !liveUrl(el) ||
                htmlAudio(el).length > 1 ||
                !canWiden(url)
            )
                return null;
            return () => {
                showAudio = true;
                netToast('Buscando otros audios…', 4000);
                openWide(el, url);
            };
        },
    });
    const withSubs = () => {
        const el = page();
        const { url } = file;
        const id = live.id;
        if (!samsung || native || avplay() || !fromMsx() || !el || !url || !id)
            return null;
        if (!file.failed && !noRead) return null;
        return () => {
            const prefs = subsPrefs();
            const job = {
                url: tvRewrite(url),
                id,
                title: titleNow(),
                seconds: el.currentTime || 0,
                audio:
                    htmlAudio(el).filter((t) => t.enabled)[0]?.language || '',
                subs: prefs.subLang || 'es',
            };
            el.pause();
            netToast('Abriendo con subtítulos…', 6000);
            void openInMsx(job).then((left) => left || void el.play());
        };
    };
    tv().__zenitPlayer = {
        inline: true,
        current: (kind: string, url: string, id?: string) => {
            const el = page();
            showAudio = false;
            Object.assign(lg, {
                id: '',
                audio: [],
                subs: [],
                audioOn: 0,
                subOn: -1,
            });
            if (el && wantsAvPlay(kind, url)) {
                if (!native) adoptVideo(el);
                native = true;
            } else if (native) releaseVideo();
            openingVideo(url, id);
            const channel = kind === 'live' && /\/live\//i.test(url);
            resetFile(!native && /\/(movie|series)\//i.test(url) ? url : '');
            Object.assign(live, {
                url: '',
                item: channel ? url : '',
                id,
                stage: 0,
                played: false,
            });
            if (el && !native && channel) {
                // Al cambiar de formato, el primer intento «falla»: que no salga un aviso.
                el.play = () => {
                    delete (el as unknown as { play?: unknown }).play;
                    return el.play().catch((error) => {
                        if (
                            live.item !== url ||
                            live.stage < 1 ||
                            live.stage > 2
                        )
                            throw error;
                    });
                };
            }
            if (el && !native && channel && tsHosts().includes(hostOf(url))) {
                // Se cambia justo antes de cargar, para no pedir el canal dos veces.
                el.load = () => {
                    delete (el as unknown as { load?: unknown }).load;
                    if (liveUrl(el))
                        setSource(el, liveUrl(el).replace(/\.m3u8$/i, '.ts'));
                    el.load();
                };
            }
        },
    };
    let heard = 0;
    document.addEventListener(
        'playing',
        () => {
            if (native) return;
            watchLg();
            if (samsung && file.url && heard !== file.turn) preferAudio();
            heard = file.turn;
        },
        true
    );
    setInterval(() => {
        const el = native ? null : page();
        if (el && file.on) fileSubs(el);
    }, 250);
    for (const name of ['error', 'ended'])
        document.addEventListener(
            name,
            (event) => !native && onCut(event),
            true
        );
    setInterval(() => {
        if (!native) {
            const el = page();
            if (el) watchLive(el);
        } else if (av.started && av.want && !av.busy && !document.hidden) {
            if (Date.now() - av.alive < AV_FROZEN_MS) return;
            av.alive = Date.now();
            report('error', { message: 'parado' });
        } else av.alive = Date.now();
    }, 1000);
    subsBox = document.createElement('div');
    subsBox.id = 'zenit-tv-subs';
    document.body.append(subsBox);
    if (!samsung) return;

    screen = document.createElement('object');
    screen.id = 'zenit-avplay';
    screen.setAttribute('type', 'application/avplayer');
    document.body.prepend(screen);
    place();
    if (!avplay()) {
        // Lo da la propia tele al pedir esta dirección especial; si no, error 404 y nada cambia.
        const script = document.createElement('script');
        script.src = '$WEBAPIS/webapis/webapis.js';
        script.onload = () => (asked = 'cargado');
        script.onerror = () => (asked = 'no está');
        document.head.append(script);
    }
    document.addEventListener('visibilitychange', () => {
        if (!av.ready) return;
        attempt(() =>
            document.hidden ? avplay()?.suspend() : avplay()?.restore()
        );
    });
    addEventListener('pagehide', closeAv);
}
