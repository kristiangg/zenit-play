import { bootstrapApplication } from '@angular/platform-browser';
import { resolveRestoredRendererRoute } from '@iptvnator/shared/interfaces';
import { registerAppDateLocale } from './app/app-date-locales';
import { AppComponent } from './app/app.component';
import { appConfig, getInitialLanguage } from './app/app.config';
import { prepareSourceConnection } from '@iptvnator/services/source-sync/connection';
import { preparePlayerLoading } from './player-loading-rollback';
import { ensureFamilySession } from './family-gate';
import { syncFamilyPlaylist } from './family-playlist-sync';
import { showFamilyLoading } from './family-ui';

// Acceso familiar: nada arranca hasta que hay una sesión válida.
// Si aún no hay lista en este dispositivo, la pantalla de carga sale ya, sin dejar
// ver la app vacía mientras se conecta con el proveedor.
const familySession = ensureFamilySession().then((session) => {
    let hasList = false;
    try {
        hasList = !!localStorage.getItem('family.playlistId');
    } catch {
        /* almacenamiento no disponible */
    }
    if (session.fresh || !hasList) showFamilyLoading(true);
    return session;
});

const restoredHref = resolveRestoredRendererRoute(
    window.location.href,
    document.baseURI
);
// Collection recovery is needed only on a reload, after the lazy view was open.
const rendererRecovery =
    restoredHref === null
        ? undefined
        : import('./renderer-reload').then(({ prepareRendererReload }) =>
              prepareRendererReload(window, restoredHref)
          );

// Angular ships only English locale data; the preferred language's data is a
// lazy chunk. It is awaited before bootstrapping because the first route
// renders dates with that locale, and a locale without data throws. English
// (the default) resolves immediately.
Promise.all([
    preparePlayerLoading(),
    rendererRecovery,
    registerAppDateLocale(getInitialLanguage()),
    prepareSourceConnection(window.__IPTVNATOR_CONFIG__?.BACKEND_URL),
    familySession,
])
    .then(() => bootstrapApplication(AppComponent, appConfig))
    .then((appRef) => {
        familySession
            .then(({ fresh }) => syncFamilyPlaylist(appRef, fresh))
            .catch((error) => console.error('[familia]', error));
        // Splash is rendered eagerly by index.html so the user sees something
        // immediately instead of a blank Material-grey background. Once Angular
        // is bootstrapped, AppComponent has rendered and we can drop the
        // splash. requestAnimationFrame ensures the swap happens after the
        // first AppComponent paint, avoiding a flash of empty background
        // between splash removal and Angular's first frame.
        requestAnimationFrame(() => {
            document.getElementById('initial-splash')?.remove();
        });
    })
    .catch((err) => console.error(err));
