// Thin native bridge for the Phone tools Android module (version 1.9.5).
// Every call is safe in Node tests and Expo Go: a missing native module
// resolves to a calm "unavailable" answer instead of throwing.

import {
  validateAlarmInput,
  validateCalendarEventInput,
  validateTimerInput,
} from './phone-tools.ts';

export interface PhoneToolPermissionStatus {
  calendarRead: boolean;
  calendarWrite: boolean;
  alarmSupported: boolean;
  healthConnectAvailable: boolean;
}

export interface CalendarEvent {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  location: string;
}

export interface AddCalendarEventResult {
  ok: boolean;
  eventId: string;
}

export interface PhoneToolActionResult {
  ok: boolean;
  message: string;
}

export interface HealthConnectStatus {
  available: boolean;
  message: string;
}

interface PhoneToolsNativeModule {
  getPermissionStatus?: () => Promise<unknown>;
  readCalendarEvents?: (startMs: number, endMs: number, limit: number) => Promise<unknown>;
  addCalendarEvent?: (
    title: string,
    startMs: number,
    endMs: number,
    notes: string | null,
  ) => Promise<unknown>;
  setAlarm?: (hour: number, minute: number, label: string | null) => Promise<unknown>;
  setTimer?: (seconds: number, label: string | null) => Promise<unknown>;
  checkHealthConnect?: () => Promise<unknown>;
}

const EMPTY_PERMISSION_STATUS: PhoneToolPermissionStatus = {
  calendarRead: false,
  calendarWrite: false,
  alarmSupported: false,
  healthConnectAvailable: false,
};

export const PHONE_TOOLS_UNAVAILABLE_MESSAGE = 'Phone tools are not available on this phone.';

function phoneToolsNative(): PhoneToolsNativeModule | null {
  try {
    const reactNative = require('react-native') as {
      NativeModules?: { PhoneToolsModule?: PhoneToolsNativeModule };
    };
    return reactNative?.NativeModules?.PhoneToolsModule ?? null;
  } catch {
    return null;
  }
}

function toBoolean(value: unknown): boolean {
  return value === true;
}

function toFiniteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Reads permission and availability flags; all false when the bridge is missing. */
export async function getPhoneToolPermissionStatus(): Promise<PhoneToolPermissionStatus> {
  const module = phoneToolsNative();
  if (!module || typeof module.getPermissionStatus !== 'function') return { ...EMPTY_PERMISSION_STATUS };
  try {
    const raw = await module.getPermissionStatus();
    if (!raw || typeof raw !== 'object') return { ...EMPTY_PERMISSION_STATUS };
    const data = raw as Record<string, unknown>;
    return {
      calendarRead: toBoolean(data.calendarRead),
      calendarWrite: toBoolean(data.calendarWrite),
      alarmSupported: toBoolean(data.alarmSupported),
      healthConnectAvailable: toBoolean(data.healthConnectAvailable),
    };
  } catch {
    return { ...EMPTY_PERMISSION_STATUS };
  }
}

/** Reads calendar events in the given range; the native side caps the limit at 1..50. */
export async function readCalendarEvents(
  startMs: number,
  endMs: number,
  limit = 20,
): Promise<CalendarEvent[]> {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const clamped = Math.min(50, Math.max(1, Math.floor(limit)));
  const module = phoneToolsNative();
  if (!module || typeof module.readCalendarEvents !== 'function') return [];
  try {
    const raw = await module.readCalendarEvents(startMs, endMs, clamped);
    if (!Array.isArray(raw)) return [];
    const events: CalendarEvent[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const data = item as Record<string, unknown>;
      events.push({
        id: typeof data.id === 'string' ? data.id : String(data.id ?? ''),
        title: typeof data.title === 'string' ? data.title : '',
        startMs: toFiniteNumber(data.startMs),
        endMs: toFiniteNumber(data.endMs),
        allDay: toBoolean(data.allDay),
        location: typeof data.location === 'string' ? data.location : '',
      });
    }
    return events;
  } catch {
    return [];
  }
}

/** Validates and adds one event to the primary writable calendar. */
export async function addCalendarEvent(input: {
  title: string;
  startMs: number;
  endMs: number;
  notes?: string;
}): Promise<AddCalendarEventResult> {
  const checked = validateCalendarEventInput(input);
  if (!checked.ok) return { ok: false, eventId: '' };
  const module = phoneToolsNative();
  if (!module || typeof module.addCalendarEvent !== 'function') return { ok: false, eventId: '' };
  try {
    const raw = await module.addCalendarEvent(
      checked.title,
      checked.startMs,
      checked.endMs,
      checked.notes || null,
    );
    if (!raw || typeof raw !== 'object') return { ok: false, eventId: '' };
    const data = raw as Record<string, unknown>;
    return {
      ok: data.ok === true,
      eventId: typeof data.eventId === 'string' ? data.eventId : String(data.eventId ?? ''),
    };
  } catch {
    return { ok: false, eventId: '' };
  }
}

/** Validates and opens the phone's clock app to set an alarm. */
export async function setAlarm(
  hour: number,
  minute: number,
  label?: string,
): Promise<PhoneToolActionResult> {
  const checked = validateAlarmInput(hour, minute, label);
  if (!checked.ok) return { ok: false, message: checked.error };
  const module = phoneToolsNative();
  if (!module || typeof module.setAlarm !== 'function') {
    return { ok: false, message: PHONE_TOOLS_UNAVAILABLE_MESSAGE };
  }
  try {
    const raw = await module.setAlarm(checked.hour, checked.minute, checked.label || null);
    if (!raw || typeof raw !== 'object') return { ok: false, message: PHONE_TOOLS_UNAVAILABLE_MESSAGE };
    const data = raw as Record<string, unknown>;
    return {
      ok: data.ok === true,
      message: typeof data.message === 'string' ? data.message : '',
    };
  } catch {
    return { ok: false, message: 'Could not set the alarm.' };
  }
}

/** Validates and opens the phone's clock app to set a timer. */
export async function setTimer(seconds: number, label?: string): Promise<PhoneToolActionResult> {
  const checked = validateTimerInput(seconds, label);
  if (!checked.ok) return { ok: false, message: checked.error };
  const module = phoneToolsNative();
  if (!module || typeof module.setTimer !== 'function') {
    return { ok: false, message: PHONE_TOOLS_UNAVAILABLE_MESSAGE };
  }
  try {
    const raw = await module.setTimer(checked.seconds, checked.label || null);
    if (!raw || typeof raw !== 'object') return { ok: false, message: PHONE_TOOLS_UNAVAILABLE_MESSAGE };
    const data = raw as Record<string, unknown>;
    return {
      ok: data.ok === true,
      message: typeof data.message === 'string' ? data.message : '',
    };
  } catch {
    return { ok: false, message: 'Could not set the timer.' };
  }
}

/** Checks whether Health Connect is available on this phone. */
export async function checkHealthConnect(): Promise<HealthConnectStatus> {
  const module = phoneToolsNative();
  if (!module || typeof module.checkHealthConnect !== 'function') {
    return { available: false, message: 'Health Connect is not available on this phone.' };
  }
  try {
    const raw = await module.checkHealthConnect();
    if (!raw || typeof raw !== 'object') {
      return { available: false, message: 'Health Connect is not available on this phone.' };
    }
    const data = raw as Record<string, unknown>;
    const available = data.available === true;
    return {
      available,
      message:
        typeof data.message === 'string' && data.message.trim()
          ? data.message
          : available
            ? 'Health Connect is available.'
            : 'Health Connect is not available on this phone.',
    };
  } catch {
    return { available: false, message: 'Health Connect is not available on this phone.' };
  }
}
