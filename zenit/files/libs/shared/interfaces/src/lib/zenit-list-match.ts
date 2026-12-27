/**
 * Zenit Play: qué títulos de una lista de fuera (las tendencias de TMDB) están
 * de verdad en la lista del proveedor. En Mac y Windows lo hace la base de
 * datos; esto es para la tele y el móvil, que tienen la lista en memoria.
 */
import {
    normalizeTitleKeys,
    titleYearsCompatible,
} from './title-normalization.util';

export interface ZenitWantedTitle {
    readonly title: string;
    readonly year: number | null;
    /** El año de una serie en la lista puede ser el de una temporada posterior. */
    readonly series?: boolean;
}

export interface ZenitListMatch<T> {
    readonly row: T;
    /** El año que lleva el título en la lista, si lo lleva. */
    readonly year: number | null;
}

/** «Dune (2021)»: el año entre paréntesis, que al normalizar el título se pierde. */
export function bracketedYear(title: string): number | null {
    const found = /[([{]\s*((?:19|20)\d{2})\s*[)\]}]/.exec(title);
    return found ? Number(found[1]) : null;
}

/** El trozo más largo sin acentos: basta para descartar casi toda la lista sin normalizarla. */
function probe(title: string): string {
    const lower = title.toLowerCase();
    return lower
        .split(/[^a-z0-9]+/)
        .reduce((best, part) => (part.length > best.length ? part : best), '');
}

const SLICE_MS = 8;
const CHECK_EVERY = 500;
const pause = () => new Promise<void>((done) => setTimeout(done, 0));

/**
 * La fila de la lista de cada título buscado (por su posición en `wanted`), o
 * nada si no está. Va a ratos cortos para no congelar la pantalla. Entre varias
 * filas con el mismo título gana la que lleva el mismo año, luego la que no
 * lleva año; un año distinto (más de uno de diferencia) es otra película.
 */
export async function matchTitlesInList<T>(
    wanted: readonly ZenitWantedTitle[],
    rows: readonly T[],
    titleOf: (row: T) => string,
    stopped: () => boolean = () => false
): Promise<Map<number, ZenitListMatch<T>>> {
    const byTitle = new Map<string, number[]>();
    const probes = new Set<string>();
    wanted.forEach(({ title }, index) => {
        const key = normalizeTitleKeys(title).exact;
        if (!key) return;
        byTitle.set(key, (byTitle.get(key) ?? []).concat(index));
        probes.add(probe(title));
    });
    const found = new Map<number, ZenitListMatch<T>>();
    if (!byTitle.size) return found;
    // Un título sin letras latinas no deja trozo: entonces se miran todas.
    const quick = probes.has('') ? /(?:)/ : new RegExp([...probes].join('|'));
    const rank = (wantedYear: number | null, year: number | null) =>
        year === null ? 1 : year === wantedYear ? 2 : 0;

    let since = Date.now();
    for (let i = 0; i < rows.length; i++) {
        if (i % CHECK_EVERY === 0 && Date.now() - since > SLICE_MS) {
            await pause();
            if (stopped()) return new Map();
            since = Date.now();
        }
        const title = titleOf(rows[i]);
        if (!quick.test(title.toLowerCase())) continue;
        const keys = normalizeTitleKeys(title);
        const exact = byTitle.get(keys.exact);
        const indexes = exact ?? byTitle.get(keys.base);
        if (!indexes) continue;
        const year = bracketedYear(title) ?? (exact ? null : keys.trailingYear);
        for (const index of indexes) {
            const { year: target, series } = wanted[index];
            const later =
                !!series && target !== null && year !== null && year > target;
            if (!later && !titleYearsCompatible(target, year)) continue;
            const held = found.get(index);
            if (held && rank(target, held.year) >= rank(target, year)) continue;
            found.set(index, { row: rows[i], year });
        }
    }
    return found;
}
