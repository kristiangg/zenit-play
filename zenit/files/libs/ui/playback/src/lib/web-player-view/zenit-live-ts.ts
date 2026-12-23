import {
    PlaybackDiagnosticCode,
    type PlaybackDiagnostic,
    type PlaybackDiagnosticCode as DiagnosticCode,
} from '@iptvnator/playback/util';
import { isZenitIphone } from '../web-video-support/zenit-iphone';
import type { ResolvedPortalPlayback } from '@iptvnator/shared/interfaces';

/** «No arranca» sin más detalle, o un fallo de red (Chromium no da el código HTTP). */
const NOT_STARTING: ReadonlySet<DiagnosticCode> = new Set<DiagnosticCode>([
    PlaybackDiagnosticCode.UnknownPlaybackError,
    PlaybackDiagnosticCode.UnsupportedContainer,
    PlaybackDiagnosticCode.NetworkError,
    PlaybackDiagnosticCode.BrowserAccessError,
]);

/**
 * Zenit Play: hay proveedores que dicen que dan los canales en HLS (.m3u8) y en
 * su lugar mandan el vídeo en TS, que Chromium no abre como HLS. Si un canal no
 * llega a arrancar en HLS se prueba una vez en .ts, que es como lo pide la tele.
 * El que arranca en HLS no pasa nunca por aquí.
 */
export function isZenitNotStarting(issue: PlaybackDiagnostic): boolean {
    return NOT_STARTING.has(issue.code);
}

/** El mismo canal Xtream en .ts (`/live/usuario/clave/id.m3u8`). */
export function zenitLiveTsUrl(
    source: ResolvedPortalPlayback | null
): string | undefined {
    if (source?.isLive !== true) return undefined;
    try {
        const url = new URL(source.streamUrl);
        if (!/\/live\/[^/]+\/[^/]+\/\d+\.m3u8$/i.test(url.pathname))
            return undefined;
        url.pathname = url.pathname.replace(/\.m3u8$/i, '.ts');
        return url.toString();
    } catch {
        return undefined;
    }
}

/** Móvil/tablet Android, iPhone y Mac/Windows (en la tele, la interfaz es otra). */
export function isZenitApp(): boolean {
    const app = globalThis as {
        TvShell?: { postMessage?: unknown };
        electron?: unknown;
    };
    return (
        typeof app.TvShell?.postMessage === 'function' ||
        !!app.electron ||
        isZenitIphone()
    );
}
