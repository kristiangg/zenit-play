#!/usr/bin/env node
/**
 * Prueba de Zenit Play en una tele Samsung o LG sin comprar dominio: este Mac
 * hace de dirección de Media Station X para las teles de la misma wifi.
 *
 *   node prueba-mac.mjs
 *
 * Los ficheros de la app salen del panel (los sube GitHub con «teles» marcado).
 * Dura lo que esté abierta esta ventana; Ctrl+C para terminar.
 */
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import worker from './worker.js';

const PORT = Number(process.env.PORT || 8090);
const PANEL = (process.env.PANEL || 'https://zenit-play-app.pages.dev').replace(/\/+$/, '');

const env = {
    DESCARGAS: {
        async get(key) {
            const res = await fetch(`${PANEL}/descargar/${key}`);
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(`El panel respondió ${res.status}`);
            return { body: res.body, httpEtag: res.headers.get('etag') ?? '""' };
        },
    },
};

const first = await env.DESCARGAS.get('teles/index.html').catch((error) => {
    console.error(`No puedo leer el panel: ${error.message}`);
    process.exit(1);
});
if (!first) {
    console.error('Todavía no está subida la app para teles. Hay que compilar en GitHub con «teles» marcado.');
    process.exit(1);
}

createServer(async (req, res) => {
    try {
        const reply = await worker.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method }), env);
        const body = Buffer.from(await reply.arrayBuffer());
        res.writeHead(reply.status, Object.fromEntries(reply.headers));
        res.end(body);
        const path = req.url.split('?')[0];
        if (!path.startsWith('/assets/')) console.log(`${new Date().toLocaleTimeString('es-ES')}  La tele ha pedido ${path} (${reply.status})`);
    } catch (error) {
        console.error(`Fallo: ${error.message}`);
        res.writeHead(502).end();
    }
}).listen(PORT, '0.0.0.0', () => {
    const ips = Object.values(networkInterfaces())
        .flat()
        .filter((n) => n && n.family === 'IPv4' && !n.internal)
        .map((n) => n.address);
    console.log('\nEn la tele: Media Station X → Settings → Start Parameter → Setup, y escribe:\n');
    for (const ip of ips) console.log(`    ${ip}:${PORT}`);
    console.log('\nLa tele tiene que estar en la misma wifi que este Mac. No cierres esta ventana.\n');
});
