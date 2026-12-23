/**
 * Zenit Play: la interfaz de TV de IPTVnator solo está en inglés. Este módulo
 * traduce al castellano los textos que aparecen en pantalla (y los de
 * placeholder, aria-label y title) mientras la app funciona.
 *
 * Si IPTVnator cambia o añade textos, los nuevos se verán en inglés hasta que
 * se añadan aquí: nunca rompe nada.
 */
import { EXACT, PATTERNS } from './es-texts';

const ATTRIBUTES = ['placeholder', 'aria-label', 'title'] as const;
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'CODE']);

const exact = new Map<string, string>(Object.entries(EXACT));

export function translate(text: string, depth = 0): string | null {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 400) return null;
    const direct = exact.get(trimmed);
    let out: string | null = direct ?? null;
    if (out === null) {
        for (const [pattern, replacement] of PATTERNS) {
            const match = pattern.exec(trimmed);
            if (!match) continue;
            // Las partes variables también se traducen ("Films · Mi lista").
            const groups = match
                .slice(1)
                .map((g) =>
                    g === undefined || depth > 2
                        ? g
                        : (translate(g, depth + 1) ?? g)
                );
            out =
                typeof replacement === 'string'
                    ? trimmed.replace(pattern, replacement)
                    : replacement(match[0], ...groups);
            break;
        }
    }
    if (out === null || out === trimmed) return null;
    // Conserva los espacios de alrededor.
    const start = text.indexOf(trimmed);
    return text.slice(0, start) + out + text.slice(start + trimmed.length);
}

function translateTextNode(node: Text): void {
    const parent = node.parentElement;
    if (!parent || SKIP.has(parent.tagName)) return;
    // "180 channel" + "s" llegan en trozos: canal + "es" = canales.
    if (node.data === 's') {
        const prev = node.previousSibling;
        if (prev instanceof Text && /^(channel|canal)$/.test(prev.data.trim()))
            node.data = 'es';
        return;
    }
    let next = translate(node.data);
    // En las tarjetas bajas de «Seguir viendo» no cabe la hora a la que acabas.
    if (next && parent.className === 'resume-position' && parent.closest('[data-rail="continue"]'))
        next = next.split(' · acabas ')[0];
    if (next !== null && next !== node.data) node.data = next;
}

function translateElement(el: Element): void {
    for (const name of ATTRIBUTES) {
        const value = el.getAttribute(name);
        if (!value) continue;
        const next = translate(value);
        if (next !== null && next !== value) el.setAttribute(name, next);
    }
}

function translateTree(root: Node): void {
    if (root.nodeType === Node.TEXT_NODE) {
        translateTextNode(root as Text);
        return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    const el = root as Element;
    if (SKIP.has(el.tagName)) {
        translateElement(el);
        return;
    }
    translateElement(el);
    const walker = document.createTreeWalker(
        el,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
    );
    let node = walker.nextNode();
    while (node) {
        if (node.nodeType === Node.TEXT_NODE) translateTextNode(node as Text);
        else translateElement(node as Element);
        node = walker.nextNode();
    }
}

export function installSpanish(): void {
    document.documentElement.lang = 'es';
    const start = () => {
        translateTree(document.body);
        new MutationObserver((records) => {
            for (const record of records) {
                if (record.type === 'characterData')
                    translateTextNode(record.target as Text);
                else if (record.type === 'attributes')
                    translateElement(record.target as Element);
                else record.addedNodes.forEach(translateTree);
            }
        }).observe(document.body, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: [...ATTRIBUTES],
        });
    };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
}
