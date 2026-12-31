// Compares the notifications we want with the ones already scheduled on the phone.
// Only matching identifiers stay: a second sync changes nothing.

export const MESSAGE_IDENTIFIER_PREFIX = 'msg:';

export interface NotificationDiff {
  /** Identifiers already on the phone that are no longer wanted. */
  cancel: string[];
  /** Identifiers that must be scheduled now. */
  add: string[];
}

/**
 * Compares wanted identifiers and scheduled identifiers with a shared prefix.
 * Scheduled entries with another prefix (for example message notifications)
 * are left alone.
 */
export function diffScheduled(
  wantedIdentifiers: string[],
  scheduledIdentifiers: string[],
  prefix: string,
): NotificationDiff {
  const wanted = new Set(wantedIdentifiers);
  const scheduled = new Set(scheduledIdentifiers);
  const cancel = scheduledIdentifiers.filter(
    (identifier) => identifier.startsWith(prefix) && !wanted.has(identifier),
  );
  const add = wantedIdentifiers.filter(
    (identifier) => !scheduled.has(identifier) || cancel.includes(identifier),
  );
  return { cancel: [...new Set(cancel)], add: [...new Set(add)] };
}

/**
 * After a force stop Android drops every alarm of the app, while the library
 * still lists them. The first foreground sync of a process schedules every
 * wanted reminder again; later syncs keep using the difference.
 */
export function chooseReminderDiff(
  wantedIdentifiers: string[],
  scheduledIdentifiers: string[],
  rescheduleAll: boolean,
): NotificationDiff {
  if (!rescheduleAll) return diffScheduled(wantedIdentifiers, scheduledIdentifiers, 'rem:');
  const wanted = new Set(wantedIdentifiers);
  const cancel = scheduledIdentifiers.filter(
    (identifier) => identifier.startsWith('rem:') && !wanted.has(identifier),
  );
  return { cancel: [...new Set(cancel)], add: [...new Set(wantedIdentifiers)] };
}

/** True for the first sync in this process with the app in front. */
export function shouldRescheduleAllReminders(options: {
  firstForegroundSyncDone: boolean;
  inFront: boolean;
  fromBackground: boolean;
}): boolean {
  return options.inFront && !options.fromBackground && !options.firstForegroundSyncDone;
}

export function isReminderNotificationId(identifier: string): boolean {
  return identifier.startsWith('rem:') || identifier.startsWith('todo:');
}

/** All reminder alarms (reminders, to-dos and the daily line), never messages or jobs. */
export function reminderNotificationIds(identifiers: string[]): string[] {
  return identifiers.filter(isReminderNotificationId);
}

export function reminderIdentifiers(identifiers: string[]): string[] {
  return identifiers.filter((identifier) => identifier.startsWith('rem:'));
}

/** A missing /reminders?full=1 on an older server falls back to the legacy reminder list. */
export function shouldFallBackToLegacyReminders(failure: unknown): boolean {
  if (!failure || typeof failure !== 'object') return false;
  const value = failure as { kind?: unknown; status?: unknown };
  return value.status === 404 || value.kind === 'not_set_up';
}

/** A higher My apps revision asks for one more reminder sync. */
export function shouldSyncOnRevision(previous: number, next: number): boolean {
  return Number.isFinite(previous) && Number.isFinite(next) && next > previous;
}

export function messageIdentifiers(identifiers: string[]): string[] {
  return identifiers.filter((identifier) => identifier.startsWith(MESSAGE_IDENTIFIER_PREFIX));
}

export interface SyncSession {
  baseUrl: string;
  token: string;
}

export interface SyncIdentity {
  generation: number;
  session: SyncSession | null;
}

/**
 * A sync may only schedule or write while its own session and generation are
 * still current. After sign-out (no session) or a new sign-in (new generation
 * or session) every stale sync stops.
 */
export function syncStillCurrent(start: SyncIdentity, current: SyncIdentity): boolean {
  if (!start.session || !current.session) return false;
  if (start.generation !== current.generation) return false;
  return start.session.baseUrl === current.session.baseUrl && start.session.token === current.session.token;
}
