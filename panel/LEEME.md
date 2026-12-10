# Panel de Zenit Play (Cloudflare Worker)

Copia del panel: servidor (`src/index.js`), página de administración (`public/admin/`) y configuración.
La carpeta que publicas con `npx wrangler deploy` es la de tu Mac (`panel-reproductor`), que además
lleva en `public/` la versión web del reproductor ya compilada.

Secretos (no están aquí, viven en Cloudflare): `ADMIN_PASSWORD`, `SESSION_SECRET`, `PLAYLIST_URL` (lista general, opcional).
