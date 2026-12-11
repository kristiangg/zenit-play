/**
 * Cifrado de Zenit Play: el mismo que usa el panel en el navegador del administrador.
 * Cloudflare solo ve datos cifrados, ids derivados del nombre y contraseñas transformadas.
 */
import { FAMILY_KEY } from './family-key';

const te = new TextEncoder();
const td = new TextDecoder();

function b64uEncode(buf: ArrayBuffer): string {
    let s = '';
    for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDecode(s: string): Uint8Array<ArrayBuffer> {
    const pad = '==='.slice((s.length + 3) % 4);
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

interface Keys {
    aes: CryptoKey;
    id: CryptoKey;
}

let keys: Promise<Keys> | null = null;

export const hasFamilyKey = (): boolean => FAMILY_KEY.trim().length > 0;

function familyKeys(): Promise<Keys> {
    keys ??= (async () => {
        const raw = b64uDecode(FAMILY_KEY.trim());
        const master = await crypto.subtle.importKey(
            'raw',
            raw,
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign']
        );
        const encBits = await crypto.subtle.sign('HMAC', master, te.encode('zenit-enc-v1'));
        const idBits = await crypto.subtle.sign('HMAC', master, te.encode('zenit-id-v1'));
        return {
            aes: await crypto.subtle.importKey('raw', encBits, 'AES-GCM', false, [
                'encrypt',
                'decrypt',
            ]),
            id: await crypto.subtle.importKey(
                'raw',
                idBits,
                { name: 'HMAC', hash: 'SHA-256' },
                false,
                ['sign']
            ),
        };
    })();
    return keys;
}

/** Id con el que el panel conoce a un usuario (no revela el nombre). */
export async function familyUserId(name: string): Promise<string> {
    const { id } = await familyKeys();
    const sig = await crypto.subtle.sign(
        'HMAC',
        id,
        te.encode('user:' + name.trim().toLowerCase())
    );
    return b64uEncode(sig).slice(0, 32);
}

/** Contraseña transformada: el panel nunca recibe la contraseña en claro. */
export async function familyLoginHash(name: string, pass: string): Promise<string> {
    const salt = te.encode('zenit-login:' + (await familyUserId(name)));
    const key = await crypto.subtle.importKey('raw', te.encode(pass), 'PBKDF2', false, [
        'deriveBits',
    ]);
    const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 },
        key,
        256
    );
    return b64uEncode(bits);
}

/** Descifra un dato del panel ("v1.<iv>.<datos>"). */
export async function familyOpen<T>(blob: string | null | undefined): Promise<T | null> {
    if (!blob) return null;
    const [, iv, ct] = blob.split('.');
    try {
        const { aes } = await familyKeys();
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: b64uDecode(iv) },
            aes,
            b64uDecode(ct)
        );
        return JSON.parse(td.decode(plain)) as T;
    } catch {
        return null;
    }
}

/** Cifra un dato para guardarlo en el panel ("v1.<iv>.<datos>"). */
export async function familySeal(value: unknown): Promise<string> {
    const { aes } = await familyKeys();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        aes,
        te.encode(JSON.stringify(value))
    );
    return `v1.${b64uEncode(iv.buffer)}.${b64uEncode(ct)}`;
}
