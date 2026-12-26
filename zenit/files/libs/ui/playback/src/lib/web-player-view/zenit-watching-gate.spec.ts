import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ZenitWatchingGate } from './zenit-watching-gate';

interface Ui {
    ask(
        others: { d: string; name: string }[],
        limit: number
    ): Promise<string | null>;
    waiting(on: boolean): void;
    stopped(): void;
}

describe('ZenitWatchingGate', () => {
    const app = globalThis as { __zenitWatching?: unknown };
    let url: WritableSignal<string>;
    const create = () => {
        url = signal('http://prov.test/live/u/p/1.ts');
        const gate = TestBed.runInInjectionContext(
            () => new ZenitWatchingGate({ url, position: () => 90 })
        );
        TestBed.tick();
        return gate;
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    afterEach(() => delete app.__zenitWatching);

    it('no estorba si la app no lo pone', () => {
        expect(create().blocked()).toBe(false);
    });

    it('no abre el vídeo hasta que se elige, y vuelve por donde iba', async () => {
        const bridge = {
            ui: undefined as Ui | undefined,
            claim: jest.fn(async () => {
                const other = await bridge.ui?.ask(
                    [{ d: 'a', name: 'Tele' }],
                    1
                );
                return !!other;
            }),
            release: jest.fn(() => undefined),
        };
        app.__zenitWatching = bridge;
        const gate = create();
        await settle();
        expect(gate.state()).toBe('ask');
        gate.pick('a');
        await settle();
        expect(gate.blocked()).toBe(false);
        expect(gate.resumeAt()).toBe(0);

        bridge.ui?.stopped();
        expect(gate.state()).toBe('stopped');
        gate.watchHere();
        await settle();
        gate.pick('a');
        await settle();
        expect(gate.blocked()).toBe(false);
        expect(gate.resumeAt()).toBe(90);

        gate.destroy();
        expect(bridge.release).toHaveBeenCalledTimes(1);
    });

    it('al cancelar se queda sin abrir, y otro canal vuelve a preguntar', async () => {
        const bridge = {
            ui: undefined as Ui | undefined,
            claim: jest.fn(async () => !!(await bridge.ui?.ask([], 1))),
            release: jest.fn(() => undefined),
        };
        app.__zenitWatching = bridge;
        const gate = create();
        await settle();
        gate.pick(null);
        await settle();
        expect(gate.state()).toBe('stopped');
        url.set('http://prov.test/live/u/p/2.ts');
        TestBed.tick();
        await settle();
        expect(gate.state()).toBe('ask');
    });
});
