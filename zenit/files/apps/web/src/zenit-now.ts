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
