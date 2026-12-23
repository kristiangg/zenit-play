/**
 * Zenit Play: "Acabas a las HH:MM" en películas y episodios con los
 * reproductores web (Video.js, HTML5, ArtPlayer). El reproductor MPV
 * integrado del Mac lo pinta en su propia barra.
 *
 * Sale arriba a la derecha del vídeo al mover el ratón y mientras está en
 * pausa ("En pausa · si sigues ahora, acabas a las…").
 */
import { isZenitIphone } from './zenit-iphone';

const BADGE = 'zenit-ends-badge';
const SHOW_MS = 3500;

function hhmm(date: Date): string {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function installEndTimeBadge(): void {
    if (typeof document === 'undefined') return;
    let lastMove = 0;
    document.addEventListener('mousemove', () => (lastMove = Date.now()), {
        passive: true,
    });
    document.addEventListener('keydown', () => (lastMove = Date.now()), {
        passive: true,
    });
    const style = document.createElement('style');
    style.textContent = `.${BADGE}{position:absolute;top:16px;right:16px;z-index:50;padding:8px 14px;border-radius:10px;background:rgba(13,10,24,.78);color:#fff;font:600 15px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;pointer-events:none;opacity:0;transition:opacity .25s}.${BADGE}.on{opacity:1}.${BADGE}.small{top:8px;right:auto;left:50%;transform:translateX(-50%);padding:5px 10px;border-radius:8px;font-size:12px;white-space:nowrap}`;
    document.head.append(style);

    setInterval(() => {
        for (const video of Array.from(document.querySelectorAll('video'))) {
            const host = video.parentElement;
            if (!host) continue;
            let badge = host.querySelector<HTMLElement>(`:scope > .${BADGE}`);
            const duration = video.duration;
            const vod =
                Number.isFinite(duration) && duration > 60 && video.offsetWidth > 200;
            if (!vod) {
                badge?.classList.remove('on');
                continue;
            }
            if (!badge) {
                if (getComputedStyle(host).position === 'static')
                    host.style.position = 'relative';
                badge = document.createElement('div');
                badge.className = BADGE;
                host.append(badge);
            }
            const end = hhmm(
                new Date(Date.now() + Math.max(0, duration - video.currentTime) * 1000)
            );
            // En el móvil, corto y arriba en el centro: tapaba los botones.
            const small = video.offsetWidth < 720 || isZenitIphone();
            badge.classList.toggle('small', small);
            badge.textContent = video.paused && !small
                ? `En pausa · si sigues ahora, acabas a las ${end}`
                : `Acabas a las ${end}`;
            badge.classList.toggle(
                'on',
                video.paused || Date.now() - lastMove < SHOW_MS
            );
        }
    }, 1000);
}
