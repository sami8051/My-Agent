// Phone tools policy, preferences and audit log (Feature #6, version 1.9.5).
// Pure logic only: Calendar, Alarms & timers and Health Connect are all OFF by
// default. Health Connect is strictly read-only and its data is never stored
// on the PC or on the phone.

export type PhoneToolKind = 'calendar' | 'alarms' | 'health';
export type PhoneToolMode = 'ask' | 'allow';

export interface PhoneToolPref {
  enabled: boolean;
  mode: PhoneToolMode;
}

export type PhoneToolsPrefs = Record<PhoneToolKind, PhoneToolPref>;

export interface PhoneToolLogEntry {
  id: string;
  at: string;
  tool: PhoneToolKind;
  action: string;
  summary: string;
  outcome: 'allowed' | 'denied' | 'asked' | 'unavailable';
  detail?: string;
}

export const PHONE_TOOL_KINDS: readonly PhoneToolKind[] = ['calendar', 'alarms', 'health'];

export const DEFAULT_PHONE_TOOLS_PREFS: PhoneToolsPrefs = {
  calendar: { enabled: false, mode: 'ask' },
  alarms: { enabled: false, mode: 'ask' },
  health: { enabled: false, mode: 'ask' },
};

export const MAX_PHONE_TOOL_LOG = 100;

/** Calendar event limits: notes length, sane year range and maximum length. */
export const MAX_CALENDAR_NOTES_LENGTH = 2000;
export const MIN_CALENDAR_TIME_MS = Date.UTC(2000, 0, 1);
export const MAX_CALENDAR_TIME_MS = Date.UTC(2100, 11, 31, 23, 59, 59, 999);
export const MAX_CALENDAR_DURATION_MS = 366 * 24 * 60 * 60 * 1000;

export const HEALTH_PRIVACY_NOTE =
  'Off by default. Health data is read only when you allow it and is never stored on your PC.';

function normalizePref(raw: unknown): PhoneToolPref {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    enabled: data.enabled === true,
    mode: data.mode === 'allow' ? 'allow' : 'ask',
  };
}

/** Reads saved preferences defensively: anything unknown falls back to OFF + ask. */
export function normalizePhoneToolsPrefs(raw: unknown): PhoneToolsPrefs {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    calendar: normalizePref(data.calendar),
    alarms: normalizePref(data.alarms),
    health: normalizePref(data.health),
  };
}

/**
 * Decides what to do for one tool request. Off always denies. Health Connect
 * denies every action except read. An enabled tool in ask mode asks first.
 */
export function evaluatePhoneToolRequest(
  prefs: PhoneToolsPrefs,
  req: { tool: PhoneToolKind; action: 'read' | 'write' | 'set' },
): { decision: 'allow' | 'ask' | 'deny'; reason: string } {
  const pref = prefs ? prefs[req.tool] : undefined;
  if (!pref || pref.enabled !== true) {
    return { decision: 'deny', reason: `${req.tool} is off.` };
  }
  if (req.tool === 'health' && req.action !== 'read') {
    return { decision: 'deny', reason: 'Health Connect is read only.' };
  }
  if (pref.mode === 'allow') {
    return { decision: 'allow', reason: `${req.tool} is allowed.` };
  }
  return { decision: 'ask', reason: 'Ask before each request.' };
}

/** Adds one entry at the top of the log and keeps at most 100 entries. */
export function appendPhoneToolLog(
  log: readonly PhoneToolLogEntry[],
  entry: PhoneToolLogEntry,
): PhoneToolLogEntry[] {
  const list = Array.isArray(log) ? log : [];
  return [entry, ...list].slice(0, MAX_PHONE_TOOL_LOG);
}

/** Reads a saved audit log defensively; broken entries are dropped. */
export function normalizePhoneToolLog(raw: unknown): PhoneToolLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: PhoneToolLogEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const data = item as Record<string, unknown>;
    const tool = data.tool;
    if (tool !== 'calendar' && tool !== 'alarms' && tool !== 'health') continue;
    const outcome = data.outcome;
    if (
      outcome !== 'allowed' &&
      outcome !== 'denied' &&
      outcome !== 'asked' &&
      outcome !== 'unavailable'
    ) {
      continue;
    }
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    const at = typeof data.at === 'string' ? data.at.trim() : '';
    const action = typeof data.action === 'string' ? data.action.trim().slice(0, 120) : '';
    const summary = typeof data.summary === 'string' ? data.summary.trim().slice(0, 240) : '';
    if (!id || !at || !action || !summary) continue;
    const entry: PhoneToolLogEntry = { id, at, tool, action, summary, outcome };
    if (typeof data.detail === 'string' && data.detail.trim()) {
      entry.detail = data.detail.trim().slice(0, 240);
    }
    entries.push(entry);
    if (entries.length >= MAX_PHONE_TOOL_LOG) break;
  }
  return entries;
}

export interface HealthResponseData {
  steps?: number | null;
  sleepMinutes?: number | null;
  heartRateBpm?: number | null;
  windowHours?: number;
}

export interface HealthResponse {
  storeOnPc: false;
  ephemeral: true;
  steps: number | null;
  sleepMinutes: number | null;
  heartRateBpm: number | null;
  windowHours: number;
}

function cleanCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

/**
 * Builds the only health shape the app returns. It always says the data is
 * ephemeral and never stored on the PC, and it keeps no extra fields (notes,
 * names or any other personal data) from the input.
 */
export function buildHealthResponse(data: HealthResponseData | null | undefined): HealthResponse {
  const input = data && typeof data === 'object' ? data : {};
  const rawWindow = input.windowHours;
  const windowHours =
    typeof rawWindow === 'number' && Number.isFinite(rawWindow) && rawWindow > 0 ? rawWindow : 24;
  return {
    storeOnPc: false,
    ephemeral: true,
    steps: cleanCount(input.steps),
    sleepMinutes: cleanCount(input.sleepMinutes),
    heartRateBpm: cleanCount(input.heartRateBpm),
    windowHours,
  };
}

function validateLabel(label: unknown): { ok: true; label: string } | { ok: false; error: string } {
  if (label === undefined || label === null) return { ok: true, label: '' };
  if (typeof label !== 'string') return { ok: false, error: 'The label must be text.' };
  const clean = label.trim();
  if (clean.length > 80) return { ok: false, error: 'Use 80 characters or fewer for the label.' };
  return { ok: true, label: clean };
}

/** Strict alarm time: hour 0..23, minute 0..59, optional label up to 80 chars. */
export function validateAlarmInput(
  hour: number,
  minute: number,
  label?: string,
):
  | { ok: true; hour: number; minute: number; label: string }
  | { ok: false; error: string } {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return { ok: false, error: 'The alarm hour must be a whole number from 0 to 23.' };
  }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    return { ok: false, error: 'The alarm minute must be a whole number from 0 to 59.' };
  }
  const checked = validateLabel(label);
  if (!checked.ok) return checked;
  return { ok: true, hour, minute, label: checked.label };
}

/** Strict timer length: whole seconds 1..86400, optional label up to 80 chars. */
export function validateTimerInput(
  seconds: number,
  label?: string,
): { ok: true; seconds: number; label: string } | { ok: false; error: string } {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    return { ok: false, error: 'The timer must be a whole number of seconds from 1 to 86400.' };
  }
  const checked = validateLabel(label);
  if (!checked.ok) return checked;
  return { ok: true, seconds, label: checked.label };
}

export interface CalendarEventInput {
  title: string;
  startMs: number;
  endMs: number;
  notes?: string;
}

/** Calendar event input: non-empty title up to 160 chars, finite times, end after start. */
export function validateCalendarEventInput(
  input: CalendarEventInput | null | undefined,
):
  | { ok: true; title: string; startMs: number; endMs: number; notes: string }
  | { ok: false; error: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Enter the event details.' };
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) return { ok: false, error: 'Enter a title for the event.' };
  if (title.length > 160) return { ok: false, error: 'Use 160 characters or fewer for the title.' };
  const startMs = input.startMs;
  const endMs = input.endMs;
  if (
    typeof startMs !== 'number' ||
    typeof endMs !== 'number' ||
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs)
  ) {
    return { ok: false, error: 'Enter a valid start and end time.' };
  }
  if (endMs <= startMs) {
    return { ok: false, error: 'The end time must be after the start time.' };
  }
  if (startMs < MIN_CALENDAR_TIME_MS || endMs > MAX_CALENDAR_TIME_MS) {
    return { ok: false, error: 'Use a date between the years 2000 and 2100.' };
  }
  if (endMs - startMs > MAX_CALENDAR_DURATION_MS) {
    return { ok: false, error: 'An event can last at most 366 days.' };
  }
  let notes = '';
  const rawNotes: unknown = input.notes;
  if (rawNotes !== undefined && rawNotes !== null) {
    if (typeof rawNotes !== 'string') return { ok: false, error: 'The notes must be text.' };
    notes = rawNotes.trim();
    if (notes.length > MAX_CALENDAR_NOTES_LENGTH) {
      return {
        ok: false,
        error: `Use ${MAX_CALENDAR_NOTES_LENGTH} characters or fewer for the notes.`,
      };
    }
  }
  return { ok: true, title, startMs, endMs, notes };
}
