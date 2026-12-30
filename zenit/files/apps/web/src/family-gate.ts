/**
 * Acceso familiar: bloquea la app hasta que el usuario entra con su usuario y
 * contraseña. Habla con el Worker propio (/api/login, /api/me). La URL real de
 * la lista nunca llega al navegador.
 */

import { FAMILY_APP_NAME, familyApi } from './family-config';
import { familyLoginHash, familyUserId, hasFamilyKey } from './family-crypto';

const TOKEN_KEY = 'family.token';
const USER_KEY = 'family.user';
/** Versión de la lista que dice el panel; si cambia, la app vuelve a descargarla. */
export const SERVER_VERSION_KEY = 'family.serverVersion';

export function getFamilyToken(): string | null {
    try {
        return localStorage.getItem(TOKEN_KEY);
    } catch {
        return null;
    }
}

export function clearFamilySession(): void {
    try {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(USER_KEY);
    } catch {
        /* almacenamiento no disponible */
    }
}

function saveSession(token: string, username: string): void {
    try {
        localStorage.setItem(TOKEN_KEY, token);
        localStorage.setItem(USER_KEY, username);
    } catch {
        /* almacenamiento no disponible */
    }
}

type SessionCheck = 'valid' | 'invalid' | 'offline';

async function checkSession(token: string): Promise<SessionCheck> {
    try {
        const res = await fetch(familyApi('api/me'), {
            headers: { authorization: `Bearer ${token}` },
            cache: 'no-store',
        });
        if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (data.listVersion) {
                try {
                    localStorage.setItem(SERVER_VERSION_KEY, data.listVersion);
                } catch {
                    /* almacenamiento no disponible */
                }
            }
            return 'valid';
        }
        if (res.status === 401 || res.status === 403) return 'invalid';
        return 'offline';
    } catch {
        return 'offline';
    }
}

/**
 * Resuelve cuando hay una sesión válida. `fresh` indica que el usuario acaba de
 * entrar (hay que descargar la lista sí o sí).
 */
export async function ensureFamilySession(): Promise<{ fresh: boolean }> {
    if (!hasFamilyKey()) {
        // Compilación sin clave (p. ej. versión web): no puede entrar.
        await showUnavailableScreen();
    }
    const token = getFamilyToken();
    if (token) {
        const state = await checkSession(token);
        // Sin conexión se deja pasar: la lista guardada sigue funcionando.
        if (state !== 'invalid') return { fresh: false };
        clearFamilySession();
    }
    await showLoginScreen();
    return { fresh: true };
}

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    style: string,
    text?: string
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.setAttribute('style', style);
    if (text) node.textContent = text;
    return node;
}

const INPUT_STYLE =
    'width:100%;box-sizing:border-box;padding:12px;margin-top:4px;background:#111114;border:1px solid #34343c;border-radius:8px;color:#f5f5f7;font-size:16px;outline:none;';
const LABEL_STYLE =
    'display:block;margin-top:14px;font-size:13px;color:#a1a1aa;';


/**
 * La app de Android TV / Fire TV espera a que la interfaz "arranque" (quita la pantalla
 * de carga y pinta algo dentro de <app-root>) y, si no, a los pocos segundos muestra un
 * error. Como el login va antes de arrancar Angular, lo damos por arrancado al enseñarlo.
 * Angular sustituye este contenido provisional cuando arranca de verdad.
 */
function markShellReady(): void {
    document.getElementById('initial-splash')?.remove();
    const root = document.querySelector('app-root');
    if (root && root.childElementCount === 0) {
        const placeholder = document.createElement('span');
        placeholder.setAttribute('aria-hidden', 'true');
        root.appendChild(placeholder);
    }
}

function showLoginScreen(): Promise<void> {
    return new Promise((resolve) => {
        const overlay = el(
            'div',
            'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;background:#1f1f23;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#f5f5f7;padding:20px;'
        );
        overlay.id = 'family-login';

        const card = el(
            'form',
            'width:100%;max-width:380px;margin:auto 0;background:#27272c;border:1px solid #34343c;border-radius:14px;padding:28px;box-shadow:0 10px 40px rgba(0,0,0,.4);'
        );
        card.noValidate = true;

        const title = el('h1', 'margin:0 0 6px;font-size:22px;', FAMILY_APP_NAME);
        const sub = el(
            'p',
            'margin:0 0 8px;color:#a1a1aa;font-size:14px;',
            'Entra con el usuario y la contraseña que te han dado.'
        );
        const error = el(
            'div',
            'display:none;margin-top:12px;padding:10px 12px;border-radius:8px;background:#3d1a1a;color:#ffb3b3;font-size:14px;'
        );

        const userLabel = el('label', LABEL_STYLE, 'Usuario');
        const user = el('input', INPUT_STYLE);
        user.autocomplete = 'username';
        user.autocapitalize = 'none';
        user.spellcheck = false;
        user.required = true;
        userLabel.appendChild(user);

        const passLabel = el('label', LABEL_STYLE, 'Contraseña');
        const pass = el('input', INPUT_STYLE);
        pass.id = 'family-login-password';
        pass.type = 'password';
        pass.autocomplete = 'current-password';
        pass.autocapitalize = 'none';
        pass.spellcheck = false;
        pass.setAttribute('autocorrect', 'off');
        pass.required = true;
        passLabel.appendChild(pass);

        const visibilityButton = el(
            'button',
            'display:block;margin:8px 0 0 auto;min-height:44px;padding:8px 14px;border:1px solid #52525b;border-radius:8px;background:#27272c;color:#f5f5f7;font-size:15px;font-weight:600;cursor:pointer;',
            'Mostrar contraseña'
        );
        visibilityButton.type = 'button';
        visibilityButton.setAttribute('aria-controls', pass.id);
        const setPasswordVisible = (visible: boolean) => {
            pass.type = visible ? 'text' : 'password';
            visibilityButton.textContent = visible ? 'Ocultar contraseña' : 'Mostrar contraseña';
        };
        visibilityButton.addEventListener('click', () => {
            setPasswordVisible(pass.type === 'password');
        });
        const hideWhenAway = () => {
            if (document.hidden && pass.type === 'text') setPasswordVisible(false);
        };
        document.addEventListener('visibilitychange', hideWhenAway);

        const button = el(
            'button',
            'width:100%;margin-top:14px;padding:13px;border:0;border-radius:8px;background:#6d5dfc;color:#fff;font-size:15px;font-weight:600;cursor:pointer;',
            'Entrar'
        );
        button.type = 'submit';

        card.append(title, sub, error, userLabel, passLabel, visibilityButton, button);
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        markShellReady();
        setTimeout(() => user.focus(), 50);

        const showError = (msg: string) => {
            error.textContent = msg;
            error.style.display = 'block';
        };

        card.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!user.value.trim() || !pass.value) {
                showError('Escribe tu usuario y tu contraseña.');
                return;
            }
            setPasswordVisible(false);
            button.disabled = true;
            button.textContent = 'Entrando…';
            error.style.display = 'none';
            try {
                // El panel solo recibe un id y una contraseña transformada.
                const res = await fetch(familyApi('api/login'), {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        id: await familyUserId(user.value),
                        pass: await familyLoginHash(user.value, pass.value),
                    }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.token) {
                    showError(data.error || 'No se ha podido entrar.');
                    return;
                }
                saveSession(data.token, user.value.trim());
                document.removeEventListener('visibilitychange', hideWhenAway);
                overlay.remove();
                resolve();
            } catch {
                showError('Sin conexión. Comprueba internet y vuelve a probar.');
            } finally {
                button.disabled = false;
                button.textContent = 'Entrar';
            }
        });
    });
}

/** Pantalla fija para compilaciones sin clave: no deja continuar. */
function showUnavailableScreen(): Promise<never> {
    const overlay = el(
        'div',
        'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:#1f1f23;color:#f5f5f7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;text-align:center;'
    );
    const box = el('div', 'max-width:420px;');
    box.append(
        el('h1', 'margin:0 0 8px;font-size:24px;', FAMILY_APP_NAME),
        el(
            'p',
            'margin:0;color:#a1a1aa;font-size:15px;',
            'Usa la app Zenit Play en tu Mac, Android TV o Fire TV y entra con el usuario y la contraseña que te han dado.'
        )
    );
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    markShellReady();
    return new Promise<never>(() => undefined);
}
