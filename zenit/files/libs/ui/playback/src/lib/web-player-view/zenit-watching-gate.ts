import {
    computed,
    effect,
    signal,
    untracked,
    type Signal,
} from '@angular/core';

interface OtherDevice {
    readonly d: string;
    readonly name: string;
}

/** Lo pone la app (apps/web/src/zenit-watching.ts); sin ello, todo se abre como siempre. */
interface Watching {
    ui?: unknown;
    claim(url: string, decided?: boolean): true | Promise<boolean>;
    release(): void;
}
const watching = () =>
    (globalThis as { __zenitWatching?: Watching }).__zenitWatching;

type GateState = 'open' | 'checking' | 'ask' | 'taking' | 'stopped';

/**
 * Zenit Play (Mac, Windows, móvil y iPhone): si la cuenta ya se está usando en
 * otro aparato, no se abre el vídeo hasta que se elige «Ver aquí»; y si eso se
 * pulsa en otro sitio, el de aquí se quita (así suelta la conexión) y queda el
 * botón para volver por donde iba. Se crea en el constructor del componente.
 */
export class ZenitWatchingGate {
    readonly state = signal<GateState>('open');
    readonly blocked = computed(() => this.state() !== 'open');
    readonly others = signal<readonly OtherDevice[]>([]);
    readonly limit = signal(1);
    /** Por dónde se había quedado al pararse (segundos); 0 = como diga el vídeo. */
    readonly resumeAt = signal(0);
    private answer?: (device: string | null) => void;
    private turn = 0;

    /** Lo que llama zenit-watching.ts. */
    private readonly ui = {
        ask: (others: readonly OtherDevice[], limit: number) =>
            new Promise<string | null>((resolve) => {
                this.answer = resolve;
                this.others.set(others);
                this.limit.set(limit);
                this.state.set('ask');
            }),
        waiting: (on: boolean) => on && this.state.set('taking'),
        stopped: () => this.state.set('stopped'),
    };

    constructor(
        private readonly deps: {
            readonly url: Signal<string>;
            readonly position: () => number;
        }
    ) {
        effect(() => {
            const url = deps.url();
            untracked(() => {
                this.resumeAt.set(0);
                this.open(url, false);
            });
        });
    }

    pick(device: string | null): void {
        this.answer?.(device);
        this.answer = undefined;
    }

    /** «Ver aquí» en el aparato que se había parado. */
    watchHere(): void {
        this.open(this.deps.url(), true);
    }

    destroy(): void {
        this.turn += 1;
        this.pick(null);
        const bridge = watching();
        if (bridge?.ui !== this.ui) return;
        bridge.release();
        bridge.ui = undefined;
    }

    private open(url: string, decided: boolean): void {
        const turn = ++this.turn;
        this.pick(null);
        const bridge = watching();
        if (!bridge || !url) {
            this.state.set('open');
            return;
        }
        bridge.ui = this.ui;
        this.state.set('checking');
        const free = bridge.claim(url, decided);
        if (free === true) {
            this.state.set('open');
            return;
        }
        void free.then((ok) => {
            if (turn !== this.turn) return;
            if (ok && decided) this.resumeAt.set(this.deps.position());
            this.state.set(ok ? 'open' : 'stopped');
        });
    }
}
