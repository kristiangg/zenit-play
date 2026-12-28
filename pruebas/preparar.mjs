#!/usr/bin/env node
/**
 * Convierte en versión de pruebas una copia de IPTVnator a la que ya se le ha aplicado Zenit Play.
 *
 *   node pruebas/preparar.mjs <carpeta-de-iptvnator>
 *
 * Cambia panel, nombre, identificador, puerto y color. Si algo no se puede cambiar, se para: así no sale
 * una app de pruebas que hable con el panel de los clientes o se instale encima de la suya.
 */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APLICACION, NOMBRE, PANEL } from './ajustes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = resolve(process.argv[2] || '.');

function edit(file, rules) {
    const path = join(TARGET, file);
    let text = readFileSync(path, 'utf8');
    for (const [from, to] of rules) {
        if (!text.includes(from)) throw new Error(`${file}: no encuentro «${from}»`);
        text = text.replaceAll(from, to);
    }
    writeFileSync(path, text);
}

// Panel y puerto propios (con el de siempre, las dos apps abiertas a la vez en la tele se estorbarían).
edit('apps/web/src/family-config.ts', [
    ['https://zenit-play-app.pages.dev', PANEL],
    ["location.port === '43330'", "location.port === '43340'"],
    ["FAMILY_APP_NAME = 'Zenit Play'", `FAMILY_APP_NAME = '${NOMBRE}'`],
]);
const java = 'tv-shell/android/app/src/main/java/org/tvshell/iptvnator';
edit(`${java}/ShellApp.java`, [['{43330, 43331, 43332, 43333, 43334}', '{43340, 43341, 43342, 43343, 43344}']]);
edit(`${java}/Prefs.java`, [['prefs.getInt(KEY_SERVER_PORT, 43330)', 'prefs.getInt(KEY_SERVER_PORT, 43340)']]);

// iPhone: la dirección de pruebas es iphone-pruebas.… y no iphone.…
edit('apps/web/src/zenit-iphone.ts', [
    ['/^iphone\\./', '/^iphone-pruebas\\./'],
    ["'apple-mobile-web-app-title', 'Zenit Play'", `'apple-mobile-web-app-title', '${NOMBRE}'`],
]);
edit('apps/web/src/index.html', [['Zenit Play', NOMBRE]]);
edit('apps/web/src/manifest.webmanifest', [['Zenit Play', NOMBRE]]);

// Android: otra app, al lado de la normal.
edit('tv-shell/android/app/build.gradle', [["applicationId 'com.zenitplay.tv'", `applicationId '${APLICACION}'`]]);
edit('tv-shell/android/app/src/main/res/values/strings.xml', [
    ['<string name="app_name">Zenit Play</string>', `<string name="app_name">${NOMBRE}</string>`],
]);
edit('tv-shell/android/app/src/main/res/drawable/iptvnator_launcher_background.xml', [
    ['#2E1C6B', '#7A2E00'],
    ['#6D5DFC', '#F26B1D'],
]);
copyFileSync(join(HERE, 'android/banner.png'), join(TARGET, 'tv-shell/android/app/src/main/res/drawable/banner.png'));
console.log(`Versión de pruebas lista: ${NOMBRE} → ${PANEL}`);
