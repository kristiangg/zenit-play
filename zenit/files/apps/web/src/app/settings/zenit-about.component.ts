/**
 * Zenit Play (Mac, Windows y móvil Android): Ajustes → Acerca de. Solo lo nuestro: versión
 * y buscar actualizaciones (las del panel). Sin enlaces a proyectos ajenos.
 */
import { ChangeDetectionStrategy, Component, OnDestroy, signal } from '@angular/core';
import { familyApi } from '../../family-config';
import { expiryText } from '../../zenit-expiry';
import { ZENIT_ARCH, ZENIT_BUILD } from '../../zenit-build';
import { activeProfile, autoProfile, profiles } from '../../zenit-profiles';

@Component({
    selector: 'app-zenit-about',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <section class="settings-section zabout">
            <div class="settings-section__header">
                <h3>Acerca de Zenit Play</h3>
            </div>
            @if (desktop) {
                <div class="settings-card zabout__profiles">
                    <h4>Perfiles</h4>
                    <p class="zabout__hint zabout__hint--top">
                        Cada perfil tiene sus favoritos, «Seguir viendo» e historial. Ahora:
                        <strong>{{ profile().name }}</strong>
                        @if (count() > 1) { · {{ count() }} perfiles }
                        · Al abrir: {{ autoText() }}
                    </p>
                    <div class="zabout__row">
                        @if (count() > 1) {
                            <button type="button" (click)="changeProfile()">Cambiar de perfil</button>
                        }
                        <button type="button" class="ghost" (click)="manageProfiles()">
                            {{ count() > 1 ? 'Gestionar perfiles' : 'Añadir perfiles' }}
                        </button>
                        @if (count() > 1) {
                            <button type="button" class="ghost" (click)="chooseAuto()">Al abrir la app…</button>
                        }
                    </div>
                </div>
            }
            <div class="settings-card">
                <dl>
                    <dt>Versión</dt>
                    <dd>{{ build ? 'Compilación ' + build : 'De pruebas' }}</dd>
                    <dt>Equipo</dt>
                    <dd>{{ device }}</dd>
                    <dt>Tu lista</dt>
                    <dd>{{ expiry }}</dd>
                    <dt>Usuario</dt>
                    <dd>{{ user || '—' }}</dd>
                </dl>
                <div class="zabout__row">
                    <button type="button" [disabled]="checking()" (click)="check()">
                        {{ checking() ? 'Buscando…' : 'Buscar actualizaciones' }}
                    </button>
                    <button type="button" class="ghost" (click)="guide()">Cómo funciona (guía)</button>
                    <button type="button" class="ghost" (click)="signOut()">Cerrar sesión</button>
                </div>
                <p class="zabout__hint">Incluye software de código abierto con licencia MIT.</p>
            </div>
        </section>
    `,
    styles: `
        .zabout dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 18px; margin: 4px 0 14px; }
        .zabout dt { opacity: 0.7; }
        .zabout dd { margin: 0; font-weight: 600; }
        .zabout__hint { opacity: 0.6; margin: 14px 0 0; font-size: 0.9em; }
        .zabout button {
            border: 1px solid #f5c451; background: #f5c451; color: #1b1530; font: inherit; font-weight: 600;
            border-radius: 999px; padding: 7px 16px; cursor: pointer;
        }
        .zabout button:disabled { opacity: 0.6; cursor: default; }
        .zabout button.ghost { background: transparent; color: inherit; border-color: rgba(128, 128, 128, 0.45); }
        .zabout__row { display: flex; flex-wrap: wrap; gap: 10px; }
        .zabout__profiles { margin-bottom: 14px; }
        .zabout__profiles h4 { margin: 0 0 6px; }
        .zabout__hint--top { margin: 0 0 12px; }
    `,
})
export class ZenitAboutComponent implements OnDestroy {
    /** Perfiles: solo Mac y Windows (zenit-profiles-desktop.ts). */
    readonly desktop = !!(window as unknown as { electron?: unknown }).electron;
    readonly profile = signal(activeProfile());
    readonly count = signal(profiles().length);
    readonly autoText = signal('');
    private readonly refresh = () => {
        const auto = autoProfile();
        this.profile.set(activeProfile());
        this.count.set(profiles().length);
        this.autoText.set(
            auto === null
                ? 'pregunta quién está viendo'
                : `entra como ${profiles().find((p) => p.id === auto)?.name ?? ''}`
        );
    };

    constructor() {
        this.refresh();
        window.addEventListener('zenit-profiles-changed', this.refresh);
    }

    ngOnDestroy(): void {
        window.removeEventListener('zenit-profiles-changed', this.refresh);
    }

    async changeProfile(): Promise<void> {
        (await import('../../zenit-profiles-desktop')).changeProfileDesktop();
    }

    async manageProfiles(): Promise<void> {
        await (await import('../../zenit-profiles-desktop')).manageProfilesDesktop();
        this.refresh();
    }

    async chooseAuto(): Promise<void> {
        await (await import('../../zenit-profiles-desktop')).chooseAutoDesktop();
        this.refresh();
    }

    readonly build = ZENIT_BUILD;
    readonly device = /Android/i.test(navigator.userAgent)
        ? 'Móvil o tablet Android'
        : /Windows/i.test(navigator.userAgent)
          ? 'Windows'
          : ZENIT_ARCH === 'x64'
            ? 'Mac (Intel)'
            : 'Mac (Apple)';
    readonly checking = signal(false);
    readonly expiry = expiryText();

    readonly user = (() => {
        try {
            return localStorage.getItem('family.user') ?? '';
        } catch {
            return '';
        }
    })();

    /** Como en la tele: vuelve a la pantalla de usuario y contraseña. */
    async signOut(): Promise<void> {
        if (!confirm('¿Cerrar sesión en este ordenador? Luego entras con tu usuario y contraseña (o con otro).')) return;
        const { signOutFamily } = await import('../../zenit-no-source');
        signOutFamily();
    }

    /** La guía completa, en el navegador. */
    guide(): void {
        window.open(familyApi('guia/'), '_blank', 'noopener');
    }

    async check(): Promise<void> {
        this.checking.set(true);
        try {
            const { desktopUpdateCheck } = await import('../../zenit-update');
            await desktopUpdateCheck({ manual: true });
        } catch {
            /* sin conexión */
        } finally {
            this.checking.set(false);
        }
    }
}
