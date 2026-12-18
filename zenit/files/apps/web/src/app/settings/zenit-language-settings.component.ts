/**
 * Zenit Play (Mac y Windows): Ajustes → Reproducción → Idioma de audio y
 * subtítulos. Los mismos ajustes que en la tele: idioma del audio,
 * subtítulos forzados automáticos / siempre / nunca.
 *
 * Se guarda en el navegador de la app y se pasa al proceso principal, que
 * se lo dice al reproductor MPV integrado en cada vídeo nuevo.
 */
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

export interface ZenitLanguage {
    audioLang: string;
    subMode: 'forced' | 'always' | 'off';
    subLang: string;
}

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
/** Clave del perfil activo (al cambiar de perfil la ventana se recarga). */
export const zenitLanguageKey = () => profileKey('zenit.language');
const DEFAULTS: ZenitLanguage = { audioLang: 'es', subMode: 'forced', subLang: 'es' };

export const ZENIT_LANGS: [string, string][] = [
    ['es', 'Español'],
    ['en', 'Inglés'],
    ['fr', 'Francés'],
    ['it', 'Italiano'],
    ['pt', 'Portugués'],
    ['de', 'Alemán'],
    ['ca', 'Catalán'],
];

export function readZenitLanguage(): ZenitLanguage {
    try {
        return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(zenitLanguageKey()) || '{}') };
    } catch {
        return { ...DEFAULTS };
    }
}

/** Pasa los ajustes al proceso principal (los usa al abrir cada vídeo). */
export function pushZenitLanguage(value = readZenitLanguage()): void {
    const electron = (
        window as unknown as {
            electron?: { updateSettings?(s: Record<string, unknown>): Promise<unknown> };
        }
    ).electron;
    void electron?.updateSettings?.({ zenitLanguage: JSON.stringify(value) })?.catch?.(() => undefined);
}

@Component({
    selector: 'app-zenit-language-settings',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <section class="settings-section zenit-lang">
            <div class="settings-section__header">
                <h3>Idioma de audio y subtítulos</h3>
            </div>
            <div class="settings-card">
                <p class="zenit-lang__hint">
                    Para películas, series y canales, si el vídeo trae ese idioma.
                    En cada vídeo puedes cambiarlo desde el reproductor.
                </p>
                <h4>Idioma del audio</h4>
                <div class="zenit-lang__row">
                    @for (l of langs; track l[0]) {
                        <button type="button" [class.on]="value().audioLang === l[0]" (click)="set({ audioLang: l[0] })">
                            {{ l[1] }}
                        </button>
                    }
                    <button type="button" [class.on]="value().audioLang === ''" (click)="set({ audioLang: '' })">
                        El que traiga el vídeo
                    </button>
                </div>
                <h4>Subtítulos</h4>
                <div class="zenit-lang__row">
                    <button type="button" [class.on]="value().subMode === 'forced'" (click)="set({ subMode: 'forced' })">
                        Forzados automáticos (cuando hablan en otro idioma)
                    </button>
                    <button type="button" [class.on]="value().subMode === 'always'" (click)="set({ subMode: 'always' })">
                        Siempre
                    </button>
                    <button type="button" [class.on]="value().subMode === 'off'" (click)="set({ subMode: 'off' })">
                        Nunca
                    </button>
                </div>
                @if (value().subMode === 'always') {
                    <h4>Idioma de los subtítulos</h4>
                    <div class="zenit-lang__row">
                        @for (l of langs; track l[0]) {
                            <button type="button" [class.on]="value().subLang === l[0]" (click)="set({ subLang: l[0] })">
                                {{ l[1] }}
                            </button>
                        }
                    </div>
                }
                <p class="zenit-lang__hint">
                    El tamaño y el color de los subtítulos se cambian en el propio
                    reproductor (botón de subtítulos). Se aplica al abrir el siguiente vídeo.
                </p>
            </div>
        </section>
    `,
    styles: `
        .zenit-lang h4 { margin: 14px 0 8px; font-weight: 600; }
        .zenit-lang__hint { opacity: 0.75; margin: 4px 0 8px; }
        .zenit-lang__row { display: flex; flex-wrap: wrap; gap: 8px; }
        .zenit-lang__row button {
            border: 1px solid rgba(128, 128, 128, 0.45);
            background: transparent;
            color: inherit;
            border-radius: 999px;
            padding: 6px 14px;
            cursor: pointer;
            font: inherit;
        }
        .zenit-lang__row button.on {
            background: #f5c451;
            border-color: #f5c451;
            color: #1b1530;
            font-weight: 600;
        }
    `,
})
export class ZenitLanguageSettingsComponent {
    readonly langs = ZENIT_LANGS;
    readonly value = signal<ZenitLanguage>(readZenitLanguage());

    set(change: Partial<ZenitLanguage>): void {
        const next = { ...this.value(), ...change };
        this.value.set(next);
        try {
            localStorage.setItem(zenitLanguageKey(), JSON.stringify(next));
        } catch {
            /* sin espacio */
        }
        pushZenitLanguage(next);
    }
}
