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

/** Apunta 45 segundos que esta casa vuelve a Media Station X. No se guarda nada más. */
const back = (request) =>
  new Request(`https://verzenit.com/msx/vuelvo/${encodeURIComponent(request.headers.get("cf-connecting-ip") || "")}`);

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    const { protocol, host, pathname } = new URL(request.url);

    // Lo que pide Media Station X. Su candado de seguridad cambia la primera a https.
    if (pathname === "/msx/start.json")
      return json({ name: "Zenit Play", version: "1.0.0", parameter: `content:${protocol}//${host}/msx/abrir.json`, welcome: "none" });
    // Se abre sola; la página de debajo es lo que queda si alguien pulsa Cancelar en el aviso de Media Station X.
    if (pathname === "/msx/abrir.json") {
      // «Ver con subtítulos» (Samsung): Zenit acaba de avisar de que vuelve aquí a por el
      // reproductor de la tele. El plugin lee dentro de la tele qué película es; por aquí no pasa.
      if (await globalThis.caches?.default?.match(back(request)))
        return json({
          headline: "Zenit Play",
          cache: false,
          ready: { action: `interaction:load:http://${host}/msx/puente.html` },
          pages: [{ items: [{ type: "button", layout: "3,2,6,1", label: "Abrir Zenit Play", action: `link:http://${host}/?msx=1` }] }],
        });
      // «msx=1»: así Zenit sabe que se ha entrado por Media Station X y que puede volver.
      const action = `link:http://${host}/?msx=1`;
      const items = [
        { type: "button", layout: "3,2,6,1", label: "Abrir Zenit Play", action },
        { type: "space", layout: "1,3,10,2", text: "Para que no pregunte cada vez: en los ajustes de Media Station X (Settings), pon Validate Links en No." },
      ];
      return json({ headline: "Zenit Play", action, pages: [{ items }] });
    }
    if (pathname === "/msx/vuelvo") {
      await globalThis.caches?.default?.put(back(request), new Response("1", { headers: { "cache-control": "max-age=45" } }));
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
    // El plugin ya está abierto: el aviso sobra. Si no, al abrir la app en esos 45 segundos volvería a pasar por él.
    if (pathname === "/msx/listo") {
      await globalThis.caches?.default?.delete(back(request));
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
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
