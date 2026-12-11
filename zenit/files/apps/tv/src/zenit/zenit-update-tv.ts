/**
 * Zenit Play (Android TV / Fire TV): aviso de versión nueva y "Actualizar
 * ahora", que descarga el .apk y abre el instalador de Android.
 */
import {
    checkForUpdate,
    currentBuild,
    isDirectFile,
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
    const body = document.createElement('div');
    body.className = 'zenit-catchup-list';
    body.append(p(`Compilación ${info.build} · tienes la ${currentBuild()}`));
    if (info.notes) body.append(p(info.notes, ''));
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
    body.append(status);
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
        const update = button('⬇ Actualizar ahora', () => {
            update.disabled = true;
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
                } else if (e.state === 'ready') {
                    status.textContent = 'Descargada. Abriendo el instalador…';
                } else if (e.state === 'permission') {
                    status.textContent =
                        'La primera vez, Android pide permiso: activa «Permitir» para Zenit Play, vuelve atrás y pulsa otra vez «Actualizar ahora».';
                    update.disabled = false;
                } else if (e.state === 'installing') {
                    status.textContent = 'Sigue los pasos del instalador y pulsa «Actualizar».';
                    update.disabled = false;
                } else if (e.state === 'error') {
                    status.textContent = `${e.message || 'No se ha podido actualizar'}. Inténtalo otra vez.`;
                    update.disabled = false;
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

/** Comprueba al abrir (con un pequeño margen) y luego cada 12 horas. */
export function installUpdateCheck(): void {
    if (!isAndroidShell()) return;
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
    setTimeout(check, 6000);
    setInterval(check, 12 * 60 * 60 * 1000);
}
