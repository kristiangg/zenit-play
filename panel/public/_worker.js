// Panel de Zenit Play (Cloudflare Pages, modo avanzado).
//
// "Servidor ciego": Cloudflare guarda y reparte datos que no puede leer.
//  - Servidores, usuarios y contraseñas de los proveedores llegan CIFRADOS desde el panel
//    (cifrado en el navegador del administrador) y se entregan cifrados a las apps.
//  - Los usuarios se identifican por un id derivado de su nombre con la clave secreta
//    (HMAC): aquí no se guarda el nombre.
//  - La contraseña de login llega ya transformada por la app (PBKDF2) y aquí se vuelve
//    a derivar con sal aleatoria: nunca se ve en claro.
// Este servidor no se conecta nunca a ningún proveedor.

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

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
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
  return b64u.enc(await crypto.subtle.digest("SHA-256", enc.encode(text))).slice(0, 16);
}

const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;             // id de usuario (HMAC del nombre)
const BLOB_RE = /^v1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/; // dato cifrado
const isBlob = (v) => typeof v === "string" && v.length < 20000 && BLOB_RE.test(v);
const now = () => new Date().toISOString();

// "Último acceso" y en qué aparatos y versión usa cada uno la app: se apunta
// cuando una app abre o sincroniza, como mucho cada 3 horas (o si cambia de
// aparato o de versión). Con la base D1 (SYNC) va ahí; si no, en KV.
const APP_RE = /^(androidtv|firetv|mac-arm64|mac-x64|windows)\/(\d{1,6})$/;
async function touchSeen(env, id, data, url) {
  const app = APP_RE.exec(String(url?.searchParams.get("app") || ""));
  const seen = (await getSeen(env, id)) || {};
  const apps = seen.apps || data.apps || {};
  const known = app ? apps[app[1]] : null;
  const appChanged = app && (!known || known.build !== Number(app[2]));
  const last = Date.parse(seen.lastSeen || data.lastSeen || data.lastLogin || 0) || 0;
  if (!appChanged && Date.now() - last < 3 * 60 * 60 * 1000) return;
  const lastSeen = now();
  const nextApps = app ? { ...apps, [app[1]]: { build: Number(app[2]), at: lastSeen } } : apps;
  if (await putSeen(env, id, lastSeen, nextApps)) return;
  data.lastSeen = lastSeen;
  data.apps = nextApps;
  await putUser(env, id, data);
}

// ---------- base D1 (opcional, binding SYNC) ----------
// El plan gratis de KV solo deja 1.000 escrituras al día; D1 deja 100.000.
// Si está conectada, la sincronización y el "último acceso" van a D1.
let d1Ready = false;
async function d1(env) {
  if (!env.SYNC) return null;
  if (!d1Ready) {
    await env.SYNC.batch([
      env.SYNC.prepare("CREATE TABLE IF NOT EXISTS sync (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, blob TEXT NOT NULL, at INTEGER NOT NULL)"),
      env.SYNC.prepare("CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, last_seen TEXT, apps TEXT)"),
    ]);
    d1Ready = true;
  }
  return env.SYNC;
}

async function getSeen(env, id) {
  const db = await d1(env).catch(() => null);
  if (!db) return null;
  const row = await db.prepare("SELECT last_seen, apps FROM seen WHERE id = ?").bind(id).first();
  return row ? { lastSeen: row.last_seen, apps: JSON.parse(row.apps || "{}") } : null;
}

async function putSeen(env, id, lastSeen, apps) {
  const db = await d1(env).catch(() => null);
  if (!db) return false;
  await db
    .prepare("INSERT INTO seen (id, last_seen, apps) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET last_seen = ?2, apps = ?3")
    .bind(id, lastSeen, JSON.stringify(apps))
    .run();
  return true;
}

async function allSeen(env) {
  const db = await d1(env).catch(() => null);
  if (!db) return new Map();
  const { results } = await db.prepare("SELECT id, last_seen, apps FROM seen").all();
  return new Map(results.map((r) => [r.id, { lastSeen: r.last_seen, apps: JSON.parse(r.apps || "{}") }]));
}

// Datos sincronizados de un usuario: { rev, blob, at }.
const D1_MAX = 1_900_000;
async function getSync(env, id) {
  const db = await d1(env).catch(() => null);
  if (db) {
    const row = await db.prepare("SELECT rev, blob, at FROM sync WHERE id = ?").bind(id).first();
    if (row) {
      if (row.blob === "kv") return (await env.USERS.get(`s2:${id}`, "json")) || { rev: row.rev };
      return { rev: row.rev, blob: row.blob, at: row.at };
    }
  }
  // Lo que había en KV (antes de D1) sigue valiendo hasta la primera escritura.
  return (await env.USERS.get(`s2:${id}`, "json")) || { rev: 0 };
}

/** Guarda si nadie ha guardado antes (rev = base). Devuelve false si hay conflicto. */
async function putSync(env, id, base, next) {
  const db = await d1(env).catch(() => null);
  if (!db) {
    await env.USERS.put(`s2:${id}`, JSON.stringify(next));
    return true;
  }
  const big = next.blob.length > D1_MAX;
  if (big) await env.USERS.put(`s2:${id}`, JSON.stringify(next));
  const res = await db
    .prepare(
      "INSERT INTO sync (id, rev, blob, at) VALUES (?1, ?2, ?3, ?4) " +
        "ON CONFLICT(id) DO UPDATE SET rev = ?2, blob = ?3, at = ?4 WHERE sync.rev = ?5"
    )
    .bind(id, next.rev, big ? "kv" : next.blob, next.at, base)
    .run();
  return (res.meta?.changes ?? 1) > 0;
}

async function deleteSync(env, id) {
  await env.USERS.delete(`s2:${id}`);
  const db = await d1(env).catch(() => null);
  if (db)
    await db.batch([
      db.prepare("DELETE FROM sync WHERE id = ?").bind(id),
      db.prepare("DELETE FROM seen WHERE id = ?").bind(id),
    ]);
}

// ---------- tokens firmados ----------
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
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(env), b64u.dec(sig), enc.encode(body)))) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64u.dec(body)));
    return payload.exp && payload.exp >= Date.now() ? payload : null;
  } catch {
    return null;
  }
}
function tokenFrom(request) {
  const auth = request.headers.get("authorization") || "";
  return auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
}

// ---------- contraseñas ----------
async function hashPassword(password, saltB64) {
  const salt = saltB64 ? b64u.dec(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  return { hash: b64u.enc(bits), salt: b64u.enc(salt) };
}

// ---------- intentos fallidos ----------
const MAX_FAILS = 10;
const failKey = (kind, ip) => `rl:${kind}:${ip}`;
async function tooManyFails(env, kind, ip) {
  return parseInt((await env.USERS.get(failKey(kind, ip))) || "0", 10) >= MAX_FAILS;
}
async function registerFail(env, kind, ip) {
  const n = parseInt((await env.USERS.get(failKey(kind, ip))) || "0", 10) + 1;
  await env.USERS.put(failKey(kind, ip), String(n), { expirationTtl: 900 });
}
const clearFails = (env, kind, ip) => env.USERS.delete(failKey(kind, ip));

// ---------- almacenamiento ----------
// v2: users "u2:<id>", providers "p2:<id>", meta "meta:keycheck". Lo anterior a v2 se
// muestra en el panel como "antiguo" para borrarlo.
const getUser = (env, id) => env.USERS.get(`u2:${id}`, "json");
const putUser = (env, id, d) => env.USERS.put(`u2:${id}`, JSON.stringify(d));
const getProvider = (env, id) => (id ? env.USERS.get(`p2:${id}`, "json") : null);
const putProvider = (env, p) => env.USERS.put(`p2:${p.id}`, JSON.stringify(p));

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

/** Lo que necesita la app para montar su fuente (todo lo sensible, cifrado). */
async function sourceFor(env, d) {
  const title = env.PLAYLIST_TITLE || "Mi lista";
  if (d.mode === "url") return { title, kind: "m3u", url: d.urlEnc };
  const p = await getProvider(env, d.providerId);
  if (!p) return { error: "El proveedor de este usuario ya no existe" };
  return {
    title,
    kind: p.kind === "m3u" ? "m3u" : "xtream",
    output: p.output || "m3u8",
    servers: p.serversEnc,
    cred: d.credEnc,
    serverIndex: Number.isInteger(d.serverIndex) ? d.serverIndex : null,
  };
}
const listVersion = async (env, d) => sha256Short(JSON.stringify(await sourceFor(env, d)));

const publicUser = (id, d) => ({
  id,
  nameEnc: d.nameEnc,
  noteEnc: d.noteEnc || null,
  enabled: d.enabled !== false,
  createdAt: d.createdAt || null,
  lastLogin: d.lastLogin || null,
  lastSeen: d.lastSeen || d.lastLogin || null,
  apps: d.apps || {},
  expEnc: d.expEnc || null,
  mode: d.mode,
  providerId: d.providerId || null,
  credEnc: d.credEnc || null,
  urlEnc: d.urlEnc || null,
  serverIndex: Number.isInteger(d.serverIndex) ? d.serverIndex : null,
  linked: Boolean(d.linked),
});

/** Aplica los campos de lista enviados por el panel (ya cifrados). Devuelve error o null. */
async function applySource(env, d, b) {
  if (b.mode === undefined) {
    if (b.serverIndex !== undefined) d.serverIndex = Number.isInteger(b.serverIndex) ? b.serverIndex : null;
    if (b.credEnc !== undefined) { if (!isBlob(b.credEnc)) return "Datos del proveedor no válidos"; d.credEnc = b.credEnc; }
    if (typeof b.linked === "boolean") d.linked = b.linked;
    return null;
  }
  if (b.mode === "url") {
    if (!isBlob(b.urlEnc)) return "Falta la URL de la lista";
    Object.assign(d, { mode: "url", urlEnc: b.urlEnc });
    delete d.providerId; delete d.credEnc; delete d.serverIndex; delete d.linked;
    return null;
  }
  if (b.mode === "provider") {
    if (!(await getProvider(env, b.providerId))) return "Elige un proveedor";
    const cred = b.credEnc ?? d.credEnc;
    if (!isBlob(cred)) return "Faltan el usuario y la contraseña del proveedor";
    Object.assign(d, {
      mode: "provider",
      providerId: b.providerId,
      credEnc: cred,
      serverIndex: Number.isInteger(b.serverIndex) ? b.serverIndex : null,
      linked: Boolean(b.linked),
    });
    delete d.urlEnc;
    return null;
  }
  return "Tipo de lista no válido";
}

// ---------- rutas ----------
async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  const ip = request.headers.get("cf-connecting-ip") || "local";

  // --- Apps ---
  if (path === "/api/login" && method === "POST") {
    if (await tooManyFails(env, "user", ip)) return json({ error: "Demasiados intentos. Prueba en 15 minutos." }, 429);
    const { id, pass } = await readJson(request);
    const data = ID_RE.test(String(id || "")) ? await getUser(env, id) : null;
    let ok = false;
    if (data && typeof pass === "string" && pass) ok = safeEqual((await hashPassword(pass, data.salt)).hash, data.hash);
    if (!ok) {
      await registerFail(env, "user", ip);
      return json({ error: "Usuario o contraseña incorrectos" }, 401);
    }
    if (data.enabled === false) return json({ error: "Cuenta desactivada. Habla con el administrador." }, 403);
    await clearFails(env, "user", ip);
    data.lastLogin = now();
    data.lastSeen = data.lastLogin;
    await putUser(env, id, data);
    const days = parseInt(env.SESSION_DAYS || "30", 10);
    return json({ token: await signToken(env, { role: "user", u: id, v: data.tokenVersion || 0, exp: Date.now() + days * 864e5 }) });
  }

  if (path === "/api/me" || path === "/api/source") {
    const p = await verifyToken(env, tokenFrom(request));
    if (!p || p.role !== "user") return json({ error: "Sesión no válida" }, 401);
    const data = await getUser(env, p.u);
    if (!data || data.enabled === false || (data.tokenVersion || 0) !== p.v) return json({ error: "Sesión no válida" }, 401);
    await touchSeen(env, p.u, data, url).catch(() => undefined);
    if (path === "/api/me") return json({ listVersion: await listVersion(env, data) });
    const src = await sourceFor(env, data);
    if (src.error) return json({ error: src.error }, 409);
    return json({ ...src, listVersion: await listVersion(env, data) });
  }

  // Cuándo caduca la línea del proveedor: la app la lee del propio proveedor y
  // la manda cifrada (solo si ha cambiado). Cloudflare no puede leerla.
  if (path === "/api/account-info" && method === "POST") {
    const p = await verifyToken(env, tokenFrom(request));
    if (!p || p.role !== "user") return json({ error: "Sesión no válida" }, 401);
    const data = await getUser(env, p.u);
    if (!data || data.enabled === false || (data.tokenVersion || 0) !== p.v) return json({ error: "Sesión no válida" }, 401);
    const { expEnc } = await readJson(request);
    if (!isBlob(expEnc)) return json({ error: "Datos no válidos" }, 400);
    data.expEnc = expEnc;
    await putUser(env, p.u, data);
    return json({ ok: true });
  }

  // Favoritos, progreso e historial de cada usuario, cifrados en la app:
  // Cloudflare solo guarda texto ilegible. "rev" evita pisar cambios de otro aparato.
  if (path === "/api/sync") {
    const p = await verifyToken(env, tokenFrom(request));
    if (!p || p.role !== "user") return json({ error: "Sesión no válida" }, 401);
    const data = await getUser(env, p.u);
    if (!data || data.enabled === false || (data.tokenVersion || 0) !== p.v) return json({ error: "Sesión no válida" }, 401);
    await touchSeen(env, p.u, data, url).catch(() => undefined);
    const current = await getSync(env, p.u);
    if (method === "GET") return json(current);
    if (method !== "POST") return json({ error: "Método no permitido" }, 405);
    const body = await readJson(request);
    const blob = String(body.blob || "");
    if (!/^v1\.[\w-]+\.[\w-]+$/.test(blob)) return json({ error: "Datos no válidos" }, 400);
    if (blob.length > 4_000_000) return json({ error: "Demasiados datos" }, 413);
    if (Number(body.base) !== (current.rev || 0)) return json(current, 409);
    const next = { rev: (current.rev || 0) + 1, blob, at: Date.now() };
    if (!(await putSync(env, p.u, current.rev || 0, next))) return json(await getSync(env, p.u), 409);
    return json({ rev: next.rev, at: next.at });
  }

  if (path === "/api/playlist") {
    return json({ error: "La versión web no está disponible. Usa la app Zenit Play en tu Mac, Android TV o Fire TV." }, 403);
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

  // Última versión de cada app (no tiene nada secreto): las apps avisan si hay una nueva.
  if (path === "/api/app-version" && method === "GET") {
    return json((await env.USERS.get("appversion", "json")) || {});
  }

  if (!path.startsWith("/api/admin/")) return json({ error: "No encontrado" }, 404);
  const adm = await verifyToken(env, tokenFrom(request));
  if (!adm || adm.role !== "admin") return json({ error: "No autorizado" }, 401);

  // Comprobación de clave: un dato cifrado conocido para saber si la clave pegada es la buena.
  if (path === "/api/admin/keycheck") {
    if (method === "GET") return json({ keyCheck: await env.USERS.get("meta:keycheck") });
    if (method === "PUT") {
      const { keyCheck, replace } = await readJson(request);
      if (!isBlob(keyCheck)) return json({ error: "Comprobación no válida" }, 400);
      const current = await env.USERS.get("meta:keycheck");
      if (current && !replace) return json({ error: "Ya hay una clave configurada" }, 409);
      if (current && replace) {
        // Clave nueva: lo cifrado con la anterior deja de servir.
        for (const prefix of ["u2:", "p2:"]) for (const [k] of await listPrefix(env, prefix)) await env.USERS.delete(prefix + k);
      }
      await env.USERS.put("meta:keycheck", keyCheck);
      return json({ ok: true });
    }
  }

  // Datos del panel anterior (sin cifrar): solo para verlos y borrarlos.
  if (path === "/api/admin/legacy") {
    const keys = [];
    for (const prefix of ["user:", "provider:"]) {
      let cursor;
      do {
        const page = await env.USERS.list({ prefix, cursor });
        keys.push(...page.keys.map((k) => k.name));
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
    }
    if (method === "GET") return json({ count: keys.length });
    if (method === "DELETE") {
      for (const k of keys) await env.USERS.delete(k);
      return json({ deleted: keys.length });
    }
  }

  // Proveedores
  if (path === "/api/admin/app-version" && method === "GET") {
    return json((await env.USERS.get("appversion", "json")) || {});
  }
  if (path === "/api/admin/app-version" && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const clean = {};
    for (const p of ["android", "mac", "macx64", "windows"]) {
      const v = body[p] || {};
      const build = Math.floor(Number(v.build));
      if (!Number.isFinite(build) || build <= 0) continue;
      const url = String(v.url || "").trim().slice(0, 500);
      if (url && !/^https?:\/\//i.test(url)) return json({ error: "El enlace tiene que empezar por http:// o https://" }, 400);
      clean[p] = {
        build,
        url: url || undefined,
        code: String(v.code || "").trim().slice(0, 20) || undefined,
        notes: String(v.notes || "").trim().slice(0, 300) || undefined,
      };
    }
    await env.USERS.put("appversion", JSON.stringify(clean));
    return json(clean);
  }
  if (path === "/api/admin/providers" && method === "GET") {
    const users = await listPrefix(env, "u2:");
    const providers = (await listPrefix(env, "p2:")).map(([, p]) => ({
      ...p,
      users: users.filter(([, d]) => d.providerId === p.id).length,
    }));
    providers.sort((a, b) => a.name.localeCompare(b.name));
    return json({ providers });
  }

  const readProvider = (b, cur) => {
    const name = String(b.name ?? cur?.name ?? "").trim().slice(0, 40);
    if (!name) return { error: "Ponle un nombre al proveedor" };
    const serversEnc = b.serversEnc ?? cur?.serversEnc;
    if (!isBlob(serversEnc)) return { error: "Pon al menos un servidor" };
    const serverCount = Number.isInteger(b.serverCount) ? b.serverCount : cur?.serverCount || 1;
    const output = ["m3u8", "ts"].includes(b.output) ? b.output : cur?.output || "m3u8";
    const kind = ["xtream", "m3u"].includes(b.kind) ? b.kind : cur?.kind || "xtream";
    return { name, serversEnc, serverCount, output, kind };
  };

  if (path === "/api/admin/providers" && method === "POST") {
    const r = readProvider(await readJson(request));
    if (r.error) return json({ error: r.error }, 400);
    const p = { id: crypto.randomUUID().slice(0, 8), ...r, updatedAt: now() };
    await putProvider(env, p);
    return json({ provider: p }, 201);
  }

  const pm = path.match(/^\/api\/admin\/providers\/([\w-]+)$/);
  if (pm) {
    const p = await getProvider(env, pm[1]);
    if (!p) return json({ error: "Proveedor no encontrado" }, 404);
    if (method === "DELETE") {
      const inUse = (await listPrefix(env, "u2:")).filter(([, d]) => d.providerId === p.id).length;
      if (inUse) return json({ error: `Lo usan ${inUse} usuario(s). Pásalos antes a otro proveedor.` }, 409);
      await env.USERS.delete(`p2:${p.id}`);
      return json({ ok: true });
    }
    if (method === "PATCH") {
      const r = readProvider(await readJson(request), p);
      if (r.error) return json({ error: r.error }, 400);
      Object.assign(p, r, { updatedAt: now() });
      await putProvider(env, p);
      return json({ provider: p });
    }
  }

  // Usuarios
  if (path === "/api/admin/users" && method === "GET") {
    const seen = await allSeen(env).catch(() => new Map());
    const users = (await listPrefix(env, "u2:")).map(([id, d]) => publicUser(id, { ...d, ...(seen.get(id) || {}) }));
    return json({ users, syncStore: env.SYNC ? "d1" : "kv" });
  }

  if (path === "/api/admin/users" && method === "POST") {
    const b = await readJson(request);
    if (!ID_RE.test(String(b.id || "")) || !isBlob(b.nameEnc)) return json({ error: "Usuario no válido" }, 400);
    if (typeof b.pass !== "string" || b.pass.length < 16) return json({ error: "Contraseña no válida" }, 400);
    if (await getUser(env, b.id)) return json({ error: "Ese usuario ya existe" }, 409);
    const d = { enabled: true, nameEnc: b.nameEnc, createdAt: now(), tokenVersion: 0 };
    if (isBlob(b.noteEnc)) d.noteEnc = b.noteEnc;
    const err = await applySource(env, d, b);
    if (err || !d.mode) return json({ error: err || "Elige la lista del usuario" }, 400);
    Object.assign(d, await hashPassword(b.pass));
    await putUser(env, b.id, d);
    return json({ user: publicUser(b.id, d) }, 201);
  }

  if (path === "/api/admin/users/bulk" && method === "POST") {
    const b = await readJson(request);
    const ids = Array.isArray(b.ids) ? b.ids.filter((x) => ID_RE.test(String(x))) : [];
    if (!ids.length) return json({ error: "No has seleccionado usuarios" }, 400);
    const target = b.providerId ? await getProvider(env, b.providerId) : null;
    if (b.providerId && !target) return json({ error: "Proveedor no encontrado" }, 404);
    const results = [];
    for (const id of ids) {
      const d = await getUser(env, id);
      if (!d) { results.push({ id, error: "no existe" }); continue; }
      if (typeof b.enabled === "boolean") d.enabled = b.enabled;
      if (target) {
        if (d.mode !== "provider") { results.push({ id, error: "no usa proveedor" }); continue; }
        d.providerId = target.id;
        if (Number.isInteger(d.serverIndex) && d.serverIndex >= (target.serverCount || 0)) d.serverIndex = null;
      }
      if (b.serverIndex !== undefined) {
        if (d.mode !== "provider") { results.push({ id, error: "no usa proveedor" }); continue; }
        d.serverIndex = Number.isInteger(b.serverIndex) ? b.serverIndex : null;
      }
      await putUser(env, id, d);
      results.push({ id, ok: true });
    }
    return json({ results });
  }

  const um = path.match(/^\/api\/admin\/users\/([A-Za-z0-9_-]{16,64})$/);
  if (um) {
    const id = um[1];
    const d = await getUser(env, id);
    if (!d) return json({ error: "Usuario no encontrado" }, 404);
    if (method === "DELETE") {
      await env.USERS.delete(`u2:${id}`);
      await deleteSync(env, id);
      return json({ ok: true });
    }
    if (method === "PATCH") {
      const b = await readJson(request);
      if (typeof b.enabled === "boolean") d.enabled = b.enabled;
      if (b.noteEnc !== undefined) { if (b.noteEnc && !isBlob(b.noteEnc)) return json({ error: "Nota no válida" }, 400); if (b.noteEnc) d.noteEnc = b.noteEnc; else delete d.noteEnc; }
      const err = await applySource(env, d, b);
      if (err) return json({ error: err }, 400);
      if (b.pass !== undefined && b.pass !== "") {
        if (typeof b.pass !== "string" || b.pass.length < 16) return json({ error: "Contraseña no válida" }, 400);
        Object.assign(d, await hashPassword(b.pass));
        d.tokenVersion = (d.tokenVersion || 0) + 1; // cierra sus sesiones abiertas
      }
      await putUser(env, id, d);
      return json({ user: publicUser(id, { ...d, ...((await getSeen(env, id).catch(() => null)) || {}) }) });
    }
  }

  return json({ error: "No encontrado" }, 404);
}

// Las apps llaman desde otro origen: solo se abren sus rutas, no las del panel.
const PUBLIC_API = new Set(["/api/login", "/api/me", "/api/source", "/api/playlist", "/api/app-version", "/api/sync", "/api/account-info"]);
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    const cors = PUBLIC_API.has(url.pathname);
    if (request.method === "OPTIONS") return new Response(null, { status: cors ? 204 : 403, headers: cors ? CORS : {} });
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
  },
};
