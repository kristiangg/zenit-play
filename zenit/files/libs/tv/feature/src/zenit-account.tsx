/**
 * Zenit Play: sustituye la pantalla "Sources" de la interfaz de TV. La fuente
 * la gestiona el panel de Zenit, así que aquí no se enseña ni se edita ningún
 * servidor, usuario o contraseña del proveedor.
 */
import { useState } from 'preact/hooks';
import type { TvModel } from './use-tv';
import { DownloadsList } from './zenit-downloads-view';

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

export function ZenitAccount({ tv }: { tv: TvModel }) {
    const [confirming, setConfirming] = useState(false);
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
    const logout = () => {
        remove(
            'family.token',
            'family.user',
            'zenit.tv.syncedVersion',
            'zenit.tv.lastSync'
        );
        location.reload();
    };

    return (
        <div class="zenit-account">
            <DownloadsList tv={tv} />
            <h2>Mi cuenta</h2>
            <p class="muted">
                Tu lista la gestiona Zenit Play: no hace falta configurar nada.
            </p>
            <dl class="zenit-account-info">
                <dt>Usuario</dt>
                <dd>{user || '—'}</dd>
                <dt>Lista</dt>
                <dd>{source?.name ?? 'Sin lista'}</dd>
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
                Si cambias de usuario, tus favoritos y lo que estabas viendo se
                quedan en esta TV.
            </p>
        </div>
    );
}
