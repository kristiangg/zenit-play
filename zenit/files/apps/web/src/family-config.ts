/**
 * Servidor del panel familiar (Cloudflare Worker).
 * La versión web lo usa en su propia dirección; las apps instaladas (Mac,
 * Android TV, Fire TV) no viven en esa dirección y lo llaman por la URL completa.
 * Si cambias el subdominio del Worker, cambia esta línea y vuelve a compilar.
 */
import { isZenitWebApp } from './zenit-web';

export const FAMILY_SERVER_URL = 'https://zenit-play-app.pages.dev';

/** Nombre de la app que ve la familia. */
export const FAMILY_APP_NAME = 'Zenit Play';

export function isInstalledApp(): boolean {
    if (typeof window === 'undefined') return false;
    // App web del iPhone (/app/ del panel): se comporta como una app instalada
    // (lleva la clave y habla con el proveedor a través del puente, zenit-web.ts).
    if (isZenitWebApp()) return true;
    const w = window as Window & { electron?: unknown };
    if (w.electron || location.protocol === 'file:') return true; // Mac (Electron)
    // Android TV / Fire TV: la app sirve la interfaz desde su servidor local.
    return (
        (location.hostname === '127.0.0.1' || location.hostname === 'localhost') &&
        location.port === '43330'
    );
}

/** Dirección de una ruta del panel, p. ej. familyApi('api/login'). */
export function familyApi(path: string): string {
    if (!isInstalledApp()) return path;
    // App web servida por el propio panel: su misma dirección.
    if (isZenitWebApp() && location.pathname.startsWith('/app'))
        return `${location.origin}/${path.replace(/^\/+/, '')}`;
    return `${FAMILY_SERVER_URL.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}
