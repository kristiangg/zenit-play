/**
 * Zenit Play (Mac, Windows y móvil o tablet Android): «Deportes hoy», pantalla
 * propia del menú (icono de la copa, como en la tele).
 *
 * Misma agenda y mismos canales elegidos a mano que en la tele
 * (zenit-sports.ts). Al pulsar un evento se abre su canal en TV en directo.
 * En el móvil los canales salen del catálogo de la app (sin base de datos de
 * Electron) y lo elegido se guarda en el propio móvil (allí no hay sincronización).
 */
import type { ApplicationRef, Injector } from '@angular/core';
import { Router } from '@angular/router';
import { buildXtreamNavigationTarget } from '@iptvnator/portal/shared/util';
import { kidsOnDesktop } from './zenit-kids-desktop';
import { isZenitIphone } from './zenit-iphone';
import { isAndroidPhone } from './zenit-update';
import {
    agendaChannelNames,
    agendaNameFor,
    channelForEvent,
    choiceFor,
    eventChannelOptions,
    favoriteAlerts,
    favoriteOf,
    fellBackToBar,
    favoritesFirst,
    installFavoriteReminders,
    isLive,
    loadAgenda,
    loadKnownTeams,
    preferChannel,
    preferredChannels,
    readSportFilter,
    readTeams,
    saveChoice,
    saveTeams,
    searchTeams,
    setFavoriteAlerts,
    similarChannels,
    teamsToday,
    upcoming,
    whenText,
    writeSportFilter,
    type KnownTeam,
    type SportsAgenda,
    type SportsEvent,
} from './zenit-sports';

interface Channel {
    key: string;
    title: string;
    xtreamId: number;
    poster?: string | null;
}

interface ContentRow {
    xtream_id: number;
    title: string;
    poster_url?: string | null;
}

// Pantalla propia en la barra lateral (ruta /workspace/sports, app/zenit-sports-page.component.ts).
const HOST = 'zenit-sports-page';
const BOX = 'zenit-sports-box';
const LIST_FRESH = 30 * 60 * 1000;

const playlistId = () => {
    try {
        return localStorage.getItem('family.playlistId') ?? '';
    } catch {
        return '';
    }
};

const isElectron = () => !!(window as Window & { electron?: unknown }).electron;
let appInjector: Injector | null = null;

/** Móvil: los canales en directo del catálogo que usa la propia app (en memoria). */
async function phoneLiveRows(pid: string): Promise<ContentRow[]> {
    if (!appInjector || !pid) return [];
    const [{ PlaylistsService }, { XTREAM_DATA_SOURCE }, { firstValueFrom }] =
        await Promise.all([
            import('@iptvnator/services'),
            import('@iptvnator/portal/xtream/data-access'),
            import('rxjs'),
        ]);
    const playlist = (await firstValueFrom(
        appInjector.get(PlaylistsService).getPlaylistById(pid)
    )) as { serverUrl?: string; username?: string; password?: string } | undefined;
    if (!playlist?.serverUrl) return [];
    const rows = await appInjector.get(XTREAM_DATA_SOURCE).getContent(
        pid,
        {
            serverUrl: playlist.serverUrl,
            username: playlist.username ?? '',
            password: playlist.password ?? '',
        },
        'live'
    );
    return (rows as unknown as ContentRow[]).filter((r) => r && r.xtream_id != null);
}

let cached: { at: number; pid: string; list: Channel[] } | null = null;
async function channels(): Promise<Channel[]> {
    const pid = playlistId();
    if (cached && cached.pid === pid && Date.now() - cached.at < LIST_FRESH)
        return cached.list;
    const api = (
        window as unknown as {
            electron?: {
                dbGetContent?(id: string, type: string): Promise<ContentRow[]>;
            };
        }
    ).electron;
    const rows =
        (pid &&
            (await (api?.dbGetContent
                ? api.dbGetContent(pid, 'live')
                : phoneLiveRows(pid)
            ).catch(() => []))) ||
        [];
    const list = rows.map((r) => ({
        key: `live:${r.xtream_id}`,
        title: r.title,
        xtreamId: Number(r.xtream_id),
        poster: r.poster_url,
    }));
    if (list.length) cached = { at: Date.now(), pid, list };
    return list;
}

function esc(text: string): string {
    return text.replace(
        /[&<>"']/g,
        (c) =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;',
            })[c]!
    );
}

function toast(text: string): void {
    const el = document.createElement('div');
    el.className = 'zenit-sports-toast';
    el.textContent = text;
    document.body.append(el);
    setTimeout(() => el.remove(), 4000);
}

// ---------------------------------------------------------------- elegir canal

function pickChannel(
    agendaName: string,
    list: Channel[]
): Promise<Channel | null> {
    return new Promise((resolve) => {
        const back = document.createElement('div');
        back.className = 'zenit-sports-modal';
        back.innerHTML = `<div class="zenit-sports-dialog" role="dialog">
            <h3>Canal para «${esc(agendaName)}»</h3>
            <p>¿Qué canal de tu lista es? ${isElectron() ? 'Se guarda en tu cuenta (también para la tele).' : 'Se guarda en este móvil.'}</p>
            <input type="search" placeholder="Buscar canal…">
            <div class="zenit-sports-options"></div>
            <div class="zenit-sports-actions">
                ${choiceFor(agendaName) ? '<button data-act="auto">Volver a buscarlo solo</button>' : ''}
                <button data-act="close">Cancelar</button>
            </div></div>`;
        const input = back.querySelector('input')!;
        const box = back.querySelector('.zenit-sports-options')!;
        let shown: Channel[] = [];
        const render = () => {
            const q = input.value.trim().toLowerCase();
            shown = q
                ? list
                      .filter((c) => c.title.toLowerCase().includes(q))
                      .slice(0, 60)
                : similarChannels(agendaName, list, 40);
            const current = choiceFor(agendaName)?.key;
            box.innerHTML =
                shown
                    .map(
                        (c, i) =>
                            `<button data-i="${i}">${current === c.key ? '✓ ' : ''}${esc(c.title)}</button>`
                    )
                    .join('') || '<p>No hay canales con ese nombre.</p>';
        };
        const finish = (c: Channel | null) => {
            back.remove();
            resolve(c);
        };
        back.addEventListener('click', (ev) => {
            const t = ev.target as HTMLElement;
            if (t === back) return finish(null);
            const btn = t.closest('button');
            if (!btn) return;
            if (btn.dataset['act'] === 'close') return finish(null);
            if (btn.dataset['act'] === 'auto') {
                saveChoice(agendaName, null);
                return finish(null);
            }
            const c = shown[Number(btn.dataset['i'])];
            if (c) {
                saveChoice(agendaName, c);
                finish(c);
            }
        });
        back.addEventListener(
            'keydown',
            (ev) => ev.key === 'Escape' && finish(null)
        );
        input.addEventListener('input', render);
        document.body.append(back);
        render();
        input.focus();
    });
}

// ---------------------------------------------------------------- abrir

async function openEvent(router: Router, event: SportsEvent): Promise<void> {
    const list = await channels();
    if (!list.length) {
        toast(
            'No encuentro los canales de tu lista. Abre TV en directo una vez y vuelve a probar.'
        );
        return;
    }
    const found = channelForEvent(event, list);
    const channel =
        found?.channel ??
        (await pickChannel(preferredChannels(event)[0] ?? event.titulo, list));
    if (!channel) return;
    const missing = found && fellBackToBar(event, found.agendaChannel);
    if (missing)
        toast(
            `No encuentro «${missing}» en tu lista: pongo ${channel.title}. Con ⇄ o clic derecho eliges otro.`
        );
    await openChannelItem(router, channel);
}

async function openChannelItem(router: Router, channel: Channel): Promise<void> {
    const target = buildXtreamNavigationTarget({
        playlistId: playlistId(),
        type: 'live',
        itemId: channel.xtreamId,
        title: channel.title,
        imageUrl: channel.poster ?? null,
    });
    await router.navigate(target.link, { state: target.state });
}

/**
 * «⇄» en una tarjeta (o clic derecho): los canales que echan el evento, con
 * las versiones de tu lista, para elegir otro. Se pone y se recuerda.
 */
async function chooseEventChannel(
    router: Router,
    event: SportsEvent
): Promise<void> {
    const list = await channels();
    if (!list.length) {
        toast(
            'No encuentro los canales de tu lista. Abre TV en directo una vez y vuelve a probar.'
        );
        return;
    }
    const options = eventChannelOptions(event, list);
    const back = document.createElement('div');
    back.className = 'zenit-sports-modal';
    back.innerHTML = `<div class="zenit-sports-dialog" role="dialog">
        <h3>¿Por qué canal lo quieres ver?</h3>
        <p>${esc(event.titulo)}. ✓ = el que se pone al pulsar. El que elijas se recuerda${isElectron() ? ' (también en la tele)' : ''}.</p>
        <input type="search" placeholder="Buscar otro canal de tu lista…">
        <div class="zenit-sports-options"></div>
        <div class="zenit-sports-actions"><button data-act="close">Cancelar</button></div></div>`;
    const input = back.querySelector('input')!;
    const box = back.querySelector('.zenit-sports-options')!;
    let shown: { agendaChannel: string; channel: Channel; current: boolean }[] = [];
    const draw = () => {
        const q = input.value.trim().toLowerCase();
        shown = q
            ? list
                  .filter((c) => c.title.toLowerCase().includes(q))
                  .slice(0, 60)
                  .map((channel) => ({ agendaChannel: agendaNameFor(event, channel), channel, current: false }))
            : options;
        box.innerHTML =
            shown
                .map(
                    (o, i) =>
                        `<button data-i="${i}">${o.current ? '✓ ' : ''}${esc(o.channel.title)}${q ? '' : ` <span style="opacity:.55">· ${esc(o.agendaChannel)}</span>`}</button>`
                )
                .join('') ||
            `<p>${q ? 'No hay canales con ese nombre.' : 'No encuentro sus canales en tu lista. Búscalo arriba.'}</p>`;
    };
    back.addEventListener('click', (ev) => {
        const t = ev.target as HTMLElement;
        const btn = t.closest('button');
        if (t === back || btn?.dataset['act'] === 'close') return back.remove();
        const o = btn ? shown[Number(btn.dataset['i'])] : undefined;
        if (!o) return;
        back.remove();
        preferChannel(o.agendaChannel, o.channel);
        toast(`Recordado: la próxima vez irá a ${o.channel.title}`);
        void openChannelItem(router, o.channel);
    });
    back.addEventListener('keydown', (ev) => ev.key === 'Escape' && back.remove());
    input.addEventListener('input', draw);
    document.body.append(back);
    draw();
    input.focus();
}

let mainRouter: Router | null = null;

/** Para los recordatorios de «Mis equipos»: abrir el partido como desde Deportes hoy. */
export function openSportsEvent(event: SportsEvent): Promise<void> {
    return mainRouter ? openEvent(mainRouter, event) : Promise.resolve();
}

/** «⭐ Mis equipos»: sus partidos salen los primeros y avisan antes de empezar. */
function manageTeams(events: SportsEvent[]): void {
    const back = document.createElement('div');
    back.className = 'zenit-sports-modal';
    const today = teamsToday(events);
    let known: KnownTeam[] = [];
    let query = '';
    const draw = () => {
        const teams = readTeams();
        const q = query.trim();
        // Sin escribir: los de hoy. Escribiendo: todos los que han salido alguna vez en la agenda.
        const options = (
            q ? searchTeams(q, known, events).map((t) => t.name) : today
        )
            .filter((t) => !teams.includes(t))
            .slice(0, 80);
        const typed = q;
        const bell = back.querySelector<HTMLElement>('[data-act="bell"]');
        if (bell)
            bell.textContent = favoriteAlerts()
                ? '🔔 Avisarme de sus partidos: Sí'
                : '🔕 Avisarme de sus partidos: No';
        back.querySelector('.zenit-sports-options')!.innerHTML =
            (teams.length
                ? `<p>Tus equipos (pulsa para quitar):</p>${teams.map((t, i) => `<button data-del="${i}">⭐ ${esc(t)} ✖</button>`).join('')}`
                : '') +
            `<p>${q ? 'Equipos de la agenda (de hoy y de otros días):' : 'Juegan hoy (escribe arriba para buscar cualquier otro):'}</p>` +
            (options
                .map(
                    (t) => `<button data-add="${esc(t)}">➕ ${esc(t)}</button>`
                )
                .join('') || '<p>Ninguno.</p>') +
            (typed &&
            !options.some((t) => t.toLowerCase() === typed.toLowerCase())
                ? `<button data-add="${esc(typed)}">➕ Añadir «${esc(typed)}» tal cual</button>`
                : '');
    };
    back.innerHTML = `<div class="zenit-sports-dialog" role="dialog">
        <h3>⭐ Mis equipos</h3>
        <p>${
            isElectron()
                ? 'Sus partidos salen los primeros en Deportes hoy y, si quieres, te aviso antes de que empiecen, en todos tus aparatos.'
                : 'Sus partidos salen los primeros en Deportes hoy. Los avisos antes de empezar salen en la tele y en el ordenador.'
        }</p>
        <input type="search" placeholder="Buscar o escribir un equipo…">
        <div class="zenit-sports-options"></div>
        <div class="zenit-sports-actions">${isElectron() ? '<button data-act="bell" title="Pulsa para cambiarlo"></button>' : ''}<button data-act="close">Cerrar</button></div></div>`;
    const input = back.querySelector('input')!;
    input.addEventListener('input', () => {
        query = input.value;
        draw();
    });
    back.addEventListener('click', (ev) => {
        const t = ev.target as HTMLElement;
        const btn = t.closest('button');
        if (t === back || btn?.dataset['act'] === 'close') return back.remove();
        if (!btn) return;
        const teams = readTeams();
        if (btn.dataset['act'] === 'bell') {
            setFavoriteAlerts(!favoriteAlerts());
        } else if (btn.dataset['add'] !== undefined) {
            saveTeams([...teams, btn.dataset['add']]);
            input.value = query = '';
        } else if (btn.dataset['del'] !== undefined) {
            saveTeams(teams.filter((_, i) => i !== Number(btn.dataset['del'])));
        }
        draw();
    });
    back.addEventListener(
        'keydown',
        (ev) => ev.key === 'Escape' && back.remove()
    );
    document.body.append(back);
    draw();
    input.focus();
    void loadKnownTeams().then((list) => {
        known = list;
        if (back.isConnected) draw();
    });
}

async function manageChannels(events: SportsEvent[]): Promise<void> {
    const list = await channels();
    if (!list.length) return toast('No encuentro los canales de tu lista.');
    const names = agendaChannelNames(events);
    const back = document.createElement('div');
    back.className = 'zenit-sports-modal';
    const draw = () => {
        back.innerHTML = `<div class="zenit-sports-dialog" role="dialog">
            <h3>Canales de la agenda</h3>
            <p>Pulsa uno para cambiar a qué canal de tu lista lleva. ✓ = elegido a mano.</p>
            <div class="zenit-sports-options">${names
                .map((name, i) => {
                    const chosen = choiceFor(name);
                    const hit = channelForEvent(
                        { canales: [name] } as SportsEvent,
                        list
                    )?.channel;
                    return `<button data-n="${i}"><b>${esc(name)}</b> → ${esc(hit?.title ?? '(sin encontrar)')}${chosen ? ' ✓' : ''}</button>`;
                })
                .join('')}</div>
            <div class="zenit-sports-actions"><button data-act="close">Cerrar</button></div></div>`;
    };
    draw();
    back.addEventListener('click', async (ev) => {
        const t = ev.target as HTMLElement;
        const btn = t.closest('button');
        if (t === back || btn?.dataset['act'] === 'close') return back.remove();
        if (!btn?.dataset['n']) return;
        back.style.display = 'none';
        await pickChannel(names[Number(btn.dataset['n'])], list);
        back.style.display = '';
        draw();
    });
    document.body.append(back);
}

// ---------------------------------------------------------------- pintar

let agenda: SportsAgenda | null = null;
let agendaFailed = false;

function render(router: Router): void {
    const host = document.querySelector(HOST);
    const old = document.querySelector(`.${BOX}`);
    const pending = agenda ? upcoming(agenda.events) : [];
    if (!host) {
        old?.remove();
        document.querySelector('.zenit-sports-msg')?.remove();
        return;
    }
    const empty = kidsOnDesktop()
        ? 'Deportes hoy no está disponible en el modo peques.'
        : agendaFailed
          ? 'Ahora mismo no se puede leer la agenda. Vuelve a probar en un rato.'
          : !agenda
            ? 'Cargando la agenda de hoy…'
            : !pending.length
              ? 'Hoy ya no quedan más deportes en la agenda.'
              : '';
    let msg = host.querySelector<HTMLElement>('.zenit-sports-msg');
    if (empty) {
        old?.remove();
        if (!msg) {
            msg = document.createElement('section');
            msg.className = `${BOX}-empty zenit-sports-msg`;
            host.prepend(msg);
        }
        msg.innerHTML = `<h2>Deportes hoy</h2><p>${esc(empty)}</p>`;
        return;
    }
    msg?.remove();
    const names = new Set(pending.map((e) => e.deporte));
    const saved = readSportFilter();
    const active = saved && names.has(saved) ? saved : '';
    const shown = favoritesFirst(
        active ? pending.filter((e) => e.deporte === active) : pending
    ).slice(0, 120);
    const chips = agenda!.sports.filter((s) => names.has(s.name));
    const html = `<h2>Deportes hoy${agenda!.stale ? ' · sin actualizar' : ''}</h2>
        <div class="zenit-sports-chips">
            <button data-sport="" class="${active ? '' : 'on'}">Todos (${pending.length})</button>
            ${chips.map((s) => `<button data-sport="${esc(s.name)}" class="${active === s.name ? 'on' : ''}">${s.emoji} ${esc(s.name)}</button>`).join('')}
            <button data-act="teams" title="Tus equipos salen los primeros y te aviso antes de sus partidos">⭐ Mis equipos</button>
            <button data-act="channels" title="Elegir a qué canal de tu lista lleva cada nombre de la agenda">📺 Canales</button>
        </div>
        <div class="zenit-sports-row">${shown
            .map(
                (
                    e,
                    i
                ) => `<button class="zenit-sport-card${isLive(e) ? ' live' : ''}${favoriteOf(e) ? ' fav' : ''}" data-ev="${i}">
                <span class="when">${favoriteOf(e) ? '⭐ ' : ''}${e.emoji} ${esc(whenText(e))}</span>
                <strong>${esc(e.titulo)}</strong>
                ${e.competicion ? `<small>${esc(e.competicion)}</small>` : ''}
                <small class="ch">📺 ${esc(preferredChannels(e).join(' · '))}</small>
                <span class="swap" data-swap="${i}" role="button" title="Elegir otro canal de los que lo echan">⇄ Cambiar canal</span></button>`
            )
            .join('')}</div>`;
    let box = old as HTMLElement | null;
    if (!box || box.parentElement !== host) {
        old?.remove();
        box = document.createElement('section');
        box.className = BOX;
        host.prepend(box);
        box.addEventListener('contextmenu', (ev) => {
            const card = (ev.target as HTMLElement).closest<HTMLElement>('[data-ev]');
            const e = card ? shownEvents[Number(card.dataset['ev'])] : undefined;
            if (!e) return;
            ev.preventDefault();
            void chooseEventChannel(router, e);
        });
        box.addEventListener('click', (ev) => {
            const swap = (ev.target as HTMLElement).closest<HTMLElement>('[data-swap]');
            const se = swap ? shownEvents[Number(swap.dataset['swap'])] : undefined;
            if (se) {
                ev.stopPropagation();
                return void chooseEventChannel(router, se);
            }
            const btn = (ev.target as HTMLElement).closest('button');
            if (!btn || !agenda) return;
            const list = upcoming(agenda.events);
            if (btn.dataset['act'] === 'channels')
                return void manageChannels(list);
            if (btn.dataset['act'] === 'teams') return manageTeams(list);
            if (btn.dataset['sport'] !== undefined) {
                writeSportFilter(btn.dataset['sport']);
                return render(router);
            }
            const ev2 = shownEvents[Number(btn.dataset['ev'])];
            if (ev2) void openEvent(router, ev2);
        });
    }
    shownEvents = shown;
    if (box.dataset['html'] !== html) {
        box.innerHTML = html;
        box.dataset['html'] = html;
    }
}
let shownEvents: SportsEvent[] = [];

const STYLE = `.${BOX}{margin:8px 24px 20px;color:inherit}
.${BOX} h2{font-size:20px;margin:0 0 10px;font-weight:600}
.zenit-sports-chips,.zenit-sports-row{display:flex;gap:8px;overflow-x:auto;padding-bottom:6px}
.zenit-sports-chips button{flex:0 0 auto;border:1px solid rgba(127,127,127,.35);background:rgba(127,127,127,.12);color:inherit;border-radius:999px;padding:6px 14px;font:inherit;font-size:13px;cursor:pointer}
.zenit-sports-chips button.on{background:#6d5dfc;border-color:#6d5dfc;color:#fff}
.zenit-sports-row{margin-top:12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;overflow:visible}
.${BOX} h2,.zenit-sports-msg h2{font-size:24px}
.zenit-sports-msg{margin:8px 24px 20px}.zenit-sports-msg p{opacity:.7}
.zenit-sport-card{flex:0 0 250px;display:flex;flex-direction:column;gap:3px;text-align:left;border:1px solid rgba(127,127,127,.3);background:rgba(127,127,127,.1);color:inherit;border-radius:12px;padding:12px;font:inherit;cursor:pointer}
.zenit-sport-card:hover,.zenit-sport-card:focus-visible{border-color:#6d5dfc;outline:none;background:rgba(109,93,252,.15)}
.zenit-sport-card .when{font-weight:700;font-size:13px;color:#8f84ff}
.zenit-sport-card.live .when{color:#e5484d}
.zenit-sport-card.fav{border-color:#f5b400}
.zenit-sport-card .swap{align-self:flex-start;margin-top:4px;font-size:12px;padding:2px 8px;border-radius:999px;background:rgba(127,127,127,.18);opacity:.75}
.zenit-sport-card .swap:hover{opacity:1;background:#6d5dfc;color:#fff}
.zenit-sports-options>p{margin:6px 0 2px;font-size:12px}
.zenit-sport-card strong{font-size:14px;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.zenit-sport-card small{font-size:12px;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.zenit-sports-modal{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}
.zenit-sports-dialog{background:#1b1d26;color:#eee;border-radius:14px;padding:20px;width:min(520px,92vw);max-height:80vh;display:flex;flex-direction:column;gap:10px;font:14px system-ui,-apple-system,Segoe UI,sans-serif}
.zenit-sports-dialog h3{margin:0;font-size:17px}.zenit-sports-dialog p{margin:0;opacity:.75}
.zenit-sports-dialog input{padding:8px 10px;border-radius:8px;border:1px solid #444;background:#111;color:#eee;font:inherit}
.zenit-sports-options{overflow-y:auto;display:flex;flex-direction:column;gap:4px}
.zenit-sports-options button,.zenit-sports-actions button{text-align:left;padding:8px 10px;border-radius:8px;border:1px solid #333;background:#23262f;color:#eee;font:inherit;cursor:pointer}
.zenit-sports-options button:hover{border-color:#6d5dfc}
.zenit-sports-actions{display:flex;justify-content:flex-end;gap:8px}
.zenit-sports-toast{position:fixed;bottom:30px;left:50%;transform:translateX(-50%);z-index:10001;background:rgba(20,16,40,.92);color:#fff;padding:10px 20px;border-radius:999px;font:14px system-ui,sans-serif}`;

export function installSportsDesktop(appRef: ApplicationRef): void {
    // Mac/Windows, y el móvil o tablet Android (la app abre ahí esta misma interfaz).
    if (!isElectron() && !isAndroidPhone() && !isZenitIphone()) return;
    appInjector = appRef.injector;
    const router = appRef.injector.get(Router);
    mainRouter = router;
    // Los avisos (recordatorios) de momento solo existen en la tele y el ordenador.
    if (isElectron()) installFavoriteReminders();
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    const load = (force = false) =>
        loadAgenda(force)
            .then((a) => {
                agenda = a;
                agendaFailed = !a;
                render(router);
            })
            .catch(() => {
                agendaFailed = !agenda;
                render(router);
            });
    void load();
    setInterval(() => void load(), 10 * 60 * 1000);
    // La pantalla se vuelve a crear al entrar: se mira cada segundo si hay que ponerlo.
    setInterval(() => {
        const host = document.querySelector(HOST);
        const box = document.querySelector(`.${BOX}`);
        if (host && (!box || box.parentElement !== host)) render(router);
        else if (!host && box) box.remove();
    }, 1000);
    // Cada minuto, para que «En directo» esté al día.
    setInterval(() => render(router), 60_000);
    window.addEventListener('zenit-sports-changed', () => render(router));
    window.addEventListener('zenit-sports-remote', () => render(router));
}
