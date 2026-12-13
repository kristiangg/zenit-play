/**
 * Zenit Play: el mando a pantalla completa, como en las apps IPTV de siempre.
 *
 * Con los controles ocultos:
 *   - En directo, derecha/izquierda cambian al canal siguiente/anterior.
 *   - En películas y series, derecha/izquierda avanzan/retroceden 10 s
 *     (30 s si se mantiene pulsado).
 * En la barra de reproducción, derecha/izquierda mueven la posición y, al
 * soltar (o con OK), sigue la reproducción desde ahí.
 */
import { clockText, realNow } from './zenit-clock';

interface ZenitTv {
    playing?: { kind: string; title: string };
    zap(step: number): { title: string; number: number } | undefined;
    seekBy(seconds: number): void;
    seekTo(seconds: number): void;
    previousChannel?(): string | undefined;
}

const tv = () =>
    (window as unknown as { __zenitTv?: ZenitTv }).__zenitTv;

function videoTimes(): { now: number; total: number } {
    const v = document.querySelector<HTMLVideoElement>('.native-player video');
    return {
        now: v && Number.isFinite(v.currentTime) ? v.currentTime : 0,
        total: v && Number.isFinite(v.duration) ? v.duration : 0,
    };
}

function clock(seconds: number): string {
    const s = Math.max(0, Math.round(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// ---------------------------------------------------------------- aviso

let osd: HTMLElement | null = null;
let osdTimer: ReturnType<typeof setTimeout> | undefined;

function show(text: string, fraction?: number, hint?: string): void {
    if (!osd) {
        osd = document.createElement('div');
        osd.id = 'zenit-osd';
        osd.innerHTML = '<span></span><em></em><i><b></b></i>';
        document.body.append(osd);
    }
    (osd.firstElementChild as HTMLElement).textContent = text;
    const small = osd.querySelector('em') as HTMLElement;
    small.textContent = hint ?? '';
    small.style.display = hint ? '' : 'none';
    const bar = osd.querySelector('i') as HTMLElement;
    if (fraction === undefined) bar.style.display = 'none';
    else {
        bar.style.display = '';
        (bar.firstElementChild as HTMLElement).style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
    }
    osd.classList.add('on');
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => osd?.classList.remove('on'), 2500);
}

// ---------------------------------------------------------------- barra

let scrubTarget: number | null = null;
let scrubTimer: ReturnType<typeof setTimeout> | undefined;

function scrub(direction: number, repeat: boolean, total: number, now: number) {
    const step = repeat ? 30 : 10;
    const base = scrubTarget ?? now;
    scrubTarget = Math.max(0, Math.min(total > 0 ? total - 1 : Infinity, base + direction * step));
    show(`${direction > 0 ? '⏩' : '⏪'} ${clock(scrubTarget)} / ${clock(total)}`, total ? scrubTarget / total : undefined);
    clearTimeout(scrubTimer);
    scrubTimer = setTimeout(commitScrub, 900);
}

function commitScrub(): void {
    clearTimeout(scrubTimer);
    if (scrubTarget === null) return;
    const target = scrubTarget;
    scrubTarget = null;
    tv()?.seekTo(target);
}

// ---------------------------------------------------------------- teclas

function arrow(event: KeyboardEvent): number {
    if (event.key === 'ArrowRight' || event.keyCode === 39) return 1;
    if (event.key === 'ArrowLeft' || event.keyCode === 37) return -1;
    return 0;
}

// ---------------------------------------------------------------- hora de fin

/** Posición y duración tal como las enseñan los controles («125:26 / 149:21»). */
function shownTimes(): { now: number; total: number } | null {
    const spans = document.querySelectorAll<HTMLElement>('.native-player .player-controls span');
    for (const span of Array.from(spans)) {
        const m = /^\s*(\d+):(\d\d)\s*\/\s*(\d+):(\d\d)\s*$/.exec(span.textContent ?? '');
        if (m) return { now: +m[1] * 60 + +m[2], total: +m[3] * 60 + +m[4] };
    }
    return null;
}

/** "Acabas a las 22:47" en películas y episodios (se mueve si está en pausa). */
function installEndTime(): void {
    let box: HTMLElement | null = null;
    setInterval(() => {
        const kind = tv()?.playing?.kind;
        const player = document.querySelector('.native-player.fullscreen');
        const v = document.querySelector<HTMLVideoElement>('.native-player video');
        const { now, total } = videoTimes();
        const dormant = !!document.querySelector('.player-controls.dormant');
        const show =
            !!player && !!kind && kind !== 'live' && total > 0 && !dormant && !!v;
        if (!show) {
            box?.classList.remove('on');
            return;
        }
        if (!box) {
            box = document.createElement('div');
            box.id = 'zenit-ends';
            document.body.append(box);
        }
        // Se usa la misma posición que se ve en pantalla («125:26 / 149:21»): así,
        // al adelantar o retrasar, la hora de fin cambia a la vez que el contador.
        const shown = shownTimes();
        // (El <video> que se lee aquí a veces trae una duración distinta a la de los
        // controles: en la tele salía justo una hora de más.)
        const left = shown && shown.total > 0 ? shown.total - shown.now : total - now;
        // Con la hora y la zona del panel: hay teles con la zona mal puesta.
        const end = clockText(realNow() + Math.max(0, left) * 1000);
        box.textContent = v!.paused
            ? `En pausa · si sigues ahora, acabas a las ${end}`
            : `Acabas a las ${end}`;
        box.classList.add('on');
    }, 1000);
}

/**
 * ◀ sin nada más a la izquierda (p. ej. el primer episodio de una serie):
 * se va al menú lateral, como desde cualquier otro sitio.
 */
/**
 * Mantener pulsado OK sobre una película, serie o canal la marca (o quita)
 * de favoritos sin entrar. Pulsar y soltar enseguida la abre, como siempre.
 */
const LONG_PRESS_MS = 650;
const FAVORITE_CARDS = '.poster-card, .channel-card, .live-layout .channel';

function installLongPressFavorite(): void {
    let pressed: { el: HTMLElement; long: boolean; timer: number } | null = null;
    const isOk = (event: KeyboardEvent) =>
        event.key === 'Enter' || event.keyCode === 13 || event.keyCode === 23;
    const card = () => {
        const el = document.activeElement as HTMLElement | null;
        return el?.matches?.(FAVORITE_CARDS) ? el : null;
    };
    window.addEventListener(
        'keydown',
        (event) => {
            if (!isOk(event)) return;
            if (pressed) {
                // Repeticiones mientras se mantiene: no hacen nada más.
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            if (document.querySelector('[data-tv-modal], .native-player.fullscreen')) return;
            const el = card();
            if (!el || event.repeat) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const state = {
                el,
                long: false,
                timer: window.setTimeout(() => {
                    state.long = true;
                    toggleFavorite(el);
                }, LONG_PRESS_MS),
            };
            pressed = state;
        },
        true
    );
    window.addEventListener(
        'keyup',
        (event) => {
            if (!isOk(event) || !pressed) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const { el, long, timer } = pressed;
            clearTimeout(timer);
            pressed = null;
            if (!long && el.isConnected) el.click();
        },
        true
    );
    // Si la app se va a segundo plano con el botón pulsado.
    window.addEventListener('blur', () => {
        if (pressed) clearTimeout(pressed.timer);
        pressed = null;
    });
}

function toggleFavorite(el: HTMLElement): void {
    // En Deportes hoy, mantener OK es «Cambiar canal» (zenit-sports.tsx).
    if (el.classList.contains('zenit-sport-card')) {
        window.dispatchEvent(
            new CustomEvent('zenit-sport-long', { detail: el.dataset.focus ?? '' })
        );
        return;
    }
    const w = window as unknown as {
        __zenitItems?: Map<string, unknown>;
        __zenitTv?: { favorite(item: unknown): Promise<void> | void; isFavorite(item: unknown): boolean };
    };
    const item = w.__zenitItems?.get(el.dataset.itemId ?? el.dataset.focus ?? '');
    const model = w.__zenitTv;
    if (!item || !model?.favorite) return;
    const was = model.isFavorite(item);
    void Promise.resolve(model.favorite(item)).catch(() => undefined);
    favoriteToast(was ? 'Quitado de favoritos' : '♥ Añadido a favoritos');
}

function favoriteToast(text: string): void {
    document.getElementById('zenit-fav-toast')?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-fav-toast';
    box.className = 'zenit-fav-toast';
    box.textContent = text;
    document.body.append(box);
    setTimeout(() => box.remove(), 1800);
}

function installLeftToMenu(): void {
    document.addEventListener(
        'keydown',
        (event) => {
            if (event.key !== 'ArrowLeft' && event.keyCode !== 37) return;
            if (document.querySelector('.native-player.fullscreen, [data-tv-modal]')) return;
            const before = document.activeElement as HTMLElement | null;
            if (!before || before.closest('nav') || before instanceof HTMLInputElement) return;
            setTimeout(() => {
                if (document.activeElement !== before) return; // ya se ha movido
                if (event.defaultPrevented && !before.isConnected) return;
                // Dentro de Ajustes: a la lista de apartados (la de la izquierda), no al menú.
                if (before.closest('[data-settings-panel]')) {
                    const tab = document.querySelector<HTMLElement>(
                        '.settings-categories [aria-selected="true"]'
                    );
                    if (tab) {
                        tab.focus();
                        tab.scrollIntoView({ block: 'nearest' });
                        return;
                    }
                }
                const nav =
                    document.querySelector<HTMLElement>('nav [aria-current="page"]') ??
                    document.querySelector<HTMLElement>('nav button');
                nav?.focus();
            }, 150);
        },
        true
    );
}

/**
 * Canal anterior sin botón especial: en directo y con la pantalla limpia,
 * mantener pulsado OK salta al canal que se veía antes (y otra vez, vuelve).
 * Pulsar y soltar OK enseguida saca los controles, como siempre.
 */
function canJumpBack(): boolean {
    return (
        tv()?.playing?.kind === 'live' &&
        !!document.querySelector('.native-player.fullscreen .player-controls.dormant') &&
        !document.querySelector('[data-tv-modal], .live-overlay-panel')
    );
}

function jumpBack(): void {
    const title = tv()?.previousChannel?.();
    show(title ? `↩ ${title}` : 'Aún no hay canal anterior');
}

let replaying = false;

function installLongPressPrevious(): void {
    let pressed: { long: boolean; timer: number } | null = null;
    const isOk = (event: KeyboardEvent) =>
        event.key === 'Enter' || event.keyCode === 13 || event.keyCode === 23;
    window.addEventListener(
        'keydown',
        (event) => {
            if (replaying || !isOk(event)) return;
            if (pressed) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            if (event.repeat || !canJumpBack()) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const state = {
                long: false,
                timer: window.setTimeout(() => {
                    state.long = true;
                    jumpBack();
                }, LONG_PRESS_MS),
            };
            pressed = state;
        },
        true
    );
    window.addEventListener(
        'keyup',
        (event) => {
            if (!isOk(event) || !pressed) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const { long, timer } = pressed;
            clearTimeout(timer);
            pressed = null;
            if (long) return;
            // Pulsación corta: lo de siempre (aparecen los controles).
            replaying = true;
            try {
                document.dispatchEvent(
                    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
                );
            } finally {
                replaying = false;
            }
        },
        true
    );
    window.addEventListener('blur', () => {
        if (pressed) clearTimeout(pressed.timer);
        pressed = null;
    });
}

/** Las primeras veces que se cambia de canal, recuerda cómo volver. */
function previousHint(before?: string): string | undefined {
    if (!before) return undefined;
    const seen = Number(localStorage.getItem('zenit.prevHint') || 0);
    if (seen >= 5) return undefined;
    localStorage.setItem('zenit.prevHint', String(seen + 1));
    return `Mantén pulsado OK para volver a ${before}`;
}

export function installRemote(): void {
    installEndTime();
    installLongPressPrevious();
    // Avisos cortos de otras piezas (p. ej. «↩ canal anterior»).
    window.addEventListener('zenit-osd', (event) => show(String((event as CustomEvent).detail ?? '')));
    installLeftToMenu();
    installLongPressFavorite();
    document.addEventListener(
        'keydown',
        (event) => {
            if (!document.querySelector('.native-player.fullscreen')) return;
            // Con menús abiertos (canales, guía, audio…) las flechas son suyas.
            if (
                document.querySelector('[data-tv-modal]') ||
                document.querySelector('.live-overlay-panel')
            )
                return;
            const model = tv();
            const kind = model?.playing?.kind;
            if (!model || !kind) return;
            const active = document.activeElement;
            const onBar = !!active?.matches?.('.seek input[type="range"]');

            if (onBar && (event.key === 'Enter' || event.keyCode === 13)) {
                if (scrubTarget !== null) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    commitScrub();
                }
                return;
            }
            const direction = arrow(event);
            if (!direction) return;
            const dormant = !!document.querySelector('.player-controls.dormant');

            if (onBar && kind !== 'live') {
                event.preventDefault();
                event.stopImmediatePropagation();
                const { now, total } = videoTimes();
                scrub(direction, event.repeat, total, now);
                return;
            }
            if (!dormant) return; // controles a la vista: las flechas mueven el foco

            event.preventDefault();
            event.stopImmediatePropagation();
            if (kind === 'live') {
                const before = model.playing?.title;
                const next = model.zap(direction);
                if (next)
                    show(
                        `${String(next.number).padStart(2, '0')} · ${next.title}`,
                        undefined,
                        previousHint(before)
                    );
                else show(direction > 0 ? 'Es el último canal de la lista' : 'Es el primer canal de la lista');
                return;
            }
            const step = event.repeat ? 30 : 10;
            const { now, total } = videoTimes();
            model.seekBy(direction * step);
            const target = Math.max(0, now + direction * step);
            show(
                `${direction > 0 ? '+' : '−'}${step} s · ${clock(target)} / ${clock(total)}`,
                total ? target / total : undefined
            );
        },
        true
    );
}
