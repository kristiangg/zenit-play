/**
 * Zenit Play (Android TV / Fire TV): aviso de versión nueva y "Actualizar
 * ahora", que descarga el .apk y abre el instalador de Android.
 */
import {
    checkForUpdate,
    currentBuild,
    isDirectFile,
    newsSinceLastOpen,
    notesBetween,
    snoozeUpdate,
    type UpdateInfo,
} from '../../../web/src/zenit-update';
import { isAndroidShell, shellPost } from './android-shell';

interface UpdateEvent {
    state: 'downloading' | 'ready' | 'permission' | 'installing' | 'error' | 'version';
    done?: number;
    total?: number;
    message?: string;
}

let open = false;

/** Dropbox: el enlace para compartir (dl=0) abre una web; dl=1 da el archivo. */
function directUrl(url: string | undefined): string | undefined {
    if (!url) return url;
    try {
        const u = new URL(url);
        if (/(^|\.)dropbox\.com$/i.test(u.hostname)) {
            u.searchParams.set('dl', '1');
            return u.toString();
        }
        return url;
    } catch {
        return url;
    }
}

function show(raw: UpdateInfo): void {
    const info = { ...raw, url: directUrl(raw.url) };
    if (open || document.querySelector('[data-tv-modal]')) return;
    open = true;
    const previous = document.activeElement as HTMLElement | null;
    const backdrop = document.createElement('div');
    backdrop.className = 'tv-dialog-backdrop zenit-catchup-backdrop';
    const box = document.createElement('div');
    box.className = 'tv-dialog zenit-catchup zenit-update-dialog';
    box.setAttribute('data-tv-modal', '');
    box.setAttribute('role', 'dialog');
    const h = document.createElement('h2');
    h.textContent = 'Hay una versión nueva de Zenit Play';
    const p = (text: string, cls = 'muted') => {
        const el = document.createElement('p');
        el.className = cls;
        el.textContent = text;
        return el;
    };
    const status = p('', 'zenit-update-status');
    const progress = document.createElement('div');
    progress.className = 'zenit-update-progress';
    progress.hidden = true;
    const bar = document.createElement('span');
    progress.append(bar);
    const body = document.createElement('div');
    body.className = 'zenit-catchup-list';
    body.append(p(`Compilación ${info.build} · tienes la ${currentBuild()}`));
    const news = notesBetween(info, currentBuild(), info.build);
    if (news.length) body.append(newsList('Qué trae:', news));
    const direct = isDirectFile(info.url, '.apk');
    if (!direct && (info.code || info.url))
        body.append(
            p(
                info.code
                    ? `Para instalarla: abre Downloader y escribe el código ${info.code}.`
                    : `Para instalarla, descárgala desde: ${info.url}`,
                ''
            )
        );
    body.append(status, progress);
    const actions = document.createElement('div');
    actions.className = 'zenit-update-actions';
    const button = (label: string, onClick: () => void) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.addEventListener('click', onClick);
        actions.append(b);
        return b;
    };
    const close = () => {
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        open = false;
        (window as unknown as { __zenitUpdateEvent?: unknown }).__zenitUpdateEvent = undefined;
        previous?.focus?.();
    };
    const onKey = (event: KeyboardEvent) => {
        const back =
            event.keyCode === 461 ||
            event.keyCode === 10009 ||
            event.key === 'Escape' ||
            event.key === 'BrowserBack';
        if (!back) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        later();
    };
    const later = () => {
        snoozeUpdate(info.build);
        close();
    };
    let first: HTMLButtonElement | null = null;
    if (direct) {
        let downloaded = false;
        // Sin «disabled»: en la tele un botón desactivado pierde el foco y el
        // mando se queda sin nada seleccionado. Mientras trabaja, se ignora OK.
        let busy = false;
        const setBusy = (on: boolean) => {
            busy = on;
            update.classList.toggle('zenit-update-busy', on);
            update.setAttribute('aria-disabled', on ? 'true' : 'false');
        };
        const update = button('Actualizar ahora', () => {
            if (busy) return;
            setBusy(true);
            if (downloaded) {
                // Ya está descargada: solo se vuelve a abrir el instalador.
                status.textContent = 'Abriendo el instalador…';
                shellPost('zenitUpdate', 'open', { url: info.url });
                return;
            }
            status.textContent = 'Descargando la versión nueva…';
            shellPost('zenitUpdate', 'install', { url: info.url });
        });
        first = update;
        (window as unknown as { __zenitUpdateEvent?: (e: UpdateEvent) => void }).__zenitUpdateEvent =
            (e) => {
                if (e.state === 'downloading') {
                    const pct =
                        e.total && e.total > 0
                            ? ` ${Math.floor(((e.done ?? 0) / e.total) * 100)} %`
                            : '';
                    status.textContent = `Descargando la versión nueva…${pct}`;
                    if (e.total && e.total > 0)
                        bar.style.width = `${Math.floor(((e.done ?? 0) / e.total) * 100)}%`;
                    progress.hidden = false;
                } else if (e.state === 'ready') {
                    downloaded = true;
                    bar.style.width = '100%';
                    status.textContent = 'Descargada. Abriendo el instalador…';
                } else if (e.state === 'permission') {
                    status.textContent =
                        'Solo la primera vez, Android pide permiso: activa Zenit Play y vuelve atrás con el mando. La actualización sigue sola (si no, pulsa otra vez «Actualizar ahora»).';
                    setBusy(false);
                } else if (e.state === 'installing') {
                    status.textContent =
                        'Sigue los pasos del instalador y pulsa «Actualizar». Si no lo ves, pulsa «Abrir el instalador».';
                    update.textContent = 'Abrir el instalador';
                    progress.hidden = true;
                    setBusy(false);
                } else if (e.state === 'error') {
                    status.textContent = `${e.message || 'No se ha podido actualizar'}. Inténtalo otra vez.`;
                    progress.hidden = true;
                    setBusy(false);
                }
            };
    }
    const laterButton = button('Más tarde', later);
    first ??= laterButton;
    box.append(h, body, actions);
    backdrop.append(box);
    document.body.append(backdrop);
    document.addEventListener('keydown', onKey, true);
    first.focus();
}

const MAX_NEWS = 6;

function newsList(heading: string, lines: string[]): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'zenit-update-news';
    const h = document.createElement('p');
    h.textContent = heading;
    const ul = document.createElement('ul');
    // Con el mando no se puede bajar por la lista: como mucho 6 y «…y N más».
    const shown = lines.length > MAX_NEWS ? lines.slice(0, MAX_NEWS - 1) : lines;
    for (const line of shown) {
        const li = document.createElement('li');
        li.textContent = line;
        ul.append(li);
    }
    const rest = lines.length - shown.length;
    if (rest > 0) {
        const li = document.createElement('li');
        li.className = 'zenit-update-more';
        li.textContent = `…y ${rest} ${rest === 1 ? 'novedad más' : 'novedades más'}.`;
        ul.append(li);
    }
    wrap.append(h, ul);
    return wrap;
}

/** Una vez, al abrir ya actualizada: «Zenit Play se ha actualizado» con lo nuevo. */
async function whatsNew(): Promise<void> {
    const news = await newsSinceLastOpen('android').catch(() => null);
    if (!news || open || document.querySelector('[data-tv-modal]')) return;
    open = true;
    const previous = document.activeElement as HTMLElement | null;
    const backdrop = document.createElement('div');
    backdrop.className = 'tv-dialog-backdrop zenit-catchup-backdrop';
    const box = document.createElement('div');
    box.className = 'tv-dialog zenit-catchup zenit-update-dialog';
    box.setAttribute('data-tv-modal', '');
    box.setAttribute('role', 'dialog');
    const h = document.createElement('h2');
    h.textContent = 'Zenit Play se ha actualizado';
    const body = document.createElement('div');
    body.className = 'zenit-catchup-list';
    body.append(newsList('Novedades:', news.lines));
    const actions = document.createElement('div');
    actions.className = 'zenit-update-actions';
    const ok = document.createElement('button');
    ok.textContent = 'Vale';
    actions.append(ok);
    box.append(h, body, actions);
    backdrop.append(box);
    await new Promise<void>((resolve) => {
        const close = () => {
            document.removeEventListener('keydown', onKey, true);
            backdrop.remove();
            open = false;
            previous?.focus?.();
            resolve();
        };
        const onKey = (event: KeyboardEvent) => {
            const back =
                event.keyCode === 461 ||
                event.keyCode === 10009 ||
                event.key === 'Escape' ||
                event.key === 'BrowserBack';
            if (!back) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
        };
        ok.addEventListener('click', close);
        document.body.append(backdrop);
        document.addEventListener('keydown', onKey, true);
        ok.focus();
    });
}

/** Comprueba al abrir (con un pequeño margen) y luego cada 12 horas. */
export function installUpdateCheck(): void {
    if (!isAndroidShell()) {
        // Samsung y LG: solo el número; siempre se abre la última versión.
        (window as unknown as { __zenitUpdate?: unknown }).__zenitUpdate = { build: currentBuild() };
        return;
    }
    // Para "Mi cuenta": número de versión y "Buscar actualizaciones".
    (window as unknown as { __zenitUpdate?: unknown }).__zenitUpdate = {
        build: currentBuild(),
        check: async () => {
            const info = await checkForUpdate('android', { ignoreSnooze: true });
            if (info) show(info);
            return !!info;
        },
    };
    const check = () =>
        checkForUpdate('android')
            .then((info) => (info ? show(info) : undefined))
            .catch(() => undefined);
    let lastCheck = Date.now();
    const checkNow = () => {
        lastCheck = Date.now();
        void check();
    };
    // Primero, si se acaba de actualizar, lo nuevo; luego, si hay otra versión.
    setTimeout(() => void whatsNew().finally(checkNow), 6000);
    setInterval(checkNow, 12 * 60 * 60 * 1000);
    installResume(() => {
        // Al volver a la app (botón de inicio y luego otra vez a Zenit Play).
        if (Date.now() - lastCheck >= RECHECK_MS) checkNow();
    });
}

/** Tras este rato fuera (botón de inicio), al volver la app se abre de nuevo. */
const RELOAD_AFTER_MS = 60 * 60 * 1000;
/** Y si fue menos, al volver se mira si hay versión nueva (como mucho cada 10 min). */
const RECHECK_MS = 10 * 60 * 1000;

/**
 * Mucha gente sale con el botón de inicio y la app se queda abierta por
 * detrás días enteros: así no se ven las novedades. Si ha estado fuera más de
 * una hora, al volver se recarga entera (como al abrirla: lista al día,
 * favoritos de otros aparatos y aviso de versión nueva). Lo descargado y lo
 * que se graba sigue por su cuenta.
 */
function installResume(onShortResume: () => void): void {
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            hiddenAt = Date.now();
            return;
        }
        if (!hiddenAt) return;
        const away = Date.now() - hiddenAt;
        hiddenAt = 0;
        if (away >= RELOAD_AFTER_MS) {
            location.reload();
            return;
        }
        onShortResume();
    });
}
