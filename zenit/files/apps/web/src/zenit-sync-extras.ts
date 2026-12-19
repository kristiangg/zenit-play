/**
 * Zenit Play: lo que va además en el documento sincronizado de la cuenta
 * (tele, Mac y Windows): recordatorios y tiempo del modo peques de hoy.
 * Lo usan zenit-sync-desktop.ts y apps/tv/src/zenit/zenit-sync.ts.
 */
import {
    applyRemoteKids,
    kidsPrint,
    localKids,
    mergeKids,
    type KidsShared,
} from './zenit-kids-time';
import {
    applyRemoteReminders,
    localReminders,
    mergeReminders,
    remindersPrint,
    type ReminderEntries,
} from './zenit-reminders';
import {
    applyRemoteSimkl,
    localSimkl,
    mergeSimkl,
    simklPrint,
    type SimklShared,
} from './zenit-simkl';

export interface SyncExtras {
    /** Recordatorios (cada uno gana por su hora de cambio). */
    reminders?: ReminderEntries;
    /** Tiempo de hoy del modo peques, por aparato. */
    kids?: KidsShared;
    /** Vínculo con Simkl del perfil y lo ya enviado (zenit-simkl.ts). */
    simkl?: SimklShared;
}

export function localExtras(): SyncExtras {
    const reminders = localReminders();
    const kids = localKids();
    const simkl = localSimkl();
    return {
        ...(reminders ? { reminders } : {}),
        ...(kids ? { kids } : {}),
        ...(simkl ? { simkl } : {}),
    };
}

export function mergeExtras(a: SyncExtras, b: SyncExtras): SyncExtras {
    const reminders = mergeReminders(a.reminders, b.reminders);
    const kids = mergeKids(a.kids, b.kids);
    const simkl = mergeSimkl(a.simkl, b.simkl);
    return {
        ...(reminders ? { reminders } : {}),
        ...(kids ? { kids } : {}),
        ...(simkl ? { simkl } : {}),
    };
}

export function applyRemoteExtras(doc: SyncExtras): void {
    applyRemoteReminders(doc.reminders);
    applyRemoteKids(doc.kids);
    applyRemoteSimkl(doc.simkl);
}

export const extrasPrint = (doc: SyncExtras): string =>
    `${remindersPrint(doc.reminders)}#${kidsPrint(doc.kids)}#${simklPrint(doc.simkl)}`;

/** Cambios hechos aquí que hay que subir. */
export const EXTRAS_EVENTS = ['zenit-reminders-edited', 'zenit-kids-changed', 'zenit-simkl-changed'];
