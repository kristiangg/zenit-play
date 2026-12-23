/**
 * Zenit Play: qué app es esta ("androidtv/14", "mac-arm64/14"…). Va como
 * ?app= en las llamadas al panel para que el panel enseñe en qué aparatos y
 * con qué versión entra cada usuario. Nada más: ni nombre del aparato ni nada
 * personal.
 */
import { isZenitIphone } from './zenit-iphone';
import { ZENIT_ARCH, ZENIT_BUILD } from './zenit-build';

export function zenitAppId(): string {
    const ua = navigator.userAgent;
    const platform = isZenitIphone()
        ? // El iPad se presenta como un Mac.
          /iPhone|iPod/i.test(ua)
            ? 'iphone'
            : 'ipad'
        : /Android/i.test(ua)
        ? /AFT/i.test(ua)
            ? 'firetv'
            : 'androidtv'
        : /Tizen/i.test(ua)
          ? 'samsung'
        : /Web0S|webOS/i.test(ua)
          ? 'lg'
        : /Windows/i.test(ua)
          ? 'windows'
          : `mac-${ZENIT_ARCH === 'x64' ? 'x64' : 'arm64'}`;
    return `${platform}/${ZENIT_BUILD}`;
}

/** Añade ?app= a una dirección del panel. */
export function withAppId(url: string): string {
    return `${url}${url.includes('?') ? '&' : '?'}app=${encodeURIComponent(zenitAppId())}`;
}
