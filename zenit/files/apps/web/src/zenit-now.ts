/**
 * Zenit Play: «ahora» para las cosas que dependen de la hora de verdad
 * (Deportes hoy y recordatorios).
 *
 * Por defecto es la hora del aparato. La tele la cambia por la del panel
 * (`zenit-clock.ts`, `realNow()`), porque hay teles con el reloj desplazado y
 * entonces un partido que ya ha empezado no salía «En directo» o un
 * recordatorio avisaba tarde.
 */
let source: () => number = () => Date.now();

export function appNow(): number {
    const v = source();
    return Number.isFinite(v) ? v : Date.now();
}

export function setNowSource(fn: () => number): void {
    source = fn;
}

/**
 * «20:45» de una hora dada, en la zona de verdad. Por defecto la del aparato;
 * la tele la cambia por la zona del panel (`clockText`), porque en teles con la
 * zona mal un aviso decía «empieza a las 21:50» de un partido de las 20:50.
 */
let timeText: (ms: number) => string = (ms) => {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function appTimeText(ms: number): string {
    try {
        const t = timeText(ms);
        if (/^\d\d:\d\d$/.test(t)) return t;
    } catch {
        /* lo de abajo */
    }
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function setTimeTextSource(fn: (ms: number) => string): void {
    timeText = fn;
}

/** Día (AAAA-MM-DD) de una hora, en la misma zona que `appTimeText`. */
let dayText: (ms: number) => string = (ms) => new Date(ms).toDateString();

export function appDay(ms: number): string {
    try {
        return dayText(ms);
    } catch {
        return new Date(ms).toDateString();
    }
}

export function setDaySource(fn: (ms: number) => string): void {
    dayText = fn;
}
