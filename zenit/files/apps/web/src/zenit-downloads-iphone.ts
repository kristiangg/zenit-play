/**
 * Zenit Play: descargas en el iPhone.
 *
 * Una web por http no puede guardar vídeos para verlos sin conexión: ni ella
 * misma abre sin Internet (no hay service worker) y se para al salir. Así que el
 * botón «Descargar» de IPTVnator se lo pasa a VLC (gratis, App Store), que lo
 * guarda y lo pone también sin conexión. VLC no cuenta cómo va la descarga: aquí
 * no hay lista ni pantalla «Descargas».
 * https://wiki.videolan.org/Documentation:IOS (x-callback-url, `download`).
 */
import { isZenitIphone } from './zenit-iphone';

const VLC_STORE = 'https://apps.apple.com/app/id650377962';

interface StartPayload {
    contentType?: string;
    title?: string;
    url?: string;
    seasonNumber?: number;
    episodeNumber?: number;
}

/** «Fauda - T1 E1.mkv», sin lo que no puede llevar un archivo. */
export function vlcFileName(data: StartPayload): string {
    const path = (data.url ?? '').split(/[?#]/)[0];
    const ext = /\.([a-z0-9]{2,5})$/i.exec(path)?.[1] ?? 'mkv';
    // Los proveedores repiten la serie en cada capítulo: «Serie - S01E01 - Serie - S01E01 - …».
    const title = [...new Set((data.title || 'Vídeo').replace(/[\\/:*?"<>|\s]+/g, ' ').trim().split(' - '))]
        .join(' - ')
        .slice(0, 120);
    const part =
        data.contentType === 'episode' && data.seasonNumber !== undefined && !/S\d+\s?E\d+/i.test(title)
            ? ` - T${data.seasonNumber} E${data.episodeNumber ?? 1}`
            : '';
    return `${title}${part}.${ext}`;
}

export function vlcDownloadUrl(data: StartPayload): string {
    const enc = encodeURIComponent;
    return `vlc-x-callback://x-callback-url/download?url=${enc(data.url ?? '')}&filename=${enc(vlcFileName(data))}`;
}

const STYLE = `
.zenit-vlc { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-items: center; padding: 18px; background: rgb(0 0 0 / .66); }
.zenit-vlc > div { width: 100%; max-width: 380px; box-sizing: border-box; padding: 20px; border-radius: 18px; color: #eee; background: #1b1d26; font: 400 15px/1.45 system-ui, -apple-system, sans-serif; }
.zenit-vlc strong { font-size: 18px; }
.zenit-vlc p { margin: 8px 0 0; overflow-wrap: anywhere; }
.zenit-vlc button { display: block; width: 100%; min-height: 44px; margin-top: 10px; border: 1px solid #f5c451; border-radius: 12px; color: #eee; background: transparent; font: inherit; font-weight: 600; }
.zenit-vlc button.main { margin-top: 16px; background: #f5c451; color: #1b1530; }
html.zenit-iphone .portal-rail-link[href*='workspace/downloads'] { display: none !important; }`;

/** Lo pregunta antes: hay que irse a VLC, y puede que no esté instalado. */
function ask(name: string): Promise<boolean> {
    return new Promise((resolve) => {
        document.querySelector('.zenit-vlc')?.remove();
        const back = document.createElement('div');
        back.className = 'zenit-vlc';
        const card = back.appendChild(document.createElement('div'));
        card.setAttribute('role', 'dialog');
        card.appendChild(document.createElement('strong')).textContent = 'Descargar con VLC';
        const text = (value: string) => {
            card.appendChild(document.createElement('p')).textContent = value;
        };
        text(name);
        text(
            'En el iPhone la descarga la hace VLC (gratis en la App Store). Mientras baja, la ves en VLC → Browse → Descargas. Cuando acaba, en VLC → Vídeo, también sin Internet. No cierres VLC hasta que acabe.'
        );
        const button = (label: string, run: () => void, main = false) => {
            const node = card.appendChild(document.createElement('button'));
            node.type = 'button';
            node.textContent = label;
            if (main) node.className = 'main';
            node.addEventListener('click', run);
        };
        const close = (go: boolean) => {
            back.remove();
            resolve(go);
        };
        button('Descargar', () => close(true), true);
        button('No tengo VLC: instalarlo', () => window.open(VLC_STORE, '_blank', 'noopener'));
        button('Cancelar', () => close(false));
        document.body.append(back);
    });
}

export function installIphoneDownloads(): void {
    if (!isZenitIphone()) return;
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);

    const ok = async () => ({ success: true });
    const none = async () => ({ success: false, error: 'Download not found' });
    (window as unknown as Record<string, unknown>)['__zenitDownloadsBridge'] = {
        downloadsStart: async (data: StartPayload) => {
            if (!/^https?:\/\//i.test(data?.url ?? ''))
                return { success: false, error: 'No se ha podido preparar la descarga' };
            // «already-in-progress» = no se ha descargado, pero no es un fallo.
            if (!(await ask(vlcFileName(data)))) return { success: false, reason: 'already-in-progress' };
            window.dispatchEvent(new Event('zenit-stop-playing'));
            location.href = vlcDownloadUrl(data);
            return { success: true, id: 1 };
        },
        downloadsCancel: none,
        downloadsPause: none,
        downloadsResume: none,
        downloadsRetry: none,
        downloadsRedownloadMissing: none,
        downloadsRemove: none,
        downloadsGetList: async () => [],
        downloadsGet: async () => null,
        downloadsUpdateMetadata: ok,
        downloadsGetDefaultFolder: async () => 'VLC',
        downloadsSelectFolder: async () => 'VLC',
        downloadsRevealFile: none,
        downloadsPlayFile: none,
        downloadsClearCompleted: ok,
        onDownloadsUpdate: () => () => undefined,
    };
}
