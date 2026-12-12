/**
 * Zenit Play (tele): tiempo límite del modo peques. Al acabarse el tiempo de
 * hoy se para lo que se ve y sale un aviso que solo se quita con el PIN.
 */
import { grantKidsTime, installKidsTimer } from '../../../web/src/zenit-kids-time';
import { button, dialog, line } from './zenit-downloads';
import { askPin, choose, currentOrg, kidsOn } from './zenit-org';

let showing = false;

function stopPlayback(): void {
    (window as unknown as { __zenitTv?: { stop?: () => void } }).__zenitTv?.stop?.();
}

function lock(): void {
    stopPlayback();
    if (showing) return;
    showing = true;
    const { body, close } = dialog('⏰ Se acabó la tele por hoy');
    body.append(line('Ya has visto todo el tiempo de hoy. Mañana más.', ''));
    body.append(line('Un mayor puede dar más tiempo con el PIN.'));
    const row = document.createElement('div');
    row.className = 'zenit-update-actions';
    const more = button('🔑 Más tiempo (PIN)', async () => {
        if (!(await askPin('PIN para dar más tiempo'))) return;
        const i = await choose('¿Cuánto tiempo más?', ['30 minutos', '1 hora', 'Sin límite el resto del día']);
        if (i < 0) return;
        grantKidsTime([30 * 60000, 60 * 60000, Infinity][i]);
        showing = false;
        close();
    });
    row.append(more);
    body.append(row);
    more.focus();
    // Si se cierra con Atrás sin dar el PIN, vuelve a salir.
    const watch = window.setInterval(() => {
        if (body.isConnected) return;
        clearInterval(watch);
        if (showing) {
            showing = false;
            setTimeout(lock, 300);
        }
    }, 500);
}

function warn(text: string): void {
    window.dispatchEvent(new CustomEvent('zenit-osd', { detail: `⏰ ${text}` }));
    const el = document.createElement('div');
    el.className = 'zenit-sports-toast';
    el.textContent = `⏰ ${text}`;
    document.body.append(el);
    setTimeout(() => el.remove(), 6000);
}

export function installKidsTimeTv(): void {
    installKidsTimer({
        on: kidsOn,
        limit: () => currentOrg().kidsLimit ?? 0,
        lock: () => {
            if (kidsOn()) lock();
        },
        warn,
    });
}
