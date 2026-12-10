# Zenit Play

Reproductor familiar basado en [IPTVnator](https://github.com/4gray/iptvnator) (licencia MIT, © 4gray).
Uso privado. No es la app oficial de IPTVnator ni está respaldada por su autor.

## Qué cambia respecto a IPTVnator

- Pantalla de acceso con usuario y contraseña antes de arrancar (`apps/web/src/family-gate.ts`).
- La lista se descarga del panel propio (`/api/playlist`) y se guarda sin URL de origen (`apps/web/src/family-playlist-sync.ts`).
- Dirección del panel y nombre de la app: `apps/web/src/family-config.ts`.
- Nombre "Zenit Play", icono propio, español por defecto y sin actualizaciones automáticas desde IPTVnator.

## Compilar las apps

Pestaña **Actions** → **Compilar Zenit Play** → **Run workflow**. Al terminar (unos 30–60 minutos),
los archivos aparecen en **Releases**:

- `Zenit-Play-Android.apk`: Android, Android TV y Fire TV.
- `Zenit-Play-arm64.dmg`: Mac con chip Apple (M1, M2, M3, M4…).
- `Zenit-Play-x64.dmg`: Mac con Intel.

Si cambias la dirección del panel (`FAMILY_SERVER_URL` en `apps/web/src/family-config.ts`), vuelve a compilar.

## Clave de cifrado

Las apps necesitan el secreto **ZENIT_KEY** (Settings → Secrets and variables → Actions), que es la clave
que genera el panel (`/admin`). Sin él, la compilación se para. La clave no está en el código.
El panel está en `panel/` (Cloudflare Pages, https://zenit-play-app.pages.dev).
