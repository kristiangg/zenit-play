/**
 * Zenit Play (teles): «Tu cuenta ya se está usando en otro aparato». Lo común
 * (cuándo se avisa y cuándo se para) está en apps/web/src/zenit-watching.ts;
 * aquí, las ventanas con el mando y cómo se suelta y se recupera el vídeo.
 */
import { installWatching, type OtherDevice } from '../../../web/src/zenit-watching';
import { clockText } from './zenit-clock';
import { choose } from './zenit-org';

const w = window as unknown as {
    /** player.ts: suelta el vídeo sin salir de él; devuelve cómo volver a abrirlo por donde iba. */
    __zenitHold?: () => { url: string; resume: () => void } | null;
    __zenitTv?: { stop?: () => void };
};
const leave = () => w.__zenitTv?.stop?.();

/**
 * «Parando el otro aparato…», grande y en el centro. Se queda hasta que hay
 * imagen: el proveedor puede tardar medio minuto en dar por libre la conexión.
 */
let taking: HTMLElement | null = null;
let takingTimer: ReturnType<typeof setTimeout> | undefined;
/** Sin noticias del vídeo en este tiempo, el aviso ya no dice la verdad. */
const TAKING_MAX_MS = 60_000;

function hideTaking(): void {
    clearTimeout(takingTimer);
    taking?.remove();
    taking = null;
}

function showTaking(): void {
    hideTaking();
    taking = document.createElement('div');
    taking.id = 'zenit-taking';
    taking.setAttribute('role', 'status');
    const title = document.createElement('b');
    title.textContent = 'Parando el otro aparato…';
    const text = document.createElement('span');
    text.textContent = 'Puede tardar un poco.';
    taking.append(title, text);
    document.body.append(taking);
}

/** Ya se puede abrir el vídeo: el aviso se quita cuando se ve, falla o se sale de él. */
function hideTakingWhenPlaying(): void {
    clearTimeout(takingTimer);
    const shown = taking;
    const until = Date.now() + TAKING_MAX_MS;
    const check = () => {
        if (!shown || taking !== shown) return;
        // Con getAttribute, que en Android y Samsung es lo que tiene abierto su reproductor.
        const open = document.querySelector('.native-player video')?.getAttribute('src');
        if (Date.now() > until || !open) hideTaking();
        else takingTimer = setTimeout(check, 500);
    };
    takingTimer = setTimeout(check, 1000);
}

export function installWatchingTv(): void {
    const watching = installWatching();
    // Si se sale mientras se espera, el aviso no se queda encima de la lista.
    const { release } = watching;
    watching.release = () => {
        hideTaking();
        release();
    };
    // Estos eventos no suben por la página: se escuchan al bajar.
    for (const name of ['playing', 'error'])
        document.addEventListener(name, (e) => e.target instanceof HTMLMediaElement && hideTaking(), true);
    const ask = async (others: OtherDevice[], limit: number): Promise<string | null> => {
        hideTaking();
        const title = 'Tu cuenta ya se está usando en otro aparato';
        if (others.length === 1) {
            const i = await choose(title, ['▶ Ver aquí y parar el otro', 'Cancelar'], 'Tu cuenta deja ver en un aparato a la vez.');
            return i === 0 ? others[0].d : null;
        }
        const i = await choose(
            title,
            [...others.map((o) => `⏹ Parar: ${o.name}`), 'Cancelar'],
            `Tu cuenta deja ver en ${limit} aparatos a la vez. ¿Cuál paramos para ver aquí?`
        );
        return others[i]?.d ?? null;
    };
    watching.ui = {
        ask,
        clock: clockText,
        waiting: (on) => (on ? showTaking() : hideTakingWhenPlaying()),
        stopped: () => {
            hideTaking();
            const held = w.__zenitHold?.();
            if (!held) return leave();
            void (async () => {
                const i = await choose(
                    'Se está viendo en otro aparato',
                    ['▶ Ver aquí'],
                    'Tu cuenta se está usando en otro aparato y por eso se ha parado aquí.'
                );
                if (i === 0 && (await watching.claim(held.url, true))) held.resume();
                else leave();
            })();
        },
    };
}
