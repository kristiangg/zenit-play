/**
 * Samsung por Media Station X: ver una película con subtítulos.
 *
 * La tele no da su reproductor (AVPlay) a una página abierta desde Media Station
 * X, y el <video> no enseña los subtítulos de dentro del fichero. Media Station X
 * sí tiene ese reproductor: se apunta en la tele qué película es, se vuelve atrás
 * y allí la abre `zenit/msx/puente.html`. Al salir, vuelve aquí y se apunta por
 * dónde iba. La dirección del vídeo no sale de la tele.
 */
import { UserDataStorage } from '@iptvnator/tv/data-access';
import { recordProgress } from '@iptvnator/tv/util';
import { netToast } from './zenit-failover';

const JOB = 'zenit.msx.ver';
const DONE = 'zenit.msx.visto';
/** Lo visto hace más de un día ya no se toca. */
const KEEP_MS = 24 * 60 * 60 * 1000;

export interface MsxJob {
    url: string;
    id: string;
    title: string;
    seconds: number;
    /** Idioma que se está oyendo y el de los subtítulos, si se saben. */
    audio: string;
    subs: string;
}

interface Seen {
    id: string;
    seconds: number;
    duration: number;
    ended: boolean;
    at: number;
}

/** Se ha entrado por Media Station X, y su dirección ya sabe volver (teles/worker.js). */
export const fromMsx = () =>
    /[?&]msx=1\b/.test(location.search) && history.length > 1;

/** Deja apuntado qué ver y vuelve a Media Station X. false: no se ha movido de aquí. */
export async function openInMsx(job: MsxJob): Promise<boolean> {
    try {
        localStorage.setItem(JOB, JSON.stringify({ ...job, at: Date.now() }));
        const { ok } = await fetch('/msx/vuelvo', { cache: 'no-store' });
        if (!ok) throw new Error('sin aviso');
    } catch {
        localStorage.removeItem(JOB);
        netToast(
            'No se ha podido abrir con subtítulos. Prueba otra vez.',
            6000
        );
        return false;
    }
    setTimeout(() => {
        // Sigue aquí: esta tele no ha vuelto.
        localStorage.removeItem(JOB);
        netToast('Esta tele no deja abrirlo con subtítulos.', 6000);
    }, 6000);
    history.back();
    return true;
}

/** Al volver: por dónde iba lo que se ha visto allí. Antes de pintar la app. */
export async function backFromMsx(): Promise<void> {
    let seen: Seen | null = null;
    try {
        seen = JSON.parse(localStorage.getItem(DONE) || 'null') as Seen | null;
        localStorage.removeItem(DONE);
        localStorage.removeItem(JOB);
    } catch {
        return;
    }
    if (!seen?.id || Date.now() - seen.at > KEEP_MS) return;
    const { id, seconds, duration, ended, at } = seen;
    const storage = new UserDataStorage();
    try {
        const data = await storage.read();
        const before =
            data.positions[id] ?? data.history.find((p) => p.item.id === id);
        if (!before || before.updated > at) return;
        const watched = ended || (duration > 0 && seconds / duration > 0.95);
        await storage.write(
            recordProgress(data, {
                item: before.item,
                seconds,
                duration: duration || before.duration,
                updated: at,
                revision: before.revision,
                ...(watched ? { watched: true } : {}),
            })
        );
    } catch {
        /* se queda por donde iba */
    } finally {
        storage.close();
    }
}
