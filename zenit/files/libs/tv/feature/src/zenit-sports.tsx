/**
 * Zenit Play: pantalla «Deportes hoy» (menú lateral de la tele).
 *
 * Agenda de hoy de todos los deportes con un selector de deporte y las tarjetas
 * en cuadrícula. OK en un evento pone el canal de tu lista que lo emite
 * (apps/tv/src/zenit/zenit-sports-tv.ts).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { HorizontalRail } from '@iptvnator/tv/ui';

interface SportsEvent {
    id: string;
    hora: string;
    start: number | null;
    deporte: string;
    emoji: string;
    titulo: string;
    competicion: string;
    canales: string[];
}
interface Agenda {
    at?: number;
    sports: { name: string; emoji: string; count: number }[];
    events: SportsEvent[];
    stale?: boolean;
}
interface SportsApi {
    load(force?: boolean): Promise<Agenda | null>;
    upcoming(events: SportsEvent[]): SportsEvent[];
    whenText(e: SportsEvent): string;
    isLive(e: SportsEvent): boolean;
    openEvent(e: SportsEvent): Promise<void>;
    /** Mantener OK: elegir otro de sus canales (y recordarlo). */
    chooseEventChannel(e: SportsEvent): Promise<void>;
    manageChannels(events: SportsEvent[]): Promise<void>;
    manageTeams(events: SportsEvent[]): Promise<void>;
    favoritesFirst(events: SportsEvent[]): SportsEvent[];
    isFavorite(e: SportsEvent): boolean;
    readSportFilter(): string;
    writeSportFilter(name: string): void;
    hidden(): boolean;
    warm(): void;
    /** Canales del evento, el preferido primero (DAZN/Movistar antes que «Bar»). */
    channelsText(e: SportsEvent): string;
}

const api = () =>
    (window as unknown as { __zenitSports?: SportsApi }).__zenitSports;
const REFRESH = 10 * 60 * 1000;

export function ZenitSports() {
    const sports = api();
    const [agenda, setAgenda] = useState<Agenda | null>(null);
    const [filter, setFilter] = useState(() => sports?.readSportFilter() ?? '');
    const [, tick] = useState(0);
    const [failed, setFailed] = useState(false);
    const shownRef = useRef<SportsEvent[]>([]);

    useEffect(() => {
        if (!sports || sports.hidden()) return;
        let alive = true;
        const load = () =>
            sports
                .load()
                .then((a) => {
                    if (!alive) return;
                    setAgenda(a);
                    setFailed(!a);
                })
                .catch(() => alive && setFailed(true));
        void load();
        sports.warm();
        // Cada minuto se repinta («En directo») y cada 10 se pide de nuevo.
        const minute = window.setInterval(() => tick((n) => n + 1), 60_000);
        const again = window.setInterval(load, REFRESH);
        // Al cambiar «Mis equipos» (aquí o en otro aparato) se reordena.
        const redraw = () => tick((n) => n + 1);
        // Mantener OK en un evento (zenit-remote.ts): elegir otro canal.
        const long = (ev: Event) => {
            const focus = String((ev as CustomEvent).detail ?? '');
            const hit = shownRef.current.find(
                (e) =>
                    JSON.stringify(['sports', 'event', e.id]) === focus
            );
            if (hit) void sports.chooseEventChannel(hit);
        };
        window.addEventListener('zenit-sport-long', long);
        window.addEventListener('zenit-sports-changed', redraw);
        window.addEventListener('zenit-sports-remote', redraw);
        return () => {
            alive = false;
            clearInterval(minute);
            clearInterval(again);
            window.removeEventListener('zenit-sport-long', long);
            window.removeEventListener('zenit-sports-changed', redraw);
            window.removeEventListener('zenit-sports-remote', redraw);
        };
    }, []);

    if (!sports || sports.hidden())
        return (
            <p class="zenit-sports-empty">
                Deportes hoy no está disponible en el modo peques.
            </p>
        );
    if (!agenda)
        return (
            <p class="zenit-sports-empty">
                {failed
                    ? 'Ahora mismo no se puede leer la agenda. Vuelve a probar en un rato.'
                    : 'Cargando la agenda de hoy…'}
            </p>
        );
    const pending = sports.upcoming(agenda.events);
    if (!pending.length)
        return (
            <p class="zenit-sports-empty">
                Hoy ya no quedan más deportes en la agenda.
            </p>
        );
    const names = new Set(pending.map((e) => e.deporte));
    const active = filter && names.has(filter) ? filter : '';
    const shown = sports.favoritesFirst(
        active ? pending.filter((e) => e.deporte === active) : pending
    );
    const chips = agenda.sports.filter((s) => names.has(s.name));
    shownRef.current = shown;
    const choose = (name: string) => {
        setFilter(name);
        sports.writeSportFilter(name);
    };

    return (
        <section
            class="zenit-sports zenit-sports-page"
            aria-label="Deportes hoy"
        >
            {agenda.stale ? (
                <p class="zenit-sports-empty">
                    Sin actualizar: se enseña la última agenda de hoy.
                </p>
            ) : null}
            <HorizontalRail label="Elegir deporte">
                <div class="rail zenit-sports-chips" data-tv-horizontal>
                    <button
                        class="zenit-sport-chip"
                        aria-pressed={!active}
                        data-focus='["sports","chip",""]'
                        onClick={() => choose('')}
                    >
                        Todos ({pending.length})
                    </button>
                    {chips.map((s) => (
                        <button
                            key={s.name}
                            class="zenit-sport-chip"
                            aria-pressed={active === s.name}
                            data-focus={JSON.stringify([
                                'sports',
                                'chip',
                                s.name,
                            ])}
                            onClick={() => choose(s.name)}
                        >
                            {s.emoji} {s.name}
                        </button>
                    ))}
                    <button
                        class="zenit-sport-chip zenit-sport-chip-tools"
                        data-focus='["sports","chip","teams"]'
                        onClick={() => void sports.manageTeams(pending)}
                    >
                        ⭐ Mis equipos
                    </button>
                    <button
                        class="zenit-sport-chip zenit-sport-chip-tools"
                        data-focus='["sports","chip","channels"]'
                        onClick={() => void sports.manageChannels(pending)}
                    >
                        📺 Canales
                    </button>
                </div>
            </HorizontalRail>
            <p class="zenit-sports-hint">
                Mantén pulsado OK en un partido para elegir otro de sus canales.
            </p>
            <div class="zenit-sports-grid">
                {shown.slice(0, 120).map((e) => (
                    <button
                        key={e.id}
                        class={`channel-card zenit-sport-card${sports.isLive(e) ? ' is-live' : ''}${sports.isFavorite(e) ? ' is-fav' : ''}`}
                        data-focus={JSON.stringify(['sports', 'event', e.id])}
                        onClick={() => void sports.openEvent(e)}
                    >
                        <span class="zenit-sport-when">
                            {sports.isFavorite(e) ? '⭐ ' : ''}
                            {e.emoji} {sports.whenText(e)}
                        </span>
                        <strong>{e.titulo}</strong>
                        {e.competicion ? <small>{e.competicion}</small> : null}
                        <small class="zenit-sport-channels">
                            📺 {sports.channelsText(e)}
                        </small>
                    </button>
                ))}
            </div>
        </section>
    );
}
