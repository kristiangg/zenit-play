/**
 * Zenit Play (Android TV / Fire TV): grabar canales.
 *
 * - "Grabar ahora": hasta que lo pares, hasta que acabe el programa, +30 min…
 *   o hasta la hora que elijas.
 * - Programar: un programa de la guía (justo, con margen o alargando la hora
 *   de fin) o con hora de inicio y fin a mano.
 * - Se guarda en la tele, un pen o una tarjeta (como las descargas).
 * - Mientras graba, el canal que se graba se ve desde la grabación (sin otra
 *   conexión). Si intentas ver otra cosa, avisa antes.
 *
 * La grabación la hace la app Android (ZenitRecordings.java).
 */
import { ZENIT_DOWNLOADS } from '@iptvnator/shared/interfaces';
import { isAndroidShell, runNativePlayer, shellPost } from './android-shell';
import { button, dialog, downloadsState, gb, line, pauseDownload } from './zenit-downloads';

export interface RecordingItem {
    id: string;
    channelId: string;
    title: string;
    status: 'scheduled' | 'recording' | 'done' | 'error' | 'missing';
    startAt: number;
    endAt: number;
    bytes: number;
    error?: string | null;
    meta?: string | null;
    place: 'tele' | 'externo';
    tail?: string;
    play?: string;
}

interface Channel {
    id: string;
    title: string;
    kind: string;
}

interface Programme {
    start: number;
    end: number;
    title: string;
}

let items: RecordingItem[] = [];
const listeners = new Set<(items: RecordingItem[]) => void>();

function send(op: string, data: Record<string, unknown> = {}): void {
    shellPost('zenitRecordings', op, data);
}

export function recordings(): RecordingItem[] {
    return items;
}

export function subscribeRecordings(listener: (items: RecordingItem[]) => void): () => void {
    listeners.add(listener);
    listener(items);
    return () => listeners.delete(listener);
}

export const activeRecordings = () => items.filter((i) => i.status === 'recording');

/** El canal se está grabando: se ve desde la grabación (sin otra conexión). */
export function recordingOf(channelId: string | undefined): RecordingItem | undefined {
    return channelId ? activeRecordings().find((i) => i.channelId === channelId) : undefined;
}

// ---------------------------------------------------------------- horas

const pad = (n: number) => String(n).padStart(2, '0');
export const hhmm = (t: number) => {
    const d = new Date(t);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function dayLabel(t: number): string {
    const d = new Date(t);
    const today = new Date();
    const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((start(d) - start(today)) / 86400e3);
    if (diff === 0) return 'Hoy';
    if (diff === 1) return 'Mañana';
    return d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric' });
}

export const when = (t: number) => `${dayLabel(t).toLowerCase()} ${hhmm(t)}`;

function roundUp(t: number, minutes: number): number {
    const step = minutes * 60e3;
    return Math.ceil(t / step) * step;
}

/** Live .m3u8 → .ts (así se graba el flujo completo, con todos los audios). */
function liveTs(url: string): string {
    try {
        const u = new URL(url);
        if (/\.m3u8$/i.test(u.pathname)) u.pathname = u.pathname.replace(/\.m3u8$/i, '.ts');
        return u.toString();
    } catch {
        return url;
    }
}

/** Avisa cuando el diálogo se cierra con Atrás o «Cerrar». */
function onClosed(body: HTMLElement, done: () => void): void {
    const observer = new MutationObserver(() => {
        if (!body.isConnected) {
            observer.disconnect();
            done();
        }
    });
    observer.observe(document.body, { childList: true });
}

// ---------------------------------------------------------------- selector de hora

/**
 * Selector con el mando: ▲▼ cambian el valor (día, hora, minutos de 5 en 5),
 * ◀▶ pasan de uno a otro. Devuelve la hora elegida o null.
 */
function pickTime(title: string, initial: number, hint = ''): Promise<number | null> {
    return new Promise((resolve) => {
        const { body, close } = dialog(title);
        let settled = false;
        onClosed(body, () => {
            if (!settled) {
                settled = true;
                resolve(null);
            }
        });
        let value = roundUp(initial, 5);
        if (hint) body.append(line(hint));
        const row = document.createElement('div');
        row.className = 'zenit-time-picker';
        const day = document.createElement('button');
        const hour = document.createElement('button');
        const minute = document.createElement('button');
        day.className = hour.className = minute.className = 'zenit-time-part';
        const sep = document.createElement('span');
        sep.textContent = ':';
        row.append(day, hour, sep, minute);
        const render = () => {
            const d = new Date(value);
            day.textContent = dayLabel(value);
            hour.textContent = pad(d.getHours());
            minute.textContent = pad(d.getMinutes());
        };
        const step = (el: HTMLElement, sign: number) => {
            if (el === day) value += sign * 86400e3;
            if (el === hour) value += sign * 3600e3;
            if (el === minute) value += sign * 5 * 60e3;
            render();
        };
        for (const el of [day, hour, minute])
            el.addEventListener('keydown', (event) => {
                const up = event.key === 'ArrowUp' || event.keyCode === 38;
                const down = event.key === 'ArrowDown' || event.keyCode === 40;
                if (!up && !down) return;
                event.preventDefault();
                event.stopPropagation();
                step(el, up ? 1 : -1);
            });
        render();
        body.append(row, line('▲▼ cambia · ◀▶ día, hora o minutos'));
        const done = (result: number | null) => {
            if (settled) return;
            settled = true;
            close();
            resolve(result);
        };
        const actions = document.createElement('div');
        actions.className = 'zenit-update-actions';
        actions.append(button('Aceptar', () => done(value)), button('Cancelar', () => done(null)));
        body.append(actions);
        hour.focus();
    });
}

/** Lista de opciones: devuelve el índice elegido (o -1 si se cierra). */
function choose(title: string, options: string[], intro = ''): Promise<number> {
    return new Promise((resolve) => {
        const { body, close } = dialog(title);
        let settled = false;
        const finish = (i: number) => {
            if (settled) return;
            settled = true;
            close();
            resolve(i);
        };
        // Atrás o "Cerrar" = -1.
        onClosed(body, () => {
            if (!settled) {
                settled = true;
                resolve(-1);
            }
        });
        if (intro) body.append(line(intro));
        let first: HTMLElement | null = null;
        options.forEach((text, i) => {
            const b = button(text, () => finish(i));
            body.append(b);
            first ??= b;
        });
        (first as HTMLElement | null)?.focus();
    });
}

async function chooseVolume(): Promise<number | null> {
    const volumes = downloadsState().volumes;
    if (volumes.length <= 1) return 0;
    const i = await choose(
        '¿Dónde lo guardo?',
        volumes.map((v) => `${v.removable ? '💾' : '📺'} ${v.label} · ${gb(v.free)} libres`)
    );
    return i < 0 ? null : volumes[i].index;
}

// ---------------------------------------------------------------- grabar

async function channelUrl(channel: Channel): Promise<string> {
    const zenit = (
        window as unknown as {
            __zenitTv?: { resolve(item: Channel): Promise<{ url: string } | undefined> };
        }
    ).__zenitTv;
    try {
        return liveTs((await zenit?.resolve(channel))?.url ?? '');
    } catch {
        return '';
    }
}

async function schedule(
    channel: Channel,
    title: string,
    startAt: number,
    endAt: number
): Promise<void> {
    const url = await channelUrl(channel);
    if (!/^https?:\/\//i.test(url)) {
        await choose('No se puede grabar', ['Vale'], 'No se ha podido preparar el canal. Inténtalo otra vez.');
        return;
    }
    const volume = await chooseVolume();
    if (volume === null) return;
    send('add', {
        channelId: channel.id,
        url,
        title,
        meta: JSON.stringify(channel),
        volume,
        startAt,
        endAt,
    });
    const now = Date.now();
    await choose(
        startAt <= now + 60e3 ? 'Grabando' : 'Grabación programada',
        ['Vale'],
        startAt <= now + 60e3
            ? `Grabando «${title}»${endAt ? ` hasta las ${hhmm(endAt)}` : ' hasta que la pares'}. La tienes en «Descargas».`
            : `Se grabará «${title}» ${when(startAt)}–${hhmm(endAt)}. Deja la tele encendida o en reposo, con la app instalada.`
    );
}

async function recordNow(channel: Channel, epg: Programme[]): Promise<void> {
    const now = Date.now();
    const current = epg.find((p) => p.start <= now && p.end > now);
    const options: { text: string; end: () => Promise<number | null> }[] = [];
    if (current)
        options.push({
            text: `Hasta que acabe «${current.title}» (${hhmm(current.end)})`,
            end: async () => current.end,
        });
    options.push(
        { text: '30 minutos', end: async () => now + 30 * 60e3 },
        { text: '1 hora', end: async () => now + 60 * 60e3 },
        { text: '2 horas', end: async () => now + 120 * 60e3 },
        {
            text: 'Elegir la hora de fin…',
            end: () => pickTime('¿Hasta qué hora grabo?', (current?.end ?? now) + 15 * 60e3),
        },
        { text: 'Hasta que lo pare', end: async () => 0 }
    );
    const i = await choose(`Grabar ahora · ${channel.title}`, options.map((o) => o.text), '¿Hasta cuándo?');
    if (i < 0) return;
    let end = await options[i].end();
    if (end === null) return;
    if (end && end <= Date.now() + 60e3) end += 86400e3; // una hora "anterior" = mañana
    const title = current ? `${channel.title} · ${current.title}` : channel.title;
    await schedule(channel, title, Date.now(), end);
}

async function recordProgramme(channel: Channel, epg: Programme[]): Promise<void> {
    const now = Date.now();
    const coming = epg.filter((p) => p.end > now).slice(0, 24);
    if (!coming.length) {
        await choose('Sin guía', ['Vale'], 'Este canal no tiene guía. Usa «Elegir inicio y fin».');
        return;
    }
    const i = await choose(
        `Programar · ${channel.title}`,
        coming.map((p) => `${dayLabel(p.start)} ${hhmm(p.start)}–${hhmm(p.end)} · ${p.title}`),
        'Elige el programa'
    );
    if (i < 0) return;
    const p = coming[i];
    const how = await choose(p.title, [
        `Justo el programa (${hhmm(p.start)}–${hhmm(p.end)})`,
        `Con margen (${hhmm(p.start - 5 * 60e3)}–${hhmm(p.end + 15 * 60e3)})`,
        'Alargar: elegir la hora de fin…',
    ]);
    if (how < 0) return;
    let start = p.start;
    let end = p.end;
    if (how === 1) {
        start -= 5 * 60e3;
        end += 15 * 60e3;
    }
    if (how === 2) {
        const picked = await pickTime('¿Hasta qué hora grabo?', p.end + 30 * 60e3, `«${p.title}» acaba a las ${hhmm(p.end)} según la guía.`);
        if (picked === null) return;
        end = picked;
    }
    if (end <= start) end += 86400e3;
    await schedule(channel, `${channel.title} · ${p.title}`, Math.max(start, Date.now()), end);
}

async function recordManual(channel: Channel): Promise<void> {
    const start = await pickTime('¿A qué hora empiezo?', Date.now() + 60 * 60e3);
    if (start === null) return;
    let end = await pickTime('¿A qué hora termino?', start + 60 * 60e3, `Empieza ${when(start)}.`);
    if (end === null) return;
    while (end <= start) end += 86400e3;
    await schedule(channel, `${channel.title} · ${when(start)}`, Math.max(start, Date.now()), end);
}

/** Botón "Grabar" de la TV en directo. */
export async function openRecord(channel: Channel, epg: Programme[]): Promise<void> {
    const running = recordingOf(channel.id);
    if (running) {
        const i = await choose(
            `Grabando · ${channel.title}`,
            [
                '⏹ Parar la grabación',
                'Cambiar la hora de fin…',
                'Que siga hasta que la pare',
                '📅 Programar otra grabación',
            ],
            running.endAt ? `Graba hasta las ${hhmm(running.endAt)}.` : 'Graba hasta que la pares.'
        );
        if (i === 0) send('stop', { id: running.id });
        if (i === 1) {
            const end = await pickTime('¿Hasta qué hora grabo?', (running.endAt || Date.now()) + 15 * 60e3);
            if (end !== null) send('setEnd', { id: running.id, endAt: end });
        }
        if (i === 2) send('setEnd', { id: running.id, endAt: 0 });
        if (i === 3) await recordProgramme(channel, epg);
        return;
    }
    const i = await choose(`Grabar · ${channel.title}`, [
        '⏺ Grabar ahora',
        '📅 Programar un programa de la guía',
        '🕘 Programar eligiendo inicio y fin',
    ]);
    if (i === 0) await recordNow(channel, epg);
    if (i === 1) await recordProgramme(channel, epg);
    if (i === 2) await recordManual(channel);
}

export function stopRecording(id: string): void {
    send('stop', { id });
}
export function deleteRecording(id: string): void {
    send('delete', { id });
}
/** Ver una grabación en el reproductor de siempre (mando, audio, subtítulos…). */
export function playRecording(item: RecordingItem, live = false): void {
    const url = live ? item.tail : item.play;
    if (!url) return;
    const zenit = (
        window as unknown as {
            __zenitTv?: { playDirect?(item: unknown, url: string): Promise<boolean> };
        }
    ).__zenitTv;
    if (zenit?.playDirect)
        void zenit.playDirect(
            {
                id: JSON.stringify(['zenit-local', 'rec', item.id, live ? 'live' : 'start']),
                sourceId: 'zenit-local',
                providerId: item.id,
                kind: 'movie',
                title: item.title,
                raw: {},
            },
            url
        );
    else void runNativePlayer(url, { live: live || item.status === 'recording' });
}

// ---------------------------------------------------------------- una sola conexión

let allowUntil = 0;

/**
 * Antes de abrir algo en directo mientras se graba:
 * - el mismo canal → se ve desde la grabación (devuelve su dirección local);
 * - otra cosa → avisa (con una conexión, la grabación se puede cortar).
 * Devuelve la URL a usar, o null si se cancela.
 */
export async function gatePlayback(itemId: string | undefined, url: string): Promise<string | null> {
    if (/^https?:\/\/(127\.0\.0\.1|localhost):\d+\/rec\//i.test(url)) return url; // grabación de la tele
    const same = recordingOf(itemId);
    if (same?.tail) return same.tail;
    const active = activeRecordings();
    if (active.length && Date.now() >= allowUntil) {
        const rec = active[0];
        const i = await choose('Se está grabando', [
            'Abrir igualmente',
            '⏹ Parar la grabación y abrir',
            'Cancelar',
        ], `Se está grabando «${rec.title}». Tu lista solo deja ver una cosa a la vez: si abres esto, se puede cortar la grabación.`);
        if (i === 0) allowUntil = Date.now() + 10 * 60e3; // no volver a preguntar en un rato
        else if (i === 1) for (const r of active) send('stop', { id: r.id });
        else return null;
    }
    return gateDownloads(url);
}

/** Lo mismo con las descargas: también gastan la única conexión. */
let allowDownloadsUntil = 0;
async function gateDownloads(url: string): Promise<string | null> {
    const busy = downloadsState().items.filter((d) => d.status === 'downloading');
    if (!busy.length || Date.now() < allowDownloadsUntil) return url;
    const i = await choose('Se está descargando', [
        'Abrir igualmente',
        '⏸ Pausar la descarga y abrir',
        'Cancelar',
    ], `Se está descargando «${busy[0].title}». Tu lista solo deja ver una cosa a la vez: si abres esto, se puede cortar la descarga. Si la pausas, luego la reanudas en Descargas.`);
    if (i === 0) {
        allowDownloadsUntil = Date.now() + 10 * 60e3;
        return url;
    }
    if (i === 1) {
        for (const d of busy) pauseDownload(d.id);
        return url;
    }
    return null;
}

export function installRecordings(): void {
    if (!isAndroidShell()) return;
    const w = window as unknown as {
        __zenitRecordingsEvent?: (s: { items: RecordingItem[] }) => void;
        __zenitRecord?: unknown;
    };
    let checked = false;
    w.__zenitRecordingsEvent = (next) => {
        // Quitado de la app: se para la que esté en marcha y se quitan las
        // programadas. Lo ya grabado no se borra. La lista queda vacía: así no
        // sale ningún aviso de «Se está grabando».
        if (!ZENIT_DOWNLOADS) {
            if (checked) return;
            checked = true;
            for (const i of next?.items ?? []) {
                if (i.status === 'recording') stopRecording(i.id);
                if (i.status === 'scheduled') deleteRecording(i.id);
            }
            return;
        }
        items = Array.isArray(next?.items) ? next.items : [];
        listeners.forEach((l) => l(items));
    };
    if (ZENIT_DOWNLOADS) w.__zenitRecord = {
        open: (channel: Channel, epg: Programme[]) => void openRecord(channel, epg),
        subscribe: subscribeRecordings,
        recordingOf,
        stop: stopRecording,
        remove: deleteRecording,
        play: playRecording,
        when,
        hhmm,
        gb,
    };
    send('list');
}

