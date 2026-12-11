/**
 * Zenit Play: Ajustes → Audio y subtítulos.
 * Se guarda en esta TV (localStorage "zenit.subs") y lo usa el reproductor
 * de Android en cada vídeo (apps/tv/src/zenit/zenit-video.ts).
 */
import { useState } from 'preact/hooks';

interface Prefs {
    audioEs: boolean;
    forced: boolean;
    scale: number;
    color: string;
    box: boolean;
}

const DEFAULTS: Prefs = { audioEs: true, forced: true, scale: 1.3, color: '#FFFFFF', box: false };

const SIZES: [number, string][] = [
    [1, 'Pequeño'],
    [1.3, 'Normal'],
    [1.6, 'Grande'],
    [1.9, 'Muy grande'],
];
const COLORS: [string, string][] = [
    ['#FFFFFF', 'Blanco'],
    ['#FFE14D', 'Amarillo'],
    ['#7FE7FF', 'Celeste'],
    ['#9BFF7F', 'Verde'],
];

function read(): Prefs {
    try {
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('zenit.subs') || '{}') };
    } catch {
        return { ...DEFAULTS };
    }
}

export function ZenitSubtitleSettings() {
    const [prefs, setPrefs] = useState<Prefs>(read);
    const change = (next: Partial<Prefs>) => {
        const value = { ...prefs, ...next };
        setPrefs(value);
        try {
            localStorage.setItem('zenit.subs', JSON.stringify(value));
        } catch {
            /* sin espacio */
        }
        (window as unknown as { __zenitSubs?: { changed?(): void } }).__zenitSubs?.changed?.();
    };
    const choice = (on: boolean, text: string, focus: string, onClick: () => void) => (
        <button
            type="button"
            class={`tv-toggle zenit-choice${on ? ' on' : ''}`}
            aria-pressed={on}
            data-focus={focus}
            onClick={onClick}
        >
            {on ? '✓ ' : ''}
            {text}
        </button>
    );
    return (
        <div class="source-form zenit-subs-settings">
            <h2>Audio y subtítulos</h2>
            <p class="muted">
                Se aplica a películas, series, lo emitido y grabaciones. Siempre puedes
                cambiarlo en cada vídeo con «🔊 Audio» y «💬 Subtítulos».
            </p>

            <h3>Idioma</h3>
            <div class="zenit-choice-row">
                {choice(prefs.audioEs, 'Audio en español siempre que lo haya', 'subs:audio-es', () =>
                    change({ audioEs: !prefs.audioEs })
                )}
            </div>
            <div class="zenit-choice-row">
                {choice(
                    prefs.forced,
                    'Subtítulos forzados automáticos (cuando hablan en otro idioma)',
                    'subs:forced',
                    () => change({ forced: !prefs.forced })
                )}
            </div>

            <h3>Tamaño de los subtítulos</h3>
            <div class="zenit-choice-row">
                {SIZES.map(([scale, label]) =>
                    choice(prefs.scale === scale, label, `subs:size:${scale}`, () => change({ scale }))
                )}
            </div>

            <h3>Color</h3>
            <div class="zenit-choice-row">
                {COLORS.map(([color, label]) =>
                    choice(prefs.color === color, label, `subs:color:${color}`, () => change({ color }))
                )}
            </div>

            <h3>Fondo</h3>
            <div class="zenit-choice-row">
                {choice(!prefs.box, 'Solo contorno', 'subs:box:no', () => change({ box: false }))}
                {choice(prefs.box, 'Caja oscura', 'subs:box:yes', () => change({ box: true }))}
            </div>

            <div class="zenit-subs-preview">
                <span
                    style={{
                        color: prefs.color,
                        fontSize: `${Math.round(30 * prefs.scale)}px`,
                        background: prefs.box ? 'rgba(0,0,0,.67)' : 'transparent',
                        textShadow: prefs.box
                            ? 'none'
                            : '-2px -2px 0 #000, 2px -2px 0 #000, -2px 2px 0 #000, 2px 2px 0 #000',
                    }}
                >
                    Así se verán los subtítulos.
                </span>
            </div>
            <div class="zenit-choice-row">
                <button
                    type="button"
                    data-focus="subs:reset"
                    onClick={() => {
                        try {
                            localStorage.removeItem('zenit.subs');
                        } catch {
                            /* nada */
                        }
                        setPrefs({ ...DEFAULTS });
                        (window as unknown as { __zenitSubs?: { changed?(): void } }).__zenitSubs?.changed?.();
                    }}
                >
                    Volver a lo recomendado
                </button>
            </div>
        </div>
    );
}
