/**
 * Zenit Play (tele): «Deportes hoy» en Inicio.
 *
 * La interfaz (libs/tv/feature/src/zenit-sports.tsx) pinta la agenda y llama
 * aquí con window.__zenitSports para abrir un evento: se busca su canal en la
 * lista del aparato y se pone; si no se encuentra, se elige a mano una vez.
 */
import type { Media } from '@iptvnator/tv/util';
import {
    agendaChannelNames,
    agendaNameFor,
    bestChannel,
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
    type SportsEvent,
} from '../../../web/src/zenit-sports';
import { choose, kidsOn, promptText } from './zenit-org';

interface Channel {
    key: string;
    title: string;
    media: Media;
}

const tv = () =>
    (
        window as unknown as {
            __zenitTv?: {
                liveChannels?: () => Promise<Media[]>;
                open?: (item: Media) => void;
            };
        }
    ).__zenitTv;

const LIST_FRESH = 30 * 60 * 1000;
let cached: { at: number; list: Channel[] } | null = null;

/** Todos los canales de la lista (sin los ocultos), guardados 30 minutos. */
async function channels(): Promise<Channel[]> {
    if (cached && Date.now() - cached.at < LIST_FRESH) return cached.list;
    const media = (await tv()?.liveChannels?.()) ?? [];
    const list = media.map((m) => ({
        key: `live:${m.providerId}`,
        title: m.title,
        media: m,
    }));
    if (list.length) cached = { at: Date.now(), list };
    return list;
}

function toast(text: string): void {
    const el = document.createElement('div');
    el.className = 'zenit-sports-toast';
    el.setAttribute('role', 'status');
    el.textContent = text;
    document.body.append(el);
    setTimeout(() => el.remove(), 4000);
}

/** Elegir a mano el canal de la lista para un nombre de la agenda. */
async function pickChannel(
    agendaName: string,
    list: Channel[]
): Promise<Channel | null> {
    let options = similarChannels(agendaName, list, 25);
    for (;;) {
        const current = choiceFor(agendaName);
        const labels = [
            ...options.map(
                (c) => `${current?.key === c.key ? '✓ ' : ''}${c.title}`
            ),
            '🔍 Buscar otro canal…',
            ...(current ? ['↺ Volver a buscarlo solo'] : []),
        ];
        const intro = options.length
            ? `¿Qué canal de tu lista es «${agendaName}»? Se guarda para la próxima vez.`
            : `No encuentro «${agendaName}» en tu lista. Búscalo por su nombre.`;
        const i = await choose(`Canal para «${agendaName}»`, labels, intro);
        if (i < 0) return null;
        if (i < options.length) {
            saveChoice(agendaName, options[i]);
            return options[i];
        }
        if (i === options.length) {
            const text = (await promptText('Buscar canal', ''))
                ?.trim()
                .toLowerCase();
            if (!text) continue;
            const found = list
                .filter((c) => c.title.toLowerCase().includes(text))
                .slice(0, 40);
            if (!found.length) toast(`No hay canales con «${text}»`);
            else options = found;
            continue;
        }
        saveChoice(agendaName, null);
        return bestChannel(agendaName, list) ?? null;
    }
}

/** OK en un evento: a su canal. */
async function openEvent(event: SportsEvent): Promise<void> {
    const list = await channels();
    if (!list.length) {
        toast(
            'Todavía se está cargando tu lista de canales. Prueba en un momento.'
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
            `No encuentro «${missing}» en tu lista: pongo ${channel.title}. Mantén OK en el partido para elegir otro.`
        );
    tv()?.open?.(channel.media);
}

/**
 * Mantener OK en un evento: los canales que lo echan (con las versiones de tu
 * lista) para elegir otro. El elegido se pone y se recuerda en la cuenta.
 */
async function chooseEventChannel(event: SportsEvent): Promise<void> {
    const list = await channels();
    if (!list.length) {
        toast(
            'Todavía se está cargando tu lista de canales. Prueba en un momento.'
        );
        return;
    }
    let options = eventChannelOptions(event, list);
    const go = (agendaChannel: string, channel: Channel) => {
        preferChannel(agendaChannel, channel);
        toast(`Recordado: la próxima vez irá a ${channel.title}`);
        tv()?.open?.(channel.media);
    };
    for (;;) {
        const labels = [
            ...options.map(
                (o) =>
                    `${o.current ? '✓ ' : ''}${o.channel.title}  ·  ${o.agendaChannel}`
            ),
            '🔍 Buscar otro canal…',
        ];
        const i = await choose(
            '¿Por qué canal lo quieres ver?',
            labels,
            options.length
                ? `${event.titulo}. ✓ = el que se pone con OK. El que elijas se recuerda para la próxima vez.`
                : `No encuentro ninguno de sus canales en tu lista. Búscalo por su nombre.`
        );
        if (i < 0) return;
        if (i < options.length) return go(options[i].agendaChannel, options[i].channel);
        const text = (await promptText('Buscar canal', ''))?.trim().toLowerCase();
        if (!text) continue;
        const found = list
            .filter((c) => c.title.toLowerCase().includes(text))
            .slice(0, 40);
        if (!found.length) {
            toast(`No hay canales con «${text}»`);
            continue;
        }
        options = found.map((channel) => ({
            agendaChannel: agendaNameFor(event, channel),
            channel,
            current: false,
        }));
    }
}

/** «Canales de la agenda»: revisar y cambiar a qué canal va cada nombre. */
async function manageChannels(events: SportsEvent[]): Promise<void> {
    const list = await channels();
    if (!list.length) {
        toast(
            'Todavía se está cargando tu lista de canales. Prueba en un momento.'
        );
        return;
    }
    const names = agendaChannelNames(events);
    for (;;) {
        const labels = names.map((name) => {
            const chosen = choiceFor(name);
            const hit = chosen
                ? list.find((c) => c.key === chosen.key)
                : bestChannel(name, list);
            return `${name}  →  ${hit ? hit.title : '(sin encontrar)'}${chosen ? '  ✓' : ''}`;
        });
        const i = await choose(
            'Canales de la agenda',
            labels,
            'Elige uno para cambiar a qué canal de tu lista lleva. ✓ = elegido a mano.'
        );
        if (i < 0) return;
        await pickChannel(names[i], list);
    }
}

/** Poner un canal por su clave ("live:<id>") o, si no, por su nombre exacto. */
export async function openChannel(
    key: string | undefined,
    title: string
): Promise<boolean> {
    const list = await channels();
    const want = title.trim().toLowerCase();
    const hit =
        (key && list.find((c) => c.key === key)) ||
        list.find((c) => c.title.trim().toLowerCase() === want);
    if (!hit) {
        toast(`No encuentro «${title}» en tu lista.`);
        return false;
    }
    tv()?.open?.(hit.media);
    return true;
}

/** «⭐ Mis equipos»: sus partidos salen los primeros y avisan antes de empezar. */
async function manageTeams(events: SportsEvent[]): Promise<void> {
    const known = loadKnownTeams();
    const add = (team: string) => {
        saveTeams([...readTeams(), team]);
        toast(`⭐ ${team} añadido`);
    };
    for (;;) {
        const teams = readTeams();
        const labels = [
            '➕ Elegir de los que juegan hoy…',
            '🔍 Buscar un equipo (aunque hoy no juegue)…',
            favoriteAlerts()
                ? '🔔 Avisarme de sus partidos: Sí (pulsa para quitar)'
                : '🔕 Avisarme de sus partidos: No (pulsa para poner)',
            ...teams.map((t) => `✖ Quitar ${t}`),
        ];
        const i = await choose(
            '⭐ Mis equipos',
            labels,
            teams.length
                ? `Sus partidos salen los primeros en Deportes hoy${favoriteAlerts() ? ' y te aviso antes de que empiecen' : ''}, en todos tus aparatos.`
                : 'Elige tus equipos: sus partidos saldrán los primeros y te avisaré antes de que empiecen.'
        );
        if (i < 0) return;
        if (i === 0) {
            const today = teamsToday(events).filter((t) => !teams.includes(t));
            if (!today.length) {
                toast(
                    'Hoy no hay partidos de equipos en la agenda. Búscalo por su nombre.'
                );
                continue;
            }
            const j = await choose(
                'Equipos que juegan hoy',
                today,
                'Elige uno para añadirlo a Mis equipos.'
            );
            if (j >= 0) add(today[j]);
            continue;
        }
        if (i === 1) {
            const text = (
                await promptText('Buscar equipo (por ejemplo, Betis)', '')
            )?.trim();
            if (!text) continue;
            const hits = searchTeams(text, await known, events).filter(
                (t) => !teams.includes(t.name)
            );
            const exact = hits.some(
                (t) => t.name.toLowerCase() === text.toLowerCase()
            );
            const options = [
                ...hits.map((t) =>
                    t.sport ? `${t.name}  ·  ${t.sport}` : t.name
                ),
                ...(exact ? [] : [`➕ Añadir «${text}» tal cual`]),
            ];
            const j = await choose(
                `Equipos con «${text}»`,
                options,
                hits.length
                    ? 'Elige el tuyo. Salen los que han aparecido alguna vez en la agenda.'
                    : 'No ha salido ninguno con ese nombre en la agenda. Puedes añadirlo tal cual.'
            );
            if (j < 0) continue;
            add(j < hits.length ? hits[j].name : text);
            continue;
        }
        if (i === 2) {
            const on = !favoriteAlerts();
            setFavoriteAlerts(on);
            toast(
                on
                    ? '🔔 Te avisaré antes de los partidos de tus equipos'
                    : '🔕 Ya no te avisaré de los partidos de tus equipos'
            );
            continue;
        }
        const team = teams[i - 3];
        saveTeams(teams.filter((t) => t !== team));
        toast(`${team} quitado de Mis equipos`);
    }
}

export function installSportsTv(): void {
    installFavoriteReminders();
    (window as unknown as { __zenitSports?: unknown }).__zenitSports = {
        load: loadAgenda,
        upcoming,
        whenText,
        isLive,
        openEvent,
        chooseEventChannel,
        manageChannels,
        manageTeams,
        favoritesFirst,
        isFavorite: (e: SportsEvent) => !!favoriteOf(e),
        readSportFilter,
        writeSportFilter,
        hidden: () => kidsOn(),
        channelsText: (e: SportsEvent) => preferredChannels(e).join(' · '),
        // Se cargan los canales por detrás para que el primer OK sea rápido.
        warm: () => void channels().catch(() => undefined),
    };
}
