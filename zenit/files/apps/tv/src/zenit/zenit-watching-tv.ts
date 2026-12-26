/**
 * Zenit Play (teles): «Tu cuenta ya se está usando en otro aparato». Lo común
 * (cuándo se avisa y cuándo se para) está en apps/web/src/zenit-watching.ts;
 * aquí, las ventanas con el mando y cómo se suelta y se recupera el vídeo.
 */
import { installWatching, type OtherDevice } from '../../../web/src/zenit-watching';
import { clockText } from './zenit-clock';
import { netToast } from './zenit-failover';
import { choose } from './zenit-org';

const w = window as unknown as {
    /** player.ts: suelta el vídeo sin salir de él; devuelve cómo volver a abrirlo por donde iba. */
    __zenitHold?: () => { url: string; resume: () => void } | null;
    __zenitTv?: { stop?: () => void };
};
const leave = () => w.__zenitTv?.stop?.();

export function installWatchingTv(): void {
    const watching = installWatching();
    const ask = async (others: OtherDevice[], limit: number): Promise<string | null> => {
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
        waiting: (on) => {
            if (on) netToast('Parando el otro aparato… Puede tardar un poco.', 60_000);
            else document.getElementById('zenit-net-toast')?.classList.remove('show');
        },
        stopped: () => {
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
