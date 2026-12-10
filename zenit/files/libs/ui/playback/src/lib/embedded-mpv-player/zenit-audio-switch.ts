import { signal } from '@angular/core';
import type {
    EmbeddedMpvAudioTrack,
    EmbeddedMpvSession,
} from '@iptvnator/shared/interfaces';

/**
 * Zenit Play: aviso y vuelta atrás al cambiar de pista de audio en MPV.
 *
 * Muchos proveedores emiten varias pistas de audio (qha, qhb, qla...) y
 * algunas van vacías. Al elegir una vacía, MPV se queda esperando sonido.
 * Este vigilante muestra "Cambiando el audio…" mientras tanto y, si la pista
 * no trae sonido en unos segundos, vuelve sola a la última que sí sonaba.
 *
 * Solo se vuelve atrás cuando el motor informa del audio que decodifica
 * (stats.audioChannels / audioBitrateBps). Si no lo informa, se muestra el
 * aviso un momento y no se toca nada.
 */

export type ZenitAudioNoticeKind = 'switching' | 'silent' | 'restoring';

export interface ZenitAudioNotice {
    kind: ZenitAudioNoticeKind;
    text: string;
}

const SILENT_AFTER_MS = 4500;
const RESTORE_GIVE_UP_MS = 9000;
const NO_STATS_NOTICE_MS = 2500;
const STALE_STATS_GRACE_MS = 1500;

/** Pistas detectadas sin sonido, por emisión: `${streamUrl}::${trackId}`. */
const silentTracks = signal<ReadonlySet<string>>(new Set());

function silentKey(streamUrl: string, trackId: number): string {
    return `${streamUrl}::${trackId}`;
}

export function zenitIsSilentTrack(
    session: Pick<EmbeddedMpvSession, 'streamUrl'> | null | undefined,
    trackId: number
): boolean {
    const set = silentTracks();
    return !!session && set.has(silentKey(session.streamUrl, trackId));
}

function markSilent(streamUrl: string, trackId: number): void {
    const next = new Set(silentTracks());
    next.add(silentKey(streamUrl, trackId));
    silentTracks.set(next);
}

function unmarkSilent(streamUrl: string, trackId: number): void {
    const key = silentKey(streamUrl, trackId);
    if (!silentTracks().has(key)) return;
    const next = new Set(silentTracks());
    next.delete(key);
    silentTracks.set(next);
}

function hasAudio(session: EmbeddedMpvSession): boolean {
    const stats = session.stats;
    if (!stats) return false;
    return (
        !!stats.audioChannels?.trim() ||
        (typeof stats.audioBitrateBps === 'number' &&
            stats.audioBitrateBps > 0)
    );
}

function reportsAudioStats(session: EmbeddedMpvSession): boolean {
    const stats = session.stats;
    return (
        !!stats &&
        (stats.audioChannels !== undefined ||
            stats.audioBitrateBps !== undefined ||
            stats.audioCodec !== undefined)
    );
}

export class ZenitAudioSwitchWatcher {
    readonly notice = signal<ZenitAudioNotice | null>(null);

    private streamKey: string | null = null;
    private currentTrackId: number | null = null;
    private lastGoodTrackId: number | null = null;
    private statsSupported = false;

    private switching = false;
    private restoring = false;
    private targetTrackId: number | null = null;
    private startedAt = 0;
    private sawGap = false;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private latest: EmbeddedMpvSession | null = null;

    constructor(
        private readonly setAudioTrack: (trackId: number) => Promise<void>,
        private readonly labelFor: (
            track: EmbeddedMpvAudioTrack,
            index: number
        ) => string
    ) {}

    observe(session: EmbeddedMpvSession | null): void {
        this.latest = session;
        if (!session || session.status === 'closed') {
            this.reset(null);
            return;
        }

        const key = `${session.id}|${session.streamUrl}`;
        if (key !== this.streamKey) {
            this.reset(key);
        }

        if (reportsAudioStats(session)) this.statsSupported = true;

        const trackId = session.selectedAudioTrackId;
        const audible = hasAudio(session);

        if (trackId !== this.currentTrackId) {
            const previous = this.currentTrackId;
            this.currentTrackId = trackId;
            if (previous === null || trackId === null) {
                // Primera pista de la emisión (o sin audio): es la base.
                if (trackId !== null && audible) this.lastGoodTrackId = trackId;
                return;
            }
            if (this.restoring && trackId === this.lastGoodTrackId) {
                // Es nuestra propia vuelta atrás: seguimos esperando sonido.
                this.targetTrackId = trackId;
                this.startedAt = Date.now();
                this.sawGap = !audible;
                return;
            }
            if (this.lastGoodTrackId === null && !this.switching) {
                this.lastGoodTrackId = previous;
            }
            this.beginSwitch(session, trackId);
            this.sawGap = !audible;
            return;
        }

        if (!this.switching) {
            if (trackId !== null && audible) this.lastGoodTrackId = trackId;
            return;
        }

        if (!audible) {
            this.sawGap = true;
            return;
        }

        const settled =
            this.sawGap || Date.now() - this.startedAt >= STALE_STATS_GRACE_MS;
        if (settled && session.status === 'playing') {
            this.finishOk(session);
        }
    }

    dispose(): void {
        this.clearTimer();
        this.notice.set(null);
    }

    private beginSwitch(session: EmbeddedMpvSession, trackId: number): void {
        this.clearTimer();
        this.switching = true;
        this.restoring = false;
        this.targetTrackId = trackId;
        this.startedAt = Date.now();
        this.sawGap = false;
        this.notice.set({
            kind: 'switching',
            text: `Cambiando el audio a ${this.describe(session, trackId)}…`,
        });

        const wait = this.statsSupported ? SILENT_AFTER_MS : NO_STATS_NOTICE_MS;
        this.timer = setTimeout(() => this.onTimeout(), wait);
    }

    private onTimeout(): void {
        this.timer = null;
        const session = this.latest;
        if (!this.switching || !session) return;

        if (!this.statsSupported) {
            // El motor no dice si hay sonido: solo quitamos el aviso.
            this.switching = false;
            this.notice.set(null);
            return;
        }

        if (this.restoring) {
            // Tampoco vuelve el sonido en la anterior: no insistimos más.
            this.switching = false;
            this.restoring = false;
            this.notice.set(null);
            return;
        }

        if (session.status === 'paused') {
            // En pausa no se decodifica audio: no podemos saberlo.
            this.switching = false;
            this.notice.set(null);
            return;
        }

        const silentId = this.targetTrackId;
        const back = this.lastGoodTrackId;
        if (silentId !== null) markSilent(session.streamUrl, silentId);

        if (back === null || back === silentId) {
            this.switching = false;
            this.notice.set({
                kind: 'silent',
                text: 'Esta pista no tiene sonido ahora mismo. Prueba con otra.',
            });
            this.timer = setTimeout(() => {
                this.timer = null;
                this.notice.set(null);
            }, 4000);
            return;
        }

        this.restoring = true;
        this.startedAt = Date.now();
        this.sawGap = false;
        this.notice.set({
            kind: 'restoring',
            text: `Esta pista no tiene sonido. Volviendo a ${this.describe(
                session,
                back
            )}…`,
        });
        this.timer = setTimeout(() => this.onTimeout(), RESTORE_GIVE_UP_MS);
        void this.setAudioTrack(back).catch(() => {
            this.switching = false;
            this.restoring = false;
            this.notice.set(null);
        });
    }

    private finishOk(session: EmbeddedMpvSession): void {
        this.clearTimer();
        const trackId = session.selectedAudioTrackId;
        if (trackId !== null) {
            this.lastGoodTrackId = trackId;
            unmarkSilent(session.streamUrl, trackId);
        }
        this.switching = false;
        this.restoring = false;
        this.targetTrackId = null;
        this.notice.set(null);
    }

    private describe(session: EmbeddedMpvSession, trackId: number): string {
        const index = session.audioTracks.findIndex((t) => t.id === trackId);
        if (index < 0) return `la pista ${trackId}`;
        return `«${this.labelFor(session.audioTracks[index], index)}»`;
    }

    private reset(key: string | null): void {
        this.clearTimer();
        this.streamKey = key;
        this.currentTrackId = null;
        this.lastGoodTrackId = null;
        this.statsSupported = false;
        this.switching = false;
        this.restoring = false;
        this.targetTrackId = null;
        this.sawGap = false;
        this.notice.set(null);
    }

    private clearTimer(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }
}

// ---------------------------------------------------------------------------
// Nombres de pista más claros
// ---------------------------------------------------------------------------

const LANGUAGE_NAMES: Record<string, string> = {
    spa: 'Español',
    es: 'Español',
    esp: 'Español',
    cat: 'Catalán',
    ca: 'Catalán',
    glg: 'Gallego',
    eus: 'Euskera',
    baq: 'Euskera',
    eng: 'Inglés',
    en: 'Inglés',
    fra: 'Francés',
    fre: 'Francés',
    fr: 'Francés',
    deu: 'Alemán',
    ger: 'Alemán',
    de: 'Alemán',
    ita: 'Italiano',
    it: 'Italiano',
    por: 'Portugués',
    pt: 'Portugués',
    ara: 'Árabe',
    ar: 'Árabe',
    rus: 'Ruso',
    ru: 'Ruso',
    tur: 'Turco',
    nld: 'Neerlandés',
    dut: 'Neerlandés',
    pol: 'Polaco',
    ron: 'Rumano',
    rum: 'Rumano',
    jpn: 'Japonés',
    kor: 'Coreano',
    zho: 'Chino',
    chi: 'Chino',
    mul: 'Varios idiomas',
    und: 'Sin idioma',
};

/** qaa–qtz son códigos "de uso local": el proveedor les da el sentido. */
const LOCAL_USE_CODE = /^q[a-t][a-z]$/i;

/**
 * Devuelve un nombre legible, o null para usar el de IPTVnator.
 * `qha` → "Audio 2 (qha)", `spa` → "Español".
 */
export function zenitAudioName(
    track: EmbeddedMpvAudioTrack,
    index: number
): string | null {
    const title = track.title?.trim() ?? '';
    const language = track.language?.trim() ?? '';
    const n = index + 1;

    const raw = title || language;
    if (!raw) return null;

    if (LOCAL_USE_CODE.test(raw)) {
        return `Audio ${n} (${raw.toLowerCase()})`;
    }

    if (!title) {
        const name = LANGUAGE_NAMES[language.toLowerCase()];
        if (name) return name;
    }
    return null;
}
