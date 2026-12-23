/**
 * Zenit Play (Mac, Windows y móvil Android): Ajustes → Acerca de. Solo lo nuestro: versión
 * y buscar actualizaciones (las del panel). Sin enlaces a proyectos ajenos.
 */
import { isZenitIphone } from '../../zenit-iphone';
import { isZenitPhone, zenitSyncs } from '../../zenit-phone-db';
import { ChangeDetectionStrategy, Component, OnDestroy, signal } from '@angular/core';
import { familyApi } from '../../family-config';
import { expiryText } from '../../zenit-expiry';
import { ZENIT_ARCH, ZENIT_BUILD } from '../../zenit-build';
import { activeProfile, autoProfile, profiles } from '../../zenit-profiles';
import {
    simklCancelLink,
    simklLink,
    simklNow,
    simklStatus,
    simklUnlink,
    type SimklStatus,
} from '../../zenit-simkl';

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
            @if (desktop && !profile().kids) {
                <div class="settings-card zabout__profiles">
                    <h4>Simkl (Sofa Time y otras apps)</h4>
                    @if (simkl().code; as code) {
                        <p class="zabout__hint zabout__hint--top">
                            Entra en <strong>{{ code.url }}</strong> con tu cuenta de Simkl y escribe este código:
                        </p>
                        <p class="zabout__code">{{ code.user }}</p>
                        <div class="zabout__row">
                            <button type="button" (click)="openPin(code.url)">Abrir {{ code.url }}</button>
                            <button type="button" class="ghost" (click)="cancelSimkl()">Cancelar</button>
                        </div>
                    } @else if (simkl().linked) {
                        <p class="zabout__hint zabout__hint--top">
                            Vinculado{{ simkl().name ? ' con ' + simkl().name : '' }} en este perfil. Lo que acabes
                            de ver se marca como visto en Simkl, tus favoritos pasan a sus «Pendientes» y lo que
                            pongas en «Pendientes» o estés viendo (si está en tu lista) aparece en favoritos. Lo que acabas sale de favoritos, como en Sofa Time.
                            {{ simkl().busy ? ' · Sincronizando…' : simklWhen() }}
                        </p>
                        @if (simkl().error) {
                            <p class="zabout__hint zabout__hint--top">⚠️ {{ simkl().error }}</p>
                        }
                        <div class="zabout__row">
                            <button type="button" [disabled]="simkl().busy" (click)="syncSimkl()">Sincronizar ahora</button>
                            <button type="button" class="ghost" (click)="unlinkSimkl()">Desvincular</button>
                        </div>
                    } @else {
                        <p class="zabout__hint zabout__hint--top">
                            Si usas Simkl, o Sofa Time conectado a Simkl, puedes enlazar este perfil: lo que veas
                            aquí se marca como visto allí y los favoritos y pendientes se comparten. Es opcional y
                            no afecta a la reproducción.
                        </p>
                        @if (simkl().error) {
                            <p class="zabout__hint zabout__hint--top">⚠️ {{ simkl().error }}</p>
                        }
                        <div class="zabout__row">
                            <button type="button" (click)="linkSimkl()">Vincular con Simkl</button>
                        </div>
                    }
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
        .zabout .settings-card { padding: 14px 16px; }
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
        .zabout__code { font-size: 2em; font-weight: 800; letter-spacing: 0.12em; color: #f5c451; margin: 4px 0 14px; }
    `,
})
export class ZenitAboutComponent implements OnDestroy {
    /** Perfiles: Mac, Windows y móvil (zenit-profiles-desktop.ts). */
    readonly desktop = zenitSyncs();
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

    readonly simkl = signal<SimklStatus>(simklStatus());
    private readonly refreshSimkl = () => this.simkl.set(simklStatus());

    constructor() {
        this.refresh();
        window.addEventListener('zenit-profiles-changed', this.refresh);
        window.addEventListener('zenit-profiles-changed', this.refreshSimkl);
        window.addEventListener('zenit-simkl-state', this.refreshSimkl);
    }

    ngOnDestroy(): void {
        window.removeEventListener('zenit-profiles-changed', this.refresh);
        window.removeEventListener('zenit-profiles-changed', this.refreshSimkl);
        window.removeEventListener('zenit-simkl-state', this.refreshSimkl);
    }

    simklWhen(): string {
        const last = this.simkl().last;
        return last
            ? ` · Última vez: ${new Date(last).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`
            : '';
    }

    linkSimkl(): void {
        void simklLink();
    }

    cancelSimkl(): void {
        simklCancelLink();
    }

    openPin(url: string): void {
        window.open(`https://${url}`, '_blank', 'noopener');
    }

    async syncSimkl(): Promise<void> {
        // Primero lo de los demás aparatos, luego Simkl.
        await (await import('../../zenit-sync-desktop')).syncDesktop();
        await simklNow();
    }

    unlinkSimkl(): void {
        if (!confirm('¿Desvincular Simkl en este perfil? No se borra nada ni aquí ni en Simkl.')) return;
        simklUnlink();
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
    readonly device = isZenitIphone()
        ? 'iPhone o iPad'
        : /Android/i.test(navigator.userAgent)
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
        if (!confirm(`¿Cerrar sesión en este ${isZenitPhone() ? 'móvil' : 'ordenador'}? Luego entras con tu usuario y contraseña (o con otro).`)) return;
        const { signOutFamily } = await import('../../zenit-no-source');
        signOutFamily();
    }

    /** La guía completa, en el navegador. */
    guide(): void {
        window.open(familyApi('guia/'), '_blank', 'noopener');
    }

    async check(): Promise<void> {
        this.checking.set(true);
        // iPhone: es una web; lo último es lo que sirve el dominio al abrirla.
        if (isZenitIphone()) return location.reload();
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
