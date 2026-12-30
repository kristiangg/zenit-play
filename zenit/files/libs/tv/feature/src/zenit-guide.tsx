/**
 * Zenit Play: Ajustes → Cómo funciona. Lo más útil en la tele y un QR para
 * abrir la guía completa en el móvil (página /guia del panel).
 */
import { ZENIT_DOWNLOADS } from '@iptvnator/shared/interfaces';
import QRCode from 'qrcode';
import { useEffect, useState } from 'preact/hooks';

const guideUrl = () =>
    (window as unknown as { __zenitGuideUrl?: string }).__zenitGuideUrl ?? '';

const TIPS: [string, string][] = [
    ['🔑', 'Al entrar, baja con la flecha a «Mostrar contraseña» y pulsa OK para comprobar lo que has escrito. Pulsa «Ocultar contraseña» para taparla de nuevo.'],
    ['👥', 'Perfiles (en Mi cuenta → Perfil): hasta 5 por cuenta, cada uno con sus favoritos, «Seguir viendo» e historial. Al abrir eliges quién está viendo.'],
    ['🏟', 'En el menú, «Deportes hoy»: elige el deporte y pulsa OK en un evento para verlo a pantalla completa (Atrás te devuelve a la lista).'],
    ['⇄', 'En «Deportes hoy», mantén pulsado OK en un partido para verlo por otro de sus canales. El que elijas se recuerda para la próxima vez.'],
    ['⭐', 'En «Deportes hoy», «Mis equipos»: sus partidos salen los primeros y te avisa antes de que empiecen (los avisos se pueden quitar ahí mismo).'],
    ['↩', 'Viendo un canal, mantén pulsado OK para volver al canal anterior (y otra vez, vuelves). Si tu mando tiene ≡, también vale.'],
    ['🔔', 'En la guía de programación, «Recordar» te avisa cuando empieza un programa y te cambia de canal (también en tus otros aparatos).'],
    ['♥', 'Mantén pulsado OK sobre una película, serie o canal para añadirlo a favoritos (o quitarlo).'],
    ['◀', 'Desde el borde izquierdo, ◀ abre el menú. Atrás vuelve a lo anterior.'],
    ['▶', 'En «Seguir viendo», pulsa OK sobre una tarjeta para continuar o quitarla de la fila en tus aparatos.'],
    ['↕', 'En Ajustes → Inicio, pulsa OK en «Visible» u «Oculta» para elegir qué filas aparecen. Usa ↑ o ↓ para moverlas y «Restablecer el orden» para recuperar el orden original. Se guarda para tu perfil en esta tele.'],
    ['▤', 'En Películas o Series, elige una categoría a la izquierda. En «Ordenar por» puedes elegir «Mejor valorados». Al volver a entrar, salen primero los añadidos recientemente.'],
    ['+', 'Si tenías una serie al día y sale un capítulo nuevo, vuelve sola a «Seguir viendo» con «Capítulo nuevo».'],
    ['⏪', 'En TV en directo, «Lo emitido» deja ver programas de días anteriores.'],
    ...(ZENIT_DOWNLOADS
        ? ([['⏺', '«Grabar» en un canal graba ahora o programa un programa de la guía. «Descargar» en una ficha guarda la película o el capítulo.']] as [string, string][])
        : []),
    ['★', 'En Organizar: oculta categorías, crea «Mis categorías», pon un PIN y elige las categorías de peques y su tiempo al día (el modo peques es un perfil de peques).'],
    ['🗑', 'En Historial puedes borrar una cosa, varias o todo.'],
    ['🔗', 'Si usas Simkl o Sofa Time: en Mi cuenta, «Vincular con Simkl». Lo que veas se marca allí y favoritos y pendientes se comparten.'],
];

export function ZenitGuide() {
    const [qr, setQr] = useState('');
    const url = guideUrl();
    useEffect(() => {
        if (!url) return;
        let alive = true;
        QRCode.toDataURL(url, { width: 320, margin: 3, errorCorrectionLevel: 'M' })
            .then((data) => alive && setQr(data))
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [url]);
    return (
        <div class="zenit-guide">
            <h2>Cómo funciona</h2>
            <div class="zenit-guide__cols">
                {qr ? (
                    <figure class="zenit-guide__qr">
                        <img src={qr} alt="" width={240} height={240} />
                        <figcaption>
                            Escanéalo con el móvil para ver la guía completa (y pásasela a quien
                            quieras).
                        </figcaption>
                    </figure>
                ) : null}
                <ul class="zenit-guide__tips">
                    {TIPS.map(([icon, text]) => (
                        <li key={icon}>
                            <span aria-hidden="true">{icon}</span>
                            {text}
                        </li>
                    ))}
                </ul>
            </div>
        </div>
    );
}
