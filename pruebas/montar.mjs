#!/usr/bin/env node
/**
 * Crea en Cloudflare el panel de pruebas y la dirección de pruebas del iPhone. Se lanza en el Mac de Cristian:
 *
 *   node pruebas/montar.mjs
 *
 * Se puede repetir: lo que ya existe se aprovecha. No toca el panel de los clientes ni sus datos.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPHONE, PANEL, PROYECTO } from './ajustes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PANEL_DIR = join(HERE, 'panel');
const KV = 'zenit-pruebas-usuarios';
const D1 = 'zenit-sync-pruebas';

function stop(message) {
    console.error(`\n✗ ${message}\nNo sigas: mándale a Claude lo que pone aquí arriba.`);
    process.exit(1);
}
function wrangler(args, { input, quiet = false, cwd = PANEL_DIR, may = false } = {}) {
    const run = spawnSync('npx', ['--yes', 'wrangler@4', ...args], {
        cwd,
        input,
        encoding: 'utf8',
        stdio: [input === undefined ? 'inherit' : 'pipe', quiet ? 'pipe' : 'inherit', 'inherit'],
    });
    if (run.status !== 0 && !may) stop(`Ha fallado: wrangler ${args.slice(0, 3).join(' ')}`);
    return { ok: run.status === 0, out: run.stdout || '' };
}
/** Wrangler puede escribir algún aviso antes de la lista. */
function json(args) {
    const { out } = wrangler(args, { quiet: true });
    try {
        return JSON.parse(out.slice(out.search(/^\[/m)));
    } catch {
        return stop(`No entiendo la respuesta de wrangler ${args.join(' ')}`);
    }
}
const step = (text) => console.log(`\n— ${text}`);

step('Entrar en Cloudflare (si se abre el navegador, acepta)');
if (/not authenticated/i.test(wrangler(['whoami'], { quiet: true, may: true }).out)) wrangler(['login']);

step('Datos del panel de pruebas');
const kvId = () => json(['kv', 'namespace', 'list']).find((n) => n.title === KV)?.id;
if (!kvId()) wrangler(['kv', 'namespace', 'create', KV], { input: '' });
const d1Id = () => json(['d1', 'list', '--json']).find((d) => d.name === D1)?.uuid;
if (!d1Id()) wrangler(['d1', 'create', D1, '--location', 'weur'], { input: '' });
const kv = kvId();
const d1 = d1Id();
if (!kv || !d1) stop('No se han podido crear los datos del panel de pruebas.');

step('Panel de pruebas');
const project = () => json(['pages', 'project', 'list', '--json']).find((p) => (p['Project Name'] ?? p.name) === PROYECTO);
if (!project()) wrangler(['pages', 'project', 'create', PROYECTO, '--production-branch', 'main'], { input: '' });
const domains = JSON.stringify(project() ?? '');
if (!domains.includes(new URL(PANEL).host)) stop(`Cloudflare no ha dado la dirección ${PANEL}: ${domains}`);

writeFileSync(
    join(PANEL_DIR, 'wrangler.toml'),
    `# Lo escribe pruebas/montar.mjs. Panel de PRUEBAS, con sus propios datos y sin bots.
name = "${PROYECTO}"
pages_build_output_dir = "../../panel/public"
compatibility_date = "2026-12-01"

[[kv_namespaces]]
binding = "USERS"
id = "${kv}"

[[d1_databases]]
binding = "SYNC"
database_name = "${D1}"
database_id = "${d1}"

[vars]
SESSION_DAYS = "30"
PLAYLIST_TITLE = "Pruebas"
`
);

const secrets = wrangler(['pages', 'secret', 'list', '--project-name', PROYECTO], { quiet: true }).out;
if (!secrets.includes('SESSION_SECRET'))
    wrangler(['pages', 'secret', 'put', 'SESSION_SECRET', '--project-name', PROYECTO], { input: randomBytes(32).toString('hex') });
if (!secrets.includes('ADMIN_PASSWORD')) {
    step('Inventa una contraseña para el panel de PRUEBAS (distinta de la tuya) y pulsa Intro. No se ve al escribir');
    wrangler(['pages', 'secret', 'put', 'ADMIN_PASSWORD', '--project-name', PROYECTO]);
}
wrangler(['pages', 'deploy', '--project-name', PROYECTO, '--branch', 'main', '--commit-dirty=true']);

step('Dirección de pruebas del iPhone');
wrangler(['deploy'], { cwd: join(HERE, 'iphone') });

console.log(`
✓ Listo.
  Panel de pruebas:  ${PANEL}/admin
  iPhone (después):  http://${IPHONE}
  Tele (después):    http://${IPHONE}/tv`);
