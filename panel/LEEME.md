# Panel de Zenit Play (Cloudflare Pages)

Dirección: **https://zenit-play-app.pages.dev** — panel en **/admin**.

- `public/_worker.js`: el servidor. Guarda y reparte datos cifrados; no se conecta nunca a ningún proveedor.
- `public/admin/`: el panel. Cifra y descifra en tu navegador con tu clave.
- `public/index.html`: página que ve quien entra en la dirección principal ("usa la app").

## Instalar (una vez)

```bash
npm install
npx wrangler pages project create zenit-play-app --production-branch main
npx wrangler pages secret put ADMIN_PASSWORD --project-name zenit-play-app
openssl rand -hex 32          # copia el resultado para el siguiente
npx wrangler pages secret put SESSION_SECRET --project-name zenit-play-app
npx wrangler pages deploy --branch main
```

Después entra en `/admin`, genera tu **clave de cifrado**, guárdala en tu gestor de contraseñas y
añádela en GitHub como secreto **ZENIT_KEY** (repositorio zenit-play → Settings → Secrets and variables → Actions).

## Actualizar el panel

```bash
npx wrangler pages deploy --branch main
```

## Segunda entrada (otra persona con sus propios usuarios)

Con la misma dirección `/admin`, pero con otra contraseña, otra persona lleva **sus** proveedores y usuarios. Empieza
vacío, no ve ni puede cambiar los tuyos, y tú no ves los suyos en tu entrada (para verlos, entra con su contraseña).
Sus usuarios entran en las mismas apps. Solo tiene «Proveedores», «Nuevo usuario», «Importar» y «Usuarios»: las
versiones, los avisos y la agenda son de la entrada principal, y los avisos «para todos» no les llegan a sus usuarios.
Los bots no tocan sus cuentas. Un nombre de usuario no puede estar en las dos entradas.

```bash
npx wrangler pages secret put ADMIN2_PASSWORD --project-name zenit-play-app
npx wrangler pages deploy --branch main
```

La primera vez, en su navegador, pide la clave de cifrado (la misma del panel). Para quitarle el acceso, borra el secreto
y vuelve a publicar; sus usuarios siguen funcionando.

## Base D1 (para muchos usuarios, gratis)

KV solo admite unas 1.000 escrituras al día en el plan gratis. La sincronización de favoritos,
historial y "por dónde vas" (y el último acceso) puede ir a una base D1, que admite 100.000 al día.
Una vez, desde esta carpeta:

```bash
npx wrangler d1 create zenit-sync --location weur --binding SYNC --update-config
npx wrangler pages deploy --branch main
```

Con D1 también va ahí la hora de cada inicio de sesión, así que entrar en la app no gasta escrituras de KV.
También van a D1 (tabla `notes`) los intentos fallidos, a quién vio el bot viendo algo y las sugerencias del bot de ayuda.
Si KV llega a su tope del día (se pone a cero a las 00:00 UTC), entrar sigue funcionando y las cuentas nuevas se
guardan en D1 y pasan solas a KV cuando se puede; cambiar una cuenta que ya existe sí tiene que esperar.
El primer comando añade solo el bloque `[[d1_databases]]` a `wrangler.toml`. Lo que ya estaba
guardado en KV se sigue leyendo; cada usuario pasa a D1 en cuanto vuelve a sincronizar.

## Descargas de las apps (R2, en vez de Dropbox)

El panel sirve las apps desde un bucket R2 de Cloudflare (gratis hasta 10 GB, sin coste por descarga):

- `https://zenit-play-app.pages.dev/tv` → el `.apk` de Zenit Play (para Downloader o el navegador).
- `https://zenit-play-app.pages.dev/descargar/<archivo>` → cualquier archivo del bucket (también otras APK tuyas).

El enlace no cambia nunca: al subir una versión nueva con el mismo nombre, se descarga la nueva.

Una vez, desde esta carpeta:

```bash
npx wrangler r2 bucket create zenit-descargas --location weur --binding DESCARGAS --update-config
npx wrangler pages deploy --branch main
```

Subir o sustituir un archivo a mano (hasta 300 MB; también se puede arrastrar en Cloudflare → R2 → zenit-descargas):

```bash
npx wrangler r2 object put zenit-descargas/Zenit-Play-Android.apk --file ~/Downloads/Zenit-Play-Android.apk --remote
```

Para que GitHub suba las apps solo al compilar: Cloudflare → R2 → «Manage API tokens» → crear token con
«Object Read & Write» para `zenit-descargas`, y en GitHub (Settings → Secrets and variables → Actions) los
secretos `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` y `R2_SECRET_ACCESS_KEY`. Con ellos ya no se usa Dropbox.

**Aviso de versión nueva**: las apps lo enseñan como mucho una vez al día. Si una versión es obligatoria (algo
dejó de funcionar), en el admin → «Versiones de las apps» marca **Importante** en esa app y pulsa «Guardar
versiones»: quien tenga una más antigua lo verá cada vez que abra la app hasta que actualice. Solo lo entienden
las apps de la compilación 45 en adelante.

## Qué sabe Cloudflare

- Sí: el nombre que pongas a cada proveedor, su tipo y número de servidores, cuándo entra cada usuario y su IP.
- No: servidores, usuarios ni contraseñas de los proveedores, nombres de usuario de Zenit Play, notas.
  La contraseña de login llega transformada desde la app.
- Excepción: si activas el **bot de altas** (abajo), sus secretos sí guardan las claves de Ibérica y MaxPlayer y la
  clave de cifrado del panel, y el bot habla con Ibérica y MaxPlayer.

## Agenda deportiva y avisos

- **Deportes hoy** (Inicio de las apps): en el admin, tarjeta «Agenda deportiva», pega la dirección de tu
  Worker de la agenda (la de `workers.dev`, sin `/events`) y pulsa «Guardar y probar». El panel la pide
  como mucho cada 15 minutos. Sin dirección, las apps no enseñan «Deportes hoy». De cada agenda guarda los nombres de
  los equipos, para que en las apps se puedan elegir en «Mis equipos» aunque ese día no jueguen.
- **Avisos**: tarjeta «Avisos para los usuarios». Para todos o para los usuarios que marques en la lista.
  Sale en todas las apps, una vez en cada aparato, hasta que pulsan «Entendido». En «Se ve durante» puedes elegir
  «Hasta el día que yo elija»: ese día se ve entero y a las 00:00 del siguiente (hora de España) ya no le sale a nadie.
- **Buscar usuarios**: encima de la lista de usuarios. Busca al escribir en todo lo que se ve de cada fila
  (usuario, nota, proveedor y usuario de la línea, servidor, caducidad, aparatos, compilación), sin importar
  acentos ni mayúsculas; varias palabras deben estar todas. El desplegable filtra por activos, bloqueados,
  caducan en 7 días, nunca han entrado o con versión antigua. El tercer desplegable deja ver solo los de un proveedor (o los de URL propia). «Seleccionar todos» marca solo los que se ven.
- **Importar muchos usuarios**: tarjeta encima de la lista de usuarios. Sube el archivo exportado de otro panel
  («Backup Users»: CSV, TXT o JSON; el Excel solo si en realidad es una tabla HTML, si no, cópialo y pégalo) o pega
  la lista (`usuario;contraseña` por línea, o copiada de Excel). Elige qué columna es el usuario, la contraseña y la
  nota (las adivina por el nombre: username, password, notes…), el proveedor y el servidor. Cada fila se crea con
  «mismo usuario y contraseña que en el proveedor». Se saltan los que ya existen, los repetidos y las contraseñas de
  menos de 4 letras. Todo se lee y se cifra en el navegador; cada usuario es 1 escritura de KV (plan gratis: unas
  1.000 al día, así que con más de 900 haz el resto otro día: volver a importar el mismo archivo salta los creados).

## Bot de Telegram para altas (Ibérica + MaxPlayer + Zenit)

Desde Telegram creas, extiendes, cambias usuario o contraseña, desactivas y borras un cliente **a la vez** en
Ibérica, en MaxPlayer y en Zenit (mismo usuario y contraseña, en el proveedor que digas). También ves tus
clientes (todos, activos, caducados, demos, los que caducan antes), buscas por usuario o nota y ves el saldo.
Los usuarios y contraseñas aleatorios no llevan l minúscula, I mayúscula, 0 ni O/o.
Al **cambiar el usuario** (solo o junto con la contraseña) la cuenta queda como nueva, porque suele ser para otra
persona: en Zenit se borran perfiles, favoritos, historial y «Seguir viendo»; en MaxPlayer (su API no deja borrar
perfiles) se crea una cuenta nueva con los mismos límites de aparatos y perfiles y se borra la vieja (si no se puede
crear, se cambia la vieja como antes y el bot lo avisa). Después pregunta si quieres cambiar la nota: la escribes directamente, o pulsas «Dejarla como está». Cambiar solo la
contraseña no borra nada.
**🕘 Últimos cambios** (en el menú): las 10 últimas cuentas que has creado o cambiado con el bot, con su usuario, su nota,
qué cambiaste y cuándo; pulsas una y se abre su ficha. No guarda contraseñas. Si escribes algo cuando el bot no lo
esperaba, te avisa de que no lo ha guardado.

**Ojo:** es lo único del panel que guarda en Cloudflare claves del proveedor y la clave de cifrado (como
secretos). Sin esos secretos, el bot no hace nada y el panel funciona como siempre.

Ponerlo en marcha (una vez, en Terminal dentro de la carpeta del panel):

1. En Telegram, habla con **@BotFather** → `/newbot` → copia el token.
2. Pon los secretos (cada orden pide el valor; pégalo y pulsa Intro):
   ```
   npx wrangler pages secret put BOT_TOKEN --project-name zenit-play-app     # el token de @BotFather
   npx wrangler pages secret put BOT_SECRET --project-name zenit-play-app    # inventa una cadena larga
   npx wrangler pages secret put ZENIT_KEY --project-name zenit-play-app     # la clave del panel
   npx wrangler pages secret put XM_URL --project-name zenit-play-app        # Ibérica: «API Endpoint» entero
   npx wrangler pages secret put XM_KEY --project-name zenit-play-app        # Ibérica: «API Key»
   npx wrangler pages secret put MP_TOKEN --project-name zenit-play-app      # MaxPlayer: clave mpk_… (crea una solo para el bot)
   npx wrangler pages secret put MP_DOMAIN --project-name zenit-play-app     # MaxPlayer: «Domain ID» (Dominios)
   npx wrangler pages secret put BOT_PROVIDER --project-name zenit-play-app  # nombre del proveedor en Zenit, p. ej. Prov 1
   ```
3. Publica el panel (`npx wrangler pages deploy --branch main`) y abre en el navegador
   `https://zenit-play-app.pages.dev/api/telegram/setup?secret=<tu BOT_SECRET>`. Debe decir «activado».
4. Escribe al bot: te contesta con **tu ID de Telegram**. Ponlo con
   `npx wrangler pages secret put BOT_CHAT_ID --project-name zenit-play-app` (varios, separados por comas) y
   vuelve a publicar. Desde ese momento el bot solo te obedece a ti.

**Mensajes para el cliente** (reenvíalos con «Ocultar remitente»):
- Si te pregunta cuál era su usuario y contraseña: en su ficha, **📋 Datos de la cuenta para el cliente**. Un solo mensaje con
  usuario, contraseña y caducidad, nada más.
- Cuando le caduca mañana: en el menú, **⏰ Aviso de caducidad**. Salen los que caducan mañana (sin pruebas, demos ni
  desactivados); pulsas uno y te da el mensaje. También está en su ficha ese día.
  Para cuentas que no llevas en el bot (P2PTV…), **🧩 Otra cuenta (P2PTV…)** da el mensaje directamente.
- Al crear una línea con la nota «Disponible prueba usuario», el bot te deja el **mensaje de prueba de 24 h**.
  Si va a ser Zenit Play, primero pregunta qué aparato es (Fire TV, Xiaomi, Google TV o Android TV) y te da solo el mensaje
  del **modo desarrollador**. Cuando el cliente lo tenga, pulsa **✅ Ya es desarrollador** y salen los pasos de instalar.
- Cuando contrata: en su ficha, **✅ Ha contratado** (quita «Disponible prueba» de la nota en Ibérica y Zenit), amplía con
  ⏩ Extender las veces que haga falta y pulsa **✉️ Bienvenida**: datos + aviso de la segunda app + presentación de Zenit Play en Samsung, LG y iPhone, enlaces (canal,
  @DigitalTVAyudaBot, agenda), un mensaje de gracias y, el último, la ventaja por recomendación. **✉️ Renovación**: datos + recordatorio corto de los enlaces (canal, asistente, agenda) + gracias + recordatorio de la ventaja.
- Al crear una línea sin «prueba» en la nota sale la bienvenida directamente. El enlace de invitación del
canal va en un secreto (no en el código, que es público):
`npx wrangler pages secret put CANAL_URL --project-name zenit-play-app`.

**Mes gratis por recomendación**: al extender con un plan de 1 mes, el bot pregunta «¿Es por una recomendación?». Si
dices que sí, pide el nombre de quien contrató, amplía y te prepara el mensaje «🎁 ¡Tienes 1 mes gratis!» con la fecha nueva.

**Canales xxx**: en la ficha, «🔞 Quitar canales xxx» / «🔞 Poner canales xxx» (Ibérica, `add_special_bouquets`).
Cambia la línea, así que vale para todas las apps. Necesita que tu grupo de revendedor tenga «Enable Adult».

Comandos: /crear, /demo, /clientes, /caducan, /extender, /estado, /buscar, /saldo, /menu. La lista sale ordenada por lo
que le queda a cada línea (primero las caducadas) y dice cuántos están viendo ahora.
En la ficha de cada cliente sale si está conectado y qué canal ve (y con qué app), o si no, cuándo fue su
última conexión y qué vio, más la última vez que abrió Zenit Play. Lo que ve y su última sesión salen de los
registros de conexiones de Ibérica: si tu cuenta no tiene ese permiso, solo sale «conectado» o la última conexión.

## Bot de ayuda para clientes

Bot de Telegram **público** (aparte del de altas) para que tus clientes resuelvan solos las dudas de siempre, con
botones: 🚨 avisos de incidencias, 🛠 «Tengo un problema» (cortes, una peli que no se ve en Ibérica o Zenit, no
me deja entrar), 📱 qué app usar según el servicio (IPTV o P2PTV) y el aparato, ⬇ cómo instalar cada app paso a
paso con fotos (Downloader, MaxPlayer con su vídeo, VLC en Ibérica), la guía de Zenit Play y 💬 hablar con
Digital TV Premium (@digitaltvpremiumtv). No guarda nada de quien lo usa y no habla con ningún proveedor.

Las fotos y el vídeo están en `public/ayuda/` (Telegram los coge de la web del panel). Los textos, códigos de
Downloader y enlaces están en `_worker.js`, sección «bot de ayuda para clientes».

Antes de los pasos de una app de Downloader, pregunta el aparato: el primer paso es ponerlo en **modo desarrollador** (`DEV_MODE`,
lo mismo que manda el bot de altas en las pruebas) y se sigue con «Siguiente ▶». Quien ya lo hizo, o tiene un móvil, se lo salta.

**Avisos**: en el bot de altas, botón **📣 Avisos a clientes** (o `/avisos`) → «➕ Nuevo aviso» y escribes el texto.
En el bot de ayuda el botón pasa a «🚨 Avisos ahora (1)». Cuando se arregle, pulsa «✅ Resuelto» y vuelve a
«✅ Avisos: todo funciona».

**Enviar ayuda a un cliente**: en el bot de altas, botón **🔗 Enviar ayuda a un cliente** (o `/ayuda`). Eliges el aparato y la
app (o el problema, qué TV Box comprar, un partido…) y te da el mensaje listo para reenviar, con un enlace que abre el bot de
ayuda justo en esa pantalla: `https://t.me/DigitalTVAyudaBot?start=zenit-iphone`. Están en `HELP` y `HELP_DEVICES`
(`_worker.js`). No cambies las claves (lo que va detrás de `start=`): dejarían de valer los enlaces ya mandados.
Si a alguien no le sale «Iniciar» (pasa en Telegram para Mac cuando ya había usado el bot), el mensaje le dice qué escribir: «zenit lg».

Ponerlo en marcha (una vez):

1. En Telegram, **@BotFather** → `/newbot` → nombre (p. ej. «Ayuda Digital TV Premium») y usuario (acabado en
   `bot`) → copia el token. Ahí mismo puedes ponerle foto con `/setuserpic`.
2. En Terminal, dentro de la carpeta del panel:
   ```
   npx wrangler pages secret put AYUDA_TOKEN --project-name zenit-play-app    # el token del bot de ayuda
   npx wrangler pages deploy --branch main
   ```
3. Abre en el navegador `https://zenit-play-app.pages.dev/api/ayuda/setup?secret=<tu BOT_SECRET>` (el mismo
   BOT_SECRET del bot de altas). Debe decir «activado».
4. Fija el enlace del bot (`https://t.me/<usuario del bot>`) en tu canal y mándalo cuando alguien pregunte.

**Ideas y fallos**: botones «💡 Ideas o mejoras para Zenit Play» (una idea, o algo que arreglar) del bot de ayuda. El cliente escribe (o manda una captura);
te llega a @ZenitControlBot con su nombre y un botón **↩ Responder**: lo que escribas le llega por el bot de ayuda.
Máximo 5 mensajes por persona al día.

Comandos del bot de ayuda: /menu, /avisos, /problema, /apps, /instalar.

### Mensajes para clientes de P2PTV

Las cuentas de P2PTV no se crean desde Zenit Control, pero el bot te prepara sus mensajes: **🧩 Mensajes P2PTV** → Bienvenida o Renovación → escribe usuario, contraseña, paquete y fecha de caducidad (ej. 15/12/2027). Bienvenida = datos + apps con sus códigos + enlaces + gracias + meses gratis; Renovación = datos + recordatorio corto de los enlaces + qué apps usar (principal y secundaria) + gracias + meses gratis. Los códigos salen de `DL_APPS` (los mismos que enseña el bot de ayuda).

**🎁 1 mes gratis (por recomendación)**: pide el nombre de quien contrató y la nueva fecha de caducidad, y prepara el mismo mensaje «¡Tienes 1 mes gratis!» de IPTV. El mes en P2PTV lo sumas tú: el bot no toca esas cuentas.

**⏰ Aviso de caducidad**: da directamente el mensaje de que mañana le caduca, sin pedir datos.

### APK de P2PTV en el bucket (descarga directa y códigos propios)

Si subes las APK al bucket R2 `zenit-descargas` con estos nombres exactos, el bot de ayuda enseña solo un botón «📲 descarga directa» para el móvil o la tablet Android en «Apps de P2PTV»:

`ott-p2ptv.apk`, `neweden.apk`, `p2p-v8.apk`, `neweden-vod.apk`, `edt-vod.apk`

Quedan en `https://zenit-play-app.pages.dev/descargar/<nombre>`. Con esas direcciones puedes crear códigos de Downloader propios: como el código apunta siempre al mismo nombre, para actualizar una app basta con subir la APK nueva con el mismo nombre.
