/**
 * Zenit Play: sustituye la pantalla "Sources" de la interfaz de TV. La fuente
 * la gestiona el panel de Zenit, así que aquí no se enseña ni se edita ningún
 * servidor, usuario o contraseña del proveedor.
 */
import { useEffect, useState } from 'preact/hooks';
import { restoreFocus } from '@iptvnator/tv/ui';
import type { TvModel } from './use-tv';
import { DownloadsList } from './zenit-downloads-view';
import { RecordingsList } from './zenit-recordings-view';

function read(key: string): string {
    try {
        return localStorage.getItem(key) ?? '';
    } catch {
        return '';
    }
}

function remove(...keys: string[]): void {
    try {
        for (const key of keys) localStorage.removeItem(key);
    } catch {
        /* almacenamiento no disponible */
    }
}

interface ZenitUpdateApi {
    build: number;
    /** Falta en Samsung y LG: siempre se abre la última versión. */
    check?(): Promise<boolean>;
}

interface ZenitProfilesApi {
    state(): {
        list: { id: string; name: string; kids?: boolean }[];
        active: { id: string; name: string; kids?: boolean };
        autoName: string;
    };
    change(): Promise<void>;
    manage(): Promise<void>;
    chooseAuto(): Promise<void>;
}

/** Perfiles de la cuenta (apps/tv/src/zenit/zenit-profiles-tv.ts). */
function ProfilesBlock() {
    const [, setRev] = useState(0);
    useEffect(() => {
        const bump = () => setRev((n) => n + 1);
        window.addEventListener('zenit-profiles-changed', bump);
        return () => window.removeEventListener('zenit-profiles-changed', bump);
    }, []);
    const api = (window as unknown as { __zenitProfiles?: ZenitProfilesApi }).__zenitProfiles;
    if (!api) return null;
    const { list, active, autoName } = api.state();
    return (
        <>
            <h2>Perfil</h2>
            <p class="muted">
                Cada perfil tiene sus favoritos, «Seguir viendo» e historial. Ahora:{' '}
                <strong>
                    {active.kids ? '👶 ' : ''}
                    {active.name}
                </strong>
                {list.length > 1 ? ` · ${list.length} perfiles` : ''}
                {' · Al abrir: '}
                {autoName ? `entra como ${autoName}` : 'pregunta quién está viendo'}
            </p>
            <div class="zenit-account-actions">
                {list.length > 1 ? (
                    <button data-focus="zenit:profile-change" onClick={() => void api.change()}>
                        Cambiar de perfil
                    </button>
                ) : null}
                <button data-focus="zenit:profile-manage" onClick={() => void api.manage()}>
                    {list.length > 1 ? 'Gestionar perfiles' : 'Añadir perfiles'}
                </button>
                {list.length > 1 ? (
                    <button data-focus="zenit:profile-auto" onClick={() => void api.chooseAuto()}>
                        Al abrir la app…
                    </button>
                ) : null}
            </div>
        </>
    );
}

interface ZenitSimklApi {
    status(): {
        linked: boolean;
        name: string;
        busy: boolean;
        error: string;
        last: number;
        code?: { user: string; url: string };
    };
    link(): Promise<boolean>;
    cancel(): void;
    unlink(): void;
    now(): Promise<void>;
}

/** Simkl (y con él Sofa Time…): apps/web/src/zenit-simkl.ts. */
function SimklBlock() {
    const [, setRev] = useState(0);
    const [confirming, setConfirming] = useState(false);
    // Si el botón con el foco desaparece (sale el código, se vincula…), el
    // foco pasa al botón principal del bloque para no dejar el mando perdido.
    const keepFocus = () => {
        const active = document.activeElement as HTMLElement | null;
        if (active && active !== document.body && active.isConnected) return;
        const api = (window as unknown as { __zenitSimkl?: ZenitSimklApi }).__zenitSimkl;
        const st = api?.status();
        restoreFocus(st?.code ? 'zenit:simkl-cancel' : st?.linked ? 'zenit:simkl-now' : 'zenit:simkl-link');
    };
    useEffect(() => {
        const bump = () => {
            setRev((n) => n + 1);
            setTimeout(keepFocus, 50);
        };
        window.addEventListener('zenit-simkl-state', bump);
        window.addEventListener('zenit-profiles-changed', bump);
        return () => {
            window.removeEventListener('zenit-simkl-state', bump);
            window.removeEventListener('zenit-profiles-changed', bump);
        };
    }, []);
    const api = (window as unknown as { __zenitSimkl?: ZenitSimklApi }).__zenitSimkl;
    if (!api) return null;
    const st = api.status();
    const when = st.last
        ? new Date(st.last).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
        : '';
    return (
        <>
            <h2>Simkl (Sofa Time y otras apps)</h2>
            {st.code ? (
                <>
                    <p class="muted">
                        En el móvil o el ordenador entra en <strong>{st.code.url}</strong> con tu cuenta de
                        Simkl y escribe este código:
                    </p>
                    <p class="zenit-simkl-code">{st.code.user}</p>
                    <p class="muted">Esperando a que des permiso…</p>
                    <div class="zenit-account-actions">
                        <button data-focus="zenit:simkl-cancel" onClick={() => api.cancel()}>
                            Cancelar
                        </button>
                    </div>
                </>
            ) : st.linked ? (
                <>
                    <p class="muted">
                        Vinculado{st.name ? ` con ${st.name}` : ''} en este perfil. Lo que acabes de ver se marca
                        como visto en Simkl, tus favoritos pasan a sus «Pendientes» y lo que pongas en
                        «Pendientes» o estés viendo (si está en tu lista) aparece en favoritos. Lo que acabas sale de favoritos, como en Sofa Time.
                        {st.busy ? ' · Sincronizando…' : when ? ` · Última vez: ${when}` : ''}
                    </p>
                    {st.error ? <p class="muted">⚠️ {st.error}</p> : null}
                    <div class="zenit-account-actions">
                        <button data-focus="zenit:simkl-now" onClick={() => void api.now()}>
                            Sincronizar ahora
                        </button>
                        {confirming ? (
                            <>
                                <button
                                    data-focus="zenit:simkl-unlink-yes"
                                    onClick={() => {
                                        api.unlink();
                                        setConfirming(false);
                                        setTimeout(keepFocus, 50);
                                    }}
                                >
                                    Sí, desvincular
                                </button>
                                <button
                                    data-focus="zenit:simkl-unlink-no"
                                    onClick={() => {
                                        setConfirming(false);
                                        restoreFocus('zenit:simkl-unlink');
                                    }}
                                >
                                    Cancelar
                                </button>
                            </>
                        ) : (
                            <button
                                data-focus="zenit:simkl-unlink"
                                onClick={() => {
                                    setConfirming(true);
                                    restoreFocus('zenit:simkl-unlink-no');
                                }}
                            >
                                Desvincular
                            </button>
                        )}
                    </div>
                </>
            ) : (
                <>
                    <p class="muted">
                        Si usas Simkl, o Sofa Time conectado a Simkl, puedes enlazar este perfil: lo que veas aquí
                        se marca como visto allí y los favoritos y pendientes se comparten. Es opcional y no
                        afecta a la reproducción.
                    </p>
                    {st.error ? <p class="muted">⚠️ {st.error}</p> : null}
                    <div class="zenit-account-actions">
                        <button data-focus="zenit:simkl-link" onClick={() => void api.link()}>
                            Vincular con Simkl
                        </button>
                    </div>
                </>
            )}
        </>
    );
}

/**
 * Zenit Play: «Descargas» (descargas y grabaciones) y «Mi cuenta» (perfil,
 * Simkl, datos de la cuenta y actualizar), dos opciones del menú.
 */
export function ZenitAccount({
    tv,
    part,
}: {
    tv: TvModel;
    part: 'downloads' | 'account';
}) {
    const [confirming, setConfirming] = useState(false);
    const [, setProfileRev] = useState(0);
    useEffect(() => {
        const bump = () => setProfileRev((n) => n + 1);
        window.addEventListener('zenit-profiles-changed', bump);
        return () => window.removeEventListener('zenit-profiles-changed', bump);
    }, []);
    const [checking, setChecking] = useState('');
    const update = (window as unknown as { __zenitUpdate?: ZenitUpdateApi })
        .__zenitUpdate;
    const checkUpdate = async () => {
        if (!update?.check) return;
        setChecking('Buscando…');
        const found = await update.check().catch(() => false);
        setChecking(found ? '' : 'Tienes la última versión.');
    };
    const user = read('family.user');
    const source = tv.data.sources.find((s) => s.id === tv.data.activeId);

    const refresh = () => {
        // Al volver a abrir, la app pide la fuente al panel otra vez.
        remove('zenit.tv.syncedVersion', 'zenit.tv.lastSync');
        location.reload();
    };
    const logout = async () => {
        // Antes de salir, sube lo último (favoritos, por dónde vas).
        await Promise.race([
            (
                window as unknown as { __zenitSync?: { now(): Promise<void> } }
            ).__zenitSync?.now(),
            new Promise((r) => setTimeout(r, 5000)),
        ]);
        remove(
            'family.token',
            'family.user',
            'zenit.tv.syncedVersion',
            'zenit.tv.lastSync'
        );
        location.reload();
    };

    const kidsProfile = (
        window as unknown as { __zenitProfiles?: ZenitProfilesApi }
    ).__zenitProfiles?.state().active.kids;
    if (part === 'downloads')
        return (
            <div class="zenit-account">
                {kidsProfile ? (
                    <p class="muted">
                        Las descargas y grabaciones no están en el perfil de peques.
                    </p>
                ) : (
                    <>
                        <DownloadsList tv={tv} />
                        <RecordingsList />
                    </>
                )}
            </div>
        );
    // En el perfil de peques solo se puede cambiar de perfil (con el PIN).
    if (kidsProfile)
        return (
            <div class="zenit-account">
                <ProfilesBlock />
            </div>
        );
    return (
        <div class="zenit-account">
            <ProfilesBlock />
            <SimklBlock />
            <h2>Mi cuenta</h2>
            <p class="muted">
                Tu lista la gestiona Zenit Play: no hace falta configurar nada.
            </p>
            <dl class="zenit-account-info">
                <dt>Usuario</dt>
                <dd>{user || '—'}</dd>
                <dt>Lista</dt>
                <dd>{source?.name ?? 'Sin lista'}</dd>
                <dt>Caducidad</dt>
                <dd>
                    {(
                        window as unknown as { __zenitExpiryText?: () => string }
                    ).__zenitExpiryText?.() ?? '—'}
                </dd>
                <dt>Versión</dt>
                <dd>
                    {update?.build ? `Compilación ${update.build}` : 'De pruebas'}
                    {checking ? ` · ${checking}` : ''}
                </dd>
            </dl>
            <div class="zenit-account-actions">
                <button data-focus="zenit:refresh" onClick={refresh}>
                    Volver a cargar mi lista
                </button>
                {update?.build && update.check ? (
                    <button data-focus="zenit:update" onClick={checkUpdate}>
                        Buscar actualizaciones
                    </button>
                ) : null}
                {confirming ? (
                    <>
                        <button data-focus="zenit:logout-yes" onClick={logout}>
                            Sí, cerrar sesión
                        </button>
                        <button
                            data-focus="zenit:logout-no"
                            onClick={() => setConfirming(false)}
                        >
                            Cancelar
                        </button>
                    </>
                ) : (
                    <button
                        data-focus="zenit:logout"
                        onClick={() => setConfirming(true)}
                    >
                        Cerrar sesión
                    </button>
                )}
            </div>
            <p class="muted">
                Tus favoritos, por dónde vas, el historial y lo que organices se
                guardan cifrados en tu cuenta: los tendrás en todos los aparatos
                donde entres con tu usuario y perfil (teles, Mac y Windows).
            </p>
        </div>
    );
}
