/**
 * Zenit Play (Mac y Windows): capítulos nuevos en «Seguir viendo».
 * La lógica es la de la tele (zenit-new-episodes-check.ts). Aquí solo se dan
 * las piezas del ordenador: lo visto (de la sincronización), la ficha de la
 * serie al proveedor y volver a poner la serie arriba en los vistos.
 */
import { zenitSyncs } from './zenit-phone-db';
import type { ApplicationRef } from '@angular/core';
import { PlaylistsService } from '@iptvnator/services';
import type { Playlist } from '@iptvnator/shared/interfaces';
import { firstValueFrom } from 'rxjs';
import { checkNewEpisodes, type NewEpisodesPosition } from './zenit-new-episodes-check';
import { bumpSeriesRecent, syncedPositions } from './zenit-sync-desktop';

/** Hay un vídeo sonando en la ventana. */
const playing = () =>
    Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio')).some(
        (m) => !m.paused && !m.ended
    );

export function installNewEpisodesDesktop(appRef: ApplicationRef): void {
    if (!zenitSyncs()) return;
    let credentials: { serverUrl: string; username: string; password: string } | undefined;
    const run = () =>
        void checkNewEpisodes({
            positions: () => syncedPositions() as unknown as Record<string, NewEpisodesPosition> | undefined,
            busy: () => document.visibilityState !== 'visible' || playing(),
            surface: (id) => bumpSeriesRecent(id),
            seriesInfo: async (id) => {
                const pid = localStorage.getItem('family.playlistId');
                if (!pid) throw new Error('Sin lista');
                if (!credentials) {
                    const playlist = (await firstValueFrom(
                        appRef.injector.get(PlaylistsService).getPlaylistById(pid)
                    )) as Playlist | undefined;
                    if (!playlist?.serverUrl || !playlist.username) throw new Error('Sin lista Xtream');
                    credentials = {
                        serverUrl: playlist.serverUrl,
                        username: playlist.username,
                        password: playlist.password ?? '',
                    };
                }
                const { XtreamApiService } = await import('@iptvnator/portal/xtream/data-access');
                return appRef.injector.get(XtreamApiService).getSeriesInfo(credentials, id);
            },
        }).catch((e) => console.warn('[zenit-nuevos]', e instanceof Error ? e.message : e));
    // Un rato después de abrir (antes, la sincronización y la lista).
    setTimeout(run, 2 * 60 * 1000);
    setInterval(run, 20 * 60 * 1000);
    // Al cambiar de lista o de perfil, se vuelven a pedir los datos del proveedor.
    window.addEventListener('storage', () => (credentials = undefined));
}
