#!/usr/bin/env node
/**
 * Zenit Play: después de compilar, sube las apps (sustituyendo las anteriores,
 * así el enlace y el código de Downloader no cambian) y pone la versión nueva
 * en el panel para que las apps avisen.
 *
 * Dónde se suben: al bucket R2 de Cloudflare si están los secretos R2_…
 * (el enlace es el del panel: <panel>/descargar/<archivo>); si no, a Dropbox.
 *
 * Uso (lo lanza GitHub Actions): node zenit/publish.mjs <carpeta con las apps>
 *
 * Secretos (Settings → Secrets and variables → Actions → Secrets):
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY  (R2 → Manage API tokens)
 *   o bien DROPBOX_APP_KEY, DROPBOX_APP_SECRET, DROPBOX_REFRESH_TOKEN
 *   ZENIT_PANEL_PASSWORD  (la contraseña del panel /admin)
 * Variables opcionales (… → Variables):
 *   R2_BUCKET             nombre del bucket (por defecto zenit-descargas)
 *   DROPBOX_FOLDER        carpeta en Dropbox (por defecto "/Zenit Play")
 *   DROPBOX_ANDROID_NAME  nombre del .apk en Dropbox (por defecto Zenit-Play-Android.apk)
 *   ZENIT_PANEL_URL       por defecto https://zenit-play-app.pages.dev
 */
import { readdirSync, readFileSync, writeFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2] || 'salida';
const env = process.env;
const build = Number(env.ZENIT_BUILD || env.GITHUB_RUN_NUMBER || 0);
const folder = (env.DROPBOX_FOLDER || '/Zenit Play').replace(/\/+$/, '');
const panel = (env.ZENIT_PANEL_URL || 'https://zenit-play-app.pages.dev').replace(/\/+$/, '');

const FILES = {
    'Zenit-Play-Android.apk': { platform: 'android', name: env.DROPBOX_ANDROID_NAME || 'Zenit-Play-Android.apk' },
    'Zenit-Play-arm64.dmg': { platform: 'mac', name: 'Zenit-Play-arm64.dmg' },
    'Zenit-Play-x64.dmg': { platform: 'macx64', name: 'Zenit-Play-x64.dmg' },
    'Zenit-Play-Windows-x64-setup.exe': { platform: 'windows', name: 'Zenit-Play-Windows-x64-setup.exe' },
};

// Solo para pruebas: otras direcciones de la API de Dropbox.
const API = env.DROPBOX_API_BASE || 'https://api.dropboxapi.com';
const CONTENT = env.DROPBOX_CONTENT_BASE || 'https://content.dropboxapi.com';

const notice = (m) => console.log(`::notice::${m}`);
const fail = (m) => {
    console.log(`::error::${m}`);
    process.exit(1);
};

const useR2 = !!(env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY);
if (!useR2 && (!env.DROPBOX_REFRESH_TOKEN || !env.DROPBOX_APP_KEY || !env.DROPBOX_APP_SECRET)) {
    notice('Sin secretos de R2 ni de Dropbox: no se publica nada.');
    process.exit(0);
}
if (!build) fail('Falta el número de compilación.');

async function dropboxToken() {
    const res = await fetch(`${API}/oauth2/token`, {
        method: 'POST',
        headers: {
            authorization: 'Basic ' + Buffer.from(`${env.DROPBOX_APP_KEY}:${env.DROPBOX_APP_SECRET}`).toString('base64'),
            'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: env.DROPBOX_REFRESH_TOKEN }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) fail(`Dropbox no acepta las claves (${data.error_description || data.error || res.status}).`);
    return data.access_token;
}

/** Cabecera Dropbox-API-Arg: JSON con los caracteres no ASCII escapados. */
const apiArg = (o) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

async function rpc(token, path, body) {
    const res = await fetch(`${API}/2/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
    });
    const text = await res.text();
    let data = {};
    try {
        data = JSON.parse(text);
    } catch {
        data = { error_summary: text };
    }
    return { ok: res.ok, data };
}

async function content(token, path, arg, bytes) {
    for (let attempt = 1; ; attempt++) {
        const res = await fetch(`${CONTENT}/2/${path}`, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/octet-stream',
                'dropbox-api-arg': apiArg(arg),
            },
            body: bytes,
        });
        const text = await res.text();
        if (res.ok) return text ? JSON.parse(text) : {};
        if (attempt >= 3 || res.status < 500) fail(`Dropbox rechazó la subida: ${text.slice(0, 200)}`);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
}

// ---------------------------------------------------------------- Cloudflare R2 (API S3)

const R2_BUCKET = env.R2_BUCKET || 'zenit-descargas';
const R2_HOST = env.R2_ENDPOINT_HOST || `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
const sha256hex = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

/** Sube un archivo con PUT firmado (AWS Signature V4, región «auto»). */
async function r2Put(file, name, contentType) {
    const body = readFileSync(file);
    const path = `/${R2_BUCKET}/${name.split('/').map(encodeURIComponent).join('/')}`;
    for (let attempt = 1; ; attempt++) {
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
        const day = stamp.slice(0, 8);
        const headers = {
            'content-type': contentType,
            host: R2_HOST,
            'x-amz-content-sha256': 'UNSIGNED-PAYLOAD',
            'x-amz-date': stamp,
        };
        const names = Object.keys(headers).sort();
        const canonical = ['PUT', path, '', ...names.map((h) => `${h}:${headers[h]}`), '', names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
        const scope = `${day}/auto/s3/aws4_request`;
        const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256hex(canonical)].join('\n');
        let key = hmac(`AWS4${env.R2_SECRET_ACCESS_KEY}`, day);
        for (const part of ['auto', 's3', 'aws4_request']) key = hmac(key, part);
        const signature = createHmac('sha256', key).update(toSign).digest('hex');
        const auth = `AWS4-HMAC-SHA256 Credential=${env.R2_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
        const { host, ...sent } = headers;
        // Una conexión cortada (EPIPE, «fetch failed») también se reintenta.
        const res = await fetch(`https://${R2_HOST}${path}`, { method: 'PUT', headers: { ...sent, authorization: auth }, body }).catch(
            (error) => {
                if (attempt >= 4) throw error;
                console.log(`Conexión cortada subiendo ${name} (${error?.cause?.code ?? error?.message}); reintento ${attempt}`);
                return null;
            }
        );
        if (!res) {
            await new Promise((r) => setTimeout(r, 5000 * attempt));
            continue;
        }
        if (res.ok) return;
        const text = await res.text().catch(() => '');
        if (attempt >= 3 || res.status < 500) fail(`R2 rechazó la subida (${res.status}): ${text.slice(0, 200)}`);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
}

const TYPES = { apk: 'application/vnd.android.package-archive', dmg: 'application/x-apple-diskimage', exe: 'application/vnd.microsoft.portable-executable' };

// ---------------------------------------------------------------- Dropbox

const CHUNK = 64 * 1024 * 1024;

async function upload(token, file, target) {
    const size = statSync(file).size;
    const fd = openSync(file, 'r');
    try {
        const read = (offset) => {
            const len = Math.min(CHUNK, size - offset);
            const buf = Buffer.alloc(len);
            readSync(fd, buf, 0, len, offset);
            return buf;
        };
        const commit = { path: target, mode: 'overwrite', autorename: false, mute: true };
        if (size <= CHUNK) return content(token, 'files/upload', commit, read(0));
        const start = await content(token, 'files/upload_session/start', { close: false }, read(0));
        let offset = CHUNK;
        while (size - offset > CHUNK) {
            await content(token, 'files/upload_session/append_v2', { cursor: { session_id: start.session_id, offset }, close: false }, read(offset));
            offset += CHUNK;
        }
        return content(token, 'files/upload_session/finish', { cursor: { session_id: start.session_id, offset }, commit }, read(offset));
    } finally {
        closeSync(fd);
    }
}

/** Enlace público del archivo (el mismo de siempre si ya existía), en descarga directa. */
async function sharedLink(token, path) {
    const listed = await rpc(token, 'sharing/list_shared_links', { path, direct_only: true });
    let url = listed.ok ? listed.data.links?.[0]?.url : undefined;
    if (!url) {
        const made = await rpc(token, 'sharing/create_shared_link_with_settings', {
            path,
            settings: { requested_visibility: 'public', audience: 'public', access: 'viewer' },
        });
        url = made.ok ? made.data.url : made.data.error?.shared_link_already_exists?.metadata?.url;
        if (!url) fail(`No se pudo crear el enlace: ${made.data.error_summary || ''}`);
    }
    const u = new URL(url);
    u.searchParams.set('dl', '1');
    return u.toString();
}

async function panelRequest(path, token, body) {
    const res = await fetch(`${panel}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) fail(`El panel respondió: ${data.error || res.status}`);
    return data;
}

/**
 * Novedades de esta compilación para una plataforma: las líneas «- …» de
 * «## Próxima versión» en zenit/NOVEDADES.md («[tele]» solo Android,
 * «[ordenador]» solo Mac y Windows).
 */
function releaseNotes(platform) {
    let text = '';
    try {
        text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'NOVEDADES.md'), 'utf8');
    } catch {
        return '';
    }
    const section = /^##\s*Próxima versión\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(text)?.[1] ?? '';
    const lines = [];
    for (const raw of section.split('\n')) {
        const m = /^\s*-\s+(?:\[(tele|ordenador)\]\s*)?(.+?)\s*$/.exec(raw);
        if (!m) continue;
        if (m[1] === 'tele' && platform !== 'android') continue;
        if (m[1] === 'ordenador' && platform === 'android') continue;
        lines.push(m[2]);
    }
    return lines.join('\n').slice(0, 1000);
}

// Teles Samsung y LG: `publish.mjs --teles <carpeta>` sube la web a teles/ en R2 (la sirve teles/worker.js).
// No toca las apps ni el panel. La página va la última: así nunca apunta a algo que aún no está subido.
if (process.argv[2] === '--teles') {
    if (!useR2) fail('Las teles Samsung y LG necesitan los secretos R2_….');
    const web = process.argv[3];
    const kinds = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png' };
    const files = readdirSync(web, { recursive: true })
        .map((f) => String(f).replace(/\\/g, '/'))
        .filter((f) => kinds[f.split('.').pop()])
        .sort((a, b) => Number(a === 'index.html') - Number(b === 'index.html'));
    if (!files.includes('index.html')) fail('No está compilada la interfaz de las teles.');
    // Samsung: su reproductor (AVPlay) solo lo puede dar la propia tele, con esta dirección especial.
    // Escrito al cargar la página, porque pedido después puede no hacer caso (zenit-webtv-video.ts).
    const page = join(web, 'index.html');
    writeFileSync(
        page,
        readFileSync(page, 'utf8')
            .replace(/<title>.*?<\/title>/, '<title>Zenit Play</title>')
            .replace(
                '</title>',
                `</title>\n        <script>if(/Tizen/.test(navigator.userAgent))document.write('<script src="$WEBAPIS/webapis/webapis.js"><\\/script>')</script>`
            )
    );
    for (const file of files) await r2Put(join(web, file), `teles/${file}`, kinds[file.split('.').pop()]);
    // zenit/msx (y no teles/): GitHub aquí solo baja zenit/. El puente con el reproductor de Media Station X (subtítulos en Samsung).
    await r2Put(fileURLToPath(new URL('msx/puente.html', import.meta.url)), 'teles/msx/puente.html', 'text/html');
    notice(`Publicada la compilación ${build} para teles Samsung y LG.`);
    process.exit(0);
}

// iPhone: `publish.mjs --iphone <carpeta>` sube la web a iphone/ en R2 (la sirve iphone/worker.js). No toca las apps ni el panel.
if (process.argv[2] === '--iphone') {
    if (!useR2) fail('La app del iPhone necesita los secretos R2_….');
    const web = process.argv[3];
    const kinds = {
        html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', webmanifest: 'application/manifest+json',
        svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
    };
    const files = readdirSync(web, { recursive: true })
        .map((f) => String(f).replace(/\\/g, '/'))
        // Por http no hay service worker: sus ficheros sobran.
        .filter((f) => kinds[f.split('.').pop()] && !/^(ngsw|safety-worker|worker-basic)/.test(f));
    if (!files.includes('index.html')) fail('No está compilada la interfaz del iPhone.');
    const send = (file) => r2Put(join(web, file), `iphone/${file}`, kinds[file.split('.').pop()]);
    const rest = files.filter((f) => f !== 'index.html');
    for (let i = 0; i < rest.length; i += 8) await Promise.all(rest.slice(i, i + 8).map(send));
    // El lector de MKV (iphone/src/zenit-mkv.ts), la página de descargar y la de prueba.
    for (const [file, kind] of [['zenit-mkv.js', kinds.js], ['bajar.html', kinds.html], ['prueba.html', kinds.html]])
        await r2Put(fileURLToPath(new URL(`iphone/${file}`, import.meta.url)), `iphone/${file}`, kind);
    // La página va la última: así nunca apunta a algo que aún no está subido.
    await send('index.html');
    notice(`Publicada la compilación ${build} para iPhone.`);
    process.exit(0);
}

const found = readdirSync(dir).filter((f) => FILES[f]);
if (!found.length) {
    notice('No hay apps que publicar.');
    process.exit(0);
}

const token = useR2 ? '' : await dropboxToken();
const where = useR2 ? 'Cloudflare R2' : 'Dropbox';
const published = {};
for (const file of found) {
    const { platform, name } = FILES[file];
    const mb = (statSync(join(dir, file)).size / 1e6).toFixed(0);
    console.log(`Subiendo ${file} (${mb} MB) a ${where}`); // sin ruta ni enlace: los registros son públicos
    if (useR2) {
        // En R2 va siempre con su nombre de siempre: el panel lo sirve en /descargar/<nombre>.
        await r2Put(join(dir, file), file, TYPES[file.split('.').pop()] || 'application/octet-stream');
        published[platform] = `${panel}/descargar/${encodeURIComponent(file)}`;
    } else {
        const target = `${folder}/${name}`;
        await upload(token, join(dir, file), target);
        published[platform] = await sharedLink(token, target);
    }
}

if (!env.ZENIT_PANEL_PASSWORD) {
    notice(`Sin ZENIT_PANEL_PASSWORD: subido a ${where}, pero pon la versión en el panel a mano.`);
    process.exit(0);
}
const { token: admin } = await panelRequest('/api/admin/login', null, { password: env.ZENIT_PANEL_PASSWORD });
// Cada app se publica en cuanto termina; dos a la vez podrían pisarse al
// guardar, así que se comprueba y, si falta lo nuestro, se repite.
for (let attempt = 1; ; attempt++) {
    const versions = await panelRequest('/api/admin/app-version', admin);
    for (const [platform, url] of Object.entries(published)) {
        if ((versions[platform]?.build ?? 0) > build) continue; // ya hay una más nueva
        const notes = releaseNotes(platform);
        const before = versions[platform] || {};
        // Historial corto: así quien se salta versiones ve todo lo nuevo.
        const changes = (Array.isArray(before.changes) ? before.changes : []).filter((c) => c.build !== build);
        if (notes) changes.unshift({ build, notes });
        versions[platform] = {
            ...before,
            build,
            url,
            ...(notes ? { notes } : {}),
            changes: changes.slice(0, 10),
        };
    }
    await panelRequest('/api/admin/app-version', admin, versions);
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 2500));
    const check = await panelRequest('/api/admin/app-version', admin);
    const missing = Object.keys(published).filter((p) => (check[p]?.build ?? 0) < build);
    if (!missing.length) break;
    if (attempt >= 5) fail(`No se ha podido guardar en el panel: ${missing.join(', ')}`);
}
notice(`Publicada la compilación ${build} (${Object.keys(published).join(', ')}): las apps avisarán al abrirse.`);
