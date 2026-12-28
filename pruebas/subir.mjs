#!/usr/bin/env node
/**
 * Sube la versión de pruebas a R2, siempre dentro de `pruebas/`. No avisa a ningún panel ni toca lo publicado.
 *
 *   node pruebas/subir.mjs --iphone <dist/apps/web>
 *   node pruebas/subir.mjs --android <app.apk>
 *   node pruebas/subir.mjs --comprobar <carpeta ya compilada>
 */
import { createHash, createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APK, CARPETA, PANEL } from './ajustes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const [mode, source] = process.argv.slice(2);
const env = process.env;
const KINDS = {
    html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', webmanifest: 'application/manifest+json',
    svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
};
const kind = (file) => KINDS[file.split('.').pop()];
const list = (dir) => readdirSync(dir, { recursive: true }).map((f) => String(f).replace(/\\/g, '/'));

/** Lo compilado tiene que llevar el panel de pruebas y no el de los clientes. */
function check(dir) {
    let own = false;
    for (const file of list(dir).filter((f) => /\.(js|html|json)$/.test(f))) {
        const text = readFileSync(join(dir, file), 'utf8');
        if (text.includes('zenit-play-app.pages.dev')) throw new Error(`${file} apunta al panel de los clientes`);
        own ||= text.includes(PANEL);
    }
    if (!own) throw new Error(`No encuentro ${PANEL} en lo compilado`);
    console.log('Comprobado: solo usa el panel de pruebas');
}

const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
async function put(name, body, type) {
    const key = CARPETA + name;
    if (!key.startsWith('pruebas/') || key.includes('..')) throw new Error(`Fuera de la carpeta de pruebas: ${key}`);
    const host = env.R2_ENDPOINT_HOST || `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
    const path = `/${env.R2_BUCKET || 'zenit-descargas'}/${key.split('/').map(encodeURIComponent).join('/')}`;
    for (let attempt = 1; ; attempt++) {
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
        const day = stamp.slice(0, 8);
        const headers = { 'content-type': type, host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD', 'x-amz-date': stamp };
        const names = Object.keys(headers).sort();
        const canonical = ['PUT', path, '', ...names.map((h) => `${h}:${headers[h]}`), '', names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
        const scope = `${day}/auto/s3/aws4_request`;
        const toSign = ['AWS4-HMAC-SHA256', stamp, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
        const secret = ['auto', 's3', 'aws4_request'].reduce(hmac, hmac(`AWS4${env.R2_SECRET_ACCESS_KEY}`, day));
        const signature = createHmac('sha256', secret).update(toSign).digest('hex');
        const authorization = `AWS4-HMAC-SHA256 Credential=${env.R2_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
        const { host: _, ...sent } = headers;
        const url = `${env.R2_ENDPOINT_HOST ? 'http' : 'https'}://${host}${path}`;
        const res = await fetch(url, { method: 'PUT', headers: { ...sent, authorization }, body }).catch(() => null);
        if (res?.ok) return;
        if (attempt >= 4 || (res && res.status < 500)) throw new Error(`R2 rechazó la subida (${res?.status ?? 'sin conexión'})`);
        await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
}

if (mode === '--comprobar') {
    check(source);
} else {
    if (!env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) throw new Error('Faltan los secretos R2_…');
    if (mode === '--android') {
        await put(APK, readFileSync(source), 'application/vnd.android.package-archive');
    } else if (mode === '--iphone') {
        check(source);
        const files = list(source).filter((f) => kind(f) && !/^(ngsw|safety-worker|worker-basic)/.test(f) && f !== 'index.html');
        const send = (file) => put(`iphone/${file}`, readFileSync(join(source, file)), kind(file));
        for (let i = 0; i < files.length; i += 8) await Promise.all(files.slice(i, i + 8).map(send));
        for (const file of ['zenit-mkv.js', 'bajar.html', 'prueba.html'])
            await put(`iphone/${file}`, readFileSync(join(HERE, '../zenit/iphone', file)), kind(file));
        await send('index.html'); // la última, para que nunca apunte a algo que falta
    } else throw new Error('Uso: --iphone, --android o --comprobar');
    console.log('::notice::Versión de pruebas subida.');
}
