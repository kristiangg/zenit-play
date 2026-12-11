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

## Qué sabe Cloudflare

- Sí: el nombre que pongas a cada proveedor, su tipo y número de servidores, cuándo entra cada usuario y su IP.
- No: servidores, usuarios ni contraseñas de los proveedores, nombres de usuario de Zenit Play, notas.
  La contraseña de login llega transformada desde la app.

## Publicar solo en Dropbox al compilar (opcional)

Con esto, cada compilación sube las apps a tu Dropbox **sustituyendo** las anteriores
(el enlace y el código de Downloader siguen siendo los mismos) y pone la versión nueva
en el panel, así las apps avisan solas.

1. Entra en https://www.dropbox.com/developers/apps → **Create app** → *Scoped access* →
   *Full Dropbox* → un nombre (p. ej. `zenit-play-publicar`).
2. Pestaña **Permissions**: marca `files.content.write`, `files.content.read`,
   `sharing.write` y `sharing.read` → **Submit**.
3. Pestaña **Settings**: copia **App key** y **App secret**.
4. En el navegador abre (cambiando `APP_KEY`):
   `https://www.dropbox.com/oauth2/authorize?client_id=APP_KEY&response_type=code&token_access_type=offline`
   Acepta y copia el **código** que te da.
5. En la Terminal del Mac (cambiando los tres valores):
   ```bash
   curl -s https://api.dropboxapi.com/oauth2/token -d code=CODIGO -d grant_type=authorization_code -u APP_KEY:APP_SECRET
   ```
   Copia el valor de `refresh_token`.
6. En GitHub → repositorio zenit-play → Settings → Secrets and variables → Actions:
   - **Secrets**: `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN` y
     `ZENIT_PANEL_PASSWORD` (la contraseña del panel).
   - **Variables** (opcional): `DROPBOX_FOLDER` (carpeta, por defecto `/Zenit Play`) y
     `DROPBOX_ANDROID_NAME` (nombre del .apk). Pon la carpeta y el nombre del .apk que ya
     usas con Downloader para que el código siga valiendo.
