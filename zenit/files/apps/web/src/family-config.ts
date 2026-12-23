import { isZenitIphone } from './zenit-iphone';

/**
 * Servidor del panel familiar (Cloudflare Worker).
 * La versión web lo usa en su propia dirección; las apps instaladas (Mac,
 * Android TV, Fire TV) no viven en esa dirección y lo llaman por la URL completa.
 * Si cambias el subdominio del Worker, cambia esta línea y vuelve a compilar.
 */
export const FAMILY_SERVER_URL = 'https://zenit-play-app.pages.dev';

/** Nombre de la app que ve la familia. */
export const FAMILY_APP_NAME = 'Zenit Play';

export function isInstalledApp(): boolean {
    if (typeof window === 'undefined') return false;
    const w = window as Window & { electron?: unknown };
    if (w.electron || location.protocol === 'file:') return true; // Mac (Electron), Samsung y LG
    // Samsung y LG, también abierta por http desde Media Station X.
    if (/Tizen|Web0S/i.test(navigator.userAgent)) return true;
    if (isZenitIphone()) return true;
    // Android TV / Fire TV: la app sirve la interfaz desde su servidor local.
    return (
        (location.hostname === '127.0.0.1' || location.hostname === 'localhost') &&
        location.port === '43330'
    );
}

/** Dirección de una ruta del panel, p. ej. familyApi('api/login'). */
export function familyApi(path: string): string {
    if (!isInstalledApp()) return path;
    return `${FAMILY_SERVER_URL.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}
