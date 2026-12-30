# Zenit Play · notas para seguir el desarrollo

Documento para retomar el trabajo en una conversación nueva (con Claude o con quien sea) sin perder
nada. Lo de uso diario está en `README.md`; aquí está cómo está hecho, cómo se prueba y qué falta.

## Qué es

Reproductor privado para familia y amigos basado en IPTVnator (MIT). Cada persona entra con el usuario
y contraseña que le da el administrador. El panel (`panel/`, Cloudflare Pages,
https://zenit-play-app.pages.dev/admin) guarda los datos de los proveedores **cifrados**: la clave la
tienen solo el navegador del administrador y las apps (secreto `ZENIT_KEY`). Las apps hablan
**directamente** con el proveedor; Cloudflare nunca ve servidores, credenciales ni vídeo.

Apps: Android TV / Fire TV (APK), Mac Apple (arm64), Mac Intel (x64) y Windows. **Toda función nueva
tiene que estar en todas.** La tele usa la interfaz de TV de IPTVnator (Preact, `apps/tv`, `libs/tv`)
dentro de un "tv-shell" Android con el reproductor nativo (ExoPlayer, `ZenitVideo.java`). Mac/Windows
usan la app de escritorio (Angular + Electron); en Mac también el reproductor «MPV integrado».

## Reglas que no se rompen

- Nada del proveedor (dominio, servidores, credenciales, vídeo) pasa por Cloudflare. Única excepción (el dueño la
  eligió el 18-12-2026 frente a montarlo en su Mac o en un servidor): el bot de Telegram de altas del panel
  (`handleBot` en `_worker.js`), que con sus secretos habla con Ibérica (API Xtream-Masters) y MaxPlayer y crea
  usuarios en Zenit con `ZENIT_KEY`. Cómo se activa: `panel/LEEME.md`.
- Bot de ayuda para clientes (`handleAyuda` en `_worker.js`, ruta /api/ayuda, secreto `AYUDA_TOKEN`, fotos en
  `panel/public/ayuda/`): público, solo menús y avisos (KV `ayuda:avisos`, se ponen desde el bot de altas «📣 Avisos a
  clientes»). No habla con proveedores ni guarda nada de quien lo usa. Si cambian apps o códigos de Downloader, cambiarlos
  ahí (`DL_APPS` y pantallas `ap:*`). Una app, un aparato o una pantalla nuevos se añaden también a `HELP`/`HELP_DEVICES`
  («🔗 Enviar ayuda» del bot de altas: enlaces `?start=<clave>` que abren esa pantalla; las claves ya mandadas no se cambian).
- No tocar los otros Workers de Cloudflare del dueño sin que lo pida.
- No subir claves: `family-key.ts` va vacío; los secretos están en GitHub (ZENIT_KEY, TMDB, R2/Dropbox,
  contraseña del panel). Nunca pedirlos por chat.
- Compilar: lo hace el dueño (Actions → Compilar Zenit Play) o Claude por API solo cuando él lo pida.
- En las apps no se ve IPTVnator ni su GitHub, ni la URL o el usuario del proveedor.
- Textos para el usuario, en español de España y sencillos.
- Toda mejora se hace solo si no hace que la app vaya peor, ni pierda fluidez, ni moleste al ver el contenido (regla del dueño, 20-12-2026): lo que trabaje en segundo plano, poco a poco y nunca mientras se ve algo.
- **Cada novedad se añade también a la guía** (`panel/public/guia/index.html`) y, si toca, a la pantalla
  «Cómo funciona» de la tele (`libs/tv/feature/src/zenit-guide.tsx`).
- **La guía se lee de un vistazo** (rediseñada el 23-12-2026: «tanta letra blanca es agobiante»). Cada parte es un cartel
  de color con una frase y un dibujo hecho con HTML/SVG, de 2 a 4 fichas cortas y el resto plegado en `<details>`. Una
  novedad entra como ficha de una o dos frases o como un `<details>` más, nunca como párrafo largo. Las piezas están
  explicadas en el comentario del principio del fichero. Si se añade una parte, ponerla también en el índice.
- La parte `#samsung` ya está en la guía de `main` con el formato nuevo (23-12-2026). La rama `iphone-http` lleva la guía
  antigua: al juntar `main`, quedarse con la guía de `main`.

## Cómo está montado el repositorio

- `zenit/IPTVNATOR_VERSION`: versión de IPTVnator sobre la que se compila (ahora `v0.26.0`).
- `zenit/files/**`: ficheros propios; se copian encima de IPTVnator tal cual (todo lo que empieza por
  `zenit-…`, `family-…`, Java de `tv-shell`, iconos…).
- `zenit/zenit.patch`: los cambios dentro de ficheros de IPTVnator (diff contra la versión fijada).
- `zenit/apply.mjs`: copia `files/`, aplica el parche y cambia nombre, idioma e instalador.
- `zenit/publish.mjs`: al terminar cada app la sube al bucket R2 `zenit-descargas` (si están los secretos
  `R2_*`; si no, a Dropbox) y avisa al panel de la versión nueva. El panel sirve el bucket en
  `/descargar/<archivo>` y `/tv` (el .apk): enlace fijo para Downloader y para «Actualizar ahora».
  Diciembre 2026: Dropbox bloqueó el enlace por exceso de descargas; por eso se pasó a R2.
- `.github/workflows/zenit-play.yml`: compilación (cada app publica en cuanto acaba).
- `.github/workflows/zenit-actualizar.yml`: cada día mira si hay IPTVnator nuevo y, si lo hay, solo
  abre un aviso (issue). No compila ni publica: la actualización se hace a mano, adaptando y probando.
- `panel/`: el panel (`public/_worker.js` = API; `public/admin/` = administración;
  `public/guia/` = guía de uso; `wrangler.toml` con KV `USERS` y D1 `SYNC`). El dueño lo publica desde
  su Mac (`~/Downloads/panel-reproductor/zenit-panel`, no es git) con
  `npx wrangler pages deploy --branch main`: al cambiar el panel, copiar allí los ficheros cambiados.

## Montar el entorno de trabajo

```bash
git clone https://github.com/4gray/iptvnator.git src/iptvnator && cd src/iptvnator
git worktree add -f /tmp/wt-test "$(cat ../../zenit-play/zenit/IPTVNATOR_VERSION)"
cd /tmp/wt-test && node /ruta/zenit-play/zenit/apply.mjs . && pnpm install
```

Comprobaciones (los 2 errores de `libs/tv/feature/src/settings.tsx` son de IPTVnator, se ignoran):

```bash
npx tsc -p apps/tv/tsconfig.app.json --noEmit
npx tsc -p apps/web/tsconfig.app.json --noEmit
npx tsc -p apps/electron-backend/tsconfig.app.json --noEmit
npx nx build web --configuration=pwa --skip-nx-cache        # plantillas Angular
npx vite build --config apps/tv/vite.config.ts              # interfaz de la tele
npx jest -c <proyecto>/jest.config.ts <patrón>
```

Java de la tele: copiar a un proyecto Android ya generado y
`./gradlew --no-daemon -q :app:compileReleaseJavaWithJavac -x buildMedia3Ffmpeg`.

### Probar sin aparatos

Para comprobar la continuidad de favoritos, usa perfiles ficticios. El iPhone y Android solo publican bajas locales registradas al quitar un favorito o confirmadas por Simkl. Una lectura parcial se reconcilia con el estado del perfil. En Simkl, una fila ausente requiere un cambio en `removed_from_list` y una consulta válida de identificadores. Si falta confirmación, se conserva el último estado conocido. En la tele, Inicio consulta en serie hasta 12 fichas recientes con el límite de tiempo existente y deja de pedirlas al llenar las ocho tarjetas de «Seguir viendo».

Validación del 30-12-2026: con datos ficticios se comprobó el orden por nota en Películas y Series, la búsqueda por carpeta, la paginación, la actualización de la copia antigua y el uso de esa copia sin conexión. Se probó la acción de la tarjeta y su sincronización con un panel simulado, con desfase de reloj y conservación de las posiciones de los episodios. El código de los componentes probados se empaquetó para Chromium 68. Falta la prueba en aparatos reales.

Acceso del 30-12-2026: con un formulario y respuestas de acceso simulados se verificó que el botón conserva lo escrito, cambia de estado con las flechas y OK y oculta la contraseña al enviar o pasar a segundo plano. La prueba cubre un intento rechazado y otro correcto. La capa de Zenit se aplicó sobre IPTVnator v0.26.0 y el formulario de prueba se compiló para Chromium 68. Falta comprobar el teclado en aparatos reales.

Publicación del 30-12-2026: la [compilación 90](https://github.com/kristiangg/zenit-play/actions/runs/52736376464) (`4ae7412`) terminó y se publicó para Android, teles Samsung y LG, iPhone, Mac Apple, Mac Intel y Windows. El panel anuncia la 90 en las cuatro descargas. La guía quedó activa en Pages (`074bdee2`, anterior `aed28fdc`). Se verificaron y registraron las huellas SHA256 de los cuatro instaladores, los dos índices web y el paquete de Pages en la carpeta de trabajo.

- Servidor Xtream de pruebas: `PORT=43331 npx tsx --tsconfig tsconfig.base.json apps/xtream-mock-server/src/main.ts`
  (usuario `user`, contraseña `pass`).
- Panel local: `npx wrangler pages dev --port 8788` en la carpeta del panel (con `.dev.vars`).
- Interfaz de la tele: servidor local del tv-shell (`LocalMain`) en el puerto 43330 sirviendo
  `dist/apps/tv`, y Playwright simulando el reproductor nativo con un `window.TvShell` falso
  (responde a `zenitVideo load/pause/play/seek/stop` con eventos `ready/playing/timeupdate…`).
- Escritorio: `npx esbuild apps/web/src/zenit-sync-desktop.ts --bundle --format=iife --global-name=ZD`
  y probarlo en una página con un `window.electron` falso.

### Novedades de cada versión

`zenit/NOVEDADES.md`, sección «## Próxima versión»: una línea «- » por novedad, en español sencillo («[tele]» o
«[ordenador]» delante si es solo de una). `publish.mjs` la pone en el panel (`notes` y `changes`, las 10 últimas
compilaciones) y las apps la enseñan en el aviso de actualizar y, una vez, al abrir ya actualizada (`notesBetween`,
`newsSinceLastOpen`, clave `zenit.update.seen`). **Cada cambio que llegue a la gente se apunta ahí.** Tras compilar,
renombrar la sección a «## Compilación N» y abrir otra «## Próxima versión».

### Subir cambios

1. Copiar a `zenit/files/` los ficheros propios cambiados o nuevos.
2. Rehacer el parche con los ficheros de IPTVnator modificados:
   `git diff -- <ficheros> > zenit/zenit.patch` (los diffs de `tv-shell/` van al final, igual que ahora).
3. Comprobar en un worktree limpio: `node zenit/apply.mjs .` y que cada fichero queda idéntico.
4. `git commit` y `git push`. El dueño compila.

## Piezas principales (dónde mirar)

| Qué | Tele | Mac / Windows |
|---|---|---|
| Entrada, lista y servidor | `apps/tv/src/zenit/zenit-start.ts` | `apps/web/src/family-playlist-sync.ts`; sin lista, `zenit-no-source.ts` la vuelve a pedir y si no llega enseña «No se ha podido cargar tu lista» (nunca el «Añadir una fuente» de IPTVnator) |
| Mostrar y ocultar la contraseña al entrar | `family-gate.ts` comparte el formulario con el resto de aparatos. En la tele `installLoginKeys` permite bajar con el mando y pulsar OK sobre el botón. | Mismo botón en Android móvil y tablet, iPhone y iPad, Mac y Windows. La contraseña vuelve a ocultarse al enviar el formulario o al dejar la app en segundo plano. |
| Cerrar sesión | menú «Mi cuenta» (vista `'account'` en `navigation.ts`; `libs/tv/feature/src/zenit-account.tsx` con `part="account"`: perfil, Simkl, datos, actualizar, cerrar sesión. La vista `'sources'` («Descargas») usa `part="downloads"`: solo descargas y grabaciones) | Ajustes → Acerca de (`app/settings/zenit-about.component.ts` → `signOutFamily()`); quitar la lista en el menú de fuentes («Cerrar sesión», texto en `apply.mjs`) también cierra sesión (`zenit-no-source.ts`). Los botones de añadir fuente se ocultan con `html.zenit-installed` (`styles.scss`) |
| Favoritos, por dónde vas, historial (cifrado, panel `/api/sync`) | `apps/tv/src/zenit/zenit-sync.ts` | `apps/web/src/zenit-sync-desktop.ts` |
| Borrar historial / caducidad (2 semanas; a medias, 2 meses) | `apps/web/src/zenit-history.ts` | igual |
| Organizar, PIN, Mis categorías, modo peques | `apps/tv/src/zenit/zenit-org.ts`, `libs/tv/feature/src/zenit-organize.tsx` | `apps/web/src/zenit-org-desktop.ts`, `zenit-kids-desktop.ts`, `app/settings/zenit-organize-settings.component.ts` |
| Reproductor | `apps/tv/src/zenit/zenit-video.ts` + `ZenitVideo.java` | Video.js / MPV integrado |
| Servidor caído → siguiente | `apps/tv/src/zenit/zenit-failover.ts` | `apps/web/src/zenit-failover-desktop.ts`, `apps/electron-backend/src/app/zenit-failover.ts` |
| Común de servidores | `apps/web/src/zenit-servers.ts` | |
| **Descargar y grabar, QUITADOS «por ahora»** (Cristian, 27-12-2026; no va en NOVEDADES) | Interruptor `libs/shared/interfaces/src/lib/zenit-features.ts` (`ZENIT_DOWNLOADS = false`). Para volver a ponerlos: `true`, la guía (`#grabar`, `#iphone-descargar`) y los textos de los bots (`_worker.js`: `iph:d`, `descargas-iphone`, `D_ZEN*`), que están en el commit anterior a este cambio | Apagado: sin botones ni menú «Descargas» (`navigation.ts`, `supportsDownloads`, `supportsRecordings`, `canRecord` de MPV, cabecera de Mac/Windows), sin carpeta de grabaciones en Ajustes, y las direcciones `/downloads` van a Inicio (`zenit-downloads-guard.ts`). En Android, al abrir la app se pausa lo que se estuviera bajando, se para la grabación en marcha y se borran las programadas; los archivos ya guardados no se tocan. Con el interruptor en `false` fallan a propósito 6 pruebas de IPTVnator (`runtime-capabilities` 2, `workspace-shell-header` 4). Prueba: `sd.mjs` en project-files/pruebas/dos-aparatos (`AND=1`, móvil y tele Android) |
| Grabar / descargar / lo emitido | `zenit-recordings.ts`, `zenit-downloads.ts`, `zenit-catchup.ts` | de IPTVnator. Móvil/tablet Android (sin Electron): `apps/web/src/zenit-downloads-android.ts` imita los `downloads*` de Electron en `window.__zenitDownloadsBridge` y los manda a `ZenitDownloads.java` (el de la tele; memoria del móvil, volumen 0); el parche hace que `DownloadsService` y `supportsDownloads` lo usen (`libs/services/src/lib/zenit-downloads-bridge.ts`). Se instala en `main.ts` ANTES de arrancar Angular (`isAvailable` es un `computed` sin señales: se calcula una vez). Ver una descarga: orden `open` → el reproductor de vídeo del móvil (FileProvider `zenit_update_paths.xml`) |
| Textos en español de la tele | `apps/tv/src/zenit/es-texts.ts` | i18n de IPTVnator |
| Actualizaciones de la app (el aviso sale en cada apertura; solo «Más tarde» lo calla 24 h. Hasta la compilación 52 se callaba con solo enseñarlo, aunque se cerrara la app sin verlo) | `zenit-update-tv.ts` | `apps/web/src/zenit-update.ts` |
| Qué app y versión es (`?app=` al panel) | `apps/web/src/zenit-app-id.ts` | igual |
| Deportes hoy (agenda, emparejar canales, elegidos a mano, ⭐ Mis equipos) | pantalla propia del menú (`'sports'` en `navigation.ts`, que también cuenta como vista «guardada» en `isSavedView` para que el canal se abra a pantalla completa y Atrás vuelva a Deportes hoy; `app.tsx`, `page-header.tsx`, icono en `libs/tv/ui/src/icon.tsx`): `zenit-sports-tv.ts`, `libs/tv/feature/src/zenit-sports.tsx` | ruta `/workspace/sports` (`app.routes.ts` + `app/zenit-sports-page.component.ts`, enlace con icono `emoji_events` (copa, como en la tele) en `workspace-shell-route-state.service.ts`): `apps/web/src/zenit-sports-desktop.ts` (común: `zenit-sports.ts`). También en el móvil/tablet Android (puente `TvShell`): los canales salen de `XTREAM_DATA_SOURCE.getContent(…,'live')` (no hay `dbGetContent`), lo elegido se sincroniza (ver «Móvil: sincronizar») y sin avisos de Mis equipos |
| Recordatorios desde la guía | `zenit-reminders-tv.ts`, `zenit-reminder-button.tsx` (en `grid-schedule.tsx`) | `zenit-reminders-desktop.ts` + 🔔 en `epg-list-view-row` (común: `zenit-reminders.ts`) |
| Canal anterior | mantener OK a pantalla completa en directo (`zenit-remote.ts`, con aviso las 5 primeras veces al cambiar de canal) y botón ≡ del mando (`android-shell.ts`), ambos → `__zenitTv.previousChannel`; + botón de IPTVnator | `zenit-previous-desktop.ts` (botón y tecla ⌫) |
| Avisos del administrador | `installNoticesTv` en `zenit-reminders-tv.ts` | en `zenit-reminders-desktop.ts` (común: `zenit-notices.ts`; visto = por aparato, se cierre como se cierre; con `until` pasado se quita solo). En el panel, `last` = último día entero (hora de Madrid) |
| Perfiles (hasta 5 por cuenta, «¿Quién está viendo?», perfil de peques) | `zenit-profiles-tv.ts` (arranque, cambio, gestión con diálogos); bloque «Perfil» en `zenit-account.tsx` | `zenit-profiles-desktop.ts` (al cambiar vacía la base de datos del ordenador y recarga la ventana); bloque en `zenit-about.component.ts`. Común: `zenit-profiles.ts` (lista, perfil activo, `syncUser()`, `syncAccount()`, pantalla «¿Quién está viendo?»). También en iPhone y móvil Android (desde el 23-12-2026, ver «Móvil: sincronizar») |
| Ventana flotante (imagen en imagen) al salir de la app viendo algo | No en la tele. Móvil/tablet Android (la interfaz web): `ZenitPip.java` (+ ganchos en `MainActivity`: `onUserLeaveHint`, `onPictureInPictureModeChanged`, `startActivityForResult` no cuenta como salir, `onConfigurationChanged` no recarga en la ventana; manifiesto `supportsPictureInPicture`; mensaje `zenitPip` en `TvShellBridge`) y `apps/web/src/zenit-pip-android.ts` (avisa si hay vídeo sonando; en la ventana solo se ve el `<video>`; botón pausa → `zenit-pip-toggle`). El reproductor nativo de recuperación (`NativePlayerActivity`) no flota | — |
| Simkl (y Sofa Time a través de Simkl): vincular por perfil con código (simkl.com/pin), visto al acabar, favoritos → «Pendientes», «Pendientes» → favoritos; nunca borra | bloque en `zenit-account.tsx` (`window.__zenitSimkl`, en `zenit-sync.ts`); catálogo con `__zenitTv.allTitles` → `XtreamProvider.zenitAll` (parche) | bloque en `zenit-about.component.ts`; catálogo con `dbGetContent` (sin tmdb, solo por título). Común: `apps/web/src/zenit-simkl.ts` (va en el documento sincronizado como `simkl`: vínculo, `sent`, `fav`, `imp`). App de Simkl «Zenit Play» del dueño, tipo TV (sin secreto). Sin perfil de peques. En móviles, desde el 23-12-2026 |
| Capítulos nuevos en «Seguir viendo» (series que tenías al día: viste el último capítulo que había y luego llega otro) | `installSync` en `zenit-sync.ts` lanza la comprobación (90 s tras abrir, luego cada 20 min si toca); la ficha con `__zenitTv.seriesInfo` (`app.tsx`); «sacarla» = subir ese último capítulo arriba del historial (`updated` = ahora) y el «Seguir viendo» de IPTVnator enseña el siguiente; la tarjeta pone «Capítulo nuevo» 14 días (`__zenitFreshSeries`, `viewing-card.tsx` → `ResumeCard next` admite texto) | `zenit-new-episodes-desktop.ts` (ficha con `XtreamApiService.getSeriesInfo`; lo visto = `syncedPositions()` de la última sincronización; sacarla = `bumpSeriesRecent` → `dbAddRecentItem` de la serie, y el panel de inicio de IPTVnator busca el siguiente). Común: `apps/web/src/zenit-new-episodes-check.ts`: como mucho cada 6 h, nunca viendo algo ni con la app oculta, 15 series por vuelta con 3 s entre una y otra, máx. 3 avisos por vuelta; «al día» = ya se vio aquí que no había más (`d: 1`, se vuelve a mirar cada 12 h) o el capítulo siguiente tiene `added` posterior a cuando viste el último. Estado por aparato en `zenit.aldia:<usuario~perfil>`. En móviles, desde el 23-12-2026. Pedido el 20-12-2026 con la regla de no hacer la app más lenta |
| Límite de aparatos a la vez de la cuenta («Tu cuenta ya se está usando en otro aparato») | `apps/web/src/zenit-watching.ts` (común: `claim` antes de abrir, `release`, `stillMine` antes de reconectar). Teles: `zenit-watching-tv.ts` y `libs/tv/data-access/src/player.ts` (`hold` suelta el vídeo y sabe volver). Mac, Windows, móvil y iPhone: `zenit-watching-gate.ts` dentro de `web-player-view`. Panel: `/api/watching`, tabla `watching` de D1 (aparato, tipo de app y hora; ni qué se ve ni el perfil). El límite es `max_connections` del proveedor (`zenit-expiry.ts`). Se avisa cada 45 s, y cada 5 s durante 3 min si se abre Zenit en otro aparato de la cuenta. Un aparato **solo** se para si en otro han pulsado «Ver aquí»; un corte normal reconecta como siempre. El que lo pulsa espera a que el otro suelte la conexión (55 s como mucho), porque hay proveedores que cortan al nuevo. Si el panel no contesta en 1 s, se ve igual. No cuenta grabaciones, descargas, VLC ni otras apps |
| Al entrar otra cuenta en el mismo aparato no queda nada de la anterior (favoritos, «Seguir viendo», historial, PIN, categorías ocultas y bloqueadas) | Teles: `zenit-sync.ts` (`replace`), ya lo hacía. Mac, Windows, móvil y iPhone: `zenit-sync-desktop.ts` (`forgetAccount`, si `zenit.dsync.user` es de otra cuenta): la lista conserva su id y solo cambia de datos, así que antes se quedaba todo y se subía a la cuenta nueva. Espera a que el panel conteste. Cambiar solo la contraseña o de perfil no vacía nada. Prueba: `cu.mjs` en project-files/pruebas/dos-aparatos |
| Cerrar sesión desde el menú de la lista (Mac, Windows, móvil) no borra nada de la cuenta | Ese menú quita la lista del aparato; al volver a entrar es otra (otro id) y está vacía. `zenit-sync-desktop.ts` apunta con qué lista se sincronizó (`zenit.dsync.list`): si ha cambiado, olvida las marcas (`forgetMarks`) y lo que falta no cuenta como borrado. Antes se subía como borrado y desaparecía en todos los aparatos (27-12-2026). Recuperar una cuenta vaciada: `recuperar.mjs` (project-files/recuperar), con D1 Time Travel. Prueba: `cs.mjs` en project-files/pruebas/dos-aparatos |
| Series empezadas en el móvil o el ordenador, en «Seguir viendo» de la tele | `zenit-sync.ts` (`withSeriesHistory`): esos aparatos guardan la posición del capítulo pero no el historial |
| «Seguir viendo» sin «Quedan 0 s» (iPhone, móvil, Mac y Windows; la tele ya iba bien) | `libs/workspace/dashboard/data-access`: si el proveedor anuncia más capítulos de los que lista (temporada en emisión), su lista vale igual (`incomplete`): se pasa al siguiente, o la serie sale de la fila hasta que lo haya, sin contar como vista entera. Si no se sabe aún el siguiente, sale solo el nombre. `zenit-sync-desktop.ts` (`started`): lo empezado en otro aparato entra en los vistos desde las posiciones, porque el historial compartido no lleva las series de Mac, Windows y móvil. |
| Lo quitado del historial no vuelve (iPhone, móvil, Mac y Windows; la tele lo respeta) | `zenit-history.ts` (`forgottenHistory`): al quitar una serie se apunta un borrado con la clave de la serie; sale del historial y de «Seguir viendo», pero sus capítulos siguen vistos, y vuelve si se ve otro capítulo. En `zenit-sync-desktop.ts`, lo que llega de otro aparato cuenta ya en `hist.seen`: antes, quitarlo antes de la sincronización siguiente no se notaba y volvía. |
| «Quitar de Seguir viendo» desde Inicio en la tele | `viewing-card.tsx` llama a `__zenitHistory.hide` de `zenit-sync.ts`. Una serie conserva las posiciones de sus capítulos. Una película pierde su punto de reanudación. Se sincroniza por perfil con las marcas de historial existentes. El envío anticipado se programa a los cinco segundos. | El móvil, el iPhone y el ordenador reciben la marca de borrado y ofrecen su acción «Quitar del historial». |
| «Mejor valorados» en Películas y Series | `catalog-order.tsx` ofrece el orden para Xtream en Android TV, Fire TV y la web de Samsung/LG. `xtream-rows.ts` conserva una nota numérica por título, `xtream-order.ts` ordena antes de paginar y los títulos sin nota salen al final. La primera selección renueva una lista anterior que aún no contiene notas mediante el mecanismo existente de actualización. | Móvil Android, iPhone, Mac y Windows ya tienen el orden por valoración en la interfaz web compartida. |
| «Desde el principio» en el menú de las tarjetas de «Seguir viendo» (todas las apps) | Tele: botón en `viewing-card.tsx` (también sale en Historial), llama a `tv.startOver`, lo mismo que en Detalles. Mac, Windows, móvil e iPhone: acción `from-start` del menú ⋮ de Inicio; `zenit-from-start.ts` lo apunta y la ficha que se abre lo recoge una sola vez (caduca a los 20 s) y usa su propio «desde el principio» (`restartVod` / `playEpisode(…, true)`). Solo sale si está a medias; no cambia «Continuar» ni la reproducción. Prueba: `b11.mjs` en project-files/pruebas/movil |
| Inicio: «Seguir viendo» en tarjetas bajas para que se vea lo de debajo (23-12-2026) | solo estilos, final de `zenit-tv.css` (`.home-page`): la portada sube al hueco de la cabecera, sin «Mi lista»; en `es.ts` se quita «acabas a las…» de esas tarjetas porque no cabe | final de `styles.scss` (parche): `section.rail[data-test-id='dashboard-continue-watching-rail']`, también móvil y iPhone. Medido en Chrome con datos falsos: a 1920×1080 «Canales recientes» pasa de empezar en 1268 px a 762 |
| Sin «Fuentes usadas recientemente» en Inicio (23-12-2026) | la tele no tiene esa fila | `workspace-dashboard-rails.component.ts` (`recentSources: false` siempre) y su ajuste quitado de Ajustes → Panel y del buscador de ajustes (`settings-search-entries.ts`) |
| Inicio del móvil sin nada que enseñar (27-12-2026) | la tele ya tiene «Películas recién añadidas» | iPhone y móvil Android: fila «Añadidos recientemente» (`zenit-phone-recently-added.ts`, la llama `dashboard-data.service.ts`). Usa lo que ya esté cargado; solo pide películas y series al proveedor si no hay favoritos ni historial, y lo cancela al salir de Inicio. Prueba: `in.mjs` en project-files/pruebas/dos-aparatos |
| «Tendencias de la semana», solo lo que está en la lista (27-12-2026) | `libs/tv/feature/src/zenit-trending.ts` (lo común con «Recomendaciones», en `zenit-row.ts`): TMDB una vez al día, 8 s después de cargar Inicio; busca en la lista en memoria (`XtreamProvider.zenitMatch`) y guarda los números en `zenit.trending:<usuario>` | Mac/Windows: `dashboard-trending.service.ts` (30 candidatos, enseña hasta 18) y la base de datos (`title-match.operations.ts`, que ahora mira el año entre paréntesis de las películas). Móvil e iPhone: `zenit-phone-trending.ts`, solo si las listas ya están cargadas. Común a tele y móvil: `zenit-list-match.ts`. Prueba: `te.mjs` en project-files/pruebas/dos-aparatos |
| «Recomendaciones para ti» en tele, móvil e iPhone (27-12-2026) | `libs/tv/feature/src/zenit-recommended.ts`: parte de los 3 últimos títulos vistos por el perfil, pide a TMDB los parecidos (`TvMetadata.recommended`) 14 s después de cargar Inicio y los busca en la lista en memoria. Se guarda un día en `zenit.recommended:<usuario>:<perfil>`; se vuelve a pedir si cambia lo último visto. Con menos de 5 no sale | Móvil e iPhone: `dashboard-recommendations.service.ts` (el de Mac/Windows) con `matchPhoneTitles`, solo si las listas ya están cargadas, sin hueco de espera y una vez por sesión mientras no cambie lo visto. Lo ya visto o en favoritos no sale. Pruebas: `libs/tv/testing/zenit-recommended.test.ts` y `re.mjs` en project-files/pruebas/dos-aparatos |
| Orden de Inicio por perfil y aparato (28-12-2026) | Ajustes → Inicio. `zenit-home-order.ts` guarda por separado el orden y las filas ocultas de cada perfil en el aparato. `screens.tsx` omite las ocultas y conserva su sitio para cuando se vuelvan a mostrar. Restablecer el orden conserva la visibilidad. El módulo compartido comprueba si hay navegador y se compila también en el backend de escritorio sin tipos DOM. La portada queda encima de las filas | Ajustes → Panel. La plantilla de `workspace-dashboard-rails` recorre el mismo orden y conserva las condiciones de visibilidad de cada fila |
| Categorías visibles y orden temporal (28-12-2026) | Películas y Series usan botones a la izquierda, con el selector superior en pantallas estrechas. `use-catalog.ts` conserva las categorías mientras carga otra selección de la misma lista. `Route.catalogSort` empieza en «Añadidos recientemente» y queda disponible al volver de una ficha | El catálogo Xtream usa «Añadidos recientemente» al abrirlo de nuevo y deja el orden temporal al cambiar de categoría dentro de la vista. Los cambios de Películas y Series no se escriben en la preferencia del catálogo en directo |
| Tiempo límite del modo peques | `zenit-kids-time-tv.ts` (`kidsLimit` en Organizar) | `zenit-kids-time-desktop.ts` (común: `zenit-kids-time.ts`) |

Revisión de la rama `recomendado-para-ti`: se incorporó `bee4c89` para que su fila forme parte del orden de Inicio. La acción «Quitar de Seguir viendo» de la tele se incorporó en `c0ed7fd` tras probar su sincronización con datos ficticios. Al quitar una película se borra su punto de reanudación y ese borrado se sincroniza.

La compilación aislada 83 de Android e iPhone terminó correctamente. Cristian comprobó en sus aparatos la pantalla de orden y el catálogo con las carpetas laterales. El control de visibilidad de la tele se comprobó con datos ficticios: oculta y recupera una fila en su posición, guarda preferencias separadas por perfil y conserva la selección al restablecer el orden.

Panel: los usuarios están en KV (`u2:<id>`), los proveedores en `p2:<id>` (cifrados). Avisos en KV `notices`
(texto cifrado; `to` = "all" o ids). Agenda: `/api/agenda` pide `<URL del Worker>/events` (la URL se pone en
el admin, «Agenda deportiva», KV `meta:agendaurl`, o la variable `AGENDA_URL`), la deja en formato corto con
`start` en ms (hora de Madrid) y la guarda 15 min en la caché de Cloudflare (respaldo del día en KV `agenda:last`).
Equipos para elegir en «Mis equipos»: el panel guarda en KV `agenda:teams` ({nombre: deporte}, máx. 4000, solo
escribe si hay nuevos) los de cada agenda que baja, y los da en `GET /api/agenda/teams`.
Los canales elegidos a mano y «Mis equipos» van en el documento sincronizado (`sports`: `map` y `teams`, gana el
más reciente). También van ahí los recordatorios (`reminders`: id → `{at, r|null, end}`, gana cada uno por su
hora; `r: null` = quitado) y el tiempo de hoy del modo peques (`kids`: `{day, used: {aparato: ms}, allow,
allowAt}`; se suma lo de todos los aparatos y el permiso del PIN gana por hora). Ese código común está en
`apps/web/src/zenit-sync-extras.ts`. Cada aparato tiene un id al azar en `localStorage` `zenit.device`. La sincronización
y el último acceso/aparatos van en D1 (`sync`, `seen`) si está el binding `SYNC`; si no, en KV.
**Tope de KV (23-12-2026)**: el plan gratis solo deja 1.000 escrituras al día en toda la cuenta de Cloudflare. Las listas del
bot de altas hacían una por cada cliente conectado y lo agotaron: nadie nuevo podía darse de alta. Lo que cambia a menudo va
en D1, tabla `notes` (`noteGet`/`notePut`/`noteDel`, nunca dan error): `rl:*`, `bot:xmseen:*`, `bot:cambios` («🕘 Últimos cambios»), `ayuda:fb*`. No poner en KV
nada que se escriba por cada petición o por cada cliente de una lista. Las cuentas, siempre con `getUser`/`putUser`/`delUser`/
`listUsers`: si KV no admite una nueva, espera en `notes` (`u2:<id>`) y pasa sola a KV. La ficha del bot tiene «➕ Crear en
Zenit Play» (`zc:id`) si la cuenta no está.
Perfiles (16-12-2026): cada perfil tiene su documento sincronizado: el principal (id "") el de siempre (`sync` id =
usuario) y los demás `/api/sync?p=<id>` (D1 id `usuario~id`; `DELETE` lo borra; al borrar el usuario se borran todos).
El documento principal guarda además `profiles` ({at, list}, gana el más reciente) y `org` (PIN, bloqueos, Mis
categorías, categorías y tiempo de peques), que son de toda la cuenta: con otro perfil activo, `syncAccount()` sube y
baja solo esas dos cosas del principal. Lo de cada perfil en el aparato va con claves `…:usuario~perfil` (`syncUser()`:
favoritos, tombs, Mis equipos, recordatorios, tiempo de peques). Por aparato: `zenit.profile:<usuario>` (activo),
`zenit.profile.auto:<usuario>` (entrar siempre como…; sin clave = preguntar). El modo peques ya no es un interruptor:
`zenit.kids:<usuario>` lo pone `applyKidsFlag()` según si el perfil activo es `kids` (todo lo que miraba esa marca sigue
igual). Al actualizar, un aparato que tenía el modo peques puesto crea (o usa) el perfil `peques` y entra siempre con
él (`migrateOldKidsMode`). Salir de un perfil de peques, gestionar perfiles desde él o cambiar «Al abrir» pide el PIN.
Arreglado el 22-12: `oldKidsModeOn()` confundía la marca `zenit.kids` de un perfil de peques nuevo con el modo peques de antes, y al
reabrir la app ponía sola «Entrar siempre como» peques. Los aparatos afectados no se distinguen de los que lo eligieron: `autoDoubtful()`
(sin la marca `zenit.profile.autook:<usuario>`) vuelve a preguntar al abrir hasta que alguien entra con otro perfil (con PIN) o elige otra vez
«Al abrir». Además, en Mac/Windows «Entrar siempre como…» deshacía cualquier cambio de perfil al recargar la ventana.
Ajustes de audio y subtítulos por perfil (18-12): la tele guarda `zenit.subs` y Mac/Windows `zenit.language` (idioma de audio
y subtítulos forzados del MPV integrado) en la clave de siempre para el principal y en `…:usuario~perfil` para los demás
(helper `profileKey` copiado en `zenit-video.ts`, `zenit-subtitle-settings.tsx`, `zenit-language-settings.component.ts` y el
parche de `embedded-mpv-player.component.ts`). Son por aparato (no se sincronizan). En Mac/Windows el tamaño/color de
subtítulos de IPTVnator sigue siendo del ordenador. 18-12 también: en la tele, crear un perfil de peques (o pasar uno a
peques) sin categorías 👶 marcadas parecía no hacer nada: el aviso no se esperaba y la lista de perfiles se abría encima,
y Atrás cerraba el aviso tapado y dejaba el mando sin foco. Ahora `message()` se espera, `dialog()` (zenit-downloads.ts)
solo cierra con Atrás la ventana de encima y devuelve el foco a la que quede.
Probado en la nube (16-12): tele en Chrome con el panel de verdad en Node (KV en memoria) y dos «teles» a la vez;
escritorio con esbuild y un `window.electron` falso. Sin probar en aparato real.
Hora: `GET /api/clock` da `{now, tz}` (hora del Worker y `request.cf.timezone` de la conexión). La tele
(`apps/tv/src/zenit/zenit-clock.ts`) la usa para «acabas a las…» (`realNow()`, `clockText()`), porque hay teles
con la hora o la zona mal (en la de Cristian salía una hora de más), y avisa una vez al día si la tele va
desplazada más de 30 min. Deportes hoy («En directo», qué se enseña) y los recordatorios usan `appNow()`
(`apps/web/src/zenit-now.ts`), que en la tele es `realNow()` (`installClock` llama a `setNowSource`); en Mac/Windows
es la hora del ordenador. La guía de programación sigue usando la hora de la tele. Las horas de los textos de recordatorios («empieza a las…») van con `appTimeText()`/`appDay()`
(`zenit-now.ts`), que en la tele son `clockText()`/`dayText()` de `zenit-clock.ts` (15-12: en la tele de Cristian un
aviso decía «empieza a las 21:50» de un partido de las 20:50). Los recordatorios de «Mis equipos» avisan 5 min antes
(`SPORT_EARLY`; los de la guía, 1 min), porque la agenda puede traer la hora con unos minutos de más. (13-12: en la tele de Cristian el
Granada 16:15 no salía en directo y su aviso llegó a las 17:15 porque usaban la hora de la tele.)

### Códecs en la tele (diciembre 2026)

- Media3 usa primero los decodificadores del aparato y, si no tiene, los de FFmpeg que van en el APK.
  IPTVnator solo compila AC3; `apply.mjs` añade E-AC3, DTS, TrueHD, AAC, MP3/MP2, FLAC, ALAC, Opus,
  Vorbis (antes, series con DD+/DTS se veían mudas en aparatos sin esos códecs). Vídeo por software no
  hay (el de FFmpeg en Media3 no funciona aún).
- `ZenitVideo.java`: si una película/serie falla por el aparato (errores 4xxx de decodificador, 3003,
  5001) o ninguna pista de audio es reproducible, se abre en VLC / MX Player / Just Player si están
  instalados (Intent con `setPackage`, sin `<queries>`), por donde iba. Si no hay ninguno, la página
  avisa de que instalen VLC. Ojo: el otro reproductor ve la dirección del proveedor (su historial).
- Modo compatible (22-12-2026; un TV Box «6K» en el que fallaban Zenit y MaxPlayer pero no Ibérica, con «No se puede ver ahora
  mismo» y sin pasar a VLC): los fallos que no son claramente del servidor ni del decodificador (`isDoubtful`: 5001-5004 salida de
  audio, 1000, 1003, 1004, 2000, 3001) de películas y series se reabren UNA vez con `SafeRenderers` (audio por FFmpeg, solo PCM, sin
  Dolby/DTS directo por HDMI) y menos colchón (evento `safe`). Si también falla: los de audio van a VLC; en los demás, solo si el
  servidor da el vídeo (`served`), y si no, sigue el «Reconectando…» de siempre. Lo que arranca bien y el directo no cambian. El
  aviso lleva el código de Media3 («(código 5002)»). La causa en ese TV Box es una sospecha (Dolby por HDMI): sin probar en aparato.
- Código 2004 (23-12-2026; «Harry Potter y la piedra filosofal» en una TCL, y otras a varios clientes): el servidor contesta con un error
  HTTP a esa película. No pasaba a VLC porque VLC solo entraba con fallos del aparato. Ahora, solo en películas y series y solo cuando ya ha
  fallado: `ZenitVideo.rejected` la pide otra vez a los 1,5 s como VLC (`User-Agent`, conexión nueva) y, si tampoco pero a VLC sí se la da
  (`served`), la abre en VLC. Si no, la página (`recover` en `zenit-video.ts`): 1.º la dirección de ahora en la lista (`currentCopy`: los
  favoritos y «Seguir viendo» guardan el id y el formato de cuando se guardaron), 2.º ese vídeo en otro servidor del proveedor
  (`onOtherServers`, sin cambiar de servidor lo demás) y 3.º el aviso, ahora con lo que contestó el servidor: «(código 2004-404)».
  Para mirar qué contesta un proveedor: `probar-pelis.mjs` (carpeta `pruebas/` de los archivos del proyecto).
  Sospecha principal (sin confirmar): los dos primeros clientes tienen TCL (uno, 65C855) y la misma película va en una Xiaomi y en el móvil. El
  primer fallo sería del aparato (`doubtful`); el modo compatible la reabría al instante, el proveedor aún contaba la conexión anterior (la
  cuenta tiene una) y contestaba 2004, que tapaba el fallo de verdad y quitaba el paso a VLC. Ahora espera 1,5 s antes de reabrir (y 4 s la segunda vez) y, si tras un
  fallo del aparato el servidor sigue rechazando, va a VLC sin preguntar. El aviso enseña los dos: «(código 5001 y 2004-403)».
  Con la 77 (23-12, 23:36): la de Harry Potter ya arranca; «The Chosen - Los tres reyes» da **2004-429**, «demasiadas peticiones». Media3 repite lo
  que falla a 0, 1 y 2 s, y nuestros reintentos lo multiplicaban. `BusyPolicy` (solo películas y series, solo con 429) espera lo que diga
  `Retry-After` (máx. 20 s por vez) o 3, 6 y 12 s sin cerrar el vídeo (evento `busy`: aviso y sin el reintento de los 20 s); si no basta, una vez
  en otro servidor del proveedor y, si tampoco, aviso de esperar un minuto. El código lleva detrás los segundos que pidió: «(código 2004-429/60)».
- `zenit-servers.ts`: un servidor puesto en el panel con «:80» no se reconocía en las direcciones de vídeo de la tele (`new URL()` quita el
  :80), así que no había reintento ni cambio de servidor. `plain()` los iguala.
- Móvil/tablet Android (22-12-2026; antes solo estaba en la tele): reproduce el WebView, que no trae Dolby ni DTS. Si a los
  ~4 s de verse no hay audio (`audio-decode-notice.directive.ts` de IPTVnator), `zenit-android-sound.ts` manda `playNative`
  con `zenitExternal` y `MainActivity.zenitOpenExternal` lo abre en VLC / MX Player (`ZenitVideo.EXTERNAL`) o, si no hay
  ninguno, en `NativePlayerActivity` (lleva los decodificadores del APK). Películas y series solas, una vez por vídeo; en
  directo o en la ventana flotante, aviso con botón «Abrir con sonido». Al volver, VLC (`extra_position`) y MX
  (`position`) dicen por dónde iba y se guarda.
  También (pedido el 22-12) lo que no arranca (`failed`, diagnósticos que no son de red) y lo que suena sin imagen
  (`watchNoPicture`, `videoWidth` 0; así deja el WebView un HEVC que no puede). En lo que no arranca va `zenitCheck`: Android
  pide antes los primeros bytes (`ZenitVideo.served`) y, si el servidor no lo da, contesta null y queda el panel con botones.
  La prueba «keeps web recovery after Media3…» de IPTVnator falla a propósito: ese caso ahora pasa solo.

### Canales: HLS o TS (23-12-2026)

El «proveedor 2» anuncia `m3u8` y `ts`, pero al pedir `/live/…/ID.m3u8` redirige (302) y manda el vídeo en TS, no una lista HLS
(comprobado con su cuenta, H264 + AAC); con `.ts` va directo y con `Access-Control-Allow-Origin: *`. La tele siempre pide los
canales en `.ts` (`playableUrl`), así que no le afecta. La interfaz de Mac/Windows/móvil Android pide `.m3u8`: salía «El reproductor
del navegador reportó un error de reproducción» y el reproductor integrado del móvil también fallaba. Películas y series no usan esto.
Arreglo (`zenit-live-ts.ts` + `WebPlayerLiveAutoFormat` de IPTVnator): si un canal NO ha llegado a arrancar en HLS, se pide una vez en
`.ts`; el que arranca en HLS (proveedor 1) sigue igual. A partir de ahí «Abrir en el reproductor integrado» también usa el `.ts`. No
se recuerda entre canales: cada uno prueba antes el HLS. El MPV integrado no pasa por aquí. Probado en Chrome con la app del móvil
simulada y dos proveedores falsos; sin probar en aparato ni en Mac/Windows. Para mirar cómo da los canales un proveedor:
`probar-canales.mjs` (carpeta `pruebas/` de los archivos del proyecto; no enseña ni guarda la cuenta en el resultado).

## Pendiente

Por hacer (cuando el dueño avise, no antes):
- **App web para iPhone**: pública desde el 23-12-2026 y en `main` (antes, rama `iphone-http`). Va por http en `iphone.verzenit.com`
  y se añade a la pantalla de inicio desde Safari. Lo que ve la gente: la guía (`#iphone`), los bots (`g:iph`, `iph:d`, `iph:p`), el panel
  (`APP_RE`, `ZAPPS`, `APP_NAMES`) y las fotos `ayuda/iphone-*.jpg`. Si cambian los pasos, cambiarlos en la guía y en el bot.
  Antes estuvo aparcada (14-12): por https Safari no deja cargar el proveedor, que es http; aquel intento está en la rama `app-iphone`.
  La web del iPhone va por **http**, como la de las teles, en `iphone.verzenit.com`
  (Worker aparte `zenit-iphone`, carpeta `iphone/`; no toca `zenit-teles` ni el panel). Es la misma interfaz del móvil Android.
  - **Compilar**: workflow desde `main` con `iphone` en true y lo demás en false. Sube la web a R2 (`iphone/`) y el Worker la sirve:
    el dueño solo hace `npx wrangler deploy` si cambia `iphone/worker.js`. Hay que pedirle permiso para compilar.
  - **https**: Safari cambia http por https solo y, abierta desde la pantalla de inicio, se quedaba ahí. El Worker no sirve nada por
    https: siempre 302 a la misma dirección en http, y Safari se rinde. Confirmado en su iPhone (Safari 27.3).
  - `apps/web/src/zenit-iphone.ts`: por http no hay `crypto.subtle` ni `randomUUID` (se ponen), marca `window.__zenitIphone` y deja
    preparado un `<video>` en cada toque para que Safari deje que suene. Sin service worker.
  - `zenit-direct-xtream.ts`: lo que en la web normal pide el servidor de apoyo, aquí lo pide el iPhone al proveedor (CORS abierto).
  - Reproductor: siempre el HTML5. HLS y MP4, nativos de Safari (AirPlay, imagen en imagen); si el canal no arranca en HLS, `.ts` con
    mpegts.js; `.mkv` con `ZenitMkvSession`; lo que no puede (DTS, TrueHD), botón «Abrir en VLC».
  - **MKV** (`iphone/src/zenit-mkv.ts` → `zenit/iphone/zenit-mkv.js`, con `npm run build` en `iphone/`): el 96 % de sus películas.
    mediabunny (MPL-2.0) lee el MKV y aquí se escriben los trozos de MP4 para `ManagedMediaSource`, sin volver a codificar. Una sola
    conexión. Cosas aprendidas: imagen y sonido pueden no empezar a la vez (Safari se queda esperando: `skipGap`); al hacer sitio solo
    se puede borrar hasta antes de una imagen completa (si no, sigue el sonido con la imagen parada); con una completa cada 10 s no se
    puede esperar a la siguiente para mandar el trozo; la hora de descodificar se saca ordenando las de las imágenes.
  - `prueba.html` (en la misma dirección) mira varias películas y dice qué ha pasado con cada una.
  - Probado en Chrome a tamaño iPhone con panel y proveedor falsos. En su iPhone: canales, MP4 y MKV en las páginas de prueba.
    La app entera abre desde el icono de su iPhone (compilación 65); lo de abajo está probado solo en Chrome simulado.
  - **Repaso del 23-12-2026** (lo pidió tras usarla): siempre oscura (`settings.service.ts`); botón de categorías con icono de lista y
    palabra («Categorías», «Secciones», «Filtros»; también móvil Android); barra de arriba sin «Fuentes» y con los ajustes fijos a la derecha.
    - **Pantalla completa** (`zenit-iphone-fullscreen.ts`): el iPhone no la da a un elemento, solo a un `<video>` (y con los controles de Apple).
      Se imita con `popover` (capa de arriba) y CSS: en vertical, girada 90°; al tumbar el móvil con un vídeo puesto entra sola.
    - **Canales** (`zenit-live.ts`): primero `.ts` con mpegts.js, luego HLS de Safari (que espera varios trozos y por eso tardaba). Se reabre
      solo tras un corte (máx. 5), suelta la conexión a los 10 s en pausa y vuelve al volver a la app.
    - **Audio y subtítulos**: MKV por `zenit-mkv.ts`; los subtítulos de texto salen de `mkv-subs.ts` (se engancha al lector de
      mediabunny, que no los da: al subir de versión hay que comprobarlo). SRT y ASS sin estilos; los de imagen (PGS, VobSub), no.
      MP4 y HLS, por `video.audioTracks` de Safari (`zenit-native-audio.ts`).
    - **Toques** (`controls-surface.ts`): en su iPhone el `click` de un toque no dice que fue un dedo y el primero pausaba. Ahora el
      primero saca los botones y el segundo pausa (así lo pidió). En pantalla completa los ajustes salen a la derecha.
    - **Descargas** (`zenit-downloads-iphone.ts`): el botón abre Safari (`x-safari-https:`, iOS 17+) en `zenit/iphone/bajar.html`; lo que hay que bajar va detrás de # (no llega al Worker). La página lo baja a trozos de 16 MB en IndexedDB y da un archivo con su nombre; un vídeo negro evita que se apague la pantalla (sin wakeLock por http). La descarga normal de Safari se queda en «0 KB». El servidor va rápido unos 500 MB y luego a unos 2 MB/s. El MKV lleva dentro todos los audios y subtítulos. Acaba en Archivos → Descargas y se ve con VLC.
      Pasárselo a VLC (`vlc-x-callback://…/download`) no sirve: apunta la descarga y no baja nada (iPhone de Cristian, 23-12-2026). De uno en uno, sin lista ni «Descargar temporada».
    - **Ventana flotante**: Apple no la deja en las webs abiertas desde el icono (WebKit 303885). El botón lo explica y ofrece VLC.
- **Móvil: sincronizar** (23-12-2026, iPhone y móvil Android): `zenit-phone-db.ts` da a la sincronización del ordenador la misma forma de
  `window.electron.db…` sobre lo que guarda el móvil (localStorage e IndexedDB). Así van favoritos, «Seguir viendo», historial, categorías
  ocultas, perfiles, peques, Simkl, recordatorios y equipos. `dbGetAllCategories` falla a propósito si no hay ninguna: una lista vacía
  volvería a enseñar todas las ocultas en los demás aparatos. El historial del móvil guarda 150 (antes 50) y lo que se cae por ese tope
  no se cuenta como borrado. Android lo lleva desde la primera compilación con esto; sin probar en un Android.
  App nativa, si la web no vale: Apple Developer (99 al año) y TestFlight, con revisión de Apple y versiones que caducan.
- **Teles Samsung (Tizen) y LG (webOS)**: empezado el 23-12-2026 en la rama `teles-samsung-lg` y pasado a `main`
  esa noche, cuando el dueño decidió hacerlo público. LG de verdad: SIN probar (solo simulado).
  El dueño eligió que la gente entre con **Media Station X** (app gratis de las tiendas de Samsung y LG; que salga
  en España y en cada modelo está SIN comprobar): se escribe una dirección una vez y abre nuestra página.
  Instalar un paquete propio (.wgt/.ipk; IPTVnator ya los sabe hacer: `tv:package-tizen`, `tv:package`) pide modo
  desarrollador, en Samsung un certificato por tele y en LG se borra a las 1000 h si no se renueva: solo para probar.
  Condiciones: (1) el proveedor tiene que mandar CORS (`Access-Control-Allow-Origin`) en `player_api.php`: lo mira
  `teles/prueba-tele.html` de los archivos del proyecto, abierto en Chrome; (2) la página va por **http** (el
  proveedor es http) y `*.pages.dev`/`*.workers.dev` obligan a https: hace falta un dominio propio sin «Always Use
  HTTPS»; (3) la página lleva `ZENIT_KEY` dentro, igual que el APK, así que cualquiera que la descargue puede sacarla.
  Hecho: `zenit-webtv.ts` (detecta Samsung/LG, pregunta al proveedor con el «gateway» de IPTVnator), `zenit-subtle.ts`
  (cifrado sin `crypto.subtle`, que por http no existe; mismo resultado que WebCrypto) y `zenit-polyfills.ts`
  (Chromium 68). Sin descargas, grabaciones ni VLC; el vídeo es el `<video>` de la tele.
  23-12: con el servidor principal del dueño la prueba (1) dice SÍ VALE.
  Entrada: `teles/worker.js` es un **Worker aparte** (`zenit-teles`; el panel no sirve porque Pages obliga a https)
  con `/msx/start.json` → `/msx/abrir.json` → `link:http://<dominio>/`, y la app sale de `teles/` en el bucket R2.
  La sube el trabajo `teles` del workflow (desmarcado por defecto) con `publish.mjs --teles`, sin tocar las demás apps.
  Para probar sin dominio: `node teles/prueba-mac.mjs` en el Mac hace de dirección para las teles de su wifi.
  Teles de antes de 2022: `html.zenit-nogap` (márgenes en vez de `gap`) y nada de `inset`. «Lo emitido» pide `.m3u8`.
  Panel: `samsung|lg` en `APP_RE` y nombres en el admin (sin publicar).
  Probado por http con panel falso y servidor de pruebas: en Chrome (agente de Samsung) entrar, menú, películas, avanzar,
  Atrás, canal en directo (HLS) a pantalla completa y cambiar de canal; en Chromium 68 (como una LG de 2020) entrar y las
  pantallas, sin vídeo. En la **Samsung del dueño** (~6 años, compilación 53, desde Media Station X con `prueba-mac.mjs`,
  medido en su vídeo): canal nuevo en ~2 s, película y episodio en ~3 s, avanzar y Atrás bien, con sonido. Se deja HLS
  (más estable que el `.ts` continuo). Tras ese vídeo: horas en 24 h (su navegador va en inglés: `spanishDates`), «--:--»
  mientras carga una película y trazo en los botones enfocados. SIN probar: LG, «lo emitido» y el sonido Dolby.
  LG: `deviceServiceLocator` no usa el bus de webOS si la página va por http(s) (el servicio propio solo existe
  instalando el .ipk; sin esto la lista no cargaba en una LG simulada con `PalmServiceBridge`).
  **Audio y subtítulos** (`zenit-webtv-video.ts`): el `<video>` de Samsung no enseña los subtítulos que van dentro del
  fichero, así que películas y series van por **AVPlay** (`$WEBAPIS/webapis/webapis.js`, lo da la tele) usando el mismo
  camino que Android (`adoptVideo`/`releaseVideo` en `zenit-video.ts`); los subtítulos los pinta la página. Si AVPlay no
  está o falla al abrir (12 s), sigue el `<video>` de siempre. Directo y «lo emitido»: `<video>`, audio con `audioTracks`.
  Canales con varios audios (fútbol con la radio): en `.m3u8` puede que la tele no los vea todos (en Android pasaba);
  «Buscar otros audios» del menú Audio reabre ESE canal en `.ts` con AVPlay (si falla, `.m3u8`, y si no, el `<video>`) y
  se recuerda hasta cerrar la app. Los demás canales no cambian. No se hace solo para no alargar el cambio de canal.
  AVPlay no admite órdenes mientras abre o salta (`busy`), y no dice qué subtítulos son «forzados»: no se ponen solos.
  Los subtítulos de imagen (PGS) no los da. LG: pistas por `luna://com.webos.media` (sin documentar por LG).
  Probado solo con AVPlay y LG simulados en Chrome. FALTA confirmar en la Samsung del dueño que AVPlay está disponible
  entrando por Media Station X, y después cambiar en la guía «no se puede elegir el audio y los subtítulos».
  Resultado en su Samsung (compilación 57, fotos del 23-12): el audio se elige bien con `audioTracks` (español = «esa»), pero
  entrando por Media Station X **no hay AVPlay**, así que no salían subtítulos. Plan B (`zenit-mkv-subs.ts`): se leen del
  propio .mkv con peticiones `Range` de ~2 KB por frase, usando el índice (Cues); también dice cuáles son forzados. Solo
  empieza al abrir el menú Subtítulos. Necesita que el servidor dé CORS y trozos (206) en `/movie/` y `/series/`, y que
  deje pedirlos mientras se ve: SIN comprobar; el menú enseña abajo lo que ha pasado. También .mp4 (mov_text, índice `moov`). No vale para subtítulos de
  imagen. `publish.mjs --teles` pide AVPlay al cargar la página, por si así la tele sí lo da.
  **Canales que se quedan parados** (visto por el dueño en su Samsung con la compilación 55; en Android no pasa porque ya
  se vigilaba): `watchLive` en `zenit-webtv-video.ts` vuelve a abrir el canal si la hora o los fotogramas no avanzan en
  8 s (luego 16, 32 y 60), o si el directo «acaba» o falla tras haberse visto; también mira si se ha caído el servidor.
  Tiempos medidos en su vídeo (55): primer canal ~4,8 s, los siguientes 1,6 a 2,4 s. Se deja así.
  **Proveedor 2**: anuncia HLS, pero `/live/…/ID.m3u8` redirige a un `.ts` (comprobado el 23-12 desde el Mac del dueño).
  Si un canal no llega a verse (falla, o 12 s sin nada) se prueba en `.ts` y, en Samsung, por AVPlay (`nextWay`). El
  servidor que solo va en `.ts` se apunta en `zenit.live.ts` (localStorage) para abrir los demás directamente; el que ha
  dado algún canal en `.m3u8` no se apunta, así que el proveedor 1 no cambia. Solo simulado, sin probar en una tele.
  Media Station X enseña «Link Validation» (Continue/Cancel) cada vez que abre un enlace: se quita en la tele, una vez,
  en Settings → Validate Links → No. Va en la guía ANTES de Start Parameter. La sesión se queda guardada al apagar.
  Dominio: **verzenit.com** (en `teles/wrangler.toml`; se publica con `npx wrangler deploy`). Las fotos de
  la guía y del bot salen del vídeo del dueño: `panel/public/ayuda/samsung-*.jpg`.
- En su Samsung (Tizen 5.5, compilación 58) pedir trozos falla (`Failed to fetch`: `Range` obliga a una pregunta previa que
  el servidor no contesta). Desde la 59, antes se piden los subtítulos sueltos que sacan muchos paneles Xtream:
  `/subtitle/usuario/clave/N/ID.srt` (N = 0, 1, 2…; película o capítulo), petición normal, sin gastar conexión; el idioma
  se adivina por el texto. Si no hay, trozos del fichero y, si no, trozos en la dirección a la que salta el servidor.
  Compilación 59 (fotos): el servidor no tiene los sueltos (404), no deja trozos ni con salto, y `webapis.js` carga sin AVPlay.
- **«Ver con subtítulos»** (desde la 60, solo Samsung entrando por Media Station X): `zenit-msx.ts` apunta en `localStorage`
  qué película es y por dónde va, avisa al Worker (`/msx/vuelvo`, 45 s, sin datos) y hace `history.back()`. Media Station X
  vuelve a pedir `abrir.json`, que entonces trae `ready` → `zenit/msx/puente.html` (plugin, lo sube `publish.mjs --teles`):
  abre el vídeo con el reproductor de Media Station X (AVPlay), elige pistas (`tizen:track:text`) y al salir vuelve a Zenit
  con la posición (`backFromMsx`). El botón sale solo si la página trae `?msx=1`, que lo pone el Worker nuevo: si no se ha
  publicado, nada cambia. En teles de 2025+ (Chromium 115+) el plugin puede no ver ese `localStorage`: SIN comprobar.
  Documentación de Media Station X: github.com/benzac-de/msx-knowledge-base.
  **Funciona en la Samsung del dueño** (compilación 61, vídeos del 23-12): unos 7 s desde que se pulsa hasta la imagen, por
  donde iba. AVPlay sigue diciendo que está puesto el primer subtítulo aunque enseñe otro: el plugin apunta lo elegido
  (`textOn`, `audioOn`). Desde la 62, primer botón = subtítulos y segundo (el de volver a empezar) = audio; el último
  subtítulo elegido se recuerda en `zenit.msx.elegido`, y si el servidor no deja leer ficheros se recuerda 7 días
  (`zenit.subs.sinleer`) para que «Ver con subtítulos» salga al momento.
  En la 62 la marca seguía mal: Media Station X reutiliza el panel anterior. Desde la 63, `reuse: false` y
  `[release:panel|panel:request:…]`. Caben 6 filas por página: con más, dos columnas, y primero el idioma de Ajustes.
  Si se cerraba y abría Media Station X antes de 45 s, salía «Volver a Zenit Play» un momento (seguía el aviso de
  `/msx/vuelvo`): desde la 64 el plugin lo quita al llegar (`/msx/listo`, hace falta publicar el Worker).
  Bot de ayuda: guía `g:msx` (mismos pasos y fotos que la guía), `msx:s` (audio y subtítulos) y `msx:p` (problemas).
  Si cambian los pasos, cambiarlos en los dos sitios.

Hecho el 12-12-2026 (pedido ese día): **Deportes hoy** en Inicio, **recordatorios** desde la guía, **canal
anterior**, **avisos desde el panel**, **caducidad de la línea** y **tiempo límite en el modo peques**. Todo en
tele, Mac y Windows, y en la guía. Para que salga «Deportes hoy» hay que poner la dirección del Worker de la
agenda en el admin del panel (tarjeta «Agenda deportiva», «Guardar y probar»; ya puesta).

Hecho después, el mismo día: recordatorios en la cuenta (avisan en todos los aparatos; cada aparato avisa una
vez, también al abrir la app si el programa ya empezó), **⭐ Mis equipos** en Deportes hoy (sus partidos salen
primero y se pone solo un recordatorio, que no vuelve si se quita; en modo peques no avisa) y tiempo del modo
peques sumado entre aparatos.

Limitaciones conocidas:
- Deportes hoy en Mac/Windows solo abre el canal con listas Xtream (con «URL completa» M3U enseña la agenda
  pero no encuentra los canales). En la tele vale para las dos.
- Recordatorios: solo avisan con la app abierta (no hay notificación del sistema con la app cerrada; el dueño
  prefirió dejarlo así). Llegan a otro aparato con la sincronización (tele: hasta ~15 min; escritorio: 20 s
  tras el cambio, y al abrir la app).
- Deportes hoy: los canales con la palabra «bar» (LaLiga TV Bar) van después de los demás del mismo evento
  (`preferredChannels`/`channelForEvent`); solo se usan si no hay otro en la lista.
  16-12: un canal de bares guardado a mano para un nombre que no es de bares («M+ LaLiga» → «LaLiga TV Bar», p. ej.
  de «Buscar otro canal…», que antes lo guardaba con el primer nombre del evento) se ignora (`savedHit`); lo buscado
  a mano se guarda con el nombre del evento que encaja (`agendaNameFor`). «M LaLiga», «M. LaLiga», «MLALIGA», «MOV
  LALIGA» y «M＋» (NFKD) cuentan como Movistar. Su lista llama a Movistar LaLiga «M Laligatv FHD OP1/OP2», «M Laligatv SIN
  Delay FHD», «M Laligatv SD (conexiones Lentas)» y a DAZN «DAZN Laliga FHD OP1»: «laligatv» pegado se separa. Liga de Campeones: «M+ LIGA DE Campeones 3 FHD OPC 1»: «OP1»/«OPC 1»/«Opción 2» se quitan (antes el «1» suelto
  contaba como número de canal y no encajaba con «M+ Liga de Campeones 3»). Si acaba en el de bares teniendo otro, sale un aviso (`fellBackToBar`).
- Mis equipos, avisos Sí/No (13-12): `sports.notify` (falta = sí), `favoriteAlerts`/`setFavoriteAlerts`; con No los
  recordatorios con `team` no avisan (`setReminderSkip` en `zenit-reminders.ts`), pero se siguen creando.
- Deportes hoy, «Cambiar canal» (13-12): mantener OK en la tarjeta (tele; `toggleFavorite` de `zenit-remote.ts` lanza
  `zenit-sport-long`) o «⇄ Cambiar canal»/clic derecho (escritorio). Opciones: `eventChannelOptions`; al elegir,
  `preferChannel` guarda el canal para ese nombre y lo pone primero en `sports.prefer` (vale para todos los eventos con
  ese nombre y va por encima de la regla de «bar»).
- «A continuación» (13-12): en la tele arriba solo «A continuación · en 2 min» y el círculo, y el título va con su código
  («T1 · E3 · título», hasta 2 líneas; `episodeCode` de `watch-state.ts` usa «T» en toda la tele); estilos en `zenit-tv.css`
  (un solo marco dorado, sin el `outline` general de foco). Escritorio: `player-up-next-card.component.*` (código «T1 · E3»
  sacado de «S01E03», título en 2 líneas). Aviso de actualizar en la tele: sin `disabled` (perdía el foco), barra de
  descarga y como mucho 6 novedades («…y N más»), porque con el mando no se puede bajar por la lista.
- Mis equipos: el nombre se compara con los equipos de la agenda («Real Madrid» también marca «Real Madrid
  Castilla»); en eventos sin dos equipos, con el título.
- Actualizar en la tele: en alguna tele el instalador de Android no se veía a la primera (había que pulsar
  otra vez). Desde la compilación 18, si a los 4 s la app sigue con el foco se vuelve a abrir solo (hasta 2
  veces) y el botón pasa a «Abrir el instalador» sin volver a descargar. Sin probar en aparato.
- Canal anterior en el escritorio usa los «vistos recientemente» de IPTVnator (se apuntan al confirmar que el
  canal se ve, así que tarda unos segundos en contar el canal nuevo).
- Tiempo del modo peques: cuenta el tiempo con la app a la vista en modo peques (no solo con vídeo). Lo de otros
  aparatos llega al sincronizar (cada 10–15 min), así que entre dos teles puede pasarse unos minutos.

Sin probar en aparato real (solo en simulador o pruebas): el cambio automático de servidor (probado en el
simulador de la tele y con Video.js; MPV integrado sin probar), el modo peques en Mac/Windows y todo lo del
12-12-2026 (Deportes hoy, avisos y tiempo del modo peques probados en la interfaz de la tele en Chrome con un
panel falso; en el escritorio, los módulos con esbuild y un `window.electron` falso; recordatorios y el botón ≡
sin probar en aparato).

Agenda deportiva (Worker de Telegram en otra cuenta de Cloudflare, fuera de este repo; código copiado en
`~/Downloads/panel-reproductor/agenda-worker.js` del Mac, v58.6, ~6000 líneas; el dueño lo pega y despliega
a mano). Causas ya vistas: `detectarDeporte()` manda a «Natación» todo lo que dice «saltos/trampolín»
(saltos de esquí) y no hay grupo «Deportes de invierno»; el hockey patines en «Tenis» parece venir de la
disciplina RTVE asignada al enriquecer (`enriquecerGenericosConProgramacionRtve`). Fallos vistos el
12-12-2026 — saltos de esquí y
combinada nórdica en «Natación», hockey patines en «Tenis», LaLiga EA Sports con 6 min de menos (13:54,
16:09, 18:24), títulos repetidos o cortados (RTVE), pádel sin jugadores, mucho invierno en «Otros».
