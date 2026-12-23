/**
 * Zenit Play (Mac y Windows): tiempo límite del modo peques. Al acabarse el
 * tiempo de hoy se cierra lo que se ve y sale un aviso que solo se quita con
 * el PIN del control parental.
 */
import { zenitSyncs } from './zenit-phone-db';
import type { ApplicationRef } from '@angular/core';
import { Router } from '@angular/router';
import { desktopOrg } from './zenit-org-desktop';
import { kidsOnDesktop } from './zenit-kids-desktop';
import { grantKidsTime, installKidsTimer } from './zenit-kids-time';

interface Parental {
    service: { initialize(): Promise<void>; confirmPin?(o?: Record<string, unknown>): Promise<boolean> };
}
const parental = () => (window as unknown as { __zenitParental?: Parental }).__zenitParental;
const limit = () => (desktopOrg() as { kidsLimit?: number }).kidsLimit ?? 0;

let box: HTMLElement | null = null;

function lock(router: Router): void {
    for (const v of Array.from(document.querySelectorAll('video'))) v.pause();
    // Fuera del reproductor (también el MPV integrado): a Ajustes.
    if (!router.url.startsWith('/workspace/settings')) void router.navigateByUrl('/workspace/settings');
    if (box?.isConnected) return;
    box = document.createElement('div');
    box.className = 'zenit-kids-lock';
    box.innerHTML = `<div><h3>⏰ Se acabó la tele por hoy</h3>
        <p>Ya has visto todo el tiempo de hoy. Mañana más.</p>
        <p class="muted">Un mayor puede dar más tiempo con el PIN.</p>
        <div class="row"><button data-act="pin">🔑 Más tiempo (PIN)</button></div></div>`;
    box.addEventListener('click', async (ev) => {
        const btn = (ev.target as HTMLElement).closest('button');
        if (!btn) return;
        if (btn.dataset['act'] === 'pin') {
            const p = parental();
            if (!p) return;
            await p.service.initialize();
            if (!(await p.service.confirmPin?.({ titleKey: 'Más tiempo en modo peques' }))) return;
            box!.querySelector('.row')!.innerHTML =
                '<button data-ms="1800000">30 minutos</button><button data-ms="3600000">1 hora</button><button data-ms="inf">Sin límite hoy</button>';
            return;
        }
        if (btn.dataset['ms']) {
            grantKidsTime(btn.dataset['ms'] === 'inf' ? Infinity : Number(btn.dataset['ms']));
            box?.remove();
            box = null;
        }
    });
    document.body.append(box);
}

export function installKidsTimeDesktop(appRef: ApplicationRef): void {
    if (!zenitSyncs()) return;
    const router = appRef.injector.get(Router);
    const style = document.createElement('style');
    style.textContent = `.zenit-kids-lock{position:fixed;inset:0;z-index:10005;background:rgba(10,8,20,.92);display:flex;align-items:center;justify-content:center}.zenit-kids-lock>div{background:#1b1d26;color:#eee;border-radius:16px;padding:28px;width:min(460px,90vw);font:16px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;text-align:center}.zenit-kids-lock h3{margin:0 0 12px;font-size:22px}.zenit-kids-lock .muted{opacity:.7}.zenit-kids-lock .row{display:flex;gap:8px;justify-content:center;margin-top:16px;flex-wrap:wrap}.zenit-kids-lock button{padding:9px 18px;border-radius:10px;border:0;background:#f5c451;color:#1b1530;font:600 15px system-ui,sans-serif;cursor:pointer}`;
    document.head.append(style);
    installKidsTimer({
        on: kidsOnDesktop,
        limit,
        lock: () => lock(router),
        warn: (text) => {
            const el = document.createElement('div');
            el.className = 'zenit-sports-toast';
            el.textContent = `⏰ ${text}`;
            document.body.append(el);
            setTimeout(() => el.remove(), 6000);
        },
    });
}
