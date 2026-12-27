// Panel de Zenit Play (Cloudflare Pages, modo avanzado).
//
// "Servidor ciego": Cloudflare guarda y reparte datos que no puede leer.
//  - Servidores, usuarios y contraseñas de los proveedores llegan CIFRADOS desde el panel
//    (cifrado en el navegador del administrador) y se entregan cifrados a las apps.
//  - Los usuarios se identifican por un id derivado de su nombre con la clave secreta
//    (HMAC): aquí no se guarda el nombre.
//  - La contraseña de login llega ya transformada por la app (PBKDF2) y aquí se vuelve
//    a derivar con sal aleatoria: nunca se ve en claro.
// Este servidor no se conecta nunca a ningún proveedor, salvo el bot de Telegram de altas
// (más abajo), que solo funciona si el dueño le pone sus secretos.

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
const APP_RE = /^(androidtv|firetv|mac-arm64|mac-x64|windows|samsung|lg|iphone|ipad)\/(\d{1,6})$/;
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
  if (env.SYNC) return; // D1 falla ahora mismo: ya se apuntará; en KV gastaría una escritura en cada petición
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
      env.SYNC.prepare("CREATE TABLE IF NOT EXISTS notes (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER) WITHOUT ROWID"),
      env.SYNC.prepare("CREATE TABLE IF NOT EXISTS watching (id TEXT NOT NULL, d TEXT NOT NULL, app TEXT, since INTEGER NOT NULL, at INTEGER NOT NULL, stop INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (id, d)) WITHOUT ROWID"),
    ]);
    d1Ready = true;
  }
  return env.SYNC;
}

// Apuntes que cambian mucho (intentos fallidos, a quién vio el bot viendo algo, conversaciones
// del bot de ayuda): D1 si la hay; si no, KV. Nunca dan error: si no se puede apuntar, lo que
// se estaba haciendo sigue. ttl en segundos (sin ttl, para siempre).
async function noteGet(env, k) {
  try {
    const db = await d1(env);
    if (db) {
      const row = await db.prepare("SELECT v, exp FROM notes WHERE k = ?").bind(k).first();
      return row && (!row.exp || row.exp > Date.now()) ? row.v : null;
    }
  } catch { /* se mira en KV */ }
  return env.USERS.get(k).catch(() => null);
}
async function notePut(env, k, v, ttl) {
  try {
    const db = await d1(env);
    if (db) {
      await db
        .prepare("INSERT INTO notes (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, exp = ?3")
        .bind(k, String(v), ttl ? Date.now() + ttl * 1000 : null)
        .run();
      return;
    }
  } catch { /* se prueba en KV */ }
  await env.USERS.put(k, String(v), ttl ? { expirationTtl: ttl } : undefined).catch((e) => console.warn("apunte", e.message));
}
async function noteDel(env, k) {
  try {
    const db = await d1(env);
    if (db) {
      await db.prepare("DELETE FROM notes WHERE k = ?1 OR exp < ?2").bind(k, Date.now()).run(); // y de paso lo caducado
      return;
    }
  } catch { /* se prueba en KV */ }
  await env.USERS.delete(k).catch(() => {});
}

// El tope diario de KV se pone a cero a las 00:00 UTC.
function errorText(e) {
  const m = String(e?.message || "Error interno");
  if (!/KV \w+\(\) limit exceeded/i.test(m)) return m;
  const at = new Date(new Date().setUTCHours(24, 0, 0, 0)).toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" });
  return `Hoy ya no se puede guardar nada más (tope diario de Cloudflare). Vuelve a probar a partir de las ${at}`;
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
  // Si D1 falla, error y la app lo repite luego: guardarlo en KV gastaría sus pocas
  // escrituras y al volver D1 no se vería.
  const db = await d1(env);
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
  // Perfiles de la cuenta: "<id>~<perfil>" (en KV, si no hay D1).
  for (const k of await env.USERS.list({ prefix: `s2:${id}~` }).then((r) => r.keys).catch(() => []))
    await env.USERS.delete(k.name);
  const db = await d1(env).catch(() => null);
  if (db)
    await db.batch([
      db.prepare("DELETE FROM sync WHERE id = ? OR id LIKE ?").bind(id, `${id}~%`),
      db.prepare("DELETE FROM seen WHERE id = ?").bind(id),
      db.prepare("DELETE FROM watching WHERE id = ?").bind(id),
    ]);
}

/** Solo un perfil (al borrarlo en la app). */
async function deleteProfileSync(env, docId) {
  await env.USERS.delete(`s2:${docId}`);
  const db = await d1(env).catch(() => null);
  if (db) await db.prepare("DELETE FROM sync WHERE id = ?").bind(docId).run();
}

// ---------- quién está viendo (límite de conexiones de la cuenta) ----------
// Cada aparato avisa al empezar y luego cada 45 s mientras ve algo; si se abre Zenit en otro de la misma cuenta
// (fila «*»), se le dice que pregunte más a menudo unos minutos, por si allí pulsan «Ver aquí» (quick).
// Solo se guarda el aparato y su tipo de app: ni qué ve ni con qué perfil. Un aparato solo se para si en otro se ha pulsado «Ver aquí» (stop); un corte del
// servidor no pone esa marca. El que lo ha pulsado espera a que el otro se pare (gone): hay proveedores que cortan
// al nuevo y no al que ya estaba. Si D1 no va, todos pueden ver, como antes de existir esto.
const WATCH_ALIVE = 120_000; // sin avisar en este tiempo, el aparato cuenta como apagado
const WATCH_MISSED = 60_000; // si se le ha pedido parar y ya no avisa, no se le espera más
const WATCH_QUICK = 180_000;
const WATCH_WRITE = 20_000; // la hora se apunta como mucho cada tanto: preguntar no gasta una escritura cada vez

async function watching(env, id, body, app) {
  const d = String(body.d || "");
  if (!/^[\w-]{4,40}$/.test(d)) return null;
  const db = await d1(env).catch(() => null);
  if (!db) return { state: "ok" };
  const at = Date.now();
  const alive = at - WATCH_ALIVE;
  const others = async () =>
    (await db.prepare("SELECT d, app, since FROM watching WHERE id = ? AND d <> ? AND stop = 0 AND at > ? ORDER BY since").bind(id, d, alive).all()).results;

  // Se ha abierto Zenit en este aparato (o quiere ver algo y no hay sitio): que los demás estén atentos.
  const opened = () =>
    db
      .prepare("INSERT INTO watching (id, d, app, since, at, stop) VALUES (?1, '*', ?2, ?3, ?3, 1) ON CONFLICT(id, d) DO UPDATE SET app = ?2, at = ?3")
      .bind(id, d, at)
      .run();
  if (body.open) {
    await opened();
    return { state: "ok" };
  }
  if (body.end) {
    await db.batch([
      db.prepare("DELETE FROM watching WHERE id = ? AND d = ?").bind(id, d),
      db.prepare("DELETE FROM watching WHERE at < ?").bind(at - 864e5),
    ]);
    return { state: "ok" };
  }
  // ¿Se ha parado ya el otro? Al pararse, él mismo quita su apunte.
  if (body.gone) {
    const other = await db.prepare("SELECT at, stop FROM watching WHERE id = ? AND d = ?").bind(id, String(body.gone)).first();
    return { state: "ok", gone: !other || !other.stop || other.at < at - WATCH_MISSED };
  }
  if (!body.fresh) {
    // Lo normal: «sigo viendo».
    const rows = (await db.prepare("SELECT d, app, at, stop FROM watching WHERE id = ? AND d IN (?, '*')").bind(id, d).all()).results;
    const mine = rows.find((x) => x.d === d);
    const quick = rows.some((x) => x.d === "*" && x.app !== d && x.at > at - WATCH_QUICK);
    if (mine?.stop) return { state: "stopped" };
    if (mine) {
      if (at - mine.at > WATCH_WRITE) await db.prepare("UPDATE watching SET at = ? WHERE id = ? AND d = ?").bind(at, id, d).run();
      return { state: "ok", quick };
    }
  }
  if (body.take) await db.prepare("UPDATE watching SET stop = ? WHERE id = ? AND d = ?").bind(at, id, String(body.take)).run();
  // Al empezar, solo si queda sitio. Se cuenta y se apunta de una vez, por si dos aparatos empiezan a la par.
  const max = body.fresh && !body.take ? Math.max(0, Math.floor(Number(body.max) || 0)) : 0;
  const res = await db
    .prepare(
      "INSERT INTO watching (id, d, app, since, at, stop) SELECT ?1, ?2, ?3, ?4, ?4, 0 " +
        "WHERE ?6 = 0 OR (SELECT COUNT(*) FROM watching WHERE id = ?1 AND d <> ?2 AND stop = 0 AND at > ?5) < ?6 " +
        "ON CONFLICT(id, d) DO UPDATE SET app = ?3, since = CASE WHEN stop = 0 AND at > ?5 THEN since ELSE ?4 END, at = ?4, stop = 0"
    )
    .bind(id, d, app, at, alive, max)
    .run();
  if ((res.meta?.changes ?? 1) > 0) return { state: "ok" };
  await opened();
  return { state: "full", others: await others() };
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
const getFails = async (env, kind, ip) => parseInt((await noteGet(env, failKey(kind, ip))) || "0", 10);
const tooManyFails = async (env, kind, ip) => (await getFails(env, kind, ip)) >= MAX_FAILS;
const registerFail = async (env, kind, ip) => notePut(env, failKey(kind, ip), (await getFails(env, kind, ip)) + 1, 900);
const clearFails = (env, kind, ip) => noteDel(env, failKey(kind, ip));

// ---------- almacenamiento ----------
// v2: users "u2:<id>", providers "p2:<id>", meta "meta:keycheck". Lo anterior a v2 se
// muestra en el panel como "antiguo" para borrarlo.
// Una cuenta nueva que no cabe en KV (tope diario) espera en D1 (`notes`, misma clave) y pasa a KV
// sola en cuanto se puede. La copia de D1 dura un día más, porque KV tarda en verse en todas partes.
async function getUser(env, id) {
  const k = `u2:${id}`;
  const d = await env.USERS.get(k, "json");
  if (d) return d;
  const db = await d1(env).catch(() => null);
  const row = db && (await db.prepare("SELECT v, exp FROM notes WHERE k = ?").bind(k).first().catch(() => null));
  if (!row || (row.exp && row.exp < Date.now())) return null;
  if (!row.exp)
    await env.USERS.put(k, row.v)
      .then(() => db.prepare("UPDATE notes SET exp = ?2 WHERE k = ?1").bind(k, Date.now() + 864e5).run())
      .catch(() => {});
  return JSON.parse(row.v);
}
async function putUser(env, id, d) {
  const k = `u2:${id}`, v = JSON.stringify(d);
  try {
    await env.USERS.put(k, v);
  } catch (e) {
    // Solo si no está en KV: ahí manda KV, y un cambio guardado en D1 no se vería.
    const db = (await env.USERS.get(k)) ? null : await d1(env).catch(() => null);
    if (!db) throw new Error(errorText(e));
    await db.prepare("INSERT INTO notes (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2, exp = NULL").bind(k, v).run();
  }
}
async function delUser(env, id) {
  await env.USERS.delete(`u2:${id}`).catch((e) => { throw new Error(errorText(e)); });
  await noteDel(env, `u2:${id}`);
}
/** Todas las cuentas: las de KV y las que esperan en D1. */
async function listUsers(env) {
  const out = await listPrefix(env, "u2:");
  const db = await d1(env).catch(() => null);
  if (!db) return out;
  const have = new Set(out.map(([id]) => id));
  const { results } = await db.prepare("SELECT k, v FROM notes WHERE k >= 'u2:' AND k < 'u2;' AND (exp IS NULL OR exp > ?)").bind(Date.now()).all();
  for (const r of results) if (!have.has(r.k.slice(3))) out.push([r.k.slice(3), JSON.parse(r.v)]);
  return out;
}
const getProvider = (env, id) => (id ? env.USERS.get(`p2:${id}`, "json") : null);
const putProvider = (env, p) => env.USERS.put(`p2:${p.id}`, JSON.stringify(p));

async function listPrefix(env, prefix) {
  // Primero los nombres y luego los datos en paralelo (de uno en uno, con cientos de
  // usuarios, el panel tardaba minutos en cargar).
  const names = [];
  let cursor;
  do {
    const page = await env.USERS.list({ prefix, cursor });
    for (const k of page.keys) names.push(k.name);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  const out = [];
  for (let i = 0; i < names.length; i += 50) {
    const chunk = names.slice(i, i + 50);
    const vals = await Promise.all(chunk.map((n) => env.USERS.get(n, "json").catch(() => null)));
    chunk.forEach((n, j) => { if (vals[j]) out.push([n.slice(prefix.length), vals[j]]); });
  }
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

/** Dueño (`own`) de los usuarios y proveedores de la segunda entrada (ADMIN2_PASSWORD). Los de siempre no lo llevan. */
const OWN2 = "2";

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
    const p = await getProvider(env, b.providerId);
    if (!p || (p.own || "") !== (d.own || "")) return "Elige un proveedor";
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


// ---------- agenda deportiva (Deportes hoy) ----------
// La agenda la saca el Worker de Telegram (otra cuenta de Cloudflare). El panel
// hace de intermediario para que las apps no llamen a otro dominio: la pide, la
// deja en un formato pequeño y la guarda 15 minutos. No tiene nada del proveedor:
// los canales se buscan en la lista dentro de cada aparato.
const SPORT_EMOJI = {
  "Fútbol": "⚽", "Fútbol americano": "🏈", "Tenis": "🎾", "Pádel": "🏓", "Ciclismo": "🚴",
  "Deportes urbanos": "🛹", "Motor": "🏎️", "Baloncesto": "🏀", "Boxeo": "🥊", "MMA": "🥋",
  "Golf": "⛳", "Balonmano": "🤾", "Vóley playa": "🏐", "Voleibol": "🏐", "Rugby": "🏉",
  "Fútbol sala": "⚽", "Piragüismo": "🚣", "Waterpolo": "🤽", "Natación": "🏊", "Atletismo": "🏃",
  "Gimnasia": "🤸", "Hockey hierba": "🏑", "Hockey": "🏒", "Triatlón": "🏊", "Pentatlón moderno": "🏅",
  "Remo": "🚣", "Vela": "⛵", "Surf": "🏄", "Hípica": "🏇", "Snooker": "🎱", "Tauromaquia": "🐂",
  "Deportes de invierno": "⛷️", "Esquí": "⛷️", "Otros": "🏆",
};
const AGENDA_TTL = 15 * 60;
const clean = (v, max = 160) => String(v ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, max);

/** Diferencia de Madrid con UTC (en minutos) en una fecha dada. */
function madridOffset(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Madrid", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(date);
  const g = (t) => Number(parts.find((p) => p.type === t)?.value);
  return (Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) - Math.floor(date.getTime() / 60000) * 60000) / 60000;
}
function madridToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
}
/** "2026-12-12" + "21:00" (hora de Madrid) → milisegundos. */
function madridTime(fecha, hora) {
  const d = /^(\d{4})-(\d\d)-(\d\d)$/.exec(fecha || "");
  const h = /^(\d{1,2})[:.](\d\d)/.exec(hora || "");
  if (!d || !h) return null;
  const guess = Date.UTC(+d[1], +d[2] - 1, +d[3], +h[1], +h[2]);
  return guess - madridOffset(new Date(guess)) * 60000;
}

function agendaFrom(raw) {
  const today = madridToday();
  const seen = new Set();
  const events = [];
  for (const e of Array.isArray(raw?.eventos) ? raw.eventos : []) {
    const canales = (Array.isArray(e.canales) ? e.canales : []).map((c) => clean(c, 60)).filter(Boolean).slice(0, 6);
    const hora = clean(e.hora, 5);
    if (!canales.length || !/^\d{1,2}[:.]\d\d$/.test(hora)) continue;
    const fecha = /^\d{4}-\d\d-\d\d$/.test(e.fecha || "") ? e.fecha : today;
    const deporte = clean(e.deporte, 40) || "Otros";
    const local = clean(e.local, 60).replace(/\s*\((?:M|F)\)\s*$/i, "");
    const visitante = clean(e.visitante, 60).replace(/\s*\((?:M|F)\)\s*$/i, "");
    const competicion = clean(e.competicion || e.detalles, 100);
    let titulo = local && visitante ? `${local} - ${visitante}` : "";
    if (!titulo) titulo = [clean(e.nombreEvento, 80), clean(e.fase, 60)].filter(Boolean).join(" · ");
    if (!titulo && e.participantes) titulo = clean(e.participantes, 120);
    if (!titulo) titulo = competicion || deporte;
    const sub = titulo === competicion ? "" : competicion;
    const start = madridTime(fecha, hora.replace(".", ":"));
    const id = `${fecha}|${hora}|${titulo}`.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    events.push({ id, fecha, hora: hora.replace(".", ":").padStart(5, "0"), start, deporte, emoji: SPORT_EMOJI[deporte] || "🏆", titulo, competicion: sub, canales });
  }
  events.sort((a, b) => (a.start ?? 0) - (b.start ?? 0) || a.titulo.localeCompare(b.titulo));
  const sports = [...new Set(events.map((e) => e.deporte))].map((name) => ({
    name, emoji: SPORT_EMOJI[name] || "🏆", count: events.filter((e) => e.deporte === name).length,
  }));
  sports.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "es"));
  return { fecha: today, at: Date.now(), sports, events };
}

async function agendaUrl(env) {
  return (await env.USERS.get("meta:agendaurl")) || env.AGENDA_URL || "";
}

async function fetchAgenda(env, base) {
  const url = base.replace(/\/+$/, "").replace(/\/events$/, "") + "/events";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
    const raw = await res.json().catch(() => null);
    if (!res.ok || !raw || raw.correcto === false) throw new Error(raw?.error || `La agenda respondió ${res.status}`);
    return agendaFrom(raw);
  } finally {
    clearTimeout(timer);
  }
}

/** Agenda de hoy: caché de 15 min; si la agenda falla, la última buena del día. */
async function getAgenda(env, ctx, refresh = false) {
  const base = await agendaUrl(env);
  if (!base) return { error: "La agenda deportiva no está configurada en el panel", status: 503 };
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request("https://zenit-agenda.local/v1?" + encodeURIComponent(base));
  if (cache && !refresh) {
    const hit = await cache.match(cacheKey);
    if (hit) return { data: await hit.json() };
  }
  try {
    const data = await fetchAgenda(env, base);
    const learn = rememberTeams(env, data);
    ctx?.waitUntil ? ctx.waitUntil(learn) : await learn;
    if (cache) {
      const put = cache.put(cacheKey, new Response(JSON.stringify(data), { headers: { "cache-control": `max-age=${AGENDA_TTL}` } }));
      ctx?.waitUntil ? ctx.waitUntil(put) : await put;
    }
    // Copia de respaldo (como mucho cada 30 min: KV gratis tiene pocas escrituras).
    const last = await env.USERS.get("agenda:last", "json").catch(() => null);
    if (!last || last.fecha !== data.fecha || Date.now() - (last.at || 0) > 30 * 60000)
      await env.USERS.put("agenda:last", JSON.stringify(data), { expirationTtl: 2 * 86400 }).catch(() => {});
    return { data };
  } catch (e) {
    const last = await env.USERS.get("agenda:last", "json").catch(() => null);
    if (last && last.fecha === madridToday()) return { data: { ...last, stale: true } };
    return { error: `No se ha podido leer la agenda: ${e.message || e}`, status: 502 };
  }
}

// Equipos que han salido alguna vez en la agenda (para elegir «Mis equipos» en las apps
// aunque ese día no jueguen). KV `agenda:teams` = { nombre: "deporte" }; solo se escribe si hay nuevos.
async function rememberTeams(env, data) {
  try {
    const known = (await env.USERS.get("agenda:teams", "json").catch(() => null)) || {};
    let added = 0;
    for (const e of data.events || []) {
      const parts = String(e.titulo || "").split(" - ").map((t) => t.trim()).filter(Boolean);
      if (parts.length !== 2) continue;
      for (const t of parts) if (t.length <= 60 && !(t in known)) { known[t] = e.deporte || ""; added++; }
    }
    if (!added) return;
    const names = Object.keys(known);
    // Como mucho 4000 (se quitan los más antiguos).
    for (const n of names.slice(0, Math.max(0, names.length - 4000))) delete known[n];
    await env.USERS.put("agenda:teams", JSON.stringify(known));
  } catch { /* no es importante */ }
}

// ---------- avisos del administrador ----------
// El texto va cifrado (lo cifra el navegador del administrador y lo abren las apps).
// "to" es "all" o la lista de ids de usuario (HMAC del nombre, como siempre).
const getNotices = async (env) => (await env.USERS.get("notices", "json")) || [];
// Los de «todos» son para los usuarios de la entrada principal, que es quien los manda.
const noticesFor = (list, id, own) =>
  list.filter((n) => ((n.to === "all" && !own) || (Array.isArray(n.to) && n.to.includes(id))) && (!n.until || Date.parse(n.until) > Date.now()));

async function userFromToken(env, request) {
  const p = await verifyToken(env, tokenFrom(request));
  if (!p || p.role !== "user") return null;
  const data = await getUser(env, p.u);
  if (!data || data.enabled === false || (data.tokenVersion || 0) !== p.v) return null;
  return { id: p.u, data };
}

// ---------- rutas ----------
async function handleApi(request, env, url, ctx) {
  const path = url.pathname;
  const method = request.method;
  const ip = request.headers.get("cf-connecting-ip") || "local";

  // --- Apps ---
  if (path === "/api/login" && method === "POST") {
    const fails = await getFails(env, "user", ip);
    if (fails >= MAX_FAILS) return json({ error: "Demasiados intentos. Prueba en 15 minutos." }, 429);
    const hadFails = fails > 0;
    const { id, pass } = await readJson(request);
    const data = ID_RE.test(String(id || "")) ? await getUser(env, id) : null;
    let ok = false;
    if (data && typeof pass === "string" && pass) ok = safeEqual((await hashPassword(pass, data.salt)).hash, data.hash);
    if (!ok) {
      await registerFail(env, "user", ip);
      return json({ error: "Usuario o contraseña incorrectos" }, 401);
    }
    if (data.enabled === false) return json({ error: "Cuenta desactivada. Habla con el administrador." }, 403);
    if (hadFails) await clearFails(env, "user", ip);
    // Con D1 la hora de entrada va ahí: así iniciar sesión no gasta escrituras de KV
    // (plan gratis: ~1.000 al día), aunque entre mucha gente el mismo día.
    const at = now();
    const seen = await getSeen(env, id).catch(() => null);
    if (!(await putSeen(env, id, at, seen?.apps || data.apps || {}).catch(() => false)) && !env.SYNC) {
      data.lastLogin = at;
      data.lastSeen = at;
      await putUser(env, id, data).catch(() => {}); // apuntar la hora no puede impedir entrar
    }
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
  // Cada perfil de la cuenta tiene su documento (?p=<perfil>); sin "p", el
  // principal, que además lleva la lista de perfiles y Organizar.
  if (path === "/api/sync") {
    const p = await verifyToken(env, tokenFrom(request));
    if (!p || p.role !== "user") return json({ error: "Sesión no válida" }, 401);
    const data = await getUser(env, p.u);
    if (!data || data.enabled === false || (data.tokenVersion || 0) !== p.v) return json({ error: "Sesión no válida" }, 401);
    const profile = url.searchParams.get("p") || "";
    if (profile && !/^[a-z0-9]{1,12}$/.test(profile)) return json({ error: "Perfil no válido" }, 400);
    const docId = profile ? `${p.u}~${profile}` : p.u;
    await touchSeen(env, p.u, data, url).catch(() => undefined);
    if (method === "DELETE") {
      if (!profile) return json({ error: "Método no permitido" }, 405);
      await deleteProfileSync(env, docId);
      return json({ ok: true });
    }
    const current = await getSync(env, docId);
    if (method === "GET") return json(current);
    if (method !== "POST") return json({ error: "Método no permitido" }, 405);
    const body = await readJson(request);
    const blob = String(body.blob || "");
    if (!/^v1\.[\w-]+\.[\w-]+$/.test(blob)) return json({ error: "Datos no válidos" }, 400);
    if (blob.length > 4_000_000) return json({ error: "Demasiados datos" }, 413);
    if (Number(body.base) !== (current.rev || 0)) return json(current, 409);
    const next = { rev: (current.rev || 0) + 1, blob, at: Date.now() };
    if (!(await putSync(env, docId, current.rev || 0, next))) return json(await getSync(env, docId), 409);
    return json({ rev: next.rev, at: next.at });
  }

  // Límite de conexiones: qué aparatos de la cuenta están viendo algo ahora. La cuenta se mira en KV solo al
  // empezar; el «sigo viendo» va muy a menudo y le basta con la firma del token.
  if (path === "/api/watching" && method === "POST") {
    const body = await readJson(request);
    const p = await verifyToken(env, tokenFrom(request));
    const id = body.fresh ? (await userFromToken(env, request))?.id : p?.role === "user" ? p.u : null;
    if (!id) return json({ error: "Sesión no válida" }, 401);
    const app = APP_RE.exec(String(url.searchParams.get("app") || ""))?.[1] || "";
    const r = await watching(env, id, body, app);
    return r ? json(r) : json({ error: "Datos no válidos" }, 400);
  }

  // Deportes hoy: agenda de todos los deportes para la pantalla de Inicio.
  if (path === "/api/agenda" && method === "GET") {
    const who = await userFromToken(env, request);
    if (!who) return json({ error: "Sesión no válida" }, 401);
    const r = await getAgenda(env, ctx);
    return r.error ? json({ error: r.error }, r.status) : json(r.data);
  }

  // Todos los equipos vistos en la agenda (para «Mis equipos»).
  if (path === "/api/agenda/teams" && method === "GET") {
    const who = await userFromToken(env, request);
    if (!who) return json({ error: "Sesión no válida" }, 401);
    const known = (await env.USERS.get("agenda:teams", "json").catch(() => null)) || {};
    return json({ teams: Object.entries(known).map(([name, sport]) => ({ name, sport })) });
  }

  // Avisos del administrador para este usuario (cifrados).
  if (path === "/api/notices" && method === "GET") {
    const who = await userFromToken(env, request);
    if (!who) return json({ error: "Sesión no válida" }, 401);
    const list = noticesFor(await getNotices(env), who.id, who.data.own).map(({ id, textEnc, at, until }) => ({ id, textEnc, at, until: until || null }));
    return json({ notices: list });
  }

  if (path === "/api/playlist") {
    return json({ error: "La versión web no está disponible. Usa la app Zenit Play en tu Mac, Android TV o Fire TV." }, 403);
  }

  // --- Administración ---
  if (path === "/api/admin/login" && method === "POST") {
    if (!env.ADMIN_PASSWORD) return json({ error: "Falta configurar ADMIN_PASSWORD" }, 500);
    if (await tooManyFails(env, "admin", ip)) return json({ error: "Demasiados intentos. Prueba en 15 minutos." }, 429);
    const { password } = await readJson(request);
    // Segunda entrada (opcional): mismo panel, pero con sus propios proveedores y usuarios.
    const main = Boolean(password) && safeEqual(password, env.ADMIN_PASSWORD);
    const second = !main && Boolean(password && env.ADMIN2_PASSWORD) && safeEqual(password, env.ADMIN2_PASSWORD);
    if (!main && !second) {
      await registerFail(env, "admin", ip);
      return json({ error: "Contraseña incorrecta" }, 401);
    }
    await clearFails(env, "admin", ip);
    return json({ token: await signToken(env, { role: "admin", ...(second ? { own: OWN2 } : {}), exp: Date.now() + 12 * 3600e3 }) });
  }

  // La hora de verdad y la zona horaria de la conexión: hay teles con la hora mal
  // puesta y «acabas a las…» salía desplazado. No guarda nada.
  if (path === "/api/clock" && method === "GET") {
    return json({ now: Date.now(), tz: (request.cf && request.cf.timezone) || "Europe/Madrid" });
  }

  // Última versión de cada app (no tiene nada secreto): las apps avisan si hay una nueva.
  if (path === "/api/app-version" && method === "GET") {
    return json((await env.USERS.get("appversion", "json")) || {});
  }

  if (!path.startsWith("/api/admin/")) return json({ error: "No encontrado" }, 404);
  const adm = await verifyToken(env, tokenFrom(request));
  if (!adm || adm.role !== "admin" || (adm.own && !env.ADMIN2_PASSWORD)) return json({ error: "No autorizado" }, 401);
  // Cada entrada ve y cambia solo lo suyo; a la segunda no se le deja nada más que proveedores y usuarios.
  const own = adm.own || "";
  const mine = (x) => ((x?.own || "") === own ? x : null);
  if (own && !/^\/api\/admin\/(providers|users)(\/|$)/.test(path) && !(method === "GET" && /^\/api\/admin\/(keycheck|app-version)$/.test(path)))
    return json({ error: "No disponible" }, 403);

  // Comprobación de clave: un dato cifrado conocido para saber si la clave pegada es la buena.
  if (path === "/api/admin/keycheck") {
    if (method === "GET") return json({ keyCheck: await env.USERS.get("meta:keycheck"), second: Boolean(own) });
    if (method === "PUT") {
      const { keyCheck, replace } = await readJson(request);
      if (!isBlob(keyCheck)) return json({ error: "Comprobación no válida" }, 400);
      const current = await env.USERS.get("meta:keycheck");
      if (current && !replace) return json({ error: "Ya hay una clave configurada" }, 409);
      if (current && replace) {
        // Clave nueva: lo cifrado con la anterior deja de servir.
        for (const [k] of await listUsers(env)) await delUser(env, k);
        for (const [k] of await listPrefix(env, "p2:")) await env.USERS.delete(`p2:${k}`);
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

  // Agenda deportiva: dirección del Worker de la agenda.
  if (path === "/api/admin/agenda" && method === "GET") {
    return json({ url: await agendaUrl(env) });
  }
  if (path === "/api/admin/agenda" && method === "POST") {
    const b = await readJson(request);
    const u = String(b.url || "").trim().slice(0, 300);
    if (u && !/^https:\/\/[^\s/]+/i.test(u)) return json({ error: "La dirección tiene que empezar por https://" }, 400);
    if (u) await env.USERS.put("meta:agendaurl", u.replace(/\/+$/, "").replace(/\/events$/, ""));
    else await env.USERS.delete("meta:agendaurl");
    if (!u) return json({ ok: true, url: "" });
    const r = await getAgenda(env, ctx, true);
    if (r.error) return json({ error: r.error }, r.status);
    return json({ ok: true, url: await agendaUrl(env), events: r.data.events.length, sports: r.data.sports.length });
  }

  // Avisos
  if (path === "/api/admin/notices" && method === "GET") {
    return json({ notices: await getNotices(env) });
  }
  if (path === "/api/admin/notices" && method === "POST") {
    const b = await readJson(request);
    if (!isBlob(b.textEnc)) return json({ error: "Escribe el aviso" }, 400);
    const to = b.to === "all" ? "all" : Array.isArray(b.to) ? b.to.filter((x) => ID_RE.test(String(x))).slice(0, 500) : [];
    if (to !== "all" && !to.length) return json({ error: "Elige a quién va el aviso" }, 400);
    let until = Date.now() + Math.min(60, Math.max(1, Math.floor(Number(b.days) || 7))) * 864e5;
    // "last": último día que se ve, entero; se quita a las 00:00 del día siguiente, hora de Madrid.
    const last = b.last ? String(b.last) : undefined;
    if (last) {
      const day = Date.parse(last);
      if (!/^\d{4}-\d\d-\d\d$/.test(last) || Number.isNaN(day)) return json({ error: "Elige el último día del aviso" }, 400);
      until = madridTime(new Date(day + 864e5).toISOString().slice(0, 10), "00:00");
      if (until <= Date.now()) return json({ error: "Ese día ya ha pasado" }, 400);
      if (until > Date.now() + 61 * 864e5) return json({ error: "Como mucho, 60 días" }, 400);
    }
    const notice = { id: crypto.randomUUID().slice(0, 12), textEnc: b.textEnc, to, at: now(), until: new Date(until).toISOString(), last };
    const list = (await getNotices(env)).filter((n) => !n.until || Date.parse(n.until) > Date.now());
    list.unshift(notice);
    await env.USERS.put("notices", JSON.stringify(list.slice(0, 50)));
    return json({ notice }, 201);
  }
  const nm = path.match(/^\/api\/admin\/notices\/([\w-]+)$/);
  if (nm && method === "DELETE") {
    const list = (await getNotices(env)).filter((n) => n.id !== nm[1]);
    await env.USERS.put("notices", JSON.stringify(list));
    return json({ ok: true });
  }

  // Proveedores
  if (path === "/api/admin/app-version" && method === "GET") {
    return json((await env.USERS.get("appversion", "json")) || {});
  }
  if (path === "/api/admin/app-version" && method === "POST") {
    const body = await request.json().catch(() => ({}));
    const stored = (await env.USERS.get("appversion", "json")) || {};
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
        notes: String(v.notes || "").trim().slice(0, 1000) || undefined,
        // Novedades de las últimas compilaciones (las pone zenit/publish.mjs). Si no
        // llegan (guardar desde el admin), se quedan las que había.
        changes: (Array.isArray(v.changes) ? v.changes : stored[p]?.changes || [])
          .map((c) => ({ build: Math.floor(Number(c?.build)), notes: String(c?.notes || "").trim().slice(0, 1000) }))
          .filter((c) => Number.isFinite(c.build) && c.build > 0 && c.notes)
          .slice(0, 10),
      };
      // Versión importante: las apps más antiguas que esta avisan siempre (sin esperar 24 h).
      const urgent = Math.floor(Number("urgent" in v ? v.urgent : stored[p]?.urgent));
      if (Number.isFinite(urgent) && urgent > 0 && urgent <= build) clean[p].urgent = urgent;
    }
    await env.USERS.put("appversion", JSON.stringify(clean));
    return json(clean);
  }
  if (path === "/api/admin/providers" && method === "GET") {
    // Cuántos usuarios tiene cada uno lo cuenta el panel con la lista de usuarios.
    const providers = (await listPrefix(env, "p2:")).map(([, p]) => p).filter(mine);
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
    const p = { id: crypto.randomUUID().slice(0, 8), ...r, ...(own ? { own } : {}), updatedAt: now() };
    await putProvider(env, p);
    return json({ provider: p }, 201);
  }

  const pm = path.match(/^\/api\/admin\/providers\/([\w-]+)$/);
  if (pm) {
    const p = mine(await getProvider(env, pm[1]));
    if (!p) return json({ error: "Proveedor no encontrado" }, 404);
    if (method === "DELETE") {
      const inUse = (await listUsers(env)).filter(([, d]) => d.providerId === p.id).length;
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
    const users = (await listUsers(env)).filter(([, d]) => mine(d)).map(([id, d]) => publicUser(id, { ...d, ...(seen.get(id) || {}) }));
    return json({ users, syncStore: env.SYNC ? "d1" : "kv" });
  }

  if (path === "/api/admin/users" && method === "POST") {
    const b = await readJson(request);
    if (!ID_RE.test(String(b.id || "")) || !isBlob(b.nameEnc)) return json({ error: "Usuario no válido" }, 400);
    if (typeof b.pass !== "string" || b.pass.length < 16) return json({ error: "Contraseña no válida" }, 400);
    if (await getUser(env, b.id)) return json({ error: "Ese usuario ya existe" }, 409);
    const d = { enabled: true, nameEnc: b.nameEnc, createdAt: now(), tokenVersion: 0, ...(own ? { own } : {}) };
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
    const target = b.providerId ? mine(await getProvider(env, b.providerId)) : null;
    if (b.providerId && !target) return json({ error: "Proveedor no encontrado" }, 404);
    const results = [];
    for (const id of ids) {
      const d = mine(await getUser(env, id));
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
    const d = mine(await getUser(env, id));
    if (!d) return json({ error: "Usuario no encontrado" }, 404);
    if (method === "DELETE") {
      await delUser(env, id);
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

// ---------- bot de Telegram para altas (Ibérica + MaxPlayer + Zenit) ----------
// Crea, edita, extiende y borra líneas a la vez en:
//  - Ibérica (API de revendedor Xtream-Masters: XM_URL + XM_KEY),
//  - MaxPlayer (API pública: MP_TOKEN + MP_DOMAIN),
//  - Zenit (este panel, proveedor BOT_PROVIDER, mismo usuario y contraseña).
// Es la única parte del panel que habla con un proveedor y que tiene la clave de cifrado
// (ZENIT_KEY), porque tiene que crear usuarios sin navegador. Todo va en secretos de
// Cloudflare. Solo obedece a los chats de BOT_CHAT_ID.
//
// Secretos (npx wrangler pages secret put NOMBRE --project-name zenit-play-app):
//   BOT_TOKEN    token de @BotFather          BOT_CHAT_ID  tu ID de Telegram (varios: 1,2)
//   BOT_SECRET   cadena aleatoria larga       ZENIT_KEY    la clave del panel
//   XM_URL       «API Endpoint» de Ibérica    XM_KEY       «API Key» de Ibérica
//   MP_TOKEN     clave mpk_… de MaxPlayer     MP_DOMAIN    «Domain ID» de MaxPlayer
//   BOT_PROVIDER nombre del proveedor en Zenit (ej. «Prov 1»)
// Activar: abrir https://<panel>/api/telegram/setup?secret=<BOT_SECRET>

const SAFE = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz123456789"; // sin l, I, 0, O, o
function randomText(n = 10) {
  const r = crypto.getRandomValues(new Uint8Array(n * 2));
  let s = "";
  for (const b of r) {
    if (b >= 252) continue; // 252 = 4 × 63: sin sesgo (57 símbolos → se descartan los altos)
    s += SAFE[b % SAFE.length];
    if (s.length === n) break;
  }
  return s.length === n ? s : randomText(n);
}
const USER_RE = /^[A-Za-z0-9_.-]{4,30}$/;
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const cut = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// --- Telegram ---
async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok && !/message is not modified/.test(j.description || "")) console.warn("telegram", method, j.description);
  return j;
}
// Al volver al menú se borra lo anterior del chat: los ids de un chat privado son seguidos, así que se borran
// los 100 anteriores al mensaje pulsado y también los 60 de después (el botón puede estar en un mensaje
// que quedó por encima de otros, p. ej. la ficha y luego el mensaje para el cliente). Telegram salta los
// que no existen o tienen más de 48 h. El menú nuevo se manda después, así que no se borra.
async function clearChat(send, chat, upto) {
  if (!upto) return;
  const after = [], before = [];
  for (let i = upto + 60; i > upto; i--) after.push(i);
  for (let i = upto; i > Math.max(0, upto - 100); i--) before.push(i);
  await send("deleteMessages", { chat_id: chat, message_ids: after });
  await send("deleteMessages", { chat_id: chat, message_ids: before });
}
const kb = (rows) => ({ inline_keyboard: rows.filter((r) => r && r.length).map((r) => r.map(([text, data]) => ({ text, callback_data: data }))) });
const say = (env, chat, text, rows) =>
  tg(env, "sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...(rows ? { reply_markup: kb(rows) } : {}) });
const edit = (env, chat, msg, text, rows) =>
  tg(env, "editMessageText", { chat_id: chat, message_id: msg, text, parse_mode: "HTML", disable_web_page_preview: true, ...(rows ? { reply_markup: kb(rows) } : {}) });

// --- estado de la conversación (D1 si la hay; si no, KV con caducidad) ---
async function botState(env, chat, next) {
  const db = await d1(env).catch(() => null);
  if (db) {
    await db.prepare("CREATE TABLE IF NOT EXISTS bot_state (chat TEXT PRIMARY KEY, data TEXT, at INTEGER)").run();
    if (next === undefined) {
      const row = await db.prepare("SELECT data, at FROM bot_state WHERE chat = ?").bind(String(chat)).first();
      return row && Date.now() - row.at < 3600_000 ? JSON.parse(row.data) : {};
    }
    await db
      .prepare("INSERT INTO bot_state (chat, data, at) VALUES (?1, ?2, ?3) ON CONFLICT(chat) DO UPDATE SET data = ?2, at = ?3")
      .bind(String(chat), JSON.stringify(next || {}), Date.now())
      .run();
    return next;
  }
  if (next === undefined) return (await env.USERS.get(`bot:${chat}`, "json")) || {};
  if (!next || !Object.keys(next).length) await env.USERS.delete(`bot:${chat}`);
  else await env.USERS.put(`bot:${chat}`, JSON.stringify(next), { expirationTtl: 3600 });
  return next;
}

// --- Ibérica (Xtream-Masters) ---
async function xm(env, action, params = {}, post = false) {
  const url = new URL(env.XM_URL);
  const all = { api_key: env.XM_KEY, action, ...params };
  let r;
  if (post) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== null) body.set(k, String(v));
    r = await fetch(url, { method: "POST", body });
  } else {
    for (const [k, v] of Object.entries(all)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    r = await fetch(url);
  }
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`Ibérica no responde bien (HTTP ${r.status})`); }
  if (j && j.status && j.status !== "STATUS_SUCCESS")
    throw new Error(j.hint || j.message || j.error || (j.status === "STATUS_EXISTS_USERNAME" ? "Ese usuario ya existe en Ibérica" : j.status));
  return j;
}
const xmRows = (j) => (Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.aaData) ? j.aaData : Array.isArray(j?.data?.rows) ? j.data.rows : []);
async function xmPackages(env, trial) {
  const list = xmRows(await xm(env, "packages"));
  return list.filter((p) => Boolean(Number(p.is_trial)) === Boolean(trial));
}
const pkgName = (p) => p.package_name || p.name || `Plan ${p.id}`;
async function xmLine(env, id) {
  const j = await xm(env, "get_line", { id });
  return j.data || j;
}
async function xmFindByName(env, username) {
  const rows = xmRows(await xm(env, "get_lines", { line_username: username, limit: 5 }));
  return rows.find((r) => String(r.username).toLowerCase() === username.toLowerCase()) || null;
}

// --- MaxPlayer ---
async function mp(env, method, path, body) {
  const r = await fetch("https://api.maxplayer.tv/v3/api/public" + path, {
    method,
    headers: { "Api-Token": env.MP_TOKEN, "content-type": "application/json", accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === 0) throw new Error(j.error || `MaxPlayer respondió ${r.status}`);
  return j;
}
async function mpFind(env, username) {
  const j = await mp(env, "POST", "/users/search?limit=20", { username });
  return (j.users || []).find((u) => String(u.username).toLowerCase() === username.toLowerCase()) || null;
}
// Pone el usuario/contraseña de Ibérica en las listas del cliente en MaxPlayer.
// PUT /users/list solo sirve si la lista está en nuestro dominio (MP_DOMAIN); si el cliente
// la tiene en otro dominio (p. ej. puesta a mano) MaxPlayer dice «No list found for that
// user and domain». Por eso se leen sus listas y se cambia cada una por su id.
async function mpSetLists(env, customerId, user, pass) {
  const dom = String(env.MP_DOMAIN);
  const creds = { iptv_username: user, iptv_password: pass };
  let lists;
  try { lists = (await mp(env, "GET", `/customers/${customerId}/lists`)).data || []; }
  catch (e) {
    await mp(env, "PUT", "/users/list", { user_id: customerId, domain_id: dom, ...creds });
    return "hecho";
  }
  const xtream = lists.filter((l) => !l.iptv_info || !l.iptv_info.type || l.iptv_info.type === "xtream");
  const ours = xtream.filter((l) => String(l.domain_id) === dom);
  const targets = ours.length ? ours : xtream;
  if (!targets.length) {
    await mp(env, "POST", "/users/list", { user_id: customerId, domain_id: dom, ...creds });
    return "hecho (no tenía lista: añadida)";
  }
  const bad = [];
  for (const l of targets) {
    try { await mp(env, "PUT", `/customers/${customerId}/lists/${l.id}`, creds); }
    catch (e) { bad.push(`«${l.name || l.id}»: ${e.message}`); }
  }
  if (bad.length === targets.length) throw new Error(bad.join("; "));
  return bad.length ? `hecho, salvo ${bad.join("; ")}` : targets.length > 1 ? `hecho (${targets.length} listas)` : "hecho";
}
const mpOn = (env) => Boolean(env.MP_TOKEN && env.MP_DOMAIN);

// --- Zenit (este panel) ---
let zk = null;
async function zKeys(env) {
  if (zk && zk.raw === env.ZENIT_KEY) return zk;
  const bytes = b64u.dec(String(env.ZENIT_KEY || "").trim());
  if (bytes.length !== 32) throw new Error("Falta el secreto ZENIT_KEY (o no es la clave del panel)");
  const master = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sign = (t) => crypto.subtle.sign("HMAC", master, enc.encode(t));
  zk = {
    raw: env.ZENIT_KEY,
    aes: await crypto.subtle.importKey("raw", await sign("zenit-enc-v1"), "AES-GCM", false, ["encrypt", "decrypt"]),
    id: await crypto.subtle.importKey("raw", await sign("zenit-id-v1"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
  };
  return zk;
}
async function zSeal(env, obj) {
  const K = await zKeys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, K.aes, enc.encode(JSON.stringify(obj)));
  return `v1.${b64u.enc(iv)}.${b64u.enc(ct)}`;
}
async function zId(env, name) {
  const K = await zKeys(env);
  return b64u.enc(await crypto.subtle.sign("HMAC", K.id, enc.encode("user:" + name.trim().toLowerCase()))).slice(0, 32);
}
async function zPassHash(env, name, pass) {
  // Igual que la app: PBKDF2 del login con sal derivada del id; luego, como en /api/admin/users.
  const salt = enc.encode("zenit-login:" + (await zId(env, name)));
  const key = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveBits"]);
  const login = b64u.enc(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256));
  return hashPassword(login);
}
/** El bot no toca las cuentas de la segunda entrada del panel. */
async function zUser(env, id) {
  const d = await getUser(env, id);
  if (d?.own) throw new Error("Ese usuario es de la otra entrada del panel: no se ha tocado");
  return d;
}
async function zProvider(env) {
  const all = (await listPrefix(env, "p2:")).map(([, p]) => p).filter((p) => !p.own);
  const want = String(env.BOT_PROVIDER || "").trim().toLowerCase();
  const p = want ? all.find((x) => x.id === env.BOT_PROVIDER || String(x.name).trim().toLowerCase() === want) : all.length === 1 ? all[0] : null;
  if (!p) throw new Error(want ? `No encuentro el proveedor «${env.BOT_PROVIDER}» en Zenit` : "Pon el secreto BOT_PROVIDER con el nombre del proveedor de Zenit");
  return p;
}
async function zCreate(env, name, pass, note) {
  const id = await zId(env, name);
  const old = await zUser(env, id);
  const p = await zProvider(env);
  const d = old || { enabled: true, createdAt: now(), tokenVersion: 0 };
  Object.assign(d, {
    nameEnc: await zSeal(env, { n: name }),
    mode: "provider", providerId: p.id, serverIndex: Number.isInteger(d.serverIndex) ? d.serverIndex : null,
    linked: true, credEnc: await zSeal(env, { u: name, p: pass }),
    ...(await zPassHash(env, name, pass)),
  });
  delete d.urlEnc;
  if (note) d.noteEnc = await zSeal(env, { t: cut(note, 100) });
  if (old) d.tokenVersion = (d.tokenVersion || 0) + 1;
  await putUser(env, id, d);
  return old ? "ya existía: actualizado" : "creado";
}
async function zUpdate(env, name, fn) {
  const id = await zId(env, name);
  const d = await zUser(env, id);
  if (!d) return "no estaba";
  await fn(d, id);
  await putUser(env, id, d);
  return "hecho";
}
// clean = true: la cuenta pasa a otra persona: no se llevan favoritos, historial ni perfiles
// (se borran y la cuenta entra como nueva); los datos de la cuenta (proveedor, activa…) se quedan.
async function zRename(env, oldName, newName, pass, clean) {
  const oldId = await zId(env, oldName), newId = await zId(env, newName);
  const d = await zUser(env, oldId);
  if (!d) return zCreate(env, newName, pass);
  if (await getUser(env, newId)) throw new Error(`«${newName}» ya existe en Zenit`);
  Object.assign(d, {
    nameEnc: await zSeal(env, { n: newName }),
    credEnc: d.linked !== false ? await zSeal(env, { u: newName, p: pass }) : d.credEnc,
    ...(await zPassHash(env, newName, pass)),
    tokenVersion: (d.tokenVersion || 0) + 1,
  });
  await putUser(env, newId, d);
  await delUser(env, oldId);
  if (clean) {
    await deleteSync(env, oldId);
    await deleteSync(env, newId);
    return "hecho (sin perfiles ni historial)";
  }
  // Favoritos, historial y perfiles pasan al nombre nuevo.
  const db = await d1(env).catch(() => null);
  if (db)
    await db.batch([
      db.prepare("UPDATE sync SET id = ?1 || substr(id, ?3) WHERE id = ?2 OR id LIKE ?2 || '~%'").bind(newId, oldId, oldId.length + 1),
      db.prepare("UPDATE seen SET id = ?1 WHERE id = ?2").bind(newId, oldId),
    ]);
  const kv = await env.USERS.get(`s2:${oldId}`);
  if (kv) { await env.USERS.put(`s2:${newId}`, kv); await env.USERS.delete(`s2:${oldId}`); }
  return "hecho";
}

// --- textos ---
const fmtDate = (sec) =>
  new Date(sec * 1000).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
function daysLeft(line) {
  const e = Number(line.exp_date);
  if (!e) return null;
  return (e * 1000 - Date.now()) / 86400_000;
}
function leftText(line) {
  const d = daysLeft(line);
  if (d === null) return "sin caducidad";
  if (d < 0) return "caducada";
  if (d < 1) return `${Math.max(1, Math.round(d * 24))} h`;
  return Math.floor(d) === 1 ? "1 día" : `${Math.floor(d)} días`;
}
function lineIcon(line) {
  const d = daysLeft(line);
  if (String(line.enabled) === "0" || String(line.admin_enabled) === "0") return "⛔";
  if (d !== null && d < 0) return "⚫";
  if (Number(line.active_connections) > 0) return "🟢";
  if (d !== null && d < 7) return "🔴";
  if (String(line.is_trial) === "1") return "🧪";
  return "✅";
}
const results = (lines) => lines.map(([k, v]) => `${/^(creado|hecho|ya existía|no estaba)/.test(v) ? "✅" : v === "—" ? "➖" : "❌"} ${k}: ${esc(v)}`).join("\n");
const menuRows = [
  [["➕ Crear cliente", "new"], ["🧪 Crear demo", "demo"]],
  [["👥 Mis clientes", "l:a:0"], ["🔎 Buscar", "q"]],
  [["⏩ Extender", "ex"], ["📊 Estado", "st"]],
  [["🔴 Caducan pronto", "l:s:0"], ["⚫ Caducados", "l:x:0"]],
  [["🎁 Pruebas", "l:p:0"], ["💳 Saldo", "bal"]],
  [["📣 Avisos a clientes", "avs"], ["🧩 Mensajes P2PTV", "p2"]],
  [["⏰ Aviso de caducidad", "ca"], ["🕘 Últimos cambios", "uc"]],
  [["🔗 Enviar ayuda a un cliente", "ay"]],
];
const MENU_TEXT = "👋 ¿Qué hacemos?";

async function showMenu(env, chat, msg) {
  await botState(env, chat, {});
  return msg ? edit(env, chat, msg, MENU_TEXT, menuRows) : say(env, chat, MENU_TEXT, menuRows);
}

// --- últimos cambios ---
// Las 20 últimas cuentas tocadas desde el bot, la más reciente primero: [{ id, user, note, what: [], t }]. Al volver al
// menú se borra el chat, así que es la forma de volver a encontrar una. Va entera en un apunte (D1), sin contraseñas.
const CHANGES_KEY = "bot:cambios";
async function getChanges(env) {
  try { return JSON.parse((await noteGet(env, CHANGES_KEY)) || "[]"); } catch { return []; }
}
// line: la línea ya con los datos nuevos; sin ella, se pide a Ibérica. Nunca da error: el cambio ya está hecho.
async function noteChange(env, id, what, line) {
  try {
    const l = line || (await xmLine(env, id));
    const list = await getChanges(env);
    const prev = list.find((x) => x.id === String(id));
    const t = Date.now();
    // Lo que se hace seguido con la misma cuenta (usuario y luego nota) sale junto.
    const whats = prev && t - prev.t < 3600_000 ? [...prev.what.filter((w) => w !== what), what].slice(-4) : [what];
    const next = { id: String(id), user: l.username, note: cut(l.reseller_notes, 100), what: whats, t };
    await notePut(env, CHANGES_KEY, JSON.stringify([next, ...list.filter((x) => x !== prev)].slice(0, 20)));
  } catch (e) { console.warn("últimos cambios", e.message); }
}
async function dropChange(env, id) {
  const list = await getChanges(env);
  if (list.some((x) => x.id === String(id))) await notePut(env, CHANGES_KEY, JSON.stringify(list.filter((x) => x.id !== String(id))));
}
async function showChanges(env, chat, msg) {
  const list = (await getChanges(env)).slice(0, 10);
  const text = "🕘 <b>Últimos cambios</b>\n" + (list.length
    ? "Pulsa una cuenta para abrir su ficha.\n\n" +
      list.map((x, i) => `${i + 1}. <b>${esc(x.user)}</b>\n📝 ${esc(x.note || "sin nota")}\n<i>${esc(x.what.join(", "))} · ${whenText(Math.floor(x.t / 1000))}</i>`).join("\n\n")
    : "Todavía no hay ninguno. Aquí saldrán las cuentas que crees o cambies con el bot.");
  const rows = [
    ...list.map((x, i) => [[cut(`${i + 1}. ${x.user}${x.note ? " · " + x.note : ""}`, 60), `f:${x.id}`]]),
    [["🔄 Actualizar", "uc"], ["🏠 Menú", "menu"]],
  ];
  return msg ? edit(env, chat, msg, text, rows) : say(env, chat, text, rows);
}

// --- listas de clientes ---
// Se piden todas las líneas (de 250 en 250) y se ordenan aquí por lo que les queda:
// primero las caducadas, luego las que antes caducan. Así también se cuentan «viendo ahora».
async function allLines(env) {
  const out = [];
  for (let start = 0; start < 5000; start += 250) {
    const j = await xm(env, "get_lines", { start, limit: 250 });
    const rows = xmRows(j);
    out.push(...rows);
    const total = Number(j.total ?? j.recordsTotal ?? NaN);
    if (rows.length < 250 || (total && out.length >= total) || j.has_more === false) break;
  }
  await noteWatching(env, out.filter((l) => Number(l.active_connections) > 0).map((l) => ({ id: l.id, stream: l.stream_display_name })));
  const exp = (l) => (Number(l.exp_date) ? Number(l.exp_date) : Infinity);
  return out.sort((a, b) => exp(a) - exp(b));
}
const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const isExpired = (l) => { const d = daysLeft(l); return d !== null && d < 0; };
const isWatching = (l) => Number(l.active_connections) > 0;
const isSoon = (l) => { const d = daysLeft(l); return d !== null && d >= 0 && d < 7; };
const isDemo = (l) => String(l.is_trial) === "1" && !isExpired(l);
const FILTERS = {
  a: { title: "👥 Clientes · todos", test: () => true },
  v: { title: "🟢 Viendo ahora", test: isWatching },
  s: { title: "🔴 Caducan en 7 días", test: isSoon },
  x: { title: "⚫ Caducados", test: isExpired },
  d: { title: "🧪 Demos en curso", test: isDemo },
  p: { title: "🎁 Pruebas (nota «Disponible prueba»)", test: (l) => isTrialNote(l.reseller_notes) },
};
function searchLines(lines, text) {
  const words = fold(text).split(/\s+/).filter(Boolean);
  return lines.filter((l) => { const hay = fold(`${l.username} ${l.reseller_notes}`); return words.every((w) => hay.includes(w)); });
}
const PAGE = 10;
async function showList(env, chat, msg, filter, start, search) {
  const all = await allLines(env);
  const f = FILTERS[filter] || (filter === "q" ? { title: `🔎 «${esc(search)}»` } : FILTERS.a);
  const rows = filter === "q" ? searchLines(all, search || "") : all.filter(f.test);
  if (start >= rows.length) start = Math.max(0, Math.floor((rows.length - 1) / PAGE) * PAGE);
  const page = rows.slice(start, start + PAGE);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const count = (fn) => all.filter(fn).length;
  const buttons = page.map((l) => [[cut(`${lineIcon(l)} ${l.username} · ${leftText(l)}${l.reseller_notes ? " · " + l.reseller_notes : ""}`, 60), `f:${l.id}`]]);
  const nav = [];
  if (pages > 1) {
    if (start > 0) nav.push(["◀️ Anterior", `l:${filter}:${start - PAGE}`]);
    nav.push([`${Math.floor(start / PAGE) + 1}/${pages}`, `l:${filter}:${start}`]);
    if (start + PAGE < rows.length) nav.push(["Siguiente ▶️", `l:${filter}:${start + PAGE}`]);
  }
  const text = `${f.title}\nTotal: <b>${rows.length}</b> · 🟢 <b>${count(isWatching)}</b> viendo ahora\n` +
    (page.length
      ? "Pulsa un cliente para ver su ficha.\n🟢 viendo · 🔴 caduca en menos de 7 días · ⚫ caducada · 🧪 demo · ⛔ desactivada"
      : "No hay ninguno.");
  const out = [
    ...buttons, nav,
    [["👥 Todos", "l:a:0"], [`🟢 Viendo (${count(isWatching)})`, "l:v:0"]],
    [[`🔴 Caducan (${count(isSoon)})`, "l:s:0"], [`⚫ Caducados (${count(isExpired)})`, "l:x:0"]],
    [[`🧪 Demos (${count(isDemo)})`, "l:d:0"], [`🎁 Pruebas (${count((l) => isTrialNote(l.reseller_notes))})`, "l:p:0"]],
    [["🔎 Buscar", "q"], ["🔄 Actualizar", `l:${filter}:${start}`]],
    [["🏠 Menú", "menu"]],
  ];
  return msg ? edit(env, chat, msg, text, out) : say(env, chat, text, out);
}

async function showStatus(env, chat, msg) {
  const [all, info] = await Promise.all([allLines(env), xm(env, "user_info").catch(() => null)]);
  const credits = info?.data?.credits ?? info?.credits;
  const n = (fn) => all.filter(fn).length;
  const month = Date.now() - 30 * 86400_000;
  const created = all.filter((l) => l.created_at && Date.parse(String(l.created_at).replace(" ", "T")) >= month).length;
  const hasCreated = all.some((l) => l.created_at);
  const disabled = n((l) => String(l.enabled) === "0" || String(l.admin_enabled) === "0");
  const text = [
    "📊 <b>Estado de tus clientes</b>\n",
    `👥 Total: <b>${all.length}</b>`,
    `✅ Activos: <b>${n((l) => !isExpired(l))}</b>`,
    `🟢 Viendo ahora: <b>${n(isWatching)}</b>`,
    `🔴 Caducan en 7 días: <b>${n(isSoon)}</b>`,
    `⚫ Caducados: <b>${n(isExpired)}</b>`,
    `🧪 Demos en curso: <b>${n(isDemo)}</b>`,
    disabled ? `⛔ Desactivados: <b>${disabled}</b>` : "",
    hasCreated ? `🆕 Altas en 30 días: <b>${created}</b>` : "",
    credits !== undefined ? `\n💳 Saldo en Ibérica: <b>${esc(credits)}</b> créditos` : "",
  ].filter((x) => x !== "").join("\n");
  const rows = [
    [[`🟢 Viendo (${n(isWatching)})`, "l:v:0"], [`🔴 Caducan (${n(isSoon)})`, "l:s:0"]],
    [[`⚫ Caducados (${n(isExpired)})`, "l:x:0"], [`🧪 Demos (${n(isDemo)})`, "l:d:0"]],
    [["🔄 Actualizar", "st"], ["🏠 Menú", "menu"]],
  ];
  return msg ? edit(env, chat, msg, text, rows) : say(env, chat, text, rows);
}

// Extender desde el menú: se busca el cliente por usuario o nota.
async function extendSearch(env, chat, text) {
  const found = searchLines(await allLines(env), text);
  if (!found.length) return say(env, chat, `No encuentro a nadie con «${esc(text)}». Escribe otro usuario o parte de la nota:`, [[["✖️ Cancelar", "menu"]]]);
  await botState(env, chat, {});
  if (found.length === 1) return showExtend(env, chat, null, found[0].id);
  const rows = found.slice(0, 20).map((l) => [[cut(`${lineIcon(l)} ${l.username} · ${leftText(l)}${l.reseller_notes ? " · " + l.reseller_notes : ""}`, 60), `e:${l.id}`]]);
  rows.push([["✖️ Cancelar", "menu"]]);
  return say(env, chat, `¿Cuál de ellos?${found.length > 20 ? ` (salen 20 de ${found.length}; escribe algo más concreto para afinar)` : ""}`, rows);
}
async function showExtend(env, chat, msg, id) {
  const [l, pkgs, info] = await Promise.all([xmLine(env, id), xmPackages(env, false), xm(env, "user_info").catch(() => null)]);
  const credits = info?.data?.credits ?? info?.credits;
  const rows = [];
  for (let i = 0; i < pkgs.length; i += 2) rows.push(pkgs.slice(i, i + 2).map((p) => [cut(`${pkgName(p)}${p.credits !== undefined ? ` · ${Number(p.credits)} cr` : ""}`, 40), `ep:${id}:${p.id}`]));
  rows.push([["✖️ Cancelar", `f:${id}`]]);
  const text = [
    `⏩ <b>Extender ${esc(l.username)}</b>`,
    l.reseller_notes ? `📝 ${esc(l.reseller_notes)}` : "",
    `Ahora: ${esc(await planName(env, l, pkgs))} · ${esc(l.max_connections || 1)} conexión(es) · ${isExpired(l) ? "caducada" : `quedan ${leftText(l)}`}`,
    credits !== undefined ? `💳 Tu saldo: <b>${esc(credits)}</b> créditos` : "",
    "\nElige cuánto lo extiendes (se suma a lo que le queda):",
  ].filter(Boolean).join("\n");
  return msg ? edit(env, chat, msg, text, rows) : say(env, chat, text, rows);
}
async function planName(env, l, pkgs) {
  if (l.package_name) return l.package_name;
  if (!l.package_id) return "—";
  const list = pkgs || xmRows(await xm(env, "packages").catch(() => []));
  const p = list.find((x) => String(x.id) === String(l.package_id));
  return p ? pkgName(p) : `Plan ${l.package_id}`;
}

// --- conexión del cliente (ficha) ---
// get_line no trae si está viendo: se pide su fila de get_lines (active_connections, canal, last_active),
// sus conexiones en directo (qué ve y desde cuándo) y, si no está, su última sesión (activity_logs).
// Si Ibérica no deja ver los registros (permiso «Client Connection Logs»), se enseña lo que haya.
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function toSec(v) {
  if (v === null || v === undefined || v === "" || v === "0" || v === 0) return 0;
  if (/^\d+$/.test(String(v))) { const n = Number(v); return n > 1e12 ? Math.floor(n / 1000) : n; }
  const t = Date.parse(String(v).includes("T") ? String(v) : String(v).replace(" ", "T") + "Z");
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}
function agoText(sec) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  if (s < 90) return "hace un momento";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  const d = Math.floor(s / 86400);
  return d === 1 ? "ayer" : `hace ${d} días`;
}
function whenText(sec) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]));
  const year = Number(p.year) !== new Date().getFullYear() ? ` ${p.year}` : "";
  return `${agoText(sec)} (${p.day} ${MESES[Number(p.month) - 1]}${year}, ${p.hour}:${p.minute})`;
}
function durText(s) {
  s = Math.max(0, Math.floor(Number(s) || 0));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
}
const streamName = (r) => r?.stream_display_name || r?.stream_name || r?.title || r?.channel || (r?.stream_id ? `canal ${r.stream_id}` : "");
function deviceText(ua) {
  const u = String(ua || "");
  if (!u) return "";
  const known = [[/zenit/i, "Zenit Play"], [/maxplayer/i, "MaxPlayer"], [/ibo|iboplayer/i, "IBO Player"], [/smarters/i, "Smarters"], [/tivimate/i, "TiviMate"],
    [/vlc/i, "VLC"], [/ott ?navigator/i, "OTT Navigator"], [/kodi/i, "Kodi"], [/aftm|aftt|afts|aftk|fire ?tv/i, "Fire TV"], [/android/i, "Android"],
    [/iphone|ipad|ios/i, "iPhone/iPad"], [/mac os|macintosh/i, "Mac"], [/windows/i, "Windows"], [/tizen|samsung/i, "Samsung"], [/webos|lg/i, "LG"]];
  const hit = known.find(([re]) => re.test(u));
  return hit ? hit[1] : cut(u.split(/[ /(]/)[0], 20);
}
const ZAPPS = { androidtv: "Android TV", firetv: "Fire TV", "mac-arm64": "Mac", "mac-x64": "Mac", windows: "Windows", samsung: "Samsung", lg: "LG", iphone: "iPhone", ipad: "iPad" };
// Ibérica no guarda historial: activity_logs y live_connections solo dan lo que se está viendo AHORA (comprobado con
// /diag el 20-12: sin date_end, last_active siempre null, order_by=date_end da error). Por eso el bot apunta él mismo
// la última vez que vio a cada cliente conectado (al abrir su ficha o una lista) en la tabla `notes` de D1, «bot:xmseen:<id>».
// Van todos en una sola orden y solo se escribe lo que cambia: otro canal, o han pasado 5 minutos.
async function noteWatching(env, lines) {
  if (!lines.length) return;
  const t = Math.floor(Date.now() / 1000);
  try {
    const db = await d1(env);
    if (db)
      return void (await db
        .prepare(
          "INSERT INTO notes (k, v) SELECT json_extract(value, '$.k'), json_extract(value, '$.v') FROM json_each(?1) WHERE true " +
            "ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE json_extract(v, '$.s') IS NOT json_extract(excluded.v, '$.s') " +
            "OR json_extract(v, '$.t') < json_extract(excluded.v, '$.t') - 300"
        )
        .bind(JSON.stringify(lines.map((l) => ({ k: `bot:xmseen:${l.id}`, v: JSON.stringify({ t, s: l.stream || "" }) }))))
        .run());
  } catch (e) { console.warn("viendo", e.message); return; }
  // Sin D1, solo el de la ficha: una lista entera se comería las 1.000 escrituras diarias de KV.
  if (lines.length === 1) await notePut(env, `bot:xmseen:${lines[0].id}`, JSON.stringify({ t, s: lines[0].stream || "" }));
}
// Lo apuntado antes del 23-12-2026 sigue en KV.
async function lastWatching(env, id) {
  const k = `bot:xmseen:${id}`;
  const v = (await noteGet(env, k)) || (await env.USERS.get(k).catch(() => null));
  return v ? JSON.parse(v) : null;
}
async function lineActivity(env, l) {
  const id = l.id;
  const [row, live, zen, prev] = await Promise.all([
    xmFindByName(env, l.username).catch(() => null),
    xm(env, "live_connections", { line: id, limit: 10 }).then(xmRows).catch(() => null),
    zId(env, l.username).then((zid) => Promise.all([getSeen(env, zid).catch(() => null), getUser(env, zid).catch(() => null)])).catch(() => [null, null]),
    lastWatching(env, id).catch(() => null),
  ]);
  // En las filas, user_id es el id de la línea.
  const mine = (r) => String(r.user_id ?? r.identifier ?? "") === String(id) || String(r.username || "").toLowerCase() === String(l.username).toLowerCase();
  const conns = (live || []).filter(mine);
  const n = conns.length || Number(row?.active_connections) || 0;
  l.active_connections = n;
  const out = [];
  if (n > 0) {
    out.push(`🟢 <b>Conectado ahora</b>${n > 1 ? ` · ${n} aparatos` : ""}`);
    if (conns.length)
      for (const c of conns.slice(0, 3)) {
        const since = Number(c.active_time) || (toSec(c.date_start) ? Math.floor(Date.now() / 1000) - toSec(c.date_start) : 0);
        const extra = [deviceText(c.user_agent), c.city, since ? `desde hace ${durText(since)}` : ""].filter(Boolean).join(" · ");
        out.push(`📺 Viendo: <b>${esc(streamName(c) || "—")}</b>${extra ? `\n      ${esc(extra)}` : ""}`);
      }
    else if (streamName(row)) out.push(`📺 Viendo: <b>${esc(streamName(row))}</b>`);
    await noteWatching(env, [{ id, stream: streamName(conns[0]) || streamName(row) }]);
  } else if (prev?.t) {
    out.push(`⚪ No conectado ahora · última vez que el bot lo vio viendo${prev.s ? ` <b>${esc(prev.s)}</b>` : " algo"}: ${whenText(prev.t)}`);
  } else out.push("⚪ No conectado ahora");
  const [seen, zu] = zen || [];
  const zLast = Date.parse(seen?.lastSeen || zu?.lastSeen || zu?.lastLogin || "") || 0;
  if (zLast) {
    const apps = { ...(zu?.apps || {}), ...(seen?.apps || {}) };
    const app = Object.entries(apps).sort((a, b) => (Date.parse(b[1]?.at || 0) || 0) - (Date.parse(a[1]?.at || 0) || 0))[0];
    out.push(`📱 Zenit Play: abierta ${whenText(Math.floor(zLast / 1000))}${app ? ` · ${ZAPPS[app[0]] || app[0]}` : ""}`);
  }
  return out.join("\n");
}

// /diag <usuario>: enseña lo que contesta Ibérica tal cual, para ver qué campos trae la conexión de un cliente.
async function showDiag(env, chat, username) {
  if (!username) return say(env, chat, "Escribe <code>/diag usuario</code>");
  const raw = async (label, action, params) => {
    let out;
    try { out = JSON.stringify(await xm(env, action, params)); } catch (e) { out = "ERROR: " + (e.message || e); }
    return `<b>${label}</b>\n<pre>${esc(cut(out, 900))}</pre>`;
  };
  const row = await xmFindByName(env, username).catch(() => null);
  const id = row?.id;
  const parts = [
    `<b>get_lines</b>\n<pre>${esc(cut(JSON.stringify(row), 900))}</pre>`,
    id ? await raw("live_connections line", "live_connections", { line: id, limit: 2 }) : "",
    id ? await raw("activity_logs line", "activity_logs", { line: id, limit: 2 }) : "",
    id ? await raw("activity_logs line + orden", "activity_logs", { line: id, limit: 1, order_by: "date_end", order_dir: "desc" }) : "",
    await raw("activity_logs (todos)", "activity_logs", { limit: 2 }),
    await raw("live_connections (todos)", "live_connections", { limit: 2 }),
  ].filter(Boolean);
  for (const p of parts) await say(env, chat, p);
}

async function showLine(env, chat, msg, id) {
  const l = await xmLine(env, id);
  l.id = l.id || id;
  const activity = await lineActivity(env, l).catch(() => "");
  const noZenit = await zId(env, l.username).then((zid) => getUser(env, zid)).then((d) => !d, () => false);
  const disabled = String(l.enabled) === "0" || String(l.admin_enabled) === "0";
  const exp = Number(l.exp_date);
  const text = [
    `${lineIcon(l)} <b>${esc(l.username)}</b>`,
    `👤 Usuario: <code>${esc(l.username)}</code>`,
    `🔑 Contraseña: <code>${esc(l.password)}</code>`,
    `📦 Plan: ${esc(await planName(env, l))} · ${esc(l.max_connections || 1)} conexión(es)${String(l.is_trial) === "1" ? " · demo" : ""}`,
    `📅 Caduca: ${exp ? `${fmtDate(exp)} (${leftText(l)})` : "sin caducidad"}`,
    `📝 Nota: ${esc(l.reseller_notes || "—")}`,
    l.is_adult !== undefined ? `🔞 Canales xxx: ${String(l.is_adult) === "1" ? "sí" : "no"}` : "",
    disabled ? "⛔ Desactivada" : "",
    noZenit ? "➖ No está en Zenit Play" : "",
    activity ? `\n${activity}` : "",
  ].filter(Boolean).join("\n");
  const rows = [
    noZenit ? [["➕ Crear en Zenit Play", `zc:${id}`]] : [],
    [["📋 Datos de la cuenta para el cliente", `wd:${id}`]],
    [["⏩ Extender", `e:${id}`], ["📝 Nota", `cn:${id}`]],
    [["✏️ Cambiar usuario", `cu:${id}`], ["🔑 Cambiar contraseña", `cp:${id}`]],
    [["✏️🔑 Cambiar usuario y contraseña", `cb:${id}`]],
    ...(isTrialNote(l.reseller_notes)
      ? [[["✅ Ha contratado (quita «Disponible prueba»)", `wc:${id}`]], [["✉️ Mensaje de prueba (24 h)", `wp:${id}`]]]
      : [[["✉️ Bienvenida", `wm:${id}`], ["✉️ Renovación", `wr:${id}`]], ...(expiresTomorrow(l) ? [[["⏰ Aviso de caducidad", `wa:${id}`]]] : [])]),
    l.is_adult === undefined
      ? [["🔞 Quitar canales xxx", `ad:${id}:0`], ["🔞 Poner canales xxx", `ad:${id}:1`]]
      : [[String(l.is_adult) === "1" ? "🔞 Quitar canales xxx" : "🔞 Poner canales xxx", `ad:${id}:${String(l.is_adult) === "1" ? 0 : 1}`]],
    [[disabled ? "✅ Activar" : "⛔ Desactivar", `${disabled ? "en" : "di"}:${id}`], ["🗑 Borrar", `rm:${id}`]],
    [["🔄 Actualizar", `f:${id}`], ["👥 Clientes", "l:a:0"], ["🏠 Menú", "menu"]],
  ];
  return msg ? edit(env, chat, msg, text, rows) : say(env, chat, text, rows);
}

// --- crear ---
async function askPackage(env, chat, msg, st) {
  const pkgs = await xmPackages(env, st.trial);
  if (!pkgs.length) return edit(env, chat, msg, st.trial ? "No tienes paquetes de demo en Ibérica." : "No tienes paquetes en Ibérica.", [[["🏠 Menú", "menu"]]]);
  const rows = [];
  for (let i = 0; i < pkgs.length; i += 2)
    rows.push(pkgs.slice(i, i + 2).map((p) => [cut(`${pkgName(p)}${p.credits !== undefined ? ` · ${Number(p.credits)} cr` : ""}`, 40), `p:${p.id}`]));
  rows.push([["✖️ Cancelar", "menu"]]);
  return edit(env, chat, msg, st.trial ? "🧪 Nueva demo\nElige el paquete:" : "➕ Nuevo cliente\nElige el plan:", rows);
}
async function askNext(env, chat, msg, st) {
  // Pide lo que falte, en orden.
  if (!st.pkg) return askPackage(env, chat, msg, st);
  if (!st.trial && !st.conns)
    return edit(env, chat, msg, `📦 ${esc(st.pkgName)}\n¿Cuántas conexiones (pantallas a la vez)?`, [[["1", "c:1"], ["2", "c:2"], ["3", "c:3"]], [["✖️ Cancelar", "menu"]]]);
  if (!st.user && st.step !== "user")
    return edit(env, chat, msg, "¿Usuario y contraseña?", [[["🎲 Aleatorios", "r"], ["✏️ Los escribo yo", "w"]], [["✖️ Cancelar", "menu"]]]);
  if (st.step === "user") return say(env, chat, "✏️ Escribe el <b>usuario</b> (sin espacios, de 4 a 30 letras o números):", [[["✖️ Cancelar", "menu"]]]);
  if (!st.pass) return say(env, chat, "🔑 Escribe la <b>contraseña</b>, o pulsa para ponerla aleatoria:", [[["🎲 Aleatoria", "rp"]], [["✖️ Cancelar", "menu"]]]);
  if (st.note === undefined) return say(env, chat, "📝 Escribe una <b>nota</b> (por ejemplo, el nombre del cliente):", [[["Sin nota", "nn"]], [["✖️ Cancelar", "menu"]]]);
  if (st.xxx === undefined) return say(env, chat, "🔞 ¿Le pongo los <b>canales xxx</b>?", [[["Sí", "x:1"], ["No", "x:0"]], [["✖️ Cancelar", "menu"]]]);
  if (st.mp === undefined && mpOn(env)) return say(env, chat, "📱 ¿La pongo también en <b>MaxPlayer</b>?", [[["Sí", "m:1"], ["No", "m:0"]], [["✖️ Cancelar", "menu"]]]);
  let cost = "";
  try {
    const dry = await xm(env, "create_line", lineParams(st, { dry_run: 1 }), true);
    const c = dry.cost ?? dry.data?.cost, after = dry.credits_after ?? dry.data?.credits_after;
    if (c !== undefined) cost = `\n💳 Coste: ${Number(c)} créditos${after !== undefined ? ` (te quedarán ${Number(after)})` : ""}`;
  } catch (e) {
    return say(env, chat, `❌ Ibérica no lo acepta: ${esc(e.message)}`, [[["🏠 Menú", "menu"]]]);
  }
  const text = `${st.trial ? "🧪 Nueva demo" : "➕ Nuevo cliente"}\n📦 ${esc(st.pkgName)}${st.trial ? "" : ` · ${st.conns} conexión(es)`}\n👤 <code>${esc(st.user)}</code>\n🔑 <code>${esc(st.pass)}</code>\n📝 ${esc(st.note || "—")}\n🔞 Canales xxx: ${st.xxx ? "sí" : "no"}\n` +
    `Se creará en: Ibérica, Zenit${st.mp ? " y MaxPlayer" : ""}.${cost}`;
  return say(env, chat, text, [[["✅ Crear", "ok"], ["✖️ Cancelar", "menu"]]]);
}
const lineParams = (st, extra = {}) => ({
  package: st.pkg, trial: st.trial ? 1 : 0, username: st.user, password: st.pass,
  ...(st.note ? { reseller_notes: st.note } : {}), ...(st.trial ? {} : { max_connections: st.conns }),
  ...(st.xxx !== undefined ? { add_special_bouquets: st.xxx ? 1 : 0 } : {}), ...extra,
});
async function doCreate(env, chat, st) {
  const out = [];
  let line;
  try {
    const j = await xm(env, "create_line", lineParams(st, { request_id: st.rid }), true);
    line = j.data || j;
    out.push(["Ibérica", "creado"]);
    const warn = [j.warnings, j.data?.warnings].flat().filter(Boolean).map((w) => w.message || w.code || String(w)).join(" ");
    if (warn) out.push(["Ibérica avisa", warn]);
  } catch (e) {
    return say(env, chat, `❌ No se ha creado nada: Ibérica dice «${esc(e.message)}».`, [[["🏠 Menú", "menu"]]]);
  }
  const user = line.username || st.user, pass = line.password || st.pass;
  try { out.push(["Zenit", await zCreate(env, user, pass, st.note)]); } catch (e) { out.push(["Zenit", e.message]); }
  if (st.mp) {
    try { await mp(env, "POST", "/users", { domain_id: String(env.MP_DOMAIN), iptv_user: user, iptv_pass: pass }); out.push(["MaxPlayer", "creado"]); }
    catch (e) { out.push(["MaxPlayer", e.message]); }
  }
  if (line.id) await noteChange(env, line.id, "creada", { username: user, reseller_notes: st.note });
  const exp = Number(line.exp_date);
  await say(env, chat,
    `${results(out)}\n\n👤 Usuario: <code>${esc(user)}</code>\n🔑 Contraseña: <code>${esc(pass)}</code>${exp ? `\n📅 Caduca: ${fmtDate(exp)}` : ""}`,
    [[["📄 Ficha", `f:${line.id}`], ["🏠 Menú", "menu"]]]);
  if (isTrialNote(st.note)) await askTrialApp(env, chat, line.id);
  else await sendClientMessages(env, chat, user, pass, exp, "new");
}

// --- mensajes para mandar al cliente (los reenvías con «Ocultar remitente») ---
// El enlace de invitación del canal es privado: va en el secreto CANAL_URL (el repositorio es público).
const CLIENT_AGENDA = "https://t.me/AgendaDeportivaES";
const CLIENT_AYUDA = "@DigitalTVAyudaBot";
const CLIENT_PIN = "0000";
// Las pruebas son líneas de un mes con la nota «Disponible prueba @usuario»; al contratar se quita eso de la nota.
const isTrialNote = (note) => /disponible\s*prueba/i.test(String(note || ""));
const TWO_APPS_CLIENT =
  "━━━━━━━━━━━━━━━\n" +
  "⚠️ <b>MUY IMPORTANTE: TEN UNA SEGUNDA APP</b>\n" +
  "Si un día tu app falla o la estamos mejorando, entras por la otra y sigues viendo sin esperar.\n" +
  "\n" +
  "📺 <b>Fire TV, Xiaomi TV Box, Chromecast, Google TV o tele Android</b>\nAdemás de <b>Zenit Play</b>, instala también <b>Ibérica</b> o <b>MaxPlayer</b> en el mismo aparato.\n\n" +
  "📺 <b>Tele Samsung o LG, iPhone o iPad</b>\n<b>MaxPlayer</b> como principal y <b>Zenit Play</b> como segunda.\n\n" +
  "👉 En nuestro asistente @DigitalTVAyudaBot te decimos cómo instalarlas, paso a paso y con fotos.\n" +
  "━━━━━━━━━━━━━━━\n" +
  "🚀 <b>ZENIT PLAY, AHORA TAMBIÉN EN SAMSUNG, LG, iPHONE Y iPAD</b>\n" +
  "Es nuestra app más completa, y es muy buena:\n\n" +
  "🏆 <b>Deportes de hoy</b>: pulsas el partido y te lleva al canal\n" +
  "▶️ <b>Seguir viendo</b>: sigues justo donde lo dejaste\n" +
  "👨‍👩‍👧 <b>Perfiles</b>: uno para cada uno de la casa\n\n" +
  "✅ <b>En Fire TV, TV Box o tele Android</b> es la que te recomendamos como principal: si ya la tienes, no cambies nada.\n\n" +
  "🆕 <b>En Samsung, LG, iPhone y iPad</b> acaba de llegar: de momento, tenla como segunda. Pero <b>anímate a probarla</b>, ¡tiene muchas ventajas! 😉\n\n" +
  "📖 <b>Mira todo lo que hace:</b>\nhttps://zenit-play-app.pages.dev/guia";

// Va primero en las pruebas de tele Samsung o LG: puede empezar ya; el TV Box es solo una recomendación.
const TV_SAMSUNG_LG = [
  "¡Perfecto! 😊",
  "",
  "Con tu tele Samsung o LG puedes usar nuestro servicio IPTV sin problema, directamente en ella. Puedes empezar ahora mismo.",
  "",
  "Solo como recomendación para más adelante, cuando te venga bien: un TV Box suele ir mejor, con más fluidez y más compatibilidad con las apps.",
  "",
  "📺 El que recomendamos es el <b>Xiaomi TV Box S (3.ª generación)</b>. Funciona genial con nuestros servicios y te permite usar tanto IPTV como P2PTV Premium. (No compres el Fire TV Stick de Amazon, ni HD ni Select, porque los han capado.)",
  "",
  "Pero no te preocupes, no hace falta que lo compres ahora. Es solo una recomendación por si algún día quieres dar el salto.",
].join("\n");

// En la prueba va una sola app, para que lo vea funcionando cuanto antes: Zenit Play donde se instala con Downloader
// y MaxPlayer en el resto. En Samsung, LG y iPhone también está Zenit Play, pero se ofrece después, al contratar.
function askTrialApp(env, chat, id) {
  return say(env, chat, "🧪 ¿Dónde lo va a probar?", [
    [["🔥 Fire TV, TV Box o Google TV → Zenit Play", `wp:${id}:z`]],
    [["📺 Tele Samsung o LG → MaxPlayer", `wp:${id}:m`]],
    [["📱 Móvil, iPhone o aparato antiguo → MaxPlayer", `wp:${id}:i`]],
  ]);
}
// Con Zenit Play, lo primero es que el cliente ponga su aparato en modo desarrollador: sin eso, Fire TV y Google TV no dejan
// que Downloader instale nada. btn = botón para elegirlo, text = los pasos (los usan el bot de altas y el de ayuda; cada uno
// les pone su final), perm = dónde está el permiso de Downloader si el aviso no le lleva (solo se enseña en el de altas).
const DEV_END = "\n\n👉 No toques nada más ahí. <b>Avísame por aquí cuando lo tengas</b> y te paso cómo instalar la app. Si no encuentras algo, mándame una foto de la pantalla. 😊";
const devHead = (icon, name) => `${icon} <b>Primer paso: pon ${name} en modo desarrollador</b>\n\nEs un minuto y solo se hace una vez. Sirve para que te deje instalar nuestra app.\n\n`;
const PERM_ANDROID = "Ajustes → Aplicaciones → Seguridad y restricciones → Fuentes desconocidas → <b>Downloader</b>";
const DEV_MODE = {
  f: {
    btn: "🔥 Fire TV Stick (Amazon)",
    text: devHead("🔥", "tu Fire TV") +
      "<b>1.</b> En el inicio, entra en <b>Configuración</b> (la rueda ⚙️, a la derecha del todo).\n\n" +
      "<b>2.</b> Entra en <b>Mi Fire TV</b>.\n\n" +
      "<b>3.</b> Entra en <b>Acerca de</b> (en algunos pone <b>Información</b>).\n\n" +
      "<b>4.</b> Ponte en la primera línea, la que lleva el nombre de tu aparato (<b>Fire TV Stick</b>…), y pulsa el botón central del mando <b>7 veces seguidas</b>.\n\n" +
      "✅ Abajo te saldrá un aviso de que <b>ya eres desarrollador</b>.",
    perm: "Configuración → Mi Fire TV → Opciones para desarrolladores → Instalar apps desconocidas → <b>Downloader</b>",
  },
  x: {
    btn: "📦 Xiaomi TV Box",
    text: devHead("📦", "tu Xiaomi") +
      "<b>1.</b> En el inicio, pulsa la rueda ⚙️ de arriba a la derecha. Si se abre un panel a un lado, baja hasta <b>Configuración</b> (o <b>Ajustes</b>) y entra.\n\n" +
      "<b>2.</b> Entra en <b>Sistema</b> y luego en <b>Información</b>.\n<i>(En los Xiaomi más antiguos: Preferencias del dispositivo → Información.)</i>\n\n" +
      "<b>3.</b> Baja hasta <b>Compilación del SO de Android TV</b> (o <b>Compilación</b>), casi al final.\n\n" +
      "<b>4.</b> Con esa línea marcada, pulsa OK <b>7 veces seguidas</b>.\n\n" +
      "✅ Verás una cuenta atrás y al final te dirá que <b>ya eres desarrollador</b>.",
    perm: PERM_ANDROID,
  },
  g: {
    btn: "🌈 Google TV (Chromecast, tele…)",
    text: devHead("📺", "tu Google TV") +
      "<b>1.</b> En el inicio, ve a tu <b>foto de perfil</b> (o la rueda ⚙️), arriba a la derecha, y entra en <b>Ajustes</b> (o <b>Configuración</b>).\n\n" +
      "<b>2.</b> Entra en <b>Sistema</b> y luego en <b>Información</b> (o <b>Acerca de</b>).\n\n" +
      "<b>3.</b> Baja hasta <b>Compilación del SO de Android TV</b>, casi al final.\n\n" +
      "<b>4.</b> Con esa línea marcada, pulsa OK <b>7 veces seguidas</b>.\n\n" +
      "✅ Verás una cuenta atrás y al final te dirá que <b>ya eres desarrollador</b>.",
    perm: PERM_ANDROID,
  },
  a: {
    btn: "📺 Android TV (tele u otro TV Box)",
    text: devHead("📺", "tu Android TV") +
      "<b>1.</b> En el inicio, pulsa la rueda ⚙️ de arriba a la derecha para entrar en <b>Ajustes</b>.\n\n" +
      "<b>2.</b> Entra en <b>Preferencias del dispositivo</b> y luego en <b>Información</b>.\n<i>(Si no te sale, entra en Sistema → Información.)</i>\n\n" +
      "<b>3.</b> Baja hasta <b>Compilación</b> (o <b>Número de compilación</b>), casi al final.\n\n" +
      "<b>4.</b> Con esa línea marcada, pulsa OK <b>7 veces seguidas</b>.\n\n" +
      "✅ Verás una cuenta atrás y al final te dirá que <b>ya eres desarrollador</b>.",
    perm: PERM_ANDROID,
  },
};
function askTrialDevice(env, chat, id) {
  return say(env, chat, "📺 ¿Qué aparato tiene? Te preparo cómo ponerlo en modo desarrollador.", [
    ...Object.entries(DEV_MODE).map(([k, d]) => [[d.btn, `wv:${id}:${k}`]]),
    [["⏭ Ya es desarrollador: pasos de instalación", `wz:${id}`]],
  ]);
}
// Solo el mensaje del modo desarrollador. Los pasos de instalar van cuando el cliente diga que lo tiene y pulses el botón.
async function sendDevMode(env, chat, id, k) {
  await say(env, chat, "👇 <b>Primer mensaje para el cliente: modo desarrollador</b>\nReenvíaselo con «<b>Ocultar remitente</b>».");
  await say(env, chat, DEV_MODE[k].text + DEV_END);
  await say(env, chat, "⏳ Cuando te diga que ya lo tiene, pulsa aquí y te preparo los pasos para instalar la app:" +
    (k === "f" ? "\n\n⚠️ Si es un <b>Fire TV Stick 4K Select</b> o el <b>HD de 2026</b>, no sigas: no dejan instalar Zenit Play." : ""), [
    [["✅ Ya es desarrollador: pasos de instalación", `wz:${id}:${k}`]],
    [["↩ Es otro aparato", `wp:${id}:z`]],
  ]);
}
// Pasos que se mandan al cliente en la prueba: [foto de public/ayuda, texto]. "@login" lleva debajo su usuario y contraseña.
// Las fotos son las mismas del bot de ayuda. La de Zenit lleva el código de Downloader de DL_APPS.zen.
function trialSteps(app) {
  const zen = [
    ["downloader-logo", "⬇ <b>Vamos a instalar Zenit Play</b>\n\nVe a la tienda de apps de tu tele, TV Box o Fire TV y baja <b>Downloader</b> (tiene este logo):\n\n• <b>En Fire TV</b>: en el inicio, la lupa 🔍 y escribe Downloader.\n\n• <b>En Android TV o Google TV o en un TV Box</b> (Xiaomi, Chromecast, etc.): en Google Play.\n\nInstálala y ábrela."],
    ["downloader-codigo", `En el recuadro de arriba escribe el código <b>${DL_APPS.zen.code}</b> y pulsa <b>Go</b>.\n\n(Según la versión de Downloader se ve como la foto de la izquierda o como la de la derecha.)`],
    ["downloader-ajustes", "Si te sale este aviso, pulsa <b>Ajustes</b>, activa <b>Downloader</b> y vuelve atrás con el mando. Después pulsa <b>Instalar</b>."],
    ["app-no-segura", "Si sale «Aplicación no segura» es solo porque la app se hizo para una versión de Android anterior a la tuya.\n\nPulsa <b>Más detalles</b> → <b>Instalar de todas formas</b>.\n\n<b>Cuando acabe de instalarla, pulsa Abrir.</b>"],
    ["zenit-login", "Ábrela, pon tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas) y pulsa <b>Entrar</b>. ¡Listo! 🎉", "@login", `📖 Todo lo que puedes hacer con Zenit Play está en la guía: ${AYUDA_GUIA}`],
  ];
  const max = [
    ["maxplayer-logo", "⬇ <b>Vamos a instalar MaxPlayer</b>\n\n1. Busca <b>Max Player</b> en la tienda de apps de tu aparato e instálala (tiene este logo):\n\n" +
      "• <b>Samsung:</b> en «Apps». <b>LG:</b> en «LG Content Store».\n\n" +
      `• <b>iPhone, iPad o Apple TV:</b> ${AYUDA_APPLE_MAX}\n(o buscándola en el App Store)\n\n` +
      "• <b>TV Box o tele Android TV / Google TV:</b> en Google Play de la tele o del aparato.\n\n" +
      "• <b>Fire TV:</b> en el inicio, la lupa 🔍 y escribe Max Player.\n\n" +
      `• <b>Móvil o tablet Android:</b> ${AYUDA_PLAY_MAX}\n(o buscándola en Google Play)`],
    ["maxplayer-login", "Ábrela, pon tu <b>usuario</b> y tu <b>contraseña</b> (atento a las mayúsculas y minúsculas) y pulsa <b>Iniciar sesión</b>.", "@login"],
    ["maxplayer-mas", "Te sale esta pantalla: <b>pulsa en el +.</b>"],
    ["maxplayer-nombre", "Escribe el nombre que quieras y pulsa <b>Guardar</b>. <b>Luego pulsa en tu nombre y ya estás dentro.</b> 🎉"],
    ["@video", "🎬 Así funciona <b>MaxPlayer</b>"],
  ];
  return app === "z" ? zen : max;
}
// Manda a este chat (sin botones, para poder reenviarlo) foto/vídeo con texto; si Telegram no puede, solo el texto.
async function sendTrialStep(env, chat, [img, text, ...more], user, pass) {
  const caption = [text, ...more.flatMap((x) => ["", x === "@login" ? `👤 Usuario: <code>${esc(user)}</code>\n🔑 Contraseña: <code>${esc(pass)}</code>` : x])].join("\n");
  const send = async (method, body) => {
    let r = await tg(env, method, body);
    if (r.error_code === 429) { // demasiados mensajes seguidos: espera lo que diga Telegram y reintenta una vez
      await new Promise((ok) => setTimeout(ok, Math.min(10, Number(r.parameters?.retry_after) || 3) * 1000));
      r = await tg(env, method, body);
    }
    return r;
  };
  let r = {};
  if (botOrigin && img === "@video") {
    // El vídeo se sube una vez desde la web del panel; luego se reutiliza su file_id (es propio de este bot).
    const base = { chat_id: chat, caption, parse_mode: "HTML", supports_streaming: true };
    const cached = await env.USERS.get("bot:fid:maxvideo");
    if (cached) r = await send("sendVideo", { ...base, video: cached });
    if (!r.ok) {
      r = await send("sendVideo", { ...base, video: `${botOrigin}/ayuda/maxplayer.mp4` });
      if (r.ok && r.result?.video?.file_id) await env.USERS.put("bot:fid:maxvideo", r.result.video.file_id).catch(() => {});
    }
  } else if (botOrigin) r = await send("sendPhoto", { chat_id: chat, photo: `${botOrigin}/ayuda/${img}.jpg`, caption, parse_mode: "HTML" });
  if (!r.ok) await send("sendMessage", { chat_id: chat, text: caption, parse_mode: "HTML", disable_web_page_preview: true });
}
// app: "z" (Zenit Play), "m" (MaxPlayer en Samsung o LG) o "i" (MaxPlayer en lo demás, o si no le ha ido Zenit Play). Manda los pasos y al final el mensaje de bienvenida a la prueba.
// El de las 24 h no se manda aún: se avisa al cliente de que diga cuándo ha entrado y tú pulsas el botón cuando lo diga.
// dev: aparato elegido en DEV_MODE (solo con "z"; puede faltar si ya era desarrollador).
async function sendTrialMessage(env, chat, id, user, pass, app, dev) {
  const steps = trialSteps(app);
  const n = steps.length + 1 + (app === "m" ? 1 : 0);
  await say(env, chat, `👇 <b>Mensajes de prueba para el cliente (${n})</b>\nReenvíaselos: mantén pulsado el primero → Seleccionar → marca los ${n} → Reenviar → su chat → «<b>Ocultar remitente</b>».`);
  if (app === "m") await say(env, chat, TV_SAMSUNG_LG);
  for (const step of steps) await sendTrialStep(env, chat, step, user, pass);
  await say(env, chat, "📲 Cuando lo tengas puesto y hayas entrado, <b>avísame por aquí</b>. Y si te atascas en algún paso, dime en cuál y te ayudo. 😊");
  await say(env, chat, "⏳ Cuando te diga que ha entrado y le va bien, pulsa aquí y te preparo el mensaje de las 24 h:" +
    (dev ? `\n\n🔧 Si se atasca al dar permiso a Downloader, está en:\n${DEV_MODE[dev].perm}` : ""), [
    [["✅ Ya ha entrado: mensaje de 24 h", `wq:${id}`]],
    ...(app === "z" ? [[["😕 No le va Zenit Play: pasos de MaxPlayer", `wp:${id}:i`]]] : []),
  ]);
}
async function sendTrialWelcome(env, chat) {
  const text = [
    "🧪 <b>¡Ya tienes tu prueba de 24 horas en marcha!</b>",
    "",
    `🔞 PIN de la parte de adultos (si te lo pide): <code>${CLIENT_PIN}</code>`,
    "",
    `📱 ¿Quieres probarlo en otro aparato (móvil, tablet, iPhone, ordenador…)? En nuestro asistente ${CLIENT_AYUDA} te decimos qué app usar y cómo instalarla, paso a paso.`,
    "",
    "📣 Cuando contrates, te añado a mi <b>canal de noticias solo para clientes</b>, donde solo pongo cosas importantes del servicio.",
    "",
    "Cualquier duda, problema o lo que sea, pregúntame por aquí.",
    "",
    "Siempre intento dar el servicio lo mejor posible y como me gustaría que me lo dieran a mí. 😊",
  ].join("\n");
  await say(env, chat, "👇 <b>Mensaje de las 24 h para el cliente</b>\nReenvíaselo con «<b>Ocultar remitente</b>».");
  await say(env, chat, text);
}

// mode: "new" (acaba de contratar; mismo usuario que la prueba) o "renew" (renovación).
async function sendClientMessages(env, chat, user, pass, exp, mode) {
  const renew = mode === "renew";
  const day = exp ? new Date(exp * 1000).toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric" }) : "";
  const until = day ? ` hasta el <b>${day}</b>` : "";
  const datos = [
    renew ? `✅ <b>¡Renovado! Tu lista IPTV sigue activa</b>${until}` : `📺 <b>Aquí tienes tu lista IPTV</b>, válida${until}`,
    "",
    `👤 Usuario: <code>${esc(user)}</code>`,
    `🔑 Contraseña: <code>${esc(pass)}</code>`,
    "<i>(respeta mayúsculas y minúsculas)</i>",
    renew ? "\n👌 <b>Es el mismo de siempre: no tienes que cambiar nada.</b>" : "\n👌 <b>Es el mismo que te pasé para la prueba: no tienes que cambiar nada.</b>",
    renew ? null : `\n🔞 PIN de la parte de adultos (si te lo pide): <code>${CLIENT_PIN}</code>`,
    renew ? null : `\n${TWO_APPS_CLIENT}`,
  ].filter((x) => x !== null).join("\n");
  const regalo = clientGift(renew);
  const enlaces = renew ? clientReminder(env) : clientLinks(env);
  await say(env, chat, `👇 <b>Mensajes para el cliente (4)</b>\nReenvíaselos: mantén pulsado → Reenviar → elige su chat → «<b>Ocultar remitente</b>» (así parecen tuyos).`);
  await say(env, chat, datos);
  await say(env, chat, enlaces);
  await say(env, chat, clientThanks());
  // Los meses gratis, siempre los últimos: es lo que se queda a la vista al abrir el chat.
  await say(env, chat, regalo);
}
// Despedida (texto de Cristian): en su propio mensaje, justo antes de los meses gratis, en bienvenida y renovación de IPTV y P2PTV.
function clientThanks() {
  return [
    "🙌 <b>¡Muchas gracias!</b>",
    "",
    `Con cualquier cosa tienes el bot que te he indicado (${CLIENT_AYUDA}), y también me tienes aquí para lo que necesites.`,
    "",
    "Siempre intento dar el servicio lo mejor posible y como me gustaría que me lo dieran a mí. 😊",
  ].join("\n");
}

// «¿Cuál era mi usuario y contraseña?»: un solo mensaje listo para reenviar, solo usuario, contraseña y caducidad (así lo quiere Cristian).
async function sendAccountData(env, chat, l) {
  const exp = Number(l.exp_date);
  const left = daysLeft(l);
  // Con menos de 2 días (pruebas) importa la hora; si no, basta el día.
  const when = !exp ? "" : left < 2 ? fmtDate(exp) : fmtDate(exp).split(",")[0];
  const caduca = !exp ? "📅 Sin fecha de caducidad" : left < 0 ? `📅 Caducó el: <b>${when}</b>` : `📅 Caduca el: <b>${when}</b> (te quedan ${leftText(l)})`;
  if (String(l.enabled) === "0" || String(l.admin_enabled) === "0")
    await say(env, chat, "⚠️ Ojo: esta cuenta está <b>desactivada</b>, con estos datos no podrá entrar hasta que la actives.");
  await say(env, chat, [
    "📋 <b>Estos son los datos de tu cuenta</b>",
    "",
    `👤 Usuario: <code>${esc(l.username)}</code>`,
    `🔑 Contraseña: <code>${esc(l.password)}</code>`,
    "<i>(respeta mayúsculas y minúsculas)</i>",
    "",
    caduca,
  ].join("\n"));
}

// Aviso de que se le acaba la cuenta, para reenviar tal cual. Texto de Cristian: siempre «mañana», sin fechas ni frases de más.
const CLIENT_EXPIRY = "¡Buenas! 😊\n\nEra solo para avisarte de que mañana se te caduca la lista. ¿Vas a querer renovarla?";
// «Mañana» por el calendario de Madrid.
const madridDay = (ms) => Date.parse(new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" })) / 86400_000;
const expiresTomorrow = (l) => Number(l.exp_date) > 0 && madridDay(Number(l.exp_date) * 1000) - madridDay(Date.now()) === 1;
async function sendExpiry(env, chat, l) {
  // Una lista abierta desde ayer: ya no sería «mañana».
  if (!expiresTomorrow(l)) return say(env, chat, `⚠️ <b>${esc(l.username)}</b> no caduca mañana. Pulsa «🔄 Actualizar» en la lista.`);
  await say(env, chat, `👇 Para <b>${esc(l.username)}</b>${l.reseller_notes ? ` · ${esc(l.reseller_notes)}` : ""}`);
  await say(env, chat, CLIENT_EXPIRY);
}
// Los que caducan mañana (sin pruebas, demos ni desactivadas): se pulsa uno y sale su aviso.
async function showExpiring(env, chat, msg) {
  const off = (l) => String(l.enabled) === "0" || String(l.admin_enabled) === "0";
  const rows = (await allLines(env)).filter((l) => expiresTomorrow(l) && !off(l) && !isDemo(l) && !isTrialNote(l.reseller_notes));
  const text = "⏰ <b>Aviso de caducidad</b>\n" + (rows.length
    ? `Caducan mañana: <b>${rows.length}</b>\nPulsa a quién quieres avisar y te doy el mensaje para reenviárselo.`
    : "Mañana no le caduca a nadie.");
  return edit(env, chat, msg, text, [
    ...rows.slice(0, 80).map((l) => [[cut(`${l.username}${l.reseller_notes ? " · " + l.reseller_notes : ""}`, 60), `wa:${l.id}`]]),
    [["🧩 Otra cuenta (P2PTV…)", "wx"]],
    [["🔄 Actualizar", "ca"], ["🏠 Menú", "menu"]],
  ]);
}

function clientGift(renew) {
  return [
    renew ? "🎁 <b>TE RECUERDO: ¿QUIERES MESES GRATIS?</b> 🎁" : "🎁 <b>¿QUIERES MESES GRATIS?</b> 🎁",
    "",
    "Por cada amigo, familiar o conocido que venga <b>de tu parte</b> y contrate <b>1 año</b> de cualquiera de nuestros servicios, te regalamos <b>1 MES GRATIS</b> en tu suscripción. ✅",
    "",
    "👉 No tienes que hacer nada: solo que cuando me escriba <b>me diga que viene recomendado por ti</b>. Cuando contrate el año, yo te amplío la fecha automáticamente.",
    "",
    "Es nuestra forma de daros las gracias por confiar en nosotros y recomendarnos. 🙌",
  ].join("\n");
}
// Se le amplía 1 mes porque alguien ha contratado de su parte (p2ptv: lo dice, por si también tiene IPTV).
function clientFreeMonth(who, day, p2ptv) {
  return [
    "🎁 <b>¡TIENES 1 MES GRATIS!</b> 🎁",
    "",
    `Como <b>${esc(who)}</b>, que vino recomendado por ti, ha contratado el servicio, te hemos ampliado <b>1 mes extra</b>${p2ptv ? " en tu cuenta <b>P2PTV</b>" : ""} como agradecimiento.`,
    "",
    ...(day ? [`📅 Tu nueva fecha de caducidad es el <b>${day}</b>.`, ""] : []),
    "🎁 Recuerda: por cada persona que venga <b>de tu parte</b> y contrate <b>1 año</b> de cualquiera de nuestros servicios, te regalamos <b>1 mes más</b>. Solo tiene que decirme que viene recomendado por ti.",
    "",
    "¡Muchísimas gracias por confiar en nosotros y recomendarnos! 🙌",
  ].join("\n");
}
// En la renovación: los mismos enlaces en corto, por si no está en el canal o no los tiene a mano.
function clientReminder(env) {
  return [
    "📌 <b>Por si aún no los tienes a mano:</b>",
    "",
    "📣 <b>Canal de clientes</b>: avisos e incidencias del servicio. Si no estás, entra 👇",
    env.CANAL_URL || "(falta el secreto CANAL_URL con el enlace del canal)",
    "",
    "🤖 <b>Asistente de ayuda</b>: instalar apps y resolver problemas, a cualquier hora",
    CLIENT_AYUDA,
    "",
    "⚽ <b>Agenda deportiva</b>: qué partidos hay hoy, a qué hora y en qué canal",
    CLIENT_AGENDA,
    "",
    "Si ya estás en todo, no tienes que hacer nada. 😉",
  ].join("\n");
}
function clientLinks(env) {
  return [
    "👇 <b>Entra en estos enlaces y tenlos a mano</b>",
    "",
    "1️⃣ 📣 <b>Canal de avisos (el más importante, entra sí o sí)</b>\nIncidencias, actualizaciones y novedades del servicio.",
    `👉 ${env.CANAL_URL || "(falta el secreto CANAL_URL con el enlace del canal)"}`,
    "",
    "2️⃣ 🤖 <b>Asistente de ayuda</b>\nQué app usar, cómo instalar la segunda y qué hacer si algo falla, a cualquier hora.",
    `👉 ${CLIENT_AYUDA}`,
    "",
    "3️⃣ ⚽ <b>Agenda deportiva</b> (si te gusta el deporte)\nCada día, todos los partidos y eventos (fútbol, baloncesto, F1, motos, tenis…) con su <b>hora</b> y el <b>canal</b> donde los echan.",
    `👉 ${CLIENT_AGENDA}`,
  ].join("\n");
}

// --- mensajes para clientes de P2PTV (esas cuentas no se crean desde aquí: tú pones los datos) ---
// Los códigos de Downloader salen de DL_APPS (los mismos que enseña el bot de ayuda).
const P2_PKGS = ["1 mes", "3 meses", "6 meses", "1 año"];
function parseDay(t) {
  const m = String(t).trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/);
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/${y}`;
}
async function sendP2PMessages(env, chat, p) {
  const renew = p.mode === "r";
  // Cada app en su propio bloque (nombre y papel / código / detalle) para que no quede apelotonado.
  const app = (icon, k, role, extra) =>
    `${icon} <b>${DL_APPS[k].name}</b> → ${role}\n      Downloader: <code>${DL_APPS[k].code}</code>${extra ? `\n      <i>${extra}</i>` : ""}`;
  const datos = [
    renew ? "✅ <b>¡Renovado! Tu cuenta P2PTV sigue activa</b>" : "🧩 <b>Aquí tienes tu cuenta P2PTV</b>",
    "",
    `👤 Usuario: <code>${esc(p.user)}</code>`,
    `🔑 Contraseña: <code>${esc(p.pass)}</code>`,
    `📦 Paquete: <b>${esc(p.pkg)}</b>`,
    `📅 Caduca el: <b>${p.exp}</b>`,
    renew ? "\n👌 <b>Es la misma de siempre: no tienes que cambiar nada.</b>" : "\n👌 <b>Es la misma que te pasé para la prueba: no tienes que cambiar nada.</b>",
    "🔑 El mismo usuario y contraseña sirven en <b>todas</b> las apps de P2PTV.",
  ].join("\n");
  const apps = [
    "🧩 <b>Apps de P2PTV</b>",
    "Aquí tienes todas, por si te gusta más una que otra o quieres tener alternativas.",
    "",
    "━━━━━━━━━━━━━━━",
    "📺 <b>PARA VER LA TELE</b>",
    "",
    app("⭐", "ott", "<b>la principal</b>", "En español y sin logo en pantalla"),
    "",
    app("🥈", "nwd", "la secundaria"),
    "",
    app("🔹", "p2p", "otra opción", "Sin logo en pantalla"),
    "",
    "━━━━━━━━━━━━━━━",
    "🎬 <b>PARA PELÍCULAS Y SERIES</b>",
    "",
    app("⭐", "nvd", "<b>la principal</b>"),
    "",
    app("🥈", "edt", "la secundaria"),
    "",
    "━━━━━━━━━━━━━━━",
    "⚠️ <b>MUY IMPORTANTE: TEN AL MENOS 2 DE TELE Y 2 DE PELÍCULAS</b>",
    "Si un día estamos actualizando una o hay algún ajuste, entras por la otra y sigues viendo sin quedarte sin servicio.",
    "━━━━━━━━━━━━━━━",
    "",
    `👉 ¿No sabes cómo se instalan? En nuestro asistente ${CLIENT_AYUDA} te lo explicamos paso a paso y con fotos.`,
  ].join("\n");
  // En la renovación ya las tiene instaladas: solo se le recuerda cuáles usar, sin códigos (lista de Cristian).
  const recordar = [
    "📱 <b>Te recuerdo las apps a usar:</b>",
    "",
    "📺 <b>Para ver la tele</b>",
    `⭐ <b>${DL_APPS.ott.name}</b> → la principal`,
    `🥈 <b>${DL_APPS.nwd.name}</b> → la secundaria`,
    "",
    "🎬 <b>Para películas y series</b>",
    `⭐ <b>${DL_APPS.nvd.name}</b> → la principal`,
    `🥈 <b>${DL_APPS.edt.name}</b> → la secundaria`,
  ].join("\n");
  await say(env, chat, `👇 <b>Mensajes para el cliente de P2PTV (5)</b>\nReenvíaselos: mantén pulsado → Reenviar → elige su chat → «<b>Ocultar remitente</b>» (así parecen tuyos).`);
  await say(env, chat, datos);
  if (!renew) await say(env, chat, apps);
  await say(env, chat, renew ? clientReminder(env) : clientLinks(env));
  if (renew) await say(env, chat, recordar);
  await say(env, chat, clientThanks());
  await say(env, chat, clientGift(renew), [[["🧩 Otro de P2PTV", "p2"], ["🏠 Menú", "menu"]]]);
}

// --- cambios sobre una línea ---
async function changeCreds(env, chat, id, newUser, newPass) {
  const l = await xmLine(env, id);
  const oldUser = l.username, user = newUser || oldUser, pass = newPass || l.password;
  const out = [];
  try { await xm(env, "edit_line", { id, ...(newUser ? { username: newUser } : {}), ...(newPass ? { password: newPass } : {}) }, true); out.push(["Ibérica", "hecho"]); }
  catch (e) { return say(env, chat, `❌ No se ha cambiado nada: Ibérica dice «${esc(e.message)}».`, [[["📄 Ficha", `f:${id}`]]]); }
  try {
    out.push(["Zenit", newUser
      ? await zRename(env, oldUser, user, pass, true)
      : await zUpdate(env, user, async (d) => {
          if (d.linked !== false) d.credEnc = await zSeal(env, { u: user, p: pass });
          Object.assign(d, await zPassHash(env, user, pass));
          d.tokenVersion = (d.tokenVersion || 0) + 1;
        })]);
  } catch (e) { out.push(["Zenit", e.message]); }
  if (mpOn(env)) {
    try {
      const m = await mpFind(env, oldUser);
      if (!m) out.push(["MaxPlayer", "—"]);
      else if (newUser && (await mpFresh(env, m.id, user, pass, out))) {}
      else {
        if (newUser) await mp(env, "PUT", "/users/username", { user_id: m.id, username: user });
        await mp(env, "PUT", "/users/password", { user_id: m.id, password: pass });
        out.push(["MaxPlayer", await mpSetLists(env, m.id, user, pass)]);
      }
    } catch (e) { out.push(["MaxPlayer", e.message]); }
  }
  await noteChange(env, id, [newUser ? `usuario (antes ${oldUser})` : "", newPass ? "contraseña" : ""].filter(Boolean).join(" y "), { ...l, username: user });
  await say(env, chat, `${results(out)}\n\n👤 Usuario: <code>${esc(user)}</code>\n🔑 Contraseña: <code>${esc(pass)}</code>`, newUser ? null : [[["📄 Ficha", `f:${id}`], ["🏠 Menú", "menu"]]]);
  // Usuario nuevo = normalmente otra persona: se olvida cuándo se le vio viendo algo y se ofrece cambiar la nota.
  if (newUser) {
    await noteDel(env, `bot:xmseen:${id}`);
    await env.USERS.delete(`bot:xmseen:${id}`).catch(() => {});
  }
  if (newUser) {
    await botState(env, chat, { step: "cn", id }); // vale escribirla directamente, sin pulsar nada
    await say(env, chat, `📝 ¿Cambias la nota?\nAhora pone: «${esc(l.reseller_notes || "—")}»\n\n<b>Escribe aquí la nota nueva</b>, o pulsa:`, [
      [["👍 Dejarla como está", `f:${id}`]],
    ]);
  }
}
// MaxPlayer no deja borrar perfiles por la API: para dejar la cuenta como nueva se crea una
// cuenta nueva (mismos límites de aparatos y perfiles, nuestro dominio) y se borra la vieja.
// Si no se puede crear, devuelve false y se cambia la vieja como antes (sin limpiar).
async function mpFresh(env, oldId, user, pass, out) {
  let lim = {};
  try {
    const c = (await mp(env, "GET", `/customers/${oldId}`)).data || {};
    if (c.device_limit) lim.max_devices = Number(c.device_limit);
    if (c.profile_limit) lim.max_profiles = Number(c.profile_limit);
  } catch (e) {}
  try { await mp(env, "POST", "/users", { domain_id: String(env.MP_DOMAIN), iptv_user: user, iptv_pass: pass, ...lim }); }
  catch (e) {
    if (!lim.max_devices && !lim.max_profiles) { out.push(["MaxPlayer (limpiar)", `no se pudo: ${e.message}`]); return false; }
    try { await mp(env, "POST", "/users", { domain_id: String(env.MP_DOMAIN), iptv_user: user, iptv_pass: pass }); }
    catch (e2) { out.push(["MaxPlayer (limpiar)", `no se pudo: ${e2.message}`]); return false; }
  }
  try { await mp(env, "DELETE", `/users/${encodeURIComponent(oldId)}`); out.push(["MaxPlayer", "hecho (cuenta nueva, sin perfiles)"]); }
  catch (e) { out.push(["MaxPlayer", `cuenta nueva creada, pero la vieja no se pudo borrar: ${e.message}`]); }
  return true;
}
async function setEnabled(env, chat, msg, id, on) {
  const l = await xmLine(env, id);
  const out = [];
  try { await xm(env, on ? "enable_line" : "disable_line", { id }, true); out.push(["Ibérica", "hecho"]); await noteChange(env, id, on ? "activada" : "desactivada", l); }
  catch (e) { out.push(["Ibérica", e.message]); }
  try { out.push(["Zenit", await zUpdate(env, l.username, (d) => { d.enabled = on; })]); } catch (e) { out.push(["Zenit", e.message]); }
  await say(env, chat, `${on ? "✅ Activada" : "⛔ Desactivada"}: <b>${esc(l.username)}</b>\n${results(out)}`);
  return showLine(env, chat, msg, id);
}
async function doDelete(env, chat, msg, id) {
  const l = await xmLine(env, id);
  const out = [];
  try { await xm(env, "delete_line", { id }, true); out.push(["Ibérica", "hecho"]); }
  catch (e) { return edit(env, chat, msg, `❌ No se ha borrado nada: Ibérica dice «${esc(e.message)}».`, [[["📄 Ficha", `f:${id}`]]]); }
  await dropChange(env, id);
  try {
    const zid = await zId(env, l.username);
    if (await zUser(env, zid)) {
      await delUser(env, zid);
      await deleteSync(env, zid);
      out.push(["Zenit", "hecho"]);
    } else out.push(["Zenit", "no estaba"]);
  } catch (e) { out.push(["Zenit", e.message]); }
  if (mpOn(env)) {
    try {
      const m = await mpFind(env, l.username);
      if (m) { await mp(env, "DELETE", `/users/${encodeURIComponent(m.id)}`); out.push(["MaxPlayer", "hecho"]); } else out.push(["MaxPlayer", "—"]);
    } catch (e) { out.push(["MaxPlayer", e.message]); }
  }
  return edit(env, chat, msg, `🗑 Borrado: <b>${esc(l.username)}</b>\n${results(out)}`, [[["👥 Clientes", "l:a:0"], ["🏠 Menú", "menu"]]]);
}

// --- enviar ayuda: enlaces que abren el bot de ayuda justo en lo que ha pedido el cliente ---
// t.me/<bot de ayuda>?start=<clave>: el cliente pulsa «Iniciar» y el bot recibe «/start <clave>» (ver handleAyuda).
// HELP: clave → { btn: botón en Zenit Control, icon y what: «Aquí tienes…» del mensaje, to: pantalla del bot de ayuda }.
// Las claves quedan en mensajes ya enviados: no cambiarlas ni quitarlas; si algo cambia de sitio, se cambia su «to».
// Solo a-z, 0-9 y guion (Telegram admite 64 caracteres como mucho).
const HELP = {
  instalar: { btn: "🤷 No sé qué aparato tiene", icon: "📲", what: "cómo instalar la app en tu aparato", to: "in" },
  comprar: { btn: "🛒 Qué TV Box comprar", icon: "🛒", what: "el aparato que te recomendamos comprar", to: "co" },
  partido: { btn: "⚽ Dónde echan un partido", icon: "⚽", what: "la hora y el canal de todos los partidos", to: "dep" },
  // Problemas
  "se-corta": { btn: "📺 Se corta o no se ve nada", icon: "📺", what: "qué hacer si se corta, va a saltos o no se ve", to: "pr:c" },
  "peli-zenit": { btn: "🎬 Peli o serie no va: Zenit Play", icon: "🎬", what: "qué hacer si una película o serie no se ve o no se oye en Zenit Play", to: "g:zvlc:0" },
  "peli-iberica": { btn: "🎬 Peli o serie no va: Ibérica", icon: "🎬", what: "qué hacer si una película o serie no se ve en Ibérica", to: "g:vlc:0" },
  "peli-otra": { btn: "🎬 Peli o serie no va: no sé qué app usa", icon: "🎬", what: "qué hacer si una película o serie no se ve", to: "pr:p" },
  entrar: { btn: "🔑 No le deja entrar", icon: "🔑", what: "qué mirar si la app no te deja entrar", to: "pr:e" },
  "no-instala": { btn: "📥 No se instala (Error de análisis)", icon: "📥", what: "qué hacer si la app no se instala", to: "pr:i" },
  actualizar: { btn: "🔄 Actualizar Zenit Play", icon: "🔄", what: "cómo actualizar Zenit Play", to: "g:zupd:0" },
  "zenit-tele-falla": { btn: "📺 Zenit Play falla en Samsung o LG", icon: "📺", what: "qué hacer si Zenit Play no te va en tu tele Samsung o LG", to: "msx:p" },
  "zenit-iphone-falla": { btn: "🍎 Zenit Play falla en iPhone o iPad", icon: "🍎", what: "qué hacer si Zenit Play no te va en tu iPhone o iPad", to: "iph:p" },
  problemas: { btn: "😕 No sé qué le pasa: que elija", icon: "😕", what: "qué hacer si algo no te funciona", to: "pr" },
  // Más cosas
  "audio-subtitulos-tele": { btn: "💬 Audio y subtítulos en Samsung o LG", icon: "💬", what: "cómo cambiar el audio y poner subtítulos en Zenit Play en tu tele Samsung o LG", to: "msx:s" },
  "video-maxplayer": { btn: "🎬 Vídeo: cómo funciona MaxPlayer", icon: "🎬", what: "un vídeo que enseña cómo funciona MaxPlayer", to: "vid" },
  guia: { btn: "📖 Guía de Zenit Play", icon: "📖", what: "la guía de Zenit Play, con todo lo que puedes hacer", to: "https://zenit-play-app.pages.dev/guia" },
  avisos: { btn: "🚨 Si hay alguna incidencia ahora", icon: "🚨", what: "el estado del servicio ahora mismo, por si hay alguna incidencia", to: "av" },
  ideas: { btn: "💡 Mandar una idea para Zenit Play", icon: "💡", what: "el sitio para mandarnos tus ideas para Zenit Play", to: "fb" },
  menu: { btn: "🤖 El asistente entero", icon: "🤖", what: "nuestro asistente, para instalar las apps y resolver cualquier problema", to: "m" },
};
// Grupos de botones: [título, filas de claves de HELP]. Los de cada aparato se rellenan abajo.
const HELP_GROUPS = {
  problemas: ["😕 <b>¿Qué le pasa?</b>", [["se-corta"], ["peli-zenit"], ["peli-iberica"], ["peli-otra"], ["entrar"], ["no-instala"], ["actualizar"], ["zenit-tele-falla"], ["zenit-iphone-falla"], ["problemas"]]],
  mas: ["➕ <b>Más cosas</b>", [["guia"], ["video-maxplayer"], ["audio-subtitulos-tele"], ["avisos"], ["ideas"], ["menu"]]],
};
// Cada aparato con las apps que le valen: aparato → [botón, icono, «en tu…», { app: pantalla }].
const HELP_APPS = {
  zenit: "Zenit Play", iberica: "Ibérica", maxplayer: "MaxPlayer", iptv: "📡 Todas las de IPTV: que elija",
  ott: "🧩 OTT P2PTV", neweden: "🧩 NEWEDEN", p2pv8: "🧩 P2P V8", newedenvod: "🧩 NEWEDEN VOD", edtvod: "🧩 EDT VOD", p2ptv: "🧩 Todas las de P2PTV: que elija",
};
const HELP_DL = { zenit: "zen", iberica: "ibe", ott: "ott", neweden: "nwd", p2pv8: "p2p", newedenvod: "nvd", edtvod: "edt" }; // app → clave de DL_APPS
const helpDl = (to) => Object.fromEntries(Object.entries(HELP_DL).map(([app, key]) => [app, to(key)]));
// Con Downloader: la guía de ese aparato, que empieza por el modo desarrollador (d = letra de DEV_MODE).
const helpTv = (d) => ({ ...helpDl((key) => `g:d-${key}-${d}:0`), maxplayer: "g:max:0", iptv: "ap:i:tv", p2ptv: "ap:p" });
const HELP_DEVICES = {
  firetv: ["🔥 Fire TV Stick", "🔥", "tu Fire TV", helpTv("f")],
  xiaomi: ["📦 Xiaomi TV Box", "📦", "tu Xiaomi TV Box", helpTv("x")],
  googletv: ["🌈 Google TV / Chromecast", "📺", "tu Google TV", helpTv("g")],
  androidtv: ["📺 Android TV u otro Box", "📺", "tu Android TV o TV Box", helpTv("a")],
  samsung: ["📺 Tele Samsung", "📺", "tu tele Samsung", { maxplayer: "g:max:0", zenit: "g:msx:0", iptv: "ap:i:sl" }, [["audio-subtitulos-tele"], ["zenit-tele-falla"], ["comprar"]]],
  lg: ["📺 Tele LG", "📺", "tu tele LG", { maxplayer: "g:max:0", zenit: "g:msx:0", iptv: "ap:i:sl" }, [["audio-subtitulos-tele"], ["zenit-tele-falla"], ["comprar"]]],
  iphone: ["🍎 iPhone o iPad", "🍎", "tu iPhone o iPad", { maxplayer: "g:max:0", zenit: "g:iph:0", iptv: "ap:i:ap" }, [["zenit-iphone-falla"]]],
  appletv: ["🍎 Apple TV", "🍎", "tu Apple TV", { maxplayer: "g:max:0" }],
  movil: ["📱 Móvil o tablet Android", "📱", "tu móvil o tablet Android", { ...helpDl((key) => `an:${key}`), maxplayer: "g:max:0", iptv: "ap:i:an", p2ptv: "ap:p" }],
  mac: ["💻 Mac", "💻", "tu Mac", { zenit: "zpc", maxplayer: "g:max:0", iptv: "ap:i:pc" }],
  windows: ["🪟 Windows", "💻", "tu ordenador con Windows", { zenit: "zpc", maxplayer: "g:max:0", iptv: "ap:i:pc" }],
};
for (const [dev, [btn, icon, where, apps, more = []]] of Object.entries(HELP_DEVICES)) {
  const star = ["samsung", "lg", "iphone", "appletv"].includes(dev) ? "maxplayer" : "zenit"; // la recomendada, como en el bot de ayuda
  for (const [app, to] of Object.entries(apps)) {
    const all = app === "iptv" || app === "p2ptv";
    const name = HELP_APPS[app].replace(/^🧩\s*/u, "");
    HELP[`${app}-${dev}`] = { btn: (app === star ? "⭐ " : "") + HELP_APPS[app], icon, to, what: all ? `las apps de ${app.toUpperCase()} para ${where} y cómo instalarlas` : `cómo instalar ${name} en ${where}` };
  }
  const row = (...list) => list.filter((app) => apps[app]).map((app) => `${app}-${dev}`);
  HELP_GROUPS[dev] = [`${btn}\n\n<b>¿Qué app le mandas?</b>`, [
    row(star), row(...["zenit", "iberica", "maxplayer"].filter((app) => app !== star)), row("iptv"), row("ott", "neweden"), row("newedenvod", "edtvod"), row("p2pv8"), row("p2ptv"), ...more,
  ].filter((r) => r.length)];
}
// Hay Telegram (visto en el de Mac, 24-12-2026) que, si ya se había usado el bot, abren el chat pero no enseñan «Iniciar» ni
// mandan la clave. Por eso el mensaje lleva también unas palabras para escribir: helpSlug las reconoce igual.
const squash = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
const HELP_BY_TEXT = new Map(Object.keys(HELP).map((slug) => [squash(slug), slug]));
const helpWords = (slug) =>
  slug.replace(/(fire|google|android|apple)tv/, "$1 tv").replace("p2pv8", "p2p v8").replace(/(neweden|edt)vod/, "$1 vod").replace("movil", "móvil").replace("subtitulos", "subtítulos").replaceAll("-", " ");
// «/start zenit-lg» (enlace) o «zenit lg» (escrito, con o sin espacios, tildes o mayúsculas) → clave de HELP.
function helpSlug(text) {
  const t = String(text || "").trim().replace(/^\/start(@\w+)?\s+/i, "");
  if (t.startsWith("/")) return null; // «/menu», «/avisos»…: son órdenes del bot, no palabras
  const slug = HELP_BY_TEXT.get(squash(t));
  return slug && !/^https:/.test(HELP[slug].to) ? slug : null;
}
function helpMessage(slug) {
  const h = HELP[slug];
  const web = /^https:/.test(h.to);
  const steps = /^g:/.test(h.to) ? ", paso a paso y con fotos" : "";
  return [
    `${h.icon} Aquí tienes <b>${h.what}</b>${steps}.`,
    "",
    web ? "Toca el enlace:" : "Toca el enlace y pulsa <b>Iniciar</b>:",
    `👉 ${web ? h.to : `https://t.me/${CLIENT_AYUDA.slice(1)}?start=${slug}`}`,
    ...(web || h.to === "m" ? [] : ["", `¿No te sale «Iniciar»? Escribe ahí mismo <b>${helpWords(slug)}</b> y te lo abre. 😊`]),
  ].join("\n");
}
function showHelp(env, chat, msg, group) {
  const show = (text, rows) => (msg ? edit(env, chat, msg, text, rows) : say(env, chat, text, rows));
  const btn = (slug) => [HELP[slug].btn, `ays:${slug}`];
  if (Object.hasOwn(HELP_GROUPS, group || "")) {
    const [title, rows] = HELP_GROUPS[group];
    return show(title, [...rows.map((r) => r.map(btn)), [["⬅ Atrás", "ay"], ["🏠 Menú", "menu"]]]);
  }
  const dev = (id) => [HELP_DEVICES[id][0], `ay:${id}`];
  return show("🔗 <b>Enviar ayuda a un cliente</b>\nElige qué te ha pedido y te preparo el mensaje, con un enlace que le abre el asistente justo ahí.\n\n📲 Para <b>instalar</b> una app, elige su aparato:", [
    [dev("firetv"), dev("xiaomi")],
    [dev("googletv")], [dev("androidtv")],
    [dev("samsung"), dev("lg")],
    [dev("iphone"), dev("appletv")],
    [dev("movil")],
    [dev("mac"), dev("windows")],
    [btn("instalar")],
    [["😕 Algo no le funciona", "ay:problemas"]],
    [btn("comprar")], [btn("partido")],
    [["➕ Más cosas", "ay:mas"], ["🏠 Menú", "menu"]],
  ]);
}
// El mensaje del cliente va sin botones, para poder reenviarlo tal cual.
async function sendHelp(env, chat, msg, slug) {
  if (!Object.hasOwn(HELP, slug || "")) return showHelp(env, chat, msg);
  await edit(env, chat, msg, "👇 <b>Mensaje para el cliente</b>\nReenvíaselo: mantén pulsado → Reenviar → su chat → «<b>Ocultar remitente</b>».", [[["🔗 Enviar otra ayuda", "ayn"], ["🏠 Menú", "menu"]]]);
  return say(env, chat, helpMessage(slug));
}

// --- botones ---
// Avisos del bot de ayuda para clientes (salen como «🚨 Avisos ahora (N)» en su menú).
async function showAvisosAdmin(env, chat, msg, note) {
  const list = await getAvisos(env);
  const text = [
    note || "",
    "📣 <b>Avisos a clientes</b> (bot de ayuda)\n",
    list.length ? list.map((a, i) => `${i + 1}. ${esc(a.text)}\n   <i>desde el ${madridWhen(a.at)}</i>`).join("\n\n") : "✅ Ahora no hay ninguno: les sale «todo funciona».",
  ].filter(Boolean).join("\n");
  const rows = [
    ...list.map((a, i) => [[`✅ Resuelto: ${i + 1}. ${cut(a.text, 28)}`, `avx:${a.id}`]]),
    [["➕ Nuevo aviso", "avn"], ["🏠 Menú", "menu"]],
  ];
  return msg ? edit(env, chat, msg, text, rows) : say(env, chat, text, rows);
}

// Si se estaba esperando un texto para una cuenta (nota, usuario, nombre de quien recomienda…) y se hace otra cosa,
// se deja de esperar: lo que se escriba después no debe cambiar esa cuenta.
async function stopAsking(env, chat, st) {
  if (!st.step || !st.id) return;
  delete st.step;
  delete st.id;
  await botState(env, chat, st);
}

async function onButton(env, chat, msg, data) {
  const st = await botState(env, chat);
  const [a, b, c] = data.split(":");
  if (a !== "cbp") await stopAsking(env, chat, st); // cbp es la contraseña aleatoria del usuario ya escrito
  if (a === "menu") {
    await clearChat((m, b2) => tg(env, m, b2), chat, msg);
    return showMenu(env, chat, null);
  }
  if (a === "avs") return showAvisosAdmin(env, chat, msg);
  if (a === "ay" || a === "ayn") {
    await botState(env, chat, {});
    return showHelp(env, chat, a === "ay" ? msg : null, b);
  }
  if (a === "ays") return sendHelp(env, chat, msg, b);
  if (a === "avn") {
    await botState(env, chat, { step: "aviso" });
    return say(env, chat, "📣 Escribe el aviso tal cual lo verán tus clientes en el bot de ayuda.\nEj.: <i>Algunos canales de deportes se cortan. Ya lo estamos arreglando.</i>", [[["✖️ Cancelar", "avs"]]]);
  }
  if (a === "rsp") {
    await botState(env, chat, { step: "rsp", to: b });
    return say(env, chat, "↩ Escribe la <b>respuesta</b>. Le llegará por el bot de ayuda:", [[["✖️ Cancelar", "menu"]]]);
  }
  if (a === "avx") {
    await putAvisos(env, (await getAvisos(env)).filter((x) => x.id !== b));
    return showAvisosAdmin(env, chat, msg, "✅ Aviso quitado.");
  }
  if (a === "new" || a === "demo") {
    const next = { f: "new", trial: a === "demo", rid: crypto.randomUUID() };
    await botState(env, chat, next);
    return askPackage(env, chat, msg, next);
  }
  if (a === "bal") {
    const j = await xm(env, "user_info");
    const credits = j.data?.credits ?? j.credits;
    return edit(env, chat, msg, `💳 Saldo en Ibérica: <b>${esc(credits)}</b> créditos`, [[["🏠 Menú", "menu"]]]);
  }
  if (a === "l") return showList(env, chat, msg, b, Number(c) || 0, st.search);
  if (a === "q") {
    await botState(env, chat, { step: "search" });
    return say(env, chat, "🔎 Escribe el <b>usuario</b> o parte de la <b>nota</b>:", [[["✖️ Cancelar", "menu"]]]);
  }
  if (a === "f") return showLine(env, chat, msg, b);
  if (a === "st") return showStatus(env, chat, msg);
  if (a === "uc") return showChanges(env, chat, msg);
  if (a === "ex") {
    await botState(env, chat, { step: "ext" });
    return say(env, chat, "⏩ <b>Extender</b>\nEscribe el usuario o parte de la nota del cliente:", [[["✖️ Cancelar", "menu"]]]);
  }

  // Pasos de crear
  if (st.f === "new") {
    if (a === "p") {
      const p = (await xmPackages(env, st.trial)).find((x) => String(x.id) === b);
      if (!p) return askPackage(env, chat, msg, st);
      Object.assign(st, { pkg: p.id, pkgName: pkgName(p) });
    }
    if (a === "c") st.conns = Math.min(3, Math.max(1, Number(b) || 1));
    if (a === "r") Object.assign(st, { user: randomText(10), pass: randomText(10) });
    if (a === "w") st.step = "user";
    if (a === "rp") st.pass = randomText(10);
    if (a === "nn") st.note = "";
    if (a === "x") st.xxx = b === "1";
    if (a === "m") st.mp = b === "1";
    if (a === "ok") {
      if (st.done) return;
      st.done = true;
      await botState(env, chat, st);
      await edit(env, chat, msg, "⏳ Creando…");
      await doCreate(env, chat, st);
      return botState(env, chat, {});
    }
    await botState(env, chat, st);
    return askNext(env, chat, msg, st);
  }

  // Ficha de un cliente
  if (a === "e") return showExtend(env, chat, msg, b);
  // Canales de adultos (Ibérica: add_special_bouquets=1 los pone, 0 los quita).
  if (a === "ad") {
    try {
      const j = await xm(env, "edit_line", { id: b, add_special_bouquets: c === "1" ? 1 : 0 }, true);
      await noteChange(env, b, c === "1" ? "canales xxx puestos" : "canales xxx quitados");
      const warn = [j.warnings, j.data?.warnings].flat().filter(Boolean).map((w) => w.message || w.code || String(w)).join("\n");
      await say(env, chat, `${c === "1" ? "🔞 Canales xxx puestos" : "🚫 Canales xxx quitados"} en Ibérica.${warn ? `\n⚠️ Ibérica avisa: ${esc(warn)}` : ""}\n<i>Al cliente le aparece al recargar la lista o volver a abrir la app.</i>`);
    } catch (e) { await say(env, chat, `❌ No se ha podido cambiar: ${esc(e.message)}`); }
    return showLine(env, chat, null, b);
  }
  if (a === "wp") {
    if (!["z", "m", "i"].includes(c)) return askTrialApp(env, chat, b);
    if (c === "z") return askTrialDevice(env, chat, b); // antes de instalar, modo desarrollador
    const l = await xmLine(env, b);
    return sendTrialMessage(env, chat, b, l.username, l.password, c);
  }
  if (a === "wv") return Object.hasOwn(DEV_MODE, c) ? sendDevMode(env, chat, b, c) : askTrialDevice(env, chat, b);
  if (a === "wz") {
    const l = await xmLine(env, b);
    return sendTrialMessage(env, chat, b, l.username, l.password, "z", c);
  }
  if (a === "wq") return sendTrialWelcome(env, chat);
  if (a === "wc") {
    const l = await xmLine(env, b);
    const note = String(l.reseller_notes || "").replace(/disponible\s*prueba\s*/i, "").trim();
    const out = [];
    try { await xm(env, "edit_line", { id: b, reseller_notes: cut(note, 100) }, true); out.push(["Ibérica", "hecho"]); await noteChange(env, b, "ha contratado", { ...l, reseller_notes: note }); } catch (e) { out.push(["Ibérica", e.message]); }
    try { out.push(["Zenit", await zUpdate(env, l.username, async (d) => { d.noteEnc = await zSeal(env, { t: cut(note, 100) }); })]); } catch (e) { out.push(["Zenit", e.message]); }
    await say(env, chat, `✅ <b>${esc(l.username)}</b> ya es cliente. Nota: «${esc(note || "—")}»\n${results(out)}\n\n1️⃣ Amplíale la fecha con <b>⏩ Extender</b> (las veces que haga falta).\n2️⃣ Al acabar, pulsa <b>✉️ Bienvenida</b> y te preparo sus mensajes con la fecha buena.`, [[["⏩ Extender", `e:${b}`], ["📄 Ficha", `f:${b}`]]]);
    return;
  }
  if (a === "p2") {
    if (!b) {
      await botState(env, chat, {});
      return say(env, chat, "🧩 <b>Mensajes para un cliente de P2PTV</b>\nTe pido sus datos y te preparo los mensajes para reenviárselos. ¿Qué es?", [
        [["✉️ Bienvenida (ha contratado)", "p2:n"]],
        [["✉️ Renovación", "p2:r"]],
        [["🎁 1 mes gratis (por recomendación)", "p2:g"]],
        [["⏰ Aviso de caducidad", "wx"]],
        [["🏠 Menú", "menu"]],
      ]);
    }
    if (b === "n" || b === "r") {
      await botState(env, chat, { step: "p2u", p2: { mode: b } });
      return say(env, chat, "👤 Escribe su <b>usuario</b> de P2PTV:", [[["✖️ Cancelar", "menu"]]]);
    }
    if (b === "g") {
      await botState(env, chat, { step: "p2w" });
      return say(env, chat, "🎁 ¿Cómo se llama la persona que <b>ha contratado</b> de su parte?\n<i>(Escríbelo tal cual quieres que salga en el mensaje, p. ej. Jose Hervás)</i>", [[["✖️ Cancelar", "menu"]]]);
    }
    if (b === "k" && st.step === "p2k" && st.p2) {
      const pkg = P2_PKGS[Number(c)] || P2_PKGS[0];
      await botState(env, chat, { step: "p2e", p2: { ...st.p2, pkg } });
      return say(env, chat, `📦 ${pkg}. Ahora escribe la <b>fecha de caducidad</b> (ej. <code>15/12/2027</code>):`, [[["✖️ Cancelar", "menu"]]]);
    }
    return showMenu(env, chat, null);
  }
  if (a === "zc") {
    // Mismo usuario, contraseña y nota que en Ibérica (p. ej. si al darla de alta falló Zenit).
    const l = await xmLine(env, b);
    let res;
    try { res = await zCreate(env, l.username, l.password, l.reseller_notes); } catch (e) { res = e.message; }
    await say(env, chat, `${results([["Zenit", res]])}\n👤 <code>${esc(l.username)}</code>`);
    return showLine(env, chat, null, b);
  }
  if (a === "ca") return showExpiring(env, chat, msg);
  if (a === "wx") return say(env, chat, CLIENT_EXPIRY); // cuentas que no están en Ibérica (P2PTV…): el mensaje a secas
  if (a === "wa") return sendExpiry(env, chat, await xmLine(env, b));
  if (a === "wd") return sendAccountData(env, chat, await xmLine(env, b));
  if (a === "wm" || a === "wr") {
    const l = await xmLine(env, b);
    return sendClientMessages(env, chat, l.username, l.password, Number(l.exp_date), a === "wr" ? "renew" : "new");
  }
  if (a === "ep") {
    let info = "";
    try {
      const dry = await xm(env, "extend_line", { id: b, package: c, dry_run: 1 }, true);
      const cost = dry.cost ?? dry.data?.cost;
      if (cost !== undefined) info = `\n💳 Coste: ${Number(cost)} créditos`;
    } catch (e) { return edit(env, chat, msg, `❌ Ibérica no lo acepta: ${esc(e.message)}`, [[["📄 Ficha", `f:${b}`]]]); }
    const pkg = (await xmPackages(env, false).catch(() => [])).find((p) => String(p.id) === String(c));
    if (pkg && /(^|\D)1\s*(mes|month)/i.test(pkgName(pkg)))
      return edit(env, chat, msg, `⏩ ¿Extender 1 mes?${info}\n\n🎁 <b>¿Es por una recomendación?</b>`, [
        [["🎁 Sí, por una recomendación", `ev:${b}:${c}`]],
        [["✅ No, ampliar normal", `eo:${b}:${c}`]],
        [["✖️ Cancelar", `f:${b}`]],
      ]);
    return edit(env, chat, msg, `⏩ ¿Extender?${info}`, [[["✅ Extender", `eo:${b}:${c}`], ["✖️ Cancelar", `f:${b}`]]]);
  }
  if (a === "ev") {
    await botState(env, chat, { step: "vent", id: b, pkg: c });
    return edit(env, chat, msg, "🎁 ¿Cómo se llama la persona que <b>ha contratado</b> de su parte?\n<i>(Escríbelo tal cual quieres que salga en el mensaje, p. ej. Jose Hervás)</i>", [[["✖️ Cancelar", `f:${b}`]]]);
  }
  if (a === "eo") {
    await edit(env, chat, msg, "⏳ Extendiendo…");
    try {
      const j = await xm(env, "extend_line", { id: b, package: c }, true);
      await noteChange(env, b, "ampliada");
      const exp = Number(j.data?.exp_date_after ?? j.data?.exp_date ?? j.exp_date);
      await say(env, chat, `✅ Extendida${exp ? ` hasta el ${fmtDate(exp)}` : ""}.\nCuando termines de ampliar, prepárale sus mensajes:`, [[["✉️ Bienvenida (acaba de contratar)", `wm:${b}`]], [["✉️ Renovación", `wr:${b}`]]]);

    } catch (e) { await say(env, chat, `❌ No se ha extendido: ${esc(e.message)}`); }
    return showLine(env, chat, null, b);
  }
  if (a === "cu" || a === "cp" || a === "cn") {
    await botState(env, chat, { step: a, id: b });
    const ask = a === "cu" ? "✏️ Escribe el <b>usuario nuevo</b>:" : a === "cp" ? "🔑 Escribe la <b>contraseña nueva</b>, o pulsa para ponerla aleatoria:" : "📝 Escribe la <b>nota nueva</b>:";
    const rows = [...(a === "cp" ? [[["🎲 Aleatoria", `cpr:${b}`]]] : []), ...(a === "cu" ? [[["🎲 Aleatorio", `cur:${b}`]]] : []), [["✖️ Cancelar", `f:${b}`]]];
    return say(env, chat, ask, rows);
  }
  if (a === "cb") {
    await botState(env, chat, { step: "cb1", id: b });
    return say(env, chat, "✏️ Escribe el <b>usuario nuevo</b>, o pulsa para ponerlo aleatorio:", [[["🎲 Aleatorio", `cbu:${b}`], ["🎲 Los dos aleatorios", `cbr:${b}`]], [["✖️ Cancelar", `f:${b}`]]]);
  }
  if (a === "cbu") return askBothPass(env, chat, b, randomText(10));
  if (a === "cbp") {
    if (st.step !== "cb2" || st.id !== b) return showLine(env, chat, null, b);
    await botState(env, chat, {});
    return changeCreds(env, chat, b, st.user, randomText(10));
  }
  if (a === "cbr") { await botState(env, chat, {}); return changeCreds(env, chat, b, randomText(10), randomText(10)); }
  if (a === "cpr") { await botState(env, chat, {}); return changeCreds(env, chat, b, null, randomText(10)); }
  if (a === "cur") { await botState(env, chat, {}); return changeCreds(env, chat, b, randomText(10), null); }
  if (a === "di" || a === "en") return setEnabled(env, chat, msg, b, a === "en");
  if (a === "rm") {
    const l = await xmLine(env, b);
    return edit(env, chat, msg, `🗑 ¿Borrar <b>${esc(l.username)}</b> de Ibérica, Zenit${mpOn(env) ? " y MaxPlayer" : ""}?\nNo se puede deshacer.`, [[["🗑 Sí, borrar", `rmo:${b}`], ["✖️ No", `f:${b}`]]]);
  }
  if (a === "rmo") return doDelete(env, chat, msg, b);
  return showMenu(env, chat, msg);
}

async function askBothPass(env, chat, id, user) {
  await botState(env, chat, { step: "cb2", id, user });
  return say(env, chat, `👤 Usuario nuevo: <code>${esc(user)}</code>\n🔑 Ahora escribe la <b>contraseña nueva</b>, o pulsa para ponerla aleatoria:`, [[["🎲 Aleatoria", `cbp:${id}`]], [["✖️ Cancelar", `f:${id}`]]]);
}

// --- texto escrito ---
async function onText(env, chat, text) {
  const st = await botState(env, chat);
  const t = text.trim();
  const cmd = t.split(/[\s@]/)[0].toLowerCase();
  if (t.startsWith("/")) {
    await stopAsking(env, chat, st);
    if (cmd === "/crear" || cmd === "/demo") {
      const next = { f: "new", trial: cmd === "/demo", rid: crypto.randomUUID() };
      await botState(env, chat, next);
      const m = await say(env, chat, "⏳");
      return askPackage(env, chat, m.result?.message_id, next);
    }
    if (cmd === "/clientes") return showList(env, chat, null, "a", 0);
    if (cmd === "/caducan") return showList(env, chat, null, "s", 0);
    if (cmd === "/estado") return showStatus(env, chat, null);
    if (cmd === "/avisos") return showAvisosAdmin(env, chat, null);
    if (cmd === "/ayuda") { await botState(env, chat, {}); return showHelp(env, chat, null); }
    if (cmd === "/extender") { await botState(env, chat, { step: "ext" }); return say(env, chat, "⏩ <b>Extender</b>\nEscribe el usuario o parte de la nota del cliente:", [[["✖️ Cancelar", "menu"]]]); }
    if (cmd === "/buscar") { await botState(env, chat, { step: "search" }); return say(env, chat, "🔎 Escribe el <b>usuario</b> o parte de la <b>nota</b>:", [[["✖️ Cancelar", "menu"]]]); }
    if (cmd === "/diag") return showDiag(env, chat, t.split(/\s+/)[1] || "");
    if (cmd === "/saldo") { const j = await xm(env, "user_info"); return say(env, chat, `💳 Saldo en Ibérica: <b>${esc(j.data?.credits ?? j.credits)}</b> créditos`); }
    return showMenu(env, chat);
  }
  if (st.step === "vent" && st.id) {
    await botState(env, chat, {});
    const who = cut(t, 60);
    let exp;
    try {
      const j = await xm(env, "extend_line", { id: st.id, package: st.pkg }, true);
      exp = Number(j.data?.exp_date_after ?? j.data?.exp_date ?? j.exp_date);
    } catch (e) { return say(env, chat, `❌ No se ha extendido: ${esc(e.message)}`, [[["📄 Ficha", `f:${st.id}`]]]); }
    const l = await xmLine(env, st.id).catch(() => null);
    await noteChange(env, st.id, "ampliada (recomendación)", l);
    exp = exp || Number(l?.exp_date);
    const day = exp ? new Date(exp * 1000).toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric" }) : "";
    await say(env, chat, `✅ Extendida 1 mes${day ? ` hasta el ${day}` : ""} por la recomendación de <b>${esc(who)}</b>.`);
    await say(env, chat, "👇 <b>Mensaje para el cliente</b>\nReenvíaselo: mantén pulsado → Reenviar → su chat → «<b>Ocultar remitente</b>».");
    await say(env, chat, clientFreeMonth(who, day));
    return showLine(env, chat, null, st.id);
  }
  if (st.step === "p2u" && st.p2) {
    await botState(env, chat, { step: "p2p", p2: { ...st.p2, user: cut(t, 60) } });
    return say(env, chat, "🔑 Ahora su <b>contraseña</b>:", [[["✖️ Cancelar", "menu"]]]);
  }
  if (st.step === "p2p" && st.p2) {
    await botState(env, chat, { step: "p2k", p2: { ...st.p2, pass: cut(t, 60) } });
    return say(env, chat, "📦 ¿Qué <b>paquete</b> tiene?", [P2_PKGS.slice(0, 2).map((x, i) => [x, `p2:k:${i}`]), P2_PKGS.slice(2).map((x, i) => [x, `p2:k:${i + 2}`]), [["✖️ Cancelar", "menu"]]]);
  }
  if (st.step === "p2e" && st.p2) {
    const exp = parseDay(t);
    if (!exp) return say(env, chat, "No entiendo esa fecha. Escríbela así: <code>15/12/2027</code>", [[["✖️ Cancelar", "menu"]]]);
    await botState(env, chat, {});
    return sendP2PMessages(env, chat, { ...st.p2, exp });
  }
  if (st.step === "p2w") {
    await botState(env, chat, { step: "p2d", who: cut(t, 60) });
    return say(env, chat, "📅 Ahora la <b>nueva fecha de caducidad</b>, con el mes ya sumado (ej. <code>15/12/2027</code>):", [[["✖️ Cancelar", "menu"]]]);
  }
  if (st.step === "p2d" && st.who) {
    const day = parseDay(t);
    if (!day) return say(env, chat, "No entiendo esa fecha. Escríbela así: <code>15/12/2027</code>", [[["✖️ Cancelar", "menu"]]]);
    await botState(env, chat, {});
    await say(env, chat, "👇 <b>Mensaje para el cliente de P2PTV</b>\nReenvíaselo: mantén pulsado → Reenviar → su chat → «<b>Ocultar remitente</b>».\n⚠️ Yo no le amplío la cuenta: acuérdate de sumarle el mes en P2PTV.");
    return say(env, chat, clientFreeMonth(st.who, day, true), [[["🧩 Otro de P2PTV", "p2"], ["🏠 Menú", "menu"]]]);
  }
  if (st.step === "rsp" && st.to) {
    await botState(env, chat, {});
    if (!env.AYUDA_TOKEN) return say(env, chat, "❌ Falta el secreto AYUDA_TOKEN.");
    const r = await ht(env, "sendMessage", { chat_id: st.to, text: `💬 <b>Respuesta de Digital TV Premium</b>\n\n${esc(t)}`, parse_mode: "HTML", reply_markup: hkb([[["✍️ Contestar", "fb:otr"]], [HOME_BTN]]) });
    return say(env, chat, r.ok ? "✅ Respuesta enviada." : `❌ No se ha podido enviar (${esc(r.description || "error")}). Quizá ha bloqueado el bot.`, [[["🏠 Menú", "menu"]]]);
  }
  if (st.step === "aviso") {
    const list = await getAvisos(env);
    list.push({ id: crypto.randomUUID().slice(0, 8), text: t.slice(0, 500), at: Date.now() });
    await putAvisos(env, list.slice(-10));
    await botState(env, chat, {});
    return showAvisosAdmin(env, chat, null, "✅ Aviso puesto. Tus clientes ya lo ven en el bot de ayuda.");
  }
  if (st.step === "ext") return extendSearch(env, chat, t);
  if (st.step === "search") {
    await botState(env, chat, { search: t });
    return showList(env, chat, null, "q", 0, t);
  }
  if (st.f === "new" && st.step === "user") {
    if (!USER_RE.test(t)) return say(env, chat, "Ese usuario no vale: sin espacios ni acentos, de 4 a 30 letras o números. Prueba otro:");
    Object.assign(st, { user: t, step: null });
    await botState(env, chat, st);
    return askNext(env, chat, null, st);
  }
  if (st.f === "new" && st.user && !st.pass) {
    if (!USER_RE.test(t)) return say(env, chat, "Esa contraseña no vale: sin espacios ni acentos, de 4 a 30 letras o números. Prueba otra:");
    st.pass = t;
    await botState(env, chat, st);
    return askNext(env, chat, null, st);
  }
  if (st.f === "new" && st.pass && st.note === undefined) {
    st.note = cut(t, 100);
    await botState(env, chat, st);
    return askNext(env, chat, null, st);
  }
  if (st.step === "cb1" || st.step === "cb2") {
    if (!USER_RE.test(t)) return say(env, chat, "No vale: sin espacios ni acentos, de 4 a 30 letras o números. Prueba otra vez:");
    if (st.step === "cb1") return askBothPass(env, chat, st.id, t);
    await botState(env, chat, {});
    return changeCreds(env, chat, st.id, st.user, t);
  }
  if (st.step === "cu" || st.step === "cp") {
    if (!USER_RE.test(t)) return say(env, chat, "No vale: sin espacios ni acentos, de 4 a 30 letras o números. Prueba otra vez:");
    await botState(env, chat, {});
    return st.step === "cu" ? changeCreds(env, chat, st.id, t, null) : changeCreds(env, chat, st.id, null, t);
  }
  if (st.step === "cn") {
    await botState(env, chat, {});
    const l = await xmLine(env, st.id);
    const out = [];
    let ok = false;
    try { await xm(env, "edit_line", { id: st.id, reseller_notes: cut(t, 100) }, true); ok = true; out.push(["Ibérica", "hecho"]); await noteChange(env, st.id, "nota", { ...l, reseller_notes: t }); } catch (e) { out.push(["Ibérica", e.message]); }
    try { out.push(["Zenit", await zUpdate(env, l.username, async (d) => { d.noteEnc = await zSeal(env, { t: cut(t, 100) }); })]); } catch (e) { out.push(["Zenit", e.message]); }
    await say(env, chat, `${ok ? `📝 Nota de <b>${esc(l.username)}</b> cambiada a «${esc(cut(t, 100))}»` : "⚠️ <b>La nota no se ha guardado en Ibérica</b>"}\nAntes ponía: «${esc(l.reseller_notes || "—")}»\n${results(out)}`);
    return showLine(env, chat, null, st.id);
  }
  // Un texto que no se esperaba: se dice, para que no parezca que se ha guardado.
  await botState(env, chat, {});
  return say(env, chat, `⚠️ No he guardado «${esc(cut(t, 100))}»: no estaba esperando que escribieras nada.\nSi era una nota, abre la ficha del cliente y pulsa <b>📝 Nota</b>.`, [[["🕘 Últimos cambios", "uc"], ["🔎 Buscar", "q"]], [["🏠 Menú", "menu"]]]);
}

const BOT_COMMANDS = [
  ["crear", "Nuevo cliente"], ["demo", "Nueva demo"], ["clientes", "Tus clientes"],
  ["caducan", "Los que caducan pronto"], ["extender", "Extender un cliente"], ["estado", "Resumen de tus clientes"], ["buscar", "Buscar un cliente"], ["saldo", "Créditos de Ibérica"], ["avisos", "Avisos a clientes"], ["ayuda", "Enviar ayuda a un cliente"], ["menu", "Menú"],
];

// Dirección del panel (para que Telegram coja las fotos de public/ayuda/); se apunta en cada petición al bot.
let botOrigin = "";
async function handleBot(request, env, url, ctx) {
  botOrigin = url.origin;
  if (!env.BOT_TOKEN || !env.BOT_SECRET) return json({ error: "Faltan los secretos BOT_TOKEN y BOT_SECRET" }, 503);
  if (url.pathname === "/api/telegram/setup") {
    if (!safeEqual(url.searchParams.get("secret") || "", env.BOT_SECRET)) return json({ error: "No autorizado" }, 403);
    const hook = await tg(env, "setWebhook", {
      url: `${url.origin}/api/telegram`, secret_token: env.BOT_SECRET,
      allowed_updates: ["message", "callback_query"], drop_pending_updates: true,
    });
    await tg(env, "setMyCommands", { commands: BOT_COMMANDS.map(([command, description]) => ({ command, description })) });
    const missing = ["BOT_CHAT_ID", "ZENIT_KEY", "XM_URL", "XM_KEY", "BOT_PROVIDER"].filter((k) => !env[k]);
    if (!mpOn(env)) missing.push("MP_TOKEN/MP_DOMAIN (sin ellos no usa MaxPlayer)");
    return json({ webhook: hook.ok ? "activado" : hook.description, faltan: missing });
  }
  if (request.method !== "POST") return json({ error: "No encontrado" }, 404);
  if (!safeEqual(request.headers.get("x-telegram-bot-api-secret-token") || "", env.BOT_SECRET)) return json({ error: "No autorizado" }, 403);
  const u = await readJson(request);
  const from = u.message?.chat?.id ?? u.callback_query?.message?.chat?.id;
  if (from === undefined) return json({ ok: true });
  const allowed = String(env.BOT_CHAT_ID || "").split(/[\s,]+/).filter(Boolean);
  const work = async () => {
    if (!allowed.includes(String(from))) {
      if (u.message) await say(env, from, `Este bot es privado.\nTu ID de Telegram es <code>${from}</code>.`);
      return;
    }
    try {
      if (u.callback_query) {
        await tg(env, "answerCallbackQuery", { callback_query_id: u.callback_query.id });
        await onButton(env, from, u.callback_query.message.message_id, String(u.callback_query.data || ""));
      } else if (typeof u.message?.text === "string") {
        if (/^\/(menu|start)\b/i.test(u.message.text.trim())) await clearChat((m, b2) => tg(env, m, b2), from, u.message.message_id);
        await onText(env, from, u.message.text);
      }
    } catch (e) {
      await say(env, from, `❌ Algo ha fallado: ${esc(errorText(e))}`, [[["🏠 Menú", "menu"]]]);
    }
  };
  // Telegram reintenta si tardamos: se contesta ya y el trabajo sigue en segundo plano.
  if (ctx?.waitUntil) ctx.waitUntil(work()); else await work();
  return json({ ok: true });
}

// ---------- bot de ayuda para clientes (público) ----------
// Bot de Telegram aparte del de altas: cualquiera puede usarlo. Solo enseña menús con
// botones (qué app usar, cómo instalarla, qué hacer si algo falla) y los avisos que pones
// desde el bot de altas («📣 Avisos a clientes»). No guarda nada de quien lo usa.
// Las fotos de los pasos están en public/ayuda/ y Telegram las coge de la web del panel.
// Secretos: AYUDA_TOKEN (token de @BotFather del bot de ayuda). El webhook usa BOT_SECRET.
// Activar: abrir https://<panel>/api/ayuda/setup?secret=<BOT_SECRET>
// Con ?text= Telegram abre directamente el chat con un saludo ya escrito (sin pasar por el perfil).
const AYUDA_CONTACTO = "https://t.me/digitaltvpremiumtv?text=" + encodeURIComponent("¡Hola! Vengo del asistente de ayuda 👋");
const AYUDA_GUIA = "https://zenit-play-app.pages.dev/guia";
const AYUDA_APPLE_MAX = "https://apps.apple.com/es/app/max-player/id1660982028";
const AYUDA_IPHONE = "https://iphone.verzenit.com";
const AYUDA_PLAY_MAX = "https://play.google.com/store/apps/details?id=tv.maxplayer.android";
const AYUDA_IBE_APK = "https://aftv.news/8910420";
const CONTACT_BTN = ["💬 Hablar con Digital TV Premium", AYUDA_CONTACTO];
const HOME_BTN = ["🏠 Menú", "m"];

async function ht(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.AYUDA_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok && !/message is not modified/.test(j.description || "")) console.warn("ayuda", method, j.description);
  return j;
}
// Botones: [texto, dato]; si el dato es una dirección https, el botón abre el enlace.
const hkb = (rows) => ({
  inline_keyboard: rows.filter((r) => r && r.length).map((r) => r.map(([text, d]) => (/^https:/.test(d) ? { text, url: d } : { text, callback_data: d }))),
});

// --- avisos (los pones desde el bot de altas; KV «ayuda:avisos») ---
async function getAvisos(env) {
  const list = await env.USERS.get("ayuda:avisos", "json").catch(() => null);
  return Array.isArray(list) ? list : [];
}
async function putAvisos(env, list) {
  if (list.length) await env.USERS.put("ayuda:avisos", JSON.stringify(list));
  else await env.USERS.delete("ayuda:avisos");
}
const madridWhen = (ms) =>
  new Date(ms).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });

// --- apps ---
const DL_APPS = {
  zen: { name: "Zenit Play", code: "8260968", login: "zenit" },
  ibe: { name: "Ibérica", code: "8910420", login: "ibe" },
  ott: { name: "OTT P2PTV", code: "7834759", login: "ott", p2: "live", apk: "ott-p2ptv.apk" },
  nwd: { name: "NEWEDEN", code: "4180819", p2: "live", apk: "neweden.apk" },
  p2p: { name: "P2P V8", code: "1442612", p2: "live", apk: "p2p-v8.apk" },
  nvd: { name: "NEWEDEN VOD", code: "9104905", login: "nvod", p2: "vod", apk: "neweden-vod.apk" },
  edt: { name: "EDT VOD", code: "3715250", p2: "vod", apk: "edt-vod.apk" },
};
// Las APK de P2PTV que subas al bucket R2 con esos nombres salen como «descarga directa» para el móvil.
async function p2Apks(env) {
  if (!env.DESCARGAS) return [];
  const keys = ["ott", "nwd", "p2p", "nvd", "edt"];
  const have = await Promise.all(keys.map((k) => env.DESCARGAS.head(DL_APPS[k].apk).catch(() => null)));
  return keys.filter((k, i) => have[i]);
}
const LOGIN_STEP = {
  zenit: ["zenit-login", "Ábrela, pon tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas) y pulsa <b>Entrar</b>. ¡Listo! 🎉\n\n📖 Todo lo que puedes hacer con Zenit Play está en la guía."],
  ibe: ["iberica-login", "Ábrela, pon tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas) y pulsa <b>Iniciar sesión</b>. ¡Listo! 🎉"],
  ott: ["ott-login", "Ábrela y entra con tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas). ¡Listo! 🎉"],
  nvod: ["neweden-vod", "Al abrirla te pide permiso para acceder a <b>multimedia</b>: pulsa <b>Permitir</b> (si no, no puede reproducir las películas). Luego entra con tu <b>usuario</b> y tu <b>contraseña</b>. ¡Listo! 🎉"],
  other: ["usuario-clave", "Ábrela y entra con tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas). ¡Listo! 🎉"],
};

// Guía paso a paso: cada paso es una foto con su texto y botones ◀ ▶ (se cambia la foto del mismo mensaje).
// dev (aparato de DEV_MODE): empieza por el modo desarrollador de ese aparato, sin foto. Los demás pasos son los mismos.
function dlGuide(key, dev) {
  const app = DL_APPS[key];
  if (!app) return null;
  const login = LOGIN_STEP[app.login || "other"];
  const steps = [
    ["downloader-logo", `⬇ <b>Instalar ${app.name}</b>\n${app.p2 ? "🧩 <i>App de <b>P2PTV</b>: solo funciona con una cuenta de P2PTV.</i>" : "📡 <i>App de <b>IPTV</b>: solo funciona con una cuenta de IPTV.</i>"}\n\n<b>1.</b> Ve a la tienda de apps de tu aparato (tele, TV Box, Fire TV Stick, móvil…) y baja <b>Downloader</b> (tiene este logo):\n• <b>Fire TV</b>: en el inicio, la lupa 🔍 → escribe Downloader.\n• <b>Android TV o Google TV</b>: en Google Play.\nInstálala y ábrela.`],
    ["downloader-codigo", `<b>2.</b> En la caja de arriba escribe el código <b>${app.code}</b> y pulsa <b>Go</b>.\n\n(Según la versión de Downloader se ve como la foto de la izquierda o como la de la derecha.)`],
    ["downloader-ajustes", `<b>3.</b> Si te sale este aviso, pulsa <b>Ajustes</b>, activa <b>Downloader</b> y vuelve atrás con el mando. Después pulsa <b>Instalar</b>.`],
    ["app-no-segura", `<b>4.</b> Si sale «Aplicación no segura» es solo porque la app se hizo para una versión de Android anterior a la tuya. Pulsa <b>Más detalles</b> → <b>Instalar de todas formas</b>. Cuando acabe, pulsa <b>Abrir</b>.`],
    [login[0], `<b>5.</b> ${login[1]}`],
  ];
  if (Object.hasOwn(DEV_MODE, dev || "")) {
    steps.unshift([null, [[["😕 No me sale: preguntar", AYUDA_CONTACTO]]], DEV_MODE[dev].text +
      "\n\n👉 No toques nada más ahí. Cuando lo tengas, pulsa <b>Siguiente ▶</b>." +
      (dev === "f" ? "\n\n<i>Los Fire TV Stick 4K Select y HD de 2026 no dejan instalar apps con Downloader.</i>" : "")]);
  }
  const extra = [];
  if (key === "zen") extra.push([["🔄 Cómo se actualiza", "g:zupd:0"]], [["📖 Guía de Zenit Play", AYUDA_GUIA]]);
  if (app.p2 === "live") extra.push([["🎬 Ahora la de pelis y series", "ap:p"]]);
  if (app.p2 === "vod") extra.push([["📺 Ahora la de la tele", "ap:p"]]);
  return { steps, extra, back: `dm:${key}` };
}
const GUIDES = {
  max: {
    steps: [
      ["maxplayer-logo", [[["🤖 Google Play", AYUDA_PLAY_MAX], ["🍎 App Store", AYUDA_APPLE_MAX]]], "⬇ <b>Instalar MaxPlayer</b>\n📡 <i>App de <b>IPTV</b>: solo funciona con una cuenta de IPTV.</i>\n\n<b>1.</b> Busca <b>MaxPlayer</b> en la tienda de apps de tu tele, TV Box, Fire TV Stick o móvil (Samsung, LG, Google Play, Amazon…) e instálala.\n📲 Si estás leyendo esto en el móvil, pulsa el botón de tu tienda aquí debajo: <b>«🤖 Google Play»</b> en Android o <b>«🍎 App Store»</b> en iPhone, iPad o Mac."],
      ["maxplayer-login", "<b>2.</b> Ábrela, pon tu <b>usuario</b> y tu <b>contraseña</b> (atento a las mayúsculas y minúsculas) y pulsa <b>Iniciar sesión</b>."],
      ["maxplayer-mas", "<b>3.</b> Te sale esta pantalla: pulsa en el <b>+</b>."],
      ["maxplayer-nombre", "<b>4.</b> Escribe el nombre que quieras y pulsa <b>Guardar</b>. Luego pulsa en tu nombre y ya estás dentro. 🎉\n\n🎬 Para ver cómo funciona, pulsa el botón <b>«🎬 Vídeo: cómo funciona MaxPlayer»</b> justo debajo de este mensaje."],
    ],
    extra: [[["🎬 Vídeo: cómo funciona MaxPlayer", "vid"]]],
    back: "in",
  },
  vlc: {
    steps: [
      ["iberica-error", "🎬 <b>Una película o serie no se ve en Ibérica</b>\n\n¿Te sale esta pantalla de <b>«No se pudieron obtener los datos»</b>? Casi siempre es porque tu tele o aparato no puede con el formato de ese vídeo (por ejemplo, HEVC de 10 bits).\n\n✅ Se arregla haciendo que esas películas y series las abra <b>VLC</b>. Solo hay que hacerlo una vez: sigue los pasos con <b>Siguiente ▶</b>."],
      ["vlc-logo", "<b>1.</b> Ve a la tienda de apps y baja <b>VLC</b> (el cono naranja):\n• <b>Fire TV</b>: lupa 🔍 → VLC → «VLC for Fire» → Descargar.\n• <b>Android TV o Google TV</b>: en Google Play."],
      ["iberica-ajustes", "<b>2.</b> Abre Ibérica, entra en <b>Ajustes</b> y pulsa <b>Reproductores externos</b>."],
      ["iberica-anadir", "<b>3.</b> Pulsa <b>Añadir reproductor</b>."],
      ["iberica-vlc", "<b>4.</b> Selecciona <b>VLC</b>."],
      ["iberica-confirmar", "<b>5.</b> Te pregunta si quieres añadir este reproductor: pulsa <b>Sí</b>."],
      ["iberica-elegir-vlc", "<b>6.</b> Ahora, en <b>Ajustes → Elegir reproductor</b>, elige <b>VLC</b> para películas y series. ¡Listo! Ya te funcionará. 🎉"],
    ],
    extra: [[["😕 Sigue sin verse", "pr:o"]]],
    back: "pr:p",
  },
  zvlc: {
    steps: [
      ["zenit-error", "🎬 <b>Una película o serie no se ve o no se oye en Zenit Play</b>\n\n¿Te sale abajo el aviso rosa de <b>«No se ha podido reproducir aquí…»</b>? Es que tu tele o aparato no puede con el formato de ese vídeo. Zenit Play intenta abrirlo con otro reproductor, y el que mejor va es <b>VLC</b>.\n\nSigue los pasos con <b>Siguiente ▶</b>."],
      ["vlc-logo", "<b>1.</b> Actualiza Zenit Play cuando la tele te lo avise (o en <b>Mi cuenta → Buscar actualizaciones</b>). Solo con esto, casi todo lo que no se oía ya se oye.\n\n<b>2.</b> Instala <b>VLC</b> (gratis, es este cono naranja):\n• <b>Fire TV</b>: lupa 🔍 → VLC → «VLC for Fire» → Descargar.\n• <b>Android TV o Google TV</b>: en Google Play.\n\n<b>3.</b> Ya está. No hace falta abrir VLC: cuando Zenit Play no pueda con una película o serie, la abrirá sola en VLC por donde ibas. Al terminar, pulsa Atrás para volver."],
    ],
    extra: [[["🔄 Cómo se actualiza Zenit Play", "g:zupd:0"]], [["😕 Sigue sin verse", "pr:o"]]],
    back: "pr:p",
  },
  // Teles Samsung y LG: Zenit Play se abre desde Media Station X (gratis, en la tienda de la tele).
  msx: {
    steps: [
      ["samsung-1-instalar", "⬇ <b>Instalar Zenit Play en una tele Samsung o LG</b>\n📡 <i>App de <b>IPTV</b>: solo funciona con una cuenta de IPTV.</i>\n\nSe abre desde una app gratis que se llama <b>Media Station X</b>. Se prepara <b>una sola vez</b>, en unos minutos. Las fotos son de una Samsung; en LG los pasos son los mismos.\n\n<b>1.</b> En la tienda de apps de la tele (en LG se llama <b>LG Content Store</b>) busca <b>Media Station X</b>, pulsa <b>Instalar</b> y luego <b>Abrir</b>."],
      ["samsung-2-settings", "<b>2.</b> En el menú de la izquierda entra en <b>Settings</b> (son los ajustes; están en inglés)."],
      ["samsung-3-validate-links", "<b>3.</b> Baja hasta <b>Validate Links</b> y pulsa <b>OK</b> en el mando."],
      ["samsung-4-no", "<b>4.</b> Elige <b>No</b>. Así no te preguntará cada vez que la abras."],
      ["samsung-5-setup", "<b>5.</b> Sube al primer cuadro, <b>Start Parameter</b>, ábrelo y pulsa <b>Setup</b>."],
      ["samsung-6-direccion", "<b>6.</b> Escribe <b>verzenit.com</b>, sin espacios y sin nada más, y pulsa el <b>✓</b> de abajo a la derecha."],
      ["samsung-7-yes", "<b>7.</b> Tiene que poner <b>Zenit Play</b>. Pulsa <b>Yes</b>."],
      ["zenit-login", "<b>8.</b> Se abre Zenit Play. Pon tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas) y pulsa <b>Entrar</b>. ¡Listo! 🎉\n\n📺 <b>Los demás días</b> abre <b>Media Station X</b> y Zenit Play sale sola, con tu cuenta ya puesta. No hay que actualizar nada: siempre tienes la última versión."],
    ],
    extra: [[["💬 Cambiar el audio o poner subtítulos", "msx:s"]], [["😕 No me funciona", "msx:p"]], [["📖 Guía de Zenit Play", AYUDA_GUIA]]],
    back: "ap:i:sl",
  },
  // iPhone y iPad: Zenit Play es una web que se añade a la pantalla de inicio desde Safari.
  iph: {
    steps: [
      ["iphone-1-direccion", [[["🌐 Abrir iphone.verzenit.com", AYUDA_IPHONE]]], "⬇ <b>Instalar Zenit Play en un iPhone o iPad</b>\n📡 <i>App de <b>IPTV</b>: solo funciona con una cuenta de IPTV.</i>\n\nNo está en el App Store: se añade desde <b>Safari</b>, en un minuto. Hace falta <b>iOS 17.1</b> o posterior.\n\n<b>1.</b> Abre <b>Safari</b> y escribe en la barra <b>iphone.verzenit.com</b>. Si pulsas el botón de aquí y no se abre en Safari, cópialo allí.\n\nNo pongas todavía tu usuario. Si la barra dice «No seguro», puedes seguir: esta página va por http, no por https."],
      ["iphone-2-compartir", "<b>2.</b> Pulsa las <b>tres rayitas</b> que hay a la izquierda de la barra y luego <b>Compartir</b>.\n\n(En otros iPhone son tres puntos <b>•••</b>, o se ve directamente el botón de compartir: un cuadrado con una flecha hacia arriba.)"],
      ["iphone-3-ver-mas", "<b>3.</b> Pulsa <b>Ver más</b>, baja un poco y pulsa <b>Añadir a pantalla de inicio</b>."],
      ["iphone-4-anadir", "<b>4.</b> Deja <b>Abrir como app web</b> en verde y pulsa <b>Añadir</b>, arriba a la derecha."],
      ["iphone-5-icono", "<b>5.</b> Ya tienes <b>Zenit Play</b> con tus otras apps. Ábrela <b>siempre desde ese icono</b>: ocupa toda la pantalla y se acuerda de ti."],
      ["zenit-login", "<b>6.</b> Pon tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas) y pulsa <b>Entrar</b>. ¡Listo! 🎉\n\nNo hay que actualizar nada: al abrirla tienes la última versión."],
    ],
    extra: [[["😕 No me funciona", "iph:p"]], [["📖 Guía de Zenit Play", AYUDA_GUIA]]],
    back: "ap:i:ap",
  },
  zupd: {
    steps: [
      ["zenit-actualizar", "🔄 <b>Actualizar Zenit Play en la tele o el TV Box</b>\n<i>En teles Samsung y LG y en el iPhone no hace falta: se actualiza sola.</i>\n\nCuando hay versión nueva, la app te lo dice al abrirla. Si quieres mirarlo tú: menú de la izquierda → <b>Mi cuenta</b> → <b>Buscar actualizaciones</b>.\n\nCuando te salga este aviso, pulsa <b>Actualizar ahora</b> (el botón amarillo), espera a que se descargue y, en el instalador, pulsa <b>Actualizar</b>.\n\nLa primera vez Android pide un permiso: mira el paso siguiente con <b>Siguiente ▶</b>."],
      ["zenit-permiso", "<b>Solo la primera vez</b>, sale esta pantalla de <b>«Instalar aplicaciones desconocidas»</b>:\n\n1. Baja hasta <b>Zenit Play</b> y pulsa OK para activarlo (pasa a <b>Autorizadas</b>).\n2. Vuelve atrás con el mando ↩.\n3. La actualización sigue sola. Si no se abre el instalador, pulsa otra vez <b>Actualizar ahora</b> (o <b>Mi cuenta → Buscar actualizaciones</b>).\n\nLas siguientes veces ya no te lo pide. 🎉"],
    ],
    extra: [[["📖 Guía de Zenit Play", AYUDA_GUIA]]],
    back: "m",
  },
};
const guideFor = (id) => (id.startsWith("d-") ? dlGuide(...id.slice(2).split("-")) : GUIDES[id]);

// --- pantallas de texto ---
const installRow = (key) => [[`⬇ Cómo instalar ${DL_APPS[key].name} (IPTV)`, `dm:${key}`]];
// Cada cuenta es de IPTV o de P2PTV y solo funciona en sus apps: se marca en cada pantalla.
const IPTV_NOTE = "━━━━━━━━━━━━━━━\n📡 <b>ESTAS SON APPS DE IPTV</b>\nSolo funcionan con una cuenta de <b>IPTV</b> (la de Zenit Play, Ibérica o MaxPlayer).\nSi tu cuenta es de <b>P2PTV</b> (OTT P2PTV, NEWEDEN, EDT…), estas <b>no te van a funcionar</b>.\n━━━━━━━━━━━━━━━\n\n";
const IPTV_ONLY = "━━━━━━━━━━━━━━━\n📡 Aquí solo hay apps de <b>IPTV</b>. Si tu cuenta es de <b>P2PTV</b> (OTT P2PTV, NEWEDEN, EDT…), en este aparato <b>no funciona</b>: necesitas Fire TV Stick, TV Box o móvil Android.\n━━━━━━━━━━━━━━━\n\n";
const P2_NOTE = "━━━━━━━━━━━━━━━\n🧩 <b>ESTAS SON APPS DE P2PTV</b>\nSolo funcionan con una cuenta de <b>P2PTV</b>.\nSi tu cuenta es de <b>IPTV</b> (Zenit Play, Ibérica o MaxPlayer), estas <b>no te van a funcionar</b>.\n━━━━━━━━━━━━━━━\n\n";
const TWO_APPS = "━━━━━━━━━━━━━━━\n⚠️ <b>MUY IMPORTANTE: TEN SIEMPRE AL MENOS DOS APPS INSTALADAS</b>\nSi una falla o la estamos mejorando, entras por la otra y sigues viendo sin esperar.\nUsa la que más te guste: la ⭐ es solo nuestra recomendación.\n━━━━━━━━━━━━━━━\n\n";
const D_ZEN = "\n<i>Nuestra app más completa: perfiles, seguir viendo, favoritos, deportes de hoy (pulsas el partido y te lleva al canal)… y la seguimos mejorando con lo que nos pedís.</i>";
const D_ZEN_TV = "\n<i>Nuestra app más completa: perfiles, seguir viendo, favoritos, deportes de hoy (pulsas el partido y te lleva al canal)… En estas teles es nueva y la seguimos mejorando.</i>";
const D_ZEN_IPHONE = "\n<i>Nuestra app más completa: perfiles, seguir viendo, favoritos, deportes de hoy (pulsas el partido y te lleva al canal)… En el iPhone es nueva y todavía no tiene ventana flotante.</i>";
const D_IBE = "\n<i>Nuestra app sencilla: básica y muy fácil de usar.</i>";
const D_MAX = "\n<i>Muy estable y fácil de usar, y está en casi todos los aparatos (teles Samsung y LG, iPhone, Mac…). Ya incluida en tu servicio: no tienes que pagar nada.</i>";
const LEGEND = "<i>⭐ = la que te recomendamos · ✅ = también funciona</i>\n\n";
const SPACE = "💾 Deja siempre al menos <b>1 GB libre</b> en la tele o el aparato (TV Box, Fire TV Stick…): las apps van más fluidas.";

// Antes de los pasos de una app de Downloader se pregunta el aparato: el primer paso es ponerlo en modo desarrollador.
function askDevice(key) {
  const app = DL_APPS[key];
  return {
    text: `⬇ <b>Instalar ${app.name}</b>\n\n¿Dónde la vas a instalar?`,
    rows: [
      ...Object.entries(DEV_MODE).map(([d, m]) => [[m.btn, `g:d-${key}-${d}:0`]]),
      [["📱 Móvil o tablet Android", `g:d-${key}:0`]],
      [["⏭ Ya lo tengo en modo desarrollador", `g:d-${key}:0`]],
      [["⬅ Atrás", app.p2 ? "ap:p" : "in"], HOME_BTN],
    ],
  };
}

// Una app en el móvil o la tablet Android: se descarga directamente, sin Downloader (se llega desde «Enviar ayuda»).
async function phoneApp(env, key, origin) {
  const app = DL_APPS[key];
  if (app.p2 && !(await p2Apks(env)).includes(key)) return askDevice(key); // esa APK no está subida: con Downloader
  const url = key === "zen" ? `${origin}/tv` : key === "ibe" ? AYUDA_IBE_APK : `${origin}/descargar/${app.apk}`;
  return {
    text:
      `📱 <b>Instalar ${app.name} en tu móvil o tablet Android</b>\n${app.p2 ? "🧩 <i>App de <b>P2PTV</b>: solo funciona con una cuenta de P2PTV.</i>" : "📡 <i>App de <b>IPTV</b>: solo funciona con una cuenta de IPTV.</i>"}\n\n` +
      `<b>1.</b> Pulsa el botón <b>«📲 Descargar ${app.name}»</b> de aquí debajo: se descarga el archivo.\n\n` +
      "<b>2.</b> Abre la descarga y pulsa <b>Instalar</b>.\n\n" +
      "<b>3.</b> Si el móvil dice que no permite instalar apps de esta fuente, pulsa <b>Ajustes</b>, activa <b>Permitir de esta fuente</b> y vuelve atrás.\n\n" +
      "<b>4.</b> Si sale «App no segura», pulsa <b>Más detalles → Instalar de todas formas</b>.\n\n" +
      "<b>5.</b> Ábrela y entra con tu <b>usuario</b> y tu <b>contraseña</b> (respeta mayúsculas y minúsculas). ¡Listo! 🎉",
    rows: [
      [[`📲 Descargar ${app.name}`, url]],
      ...(key === "zen" ? [[["📖 Guía de Zenit Play", AYUDA_GUIA]]] : []),
      [[app.p2 ? "🧩 Ver todas las de P2PTV" : "📡 Ver todas las de IPTV", app.p2 ? "ap:p" : "ap:i:an"]],
      [HOME_BTN],
    ],
  };
}

async function screen(env, id, origin) {
  if (id.startsWith("an:") && Object.hasOwn(DL_APPS, id.slice(3))) return phoneApp(env, id.slice(3), origin);
  if (id.startsWith("dm:") && Object.hasOwn(DL_APPS, id.slice(3))) return askDevice(id.slice(3));
  switch (id) {
    case "m": {
      const n = (await getAvisos(env)).length;
      return {
        text: "👋 ¡Hola! Soy el asistente de <b>Digital TV Premium</b>.\n\nPulsa un botón 👇\n\n<i>También puedes escribirme tu duda con pocas palabras, por ejemplo «instalar en el Fire TV Stick» o «app para el móvil».</i>",
        rows: [
          [[n ? `🚨 Avisos ahora (${n})` : "✅ Avisos: todo funciona", "av"]],
          [["📲 Descargar o instalar la app", "in"]],
          [["🔄 ¿Te pide actualizar Zenit Play?", "g:zupd:0"]],
          [["😕 No me funciona o no se ve", "pr"]],
          [["⚽ ¿Dónde echan un partido?", "dep"]],
          [["🛒 ¿Qué aparato me compro?", "co"]],
          [["💡 Ideas para Zenit Play", "fb"]],
          [["📖 Guía de Zenit Play", AYUDA_GUIA]],
          [CONTACT_BTN],
        ],
      };
    }
    case "av": {
      const list = await getAvisos(env);
      const text = list.length
        ? `🚨 <b>Avisos ahora mismo</b>\n\n${list.map((a) => `• ${esc(a.text)}\n   <i>(desde el ${madridWhen(a.at)})</i>`).join("\n\n")}\n\nYa estamos al tanto y trabajando para solucionarlo lo antes posible. Gracias por la paciencia. 🙏\n\nSi necesitas cualquier otra cosa, escríbenos sin problema.`
        : "✅ <b>Ahora mismo no hay ninguna incidencia</b>: todo funciona con normalidad.\n\nSi a ti no te va, mira «😕 No me funciona o no se ve».";
      return { text, rows: [[["😕 No me funciona o no se ve", "pr"]], ...(list.length ? [[CONTACT_BTN]] : []), [["🔄 Actualizar", "av"], HOME_BTN]] };
    }
    case "pr":
      return {
        text: "😕 <b>¿Qué te pasa?</b>",
        rows: [
          [["📺 Se corta, va a saltos o no se ve nada", "pr:c"]],
          [["🎬 Una película o serie no se ve", "pr:p"]],
          [["🔑 No me deja entrar", "pr:e"]],
          [["📥 No se instala (Error de análisis)", "pr:i"]],
          [["📺 Zenit Play en tele Samsung o LG", "msx:p"]],
          [["🍎 Zenit Play en iPhone o iPad", "iph:p"]],
          [["🔄 Actualizar Zenit Play", "g:zupd:0"]],
          [["💬 Es otra cosa: hablar con nosotros", AYUDA_CONTACTO]],
          [["🚨 Ver avisos", "av"], HOME_BTN],
        ],
      };
    case "pr:c":
      return {
        text:
          "📺 <b>Se corta, va a saltos o no se ve nada</b>\n\n" +
          "Casi siempre es porque la tele, el aparato o el router llevan mucho tiempo encendidos y se quedan «atascados». Haz esto:\n\n" +
          "💾 <b>1. Deja espacio libre</b>\nTen al menos <b>1 GB libre</b> en la tele o el aparato (TV Box, Fire TV Stick…) (borra apps que no uses).\n\n" +
          "🔌 <b>2. Reinicia desde el enchufe</b>\n• Desenchufa la tele o el aparato (TV Box, Fire TV Stick…) <b>y también el router</b>.\n• Espera <b>2 minutos</b> con los dos desenchufados.\n• Vuelve a enchufarlos y espera a que vuelva Internet.\n\n" +
          "⚠️ Apagar con el mando <b>no vale</b>: hay que quitarlos de la corriente.\n\n" +
          "📲 <b>3. Prueba otra app</b>\nSi tienes otra de nuestras apps, entra por ella.\n\n" +
          "✅ Con esto se arregla el 90-95 % de estos problemas.\n\n¿Sigue igual? Mira si hay un aviso y, si no, escríbenos y lo revisamos juntos.",
        rows: [[["🚨 Ver avisos", "av"]], [CONTACT_BTN], [["⬅ Atrás", "pr"], HOME_BTN]],
      };
    case "pr:p":
      return {
        text: "🎬 <b>¿En qué app no se ve la película o serie?</b>",
        rows: [[["Ibérica", "g:vlc:0"], ["⭐ Zenit Play", "g:zvlc:0"]], [["Otra app", "pr:o"]], [["⬅ Atrás", "pr"], HOME_BTN]],
      };
    case "pr:o":
      return {
        text:
          "🎬 <b>Sigue sin verse</b>\n\n" +
          "1. Prueba la misma película o serie en <b>otra de nuestras apps</b> (Zenit Play o Ibérica con VLC abren casi todo).\n" +
          "2. Reinicia la tele o el aparato (TV Box, Fire TV Stick…) <b>desde el enchufe</b> (2 minutos desenchufado).\n\n" +
          "Si aun así no va, escríbenos y dinos <b>qué película o serie</b> es y en qué app: puede que esté mal subida y la cambiamos.",
        rows: [[CONTACT_BTN], [["⬅ Atrás", "pr:p"], HOME_BTN]],
      };
    case "pr:i":
      return {
        text:
          "📥 <b>No se instala: «Error de análisis» o «problema al analizar el paquete»</b>\n\n" +
          "Casi siempre es porque el aparato es <b>antiguo</b> y su sistema ya no puede con las apps nuevas. Míralo así:\n\n" +
          "🔥 <b>Fire TV Stick</b>: Configuración → <b>Mi Fire TV</b> → <b>Acerca de</b> → mira la <b>Versión de software</b>.\n" +
          "📦 <b>TV Box o tele Android</b>: Ajustes → Información (o Preferencias del dispositivo → Información) → mira la <b>Versión de Android</b>.\n\n" +
          "❌ <b>Si pone Fire OS 5</b> (por ejemplo el Fire TV Stick de 2.ª generación) <b>o Android 7.0 o menos</b>: Zenit Play e Ibérica <b>no funcionan</b> en ese aparato y Amazon ya no lo actualiza. Ahí usa <b>MaxPlayer</b>, que sí va. Si quieres tener todas las apps, te recomendamos un aparato más nuevo (botón de abajo).\n\n" +
          "✅ <b>Si pone Fire OS 6, 7 u 8, o Android 7.1 o más</b>: la descarga se quedó a medias. En Downloader ve a <b>Archivos</b>, borra el archivo, vuelve a poner el código y descárgalo otra vez.\n\n" +
          "¿Sigue sin instalarse? Escríbenos con una foto de la pantalla de <b>Acerca de</b>.",
        rows: [[["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]], [["🛒 ¿Qué aparato me compro?", "co"]], [CONTACT_BTN], [["⬅ Atrás", "pr"], HOME_BTN]],
      };
    case "pr:e":
      return {
        text:
          "🔑 <b>No me deja entrar</b>\n\n" +
          "1. Escribe el usuario y la contraseña <b>exactamente</b> como te los dimos: las mayúsculas y minúsculas cuentan, y sin espacios al final.\n" +
          "2. Mira que tu app sigue valiendo: la <b>antigua Ibérica Support (la del logo negro) ya no funciona</b>. Mira «📲 Descargar o instalar la app».\n" +
          "3. Reinicia la tele o el aparato (TV Box, Fire TV Stick…) desde el enchufe y prueba otra vez.\n\n" +
          "Si sigue sin dejarte, escríbenos (puede que tu suscripción haya caducado).",
        rows: [[["📲 Ver qué app instalar", "in"]], [CONTACT_BTN], [["⬅ Atrás", "pr"], HOME_BTN]],
      };
    case "in":
    case "ap":
    case "ap:i":
      return {
        text:
          "📲 <b>¿Dónde quieres ver la tele?</b>\n\nPulsa tu aparato y te digo qué app instalar y cómo, paso a paso.\n\n" +
          "<i>📦 ¿Qué es un TV Box? La cajita o el «pincho» que se enchufa a la tele por HDMI y lleva su propio mando, como el <b>Xiaomi TV Box</b>, el <b>Xiaomi TV Stick</b> o el <b>Chromecast con Google TV</b>.</i>",
        rows: [
          [["🔥 Fire TV Stick de Amazon", "dv:tv"]],
          [["📦 TV Box: Xiaomi, Chromecast, Mi Box…", "dv:tv"]],
          [["📺 Tele con Google TV (Sony, TCL, Philips…)", "dv:tv"]],
          [["📱 Móvil o tablet Android", "dv:an"]],
          [["🍎 iPhone o iPad", "ap:i:ap"]],
          [["📺 Tele Samsung o LG", "ap:i:sl"]],
          [["💻 Ordenador Mac o Windows", "ap:i:pc"]],
          [["🔄 Ya la tengo: actualizar Zenit Play", "g:zupd:0"]],
          [["🔤 Ya sé qué app quiero", "in:a"]],
          [HOME_BTN],
        ],
      };
    case "dv:tv":
    case "dv:an": {
      const tv = id === "dv:tv";
      return {
        text:
          (tv ? "🔥 <b>Fire TV Stick, TV Box (Xiaomi, Chromecast…) o tele con Google TV</b>" : "📱 <b>Móvil o tablet Android</b>") +
          "\n\n¿Tu cuenta es de <b>IPTV</b> o de <b>P2PTV</b>?\n<i>Son servicios distintos y cada uno tiene sus apps: las de uno no funcionan con la cuenta del otro.</i>\n\n" +
          "📡 <b>IPTV</b>: te dimos de alta en <b>Zenit Play</b>, <b>Ibérica</b> o <b>MaxPlayer</b>.\n" +
          "🧩 <b>P2PTV</b>: te dimos de alta en <b>OTT P2PTV</b>, <b>NEWEDEN</b> o <b>EDT</b>.",
        rows: [
          [["📡 IPTV (Zenit Play, Ibérica, MaxPlayer)", tv ? "ap:i:tv" : "ap:i:an"]],
          [["🧩 P2PTV (OTT P2PTV, NEWEDEN, EDT)", "ap:p"]],
          [["🤷 No sé qué servicio tengo: preguntar", AYUDA_CONTACTO]],
          [["⬅ Atrás", "in"], HOME_BTN],
        ],
      };
    }
    case "ap:i:tv":
      return {
        text:
          "🔥 <b>Fire TV, Android TV, Google TV o TV Box · IPTV</b>\n\n" + IPTV_NOTE.replace(/\n━+\n\n$/, "\n\n") + TWO_APPS.replace(/^━+\n/, "") + LEGEND +
          "⭐ <b>Zenit Play</b> · Downloader <code>8260968</code>" + D_ZEN + "\n\n" +
          "✅ <b>Ibérica</b> · Downloader <code>8910420</code>" + D_IBE + "\n\n" +
          "✅ <b>MaxPlayer</b> · en la tienda de apps" + D_MAX + "\n\n" +
          "━━━━━━━━━━━━━━━\n🔥 <b>¿Fire TV Stick antiguo?</b> En los de 2.ª generación o anteriores (Fire OS 5) solo funciona <b>MaxPlayer</b>: Zenit Play e Ibérica dan «Error de análisis» al instalar.\n━━━━━━━━━━━━━━━\n\n" + SPACE,
        rows: [installRow("zen"), installRow("ibe"), [["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]], [["📥 No se instala (Error de análisis)", "pr:i"]], [["🛒 ¿Qué aparato me compro?", "co"]], [["⬅ Atrás", "in"], HOME_BTN]],
      };
    case "ap:i:sl":
      return {
        text:
          "📺 <b>Tele Samsung o LG</b>\n\n" + IPTV_ONLY.replace(/\n━+\n\n$/, "\n\n") + TWO_APPS.replace(/^━+\n/, "") + LEGEND +
          "⭐ <b>MaxPlayer</b> · búscala en la tienda de apps de la tele" + D_MAX + "\n\n" +
          "✅ <b>Zenit Play</b> · se abre desde <b>Media Station X</b>, una app gratis de la tienda de la tele" + D_ZEN_TV + "\n\n" +
          "💡 Para tener <b>Ibérica</b> y <b>P2PTV</b>, conecta a la tele un <b>TV Box</b> (te decimos cuál en el botón de abajo).\n\n" + SPACE,
        rows: [
          [["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]],
          [["⬇ Cómo instalar Zenit Play (IPTV)", "g:msx:0"]],
          [["💬 Audio y subtítulos en Zenit Play", "msx:s"]],
          [["😕 No me funciona Zenit Play", "msx:p"]],
          [["🛒 ¿Qué TV Box me compro?", "co"]],
          [["⬅ Atrás", "in"], HOME_BTN],
        ],
      };
    case "msx:s":
      return {
        text:
          "💬 <b>Audio y subtítulos de Zenit Play en una tele Samsung o LG</b>\n\n" +
          "🔊 <b>Cambiar el audio</b>\nMientras ves la película o el capítulo, pulsa <b>🔊 Audio</b> y elige el idioma.\n\n" +
          "💬 <b>Poner subtítulos</b>\n1. Pulsa <b>💬 Subtítulos</b>.\n2. En Samsung, pulsa <b>Ver con subtítulos</b>: en unos segundos sigue por donde ibas, en otro reproductor.\n3. Ahí, el <b>primer botón</b> cambia los subtítulos y el <b>segundo</b>, el audio.\n4. Para volver a Zenit Play, pulsa <b>Atrás</b> en el mando.\n\n" +
          "<i>Solo salen los idiomas que trae cada película o serie.</i>",
        rows: [[["⬇ Cómo instalar Zenit Play (IPTV)", "g:msx:0"]], [["⬅ Atrás", "ap:i:sl"], HOME_BTN]],
      };
    case "msx:p":
      return {
        text:
          "😕 <b>Zenit Play no me funciona en mi tele Samsung o LG</b>\n\n" +
          "🔗 <b>Sale «Link Validation»</b>\nPulsa <b>Continue</b> y entras igual. Para que no vuelva a salir, pon <b>Validate Links</b> en <b>No</b> (pasos 2 a 4 de la instalación).\n\n" +
          "🚪 <b>Se abre Media Station X, pero no Zenit Play</b>\nMira que en <b>Settings → Start Parameter</b> la dirección esté bien, letra por letra: <b>verzenit.com</b> (pasos 5 a 7).\n\n" +
          "♻ <b>Antes iba y ahora no sale</b>\nSi has borrado Media Station X o has restablecido la tele, hay que repetir los pasos.\n\n" +
          "⏸ <b>Se corta o se queda parado</b>\nDesenchufa la tele y el router <b>2 minutos</b> y vuelve a probar.\n\n" +
          "📲 Mientras tanto puedes entrar por <b>MaxPlayer</b>. Si sigue igual, escríbenos con una foto de la pantalla.",
        rows: [[["⬇ Ver los pasos de la instalación", "g:msx:0"]], [["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]], [CONTACT_BTN], [["⬅ Atrás", "ap:i:sl"], HOME_BTN]],
      };
    case "ap:i:an":
      return {
        text:
          "📱 <b>Móvil o tablet Android · IPTV</b>\n\n" + IPTV_NOTE.replace(/\n━+\n\n$/, "\n\n") + TWO_APPS.replace(/^━+\n/, "") + LEGEND +
          "⭐ <b>Zenit Play</b> · se descarga directamente (botón de abajo)" + D_ZEN + "\n\n✅ <b>Ibérica</b> · se descarga directamente (botón de abajo)" + D_IBE + "\n\n✅ <b>MaxPlayer</b> · en Google Play" + D_MAX + "\n\n" +
          "📲 <b>Cómo instalar Zenit Play o Ibérica en el móvil</b>\n" +
          "1. Pulsa su botón de abajo: se descarga el archivo.\n" +
          "2. Abre la descarga y pulsa <b>Instalar</b>.\n" +
          "3. Si el móvil dice que no permite instalar apps de esta fuente, pulsa <b>Ajustes</b>, activa <b>Permitir de esta fuente</b> y vuelve atrás.\n" +
          "4. Si sale «App no segura», pulsa <b>Más detalles → Instalar de todas formas</b>.\n" +
          "5. Ábrela y entra con tu usuario y contraseña.",
        rows: [
          [["📲 Descargar Zenit Play (IPTV)", `${origin}/tv`]],
          [["📲 Descargar Ibérica (IPTV)", AYUDA_IBE_APK]],
          [["🤖 MaxPlayer en Google Play (IPTV)", AYUDA_PLAY_MAX]],
          [["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]],
          [["⬅ Atrás", "in"], HOME_BTN],
        ],
      };
    case "ap:i:ap":
      return {
        text:
          "🍎 <b>iPhone, iPad o Apple TV</b>\n\n" + IPTV_ONLY.replace(/\n━+\n\n$/, "\n\n") + TWO_APPS.replace(/^━+\n/, "") + LEGEND +
          "⭐ <b>MaxPlayer</b> · en el App Store" + D_MAX + "\n\n" +
          "✅ <b>Zenit Play</b> · se añade a la pantalla de inicio desde <b>Safari</b>" + D_ZEN_IPHONE + "\n\n" +
          "📺 En <b>Apple TV</b> solo está MaxPlayer.",
        rows: [
          [["🍎 MaxPlayer en el App Store", AYUDA_APPLE_MAX]],
          [["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]],
          [["⬇ Cómo instalar Zenit Play (IPTV)", "g:iph:0"]],
          [["😕 No me funciona Zenit Play", "iph:p"]],
          [["⬅ Atrás", "in"], HOME_BTN],
        ],
      };
    case "iph:p":
      return {
        text:
          "😕 <b>Zenit Play no me funciona en el iPhone o iPad</b>\n\n" +
          "📱 <b>Mira qué iOS tienes</b>\nHace falta <b>iOS 17.1</b> o posterior (Ajustes → General → Información). Con uno más antiguo, usa <b>MaxPlayer</b>.\n\n" +
          "➕ <b>No sale «Añadir a pantalla de inicio»</b>\nÁbrela en <b>Safari</b>, no desde Telegram ni WhatsApp, y en la lista de compartir pulsa <b>Ver más</b>.\n\n" +
          "⏸ <b>No carga o se queda parada</b>\nCierra la app del todo y ábrela otra vez desde su icono.\n\n" +
          "♻ <b>Si sigue igual</b>\nBorra el icono y añádela de nuevo. Tus favoritos y lo que tenías a medias vuelven solos al entrar.\n\n" +
          "📲 Mientras tanto puedes entrar por <b>MaxPlayer</b>. Si no se arregla, escríbenos con una captura.",
        rows: [[["⬇ Ver los pasos de la instalación", "g:iph:0"]], [["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]], [CONTACT_BTN], [["⬅ Atrás", "ap:i:ap"], HOME_BTN]],
      };
    case "ap:i:pc":
      return {
        text:
          "💻 <b>Mac o Windows</b>\n\n" + IPTV_ONLY + TWO_APPS + LEGEND + "⭐ <b>Zenit Play</b> · con su instalador (botón de abajo)" + D_ZEN + "\n\n✅ <b>MaxPlayer</b> · en el App Store del Mac o en la tienda de Windows" + D_MAX,
        rows: [[["⬇ Instalar Zenit Play en el ordenador", "zpc"]], [["⬇ Cómo instalar MaxPlayer (IPTV)", "g:max:0"]], [["⬅ Atrás", "in"], HOME_BTN]],
      };
    case "zpc":
      return {
        text:
          "💻 <b>Zenit Play en Mac o Windows</b>\n\nBaja el instalador que te toque, ábrelo y, al abrir la app, pon tu usuario y tu contraseña y pulsa <b>Entrar</b>.\n\n" +
          "🍎 ¿Qué Mac tengo? En la manzana de arriba a la izquierda → <b>Acerca de este Mac</b>: si pone «Chip Apple M…», es Apple; si pone «Procesador Intel», es Intel.",
        rows: [
          [["🍎 Mac con chip Apple (M1, M2…)", `${origin}/descargar/Zenit-Play-arm64.dmg`]],
          [["🍎 Mac con Intel", `${origin}/descargar/Zenit-Play-x64.dmg`]],
          [["🪟 Windows", `${origin}/descargar/Zenit-Play-Windows-x64-setup.exe`]],
          [["📖 Guía de Zenit Play", AYUDA_GUIA]],
          [["⬅ Atrás", "ap:i:pc"], HOME_BTN],
        ],
      };
    case "ap:p": {
      const apks = await p2Apks(env);
      const c = (k) => `<code>${DL_APPS[k].code}</code>`;
      return {
        text:
          "🧩 <b>Apps de P2PTV</b>\nPara Fire TV, Android TV, Google TV, TV Box y Android. Se instalan con <b>Downloader</b> y su código.\n\n" + P2_NOTE +
          "Va mejor con <b>una app para la tele en directo</b> y <b>otra para pelis y series</b>. Instala primero una y luego la otra.\n\n" + "━━━━━━━━━━━━━━━\n⚠️ <b>MUY IMPORTANTE: TEN SIEMPRE AL MENOS DOS DE TELE Y DOS DE PELIS</b>\nSi estamos actualizando una, usas la otra y sigues viendo.\nUsa las que más te gusten: la ⭐ es solo nuestra recomendación.\n━━━━━━━━━━━━━━━\n\n" + LEGEND +
          `📺 <b>Tele en directo</b>\n⭐ <b>OTT P2PTV</b> · ${c("ott")} · <b>la principal</b> (en español y sin logo en pantalla)\n✅ NEWEDEN · ${c("nwd")} · la secundaria\n✅ P2P V8 · ${c("p2p")} · otra opción (sin logo en pantalla)\n\n` +
          `🎬 <b>Pelis y series</b>\n⭐ <b>NEWEDEN VOD</b> · ${c("nvd")} · <b>la principal</b>\n✅ EDT VOD · ${c("edt")} · la secundaria\n\n` +
          "🔑 El <b>mismo usuario y contraseña</b> sirven para todas." +
          (apks.length
            ? "\n\n📲 <b>¿En el móvil o la tablet Android?</b> No hace falta Downloader: pulsa «📲» en la app que quieras, abre la descarga y pulsa <b>Instalar</b>. Si el móvil pide permiso, activa <b>Permitir de esta fuente</b>; si sale «App no segura», <b>Más detalles → Instalar de todas formas</b>."
            : ""),
        rows: [
          [["⬇ OTT P2PTV", "dm:ott"], ["⬇ NEWEDEN", "dm:nwd"], ["⬇ P2P V8", "dm:p2p"]],
          [["⬇ NEWEDEN VOD", "dm:nvd"], ["⬇ EDT VOD", "dm:edt"]],
          ...apks.map((k) => [[`📲 ${DL_APPS[k].name} (P2PTV, descarga directa)`, `${origin}/descargar/${DL_APPS[k].apk}`]]),
          [["⬅ Atrás", "in"], HOME_BTN],
        ],
      };
    }
    case "fb":
      return {
        text:
          "💡 <b>Ideas o mejoras para Zenit Play</b>\n\n" +
          "Zenit Play es nuestra app y la vamos mejorando constantemente con lo que nos pedís. 🙌\n\n¿Qué nos quieres contar?\n\n" +
          "<i>Si ahora mismo no puedes ver algo, mejor ve a «😕 No me funciona o no se ve».</i>",
        rows: [
          [["💡 Una idea: me gustaría que tuviera…", "fb:zen"]],
          [["🔧 Algo que arreglar o mejorar", "fb:zfa"]],
          [["😕 No me funciona o no se ve", "pr"], HOME_BTN],
        ],
      };
    case "dep":
      return {
        text:
          "⚽ <b>¿Dónde echan un partido?</b>\n\n" +
          "📅 <b>Canal Agenda Deportiva</b>\nCada día publicamos ahí <b>todos los partidos y eventos del día</b> (fútbol, baloncesto, F1, motos, tenis…) con la <b>hora</b> y el <b>canal</b> donde los echan. Únete y lo tendrás siempre a mano.\n\n" +
          "🏆 <b>En Zenit Play es todavía más fácil</b>\nAbre el menú de la izquierda y entra en <b>«Deportes hoy»</b>: salen los partidos de hoy y, al pulsar uno, <b>se abre directamente el canal</b>. Sin buscar nada.\n" +
          "⭐ Con <b>«Mis equipos»</b> puedes marcar tus equipos y la app te avisa antes de que empiecen.\n\n" +
          "🤔 ¿No encuentras el partido o el canal no va? Escríbenos y te ayudamos.",
        rows: [
          [["📅 Abrir la Agenda Deportiva", CLIENT_AGENDA]],
          [["⬇ Instalar Zenit Play (IPTV)", "dm:zen"]],
          [CONTACT_BTN],
          [HOME_BTN],
        ],
      };
    case "co":
      return {
        text:
          "🛒 <b>¿Qué aparato me compro?</b>\n\n" +
          "Si tu tele es <b>Samsung, LG</b> o cualquier otra <b>sin Android TV / Google TV</b>, te recomendamos un <b>TV Box</b>:\n" +
          "• Funcionan <b>todas nuestras apps</b>, de IPTV y de P2PTV.\n• Va más fluido que las apps de la tele.\n• Es más fácil instalar y actualizar las apps.\n\n" +
          "🏆 <b>El que recomendamos: Xiaomi TV Box S (3.ª generación)</b>\nLo hemos probado con nuestros servicios y va muy bien. Lo tienes en MediaMarkt, FNAC, otras tiendas de electrónica y en AliExpress (suele tener buenas ofertas).\n\n" +
          "⚠️ <b>Ojo con los Fire TV Stick nuevos de Amazon</b>\nNo compres el <b>Fire TV Stick 4K Select</b> ni el <b>Fire TV Stick HD (modelo 2026)</b>: llevan un sistema nuevo (Vega OS) que <b>no deja instalar</b> apps con Downloader ni APK, así que muchas de nuestras apps no funcionan ahí.\n" +
          "Si ya tienes un Fire TV Stick antiguo y te va bien, no hace falta cambiarlo.\n\n" +
          "☑ <b>No es obligatorio</b> comprar nada: si te funciona bien en la tele, sigue así. Si tienes dudas antes de comprarlo o para configurarlo, escríbenos.",
        rows: [[CONTACT_BTN], [["📲 Descargar o instalar la app", "in"]], [HOME_BTN]],
      };
    case "in:a":
      return {
        text: "⬇ <b>¿Qué app quieres instalar?</b>\n\nOjo: cada cuenta solo funciona en sus apps.\n📡 <b>Cuenta de IPTV</b>: Zenit Play, Ibérica, MaxPlayer\n🧩 <b>Cuenta de P2PTV</b>: OTT P2PTV, NEWEDEN, P2P V8, NEWEDEN VOD, EDT VOD",
        rows: [
          [["📡 IPTV: ⭐ Zenit Play", "dm:zen"]],
          [["📡 IPTV: Ibérica", "dm:ibe"], ["📡 IPTV: MaxPlayer", "g:max:0"]],
          [["📡 IPTV: Zenit Play en tele Samsung o LG", "g:msx:0"]],
          [["📡 IPTV: Zenit Play en iPhone o iPad", "g:iph:0"]],
          [["📡 IPTV: Zenit Play en Mac o Windows", "zpc"]],
          [["🧩 Apps de P2PTV", "ap:p"]],
          [["📱 No sé cuál me sirve", "in"], HOME_BTN],
        ],
      };
  }
  return null;
}

const FB_APPS = { zen: "💡 Idea para Zenit Play", zfa: "🔧 Arreglar en Zenit Play", ibe: "🐞 Fallo en Ibérica", max: "🐞 Fallo en MaxPlayer", p2p: "🐞 Fallo en P2PTV", otr: "💬 Otra cosa" };
const FB_MAX = 5; // mensajes por persona cada 24 h

// Sugerencias y fallos: el cliente elige la app y escribe; te llega al bot de altas con «↩ Responder».
async function feedbackStart(env, chat, app) {
  await notePut(env, `ayuda:fb:${chat}`, app, 900);
  return {
    text: app === "zen"
      ? "💡 <b>Ideas para Zenit Play</b>\n\nZenit Play la hacemos con lo que nos vais pidiendo y la mejoramos constantemente. ¿Qué te gustaría que tuviera o que funcionara de otra forma?\n\n✍️ Escríbelo aquí abajo y envíalo. Lo leemos todo. 🙌"
      : `<b>${esc(FB_APPS[app] || "Mensaje")}</b>\n\n✍️ Escribe aquí abajo qué te pasa y envíalo. Cuanto más detalle, mejor: qué aparato usas, qué estabas viendo y qué hace.\n📸 También puedes mandar una <b>captura o foto</b> de la pantalla con el texto.`,
    rows: [[["✖️ Cancelar", "fbx"]]],
  };
}
async function feedbackReceive(env, chat, msg) {
  const app = await noteGet(env, `ayuda:fb:${chat}`);
  if (!app) return false;
  const admins = String(env.BOT_CHAT_ID || "").split(/[\s,]+/).filter(Boolean);
  const done = (text, ok) => ht(env, "sendMessage", { chat_id: chat, text, parse_mode: "HTML", reply_markup: hkb(ok ? [[HOME_BTN]] : [[CONTACT_BTN], [HOME_BTN]]) });
  if (!env.BOT_TOKEN || !admins.length) {
    await noteDel(env, `ayuda:fb:${chat}`);
    await done("Ahora mismo no puedo pasar tu mensaje. Escríbenos directamente, por favor:");
    return true;
  }
  const text = String(msg.text || msg.caption || "").trim();
  const photo = msg.photo?.at(-1)?.file_id;
  if (!text && !photo) {
    await ht(env, "sendMessage", { chat_id: chat, text: "✍️ Escribe tu mensaje (o manda una foto) y envíalo.", reply_markup: hkb([[["✖️ Cancelar", "fbx"]]]) });
    return true;
  }
  const nKey = `ayuda:fbn:${chat}`;
  const n = Number(await noteGet(env, nKey)) || 0;
  if (n >= FB_MAX) {
    await noteDel(env, `ayuda:fb:${chat}`);
    await done("Ya nos has mandado varios mensajes hoy. ¡Gracias! Si es urgente, escríbenos directamente.");
    return true;
  }
  const from = msg.from || {};
  const who = [from.first_name, from.last_name].filter(Boolean).join(" ") || "Sin nombre";
  const head =
    `<b>${esc(FB_APPS[app] || app)}</b>\n` +
    `👤 <a href="tg://user?id=${from.id || chat}">${esc(who)}</a>${from.username ? ` (@${esc(from.username)})` : ""}\n\n`;
  const body = esc(text).slice(0, 3000);
  const reply = kb([[["↩ Responder", `rsp:${chat}`]]]);
  let sent = false;
  for (const admin of admins) {
    let r;
    if (photo) {
      // La foto está en el bot de ayuda: se baja y se sube con el bot de altas.
      const f = await ht(env, "getFile", { file_id: photo });
      const img = f.ok ? await fetch(`https://api.telegram.org/file/bot${env.AYUDA_TOKEN}/${f.result.file_path}`) : null;
      if (img?.ok) {
        const form = new FormData();
        form.set("chat_id", admin);
        form.set("caption", (head + body).slice(0, 1024));
        form.set("parse_mode", "HTML");
        form.set("reply_markup", JSON.stringify(reply));
        form.set("photo", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "foto.jpg");
        r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, { method: "POST", body: form }).then((x) => x.json()).catch(() => ({}));
      }
    }
    if (!r?.ok) r = await tg(env, "sendMessage", { chat_id: admin, text: head + (body || "📸 (mandó una foto que no se ha podido pasar)"), parse_mode: "HTML", reply_markup: reply });
    sent = sent || !!r?.ok;
  }
  await noteDel(env, `ayuda:fb:${chat}`);
  if (!sent) {
    await done("No he podido pasar tu mensaje. Escríbenos directamente, por favor:");
    return true;
  }
  await notePut(env, nKey, n + 1, 86400);
  await done("✅ <b>¡Gracias!</b> Ya lo tenemos. Lo revisamos y, si hace falta, te contestamos por aquí. 🙌", true);
  return true;
}

async function ayudaText(env, chat, cur, s) {
  const body = { chat_id: chat, text: s.text, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: hkb(s.rows) };
  if (cur && !cur.photo) {
    const r = await ht(env, "editMessageText", { ...body, message_id: cur.id });
    if (r.ok || /not modified/.test(r.description || "")) return;
  } else if (cur) await ht(env, "deleteMessage", { chat_id: chat, message_id: cur.id });
  return ht(env, "sendMessage", body);
}

// Enseña una pantalla de texto o un paso de guía en el mensaje del botón pulsado (o en uno nuevo).
// Un mensaje de texto no puede pasar a foto (ni al revés): en ese caso se borra y se manda otro.
async function ayudaShow(env, chat, cur, data, origin) {
  // (cur y data pueden cambiar abajo al volver al menú)
  const g = /^g:([\w-]+):(\d+)$/.exec(data);
  if (g) {
    const guide = guideFor(g[1]);
    if (!guide) return ayudaShow(env, chat, cur, "m", origin);
    const i = Math.min(Number(g[2]), guide.steps.length - 1);
    const st = guide.steps[i];
    const [img, own, caption] = st.length === 3 ? st : [st[0], [], st[1]];
    const last = i === guide.steps.length - 1;
    const nav = [];
    if (i > 0) nav.push(["◀ Anterior", `g:${g[1]}:${i - 1}`]);
    if (!last) nav.push([`Siguiente ▶  (${i + 1}/${guide.steps.length})`, `g:${g[1]}:${i + 1}`]);
    const rows = [...(img ? [...own, nav] : [nav, ...own]), ...(last ? guide.extra : []), [["⬅ Volver", guide.back], HOME_BTN]];
    if (!img) return ayudaText(env, chat, cur, { text: caption, rows });
    const photo = `${origin}/ayuda/${img}.jpg`;
    if (cur?.photo) {
      const r = await ht(env, "editMessageMedia", {
        chat_id: chat, message_id: cur.id, media: { type: "photo", media: photo, caption, parse_mode: "HTML" }, reply_markup: hkb(rows),
      });
      if (r.ok || /not modified/.test(r.description || "")) return;
    } else if (cur) await ht(env, "deleteMessage", { chat_id: chat, message_id: cur.id });
    return ht(env, "sendPhoto", { chat_id: chat, photo, caption, parse_mode: "HTML", reply_markup: hkb(rows) });
  }
  if (data === "vid") {
    const cached = await env.USERS.get("ayuda:fid:maxvideo");
    const body = { chat_id: chat, caption: "🎬 Así funciona <b>MaxPlayer</b>", parse_mode: "HTML", supports_streaming: true, reply_markup: hkb([[HOME_BTN]]) };
    let r = await ht(env, "sendVideo", { ...body, video: cached || `${origin}/ayuda/maxplayer.mp4` });
    if (!r.ok && cached) r = await ht(env, "sendVideo", { ...body, video: `${origin}/ayuda/maxplayer.mp4` });
    const fid = r.result?.video?.file_id;
    if (fid && fid !== cached) await env.USERS.put("ayuda:fid:maxvideo", fid).catch(() => {});
    return;
  }
  if ((data === "m" || data === "fbx") && cur) {
    if (data === "fbx") await noteDel(env, `ayuda:fb:${chat}`);
    await clearChat((m, b) => ht(env, m, b), chat, cur.id);
    cur = null;
    data = "m";
  }
  let s;
  if (/^fb:\w+$/.test(data) && FB_APPS[data.slice(3)]) s = await feedbackStart(env, chat, data.slice(3));
  else if (data === "fbx") {
    await noteDel(env, `ayuda:fb:${chat}`);
    s = await screen(env, "m", origin);
  } else s = (await screen(env, data, origin)) || (await screen(env, "m", origin));
  return ayudaText(env, chat, cur, s);
}

const AYUDA_COMMANDS = [
  ["menu", "Menú principal"], ["instalar", "Descargar o instalar la app"], ["problema", "No me funciona o no se ve"],
  ["avisos", "¿Hay alguna incidencia?"],
];
const AYUDA_CMD = { "/start": "m", "/menu": "m", "/avisos": "av", "/problema": "pr", "/apps": "in", "/instalar": "in" };

// Mucha gente escribe en vez de pulsar: con unas palabras clave se le lleva a la pantalla que busca.
// El orden importa: primero si algo falla (aunque nombre el aparato), luego el aparato más
// concreto (un «móvil Samsung» es móvil, no tele) y al final lo general («instalar», «app»).
const AYUDA_GUESS = [
  [/desarrollador/, "in:a"],
  [/analisis|analizar|paquete|no se (me )?instala|no (me )?(deja|puedo) instalar|no se puede instalar/, "pr:i"],
  [/contrasena|usuario|no me deja entrar|no puedo entrar|clave/, "pr:e"],
  [/no (me )?(va|funciona|carga|abre)|se (me )?corta|no se (ve|oye)|pantalla negra|error|falla|saltos|congela|cuelga|se para/, "pr"],
  [/iphone|ipad|\bios\b|apple ?tv/, "ap:i:ap"],
  [/movil|telefono|tablet|celular/, "dv:an"],
  [/fire|amazon|tv ?box|android ?tv|google ?tv|xiaomi|chromecast|mi box/, "dv:tv"],
  [/media ?station|verzenit/, "g:msx:0"],
  [/samsung|\blg\b|smart ?tv|televisi|\btele\b/, "ap:i:sl"],
  [/ordenador|\bpc\b|portatil|windows|\bmac\b|macbook|imac/, "ap:i:pc"],
  [/actualiz/, "g:zupd:0"],
  [/partido|futbol|champions|liga|f1|formula|motogp|agenda|deporte/, "dep"],
  [/instal|descarg|bajar|baj[oa] la|app|aplicacion|downloader|codigo/, "in"],
  [/comprar|compro|que aparato|que box/, "co"],
  [/aviso|incidencia|caido|caida/, "av"],
];
function ayudaGuess(text) {
  const t = String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const hit = AYUDA_GUESS.find(([re]) => re.test(t));
  if (!hit) return null;
  if (hit[1] === "pr" && /pelicula|serie|peli\b|pelis/.test(t)) return "pr:p";
  // «tele» a secas puede ser Samsung/LG o Android TV: mejor preguntar el aparato.
  if (hit[1] === "ap:i:sl" && !/samsung|\blg\b/.test(t)) return "in";
  return hit[1];
}

async function handleAyuda(request, env, url, ctx) {
  if (!env.AYUDA_TOKEN || !env.BOT_SECRET) return json({ error: "Faltan los secretos AYUDA_TOKEN y BOT_SECRET" }, 503);
  if (url.pathname === "/api/ayuda/setup") {
    if (!safeEqual(url.searchParams.get("secret") || "", env.BOT_SECRET)) return json({ error: "No autorizado" }, 403);
    const hook = await ht(env, "setWebhook", {
      url: `${url.origin}/api/ayuda`, secret_token: env.BOT_SECRET,
      allowed_updates: ["message", "callback_query"], drop_pending_updates: true,
    });
    await ht(env, "setMyCommands", { commands: AYUDA_COMMANDS.map(([command, description]) => ({ command, description })) });
    await ht(env, "setMyDescription", { description: "Ayuda de Digital TV Premium: qué app usar en cada aparato, cómo instalarla, qué hacer si algo falla y avisos de incidencias. Pulsa Iniciar 👇" });
    await ht(env, "setMyShortDescription", { short_description: "Ayuda e incidencias de Digital TV Premium" });
    return json({ webhook: hook.ok ? "activado" : hook.description });
  }
  if (request.method !== "POST") return json({ error: "No encontrado" }, 404);
  if (!safeEqual(request.headers.get("x-telegram-bot-api-secret-token") || "", env.BOT_SECRET)) return json({ error: "No autorizado" }, 403);
  const u = await readJson(request);
  const chatObj = u.message?.chat ?? u.callback_query?.message?.chat;
  if (!chatObj || chatObj.type !== "private") return json({ ok: true });
  const chat = chatObj.id;
  const work = async () => {
    try {
      if (u.callback_query) {
        const m = u.callback_query.message;
        await ht(env, "answerCallbackQuery", { callback_query_id: u.callback_query.id });
        await ayudaShow(env, chat, { id: m.message_id, photo: !!(m.photo || m.video) }, String(u.callback_query.data || "m"), url.origin);
      } else if (u.message) {
        const cmd = String(u.message.text || "").trim().split(/[\s@]/)[0].toLowerCase();
        // Viene de «🔗 Enviar ayuda» (enlace o palabras escritas): va directo a esa pantalla, sin borrar lo que ya tenía.
        const slug = helpSlug(u.message.text);
        if (slug && slug !== "menu") {
          await noteDel(env, `ayuda:fb:${chat}`);
          return void (await ayudaShow(env, chat, null, HELP[slug].to, url.origin));
        }
        const target = slug ? "m" : AYUDA_CMD[cmd]; // el menú borra lo anterior, venga de «/menu», de «menú» o de un enlace
        if (!target && (await feedbackReceive(env, chat, u.message))) return;
        if (target === "m") await clearChat((m, b) => ht(env, m, b), chat, u.message.message_id);
        if (!target && (u.message.voice || u.message.audio || u.message.video_note)) {
          await ht(env, "sendMessage", {
            chat_id: chat, parse_mode: "HTML",
            text: "🎙 No puedo escuchar audios: soy un asistente con botones. Busca tu duda en el menú y, si no está, pulsa <b>💬 Hablar con Digital TV Premium</b> y mándanos el audio allí.",
          });
        } else if (!target && (cmd || u.message.photo) && !cmd.startsWith("/")) {
          const guess = ayudaGuess(u.message.text || u.message.caption);
          await ht(env, "sendMessage", {
            chat_id: chat, parse_mode: "HTML",
            text: guess
              ? "👇 Creo que buscas esto. Si no es, pulsa <b>🏠 Menú</b> o <b>💬 Hablar con Digital TV Premium</b>."
              : "🤖 No te he entendido: soy un asistente con botones. Pulsa el que buscas aquí abajo 👇\nSi no está, pulsa <b>💬 Hablar con Digital TV Premium</b> y te ayudamos.",
          });
          if (guess) return void (await ayudaShow(env, chat, null, guess, url.origin));
        }
        await ayudaShow(env, chat, null, target || "m", url.origin);
      }
    } catch (e) {
      console.warn("ayuda", e);
    }
  };
  if (ctx?.waitUntil) ctx.waitUntil(work()); else await work();
  return json({ ok: true });
}

// Las apps llaman desde otro origen: solo se abren sus rutas, no las del panel.
const PUBLIC_API = new Set(["/api/login", "/api/me", "/api/source", "/api/playlist", "/api/app-version", "/api/sync", "/api/account-info", "/api/agenda", "/api/agenda/teams", "/api/notices", "/api/clock", "/api/watching"]);
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};

// ---------- descargas de las apps (bucket R2 «DESCARGAS») ----------
// Dirección fija para Downloader y para «Actualizar ahora»: /descargar/<archivo>.
// Lo que haya dentro del bucket cambia sin que cambie el enlace. /tv = el .apk de Zenit Play.
const SHORT = { "/tv": "Zenit-Play-Android.apk", "/apk": "Zenit-Play-Android.apk" };
const TYPES = {
  apk: "application/vnd.android.package-archive",
  dmg: "application/x-apple-diskimage",
  exe: "application/vnd.microsoft.portable-executable",
};

async function serveDownload(request, env, path) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
  if (SHORT[path.toLowerCase()]) path = "/descargar/" + SHORT[path.toLowerCase()];
  let key;
  try {
    key = decodeURIComponent(path.slice("/descargar/".length));
  } catch {
    key = "";
  }
  const text = (msg, status) => new Response(msg, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (!key || key.includes("..") || key.startsWith("/")) return text("Archivo no encontrado", 404);
  if (!env.DESCARGAS) return text("Las descargas aún no están configuradas en el panel.", 503);

  const range = request.headers.get("range");
  const obj = request.method === "HEAD"
    ? await env.DESCARGAS.head(key)
    : await env.DESCARGAS.get(key, range ? { range: request.headers } : undefined);
  if (!obj) return text("Archivo no encontrado", 404);

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  const ext = key.split(".").pop().toLowerCase();
  if (TYPES[ext]) headers.set("content-type", TYPES[ext]);
  headers.set("etag", obj.httpEtag);
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", "no-cache"); // siempre la última versión
  headers.set("content-disposition", `attachment; filename="${key.split("/").pop().replace(/"/g, "")}"`);
  headers.set("access-control-allow-origin", "*");

  if (request.method === "HEAD") {
    headers.set("content-length", String(obj.size));
    return new Response(null, { headers });
  }
  if (range && obj.range) {
    const r = obj.range;
    const start = "suffix" in r ? obj.size - r.suffix : (r.offset ?? 0);
    const end = "suffix" in r ? obj.size - 1 : (r.length != null ? start + r.length - 1 : obj.size - 1);
    headers.set("content-range", `bytes ${start}-${end}/${obj.size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set("content-length", String(obj.size));
  return new Response(obj.body, { headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const low = url.pathname.toLowerCase();
    if (low.startsWith("/descargar/") || SHORT[low]) {
      try {
        return await serveDownload(request, env, url.pathname);
      } catch (e) {
        return new Response("No se pudo descargar: " + (e.message || "error"), { status: 500 });
      }
    }
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (url.pathname === "/api/ayuda" || url.pathname === "/api/ayuda/setup") {
      try {
        return await handleAyuda(request, env, url, ctx);
      } catch (e) {
        return json({ error: errorText(e) }, 500);
      }
    }
    if (url.pathname === "/api/telegram" || url.pathname === "/api/telegram/setup") {
      try {
        return await handleBot(request, env, url, ctx);
      } catch (e) {
        return json({ error: errorText(e) }, 500);
      }
    }
    const cors = PUBLIC_API.has(url.pathname);
    if (request.method === "OPTIONS") return new Response(null, { status: cors ? 204 : 403, headers: cors ? CORS : {} });
    let res;
    try {
      res = await handleApi(request, env, url, ctx);
    } catch (e) {
      res = json({ error: errorText(e) }, 500);
    }
    if (!cors) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    return out;
  },
};
