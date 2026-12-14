/**
 * Zenit Play: qué app es esta ("androidtv/14", "mac-arm64/14"…). Va como
 * ?app= en las llamadas al panel para que el panel enseñe en qué aparatos y
 * con qué versión entra cada usuario. Nada más: ni nombre del aparato ni nada
 * personal.
 */
import { ZENIT_ARCH, ZENIT_BUILD } from './zenit-build';
import { isZenitWebApp } from './zenit-web';

export function zenitAppId(): string {
    const ua = navigator.userAgent;
    // App web (iPhone, iPad u otro navegador).
    if (isZenitWebApp()) {
        const ipad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
        return `${/iPhone|iPod/i.test(ua) ? 'iphone' : ipad ? 'ipad' : 'web'}/${ZENIT_BUILD}`;
    }
    const platform = /Android/i.test(ua)
        ? /AFT/i.test(ua)
            ? 'firetv'
            : 'androidtv'
        : /Windows/i.test(ua)
          ? 'windows'
          : `mac-${ZENIT_ARCH === 'x64' ? 'x64' : 'arm64'}`;
    return `${platform}/${ZENIT_BUILD}`;
}

/** Añade ?app= a una dirección del panel. */
export function withAppId(url: string): string {
    return `${url}${url.includes('?') ? '&' : '?'}app=${encodeURIComponent(zenitAppId())}`;
}
