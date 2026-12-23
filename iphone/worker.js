/**
 * Zenit Play en el iPhone: la misma interfaz que en el móvil Android, abierta desde la pantalla de inicio.
 *
 * Va por http a propósito: la lista y los vídeos del proveedor son http y Safari no deja cargarlos desde una
 * página https. Por aquí no pasa nada del proveedor: el iPhone habla directamente con él. Solo se sirven los
 * ficheros de la app, que sube GitHub al bucket R2 en `iphone/`.
 */
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
};

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    const url = new URL(request.url);
    // Safari cambia http por https por su cuenta. Solo vuelve a http si https falla o le devuelve a la
    // MISMA dirección en http (lo toma por un bucle y deja de insistir). Por eso aquí nunca se sirve nada
    // por https: si se sirviera, la app abierta desde la pantalla de inicio se quedaría en https.
    if (url.protocol === "https:") {
      url.protocol = "http:";
      return new Response(null, { status: 302, headers: { location: url.href, "cache-control": "no-store" } });
    }

    let name;
    try {
      name = decodeURIComponent(url.pathname.slice(1));
    } catch {
      name = "";
    }
    // Las pantallas de la app (/workspace/…) no son ficheros: todas abren la misma página.
    if (!/\.\w+$/.test(name) && !name.startsWith("api/")) name = "index.html";
    const type = TYPES[name.split(".").pop()];
    const file = type && !name.includes("..") ? await env.DESCARGAS.get(`iphone/${name}`) : null;
    if (!file) return new Response("No encontrado", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    // Los que llevan un código en el nombre cambian de nombre en cada compilación; los demás se miran siempre.
    const fixed = /(^|\/)[\w.-]+-[\w-]{8}\.(js|css|woff2?|ttf)$/.test(name);
    return new Response(request.method === "HEAD" ? null : file.body, {
      headers: {
        "content-type": type,
        etag: file.httpEtag,
        "cache-control": fixed ? "public, max-age=31536000, immutable" : "no-cache",
        "referrer-policy": "no-referrer",
        "x-robots-tag": "noindex",
      },
    });
  },
};
