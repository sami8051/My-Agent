// Pause background work (TASK-19B 5). The app remembers exactly what it
// switched off, so Resume turns on only that. The engine's `proactivePaused`
// is true until the owner turns proactive work on (it costs money), so that
// value alone never means "paused by the owner".

import type { Preferences, Schedule } from '../api/types.ts';

export const BACKGROUND_PAUSED_LINE = 'Background work is paused';
export const BACKGROUND_STOPS_TEXT =
  'Schedules, briefs and the agent’s own work stop until you resume.';
export const BACKGROUND_KEEPS_TEXT = 'Reminders you made keep ringing.';

export interface PauseRecord {
  /** The PC this pause belongs to. */
  serverUrl: string;
  /** Schedules this app switched off. */
  scheduleIds: string[];
  /** True when proactive work was on before the pause. */
  proactive: boolean;
}

export interface PauseStore {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  remove(): Promise<void>;
}

export interface PauseApi {
  getPreferences(): Promise<Partial<Preferences>>;
  patchPreferences(patch: { proactivePaused: boolean }): Promise<unknown>;
  getSchedules(): Promise<Schedule[]>;
  updateSchedule(id: string, body: { enabled: boolean; expectedRevision: number }): Promise<unknown>;
}

/** The pause of this PC, or null. A record of another PC or a broken one does not count. */
export async function readPause(store: PauseStore, serverUrl: string | null): Promise<PauseRecord | null> {
  try {
    const value = JSON.parse((await store.read()) ?? 'null') as Partial<PauseRecord> | null;
    if (!value || !serverUrl || value.serverUrl !== serverUrl || !Array.isArray(value.scheduleIds)) return null;
    return {
      serverUrl,
      scheduleIds: value.scheduleIds.filter((id): id is string => typeof id === 'string'),
      proactive: value.proactive === true,
    };
  } catch {
    return null;
  }
}

/** Switches off what runs now. The record is saved first, so a crash in between loses nothing. */
export async function pauseBackgroundWork(
  api: PauseApi,
  store: PauseStore,
  serverUrl: string,
): Promise<{ record: PauseRecord; failed: string[] }> {
  const present = await readPause(store, serverUrl);
  if (present) return { record: present, failed: [] };
  const proactive = (await api.getPreferences()).proactivePaused === false;
  const running = (await api.getSchedules()).filter((schedule) => schedule.enabled);
  const record: PauseRecord = { serverUrl, scheduleIds: running.map((schedule) => schedule.id), proactive };
  await store.write(JSON.stringify(record));
  if (proactive) await api.patchPreferences({ proactivePaused: true });
  const failed: string[] = [];
  for (const schedule of running) {
    try {
      await api.updateSchedule(schedule.id, { enabled: false, expectedRevision: schedule.revision });
    } catch {
      failed.push(schedule.title);
      record.scheduleIds = record.scheduleIds.filter((id) => id !== schedule.id);
    }
  }
  if (failed.length) await store.write(JSON.stringify(record));
  return { record, failed };
}

/** Turns on only what the pause switched off. What fails stays in the record for another try. */
export async function resumeBackgroundWork(
  api: PauseApi,
  store: PauseStore,
  serverUrl: string,
): Promise<{ record: PauseRecord | null; failed: string[] }> {
  const record = await readPause(store, serverUrl);
  if (!record) return { record: null, failed: [] };
  if (record.proactive) await api.patchPreferences({ proactivePaused: false });
  const failed: Schedule[] = [];
  for (const schedule of await api.getSchedules()) {
    if (schedule.enabled || !record.scheduleIds.includes(schedule.id)) continue;
    try {
      await api.updateSchedule(schedule.id, { enabled: true, expectedRevision: schedule.revision });
    } catch {
      failed.push(schedule);
    }
  }
  if (!failed.length) {
    await store.remove();
    return { record: null, failed: [] };
  }
  const left: PauseRecord = { serverUrl, scheduleIds: failed.map((schedule) => schedule.id), proactive: false };
  await store.write(JSON.stringify(left));
  return { record: left, failed: failed.map((schedule) => schedule.title) };
}
