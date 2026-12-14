/**
 * Mantiene al día la fuente del usuario según lo que diga el panel.
 *
 * Apps instaladas (Mac, Android TV, Fire TV) — todo va directo del dispositivo al proveedor:
 *   - Proveedor tipo Xtream: se crea una fuente Xtream (TV, películas y series separadas)
 *     con el primer servidor del grupo que responda.
 *   - Lista M3U: se descarga probando las direcciones en orden.
 * Web: el navegador no puede hablar con el proveedor, así que usa /api/playlist (M3U).
 *
 * La fuente se actualiza siempre en el mismo sitio (conservando favoritos) cuando el
 * panel cambia algo (listVersion) o cada cierto tiempo.
 */
import type { ApplicationRef, Injector } from '@angular/core';
import { withAppId } from './zenit-app-id';
import { currentCatalogKey, sameCatalog } from './zenit-catalog-move';
import { markCatalogStale } from './zenit-catalog-move-desktop';
import { registerZenitSecrets } from './zenit-guard';
import { setDesktopServers } from './zenit-failover-desktop';
import {
    preferRemembered,
    savedServerList,
    saveServerList,
    serverOf,
} from './zenit-servers';
import { expiryBanner, expiryWarning, noteExpiry, reportExpiry } from './zenit-expiry';
import {
    PlaylistActions,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import {
    DataService,
    PlaylistsService,
    XtreamConnectionTestService,
} from '@iptvnator/services';
import {
    createRandomId,
    type Playlist,
    XTREAM_CONTENT_TYPES,
} from '@iptvnator/shared/interfaces';
import { Store } from '@ngrx/store';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { familyApi, isInstalledApp } from './family-config';
import { familyOpen } from './family-crypto';
import { clearFamilySession, getFamilyToken } from './family-gate';
import { hideFamilyLoading, showFamilyLoading, showFamilyNotice } from './family-ui';

const PLAYLIST_ID_KEY = 'family.playlistId';
const LAST_SYNC_KEY = 'family.lastSync';
const SYNCED_VERSION_KEY = 'family.syncedVersion';
const REFRESH_EVERY_MS = 6 * 60 * 60 * 1000; // además, refresco cada 6 horas

interface FamilySource {
    title: string;
    kind: 'xtream' | 'm3u';
    urls: string[];
    servers?: string[];
    username?: string;
    password?: string;
}

/** Lo que entrega el panel: lo sensible va cifrado y solo se descifra aquí. */
interface PanelSource {
    title: string;
    kind: 'xtream' | 'm3u';
    output?: string;
    servers?: string;
    cred?: string;
    url?: string;
    serverIndex?: number | null;
}

async function resolveSource(raw: PanelSource): Promise<FamilySource> {
    const title = raw.title || 'Mi lista';
    if (raw.url) {
        const data = await familyOpen<{ url: string }>(raw.url);
        if (!data?.url) throw new Error('No se han podido leer los datos de la lista');
        registerZenitSecrets([data.url]);
        return { title, kind: 'm3u', urls: [data.url] };
    }
    const servers =
        (await familyOpen<{ servers: string[] }>(raw.servers))?.servers ?? [];
    const cred = await familyOpen<{ u: string; p: string }>(raw.cred);
    if (!servers.length || !cred) {
        throw new Error('No se han podido leer los datos del proveedor');
    }
    registerZenitSecrets([...servers, cred.u, cred.p]);
    // El servidor preferido va primero; el resto, en su orden.
    const idx = raw.serverIndex;
    if (typeof idx === 'number' && idx > 0 && idx < servers.length) {
        servers.unshift(...servers.splice(idx, 1));
    }
    const urls = servers.map((server) => {
        const q = new URLSearchParams({
            username: cred.u,
            password: cred.p,
            type: 'm3u_plus',
            output: raw.output || 'm3u8',
        });
        return `${server}/get.php?${q.toString()}`;
    });
    return {
        title,
        kind: raw.kind === 'm3u' ? 'm3u' : 'xtream',
        urls,
        servers,
        username: cred.u,
        password: cred.p,
    };
}

class SessionExpired extends Error {}

function read(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function write(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* almacenamiento no disponible */
    }
}

async function panelJson<T>(path: string, token: string): Promise<T> {
    const res = await fetch(withAppId(familyApi(path)), {
        headers: { authorization: `Bearer ${token}` },
        cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) throw new SessionExpired();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data as T;
}

/** Xtream: el primer servidor del grupo que acepte la cuenta. */
async function pickXtreamServer(
    injector: Injector,
    source: FamilySource
): Promise<string> {
    const tester = injector.get(XtreamConnectionTestService);
    const servers = source.servers ?? [];
    // Si hace poco se cayó el primero y se pasó a otro, se empieza por ese.
    for (const serverUrl of preferRemembered(servers)) {
        try {
            const result = await tester.test({
                serverUrl,
                username: source.username ?? '',
                password: source.password ?? '',
            });
            if (result.status === 'active') {
                // Si se cae mientras ves algo, se pasa al siguiente.
                const list = servers.map((s) => (s === serverUrl ? result.serverUrl : s));
                saveServerList(list);
                setDesktopServers(injector, list, result.serverUrl, source.username ?? '', source.password ?? '');
                // Cuándo caduca la línea (lo dice el proveedor).
                await readExpiry(injector, result.serverUrl, source.username ?? '', source.password ?? '');
                return result.serverUrl;
            }
        } catch {
            /* se prueba el siguiente */
        }
        console.warn('[familia] Servidor sin respuesta, pruebo el siguiente');
    }
    throw new Error('Ningún servidor del proveedor ha respondido');
}

/** user_info del proveedor: fecha de caducidad de la línea. */
async function readExpiry(injector: Injector, serverUrl: string, username: string, password: string): Promise<void> {
    try {
        const response = await injector.get(DataService).sendIpcEvent<{
            payload?: { user_info?: { exp_date?: unknown; status?: unknown } };
        }>('XTREAM_REQUEST', {
            url: serverUrl,
            params: { username, password },
            suppressErrorLog: true,
        });
        noteExpiry(response?.payload?.user_info);
    } catch {
        /* sin respuesta: se queda la fecha de la última vez */
    }
}

/** Arranque sin volver a pedir la lista al panel: lo guardado. */
function restoreServers(injector: Injector, existing: Playlist | undefined): void {
    const current = existing?.serverUrl;
    if (!current) return;
    const list = savedServerList();
    const chosen = serverOf(current, list);
    if (list.length < 2 || !chosen) return;
    setDesktopServers(injector, list, chosen, existing.username ?? '', existing.password ?? '');
}

/** Aviso (una vez al día) si la línea caduca en 3 días o menos; y la fecha, cifrada, al panel. */
function expiryChecks(token: string): void {
    const text = expiryWarning();
    if (text) setTimeout(() => expiryBanner(text), 3000);
    void reportExpiry(token).catch(() => undefined);
}

/** M3U en apps instaladas: descarga directa, dirección a dirección. */
async function downloadM3uDirect(
    injector: Injector,
    urls: string[]
): Promise<Playlist> {
    const data = injector.get(DataService);
    let lastError: unknown = new Error('Sin direcciones');
    for (const url of urls) {
        try {
            return await data.fetchPlaylistDefinition(url, undefined, {
                background: true,
            });
        } catch (error) {
            lastError = error;
            console.warn('[familia] Servidor sin respuesta, pruebo el siguiente');
        }
    }
    throw lastError;
}

/** Web: el panel descarga la lista y la entrega como texto. */
async function downloadM3uViaPanel(
    injector: Injector,
    token: string
): Promise<{ playlist: Playlist; title: string }> {
    const res = await fetch(familyApi('api/playlist'), {
        headers: { authorization: `Bearer ${token}` },
        cache: 'no-store',
    });
    if (res.status === 401) throw new SessionExpired();
    if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Error ${res.status}`);
    }
    const title = decodeURIComponent(
        res.headers.get('x-playlist-title') || 'Mi%20lista'
    );
    const playlist = await injector
        .get(PlaylistsService)
        .handlePlaylistParsing('TEXT', await res.text(), title);
    return { playlist, title };
}

async function removePlaylist(injector: Injector, id: string): Promise<void> {
    await firstValueFrom(injector.get(PlaylistsService).deletePlaylist(id));
    injector
        .get(Store)
        .dispatch(PlaylistActions.playlistRemovalCommitted({ playlistId: id }));
}

/** Devuelve el motivo si no se ha podido cargar la lista (o null si va bien). */
export async function syncFamilyPlaylist(
    appRef: ApplicationRef,
    force: boolean
): Promise<string | null> {
    try {
        return await syncFamilyPlaylistNow(appRef, force);
    } finally {
        // Ya se sabe qué proveedor toca (para «Seguir viendo» al cambiar de proveedor).
        (window as unknown as { __zenitSourceReady?: boolean }).__zenitSourceReady = true;
        window.dispatchEvent(new Event('zenit-source-ready'));
    }
}

async function syncFamilyPlaylistNow(
    appRef: ApplicationRef,
    force: boolean
): Promise<string | null> {
    const token = getFamilyToken();
    if (!token) return null;

    const injector = appRef.injector;
    const store = injector.get(Store);
    const playlists = injector.get(PlaylistsService);

    // Espera a que la app haya cargado sus fuentes guardadas.
    await firstValueFrom(
        store
            .select(selectPlaylistsLoadingFlag)
            .pipe(filter(Boolean), timeout(30000))
    ).catch(() => undefined);

    const savedId = read(PLAYLIST_ID_KEY);
    const existing: Playlist | undefined = savedId
        ? await firstValueFrom(playlists.getPlaylistById(savedId)).catch(
              () => undefined
          )
        : undefined;

    try {
        const me = await panelJson<{ listVersion?: string }>('api/me', token);
        const changed =
            !!me.listVersion && me.listVersion !== read(SYNCED_VERSION_KEY);
        const stale =
            Date.now() - Number(read(LAST_SYNC_KEY) || 0) > REFRESH_EVERY_MS;
        if (!force && existing && !changed && !stale) {
            restoreServers(injector, existing);
            expiryChecks(token);
            return null;
        }

        // La primera vez, pantalla de carga; si ya hay fuente, aviso discreto.
        showFamilyLoading(!existing);

        if (isInstalledApp()) {
            const source = await resolveSource(
                await panelJson<PanelSource>('api/source', token)
            );

            if (source.kind === 'xtream') {
                const before = currentCatalogKey();
                const serverUrl = await pickXtreamServer(injector, source);
                // Otro proveedor: su lista se baja ya (zenit-catalog-refresh.ts) y lo
                // que estabas viendo se pasa a ella (zenit-catalog-move.ts).
                const electron = !!(window as unknown as { electron?: unknown }).electron;
                if (electron && existing?.serverUrl && before && !sameCatalog(before, currentCatalogKey()))
                    markCatalogStale();
                const connection = {
                    title: source.title,
                    serverUrl,
                    username: source.username ?? '',
                    password: source.password ?? '',
                };
                if (existing && savedId && existing.serverUrl) {
                    // Misma fuente Xtream: solo se actualizan sus datos.
                    store.dispatch(
                        PlaylistActions.updatePlaylistMeta({
                            playlist: { _id: savedId, ...connection } as never,
                        })
                    );
                } else {
                    if (existing && savedId) await removePlaylist(injector, savedId);
                    const playlist = {
                        _id: createRandomId(),
                        ...connection,
                        importDate: new Date().toISOString(),
                        xtreamContentTypes: [...XTREAM_CONTENT_TYPES],
                    } as Playlist;
                    write(PLAYLIST_ID_KEY, playlist._id);
                    store.dispatch(PlaylistActions.addPlaylist({ playlist }));
                }
            } else {
                const playlist = await downloadM3uDirect(injector, source.urls);
                await saveM3u(injector, existing, savedId, playlist, source.title);
            }
        } else {
            const { playlist, title } = await downloadM3uViaPanel(injector, token);
            await saveM3u(injector, existing, savedId, playlist, title);
        }

        write(LAST_SYNC_KEY, String(Date.now()));
        if (me.listVersion) write(SYNCED_VERSION_KEY, me.listVersion);
        expiryChecks(token);
        return null;
    } catch (error) {
        if (error instanceof SessionExpired) {
            clearFamilySession();
            location.reload();
            return null;
        }
        console.warn('[familia] Fuente no actualizada', error);
        if (existing) restoreServers(injector, existing);
        // Con fuente guardada se sigue usando; sin ella, se avisa (en Mac y
        // Windows, con la pantalla de zenit-no-source.ts).
        if (!existing && !isInstalledApp()) {
            showFamilyNotice(
                (error as Error)?.message || 'No se ha podido cargar tu lista.'
            );
        }
        return (error as Error)?.message || 'No se ha podido cargar tu lista.';
    } finally {
        hideFamilyLoading();
    }
}

/** Guarda una lista M3U sin URL de origen, en el mismo sitio si ya existía. */
async function saveM3u(
    injector: Injector,
    existing: Playlist | undefined,
    savedId: string | null,
    playlist: Playlist,
    title: string
): Promise<void> {
    const store = injector.get(Store);
    const playlists = injector.get(PlaylistsService);
    const clean = {
        ...playlist,
        title,
        url: undefined,
        autoRefresh: false,
    } as Playlist;

    if (existing && savedId && !existing.serverUrl) {
        const saved = await firstValueFrom(
            playlists.updatePlaylist(savedId, { ...clean, _id: savedId })
        );
        store.dispatch(
            PlaylistActions.updatePlaylist({
                playlist: saved,
                playlistId: savedId,
                refreshEpg: true,
                persist: false,
            })
        );
        return;
    }
    // Antes era Xtream (o no había nada): fuente nueva.
    if (existing && savedId) await removePlaylist(injector, savedId);
    write(PLAYLIST_ID_KEY, clean._id);
    store.dispatch(PlaylistActions.addPlaylist({ playlist: clean }));
}
