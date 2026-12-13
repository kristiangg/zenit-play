import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Zenit Play (Mac y Windows): pantalla «Deportes hoy» de la barra lateral
 * (/workspace/sports). El contenido lo pinta zenit-sports-desktop.ts dentro de
 * este elemento, igual que en la tele.
 */
@Component({
    selector: 'zenit-sports-page',
    standalone: true,
    template: '',
    styles: [
        ':host{display:block;height:100%;overflow-y:auto;padding:16px 0 40px}',
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ZenitSportsPageComponent {}
