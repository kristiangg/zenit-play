/**
 * Descarga la lista desde el Worker propio (/api/playlist) y la guarda en la
 * app como lista importada por texto: no se almacena ninguna URL de origen.
 * Si la lista ya existe, se actualiza en su sitio (mismo mecanismo que el
 * botón "Actualizar" de la app), conservando favoritos.
 */
import type { ApplicationRef } from '@angular/core';
import {
    PlaylistActions,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import { PlaylistsService } from '@iptvnator/services';
import { Store } from '@ngrx/store';
import { filter, firstValueFrom, timeout } from 'rxjs';
import { familyApi } from './family-config';
import { clearFamilySession, getFamilyToken } from './family-gate';

const PLAYLIST_ID_KEY = 'family.playlistId';
const LAST_SYNC_KEY = 'family.lastSync';
const MIN_SYNC_INTERVAL_MS = 60 * 60 * 1000; // como mucho, una vez por hora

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

    const lastSync = Number(read(LAST_SYNC_KEY) || 0);
    if (!force && existing && Date.now() - lastSync < MIN_SYNC_INTERVAL_MS) {
        return;
    }

    let text: string;
    let title = 'Mi lista';
    try {
        const res = await fetch(familyApi('api/playlist'), {
            headers: { authorization: `Bearer ${token}` },
            cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403) {
            clearFamilySession();
            location.reload();
            return;
        }
        if (!res.ok) {
            console.warn('[familia] No se pudo descargar la lista', res.status);
            return;
        }
        const headerTitle = res.headers.get('x-playlist-title');
        if (headerTitle) title = decodeURIComponent(headerTitle);
        text = await res.text();
    } catch (error) {
        // Sin conexión: se sigue usando la copia guardada.
        console.warn('[familia] Lista no actualizada (sin conexión)', error);
        return;
    }

    const parsed = await playlists.handlePlaylistParsing('TEXT', text, title);

    if (existing && savedId) {
        const saved = await firstValueFrom(
            playlists.updatePlaylist(savedId, {
                ...parsed,
                _id: savedId,
                title,
            })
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
        write(PLAYLIST_ID_KEY, parsed._id);
        store.dispatch(PlaylistActions.addPlaylist({ playlist: parsed }));
    }
    write(LAST_SYNC_KEY, String(Date.now()));
}
