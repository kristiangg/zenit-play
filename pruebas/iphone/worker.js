/**
 * Versión de pruebas: la app del iPhone (la misma que sirve iphone/worker.js) y el APK de pruebas en /tv.
 * Solo lee la carpeta `pruebas/` del bucket.
 */
import app from "../../iphone/worker.js";

export default {
  async fetch(request, env, ctx) {
    const bucket = { get: (name, options) => env.DESCARGAS.get(`pruebas/${name}`, options) };
    const { pathname, protocol } = new URL(request.url);
    if (protocol === "http:" && request.method === "GET" && pathname.toLowerCase() === "/tv") {
      const apk = await bucket.get("Zenit-Pruebas.apk");
      if (!apk) return new Response("Todavía no está compilada", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      return new Response(apk.body, {
        headers: {
          "content-type": "application/vnd.android.package-archive",
          "content-length": String(apk.size),
          "content-disposition": 'attachment; filename="Zenit-Pruebas.apk"',
          "cache-control": "no-store",
        },
      });
    }
    return app.fetch(request, { DESCARGAS: bucket }, ctx);
  },
};
