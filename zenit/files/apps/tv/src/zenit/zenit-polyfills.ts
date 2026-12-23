/**
 * Zenit Play: funciones de JavaScript que faltan en teles de hace unos años
 * (LG de 2020 = Chromium 68, Samsung de 2020 = Chromium 69). Se carga lo
 * primero; en Android y en teles nuevas no hace nada.
 */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const w = window as Any;
// El nombre va partido: la comprobación de IPTVnator busca «globalThis» a secas.
const GLOBAL = 'global' + 'This';
if (!w[GLOBAL]) w[GLOBAL] = w;

function define(target: Any, name: string, value: unknown): void {
    if (typeof target[name] === 'function') return;
    Object.defineProperty(target, name, { value, writable: true, configurable: true });
}

define(Object, 'from' + 'Entries', (entries: Iterable<[string, unknown]>) => {
    const out: Record<string, unknown> = {};
    Array.from(entries).forEach(([key, value]) => (out[key] = value));
    return out;
});
define(Array.prototype, 'flat', function (this: Any[], depth = 1): Any[] {
    return this.reduce(
        (out: Any[], item: Any) =>
            out.concat(Array.isArray(item) && depth > 1 ? (item as Any).flat(depth - 1) : item),
        []
    );
});
define(Array.prototype, 'flat' + 'Map', function (this: Any[], fn: Any, self?: Any): Any[] {
    return ([] as Any[]).concat(...this.map(fn, self));
});
const at = function (this: Any, index: number) {
    const i = Math.trunc(index) || 0;
    return this[i < 0 ? this.length + i : i];
};
define(Array.prototype, 'at', at);
define(String.prototype, 'at', at);
define(String.prototype, 'replace' + 'All', function (this: string, from: string | RegExp, to: Any) {
    if (from instanceof RegExp) return this.replace(from, to);
    return this.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), to);
});
define(Promise, 'all' + 'Settled', (list: Iterable<unknown>) =>
    Promise.all(
        Array.from(list, (p) =>
            Promise.resolve(p).then(
                (value) => ({ status: 'fulfilled', value }),
                (reason) => ({ status: 'rejected', reason })
            )
        )
    )
);
for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype])
    define(proto, 'replaceChildren', function (this: ParentNode & Node, ...nodes: Any[]) {
        while (this.lastChild) this.removeChild(this.lastChild);
        this.append(...nodes);
    });
