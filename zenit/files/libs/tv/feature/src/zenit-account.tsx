/**
 * Zenit Play: sustituye la pantalla "Sources" de la interfaz de TV. La fuente
 * la gestiona el panel de Zenit, así que aquí no se enseña ni se edita ningún
 * servidor, usuario o contraseña del proveedor.
 */
import { useEffect, useState } from 'preact/hooks';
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
    check(): Promise<boolean>;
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

export function ZenitAccount({ tv }: { tv: TvModel }) {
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
        if (!update) return;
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
    // En el perfil de peques solo se puede cambiar de perfil (con el PIN).
    if (kidsProfile)
        return (
            <div class="zenit-account">
                <ProfilesBlock />
            </div>
        );
    return (
        <div class="zenit-account">
            <DownloadsList tv={tv} />
            <RecordingsList />
            <ProfilesBlock />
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
                {update?.build ? (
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
