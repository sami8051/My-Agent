// Shared small settings that the phone and the Windows app keep in step
// (TASK-19W 1, 2, 4; server route /api/shared-settings from TASK-2P B4).
// The server keeps the only copy. The phone keeps a local copy only for
// showing the values offline.

import type { DraftMap, DraftRecord } from './drafts.ts';
import type { LibraryPrefs } from './library.ts';

export const SHARED_SETTING_NAMES = [
  'messageDrafts',
  'lastOpenedChat',
  'spokenReply',
  'morningBriefTicks',
  'libraryPrefs',
  'notificationSettings',
  'voiceLanguage',
] as const;

export type SharedSettingName = (typeof SHARED_SETTING_NAMES)[number];
export type SpokenReplyChoice = 'off' | 'on' | 'auto';
export type VoiceLanguageChoice = 'auto' | 'fa' | 'en';

export interface SharedNotificationSettings {
  reminders: boolean;
  messages: boolean;
}

export interface SharedSettingsValues {
  messageDrafts: DraftMap;
  lastOpenedChat: string;
  spokenReply: SpokenReplyChoice;
  morningBriefTicks: Record<string, boolean>;
  libraryPrefs: LibraryPrefs;
  notificationSettings: SharedNotificationSettings;
  voiceLanguage: VoiceLanguageChoice;
}

export interface SharedSettingsSnapshot {
  revision: number;
  values: SharedSettingsValues;
}

export const SPOKEN_REPLY_OPTIONS: ReadonlyArray<{ id: SpokenReplyChoice; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'on', label: 'On' },
  { id: 'auto', label: 'Automatic' },
];

/** One line shown when the server refused an older revision (HTTP 409). */
export const SHARED_CONFLICT_LINE =
  'These settings changed somewhere else. The newer value is shown.';

const MAX_KEYS = 200;
const MAX_TEXT = 20000;
const MAX_ID = 160;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  if (value.length > max) return null;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return null;
  return value;
}

function cleanId(value: unknown): string | null {
  const text = cleanText(value, MAX_ID);
  if (text === null || text === '') return null;
  return text;
}

export function normalizeMessageDrafts(value: unknown): DraftMap {
  if (!isRecord(value)) return {};
  const keys = Object.keys(value);
  if (keys.length > MAX_KEYS) return {};
  const out: DraftMap = {};
  for (const key of keys) {
    if (key === '' || key.length > 200) continue;
    const record = value[key];
    if (!isRecord(record)) continue;
    const unknown = Object.keys(record).filter((name) => name !== 'text' && name !== 'replyToId');
    if (unknown.length) continue;
    const text = cleanText(record.text, MAX_TEXT);
    if (text === null) continue;
    let replyToId: string | null = null;
    if (record.replyToId !== undefined && record.replyToId !== null) {
      replyToId = cleanText(record.replyToId, MAX_ID);
      if (replyToId === null) continue;
    }
    if (text === '' && replyToId === null) continue;
    const draft: DraftRecord = { text, replyToId };
    out[key] = draft;
  }
  return out;
}

export function normalizeMorningBriefTicks(value: unknown): Record<string, boolean> {
  if (!isRecord(value)) return {};
  const keys = Object.keys(value);
  if (keys.length > MAX_KEYS * 5) return {};
  const out: Record<string, boolean> = {};
  for (const key of keys) {
    if (key === '' || key.length > 200) continue;
    if (value[key] === true) out[key] = true;
  }
  return out;
}

export function normalizeLibraryPrefs(value: unknown): LibraryPrefs {
  if (!isRecord(value)) return { pinned: [], opened: [] };
  const unknown = Object.keys(value).filter((name) => name !== 'pinned' && name !== 'opened');
  if (unknown.length) return { pinned: [], opened: [] };
  const clean = (list: unknown): string[] => {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.length > MAX_KEYS) return [];
    const seen: string[] = [];
    for (const item of list) {
      const id = cleanId(item);
      if (id !== null && !seen.includes(id)) seen.push(id);
    }
    return seen;
  };
  return { pinned: clean(value.pinned), opened: clean(value.opened) };
}

export function normalizeNotificationSettings(value: unknown): SharedNotificationSettings {
  const out: SharedNotificationSettings = { reminders: true, messages: true };
  if (!isRecord(value)) return out;
  const unknown = Object.keys(value).filter((name) => name !== 'reminders' && name !== 'messages');
  if (unknown.length) return out;
  if (typeof value.reminders === 'boolean') out.reminders = value.reminders;
  if (typeof value.messages === 'boolean') out.messages = value.messages;
  return out;
}

export function normalizeSpokenReply(value: unknown): SpokenReplyChoice {
  return value === 'off' || value === 'on' || value === 'auto' ? value : 'auto';
}

export function normalizeVoiceLanguage(value: unknown): VoiceLanguageChoice {
  return value === 'auto' || value === 'fa' || value === 'en' ? value : 'auto';
}

/** Check and clean one named setting the same way the server does. */
export function normalizeSharedSetting(name: SharedSettingName, value: unknown): unknown {
  switch (name) {
    case 'messageDrafts':
      return normalizeMessageDrafts(value);
    case 'lastOpenedChat': {
      if (value === '') return '';
      return cleanId(value) ?? '';
    }
    case 'spokenReply':
      return normalizeSpokenReply(value);
    case 'morningBriefTicks':
      return normalizeMorningBriefTicks(value);
    case 'libraryPrefs':
      return normalizeLibraryPrefs(value);
    case 'notificationSettings':
      return normalizeNotificationSettings(value);
    case 'voiceLanguage':
      return normalizeVoiceLanguage(value);
    default:
      return null;
  }
}

/** The default values of every shared setting, before anyone changed one. */
export function defaultSharedSettings(): SharedSettingsValues {
  return {
    messageDrafts: {},
    lastOpenedChat: '',
    spokenReply: 'auto',
    morningBriefTicks: {},
    libraryPrefs: { pinned: [], opened: [] },
    notificationSettings: { reminders: true, messages: true },
    voiceLanguage: 'auto',
  };
}

/** True when the value is still the default (nobody changed it on either side). */
export function isDefaultSharedSetting(name: SharedSettingName, value: unknown): boolean {
  switch (name) {
    case 'messageDrafts':
      return Object.keys(normalizeMessageDrafts(value)).length === 0;
    case 'lastOpenedChat':
      return typeof value !== 'string' || value === '';
    case 'spokenReply':
      return normalizeSpokenReply(value) === 'auto';
    case 'morningBriefTicks':
      return Object.keys(normalizeMorningBriefTicks(value)).length === 0;
    case 'libraryPrefs': {
      const prefs = normalizeLibraryPrefs(value);
      return prefs.pinned.length === 0 && prefs.opened.length === 0;
    }
    case 'notificationSettings': {
      const settings = normalizeNotificationSettings(value);
      return settings.reminders === true && settings.messages === true;
    }
    case 'voiceLanguage':
      return normalizeVoiceLanguage(value) === 'auto';
    default:
      return true;
  }
}

/** Read a full shared-settings answer: revision plus every named value. */
export function parseSharedSettings(raw: unknown): SharedSettingsSnapshot | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.revision !== 'number' || !Number.isFinite(raw.revision)) return null;
  if (!Number.isSafeInteger(raw.revision) || raw.revision < 0) return null;
  const values = defaultSharedSettings();
  values.messageDrafts = normalizeMessageDrafts(raw.messageDrafts);
  values.lastOpenedChat = normalizeSharedSetting('lastOpenedChat', raw.lastOpenedChat) as string;
  values.spokenReply = normalizeSpokenReply(raw.spokenReply);
  values.morningBriefTicks = normalizeMorningBriefTicks(raw.morningBriefTicks);
  values.libraryPrefs = normalizeLibraryPrefs(raw.libraryPrefs);
  values.notificationSettings = normalizeNotificationSettings(raw.notificationSettings);
  values.voiceLanguage = normalizeVoiceLanguage(raw.voiceLanguage);
  return { revision: raw.revision, values };
}

/** True when the server has no /api/shared-settings route yet (an older My Agent). */
export function isOlderSharedServerError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { kind?: unknown; status?: unknown };
  return value.kind === 'not_set_up' && value.status === 404;
}

export interface SharedMigrationPlan {
  /** Values to hand over to the server: local changed, server still default. */
  patch: Partial<SharedSettingsValues>;
  /** Values the phone should show after the handover. */
  adopted: SharedSettingsValues;
}

/**
 * First start after the update (TASK-19W 2): hand over the phone's present
 * values once, and never overwrite a newer value of the server.
 */
export function planSharedMigration(
  local: Partial<SharedSettingsValues>,
  server: SharedSettingsSnapshot,
): SharedMigrationPlan {
  const defaults = defaultSharedSettings();
  const localValues: SharedSettingsValues = {
    messageDrafts: normalizeMessageDrafts(local.messageDrafts),
    lastOpenedChat: normalizeSharedSetting('lastOpenedChat', local.lastOpenedChat ?? defaults.lastOpenedChat) as string,
    spokenReply: normalizeSpokenReply(local.spokenReply),
    morningBriefTicks: normalizeMorningBriefTicks(local.morningBriefTicks),
    libraryPrefs: normalizeLibraryPrefs(local.libraryPrefs),
    notificationSettings: normalizeNotificationSettings(local.notificationSettings),
    voiceLanguage: normalizeVoiceLanguage(local.voiceLanguage),
  };
  const patch: Partial<SharedSettingsValues> = {};
  const adopted: SharedSettingsValues = { ...server.values };
  for (const name of SHARED_SETTING_NAMES) {
    const localValue = localValues[name];
    const serverValue = server.values[name];
    if (!isDefaultSharedSetting(name, localValue) && isDefaultSharedSetting(name, serverValue)) {
      (patch as Record<string, unknown>)[name] = localValue;
      (adopted as unknown as Record<string, unknown>)[name] = localValue;
    } else {
      // The server is truth: a newer value on the server is never overwritten.
      (adopted as unknown as Record<string, unknown>)[name] = serverValue;
    }
  }
  return { patch, adopted };
}

/** True when two setting values are the same. */
export function sameSharedSettingValue(name: SharedSettingName, a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const left = normalizeSharedSetting(name, a);
  const right = normalizeSharedSetting(name, b);
  return JSON.stringify(left) === JSON.stringify(right);
}

export function sharedPatchBody(
  revision: number,
  patch: Partial<SharedSettingsValues>,
): Record<string, unknown> {
  return { revision, ...patch };
}
