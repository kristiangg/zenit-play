/**
 * Página de prueba para el iPhone. Va por http a propósito: la lista y los vídeos
 * del proveedor son http y Safari no deja cargarlos desde una página https.
 * Aquí no llega nada del proveedor: el iPhone habla directamente con él.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Safari suele probar antes con https: se le manda a http una sola vez. Si aun así
    // insiste, la página lo dice (así sabemos que en ese iPhone no se puede).
    if (url.protocol === "https:" && url.pathname === "/" && !url.searchParams.has("h"))
      return new Response(null, { status: 302, headers: { location: `http://${url.host}/?h=1`, "cache-control": "no-store" } });
    const reply = await env.ASSETS.fetch(request);
    const headers = new Headers(reply.headers);
    headers.set("cache-control", "no-cache");
    headers.set("x-robots-tag", "noindex");
    return new Response(reply.body, { status: reply.status, headers });
  },
};
