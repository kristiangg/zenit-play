/**
 * Zenit Play en teles Samsung y LG. La gente entra con Media Station X (app
 * gratis de la tienda de la tele): pone una vez la dirección de este Worker y
 * a partir de ahí se abre Zenit Play sola.
 *
 * Va por http a propósito: la lista y los vídeos del proveedor son http y una
 * página https no puede cargarlos. Por eso no puede estar en el panel
 * (Cloudflare Pages obliga a https). Aquí no pasa nada del proveedor: solo se
 * sirven los ficheros de la app, que sube GitHub al bucket R2 en `teles/`.
 */
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
};

const json = (value) =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "no-cache" },
  });

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    const { protocol, host, pathname } = new URL(request.url);

    // Lo que pide Media Station X. Su candado de seguridad cambia la primera a https.
    if (pathname === "/msx/start.json")
      return json({ name: "Zenit Play", version: "1.0.0", parameter: `content:${protocol}//${host}/msx/abrir.json`, welcome: "none" });
    // Se abre sola; la página de debajo es lo que queda si alguien pulsa Cancelar en el aviso de Media Station X.
    if (pathname === "/msx/abrir.json") {
      const action = `link:http://${host}/`;
      const items = [
        { type: "button", layout: "3,2,6,1", label: "Abrir Zenit Play", action },
        { type: "space", layout: "1,3,10,2", text: "Para que no pregunte cada vez: en los ajustes de Media Station X (Settings), pon Validate Links en No." },
      ];
      return json({ headline: "Zenit Play", action, pages: [{ items }] });
    }

    let name;
    try {
      name = decodeURIComponent(pathname.slice(1)) || "index.html";
    } catch {
      name = "";
    }
    const type = TYPES[name.split(".").pop()];
    const file = type && !name.includes("..") ? await env.DESCARGAS.get(`teles/${name}`) : null;
    if (!file) return new Response("No encontrado", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    return new Response(request.method === "HEAD" ? null : file.body, {
      headers: {
        "content-type": type,
        etag: file.httpEtag,
        // Los de assets/ cambian de nombre en cada compilación; la página se mira siempre.
        "cache-control": name.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      },
    });
  },
};
