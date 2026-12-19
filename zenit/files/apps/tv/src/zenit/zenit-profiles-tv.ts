/**
 * Zenit Play (Android TV / Fire TV): perfiles de la cuenta.
 *
 * - Al abrir: «¿Quién está viendo?» si hay 2 o más perfiles (salvo que esta
 *   tele entre siempre con uno).
 * - Mi cuenta → Perfil: cambiar de perfil, crear, renombrar, borrar, hacer
 *   un perfil de peques y qué hacer al abrir.
 *
 * La lógica común está en apps/web/src/zenit-profiles.ts.
 */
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
    needsPicker,
    oldKidsModeOn,
    pickProfile,
    profiles,
    renameProfile,
    setActiveProfile,
    setAutoProfile,
    setProfileKids,
    type Profile,
    whenQuiet,
} from '../../../web/src/zenit-profiles';
import { button, dialog, line } from './zenit-downloads';
import { askPin, choose, createPin, currentOrg, lockNow, promptText } from './zenit-org';
import { flushSync, loadProfileData, sync } from './zenit-sync';

const w = window as unknown as {
    __zenitPicking?: boolean;
    __zenitProfiles?: unknown;
};

/** Aviso con «Vale». Espera a que se cierre (si no, la lista de perfiles se abría encima y lo tapaba). */
function message(title: string, text: string): Promise<void> {
    return new Promise((resolve) => {
        const { body, close } = dialog(title);
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            observer.disconnect();
            resolve();
        };
        // También se cierra con Atrás o con «Cerrar».
        const observer = new MutationObserver(() => !body.isConnected && finish());
        observer.observe(document.body, { childList: true });
        body.append(
            line(text),
            button('Vale', () => {
                close();
                finish();
            })
        );
        (body.querySelector('button') as HTMLElement | null)?.focus();
    });
}

/** Desde un perfil de peques hace falta el PIN para tocar perfiles. */
async function adultOk(reason: string): Promise<boolean> {
    return !activeProfile().kids || askPin(reason);
}

/** Lo que hace falta para un perfil de peques: categorías marcadas y PIN. */
async function kidsReady(): Promise<boolean> {
    if (!Object.keys(currentOrg().kidsCats ?? {}).length) {
        await message(
            'Faltan las categorías de peques',
            'Un perfil de peques solo enseña las categorías que tú elijas, y aún no hay ninguna. ' +
                'Ve a Ajustes → Organizar y control parental, marca con «👶 Peques» las categorías que pueden ' +
                'ver los niños y vuelve aquí para crear el perfil.'
        );
        return false;
    }
    return !!currentOrg().pin || createPin();
}

/** Espera a que la tele haya cargado sus datos guardados. */
async function waitRepo(): Promise<void> {
    for (let i = 0; i < 120; i++) {
        const repo = (window as unknown as { __zenitRepo?: { loaded?: boolean } }).__zenitRepo;
        if (repo && (repo as unknown as { loaded: boolean }).loaded) return;
        await new Promise((r) => setTimeout(r, 500));
    }
}

/** Cambia el perfil de esta tele y carga sus favoritos y «Seguir viendo». */
export async function switchProfile(id: string): Promise<boolean> {
    const from = activeProfile();
    if (id === from.id) return true;
    if (from.kids && !(await askPin('Introduce el PIN para salir del perfil de peques'))) return false;
    if (!(await flushSync())) {
        await message(
            'Sin conexión',
            'No se puede cambiar de perfil sin conexión a internet: inténtalo dentro de un momento.'
        );
        return false;
    }
    setActiveProfile(id);
    if (activeProfile().kids) lockNow();
    await loadProfileData();
    return true;
}

async function changeProfile(): Promise<void> {
    if (profiles().length < 2) return;
    const id = await pickProfile();
    await switchProfile(id);
}

async function addProfile(): Promise<void> {
    if (profiles().length >= MAX_PROFILES) {
        await message('Perfiles', `Como mucho puede haber ${MAX_PROFILES} perfiles por cuenta.`);
        return;
    }
    const name = await promptText('Nombre del perfil nuevo');
    if (!name?.trim()) return;
    const kind = await choose('¿Qué tipo de perfil?', ['Normal', '👶 De peques'], `Perfil «${name.trim()}».`);
    if (kind < 0) return;
    if (kind === 1 && !(await kidsReady())) return;
    createProfile(name, kind === 1);
    void sync();
}

async function editProfile(p: Profile): Promise<void> {
    const options = [
        '✎ Cambiar el nombre',
        p.kids ? 'Quitar «de peques»' : '👶 Hacer perfil de peques',
        ...(p.id ? ['🗑 Borrar este perfil'] : []),
    ];
    const i = await choose(p.name, options);
    if (i === 0) {
        const name = await promptText('Cambiar el nombre', p.name);
        if (name?.trim()) renameProfile(p.id, name);
    }
    if (i === 1) {
        if (p.kids && !(await askPin('Introduce el PIN para quitar el perfil de peques'))) return;
        if (!p.kids && !(await kidsReady())) return;
        setProfileKids(p.id, !p.kids);
        if (p.id === activeProfileId()) {
            applyKidsFlag();
            if (!p.kids) lockNow();
        }
    }
    if (i === 2) {
        const sure = await choose(
            `¿Borrar «${p.name}»?`,
            [`Sí, borrar «${p.name}»`, 'Cancelar'],
            'Se borran sus favoritos, «Seguir viendo», historial, Mis equipos y recordatorios, en todos los aparatos.'
        );
        if (sure !== 0) return;
        if (p.id === activeProfileId() && !(await switchProfile(''))) return;
        await deleteProfile(p.id);
    }
    if (i >= 0) void sync();
}

async function manageProfiles(): Promise<void> {
    if (!(await adultOk('Introduce el PIN para cambiar los perfiles'))) return;
    for (;;) {
        const list = profiles();
        const options = list.map((p) => `${p.kids ? '👶 ' : ''}${p.name}${p.id === activeProfileId() ? ' (este)' : ''}`);
        const canAdd = list.length < MAX_PROFILES;
        const i = await choose(
            'Perfiles',
            [...options, ...(canAdd ? ['＋ Añadir perfil'] : [])],
            `Cada perfil tiene sus favoritos, «Seguir viendo» e historial. Hasta ${MAX_PROFILES} por cuenta.`
        );
        if (i < 0) return;
        if (i === list.length) await addProfile();
        else await editProfile(list[i]);
    }
}

async function chooseAuto(): Promise<void> {
    if (!(await adultOk('Introduce el PIN para cambiar esta opción'))) return;
    const list = profiles();
    const auto = autoProfile();
    const i = await choose(
        'Al abrir la app en esta tele',
        [
            `${auto === null ? '✓ ' : ''}Preguntar «¿Quién está viendo?»`,
            ...list.map((p) => `${auto === p.id ? '✓ ' : ''}Entrar siempre como ${p.name}`),
        ],
        'Solo cambia en esta tele.'
    );
    if (i < 0) return;
    if (i === 0) {
        setAutoProfile(null);
        return;
    }
    const target = list[i - 1];
    setAutoProfile(target.id);
    await switchProfile(target.id);
}

/** La primera vez tras actualizar (cuenta sin perfiles): ofrece crearlos. */
async function offerProfiles(): Promise<void> {
    if (!introPending() || !(await whenQuiet('.tv-dialog-backdrop, .zenit-who'))) return;
    if (!introPending()) return;
    markIntroDone();
    const i = await choose(
        INTRO_TITLE,
        ['Crear perfiles', 'Ahora no'],
        `${INTRO_TEXT} Si ahora no, puedes hacerlo cuando quieras en Mi cuenta → Perfil.`
    );
    if (i === 0) await manageProfiles();
}

/** Para Mi cuenta (libs/tv/feature/src/zenit-account.tsx). */
function state() {
    const auto = autoProfile();
    return {
        list: profiles(),
        active: activeProfile(),
        autoName: auto === null ? '' : (profiles().find((p) => p.id === auto)?.name ?? ''),
    };
}

/**
 * Al arrancar: baja la lista de perfiles y, si hace falta, pregunta quién
 * está viendo. Mientras tanto la sincronización espera (__zenitPicking).
 */
export function installProfilesTv(): void {
    w.__zenitProfiles = { state, change: changeProfile, manage: manageProfiles, chooseAuto };
    w.__zenitPicking = true;
    // El modo peques de antes sigue puesto hasta pasarlo a perfil (abajo).
    const oldKids = oldKidsModeOn();
    if (!oldKids) applyKidsFlag();
    window.addEventListener('zenit-profile-lost', () => {
        if (!w.__zenitPicking) void loadProfileData();
    });
    void (async () => {
        const before = activeProfileId();
        try {
            await Promise.race([fetchProfiles(), new Promise((r) => setTimeout(r, 5000))]);
        } catch {
            /* sin conexión: se usa lo guardado en la tele */
        }
        if (oldKids) migrateOldKidsMode();
        const auto = autoProfile();
        let id = activeProfileId();
        if (needsPicker()) id = await pickProfile();
        else if (auto !== null) id = auto;
        if (id !== before) {
            // Antes de cambiar, sube lo último del perfil de antes.
            await waitRepo();
            await flushSync().catch(() => false);
            setActiveProfile(id);
        } else applyKidsFlag();
        if (activeProfile().kids) lockNow();
        w.__zenitPicking = false;
        if (id !== before) await loadProfileData();
        void offerProfiles();
    })();
}
