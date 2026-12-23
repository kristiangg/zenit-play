#!/usr/bin/env node
/**
 * Aplica Zenit Play sobre una copia limpia de IPTVnator.
 *
 *   node zenit/apply.mjs <carpeta-de-iptvnator>
 *
 * 1. Copia nuestras piezas (zenit/files): login, cifrado, sincronización, iconos…
 * 2. Aplica zenit.patch: los pocos cambios dentro del código de IPTVnator.
 * 3. Cambia textos y configuración con reglas (nombre, idioma, instalador…).
 *
 * Si algo no encaja con la versión de IPTVnator (porque han cambiado ese código),
 * se para con un mensaje claro en lugar de compilar una app a medias.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = resolve(process.argv[2] || '.');
const problems = [];

function fail(msg) {
    problems.push(msg);
    console.error(`✗ ${msg}`);
}

// ---------- 1. Piezas propias ----------
cpSync(join(HERE, 'files'), TARGET, { recursive: true, force: true });
console.log('✓ Piezas de Zenit Play copiadas');

// ---------- 2. Cambios en el código de IPTVnator ----------
const patch = join(HERE, 'zenit.patch');
const tryRun = (cmd, args) => {
    try {
        execFileSync(cmd, args, { cwd: TARGET, stdio: 'pipe' });
        return true;
    } catch (e) {
        return String(e.stderr || e.message);
    }
};
let applied = tryRun('git', ['apply', '--recount', '--whitespace=nowarn', '-C1', patch]);
if (applied !== true) {
    const viaPatch = tryRun('patch', ['-p1', '--forward', '--fuzz=3', '--no-backup-if-mismatch', '-i', patch]);
    if (viaPatch !== true) {
        fail(`El parche de código no encaja con esta versión de IPTVnator:\n${applied}\n${viaPatch}`);
    } else applied = true;
}
if (applied === true) console.log('✓ Cambios de código aplicados');

// ---------- 3. Reglas de texto ----------
function edit(file, rules) {
    const path = join(TARGET, file);
    if (!existsSync(path)) return fail(`No existe ${file}`);
    let text = readFileSync(path, 'utf8');
    for (const rule of rules) {
        const before = text;
        text = text.replace(rule.from, rule.to);
        if (text === before && !rule.optional) fail(`${file}: no encuentro «${rule.from}»`);
    }
    writeFileSync(path, text);
}

const NAME = 'Zenit Play';
const allIptvnator = { from: /IPTVnator/g, to: NAME };

edit('apps/web/src/assets/i18n/es.json', [
    allIptvnator,
    // «Seguir viendo» y ficha: mismo texto que en la tele.
    { from: /"RESTART": "Reiniciar"/, to: '"RESTART": "Desde el principio"' },
    // Mac y Windows: quitar la lista de la cuenta es cerrar sesión (zenit-no-source.ts).
    { from: /"REMOVE": "Quitar fuente"/, to: '"REMOVE": "Cerrar sesión"' },
    {
        from: /"MESSAGE": "¿Estás seguro de quitar esta fuente por completo\?"/,
        to: '"MESSAGE": "¿Cerrar sesión en este ordenador? Luego entras con tu usuario y contraseña."',
    },
]);
edit('apps/web/src/assets/i18n/en.json', [allIptvnator]);
edit('apps/web/src/manifest.webmanifest', [allIptvnator]);
edit('apps/web/src/index.html', [
    { from: /<title>[^<]*<\/title>/, to: `<title>${NAME}</title>` },
    { from: /aria-label="Loading IPTVnator"/, to: `aria-label="Cargando ${NAME}"`, optional: true },
    { from: /<span class="splash-mark">IPTVnator<\/span>/, to: `<span class="splash-mark">${NAME}</span>`, optional: true },
    { from: /\s*<meta\s+property="og:[^>]*?\/>/gs, to: '', optional: true },
]);
edit('libs/services/src/lib/settings-store.defaults.ts', [
    { from: /language: Language\.ENGLISH,/, to: 'language: Language.SPANISH,' },
]);
edit('tv-shell/android/app/src/main/res/values/strings.xml', [allIptvnator]);
edit('tv-shell/android/app/src/main/res/values-fr/strings.xml', [{ ...allIptvnator, optional: true }]);
edit('tv-shell/android/app/build.gradle', [
    { from: /applicationId '[^']+'/, to: "applicationId 'com.zenitplay.tv'" },
]);
// FFmpeg de la tele: IPTVnator solo trae el decodificador AC3. Muchas películas y
// series vienen con E-AC3 («DD+»), DTS o TrueHD y, en aparatos que no los traen
// de serie, se veían SIN SONIDO. Se añaden los de audio que entiende Media3.
edit('tv-shell/scripts/build-media3-ffmpeg.sh', [
    {
        from: /--enable-decoder=ac3(?=\r?\n)/,
        to:
            [
                'ac3', 'eac3', 'dca', 'truehd', 'mlp', 'aac', 'mp3', 'mp2', 'mp1',
                'flac', 'alac', 'opus', 'vorbis', 'pcm_mulaw', 'pcm_alaw',
            ].map((d) => `--enable-decoder=${d}`).join(' '),
    },
]);
edit('tv-shell/android/app/src/main/res/drawable/iptvnator_launcher_background.xml', [
    { from: /android:startColor="#[0-9A-Fa-f]+"/, to: 'android:startColor="#2E1C6B"' },
    { from: /android:endColor="#[0-9A-Fa-f]+"/, to: 'android:endColor="#6D5DFC"' },
]);
// Teles Samsung y LG: `globalThis` lo pone zenit-polyfills.ts, así que la comprobación
// de IPTVnator para teles antiguas no tiene que rechazarlo.
edit('apps/tv/build-check.mjs', [{ from: /\\bglobalThis\\b\|/, to: '' }]);
console.log('✓ Textos y nombre cambiados');

// ---------- 4. Instalador de escritorio (Mac y Windows) ----------
const ebPath = join(TARGET, 'electron-builder.json');
try {
    const eb = JSON.parse(readFileSync(ebPath, 'utf8'));
    eb.appId = 'com.zenitplay.app';
    eb.productName = NAME;
    delete eb.publish; // sin actualizaciones desde IPTVnator oficial
    eb.mac = {
        ...eb.mac,
        target: [{ target: 'dmg', arch: ['arm64', 'x64'] }],
        forceCodeSigning: false,
        notarize: false,
        identity: '-', // firma local (ad hoc), sin cuenta de Apple
    };
    eb.dmg = { ...(eb.dmg || {}), title: NAME, artifactName: 'Zenit-Play-${arch}.dmg' };
    writeFileSync(ebPath, JSON.stringify(eb, null, 4) + '\n');
    console.log('✓ Instalador configurado');
} catch (e) {
    fail(`electron-builder.json: ${e.message}`);
}

if (problems.length) {
    console.error(`\nZenit Play no encaja con esta versión de IPTVnator (${problems.length} problema(s)).`);
    console.error('Hay que adaptar la capa de Zenit Play (zenit/) a los cambios de IPTVnator.');
    process.exit(1);
}
console.log('\nZenit Play aplicado correctamente.');
