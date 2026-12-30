/**
 * Zenit Play en la interfaz de TV: antes de enseñar la app, el usuario entra
 * con su usuario y contraseña del panel, se descifra su fuente y se guarda como
 * la única fuente de la TV. La interfaz de TV nunca enseña ni pide servidores.
 *
 * Todo el tráfico con el proveedor sale del propio aparato (backend local de
 * la app en /api); Cloudflare solo ve datos cifrados.
 */
import type { Source, UserData } from '@iptvnator/tv/util';
import { withAppId } from '../../../web/src/zenit-app-id';
import { UserDataStorage } from '@iptvnator/tv/data-access';
import { currentTvPlatform } from '@iptvnator/tv/ui';
import { ZENIT_TMDB } from '../../../web/src/zenit-build';
import { familyApi } from '../../../web/src/family-config';
import { familyOpen } from '../../../web/src/family-crypto';
import {
    clearFamilySession,
    ensureFamilySession,
    getFamilyToken,
} from '../../../web/src/family-gate';
import {
    hideFamilyLoading,
    showFamilyLoading,
    showFamilyNotice,
} from '../../../web/src/family-ui';
import {
    installAndroidShell,
    isAndroidShell,
    signalShellReady,
} from './android-shell';
import { installSpanish } from './es';
import { installClock } from './zenit-clock';
import { installCatchup } from './zenit-catchup';
import { installNativeVideo } from './zenit-video';
import { installDownloads } from './zenit-downloads';
import { installRecordings } from './zenit-recordings';
import { installUpdateCheck } from './zenit-update-tv';
import { installSync } from './zenit-sync';
import { setTvServers } from './zenit-failover';
import {
    credentialsIn,
    preferRemembered,
    savedServerList,
    saveServerList,
    serverOf,
} from '../../../web/src/zenit-servers';
import { expiry, expiryText, expiryWarning, noteExpiry, reportExpiry } from '../../../web/src/zenit-expiry';
import { button, dialog, line } from './zenit-downloads';
import { installOrg } from './zenit-org';
import { installProfilesTv } from './zenit-profiles-tv';
import { installRemote } from './zenit-remote';
import { installWebTv, isWebTv, providerRequest } from './zenit-webtv';
import { backFromMsx } from './zenit-msx';
import { installWebTvVideo } from './zenit-webtv-video';
import { installSportsTv } from './zenit-sports-tv';
import { installNoticesTv, installRemindersTv } from './zenit-reminders-tv';
import { installKidsTimeTv } from './zenit-kids-time-tv';
import { installWatchingTv } from './zenit-watching-tv';

export const ZENIT_SOURCE_ID = 'zenit';
const SYNCED_VERSION_KEY = 'zenit.tv.syncedVersion';
const LAST_SYNC_KEY = 'zenit.tv.lastSync';
const REFRESH_EVERY_MS = 6 * 60 * 60 * 1000;

/** Lo que entrega el panel: lo sensible va cifrado. */
interface PanelSource {
    title: string;
    kind: 'xtream' | 'm3u';
    output?: string;
    servers?: string;
    cred?: string;
    url?: string;
    serverIndex?: number | null;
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

/** Comprueba una cuenta Xtream en un servidor, desde el propio aparato. */
async function xtreamAccepts(
    server: string,
    username: string,
    password: string,
    timeoutMs = 15_000
): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        let payload: unknown;
        if (isAndroidShell()) {
            const target = await fetch('/api/provider-targets', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ url: server }),
                signal: controller.signal,
            }).then((r) => r.json());
            if (!target?.targetId) return false;
            const q = new URLSearchParams({
                targetId: target.targetId,
                username,
                password,
            });
            const reply = await fetch(`/api/xtream?${q}`, {
                signal: controller.signal,
            }).then((r) => r.json());
            payload = reply?.payload;
        } else {
            // Samsung pregunta directamente; LG, a través del servicio que va
            // dentro de su app (zenit-webtv.ts).
            payload = await providerRequest({ url: server, username, password }, {}, controller.signal);
        }
        const info = (
            payload as { user_info?: { auth?: unknown; exp_date?: unknown; status?: unknown; max_connections?: unknown } } | null
        )?.user_info;
        const ok = Number(info?.auth) === 1;
        // Cuándo caduca la línea (lo dice el proveedor): aviso y Ajustes.
        if (ok || Number(info?.exp_date) > 0) noteExpiry(info);
        return ok;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/** Convierte lo que da el panel en la fuente de la TV (con servidor elegido). */
async function buildSource(raw: PanelSource): Promise<Source> {
    const name = raw.title || 'Mi lista';
    if (raw.url) {
        const data = await familyOpen<{ url: string }>(raw.url);
        if (!data?.url)
            throw new Error('No se han podido leer los datos de la lista');
        return { id: ZENIT_SOURCE_ID, name, provider: 'm3u', url: data.url };
    }
    const servers =
        (await familyOpen<{ servers: string[] }>(raw.servers))?.servers ?? [];
    const cred = await familyOpen<{ u: string; p: string }>(raw.cred);
    if (!servers.length || !cred)
        throw new Error('No se han podido leer los datos del proveedor');
    const idx = raw.serverIndex;
    if (typeof idx === 'number' && idx > 0 && idx < servers.length)
        servers.unshift(...servers.splice(idx, 1));

    // Si hace poco se cayó el primero y se pasó a otro, se empieza por ese.
    let server: string | undefined;
    for (const candidate of preferRemembered(servers)) {
        if (await xtreamAccepts(candidate, cred.u, cred.p)) {
            server = candidate;
            break;
        }
        console.warn('[zenit] Servidor sin respuesta, pruebo el siguiente');
    }
    if (!server) {
        const exp = expiry()?.exp ?? 0;
        if (exp && exp < Date.now())
            throw new Error('Tu lista ha caducado. Habla con quien te dio la cuenta para renovarla.');
        throw new Error('Ningún servidor del proveedor ha respondido');
    }
    // Si se cae mientras ves algo, se pasa al siguiente (zenit-failover.ts).
    saveServerList(servers);
    setTvServers(servers, server, (s) => xtreamAccepts(s, cred.u, cred.p, 6000));

    if (raw.kind === 'm3u') {
        const q = new URLSearchParams({
            username: cred.u,
            password: cred.p,
            type: 'm3u_plus',
            output: raw.output || 'm3u8',
        });
        return {
            id: ZENIT_SOURCE_ID,
            name,
            provider: 'm3u',
            url: `${server.replace(/\/+$/, '')}/get.php?${q}`,
        };
    }
    return {
        id: ZENIT_SOURCE_ID,
        name,
        provider: 'xtream',
        url: server,
        username: cred.u,
        password: cred.p,
    };
}

function sameSource(a: Source | undefined, b: Source): boolean {
    return (
        !!a &&
        a.provider === b.provider &&
        a.url === b.url &&
        a.username === b.username &&
        a.password === b.password &&
        a.name === b.name
    );
}

/** Deja la fuente de Zenit como la única de la TV, sin servidor casero. */
async function saveSource(source: Source | null): Promise<UserData> {
    const storage = new UserDataStorage();
    try {
        const data = await storage.read();
        const current = data.sources.find((s) => s.id === ZENIT_SOURCE_ID);
        const next: UserData = {
            ...data,
            sources: source
                ? [sameSource(current, source) ? current! : source]
                : current
                  ? [current]
                  : [],
            activeId: source || current ? ZENIT_SOURCE_ID : '',
            backend: '',
            backendToken: '',
            library: undefined,
            favoritesMode: 'local',
            // Zenit Play: carátulas, descripción y reparto (con fotos) de TMDB,
            // en español, si la compilación trae la clave. Si alguien pone la
            // suya en Ajustes, se respeta.
            // (El idioma va como código de la app, "es": TMDB lo pide como es-ES.)
            tmdb:
                ZENIT_TMDB && (!data.tmdb?.apiKey || data.tmdb.apiKey === ZENIT_TMDB)
                    ? {
                          ...data.tmdb,
                          enabled: true,
                          apiKey: ZENIT_TMDB,
                          language:
                              data.tmdb?.language && !['en', 'es-ES'].includes(data.tmdb.language)
                                  ? data.tmdb.language
                                  : 'es',
                      }
                    : data.tmdb,
        };
        if (JSON.stringify(next) !== JSON.stringify(data))
            await storage.write(next);
        return next;
    } finally {
        storage.close();
    }
}

async function storedSource(): Promise<Source | undefined> {
    const storage = new UserDataStorage();
    try {
        return (await storage.read()).sources.find(
            (s) => s.id === ZENIT_SOURCE_ID
        );
    } catch {
        return undefined;
    } finally {
        storage.close();
    }
}

/** Aviso (una vez al día) si la línea caduca en 3 días o menos. */
function showExpiryWarning(): void {
    const text = expiryWarning();
    if (!text) return;
    setTimeout(() => {
        const { body, close } = dialog('Tu lista');
        body.append(line(text, ''));
        const actions = document.createElement('div');
        actions.className = 'zenit-update-actions';
        const ok = button('Entendido', close);
        actions.append(ok);
        body.append(actions);
        ok.focus();
    }, 2500);
}

/** Sin pedir la lista al panel: el cambio automático de servidor, con lo guardado. */
function restoreServers(existing: Source | undefined): void {
    if (!existing?.url) return;
    const list = savedServerList();
    const chosen = serverOf(existing.url, list);
    if (list.length < 2 || !chosen) return;
    const cred = existing.username
        ? { u: existing.username, p: existing.password ?? '' }
        : credentialsIn(existing.url, chosen);
    if (!cred) return;
    setTvServers(list, chosen, (s) => xtreamAccepts(s, cred.u, cred.p, 6000));
}

async function syncSource(fresh: boolean): Promise<void> {
    const token = getFamilyToken();
    if (!token) throw new SessionExpired();
    const existing = await storedSource();

    let listVersion = '';
    try {
        listVersion =
            (await panelJson<{ listVersion?: string }>('api/me', token))
                .listVersion ?? '';
    } catch (error) {
        if (error instanceof SessionExpired) throw error;
        // Sin conexión con el panel: se sigue con la fuente guardada.
        if (existing) {
            restoreServers(existing);
            await saveSource(null);
            return;
        }
        throw error;
    }

    const due =
        fresh ||
        !existing ||
        // Aún no se sabe en cuántos aparatos deja ver a la vez (zenit-watching.ts).
        expiry()?.max === undefined ||
        (listVersion && listVersion !== read(SYNCED_VERSION_KEY)) ||
        Date.now() - Number(read(LAST_SYNC_KEY) || 0) > REFRESH_EVERY_MS;
    if (!due) {
        restoreServers(existing);
        await saveSource(null);
        return;
    }

    showFamilyLoading(!existing);
    try {
        const raw = await panelJson<PanelSource>('api/source', token);
        const source = await buildSource(raw);
        await saveSource(source);
        write(SYNCED_VERSION_KEY, listVersion);
        write(LAST_SYNC_KEY, String(Date.now()));
    } catch (error) {
        if (error instanceof SessionExpired) throw error;
        if (!existing) throw error;
        console.warn('[zenit] No se ha podido actualizar la fuente', error);
        restoreServers(existing);
        await saveSource(null);
    } finally {
        hideFamilyLoading();
    }
}

/**
 * Mando en la pantalla de acceso: arriba/abajo cambian de control. OK pulsa
 * el botón enfocado o abre el teclado si el campo de texto está vacío.
 */
function installLoginKeys(): void {
    document.addEventListener(
        'keydown',
        (event) => {
            const form = document.querySelector<HTMLFormElement>(
                '#family-login form'
            );
            if (!form) return;
            const items = Array.from(
                form.querySelectorAll<HTMLElement>('input, button')
            );
            const index = items.indexOf(document.activeElement as HTMLElement);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                event.stopPropagation();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                const next =
                    items[Math.min(items.length - 1, Math.max(0, index + step))] ??
                    items[0];
                next?.focus();
                return;
            }
            const field = document.activeElement;
            if (
                index !== -1 && field instanceof HTMLButtonElement &&
                (event.key === 'Enter' || event.keyCode === 13 || event.keyCode === 23)
            ) {
                event.preventDefault();
                if (!event.repeat) field.click();
                return;
            }
            if (event.key !== 'Enter') return;
            if (!(field instanceof HTMLInputElement)) return;
            if (!field.value) {
                // Vacío: solo abrir el teclado (android-shell lo pide).
                event.preventDefault();
                return;
            }
            const next = items[index + 1];
            if (next instanceof HTMLInputElement && !next.value) {
                event.preventDefault();
                next.focus();
            }
        },
        true
    );
}

/** Se ejecuta antes de pintar la interfaz de TV. */
export async function zenitStart(): Promise<void> {
    document.title = 'Zenit Play';
    // Guía para el móvil (Ajustes → Cómo funciona), en el panel.
    (window as unknown as { __zenitGuideUrl?: string }).__zenitGuideUrl = familyApi('guia/');
    // Ajustes → Mi cuenta: cuándo caduca la lista.
    (window as unknown as { __zenitExpiryText?: () => string }).__zenitExpiryText = expiryText;
    installSpanish();
    installAndroidShell(isAndroidShell());
    if (isAndroidShell()) {
        installNativeVideo();
        installDownloads();
        installRecordings();
        installClock();
        installRemote();
        installCatchup();
    } else if (isWebTv()) {
        installWebTv();
        installWebTvVideo(currentTvPlatform() === 'tizen');
        installClock();
        installRemote();
        installCatchup();
    }
    installLoginKeys();
    signalShellReady();
    for (;;) {
        const { fresh } = await ensureFamilySession();
        try {
            await syncSource(fresh);
            installOrg();
            // Perfiles: «¿Quién está viendo?» antes de bajar favoritos y demás.
            installProfilesTv();
            installUpdateCheck();
            installSync();
            installSportsTv();
            installRemindersTv();
            installNoticesTv();
            installKidsTimeTv();
            installWatchingTv();
            showExpiryWarning();
            if (isWebTv()) await backFromMsx();
            void reportExpiry(getFamilyToken()).catch(() => undefined);
            return;
        } catch (error) {
            if (error instanceof SessionExpired) {
                clearFamilySession();
                continue;
            }
            showFamilyNotice(
                error instanceof Error && error.message
                    ? `No se ha podido cargar tu lista: ${error.message}`
                    : 'No se ha podido cargar tu lista.'
            );
            // Se deja entrar igualmente: la interfaz permite reintentar.
            return;
        }
    }
}
