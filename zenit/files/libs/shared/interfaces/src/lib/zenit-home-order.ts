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

interface HomeRailStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

// El módulo también se compila en el servidor de escritorio, sin tipos DOM.
interface HomeRailBrowser {
    localStorage: HomeRailStorage;
    Event: new (type: string) => unknown;
    dispatchEvent(event: unknown): void;
}

function homeRailBrowser(): HomeRailBrowser | undefined {
    return (globalThis as { window?: HomeRailBrowser }).window;
}

function storageKey(storage: HomeRailStorage, surface: 'tv' | 'web'): string {
    const user = storage.getItem('family.user') ?? '';
    const profile = storage.getItem(`zenit.profile:${user}`) ?? '';
    return `zenit.home-order:${JSON.stringify([surface, user, profile])}`;
}

function readHomePreference(surface: 'tv' | 'web', suffix = ''): unknown {
    const storage = homeRailBrowser()?.localStorage;
    if (!storage) return null;
    return JSON.parse(storage.getItem(storageKey(storage, surface) + suffix) ?? 'null');
}

export function readHomeRails(surface: 'tv' | 'web'): HomeRail[] {
    const fallback = defaultHomeRails(surface);
    try {
        return normalizeHomeRails(readHomePreference(surface), fallback);
    } catch {
        return fallback;
    }
}

function saveHomePreference(
    surface: 'tv' | 'web',
    rails: readonly HomeRail[],
    suffix = ''
): boolean {
    const browser = homeRailBrowser();
    if (!browser) return false;
    try {
        const storage = browser.localStorage;
        storage.setItem(storageKey(storage, surface) + suffix, JSON.stringify(rails));
    } catch {
        return false;
    }
    browser.dispatchEvent(new browser.Event(HOME_RAILS_CHANGED));
    return true;
}

export function saveHomeRails(surface: 'tv' | 'web', order: readonly HomeRail[]): boolean {
    return saveHomePreference(surface, order);
}

/** Solo se guardan las filas ocultas. Un perfil sin preferencias las ve todas. */
export function readHiddenTvHomeRails(): Set<HomeRail> {
    try {
        const value = readHomePreference('tv', ':hidden');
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
