/**
 * Zenit Play en el iPhone y el iPad: esta misma interfaz abierta como web desde
 * la pantalla de inicio, sin App Store. Va por **http** a propósito (Safari no
 * deja cargar los canales, que son http, desde una página https): la sirve el
 * Worker `zenit-iphone` y el iPhone habla directamente con el panel y con el
 * proveedor. Por http el navegador no da `crypto.subtle` ni `randomUUID`.
 */
import { installSubtle } from '../../tv/src/zenit/zenit-subtle';
import { installIphoneFullscreen } from './zenit-iphone-fullscreen';

/** Vive en `iphone.verzenit.com` (o `iphone.<algo>` para probar). */
export function isZenitIphone(): boolean {
    return typeof location !== 'undefined' && /^iphone\./.test(location.hostname);
}

/** Lo primero de todo al arrancar, antes de entrar con el usuario. */
export function installZenitIphone(): void {
    if (!isZenitIphone()) return;
    installSubtle();
    installRandomUuid();
    (window as unknown as Record<string, unknown>)['__zenitIphone'] = { audioLanguage, subtitles };
    document.documentElement.classList.add('zenit-iphone');
    homeScreen();
    installIphoneFullscreen();
    allowSound();
}

function installRandomUuid(): void {
    if (typeof crypto.randomUUID === 'function') return;
    Object.defineProperty(crypto, 'randomUUID', {
        configurable: true,
        value: () => {
            const b = crypto.getRandomValues(new Uint8Array(16));
            b[6] = (b[6] & 0x0f) | 0x40;
            b[8] = (b[8] & 0x3f) | 0x80;
            const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
            return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
        },
    });
}

/** Lo de Ajustes → Reproducción (zenit-language-settings.component.ts). */
function language(): { audioLang?: string; subMode?: string; subLang?: string } {
    try {
        const user = localStorage.getItem('family.user') ?? '';
        const id = localStorage.getItem(`zenit.profile:${user}`) ?? '';
        const key = id ? `zenit.language:${user}~${id}` : 'zenit.language';
        return JSON.parse(localStorage.getItem(key) || '{}');
    } catch {
        return {};
    }
}
const audioLanguage = () => language().audioLang ?? 'es';
const subtitles = () => {
    const { subMode, subLang } = language();
    return { mode: subMode ?? 'forced', language: subLang ?? 'es' };
};

/** Se abre sin las barras de Safari, con su nombre, y deja libre la franja de la hora. */
function homeScreen(): void {
    const meta = (name: string, content: string) => {
        const node =
            document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`) ??
            document.head.appendChild(document.createElement('meta'));
        node.name = name;
        node.content = content;
    };
    meta('apple-mobile-web-app-capable', 'yes');
    meta('apple-mobile-web-app-title', 'Zenit Play');
    meta('apple-mobile-web-app-status-bar-style', 'default');
    // Sin esto, la ventana de compartir de Safari enseña un cartel cualquiera.
    const image = document.head.appendChild(document.createElement('meta'));
    image.setAttribute('property', 'og:image');
    image.content = new URL('assets/icons/android-chrome-512x512.png', document.baseURI).href;
}

/**
 * Safari solo deja que un vídeo suene si se arranca con el dedo en la pantalla, y
 * aquí el reproductor aparece un poco después del toque. Con cada toque se deja
 * preparado un <video> ya autorizado y es el que recibe el próximo reproductor.
 */
function allowSound(): void {
    const create = document.createElement.bind(document);
    let ready: HTMLVideoElement | null = null;
    const prepare = () => {
        if (ready) return;
        const video = create('video');
        video.playsInline = true;
        video.play().catch(() => undefined);
        video.pause();
        ready = video;
    };
    for (const name of ['touchend', 'click'])
        document.addEventListener(name, prepare, { capture: true, passive: true });
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
        if (tag !== 'video' || !ready) return create(tag, options);
        const video = ready;
        ready = null;
        return video;
    }) as typeof document.createElement;
}
