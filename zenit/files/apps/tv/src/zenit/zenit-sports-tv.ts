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
    bestChannel,
    channelForEvent,
    choiceFor,
    isLive,
    loadAgenda,
    readSportFilter,
    saveChoice,
    similarChannels,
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
    (window as unknown as {
        __zenitTv?: {
            liveChannels?: () => Promise<Media[]>;
            open?: (item: Media) => void;
        };
    }).__zenitTv;

const LIST_FRESH = 30 * 60 * 1000;
let cached: { at: number; list: Channel[] } | null = null;

/** Todos los canales de la lista (sin los ocultos), guardados 30 minutos. */
async function channels(): Promise<Channel[]> {
    if (cached && Date.now() - cached.at < LIST_FRESH) return cached.list;
    const media = (await tv()?.liveChannels?.()) ?? [];
    const list = media.map((m) => ({ key: `live:${m.providerId}`, title: m.title, media: m }));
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
async function pickChannel(agendaName: string, list: Channel[]): Promise<Channel | null> {
    let options = similarChannels(agendaName, list, 25);
    for (;;) {
        const current = choiceFor(agendaName);
        const labels = [
            ...options.map((c) => `${current?.key === c.key ? '✓ ' : ''}${c.title}`),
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
            const text = (await promptText('Buscar canal', ''))?.trim().toLowerCase();
            if (!text) continue;
            const found = list.filter((c) => c.title.toLowerCase().includes(text)).slice(0, 40);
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
        toast('Todavía se está cargando tu lista de canales. Prueba en un momento.');
        return;
    }
    const found = channelForEvent(event, list);
    const channel = found?.channel ?? (await pickChannel(event.canales[0] ?? event.titulo, list));
    if (!channel) return;
    tv()?.open?.(channel.media);
}

/** «Canales de la agenda»: revisar y cambiar a qué canal va cada nombre. */
async function manageChannels(events: SportsEvent[]): Promise<void> {
    const list = await channels();
    if (!list.length) {
        toast('Todavía se está cargando tu lista de canales. Prueba en un momento.');
        return;
    }
    const names = agendaChannelNames(events);
    for (;;) {
        const labels = names.map((name) => {
            const chosen = choiceFor(name);
            const hit = chosen ? list.find((c) => c.key === chosen.key) : bestChannel(name, list);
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

export function installSportsTv(): void {
    (window as unknown as { __zenitSports?: unknown }).__zenitSports = {
        load: loadAgenda,
        upcoming,
        whenText,
        isLive,
        openEvent,
        manageChannels,
        readSportFilter,
        writeSportFilter,
        hidden: () => kidsOn(),
        // Se cargan los canales por detrás para que el primer OK sea rápido.
        warm: () => void channels().catch(() => undefined),
    };
}
