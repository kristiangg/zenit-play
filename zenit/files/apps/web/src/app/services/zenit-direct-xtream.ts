/**
 * Zenit Play en el iPhone: no hay servidor en medio. Lo que en IPTVnator web pide
 * el servidor de apoyo (`apps/web-backend`), aquí lo pide el iPhone al proveedor
 * y contesta con la misma forma.
 */
import type { Injector } from '@angular/core';
import type { Playlist } from '@iptvnator/shared/interfaces';
import {
    buildXtreamGatewayRequest,
    xtreamGatewayReply,
} from '@iptvnator/shared/interfaces/provider-gateway';
import type { PwaXtreamRequest, PwaXtreamResponse } from './pwa-xtream-request';

const withTimeout = (ms: number, signal?: AbortSignal): AbortSignal => {
    const timeout = AbortSignal.timeout(ms);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
};

/** La lista entera pesa: con el móvil fuera de casa tarda más que una ficha. */
const LISTS = /^get_(live_streams|vod_streams|series)$/;

export async function zenitDirectXtream(
    payload: PwaXtreamRequest,
    signal?: AbortSignal
): Promise<PwaXtreamResponse> {
    const request = buildXtreamGatewayRequest(payload.url, payload.params);
    const url = new URL(request.url);
    for (const [key, value] of Object.entries(request.params ?? {}))
        url.searchParams.set(key, String(value));
    const ms = LISTS.test(payload.params['action'] ?? '')
        ? Math.max(request.timeoutMs, 120_000)
        : request.timeoutMs;
    try {
        const response = await fetch(url, {
            signal: withTimeout(ms, signal),
            cache: 'no-store',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
        });
        if (!response.ok) {
            if (payload.connectionTest)
                return failure({
                    kind: 'http',
                    httpStatus: response.status,
                    canTryHttp: false,
                });
            return {
                message: response.statusText || 'Bad Gateway',
                status: response.status,
            } as PwaXtreamResponse;
        }
        const text = await response.text();
        return xtreamGatewayReply(payload.params, parse(text));
    } catch (error) {
        signal?.throwIfAborted();
        if (payload.connectionTest)
            return failure({ kind: 'connection', canTryHttp: false });
        const timedOut = (error as Error)?.name === 'TimeoutError';
        return {
            message: timedOut ? 'Bad Gateway (ETIMEDOUT)' : 'Bad Gateway',
            status: 502,
            ...(timedOut ? { code: 'ETIMEDOUT' } : {}),
        } as PwaXtreamResponse;
    }
}

const failure = (connectionFailure: unknown) =>
    ({ connectionFailure }) as PwaXtreamResponse;

/** Como axios: si no es JSON, se devuelve el texto tal cual. */
function parse(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

/** Usuarios con lista M3U en vez de cuenta Xtream. */
export async function zenitDirectPlaylist(
    injector: Injector,
    url: string,
    signal?: AbortSignal
): Promise<Playlist> {
    const response = await fetch(url, {
        signal: withTimeout(120_000, signal),
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
    });
    if (!response.ok)
        throw Object.assign(new Error(`Status: ${response.status}`), {
            status: response.status,
        });
    const { PlaylistsService } = await import('@iptvnator/services');
    return injector
        .get(PlaylistsService)
        .handlePlaylistParsing('TEXT', await response.text(), 'Mi lista');
}
