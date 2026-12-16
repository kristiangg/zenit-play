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

## Base D1 (para muchos usuarios, gratis)

KV solo admite unas 1.000 escrituras al día en el plan gratis. La sincronización de favoritos,
historial y "por dónde vas" (y el último acceso) puede ir a una base D1, que admite 100.000 al día.
Una vez, desde esta carpeta:

```bash
npx wrangler d1 create zenit-sync --location weur --binding SYNC --update-config
npx wrangler pages deploy --branch main
```

Con D1 también va ahí la hora de cada inicio de sesión, así que entrar en la app no gasta escrituras de KV.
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

## Qué sabe Cloudflare

- Sí: el nombre que pongas a cada proveedor, su tipo y número de servidores, cuándo entra cada usuario y su IP.
- No: servidores, usuarios ni contraseñas de los proveedores, nombres de usuario de Zenit Play, notas.
  La contraseña de login llega transformada desde la app.

## Agenda deportiva y avisos

- **Deportes hoy** (Inicio de las apps): en el admin, tarjeta «Agenda deportiva», pega la dirección de tu
  Worker de la agenda (la de `workers.dev`, sin `/events`) y pulsa «Guardar y probar». El panel la pide
  como mucho cada 15 minutos. Sin dirección, las apps no enseñan «Deportes hoy». De cada agenda guarda los nombres de
  los equipos, para que en las apps se puedan elegir en «Mis equipos» aunque ese día no jueguen.
- **Avisos**: tarjeta «Avisos para los usuarios». Para todos o para los usuarios que marques en la lista.
- **Buscar usuarios**: encima de la lista de usuarios. Busca al escribir en todo lo que se ve de cada fila
  (usuario, nota, proveedor y usuario de la línea, servidor, caducidad, aparatos, compilación), sin importar
  acentos ni mayúsculas; varias palabras deben estar todas. El desplegable filtra por activos, bloqueados,
  caducan en 7 días, nunca han entrado o con versión antigua. «Seleccionar todos» marca solo los que se ven.
- **Importar muchos usuarios**: tarjeta encima de la lista de usuarios. Sube el archivo exportado de otro panel
  («Backup Users»: CSV, TXT o JSON; el Excel solo si en realidad es una tabla HTML, si no, cópialo y pégalo) o pega
  la lista (`usuario;contraseña` por línea, o copiada de Excel). Elige qué columna es el usuario, la contraseña y la
  nota (las adivina por el nombre: username, password, notes…), el proveedor y el servidor. Cada fila se crea con
  «mismo usuario y contraseña que en el proveedor». Se saltan los que ya existen, los repetidos y las contraseñas de
  menos de 4 letras. Todo se lee y se cifra en el navegador; cada usuario es 1 escritura de KV (plan gratis: unas
  1.000 al día, así que con más de 900 haz el resto otro día: volver a importar el mismo archivo salta los creados).
