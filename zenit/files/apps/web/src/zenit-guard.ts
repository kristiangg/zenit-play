/**
 * Zenit Play (Mac y Windows): el servidor, el usuario y la contraseña del
 * proveedor no salen de la app. Aunque algún rincón de IPTVnator intentase
 * copiar un enlace de canal o película, aquí se bloquea: no llega al
 * portapapeles y se avisa con un mensaje.
 */
const secrets = new Set<string>();

/** Lo que nunca debe copiarse (se registra al leer la lista del panel). */
export function registerZenitSecrets(values: (string | undefined)[]): void {
    for (const value of values) {
        if (!value || value.length < 4) continue;
        secrets.add(value);
        try {
            const url = new URL(value);
            if (url.host) secrets.add(url.host);
            if (url.hostname) secrets.add(url.hostname);
        } catch {
            /* no es una dirección */
        }
    }
}

const PROVIDER_LINK =
    /(get\.php\?|player_api\.php|xmltv\.php|[?&](username|password)=|https?:\/\/\S+\/(live|movie|series|timeshift)\/)/i;

export function leaksProvider(text: string | null | undefined): boolean {
    if (!text) return false;
    if (PROVIDER_LINK.test(text)) return true;
    for (const secret of secrets) if (text.includes(secret)) return true;
    return false;
}

function notice(): void {
    document.getElementById('zenit-guard-toast')?.remove();
    const box = document.createElement('div');
    box.id = 'zenit-guard-toast';
    box.textContent = 'Por seguridad, los enlaces de la lista no se pueden copiar.';
    box.setAttribute(
        'style',
        'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100001;padding:10px 16px;border-radius:12px;background:#1b1530;color:#fff;box-shadow:0 10px 40px rgba(0,0,0,.45);font:14px/1.4 system-ui,-apple-system,Segoe UI,sans-serif'
    );
    document.body?.append(box);
    setTimeout(() => box.remove(), 3500);
}

export function installClipboardGuard(): void {
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (clipboard?.writeText) {
        const original = clipboard.writeText.bind(clipboard);
        try {
            Object.defineProperty(clipboard, 'writeText', {
                configurable: true,
                value: (text: string) => {
                    if (leaksProvider(text)) {
                        notice();
                        return Promise.resolve();
                    }
                    return original(text);
                },
            });
        } catch {
            /* no se puede sustituir: queda el filtro de "copiar" */
        }
    }
    // Copiar con el teclado o con execCommand('copy') desde un texto oculto.
    document.addEventListener(
        'copy',
        (event) => {
            const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
            const fromField =
                active && typeof active.value === 'string' && active.selectionStart != null
                    ? active.value.slice(active.selectionStart, active.selectionEnd ?? undefined)
                    : '';
            const text = fromField || window.getSelection()?.toString() || '';
            if (!leaksProvider(text)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            event.clipboardData?.setData('text/plain', '');
            notice();
        },
        true
    );
}
