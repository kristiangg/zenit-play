/**
 * Zenit Play (Mac, Windows y móvil Android): aviso al ver algo mientras se descarga otra
 * cosa. La lista del proveedor suele dejar una sola conexión: la descarga ya
 * la gasta, así que ver otra cosa a la vez puede cortar la descarga.
 * Igual que en la tele, se puede pausar la descarga o seguir igualmente.
 */
interface DownloadsApi {
    downloadsGetList?(playlistId?: string): Promise<{ id: number; title: string; status: string }[]>;
    downloadsPause?(id: number): Promise<unknown>;
}

const PLAYERS = 'app-vjs-player, app-html-video-player, app-art-player, app-embedded-mpv-player';
// En el móvil/tablet Android, las descargas van por zenit-downloads-android.ts.
const api = () => {
    const w = window as unknown as { electron?: DownloadsApi; __zenitDownloadsBridge?: DownloadsApi };
    return w.electron ?? w.__zenitDownloadsBridge;
};
let allowUntil = 0;
const seen = new WeakSet<Element>();

async function check(player: Element): Promise<void> {
    if (Date.now() < allowUntil) return;
    // Una película ya descargada se ve desde el disco: no gasta la conexión.
    const video = player.querySelector('video');
    if (video && /^file:/i.test(video.currentSrc || video.src || '')) return;
    const list = (await api()?.downloadsGetList?.().catch(() => [])) ?? [];
    const busy = list.filter((d) => d.status === 'downloading');
    if (!busy.length) return;
    banner(
        `Se está descargando «${busy[0].title}». Tu lista solo deja ver una cosa a la vez: si sigues viendo esto, se puede cortar la descarga.`,
        [
            ['⏸ Pausar la descarga', () => busy.forEach((d) => void api()?.downloadsPause?.(d.id))],
            ['Seguir igualmente', () => (allowUntil = Date.now() + 10 * 60e3)],
        ]
    );
}

function banner(text: string, actions: [string, () => void][]): void {
    document.getElementById('zenit-busy-banner')?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-busy-banner';
    box.setAttribute('role', 'alert');
    box.style.cssText =
        'position:fixed;top:20px;left:50%;transform:translateX(-50%);z-index:100000;max-width:620px;' +
        'display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;padding:14px 18px;border-radius:14px;' +
        'background:#1b1530;color:#fff;border:1px solid #f5c451;box-shadow:0 10px 30px rgba(0,0,0,.45);' +
        'font:500 14px/1.45 system-ui,sans-serif';
    const p = document.createElement('span');
    p.style.flex = '1 1 320px';
    p.textContent = `⬇ ${text}`;
    box.append(p);
    actions.forEach(([label, run], i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.style.cssText =
            'flex:none;border-radius:999px;padding:7px 14px;cursor:pointer;font:600 13px system-ui;' +
            (i === 0 ? 'border:0;background:#f5c451;color:#1b1530' : 'border:1px solid #777;background:transparent;color:#fff');
        b.addEventListener('click', () => {
            run();
            box.remove();
        });
        box.append(b);
    });
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 30_000);
}

export function installBusyWarning(): void {
    if (!api()?.downloadsGetList) return;
    let queued = false;
    new MutationObserver(() => {
        if (queued) return;
        queued = true;
        setTimeout(() => {
            queued = false;
            document.querySelectorAll(PLAYERS).forEach((el) => {
                if (seen.has(el)) return;
                seen.add(el);
                // Un momento, para saber si es un fichero descargado.
                setTimeout(() => void check(el), 1500);
            });
        }, 300);
    }).observe(document.body, { childList: true, subtree: true });
}
