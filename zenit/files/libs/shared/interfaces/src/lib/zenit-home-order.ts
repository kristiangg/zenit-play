/** Preferencias de las filas de Inicio, por perfil en este dispositivo. */
export const HOME_RAIL_LABELS = {
    continue: 'Seguir viendo',
    'recent-channels': 'Canales recientes',
    recommended: 'Recomendaciones para ti',
    trending: 'Tendencias de la semana',
    'new-episodes': 'Nuevos capítulos en tus series',
    'favorite-channels': 'Canales favoritos',
    'saved-movies': 'Películas guardadas',
    'saved-series': 'Series guardadas',
    'saved-vod': 'Películas y series guardadas',
    'catalog-movies': 'Películas recién añadidas',
    'catalog-series': 'Series con novedades',
    'catalog-live': 'En la tele',
    'recently-added': 'Añadidos recientemente',
} as const;

export type HomeRail = keyof typeof HOME_RAIL_LABELS;
export const HOME_RAILS_CHANGED = 'zenit-home-rails-changed';
const defaults = Object.keys(HOME_RAIL_LABELS) as HomeRail[];
const onlyTV: HomeRail[] = ['new-episodes', 'saved-movies', 'saved-series', 'catalog-movies', 'catalog-series', 'catalog-live'];
const onlyWeb: HomeRail[] = ['saved-vod', 'recently-added'];

export function defaultHomeRails(surface: 'tv' | 'web'): HomeRail[] {
    const other = surface === 'tv' ? onlyWeb : onlyTV;
    return defaults.filter((id) => !other.includes(id));
}

export function normalizeHomeRails(value: unknown, fallback: readonly HomeRail[]): HomeRail[] {
    const entries = Array.isArray(value) ? value : [];
    return Array.from(new Set<HomeRail>([
        ...entries.filter((id): id is HomeRail => fallback.includes(id)),
        ...fallback,
    ]));
}

function storageKey(surface: 'tv' | 'web'): string {
    const user = localStorage.getItem('family.user') ?? '';
    const profile = localStorage.getItem(`zenit.profile:${user}`) ?? '';
    return `zenit.home-order:${JSON.stringify([surface, user, profile])}`;
}

export function readHomeRails(surface: 'tv' | 'web'): HomeRail[] {
    const fallback = defaultHomeRails(surface);
    try {
        return normalizeHomeRails(JSON.parse(localStorage.getItem(storageKey(surface)) ?? 'null'), fallback);
    } catch {
        return fallback;
    }
}

function saveHomePreference(
    surface: 'tv' | 'web',
    rails: readonly HomeRail[],
    suffix = ''
): boolean {
    try {
        localStorage.setItem(storageKey(surface) + suffix, JSON.stringify(rails));
    } catch {
        return false;
    }
    window.dispatchEvent(new Event(HOME_RAILS_CHANGED));
    return true;
}

export function saveHomeRails(surface: 'tv' | 'web', order: readonly HomeRail[]): boolean {
    return saveHomePreference(surface, order);
}

/** Solo se guardan las filas ocultas. Un perfil sin preferencias las ve todas. */
export function readHiddenTvHomeRails(): Set<HomeRail> {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(storageKey('tv') + ':hidden') ?? 'null');
        const available = defaultHomeRails('tv');
        const hidden = Array.isArray(value)
            ? value.filter((id): id is HomeRail => available.includes(id))
            : [];
        return new Set(hidden);
    } catch {
        return new Set();
    }
}

export function toggleTvHomeRail(id: HomeRail): boolean {
    const hidden = readHiddenTvHomeRails();
    if (!hidden.delete(id)) hidden.add(id);
    return saveHomePreference('tv', [...hidden], ':hidden');
}

export function moveHomeRail(order: readonly HomeRail[], id: HomeRail, by: -1 | 1): HomeRail[] {
    const index = order.indexOf(id);
    const next = index + by;
    const result = [...order];
    if (index >= 0 && next >= 0 && next < result.length) {
        [result[index], result[next]] = [result[next], result[index]];
    }
    return result;
}
