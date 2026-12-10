/**
 * Mantiene al día la lista del usuario.
 *
 * - Apps instaladas (Mac, Android TV, Fire TV): pide al panel las direcciones de su
 *   lista (/api/source) y la descarga DIRECTAMENTE del proveedor desde el propio
 *   dispositivo, probando los servidores en orden. Cloudflare no toca la lista.
 * - Web: el navegador no puede descargar del proveedor, así que usa /api/playlist.
 *
 * La lista se guarda como importada (sin URL de origen) y se actualiza siempre en el
 * mismo sitio, conservando favoritos. Se vuelve a descargar si el panel cambia algo
 * (listVersion) o cada cierto tiempo.
 */
import type { ApplicationRef, Injector } from '@angular/core';
import {
    PlaylistActions,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import { DataService, PlaylistsService } from '@iptvnator/services';
import type { Playlist } from '@iptvnator/shared/interfaces';
import { Store } from '@ngrx/store';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { familyApi, isInstalledApp } from './family-config';
import { clearFamilySession, getFamilyToken } from './family-gate';

const PLAYLIST_ID_KEY = 'family.playlistId';
const LAST_SYNC_KEY = 'family.lastSync';
const SYNCED_VERSION_KEY = 'family.syncedVersion';
const REFRESH_EVERY_MS = 6 * 60 * 60 * 1000; // además, refresco cada 6 horas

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
    const res = await fetch(familyApi(path), {
        headers: { authorization: `Bearer ${token}` },
        cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) throw new SessionExpired();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data as T;
}

/** Apps instaladas: descarga directa del proveedor, servidor a servidor. */
async function downloadDirect(
    injector: Injector,
    token: string
): Promise<{ playlist: Playlist; title: string }> {
    const source = await panelJson<{ title: string; urls: string[] }>(
        'api/source',
        token
    );
    const data = injector.get(DataService);
    let lastError: unknown = new Error('Sin direcciones');
    for (const url of source.urls) {
        try {
            const playlist = await data.fetchPlaylistDefinition(url, undefined, {
                background: true,
            });
            return { playlist, title: source.title };
        } catch (error) {
            lastError = error;
            console.warn('[familia] Servidor sin respuesta, pruebo el siguiente');
        }
    }
    throw lastError;
}

/** Web: el panel descarga la lista y la entrega como texto. */
async function downloadViaPanel(
    injector: Injector,
    token: string
): Promise<{ playlist: Playlist; title: string }> {
    const res = await fetch(familyApi('api/playlist'), {
        headers: { authorization: `Bearer ${token}` },
        cache: 'no-store',
    });
    if (res.status === 401 || res.status === 403) throw new SessionExpired();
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

function showNotice(text: string): void {
    const box = document.createElement('div');
    box.setAttribute(
        'style',
        'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483646;max-width:90vw;padding:12px 18px;border-radius:10px;background:#3d1a1a;color:#ffd1d1;font:14px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4);'
    );
    box.textContent = text;
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 9000);
}

export async function syncFamilyPlaylist(
    appRef: ApplicationRef,
    force: boolean
): Promise<void> {
    const token = getFamilyToken();
    if (!token) return;

    const injector = appRef.injector;
    const store = injector.get(Store);
    const playlists = injector.get(PlaylistsService);

    // Espera a que la app haya cargado sus listas guardadas.
    await firstValueFrom(
        store
            .select(selectPlaylistsLoadingFlag)
            .pipe(filter(Boolean), timeout(30000))
    ).catch(() => undefined);

    const savedId = read(PLAYLIST_ID_KEY);
    const existing = savedId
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
        if (!force && existing && !changed && !stale) return;

        const { playlist, title } = isInstalledApp()
            ? await downloadDirect(injector, token)
            : await downloadViaPanel(injector, token);

        // Se guarda sin URL de origen ni actualización automática propia.
        const clean = {
            ...playlist,
            title,
            url: undefined,
            autoRefresh: false,
        } as Playlist;

        if (existing && savedId) {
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
        } else {
            write(PLAYLIST_ID_KEY, clean._id);
            store.dispatch(PlaylistActions.addPlaylist({ playlist: clean }));
        }
        write(LAST_SYNC_KEY, String(Date.now()));
        if (me.listVersion) write(SYNCED_VERSION_KEY, me.listVersion);
    } catch (error) {
        if (error instanceof SessionExpired) {
            clearFamilySession();
            location.reload();
            return;
        }
        console.warn('[familia] Lista no actualizada', error);
        // Con lista guardada se sigue usando; sin ella, se avisa.
        if (!existing) {
            showNotice(
                'No se ha podido descargar tu lista. Comprueba la conexión o avisa al administrador.'
            );
        }
    }
}
