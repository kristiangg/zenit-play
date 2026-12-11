/**
 * Número de compilación de Zenit Play. Lo escribe GitHub Actions al compilar
 * (es el número de la compilación que sale en Releases). 0 = compilada a mano.
 * ZENIT_ARCH: arm64 / x64 en el Mac (para darle su .dmg), vacío en el resto.
 */
export const ZENIT_BUILD: number = 0;
export const ZENIT_ARCH: string = '';
/** Clave de TMDB (secreto ZENIT_TMDB_KEY de GitHub): reparto, fotos y descripciones. */
export const ZENIT_TMDB: string = '';
