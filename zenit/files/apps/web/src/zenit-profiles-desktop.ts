/**
 * Zenit Play (Mac y Windows): perfiles de la cuenta, como en la tele.
 *
 * - Al abrir: «¿Quién está viendo?» si hay 2 o más perfiles (salvo que este
 *   ordenador entre siempre con uno).
 * - Ajustes → Acerca de → Perfiles: cambiar, crear, renombrar, borrar, perfil
 *   de peques y qué hacer al abrir (zenit-about.component.ts).
 *
 * Al cambiar de perfil se vacían los favoritos, vistos y «por dónde vas» del
 * ordenador, se bajan los del perfil nuevo y se recarga la ventana.
 * La lógica común está en zenit-profiles.ts.
 */
import { isZenitPhone, zenitSyncs } from './zenit-phone-db';
import {
    activeProfile,
    activeProfileId,
    applyKidsFlag,
    autoProfile,
    createProfile,
    deleteProfile,
    fetchProfiles,
    INTRO_TEXT,
    INTRO_TITLE,
    introPending,
    markIntroDone,
    MAX_PROFILES,
    migrateOldKidsMode,
    oldKidsModeOn,
    pickProfile,
    profileAtStart,
    profiles,
    renameProfile,
    setActiveProfile,
    setAutoProfile,
    setProfileKids,
    type Profile,
    whenQuiet,
} from './zenit-profiles';
import {
    confirmPinDesktop,
    kidsReadyDesktop,
    lockParentalDesktop,
    waitParentalDesktop,
} from './zenit-kids-desktop';
import { flushDesktopSync, loadDesktopProfile, syncDesktop } from './zenit-sync-desktop';

const w = window as unknown as { __zenitPicking?: boolean };
const device = () => (isZenitPhone() ? 'móvil' : 'ordenador');
/** Ya se ha elegido perfil en esta ventana (para no volver a preguntar al recargar). */
const PICKED = 'zenit.profile.picked';

// ---------------------------------------------------------------- ventanas

const STYLE = `
.zpd-back{position:fixed;inset:0;z-index:10040;background:rgba(8,8,14,.72);display:flex;align-items:center;justify-content:center}
.zpd{background:#1b1d26;color:#eee;border-radius:16px;padding:22px 24px;width:min(460px,92vw);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 20px 60px rgba(0,0,0,.5)}
.zpd h3{margin:0 0 10px;font-size:19px}
.zpd p{margin:0 0 12px;opacity:.8}
.zpd input{width:100%;box-sizing:border-box;padding:9px 12px;border-radius:10px;border:1px solid #555;background:#111;color:#eee;font:inherit;margin-bottom:12px}
.zpd .zpd-list{display:flex;flex-direction:column;gap:8px}
.zpd button{padding:9px 16px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#2a2d3a;color:#eee;font:600 14px system-ui,sans-serif;cursor:pointer;text-align:left}
.zpd button:hover,.zpd button:focus{border-color:#f5c451;outline:none}
.zpd button.main{background:#f5c451;color:#1b1530;border-color:#f5c451;text-align:center}
.zpd .zpd-cancel{margin-top:12px;background:transparent;text-align:center;width:100%}
`;

function ensureStyle(): void {
    if (document.getElementById('zenit-pd-style')) return;
    const el = document.createElement('style');
    el.id = 'zenit-pd-style';
    el.textContent = STYLE;
    document.head.append(el);
}

/**
 * Ventana con opciones (y, si se pide, una casilla de texto). Devuelve la
 * opción elegida (-1 = cancelar) y el texto.
 */
function ask(
    title: string,
    options: string[],
    opts: { text?: string; input?: string; mainFirst?: boolean; cancelText?: string } = {}
): Promise<{ i: number; value: string }> {
    ensureStyle();
    return new Promise((resolve) => {
        const back = document.createElement('div');
        back.className = 'zpd-back';
        const box = document.createElement('div');
        box.className = 'zpd';
        box.setAttribute('role', 'dialog');
        const h = document.createElement('h3');
        h.textContent = title;
        box.append(h);
        if (opts.text) {
            const p = document.createElement('p');
            p.textContent = opts.text;
            box.append(p);
        }
        let input: HTMLInputElement | null = null;
        if (opts.input !== undefined) {
            input = document.createElement('input');
            input.type = 'text';
            input.maxLength = 20;
            input.value = opts.input;
            input.placeholder = 'Nombre';
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && input!.value.trim()) done(0);
            });
            box.append(input);
        }
        const list = document.createElement('div');
        list.className = 'zpd-list';
        options.forEach((text, i) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = text;
            if (i === 0 && opts.mainFirst) b.className = 'main';
            b.addEventListener('click', () => {
                if (input && i === 0 && !input.value.trim()) return input.focus();
                done(i);
            });
            list.append(b);
        });
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'zpd-cancel';
        cancel.textContent = opts.cancelText ?? 'Cancelar';
        cancel.addEventListener('click', () => done(-1));
        box.append(list, cancel);
        back.append(box);
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.stopImmediatePropagation();
                done(-1);
            }
        };
        const done = (i: number) => {
            document.removeEventListener('keydown', onKey, true);
            back.remove();
            resolve({ i, value: input?.value.trim() ?? '' });
        };
        document.addEventListener('keydown', onKey, true);
        back.addEventListener('click', (e) => e.target === back && done(-1));
        document.body.append(back);
        (input ?? (list.firstElementChild as HTMLElement | null))?.focus();
    });
}

const say = (title: string, text: string) => ask(title, ['Vale'], { text, mainFirst: true });

async function kidsOk(): Promise<boolean> {
    const r = await kidsReadyDesktop();
    if (r === 'no-cats')
        await say(
            'Faltan las categorías de peques',
            'Primero ve a Ajustes → Mis categorías y canales y marca con «👶 Peques» las categorías que pueden ver los niños.'
        );
    if (r === 'no-pin') await say('Hace falta un PIN', 'Para salir luego del perfil de peques hace falta un PIN.');
    return r === 'ok';
}

const adultOk = (reason: string) => !activeProfile().kids || confirmPinDesktop(reason);

// ---------------------------------------------------------------- acciones

/** Cambia de perfil en este ordenador (y recarga la ventana con lo suyo). */
export async function switchProfileDesktop(id: string): Promise<boolean> {
    const from = activeProfile();
    if (id === from.id) return true;
    if (from.kids && !(await confirmPinDesktop('Salir del perfil de peques'))) return false;
    if (!(await flushDesktopSync())) {
        await say('Sin conexión', 'No se puede cambiar de perfil sin conexión a internet: inténtalo dentro de un momento.');
        return false;
    }
    setActiveProfile(id);
    if (activeProfile().kids) lockParentalDesktop();
    await loadDesktopProfile();
    sessionStorage.setItem(PICKED, '1');
    location.reload();
    return true;
}

export async function changeProfileDesktop(): Promise<void> {
    if (profiles().length < 2) return;
    await switchProfileDesktop(await pickProfile());
}

async function addProfile(): Promise<void> {
    if (profiles().length >= MAX_PROFILES) {
        await say('Perfiles', `Como mucho puede haber ${MAX_PROFILES} perfiles por cuenta.`);
        return;
    }
    const r = await ask('Perfil nuevo', ['Crear perfil normal', '👶 Crear perfil de peques'], {
        input: '',
        text: 'Escribe el nombre y elige el tipo.',
        mainFirst: true,
    });
    if (r.i < 0 || !r.value) return;
    if (r.i === 1 && !(await kidsOk())) return;
    createProfile(r.value, r.i === 1);
    void syncDesktop();
}

async function editProfile(p: Profile): Promise<void> {
    const options = [
        '✎ Cambiar el nombre',
        p.kids ? 'Quitar «de peques»' : '👶 Hacer perfil de peques',
        ...(p.id ? ['🗑 Borrar este perfil'] : []),
    ];
    const { i } = await ask(p.name, options);
    if (i === 0) {
        const r = await ask('Cambiar el nombre', ['Guardar'], { input: p.name, mainFirst: true });
        if (r.i === 0 && r.value) renameProfile(p.id, r.value);
    }
    if (i === 1) {
        if (p.kids && !(await confirmPinDesktop('Quitar el perfil de peques'))) return;
        if (!p.kids && !(await kidsOk())) return;
        setProfileKids(p.id, !p.kids);
        if (p.id === activeProfileId()) {
            applyKidsFlag();
            if (!p.kids) lockParentalDesktop();
        }
    }
    if (i === 2) {
        const sure = await ask(`¿Borrar «${p.name}»?`, [`Sí, borrar «${p.name}»`], {
            text: 'Se borran sus favoritos, «Seguir viendo», historial, Mis equipos y recordatorios, en todos los aparatos.',
        });
        if (sure.i !== 0) return;
        if (p.id === activeProfileId()) {
            // Primero al perfil principal (recarga); luego se borra desde allí.
            await say('Cambia antes de perfil', 'Para borrar el perfil que estás usando, entra antes con otro.');
            return;
        }
        await deleteProfile(p.id);
    }
    if (i >= 0) void syncDesktop();
}

export async function manageProfilesDesktop(): Promise<void> {
    if (!(await adultOk('Cambiar los perfiles'))) return;
    for (;;) {
        const list = profiles();
        const canAdd = list.length < MAX_PROFILES;
        const { i } = await ask(
            'Perfiles',
            [
                ...list.map((p) => `${p.kids ? '👶 ' : ''}${p.name}${p.id === activeProfileId() ? ' (este)' : ''}`),
                ...(canAdd ? ['＋ Añadir perfil'] : []),
            ],
            { text: `Cada perfil tiene sus favoritos, «Seguir viendo» e historial. Hasta ${MAX_PROFILES} por cuenta.` }
        );
        if (i < 0) return;
        if (i === list.length) await addProfile();
        else await editProfile(list[i]);
    }
}

export async function chooseAutoDesktop(): Promise<void> {
    if (!(await adultOk('Cambiar esta opción'))) return;
    const list = profiles();
    const auto = autoProfile();
    const { i } = await ask(
        `Al abrir la app en este ${device()}`,
        [
            `${auto === null ? '✓ ' : ''}Preguntar «¿Quién está viendo?»`,
            ...list.map((p) => `${auto === p.id ? '✓ ' : ''}Entrar siempre como ${p.name}`),
        ],
        { text: `Solo cambia en este ${device()}.` }
    );
    if (i < 0) return;
    if (i === 0) return setAutoProfile(null);
    setAutoProfile(list[i - 1].id);
    await switchProfileDesktop(list[i - 1].id);
}

// ---------------------------------------------------------------- al abrir

/** La primera vez tras actualizar (cuenta sin perfiles): ofrece crearlos. */
async function offerProfiles(): Promise<void> {
    if (!introPending() || !(await whenQuiet('#zenit-update, .zpd-back, .zenit-who'))) return;
    if (!introPending()) return;
    markIntroDone();
    const { i } = await ask(INTRO_TITLE, ['Crear perfiles'], {
        cancelText: 'Ahora no',
        text: `${INTRO_TEXT} Si ahora no, puedes hacerlo cuando quieras en Ajustes → Acerca de → Perfiles.`,
        mainFirst: true,
    });
    if (i === 0) await manageProfilesDesktop();
}

/** Mac y Windows: al abrir, pregunta quién está viendo (si hace falta). */
export function installProfilesDesktop(): void {
    if (!zenitSyncs()) return;
    w.__zenitPicking = true;
    const oldKids = oldKidsModeOn();
    if (!oldKids) applyKidsFlag();
    window.addEventListener('zenit-profile-lost', () => {
        if (!w.__zenitPicking) void loadDesktopProfile().then(() => location.reload());
    });
    void (async () => {
        const before = activeProfileId();
        try {
            await Promise.race([fetchProfiles(), new Promise((r) => setTimeout(r, 5000))]);
        } catch {
            /* sin conexión: lo guardado en el ordenador */
        }
        if (oldKids) migrateOldKidsMode();
        // Tras una recarga (p. ej. al cambiar de perfil) se sigue con el que está
        // puesto: «Entrar siempre como…» solo vale al abrir la app.
        const id = sessionStorage.getItem(PICKED)
            ? activeProfileId()
            : await profileAtStart(async () => {
                  await waitParentalDesktop();
                  return confirmPinDesktop('Salir del perfil de peques');
              }, 'Ajustes → Acerca de → Perfiles');
        sessionStorage.setItem(PICKED, '1');
        if (id === before) {
            applyKidsFlag();
            if (activeProfile().kids) lockParentalDesktop();
            w.__zenitPicking = false;
            void offerProfiles();
            return;
        }
        // Antes de cambiar, sube lo último del perfil de antes.
        w.__zenitPicking = false;
        await flushDesktopSync();
        setActiveProfile(id);
        if (activeProfile().kids) lockParentalDesktop();
        await loadDesktopProfile();
        location.reload();
    })();
}
