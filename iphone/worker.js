/**
 * Página de prueba para el iPhone. Va por http a propósito: la lista y los vídeos
 * del proveedor son http y Safari no deja cargarlos desde una página https.
 * Aquí no llega nada del proveedor: el iPhone habla directamente con él.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Safari cambia http por https por su cuenta. Solo vuelve a http si https falla o le devuelve a la
    // MISMA dirección en http (lo toma por un bucle y deja de insistir). Por eso aquí nunca se sirve nada
    // por https: si se sirviera, la app abierta desde la pantalla de inicio se quedaría en https.
    if (url.protocol === "https:") {
      url.protocol = "http:";
      return new Response(null, { status: 302, headers: { location: url.href, "cache-control": "no-store" } });
    }
    const reply = await env.ASSETS.fetch(request);
    const headers = new Headers(reply.headers);
    headers.set("cache-control", "no-cache");
    headers.set("x-robots-tag", "noindex");
    return new Response(reply.body, { status: reply.status, headers });
  },
};
