/**
 * Avisos propios de Zenit Play, sin depender de Angular: pantalla de carga de la
 * lista y mensajes de error.
 */
const LOADING_ID = 'family-loading';

function ensureSpinnerStyle(): void {
    if (document.getElementById('family-loading-style')) return;
    const style = document.createElement('style');
    style.id = 'family-loading-style';
    style.textContent =
        '@keyframes family-spin{to{transform:rotate(360deg)}}' +
        '.family-spinner{width:44px;height:44px;border-radius:50%;border:4px solid rgba(255,255,255,.15);border-top-color:#ffc857;animation:family-spin .9s linear infinite}' +
        '.family-spinner.small{width:18px;height:18px;border-width:3px}';
    document.head.appendChild(style);
}

/**
 * @param blocking true = pantalla completa (primera carga); false = aviso pequeño
 * en una esquina mientras se actualiza una lista que ya se puede usar.
 */
export function showFamilyLoading(blocking: boolean): void {
    if (document.getElementById(LOADING_ID)) return;
    ensureSpinnerStyle();
    const box = document.createElement('div');
    box.id = LOADING_ID;
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    if (blocking) {
        box.setAttribute(
            'style',
            'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483646;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;background:#1f1f23;color:#f5f5f7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center;padding:24px;'
        );
        box.innerHTML =
            '<div class="family-spinner"></div>' +
            '<div style="font-size:20px;font-weight:600">Cargando tu lista…</div>' +
            '<div style="font-size:14px;color:#a1a1aa;max-width:420px">Estamos conectando con tu proveedor. La primera vez puede tardar un poco.</div>';
    } else {
        box.setAttribute(
            'style',
            'position:fixed;right:18px;bottom:18px;z-index:2147483646;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;background:#27272c;color:#f5f5f7;font:14px system-ui,-apple-system,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4);'
        );
        box.innerHTML =
            '<div class="family-spinner small"></div><span>Actualizando tu lista…</span>';
    }
    document.body.appendChild(box);
}

export function hideFamilyLoading(): void {
    document.getElementById(LOADING_ID)?.remove();
}

export function showFamilyNotice(text: string): void {
    const box = document.createElement('div');
    box.setAttribute(
        'style',
        'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;max-width:90vw;padding:12px 18px;border-radius:10px;background:#3d1a1a;color:#ffd1d1;font:14px system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.4);'
    );
    box.textContent = text;
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 9000);
}
