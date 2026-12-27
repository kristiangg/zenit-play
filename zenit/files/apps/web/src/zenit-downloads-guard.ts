import { inject } from '@angular/core';
import { CanActivateChildFn, Router } from '@angular/router';
import { ZENIT_DOWNLOADS } from '@iptvnator/shared/interfaces';

const DOWNLOADS = /^\/workspace\/(?:[^/?]+\/[^/?]+\/)?downloads(?:[/?]|$)/;

/**
 * Zenit Play: con las descargas quitadas no se entra en «Descargas» de ninguna
 * manera (dirección guardada, abrir por donde se dejó…): se va a Inicio.
 */
export const zenitDownloadsGuard: CanActivateChildFn = (_route, state) =>
    ZENIT_DOWNLOADS || !DOWNLOADS.test(state.url)
        ? true
        : inject(Router).parseUrl('/workspace/dashboard');
