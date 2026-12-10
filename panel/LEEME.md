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
