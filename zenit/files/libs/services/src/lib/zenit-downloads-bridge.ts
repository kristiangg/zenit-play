/**
 * Zenit Play: en el móvil/tablet Android no hay Electron; las descargas las hace
 * la app Android y `apps/web/src/zenit-downloads-android.ts` deja el puente en
 * `window.__zenitDownloadsBridge` con los mismos métodos `downloads*`.
 */
export function zenitDownloadsBridge(): Window['electron'] {
    const w = window as unknown as {
        electron?: Window['electron'];
        __zenitDownloadsBridge?: Window['electron'];
    };
    return (w.electron ?? w.__zenitDownloadsBridge) as Window['electron'];
}
