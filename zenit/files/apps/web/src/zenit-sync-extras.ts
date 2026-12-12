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

export interface SyncExtras {
    /** Recordatorios (cada uno gana por su hora de cambio). */
    reminders?: ReminderEntries;
    /** Tiempo de hoy del modo peques, por aparato. */
    kids?: KidsShared;
}

export function localExtras(): SyncExtras {
    const reminders = localReminders();
    const kids = localKids();
    return { ...(reminders ? { reminders } : {}), ...(kids ? { kids } : {}) };
}

export function mergeExtras(a: SyncExtras, b: SyncExtras): SyncExtras {
    const reminders = mergeReminders(a.reminders, b.reminders);
    const kids = mergeKids(a.kids, b.kids);
    return { ...(reminders ? { reminders } : {}), ...(kids ? { kids } : {}) };
}

export function applyRemoteExtras(doc: SyncExtras): void {
    applyRemoteReminders(doc.reminders);
    applyRemoteKids(doc.kids);
}

export const extrasPrint = (doc: SyncExtras): string =>
    `${remindersPrint(doc.reminders)}#${kidsPrint(doc.kids)}`;

/** Cambios hechos aquí que hay que subir. */
export const EXTRAS_EVENTS = ['zenit-reminders-edited', 'zenit-kids-changed'];
