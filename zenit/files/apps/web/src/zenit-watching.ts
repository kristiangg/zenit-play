/**
 * Zenit Play: límite de conexiones de la cuenta.
 *
 * Con dos aparatos en una cuenta de una conexión, el proveedor corta a uno, la
 * app reconecta, eso corta al otro, y así todo el rato. Aquí cada aparato le
 * dice al panel que está viendo algo (ni qué ni con qué perfil). Al darle a
 * ver, si ya están todas ocupadas, se pregunta; y un aparato solo se para si en
 * otro se ha pulsado «Ver aquí»: un corte del servidor reconecta como siempre.
 *
 * Si el panel no contesta, se ve igual. Cambiar de canal no espera a nada.
 * Lo que se enseña y cómo se para el vídeo lo pone cada app (WatchingUi):
 * zenit-watching-tv.ts y zenit-watching-gate.ts.
 */
import { withAppId } from './zenit-app-id';
import { maxConnections } from './zenit-expiry';
import { familyApi } from './family-config';
import { getFamilyToken } from './family-gate';
import { deviceId } from './zenit-kids-time';

export interface OtherDevice {
    d: string;
    /** «Tele Samsung · desde las 21:10». */
    name: string;
}

interface Reply {
    state: 'ok' | 'full' | 'stopped';
    /** `app`: 'androidtv', 'iphone'… (zenit-app-id.ts); `since`: desde cuándo está viendo (hora del panel). */
    others?: { d: string; app: string; since: number }[];
    gone?: boolean;
    quick?: boolean;
}

export interface WatchingUi {
    /** Están todas ocupadas: ¿cuál se para? null = no ver nada aquí. */
    ask(others: OtherDevice[], limit: number): Promise<string | null>;
    /** Se está parando el otro aparato (true) o ya se puede ver (false). */
    waiting(on: boolean): void;
    /** Hay que parar el vídeo de aquí y decir que se está viendo en otro sitio. */
    stopped(): void;
    /** La hora, si el aparato no la lleva bien (teles). */
    clock?(at: number): string;
}

export interface ZenitWatching {
    ui?: WatchingUi;
    /**
     * Antes de abrir un vídeo. true = adelante, sin esperar.
     * `decided`: ya ha pulsado «Ver aquí», no se le pregunta otra vez si solo hay un aparato que parar.
     */
    claim(url: string, decided?: boolean): true | Promise<boolean>;
    /** Se ha dejado de ver (si se abre otra cosa enseguida, no cuenta). */
    release(): void;
    /** El vídeo se ha cortado: ¿sigue siendo de este aparato? Si no, ya se ha parado. */
    stillMine(): Promise<boolean>;
}

const BEAT_MS = 45_000;
/** Con Zenit abierto en otro aparato de la cuenta: por si allí pulsan «Ver aquí». */
const QUICK_MS = 5000;
/** Lo mismo que en el panel: sin avisar en este tiempo cuenta como apagado. */
const ALIVE_MS = 120_000;
/** Lo que se espera al panel antes de empezar a ver. */
const START_WAIT_MS = 1000;
/** Lo que se espera a que se pare el otro aparato. */
const GONE_WAIT_MS = 55_000;
const RELEASE_MS = 3000;

let ui: WatchingUi | undefined;
/** Este aparato está viendo algo del proveedor. */
let holding = false;
/** Cada vez que se abre o se deja algo: lo que se contestó para lo de antes ya no vale. */
let turn = 0;
let asking: Promise<boolean> | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
let lastBeat = 0;
let lastTick = 0;
let quick = false;

const sleep = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));

/** null = el panel no contesta (o no le vale la sesión): como si no existiera. */
async function call(body: Record<string, unknown>, keepalive = false): Promise<Reply | null> {
    const token = getFamilyToken();
    if (!token) return null;
    try {
        const res = await fetch(withAppId(familyApi('api/watching')), {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ d: deviceId(), ...body }),
            cache: 'no-store',
            keepalive,
        });
        return res.ok ? ((await res.json()) as Reply) : null;
    } catch {
        return null;
    }
}

/** Lo que gasta la conexión del proveedor: no lo descargado ni lo grabado en el aparato. */
const usesConnection = (url: string) =>
    /^https?:\/\//i.test(url) && !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(url);

function hold(): void {
    holding = true;
    lastBeat = lastTick = Date.now();
}

function end(wait = 0): void {
    holding = false;
    const mine = ++turn;
    clearTimeout(releaseTimer);
    releaseTimer = undefined;
    if (!wait) void call({ end: true }, true);
    else setTimeout(() => turn === mine && void call({ end: true }, true), wait);
}

/** En otro aparato han pulsado «Ver aquí» (o, al volver a la app, ya están todas ocupadas). */
function stopHere(): void {
    ui?.stopped();
    // Primero se suelta el vídeo; al quitar el apunte, el otro sabe que ya puede empezar.
    end(700);
}

/** Para el otro aparato y espera a que suelte la conexión. */
async function take(other: string, mine: number): Promise<boolean> {
    ui?.waiting(true);
    try {
        const until = Date.now() + GONE_WAIT_MS;
        const sent = await Promise.race([call({ fresh: true, take: other }), sleep(4000)]);
        while (sent && Date.now() < until) {
            // Al principio seguido, que es cuando suele contestar.
            await sleep(until - Date.now() > GONE_WAIT_MS - 12_000 ? 1000 : 2500);
            if (turn !== mine) return false;
            const reply = await Promise.race([call({ gone: other }), sleep(3000)]);
            if (reply?.gone) break;
        }
        return turn === mine;
    } finally {
        ui?.waiting(false);
    }
}

const NAMES: Record<string, string> = {
    androidtv: 'Tele o móvil Android',
    firetv: 'Fire TV',
    samsung: 'Tele Samsung',
    lg: 'Tele LG',
    iphone: 'iPhone',
    ipad: 'iPad',
    'mac-arm64': 'Mac',
    'mac-x64': 'Mac',
    windows: 'Windows',
};

function describe({ d, app, since }: { d: string; app: string; since: number }): OtherDevice {
    const at = new Date(since);
    const clock =
        ui?.clock?.(since) ??
        `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
    return { d, name: `${NAMES[app] ?? 'Otro aparato'} · desde las ${clock}` };
}

async function choose(others: OtherDevice[], mine: number, decided: boolean): Promise<boolean> {
    const other =
        decided && others.length === 1 ? others[0].d : await ui?.ask(others, maxConnections());
    if (turn !== mine || !other || !(await take(other, mine))) return false;
    hold();
    return true;
}

async function start(mine: number, decided: boolean): Promise<boolean> {
    const sent = call({ fresh: true, max: maxConnections() });
    const reply = await Promise.race([sent, sleep(START_WAIT_MS)]);
    if (turn !== mine) return false;
    if (reply?.state === 'full' && ui) return choose((reply.others ?? []).map(describe), mine, decided);
    hold();
    // El panel ha tardado: se ve ya, y si luego dice que están todas ocupadas se pregunta entonces.
    if (!reply)
        void sent.then((late) => {
            if (late?.state === 'full' && holding && turn === mine) stopHere();
        });
    return true;
}

function claim(url: string, decided = false): true | Promise<boolean> {
    clearTimeout(releaseTimer);
    releaseTimer = undefined;
    if (!usesConnection(url)) {
        if (holding || asking) end();
        return true;
    }
    if (holding) return true;
    const mine = ++turn;
    const run: Promise<boolean> = start(mine, decided).finally(() => {
        if (asking === run) asking = null;
    });
    asking = run;
    return run;
}

function release(): void {
    if (!holding && !asking) return;
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => end(), RELEASE_MS);
}

/** «Sigo viendo». false = hay que parar aquí (y ya se ha parado). */
async function beat(timeout: number): Promise<boolean> {
    const mine = turn;
    // El aparato ha estado dormido o en segundo plano: es como volver a empezar.
    const slept = Date.now() - lastTick > ALIVE_MS;
    lastBeat = lastTick = Date.now();
    const reply = await Promise.race([
        call(slept ? { fresh: true, max: maxConnections() } : {}),
        sleep(timeout),
    ]);
    if (!holding || turn !== mine) return true;
    quick = !!reply?.quick;
    if (!reply || reply.state === 'ok') return true;
    stopHere();
    return false;
}

const stillMine = () => (holding ? beat(2000) : Promise.resolve(true));

/** Un corte puede ser por esto: se pregunta ya, sin esperar a que toque. */
function onCut(): void {
    if (holding && Date.now() - lastBeat > 4000) void beat(5000);
}

export function installWatching(): ZenitWatching {
    const w = window as unknown as { __zenitWatching?: ZenitWatching };
    if (w.__zenitWatching) return w.__zenitWatching;
    const api: ZenitWatching = {
        get ui() {
            return ui;
        },
        set ui(next) {
            ui = next;
        },
        claim,
        release,
        stillMine,
    };
    w.__zenitWatching = api;
    setInterval(() => {
        if (holding && Date.now() - lastBeat >= (quick ? QUICK_MS : BEAT_MS) - 500) void beat(5000);
    }, QUICK_MS);
    void call({ open: true });
    for (const name of ['waiting', 'error', 'ended']) document.addEventListener(name, onCut, true);
    window.addEventListener('zenit-cut', onCut);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        if (!holding) void call({ open: true });
        else if (Date.now() - lastTick > ALIVE_MS) void beat(5000);
    });
    // Se cierra la app: libre ya, sin esperar a que caduque.
    window.addEventListener('pagehide', () => {
        if (holding) void call({ end: true }, true);
    });
    return api;
}
