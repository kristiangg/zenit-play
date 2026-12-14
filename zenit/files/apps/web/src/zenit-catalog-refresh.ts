/**
 * Zenit Play (Mac y Windows): la lista se pone al día sola.
 *
 * IPTVnator guarda las películas, series y canales al importar la lista y no
 * los vuelve a pedir: por eso en el Mac faltaban las últimas películas que
 * ya salían en la tele. Al abrir la app (y cada pocas horas si sigue abierta)
 * se descargan otra vez en segundo plano. Se piden antes de borrar nada: si el
 * proveedor falla, se queda la lista guardada; favoritos e historial se
 * conservan.
 */
import type { ApplicationRef } from '@angular/core';
import { PlaylistsService } from '@iptvnator/services';
import {
    XTREAM_CONTENT_TYPES,
    type Playlist,
    type XtreamContentType,
} from '@iptvnator/shared/interfaces';
import { firstValueFrom } from 'rxjs';

const REFRESH_EVERY_MS = 6 * 60 * 60 * 1000;
const KEY = 'zenit.catalog.refreshed';
let running = false;

export function installCatalogRefresh(appRef: ApplicationRef): void {
    // Un poco después de abrir: primero que se vea la app.
    setTimeout(() => void refreshIfOld(appRef), 45_000);
    setInterval(() => void refreshIfOld(appRef), 60 * 60 * 1000);
}

async function refreshIfOld(appRef: ApplicationRef): Promise<void> {
    if (running) return;
    const pid = localStorage.getItem('family.playlistId');
    if (!pid || !(window as unknown as { electron?: unknown }).electron) return;
    running = true;
    try {
        const playlist = (await firstValueFrom(
            appRef.injector.get(PlaylistsService).getPlaylistById(pid)
        ).catch(() => undefined)) as Playlist | undefined;
        if (!playlist?.serverUrl) return;
        const imported = Date.parse(String(playlist.importDate ?? '')) || 0;
        const last = Math.max(
            Number(localStorage.getItem(KEY) || 0),
            Number(playlist.updateDate || 0),
            imported
        );
        if (Date.now() - last < REFRESH_EVERY_MS) return;
        const { XtreamSelectedCatalogRefreshService } = await import(
            '@iptvnator/services/xtream-catalog-refresh'
        );
        const types = (
            playlist.xtreamContentTypes?.length
                ? playlist.xtreamContentTypes
                : [...XTREAM_CONTENT_TYPES]
        ) as XtreamContentType[];
        await appRef.injector
            .get(XtreamSelectedCatalogRefreshService)
            .refresh(playlist, types);
        localStorage.setItem(KEY, String(Date.now()));
        // Que lo que se está viendo en pantalla muestre ya lo nuevo.
        const { XtreamStore } = await import('@iptvnator/portal/xtream/data-access');
        const xtream = appRef.injector.get(XtreamStore) as unknown as {
            reloadCategories?(): Promise<void>;
            reloadCachedContent?(): Promise<void>;
        };
        await xtream.reloadCategories?.().catch(() => undefined);
        await xtream.reloadCachedContent?.().catch(() => undefined);
    } catch (error) {
        // Ocupada con otra importación o sin conexión: se intenta más tarde.
        console.warn('[zenit-lista]', error instanceof Error ? error.message : error);
    } finally {
        running = false;
    }
}
