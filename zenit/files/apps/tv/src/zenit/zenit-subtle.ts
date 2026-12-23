/**
 * Zenit Play: cifrado para teles Samsung y LG cuando la app se abre por http
 * (Media Station X). Ahí el navegador de la tele no da `crypto.subtle` y sin él
 * no se puede entrar ni leer la lista. Hace solo lo que usa `family-crypto.ts`
 * (HMAC-SHA-256, PBKDF2-SHA-256 y AES-256-GCM con iv de 12 bytes) y con el mismo
 * resultado. Si la tele ya lo trae, no se toca nada.
 */
type Bytes = Uint8Array<ArrayBuffer>;
type Input = ArrayBuffer | ArrayBufferView;

const bytes = (data: Input): Bytes =>
    data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);

// ---------------------------------------------------------------- SHA-256

const K = new Uint32Array(64);
const H0 = new Uint32Array(8);
(() => {
    const frac = (x: number) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
    let count = 0;
    for (let n = 2; count < 64; n++) {
        let prime = true;
        for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
        if (!prime) continue;
        if (count < 8) H0[count] = frac(Math.sqrt(n));
        K[count++] = frac(Math.cbrt(n));
    }
})();

const W = new Uint32Array(64);

function compress(h: Uint32Array, data: Uint8Array, at: number): void {
    for (let i = 0; i < 16; i++, at += 4)
        W[i] = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
    for (let i = 16; i < 64; i++) {
        const x = W[i - 15];
        const y = W[i - 2];
        W[i] =
            W[i - 16] +
            W[i - 7] +
            (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) +
            (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10));
    }
    let [a, b, c, d, e, f, g, z] = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]];
    for (let i = 0; i < 64; i++) {
        const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const t1 = (z + s1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
        const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        z = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += z;
}

/** Termina el resumen de `data`, con `before` bytes (múltiplo de 64) ya metidos en `h`. */
function finish(h: Uint32Array, data: Uint8Array, before: number): Bytes {
    const total = before + data.length;
    const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
    padded.set(data);
    padded[data.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(total / 0x20000000));
    view.setUint32(padded.length - 4, (total << 3) >>> 0);
    for (let at = 0; at < padded.length; at += 64) compress(h, padded, at);
    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    h.forEach((word, i) => outView.setUint32(i * 4, word));
    return out;
}

const sha256 = (data: Uint8Array): Bytes => finish(H0.slice(), data, 0);

/** HMAC con la clave ya preparada: así las 100.000 vueltas de PBKDF2 cuestan la mitad. */
function hmac(key: Uint8Array): (data: Uint8Array) => Bytes {
    const block = new Uint8Array(64);
    block.set(key.length > 64 ? sha256(key) : key);
    const inner = H0.slice();
    const outer = H0.slice();
    compress(inner, block.map((b) => b ^ 0x36), 0);
    compress(outer, block.map((b) => b ^ 0x5c), 0);
    return (data) => finish(outer.slice(), finish(inner.slice(), data, 64), 64);
}

/** Un bloque de PBKDF2 (32 bytes), dejando respirar a la pantalla. */
async function pbkdf2(pass: Uint8Array, salt: Uint8Array, rounds: number): Promise<Bytes> {
    const mac = hmac(pass);
    const first = new Uint8Array(salt.length + 4);
    first.set(salt);
    first[salt.length + 3] = 1;
    let u = mac(first);
    const out = u.slice();
    for (let i = 1; i < rounds; i++) {
        u = mac(u);
        for (let j = 0; j < 32; j++) out[j] ^= u[j];
        if (i % 5000 === 0) await new Promise((done) => setTimeout(done));
    }
    return out;
}

// ---------------------------------------------------------------- AES-256-GCM

const SBOX = new Uint8Array(256);
(() => {
    let p = 1;
    let q = 1;
    do {
        p = (p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0)) & 0xff;
        q ^= q << 1;
        q ^= q << 2;
        q ^= q << 4;
        q &= 0xff;
        if (q & 0x80) q ^= 0x09;
        const rot = (n: number) => ((q << n) | (q >> (8 - n))) & 0xff;
        SBOX[p] = q ^ rot(1) ^ rot(2) ^ rot(3) ^ rot(4) ^ 0x63;
    } while (p !== 1);
    SBOX[0] = 0x63;
})();

const double = (x: number) => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;

function expandKey(key: Uint8Array): Uint8Array {
    const out = new Uint8Array(240);
    out.set(key);
    let rcon = 1;
    for (let i = 32; i < 240; i += 4) {
        const t = [out[i - 4], out[i - 3], out[i - 2], out[i - 1]];
        if (i % 32 === 0) {
            t.push(t.shift() as number);
            for (let j = 0; j < 4; j++) t[j] = SBOX[t[j]];
            t[0] ^= rcon;
            rcon = double(rcon);
        } else if (i % 32 === 16) for (let j = 0; j < 4; j++) t[j] = SBOX[t[j]];
        for (let j = 0; j < 4; j++) out[i + j] = out[i + j - 32] ^ t[j];
    }
    return out;
}

function encryptBlock(keys: Uint8Array, input: Uint8Array): Uint8Array {
    let s = input.map((b, i) => b ^ keys[i]);
    for (let round = 1; round <= 14; round++) {
        const n = new Uint8Array(16);
        for (let i = 0; i < 16; i++) n[i] = SBOX[s[(i + (i % 4) * 4) % 16]];
        if (round < 14)
            for (let c = 0; c < 16; c += 4) {
                const [a, b, d, e] = [n[c], n[c + 1], n[c + 2], n[c + 3]];
                const all = a ^ b ^ d ^ e;
                n[c] = a ^ all ^ double(a ^ b);
                n[c + 1] = b ^ all ^ double(b ^ d);
                n[c + 2] = d ^ all ^ double(d ^ e);
                n[c + 3] = e ^ all ^ double(e ^ a);
            }
        for (let i = 0; i < 16; i++) n[i] ^= keys[round * 16 + i];
        s = n;
    }
    return s;
}

/** Tabla de Shoup de 4 bits: el sello de GCM bloque a bloque, sin BigInt. */
function ghasher(h: Uint8Array): (parts: Uint8Array[]) => Uint8Array {
    const view = new DataView(h.buffer, h.byteOffset, 16);
    const powers: Uint32Array[] = [];
    const v = Uint32Array.of(view.getUint32(0), view.getUint32(4), view.getUint32(8), view.getUint32(12));
    for (let i = 0; i < 128; i++) {
        powers.push(v.slice());
        const carry = v[3] & 1;
        v[3] = (v[3] >>> 1) | (v[2] << 31);
        v[2] = (v[2] >>> 1) | (v[1] << 31);
        v[1] = (v[1] >>> 1) | (v[0] << 31);
        v[0] = (v[0] >>> 1) ^ (carry ? 0xe1000000 : 0);
    }
    // tabla[posición del medio byte][valor]
    const table: Uint32Array[][] = [];
    for (let pos = 0; pos < 32; pos++) {
        const row: Uint32Array[] = [];
        for (let value = 0; value < 16; value++) {
            const sum = new Uint32Array(4);
            for (let bit = 0; bit < 4; bit++)
                if (value & (8 >> bit))
                    for (let w = 0; w < 4; w++) sum[w] ^= powers[pos * 4 + bit][w];
            row.push(sum);
        }
        table.push(row);
    }
    return (parts) => {
        const y = new Uint8Array(16);
        const yView = new DataView(y.buffer);
        for (const part of parts)
            for (let at = 0; at < part.length; at += 16) {
                for (let i = 0; i < 16 && at + i < part.length; i++) y[i] ^= part[at + i];
                let [a, b, c, d] = [0, 0, 0, 0];
                for (let i = 0; i < 16; i++)
                    for (const m of [table[i * 2][y[i] >> 4], table[i * 2 + 1][y[i] & 15]]) {
                        a ^= m[0];
                        b ^= m[1];
                        c ^= m[2];
                        d ^= m[3];
                    }
                yView.setUint32(0, a);
                yView.setUint32(4, b);
                yView.setUint32(8, c);
                yView.setUint32(12, d);
            }
        return y;
    };
}

function gcm(key: Uint8Array, iv: Uint8Array) {
    if (iv.length !== 12) throw new Error('iv');
    const keys = expandKey(key);
    const hash = ghasher(encryptBlock(keys, new Uint8Array(16)));
    const counter = new Uint8Array(16);
    counter.set(iv);
    const view = new DataView(counter.buffer);
    const stream = (data: Uint8Array): Bytes => {
        const out = new Uint8Array(data.length);
        for (let at = 0, n = 2; at < data.length; at += 16, n++) {
            view.setUint32(12, n);
            const pad = encryptBlock(keys, counter);
            for (let i = 0; i < 16 && at + i < data.length; i++) out[at + i] = data[at + i] ^ pad[i];
        }
        return out;
    };
    const tag = (cipher: Uint8Array): Uint8Array => {
        const sizes = new Uint8Array(16);
        const sizeView = new DataView(sizes.buffer);
        sizeView.setUint32(8, Math.floor(cipher.length / 0x20000000));
        sizeView.setUint32(12, (cipher.length << 3) >>> 0);
        view.setUint32(12, 1);
        const mask = encryptBlock(keys, counter);
        return hash([cipher, sizes]).map((b, i) => b ^ mask[i]);
    };
    return { stream, tag };
}

// ---------------------------------------------------------------- crypto.subtle

const raw = (key: unknown) => (key as { raw: Uint8Array }).raw;

export const zenitSubtle = {
    importKey: async (_format: string, data: Input) => ({ raw: bytes(data).slice() }),
    sign: async (_name: string, key: unknown, data: Input) => hmac(raw(key))(bytes(data)).buffer,
    deriveBits: async (options: { salt: Input; iterations: number }, key: unknown) =>
        (await pbkdf2(raw(key), bytes(options.salt), options.iterations)).buffer,
    encrypt: async (options: { iv: Input }, key: unknown, data: Input) => {
        const { stream, tag } = gcm(raw(key), bytes(options.iv));
        const cipher = stream(bytes(data));
        const out = new Uint8Array(cipher.length + 16);
        out.set(cipher);
        out.set(tag(cipher), cipher.length);
        return out.buffer;
    },
    decrypt: async (options: { iv: Input }, key: unknown, data: Input) => {
        const all = bytes(data);
        if (all.length < 16) throw new Error('decrypt');
        const cipher = all.subarray(0, all.length - 16);
        const { stream, tag } = gcm(raw(key), bytes(options.iv));
        let wrong = 0;
        tag(cipher).forEach((b, i) => (wrong |= b ^ all[cipher.length + i]));
        if (wrong) throw new Error('decrypt');
        return stream(cipher).buffer;
    },
};

export function installSubtle(): void {
    if (crypto.subtle) return;
    Object.defineProperty(crypto, 'subtle', { value: zenitSubtle, configurable: true });
}
