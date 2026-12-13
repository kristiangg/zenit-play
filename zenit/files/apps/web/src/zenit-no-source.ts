/**
 * Zenit Play (Mac y Windows): la lista siempre viene de la cuenta, como en la
 * tele. Si después de entrar no hay ninguna lista cargada, no se enseña la
 * pantalla de «Añadir una fuente» (M3U, Xtream, Stalker…): se vuelve a pedir la
 * lista al panel y, si tampoco llega, sale una pantalla propia con el motivo,
 * «Reintentar» y «Entrar con otro usuario».
 * Quitar la lista a mano («Cerrar sesión» en el menú de la fuente) cierra la
 * sesión y vuelve a pedir usuario y contraseña, como en la tele. Los botones de
 * añadir fuentes se ocultan (html.zenit-installed, en styles.scss).
 */
import type { ApplicationRef } from '@angular/core';
import {
    selectAllPlaylistsMeta,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import { Store } from '@ngrx/store';
import { debounceTime, filter, firstValueFrom, skip, timeout } from 'rxjs';
import { isInstalledApp } from './family-config';
import { clearFamilySession, getFamilyToken } from './family-gate';
import { syncFamilyPlaylist } from './family-playlist-sync';

const OVERLAY_ID = 'zenit-no-source';

let busy = false;

/** Cierra la sesión de este ordenador y vuelve a la pantalla de entrar. */
export function signOutFamily(): void {
    clearFamilySession();
    try {
        // Que la próxima cuenta descargue su lista sí o sí.
        localStorage.removeItem('family.lastSync');
        localStorage.removeItem('family.syncedVersion');
    } catch {
        /* almacenamiento no disponible */
    }
    location.reload();
}

export async function keepFamilySource(
    appRef: ApplicationRef,
    firstError: string | null
): Promise<void> {
    if (!isInstalledApp() || !getFamilyToken()) return;
    document.documentElement.classList.add('zenit-installed');
    const store = appRef.injector.get(Store);
    await firstValueFrom(
        store.select(selectPlaylistsLoadingFlag).pipe(filter(Boolean), timeout(30000))
    ).catch(() => undefined);

    const count = () =>
        firstValueFrom(store.select(selectAllPlaylistsMeta)).then((list) => list.length);

    const ensure = async (error: string | null) => {
        if (busy || !getFamilyToken()) return;
        busy = true;
        try {
            if (await count()) return hideOverlay();
            // La fuente guardada ya no está (borrada a mano o perdida): otra vez.
            try {
                localStorage.removeItem('family.playlistId');
            } catch {
                /* almacenamiento no disponible */
            }
            const again = await syncFamilyPlaylist(appRef, true);
            await new Promise((r) => setTimeout(r, 500));
            if (await count()) return hideOverlay();
            showOverlay(again ?? error, () => void ensure(null));
        } finally {
            busy = false;
        }
    };

    await ensure(firstError);
    // Quitar la lista de la cuenta = cerrar sesión (no se vuelve a cargar sola).
    let before = await ids();
    store.select(selectAllPlaylistsMeta).subscribe((list) => {
        const now = list.map((p) => p._id);
        const family = familyPlaylistId();
        if (!busy && family && before.includes(family) && !now.includes(family)) {
            signOutFamily();
            return;
        }
        before = now;
    });
    // Si se queda sin lista por otra cosa, se recupera sola.
    store
        .select(selectAllPlaylistsMeta)
        .pipe(skip(1), debounceTime(3000))
        .subscribe((list) => {
            if (!list.length && getFamilyToken()) void ensure(null);
        });

    async function ids(): Promise<string[]> {
        return (await firstValueFrom(store.select(selectAllPlaylistsMeta))).map((p) => p._id);
    }
}

function familyPlaylistId(): string | null {
    try {
        return localStorage.getItem('family.playlistId');
    } catch {
        return null;
    }
}

function hideOverlay(): void {
    document.getElementById(OVERLAY_ID)?.remove();
}

function showOverlay(reason: string | null, retry: () => void): void {
    hideOverlay();
    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute(
        'style',
        'position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;background:#1f1f23;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#f5f5f7;padding:20px;'
    );
    const card = document.createElement('div');
    card.setAttribute(
        'style',
        'width:100%;max-width:420px;background:#27272c;border:1px solid #34343c;border-radius:14px;padding:28px;box-shadow:0 10px 40px rgba(0,0,0,.4);'
    );
    const title = document.createElement('h1');
    title.setAttribute('style', 'margin:0 0 8px;font-size:22px;');
    title.textContent = 'No se ha podido cargar tu lista';
    const text = document.createElement('p');
    text.setAttribute('style', 'margin:0 0 8px;color:#d4d4d8;font-size:15px;line-height:1.45;');
    text.textContent =
        'Comprueba que el ordenador tiene internet y vuelve a probar. Si sigue igual, avisa a quien te dio la cuenta.';
    card.append(title, text);
    if (reason) {
        const detail = document.createElement('p');
        detail.setAttribute('style', 'margin:0 0 4px;color:#a1a1aa;font-size:13px;');
        detail.textContent = `Motivo: ${reason}`;
        card.append(detail);
    }
    const row = document.createElement('div');
    row.setAttribute('style', 'display:flex;gap:10px;flex-wrap:wrap;margin-top:18px;');
    const again = document.createElement('button');
    again.type = 'button';
    again.textContent = 'Reintentar';
    again.setAttribute(
        'style',
        'flex:1;padding:12px;border:0;border-radius:8px;background:#f5c451;color:#1b1530;font-size:15px;font-weight:600;cursor:pointer;'
    );
    again.addEventListener('click', () => {
        again.disabled = true;
        again.textContent = 'Cargando…';
        retry();
    });
    const other = document.createElement('button');
    other.type = 'button';
    other.textContent = 'Entrar con otro usuario';
    other.setAttribute(
        'style',
        'flex:1;padding:12px;border:1px solid #52525b;border-radius:8px;background:transparent;color:#f5f5f7;font-size:15px;cursor:pointer;'
    );
    other.addEventListener('click', signOutFamily);
    row.append(again, other);
    card.append(row);
    overlay.append(card);
    document.body.append(overlay);
}
