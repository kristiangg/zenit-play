/**
 * Zenit Play en teles Samsung (Tizen) y LG (webOS): la misma interfaz que en
 * Android TV, pero sin la app de Android detrás. El vídeo lo pone el
 * reproductor de la propia tele (<video>), y no hay descargas, grabaciones ni
 * VLC. Al proveedor se le pregunta desde la tele: Samsung directamente y LG a
 * través del servicio que va dentro de su app (apps/tv-webos-service).
 */
import { createProviderGateway } from '@iptvnator/tv/data-access';
import type { ProviderGateway } from '@iptvnator/tv/data-access';
import { detectTvPlatform } from '@iptvnator/tv/util';
import type { Source } from '@iptvnator/tv/util';
import { isAndroidShell } from './android-shell';
import { installSubtle } from './zenit-subtle';

export function isWebTv(): boolean {
    if (isAndroidShell()) return false;
    const hasTizen = !!(window as unknown as { tizen?: unknown }).tizen;
    return detectTvPlatform(navigator.userAgent, hasTizen) !== 'browser';
}

let gateway: ProviderGateway | undefined;

/** Una pregunta a la API Xtream del proveedor, desde la propia tele. */
export function providerRequest(
    account: Pick<Source, 'url' | 'username' | 'password'>,
    params: Record<string, string>,
    signal: AbortSignal = new AbortController().signal
): Promise<unknown> {
    gateway ??= createProviderGateway({ backend: '', backendToken: '' });
    const source: Source = { id: 'zenit', name: '', provider: 'xtream', ...account };
    return gateway.request(
        source,
        'xtream',
        { username: account.username ?? '', password: account.password ?? '', ...params },
        signal
    );
}

/** Las teles de antes de 2022 no separan los elementos con «gap» en filas flex. */
function lacksFlexGap(): boolean {
    const box = document.createElement('div');
    box.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute';
    box.append(document.createElement('div'), document.createElement('div'));
    document.body.append(box);
    const missing = box.scrollHeight !== 1;
    box.remove();
    return missing;
}

/**
 * El navegador de algunas Samsung va en inglés aunque la tele esté en español
 * y la guía salía «2:00 PM»: sin idioma pedido, horas y fechas en español.
 */
function spanishDates(): void {
    const proto = Date.prototype;
    (['toLocaleTimeString', 'toLocaleDateString', 'toLocaleString'] as const).forEach((name) => {
        const original = proto[name];
        proto[name] = function (this: Date, locale?: unknown, options?: Intl.DateTimeFormatOptions) {
            const asked = Array.isArray(locale) ? locale.length > 0 : !!locale;
            return original.call(this, asked ? (locale as string) : 'es-ES', options);
        };
    });
}

export function installWebTv(): void {
    installSubtle();
    spanishDates();
    document.documentElement.classList.add('zenit-webtv');
    if (lacksFlexGap()) document.documentElement.classList.add('zenit-nogap');
}
