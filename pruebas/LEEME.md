# Zenit Pruebas

Rama para probar en aparatos de verdad lo de `limite-conexiones` sin tocar a los clientes. **No se junta con `main`.**

| | Clientes | Pruebas |
|---|---|---|
| Panel | zenit-play-app.pages.dev | zenit-play-pruebas.pages.dev (KV, D1 y contraseña propios, sin bots) |
| Clave de cifrado (secreto de GitHub) | `ZENIT_KEY` | `ZENIT_KEY_PRUEBAS` |
| iPhone | iphone.verzenit.com | iphone-pruebas.verzenit.com |
| Android | Zenit Play, `com.zenitplay.tv`, puerto 43330 | Zenit Pruebas, `com.zenitplay.tv.pruebas`, puerto 43340 |
| R2 | `iphone/`, `Zenit-Play-Android.apk`… | todo dentro de `pruebas/` |

- `ajustes.mjs`: nombres y direcciones. `preparar.mjs`: los mete en la copia de IPTVnator, después de `zenit/apply.mjs`.
- `subir.mjs`: solo escribe en `pruebas/` y se para si lo compilado apunta al panel de los clientes.
- `montar.mjs`: lo lanza Cristian en su Mac; crea el panel, sus datos y el Worker. Se puede repetir.
- En esta rama, `.github/workflows/zenit-play.yml` solo compila las versiones de pruebas. Se lanza eligiendo la rama
  `pruebas-dos-aparatos`. Lanzar el de `main` o el de `limite-conexiones` publicaría para los clientes.
- Para traer cambios nuevos: juntar `limite-conexiones` en esta rama y volver a compilar.

## Quitarlo todo al acabar

Pages `zenit-play-pruebas`, Worker `zenit-iphone-pruebas`, KV `zenit-pruebas-usuarios`, D1 `zenit-sync-pruebas`, carpeta
`pruebas/` del bucket `zenit-descargas`, secreto `ZENIT_KEY_PRUEBAS` y esta rama.
