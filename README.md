# Zenit Play

Reproductor familiar basado en [IPTVnator](https://github.com/4gray/iptvnator) (licencia MIT, © 4gray,
ver `LICENCIA-IPTVNATOR.md`). Uso privado; no es la app oficial de IPTVnator ni está respaldada por su autor.

Este repositorio **no contiene IPTVnator**: solo la capa de Zenit Play, que se aplica sobre una copia
limpia de IPTVnator en cada compilación. Así se pueden aprovechar sus versiones nuevas.

## Qué hay aquí

| Carpeta | Qué es |
|---|---|
| `zenit/files/` | Piezas propias: acceso, cifrado, sincronización de la lista, iconos… |
| `zenit/zenit.patch` | Los pocos cambios dentro del código de IPTVnator |
| `zenit/apply.mjs` | Aplica todo lo anterior (y el nombre, idioma e instalador) sobre IPTVnator |
| `zenit/IPTVNATOR_VERSION` | Versión de IPTVnator con la que se compila |
| `panel/` | Panel en Cloudflare Pages: https://zenit-play-app.pages.dev/admin |
| `.github/workflows/` | Compilación de las apps y búsqueda diaria de versiones nuevas |

## Compilar las apps

**Actions → Compilar Zenit Play → Run workflow.** Marca lo que quieras (Android, Mac Apple, Mac Intel,
Windows). Cada app se sube a Cloudflare R2 (o a Dropbox) en cuanto termina y el panel avisa a las apps (el repositorio es
público: no se guardan apps en Releases). Necesita el secreto **ZENIT_KEY** (la clave del panel).

## Versiones nuevas de IPTVnator

**Actions → Buscar versión nueva de IPTVnator** se ejecuta sola cada día. Si IPTVnator publica una
versión estable nueva **no compila ni publica nada**: abre un aviso (Issues) en este repositorio, GitHub
te manda un correo y el aviso dice si la capa de Zenit Play encaja tal cual. Actualizar se hace a mano:
adaptar y probar, cambiar `zenit/IPTVNATOR_VERSION` y compilar como siempre.

## Probar en local

```bash
git clone https://github.com/4gray/iptvnator.git --branch "$(cat zenit/IPTVNATOR_VERSION)" --depth 1 app
node zenit/apply.mjs app
```
