/**
 * Zenit Play: «Deportes hoy» en Inicio (tele).
 *
 * Agenda de hoy de todos los deportes con un selector de deporte. OK en un
 * evento pone el canal de tu lista que lo emite (apps/tv/src/zenit/zenit-sports-tv.ts).
 */
import { useEffect, useState } from 'preact/hooks';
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
    manageChannels(events: SportsEvent[]): Promise<void>;
    manageTeams(events: SportsEvent[]): Promise<void>;
    favoritesFirst(events: SportsEvent[]): SportsEvent[];
    isFavorite(e: SportsEvent): boolean;
    readSportFilter(): string;
    writeSportFilter(name: string): void;
    hidden(): boolean;
    warm(): void;
}

const api = () =>
    (window as unknown as { __zenitSports?: SportsApi }).__zenitSports;
const REFRESH = 10 * 60 * 1000;

export function ZenitSports() {
    const sports = api();
    const [agenda, setAgenda] = useState<Agenda | null>(null);
    const [filter, setFilter] = useState(() => sports?.readSportFilter() ?? '');
    const [, tick] = useState(0);

    useEffect(() => {
        if (!sports || sports.hidden()) return;
        let alive = true;
        const load = () =>
            sports
                .load()
                .then((a) => alive && setAgenda(a))
                .catch(() => undefined);
        void load();
        sports.warm();
        // Cada minuto se repinta («En directo») y cada 10 se pide de nuevo.
        const minute = window.setInterval(() => tick((n) => n + 1), 60_000);
        const again = window.setInterval(load, REFRESH);
        // Al cambiar «Mis equipos» (aquí o en otro aparato) se reordena.
        const redraw = () => tick((n) => n + 1);
        window.addEventListener('zenit-sports-changed', redraw);
        window.addEventListener('zenit-sports-remote', redraw);
        return () => {
            alive = false;
            clearInterval(minute);
            clearInterval(again);
            window.removeEventListener('zenit-sports-changed', redraw);
            window.removeEventListener('zenit-sports-remote', redraw);
        };
    }, []);

    if (!sports || sports.hidden() || !agenda) return null;
    const pending = sports.upcoming(agenda.events);
    if (!pending.length) return null;
    const names = new Set(pending.map((e) => e.deporte));
    const active = filter && names.has(filter) ? filter : '';
    const shown = sports.favoritesFirst(
        active ? pending.filter((e) => e.deporte === active) : pending
    );
    const chips = agenda.sports.filter((s) => names.has(s.name));
    const choose = (name: string) => {
        setFilter(name);
        sports.writeSportFilter(name);
    };

    return (
        <section
            data-rail="zenit-sports"
            class="zenit-sports"
            aria-label="Deportes hoy"
        >
            <h2>Deportes hoy{agenda.stale ? ' · sin actualizar' : ''}</h2>
            <HorizontalRail label="Elegir deporte">
                <div class="rail zenit-sports-chips" data-tv-horizontal>
                    <button
                        class="zenit-sport-chip"
                        aria-pressed={!active}
                        data-focus='["home","zenit-sports-chip",""]'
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
                                'home',
                                'zenit-sports-chip',
                                s.name,
                            ])}
                            onClick={() => choose(s.name)}
                        >
                            {s.emoji} {s.name}
                        </button>
                    ))}
                    <button
                        class="zenit-sport-chip zenit-sport-chip-tools"
                        data-focus='["home","zenit-sports-chip","teams"]'
                        onClick={() => void sports.manageTeams(pending)}
                    >
                        ⭐ Mis equipos
                    </button>
                    <button
                        class="zenit-sport-chip zenit-sport-chip-tools"
                        data-focus='["home","zenit-sports-chip","channels"]'
                        onClick={() => void sports.manageChannels(pending)}
                    >
                        📺 Canales
                    </button>
                </div>
            </HorizontalRail>
            <HorizontalRail label="Deportes hoy">
                <div class="rail" data-tv-horizontal>
                    {shown.slice(0, 60).map((e) => (
                        <button
                            key={e.id}
                            class={`channel-card zenit-sport-card${sports.isLive(e) ? ' is-live' : ''}${sports.isFavorite(e) ? ' is-fav' : ''}`}
                            data-focus={JSON.stringify([
                                'home',
                                'zenit-sports',
                                e.id,
                            ])}
                            onClick={() => void sports.openEvent(e)}
                        >
                            <span class="zenit-sport-when">
                                {sports.isFavorite(e) ? '⭐ ' : ''}
                                {e.emoji} {sports.whenText(e)}
                            </span>
                            <strong>{e.titulo}</strong>
                            {e.competicion ? (
                                <small>{e.competicion}</small>
                            ) : null}
                            <small class="zenit-sport-channels">
                                📺 {e.canales.join(' · ')}
                            </small>
                        </button>
                    ))}
                </div>
            </HorizontalRail>
        </section>
    );
}
