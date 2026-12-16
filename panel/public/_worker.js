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
  // Perfiles de la cuenta: "<id>~<perfil>" (en KV, si no hay D1).
  for (const k of await env.USERS.list({ prefix: `s2:${id}~` }).then((r) => r.keys).catch(() => []))
    await env.USERS.delete(k.name);
  const db = await d1(env).catch(() => null);
  if (db)
    await db.batch([
      db.prepare("DELETE FROM sync WHERE id = ? OR id LIKE ?").bind(id, `${id}~%`),
      db.prepare("DELETE FROM seen WHERE id = ?").bind(id),
    ]);
}

/** Solo un perfil (al borrarlo en la app). */
async function deleteProfileSync(env, docId) {
  await env.USERS.delete(`s2:${docId}`);
  const db = await d1(env).catch(() => null);
  if (db) await db.prepare("DELETE FROM sync WHERE id = ?").bind(docId).run();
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
      await env.USERS.put("agenda:last", JSON.stringify(data), { expirationTtl: 2 * 86400 });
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
const noticesFor = (list, id) =>
  list.filter((n) => (n.to === "all" || (Array.isArray(n.to) && n.to.includes(id))) && (!n.until || Date.parse(n.until) > Date.now()));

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
    const fails = parseInt((await env.USERS.get(failKey("user", ip))) || "0", 10);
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
    if (!(await putSeen(env, id, at, seen?.apps || data.apps || {}).catch(() => false))) {
      data.lastLogin = at;
      data.lastSeen = at;
      await putUser(env, id, data);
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
    const list = noticesFor(await getNotices(env), who.id).map(({ id, textEnc, at, until }) => ({ id, textEnc, at, until: until || null }));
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
    if (!password || !safeEqual(password, env.ADMIN_PASSWORD)) {
      await registerFail(env, "admin", ip);
      return json({ error: "Contraseña incorrecta" }, 401);
    }
    await clearFails(env, "admin", ip);
    return json({ token: await signToken(env, { role: "admin", exp: Date.now() + 12 * 3600e3 }) });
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
    const days = Math.min(60, Math.max(1, Math.floor(Number(b.days) || 7)));
    const notice = { id: crypto.randomUUID().slice(0, 12), textEnc: b.textEnc, to, at: now(), until: new Date(Date.now() + days * 864e5).toISOString() };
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
    }
    await env.USERS.put("appversion", JSON.stringify(clean));
    return json(clean);
  }
  if (path === "/api/admin/providers" && method === "GET") {
    // Cuántos usuarios tiene cada uno lo cuenta el panel con la lista de usuarios.
    const providers = (await listPrefix(env, "p2:")).map(([, p]) => p);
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
const PUBLIC_API = new Set(["/api/login", "/api/me", "/api/source", "/api/playlist", "/api/app-version", "/api/sync", "/api/account-info", "/api/agenda", "/api/agenda/teams", "/api/notices", "/api/clock"]);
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
    const cors = PUBLIC_API.has(url.pathname);
    if (request.method === "OPTIONS") return new Response(null, { status: cors ? 204 : 403, headers: cors ? CORS : {} });
    let res;
    try {
      res = await handleApi(request, env, url, ctx);
    } catch (e) {
      res = json({ error: e.message || "Error interno" }, 500);
    }
    if (!cors) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v);
    return out;
  },
};
