// Panel de Zenit Play: acceso con usuario/contraseña, proveedores (grupos de servidores)
// y datos del proveedor por usuario.
//
// Las apps instaladas (Mac, Android TV, Fire TV) piden a /api/source las direcciones de su
// lista y la descargan DIRECTAMENTE del proveedor: Cloudflare solo hace el login.
// La versión web, que no puede descargar del proveedor, usa /api/playlist (descarga el Worker).

const enc = new TextEncoder();

// ---------- utilidades ----------
const b64u = {
  enc(buf) {
    const bytes = new Uint8Array(buf);
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  dec(s) {
    const pad = "===".slice((s.length + 3) % 4);
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  },
};

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}

function safeEqual(a, b) {
  const x = enc.encode(String(a));
  const y = enc.encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

async function sha256Short(text) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return b64u.enc(d).slice(0, 16);
}

// Clave interna en minúsculas; se admiten los caracteres habituales de los usuarios de proveedores.
const USERNAME_RE = /^[a-z0-9._@+-]{3,64}$/;
const MIN_PASS = 4;
const normUser = (u) => String(u || "").trim().toLowerCase();
const BAD_URL = "La URL no es válida (debe empezar por http:// o https://)";

/** URL http(s) válida → texto limpio; vacía → ""; inválida → null. */
function cleanUrl(value) {
  const v = String(value || "").trim();
  if (!v) return "";
  let u;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  return u.protocol === "http:" || u.protocol === "https:" ? v : null;
}

/** Dirección base de un servidor: "http://dominio:8080" (sin ruta ni barra final). */
function cleanServer(value) {
  let v = String(value || "").trim();
  if (!v) return "";
  if (!/^https?:\/\//i.test(v)) v = `http://${v}`;
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const path = u.pathname.replace(/\/+$/, "").replace(/\/get\.php$/i, "");
    return `${u.protocol}//${u.host}${path}`;
  } catch {
    return null;
  }
}

// Pista para el panel: servidor y usuario de una URL completa, nunca la contraseña.
function urlHint(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const user = u.searchParams.get("username") || u.username || "";
    return user ? `${u.host} · ${user}` : u.host;
  } catch {
    return "URL propia";
  }
}

// ---------- tokens firmados (HMAC-SHA256) ----------
async function hmacKey(env) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) throw new Error("Falta SESSION_SECRET (mín. 16 caracteres)");
  return crypto.subtle.importKey("raw", enc.encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signToken(env, payload) {
  const body = b64u.enc(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(body));
  return `${body}.${b64u.enc(sig)}`;
}

async function verifyToken(env, token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env), b64u.dec(sig), enc.encode(body));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64u.dec(body)));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function tokenFrom(request) {
  const auth = request.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return new URL(request.url).searchParams.get("t");
}

// ---------- contraseñas (PBKDF2) ----------
async function hashPassword(password, saltB64) {
  const salt = saltB64 ? b64u.dec(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return { hash: b64u.enc(bits), salt: b64u.enc(salt) };
}

// ---------- límite de intentos fallidos ----------
const MAX_FAILS = 10;
async function tooManyFails(env, kind, ip) {
  const n = parseInt((await env.USERS.get(`rl:${kind}:${ip}`)) || "0", 10);
  return n >= MAX_FAILS;
}
async function registerFail(env, kind, ip) {
  const k = `rl:${kind}:${ip}`;
  const n = parseInt((await env.USERS.get(k)) || "0", 10) + 1;
  await env.USERS.put(k, String(n), { expirationTtl: 900 }); // 15 minutos
}
async function clearFails(env, kind, ip) {
  await env.USERS.delete(`rl:${kind}:${ip}`);
}

// ---------- almacenamiento ----------
const getUser = async (env, u) => env.USERS.get(`user:${u}`, "json");
const putUser = (env, u, data) => env.USERS.put(`user:${u}`, JSON.stringify(data));
const getProvider = async (env, id) => (id ? env.USERS.get(`provider:${id}`, "json") : null);
const putProvider = (env, p) => env.USERS.put(`provider:${p.id}`, JSON.stringify(p));

async function listPrefix(env, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await env.USERS.list({ prefix, cursor });
    for (const k of page.keys) {
      const d = await env.USERS.get(k.name, "json");
      if (d) out.push([k.name.slice(prefix.length), d]);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

const listProviders = async (env) =>
  (await listPrefix(env, "provider:")).map(([, p]) => p).sort((a, b) => a.name.localeCompare(b.name));

// ---------- origen de la lista de cada usuario ----------
// mode "provider": proveedor + usuario/contraseña del proveedor (+ servidor preferido)
// mode "url":      URL completa propia
// mode "general":  la lista general (secreto PLAYLIST_URL)
function userMode(d) {
  if (d.providerId) return "provider";
  if (d.playlistUrl) return "url";
  return "general";
}

function buildProviderUrl(server, provider, d) {
  const q = new URLSearchParams({
    username: d.providerUser || "",
    password: d.providerPass || "",
    type: provider.type || "m3u_plus",
    output: provider.output || "m3u8",
  });
  return `${server}/get.php?${q.toString()}`;
}

/** Direcciones a probar, en orden, y nombre de la lista. */
async function sourcesFor(env, d) {
  const title = env.PLAYLIST_TITLE || "Mi lista";
  const mode = userMode(d);
  if (mode === "url") return { title, kind: "m3u", urls: [d.playlistUrl] };
  if (mode === "provider") {
    const p = await getProvider(env, d.providerId);
    if (!p || !p.servers?.length) return { title, urls: [], error: "El proveedor de este usuario no tiene servidores" };
    const servers = [...p.servers];
    const pref = servers.indexOf(d.server);
    if (pref > 0) servers.unshift(...servers.splice(pref, 1));
    return {
      title,
      kind: p.kind === "m3u" ? "m3u" : "xtream",
      servers,
      username: d.providerUser,
      password: d.providerPass,
      urls: servers.map((s) => buildProviderUrl(s, p, d)),
    };
  }
  return { title, urls: env.PLAYLIST_URL ? [env.PLAYLIST_URL] : [], error: env.PLAYLIST_URL ? undefined : "No hay lista general configurada" };
}

/** Cambia cuando cambia cualquier cosa de la lista del usuario: la app vuelve a descargarla. */
async function listVersion(env, d) {
  const s = await sourcesFor(env, d);
  return sha256Short(`${s.title}|${s.kind || "m3u"}|${s.urls.join("|")}`);
}

async function publicUser(env, username, d, providers) {
  const mode = userMode(d);
  const p = mode === "provider" ? providers.find((x) => x.id === d.providerId) : null;
  return {
    username,
    displayName: d.displayName || username,
    enabled: d.enabled !== false,
    note: d.note || "",
    createdAt: d.createdAt || null,
    lastLogin: d.lastLogin || null,
    mode,
    providerId: d.providerId || null,
    providerName: p ? p.name : mode === "provider" ? "(proveedor borrado)" : null,
    providerUser: d.providerUser || null,
    linked: Boolean(d.linked),
    server: d.server || null,
    urlHint: mode === "url" ? urlHint(d.playlistUrl) : null,
  };
}

/** Aplica al usuario el origen de lista recibido del panel. Devuelve un error o null. */
async function applySource(env, d, body) {
  const mode = body.mode;
  if (mode === undefined) return null;
  if (mode === "general") {
    delete d.providerId; delete d.providerUser; delete d.providerPass; delete d.server; delete d.playlistUrl;
    return null;
  }
  if (mode === "url") {
    const url = cleanUrl(body.playlistUrl);
    if (!url) return BAD_URL;
    d.playlistUrl = url;
    delete d.providerId; delete d.providerUser; delete d.providerPass; delete d.server;
    return null;
  }
  if (mode === "provider") {
    const p = await getProvider(env, body.providerId);
    if (!p) return "Elige un proveedor";
    const pu = String(body.providerUser || d.providerUser || "").trim();
    const pp = String(body.providerPass ?? "").trim() || (d.providerId ? d.providerPass : "");
    if (!pu || !pp) return "Pon el usuario y la contraseña del proveedor";
    d.providerId = p.id; d.providerUser = pu; d.providerPass = pp;
    if (body.server !== undefined) {
      if (body.server && !p.servers.includes(body.server)) return "Ese servidor no es de este proveedor";
      if (body.server) d.server = body.server; else delete d.server;
    }
    if (d.server && !p.servers.includes(d.server)) delete d.server;
    delete d.playlistUrl;
    return null;
  }
  return "Origen de lista no válido";
}

async function fetchFirstWorking(urls, env) {
  let last = "No hay ninguna dirección configurada";
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { "user-agent": env.UPSTREAM_USER_AGENT || "VLC/3.0.20 LibVLC/3.0.20" } });
      if (res.ok) return { res };
      last = `El servidor respondió ${res.status}`;
    } catch {
      last = "No se pudo contactar con el servidor";
    }
  }
  return { error: last };
}

// ---------- rutas ----------
async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  const ip = request.headers.get("cf-connecting-ip") || "local";

  // --- Acceso de usuarios ---
  if (path === "/api/login" && method === "POST") {
    if (await tooManyFails(env, "user", ip)) return json({ error: "Demasiados intentos. Prueba en 15 minutos." }, 429);
    const { username, password } = await readJson(request);
    const u = normUser(username);
    const data = USERNAME_RE.test(u) ? await getUser(env, u) : null;
    let ok = false;
    if (data && password) {
      const { hash } = await hashPassword(String(password), data.salt);
      ok = safeEqual(hash, data.hash);
    }
    if (!ok) {
      await registerFail(env, "user", ip);
      return json({ error: "Usuario o contraseña incorrectos" }, 401);
    }
    if (data.enabled === false) return json({ error: "Cuenta desactivada. Habla con el administrador." }, 403);
    await clearFails(env, "user", ip);
    data.lastLogin = new Date().toISOString();
    await putUser(env, u, data);
    const days = parseInt(env.SESSION_DAYS || "30", 10);
    const token = await signToken(env, { role: "user", u, v: data.tokenVersion || 0, exp: Date.now() + days * 864e5 });
    return json({ token, username: u });
  }

  if (path === "/api/me" || path === "/api/source" || path === "/api/playlist") {
    const p = await verifyToken(env, tokenFrom(request));
    if (!p || p.role !== "user") return json({ error: "Sesión no válida" }, 401);
    const data = await getUser(env, p.u);
    // Usuario borrado, bloqueado o con contraseña cambiada: la sesión deja de valer al momento.
    if (!data || data.enabled === false || (data.tokenVersion || 0) !== p.v) return json({ error: "Sesión no válida" }, 401);

    if (path === "/api/me") return json({ username: p.u, listVersion: await listVersion(env, data) });

    const src = await sourcesFor(env, data);
    if (!src.urls.length) return json({ error: src.error || "Este usuario no tiene lista asignada" }, 409);

    // Apps instaladas: direcciones en orden; la app las descarga ella misma.
    if (path === "/api/source") {
      const out = { title: src.title, kind: src.kind || "m3u", urls: src.urls, listVersion: await listVersion(env, data) };
      if (out.kind === "xtream") Object.assign(out, { servers: src.servers, username: src.username, password: src.password });
      return json(out);
    }

    // Web: el Worker tendría que descargar la lista del proveedor. Desactivado por defecto
    // para que Cloudflare no contacte nunca con ningún proveedor (WEB_PLAYLIST = "on" lo activa).
    if (env.WEB_PLAYLIST !== "on") {
      return json({ error: "La versión web no está disponible. Usa la app Zenit Play en tu Mac, Android TV o Fire TV." }, 403);
    }
    const { res, error } = await fetchFirstWorking(src.urls, env);
    if (!res) return json({ error }, 502);
    return new Response(res.body, {
      headers: {
        "content-type": "audio/x-mpegurl; charset=utf-8",
        "content-disposition": 'inline; filename="lista.m3u"',
        "x-playlist-title": encodeURIComponent(src.title),
        "cache-control": "no-store",
      },
    });
  }

  // --- Administración ---
  if (path === "/api/admin/login" && method === "POST") {
    if (!env.ADMIN_PASSWORD) return json({ error: "Falta configurar ADMIN_PASSWORD" }, 500);
    if (await tooManyFails(env, "admin", ip)) return json({ error: "Demasiados intentos. Prueba en 15 minutos." }, 429);
    const { password } = await readJson(request);
    if (!password || !safeEqual(password, env.ADMIN_PASSWORD)) {
      await registerFail(env, "admin", ip);
      return json({ error: "Contraseña incorrecta" }, 401);
    }
    await clearFails(env, "admin", ip);
    return json({ token: await signToken(env, { role: "admin", exp: Date.now() + 12 * 3600e3 }) });
  }

  if (!path.startsWith("/api/admin/")) return json({ error: "No encontrado" }, 404);
  const adm = await verifyToken(env, tokenFrom(request));
  if (!adm || adm.role !== "admin") return json({ error: "No autorizado" }, 401);

  // Proveedores
  if (path === "/api/admin/providers" && method === "GET") {
    const providers = await listProviders(env);
    const users = await listPrefix(env, "user:");
    return json({
      providers: providers.map((p) => ({ ...p, users: users.filter(([, d]) => d.providerId === p.id).length })),
      hasGeneral: Boolean(env.PLAYLIST_URL),
    });
  }

  const readProvider = async (body, current) => {
    const name = String(body.name ?? current?.name ?? "").trim().slice(0, 40);
    if (!name) return { error: "Ponle un nombre al proveedor" };
    let servers = current?.servers || [];
    if (body.servers !== undefined) {
      const list = (Array.isArray(body.servers) ? body.servers : String(body.servers).split(/[\n,]+/)).map((s) => s.trim()).filter(Boolean);
      const cleaned = [];
      for (const s of list) {
        const c = cleanServer(s);
        if (c === null) return { error: `Servidor no válido: ${s}` };
        if (c && !cleaned.includes(c)) cleaned.push(c);
      }
      servers = cleaned;
    }
    if (!servers.length) return { error: "Pon al menos un servidor" };
    const output = ["m3u8", "ts"].includes(body.output) ? body.output : current?.output || "m3u8";
    const kind = ["xtream", "m3u"].includes(body.kind) ? body.kind : current?.kind || "xtream";
    return { name, servers, output, kind };
  };

  if (path === "/api/admin/providers" && method === "POST") {
    const r = await readProvider(await readJson(request));
    if (r.error) return json({ error: r.error }, 400);
    const p = { id: crypto.randomUUID().slice(0, 8), type: "m3u_plus", ...r, updatedAt: new Date().toISOString() };
    await putProvider(env, p);
    return json({ provider: p }, 201);
  }

  const pm = path.match(/^\/api\/admin\/providers\/([\w-]+)$/);
  if (pm) {
    const p = await getProvider(env, pm[1]);
    if (!p) return json({ error: "Proveedor no encontrado" }, 404);
    if (method === "DELETE") {
      const inUse = (await listPrefix(env, "user:")).filter(([, d]) => d.providerId === p.id).length;
      if (inUse) return json({ error: `Lo usan ${inUse} usuario(s). Pásalos antes a otro proveedor.` }, 409);
      await env.USERS.delete(`provider:${p.id}`);
      return json({ ok: true });
    }
    if (method === "PATCH") {
      const r = await readProvider(await readJson(request), p);
      if (r.error) return json({ error: r.error }, 400);
      Object.assign(p, r, { updatedAt: new Date().toISOString() });
      await putProvider(env, p);
      return json({ provider: p });
    }
  }

  // Usuarios
  if (path === "/api/admin/users" && method === "GET") {
    const providers = await listProviders(env);
    const users = [];
    for (const [name, d] of await listPrefix(env, "user:")) users.push(await publicUser(env, name, d, providers));
    users.sort((a, b) => a.username.localeCompare(b.username));
    return json({ users });
  }

  if (path === "/api/admin/users" && method === "POST") {
    const body = await readJson(request);
    const u = normUser(body.username);
    if (!USERNAME_RE.test(u)) return json({ error: "Usuario no válido: 3-64 caracteres (letras, números y . _ - @ +)" }, 400);
    if (!body.password || String(body.password).length < MIN_PASS) return json({ error: `La contraseña debe tener al menos ${MIN_PASS} caracteres` }, 400);
    if (await getUser(env, u)) return json({ error: "Ese usuario ya existe" }, 409);
    const rawName = String(body.username).trim();
    const data = { enabled: true, displayName: rawName, note: String(body.note || "").slice(0, 100), createdAt: new Date().toISOString(), tokenVersion: 0 };
    if (body.mode === "provider" && body.linked) {
      body.providerUser = rawName;
      body.providerPass = String(body.password);
    }
    const err = await applySource(env, data, { mode: "general", ...body });
    if (data.providerId) data.linked = Boolean(body.linked);
    if (err) return json({ error: err }, 400);
    Object.assign(data, await hashPassword(String(body.password)));
    await putUser(env, u, data);
    return json({ user: await publicUser(env, u, data, await listProviders(env)) }, 201);
  }

  // Cambios en varios usuarios a la vez
  if (path === "/api/admin/users/bulk" && method === "POST") {
    const body = await readJson(request);
    const names = Array.isArray(body.usernames) ? body.usernames.map(normUser) : [];
    if (!names.length) return json({ error: "No has seleccionado usuarios" }, 400);
    const results = [];
    for (const name of names) {
      const d = await getUser(env, name);
      if (!d) { results.push({ username: name, error: "no existe" }); continue; }
      if (typeof body.enabled === "boolean") d.enabled = body.enabled;
      if (body.providerId !== undefined || body.server !== undefined) {
        const target = body.providerId || d.providerId;
        const p = await getProvider(env, target);
        if (!p) { results.push({ username: name, error: "sin proveedor" }); continue; }
        if (body.providerId && body.providerId !== d.providerId) {
          if (!d.providerUser || !d.providerPass) { results.push({ username: name, error: "no tiene usuario/contraseña de proveedor" }); continue; }
          d.providerId = p.id; delete d.playlistUrl;
          if (d.server && !p.servers.includes(d.server)) delete d.server;
        }
        if (body.server !== undefined) {
          if (body.server && !p.servers.includes(body.server)) { results.push({ username: name, error: "servidor no válido para su proveedor" }); continue; }
          if (body.server) d.server = body.server; else delete d.server;
        }
      }
      await putUser(env, name, d);
      results.push({ username: name, ok: true });
    }
    return json({ results });
  }

  const m = path.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (m) {
    const u = normUser(decodeURIComponent(m[1]));
    const data = await getUser(env, u);
    if (!data) return json({ error: "Usuario no encontrado" }, 404);

    if (method === "DELETE") {
      await env.USERS.delete(`user:${u}`);
      return json({ ok: true });
    }
    if (method === "PATCH") {
      const body = await readJson(request);
      if (typeof body.enabled === "boolean") data.enabled = body.enabled;
      if (typeof body.note === "string") data.note = body.note.slice(0, 100);
      // Compatibilidad con la versión anterior del panel
      if (body.playlistUrl !== undefined && body.mode === undefined) body.mode = body.playlistUrl ? "url" : "general";
      const newPass = body.password !== undefined && body.password !== "" ? String(body.password) : null;
      if (newPass !== null && newPass.length < MIN_PASS) return json({ error: `La contraseña debe tener al menos ${MIN_PASS} caracteres` }, 400);
      const linked = body.mode === "provider" ? Boolean(body.linked) : body.mode === undefined ? Boolean(data.linked) : false;
      if (body.mode === "provider" && linked) {
        body.providerUser = data.displayName || u;
        body.providerPass = newPass || (data.linked ? data.providerPass : "");
        if (!body.providerPass) return json({ error: "Para usar los mismos datos que el proveedor, escribe su contraseña del proveedor en «Nueva contraseña»" }, 400);
      }
      const err = await applySource(env, data, body);
      if (err) return json({ error: err }, 400);
      data.linked = Boolean(data.providerId) && linked;
      if (newPass !== null) {
        Object.assign(data, await hashPassword(newPass));
        if (data.linked) data.providerPass = newPass; // vinculados: cambia en los dos sitios
        data.tokenVersion = (data.tokenVersion || 0) + 1; // cierra sus sesiones abiertas
      }
      if (body.logoutAll) data.tokenVersion = (data.tokenVersion || 0) + 1;
      await putUser(env, u, data);
      return json({ user: await publicUser(env, u, data, await listProviders(env)) });
    }
  }

  return json({ error: "No encontrado" }, 404);
}

// Las apps instaladas llaman desde otro origen: solo se abren las rutas de los usuarios.
const PUBLIC_API = new Set(["/api/login", "/api/me", "/api/source", "/api/playlist"]);
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-expose-headers": "x-playlist-title",
  "access-control-max-age": "86400",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const cors = PUBLIC_API.has(url.pathname);
      if (request.method === "OPTIONS") {
        return new Response(null, { status: cors ? 204 : 403, headers: cors ? CORS : {} });
      }
      let res;
      try {
        res = await handleApi(request, env, url);
      } catch (e) {
        res = json({ error: e.message || "Error interno" }, 500);
      }
      if (!cors) return res;
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
      return out;
    }
    return env.ASSETS.fetch(request);
  },
};
