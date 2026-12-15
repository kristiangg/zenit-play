/**
 * Zenit Play: la hora de verdad, aunque la tele tenga mal la hora o la zona.
 *
 * Algunas teles y cajas Android vienen con la zona horaria mal puesta (o el
 * reloj atrasado/adelantado) y entonces «acabas a las…» salía con una hora de
 * más. Se pregunta al panel la hora y la zona (la de la conexión a internet) y
 * se usan esas; si el panel no contesta, lo último que se supo (o la hora y
 * la zona de la tele).
 */
import { familyApi } from '../../../web/src/family-config';
import { withAppId } from '../../../web/src/zenit-app-id';
import { setDaySource, setNowSource, setTimeTextSource } from '../../../web/src/zenit-now';

const KEY = 'zenit.clock';

interface Clock {
    /** Lo que va adelantada (+) o atrasada (−) la tele, en ms. */
    offset: number;
    /** Zona horaria (p. ej. «Europe/Madrid»). */
    tz?: string;
}

let clock: Clock = read();

function read(): Clock {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Clock>;
        return {
            offset: Number.isFinite(saved.offset) ? Number(saved.offset) : 0,
            tz: validZone(saved.tz),
        };
    } catch {
        return { offset: 0 };
    }
}

function validZone(tz?: string): string | undefined {
    if (!tz) return undefined;
    try {
        new Intl.DateTimeFormat('es-ES', { timeZone: tz });
        return tz;
    } catch {
        return undefined;
    }
}

/** Ahora, corregido con la hora del panel. */
export function realNow(): number {
    return Date.now() - clock.offset;
}

/** «14:05» en la zona de verdad (o en la de la tele si no se sabe). */
export function clockText(ms: number): string {
    const date = new Date(ms);
    if (clock.tz) {
        try {
            return new Intl.DateTimeFormat('es-ES', {
                timeZone: clock.tz,
                hour: '2-digit',
                minute: '2-digit',
                hourCycle: 'h23',
            }).format(date);
        } catch {
            /* zona no soportada: la de la tele */
        }
    }
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** Día («2026-12-15») en la zona de verdad (o en la de la tele si no se sabe). */
export function dayText(ms: number): string {
    const date = new Date(ms);
    if (clock.tz) {
        try {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: clock.tz,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
            }).format(date);
        } catch {
            /* zona no soportada: la de la tele */
        }
    }
    return date.toDateString();
}

/** Pregunta la hora al panel (al arrancar y cada 6 horas). */
export function installClock(): void {
    // Deportes hoy y los recordatorios usan también esta hora.
    setNowSource(realNow);
    // Y las horas que se enseñan («empieza a las…»), en la zona de verdad.
    setTimeTextSource(clockText);
    setDaySource(dayText);
    const sync = async () => {
        const sent = Date.now();
        try {
            const res = await fetch(withAppId(familyApi('api/clock')), { cache: 'no-store' });
            const got = Date.now();
            const middle = (sent + got) / 2;
            const data = res.ok
                ? ((await res.json().catch(() => ({}))) as { now?: number; tz?: string })
                : {};
            const server = Number(data.now);
            const next: Clock = { offset: clock.offset, tz: validZone(data.tz) ?? clock.tz };
            // Diferencias de menos de un minuto no se notan en «acabas a las».
            if (Number.isFinite(server) && server > 0) {
                const offset = middle - server;
                next.offset = Math.abs(offset) < 60_000 ? 0 : offset;
            }
            clock = next;
            localStorage.setItem(KEY, JSON.stringify(clock));
            warnIfWrong();
        } catch {
            /* sin conexión: se queda lo último que se supo */
        }
    };
    void sync();
    setInterval(() => void sync(), 6 * 3600_000);
}

/** Minutos que la hora de la tele va por delante (+) o por detrás (−) de la de verdad. */
export function deviceSkewMinutes(): number {
    const now = Date.now();
    const device = new Date(now);
    const deviceMin = device.getHours() * 60 + device.getMinutes();
    const [h, m] = clockText(realNow()).split(':').map(Number);
    let diff = deviceMin - (h * 60 + m);
    if (diff > 720) diff -= 1440;
    if (diff < -720) diff += 1440;
    return diff;
}

/**
 * Si la tele tiene la hora mal (más de media hora), lo dice una vez al día:
 * la guía de programación usa la hora de la tele y saldría desplazada.
 */
function warnIfWrong(): void {
    const skew = deviceSkewMinutes();
    if (Math.abs(skew) < 30) return;
    const today = new Date(realNow()).toISOString().slice(0, 10);
    if (localStorage.getItem('zenit.clockWarned') === today) return;
    localStorage.setItem('zenit.clockWarned', today);
    const device = new Date();
    const deviceText = `${String(device.getHours()).padStart(2, '0')}:${String(device.getMinutes()).padStart(2, '0')}`;
    const box = document.createElement('div');
    box.className = 'zenit-fav-toast zenit-clock-warn';
    box.textContent = `La hora de esta tele está mal: marca las ${deviceText} y son las ${clockText(realNow())}. Arréglala en los ajustes de la tele: Fecha y hora → hora automática y zona horaria ${clock.tz === 'Atlantic/Canary' ? 'Canarias' : 'Madrid'}.`;
    document.body.append(box);
    setTimeout(() => box.remove(), 12_000);
}

/** Para Diagnóstico y pruebas. */
export function clockInfo(): Clock & { deviceZone: string } {
    let deviceZone = '';
    try {
        deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
        /* nada */
    }
    return { ...clock, deviceZone };
}
