/**
 * Zenit Play: «Desde el principio» en «Seguir viendo». Inicio lo apunta al
 * pulsarlo y la ficha que se abre lo recoge una sola vez; si no se abre
 * enseguida, se olvida (no puede saltar más tarde en otra visita).
 */
const FOR_MS = 20_000;

let asked: { key: string; until: number } | null = null;

const keyOf = (type: 'movie' | 'series', playlistId: string, id: number) =>
    `${type}:${playlistId}:${id}`;

export function askZenitFromStart(
    type: 'movie' | 'series',
    playlistId: string,
    id: number
): void {
    asked = { key: keyOf(type, playlistId, id), until: Date.now() + FOR_MS };
}

export function takeZenitFromStart(
    type: 'movie' | 'series',
    playlistId: string,
    id: number
): boolean {
    if (asked?.key !== keyOf(type, playlistId, id)) return false;
    const fresh = Date.now() < asked.until;
    asked = null;
    return fresh;
}
