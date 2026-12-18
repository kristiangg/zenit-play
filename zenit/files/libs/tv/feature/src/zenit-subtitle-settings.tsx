/**
 * Zenit Play: Ajustes → Audio y subtítulos.
 * Se guarda en esta TV, por perfil (localStorage "zenit.subs", o «zenit.subs:usuario~perfil»), y lo usa el reproductor
 * de Android en cada vídeo (apps/tv/src/zenit/zenit-video.ts).
 */
import { useState } from 'preact/hooks';

interface Prefs {
    audioLang: string;
    subMode: 'forced' | 'always' | 'off';
    subLang: string;
    scale: number;
    color: string;
    box: boolean;
}

const DEFAULTS: Prefs = {
    audioLang: 'es',
    subMode: 'forced',
    subLang: 'es',
    scale: 1.3,
    color: '#FFFFFF',
    box: false,
};

/** Mismos idiomas en la tele, el Mac y Windows. */
const LANGS: [string, string][] = [
    ['es', 'Español'],
    ['en', 'Inglés'],
    ['fr', 'Francés'],
    ['it', 'Italiano'],
    ['pt', 'Portugués'],
    ['de', 'Alemán'],
    ['ca', 'Catalán'],
];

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

/**
 * Cada perfil tiene sus ajustes de audio y subtítulos: el principal usa la
 * clave de siempre y los demás «<clave>:usuario~perfil» (como en zenit-profiles.ts).
 */
function profileKey(base: string): string {
    try {
        const user = localStorage.getItem('family.user') ?? '';
        const id = localStorage.getItem(`zenit.profile:${user}`) ?? '';
        return id ? `${base}:${user}~${id}` : base;
    } catch {
        return base;
    }
}

function read(): Prefs {
    try {
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(profileKey('zenit.subs')) || '{}') };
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
            localStorage.setItem(profileKey('zenit.subs'), JSON.stringify(value));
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
                Se aplica a películas, series, lo emitido y grabaciones (si el vídeo
                trae ese idioma). Siempre puedes cambiarlo en cada vídeo con
                «🔊 Audio» y «💬 Subtítulos».
            </p>

            <h3>Idioma del audio</h3>
            <div class="zenit-choice-row">
                {LANGS.map(([code, label]) =>
                    choice(prefs.audioLang === code, label, `subs:audio:${code}`, () =>
                        change({ audioLang: code })
                    )
                )}
                {choice(prefs.audioLang === '', 'El que traiga el vídeo', 'subs:audio:none', () =>
                    change({ audioLang: '' })
                )}
            </div>

            <h3>Subtítulos</h3>
            <div class="zenit-choice-row">
                {choice(
                    prefs.subMode === 'forced',
                    'Forzados automáticos (cuando hablan en otro idioma)',
                    'subs:mode:forced',
                    () => change({ subMode: 'forced' })
                )}
                {choice(prefs.subMode === 'always', 'Siempre', 'subs:mode:always', () =>
                    change({ subMode: 'always' })
                )}
                {choice(prefs.subMode === 'off', 'Nunca', 'subs:mode:off', () =>
                    change({ subMode: 'off' })
                )}
            </div>
            {prefs.subMode === 'always' ? (
                <>
                    <h3>Idioma de los subtítulos</h3>
                    <div class="zenit-choice-row">
                        {LANGS.map(([code, label]) =>
                            choice(prefs.subLang === code, label, `subs:sub:${code}`, () =>
                                change({ subLang: code })
                            )
                        )}
                    </div>
                </>
            ) : null}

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
                            localStorage.removeItem(profileKey('zenit.subs'));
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
