// Phone side of the shared small settings (TASK-19W 1-4).
// The server keeps the only copy; the phone keeps a local copy only for
// showing the values offline. On an older server (no /api/shared-settings)
// everything works as before with the local copies.

import { useSyncExternalStore } from 'react';
import * as SecureStore from 'expo-secure-store';
import { File, Paths } from 'expo-file-system';

import { ApiClient, MyAppsError } from '../api/client';
import { toast } from '../lib/toast';
import {
  SHARED_SETTING_NAMES,
  SHARED_CONFLICT_LINE,
  defaultSharedSettings,
  isOlderSharedServerError,
  normalizeLibraryPrefs,
  normalizeMessageDrafts,
  normalizeMorningBriefTicks,
  normalizeNotificationSettings,
  normalizeSharedSetting,
  normalizeSpokenReply,
  normalizeVoiceLanguage,
  parseSharedSettings,
  planSharedMigration,
  sameSharedSettingValue,
  type SharedSettingsSnapshot,
  type SharedSettingsValues,
  type SharedSettingName,
} from '../lib/shared-settings.ts';

/** Local copy locations. They are only for showing the values offline. */
export const LOCAL_DRAFT_KEY = 'myagent.drafts';
export const LOCAL_LAST_CHAT_KEY = 'myagent.lastChat';
export const LOCAL_SPOKEN_REPLY_KEY = 'myagent.spokenReply';
export const LOCAL_BRIEF_TICKS_KEY = 'myagent.brief.ticks.v2';
export const LOCAL_LIBRARY_FILE = 'library-prefs.json';
export const LOCAL_NOTIFICATION_SETTINGS_KEY = 'myagent.notifications.settings';
export const LOCAL_SPEECH_LANGUAGE_KEY = 'myagent.speech.language';
export const SHARED_MIGRATED_KEY = 'myagent.shared.migrated.v1';

let current: SharedSettingsSnapshot = { revision: 0, values: defaultSharedSettings() };
let localLoaded = false;
let localLoad: Promise<void> | null = null;
let migrated = false;
/** null: not asked yet, true: server has the route, false: older server. */
let supported: boolean | null = null;
let apiRef: ApiClient | null = null;
let generation = 0;
let running: Promise<void> | null = null;
let again = false;
const dirty = new Set<SharedSettingName>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function safeGet(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key).catch(() => null);
}

function safeSet(key: string, value: string): Promise<void> {
  return SecureStore.setItemAsync(key, value).catch(() => undefined);
}

function libraryFile(): File {
  return new File(Paths.document, LOCAL_LIBRARY_FILE);
}

function parseJson(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

async function writeLocal(name: SharedSettingName, value: SharedSettingsValues[SharedSettingName]): Promise<void> {
  try {
    switch (name) {
      case 'messageDrafts':
        await safeSet(LOCAL_DRAFT_KEY, JSON.stringify(value));
        break;
      case 'lastOpenedChat':
        if (typeof value === 'string') await safeSet(LOCAL_LAST_CHAT_KEY, value || 'main');
        break;
      case 'spokenReply':
        if (typeof value === 'string') await safeSet(LOCAL_SPOKEN_REPLY_KEY, value);
        break;
      case 'morningBriefTicks':
        await safeSet(LOCAL_BRIEF_TICKS_KEY, JSON.stringify(value));
        break;
      case 'libraryPrefs':
        await libraryFile().write(JSON.stringify(value));
        break;
      case 'notificationSettings':
        await safeSet(LOCAL_NOTIFICATION_SETTINGS_KEY, JSON.stringify(value));
        break;
      case 'voiceLanguage':
        if (typeof value === 'string') await safeSet(LOCAL_SPEECH_LANGUAGE_KEY, value);
        break;
      default:
        break;
    }
  } catch {
    // The local copy is best effort; the memory value still works.
  }
}

export function getSharedSettingsValues(): SharedSettingsValues {
  return current.values;
}

export function getSharedSettingsSnapshot(): SharedSettingsSnapshot {
  return current;
}

/** True when the connected PC has /api/shared-settings. False on an older PC. */
export function sharedSettingsServerSupported(): boolean | null {
  return supported;
}

export function subscribeSharedSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Values of the shared settings for screens. The server value wins when it changes. */
export function useSharedSettingsValues(): SharedSettingsValues {
  return useSyncExternalStore(subscribeSharedSettings, getSharedSettingsValues, getSharedSettingsValues);
}

/** Read the phone's local copies once, for showing the values offline. */
export function ensureSharedLocalLoaded(): Promise<void> {
  if (localLoaded) return Promise.resolve();
  if (localLoad) return localLoad;
  localLoad = (async () => {
    const [draftsRaw, lastRaw, spokenRaw, ticksRaw, notifRaw, speechRaw, markerRaw] = await Promise.all([
      safeGet(LOCAL_DRAFT_KEY),
      safeGet(LOCAL_LAST_CHAT_KEY),
      safeGet(LOCAL_SPOKEN_REPLY_KEY),
      safeGet(LOCAL_BRIEF_TICKS_KEY),
      safeGet(LOCAL_NOTIFICATION_SETTINGS_KEY),
      safeGet(LOCAL_SPEECH_LANGUAGE_KEY),
      safeGet(SHARED_MIGRATED_KEY),
    ]);
    let libraryRaw: unknown = null;
    try {
      const target = libraryFile();
      if (target.exists) libraryRaw = parseJson(await target.text());
    } catch {
      libraryRaw = null;
    }
    const local: SharedSettingsValues = {
      messageDrafts: normalizeMessageDrafts(parseJson(draftsRaw)),
      lastOpenedChat: normalizeSharedSetting('lastOpenedChat', lastRaw ?? '') as string,
      spokenReply: normalizeSpokenReply(spokenRaw),
      morningBriefTicks: normalizeMorningBriefTicks(parseJson(ticksRaw)),
      libraryPrefs: normalizeLibraryPrefs(libraryRaw),
      notificationSettings: normalizeNotificationSettings(parseJson(notifRaw)),
      voiceLanguage: normalizeVoiceLanguage(speechRaw),
    };
    const merged: SharedSettingsValues = { ...local };
    for (const name of SHARED_SETTING_NAMES) {
      if (dirty.has(name)) (merged as unknown as Record<string, unknown>)[name] = current.values[name];
    }
    current = { revision: current.revision, values: merged };
    migrated = markerRaw === '1';
    localLoaded = true;
    emit();
  })()
    .catch(() => {
      localLoaded = true;
    })
    .finally(() => {
      localLoad = null;
    });
  return localLoad;
}

/** Apply a server answer to memory and the local offline copy. Dirty local names are kept. */
function adoptServer(snapshot: SharedSettingsSnapshot, keepDirty: boolean): void {
  const previous = current.values;
  const nextValues: SharedSettingsValues = { ...snapshot.values };
  if (keepDirty) {
    for (const name of dirty) {
      (nextValues as unknown as Record<string, unknown>)[name] = previous[name];
    }
  }
  current = { revision: snapshot.revision, values: nextValues };
  for (const name of SHARED_SETTING_NAMES) {
    if (!sameSharedSettingValue(name, previous[name], nextValues[name])) {
      void writeLocal(name, nextValues[name]);
    }
  }
  emit();
}

function isTransient(error: unknown): boolean {
  if (!(error instanceof MyAppsError)) return true;
  return (
    error.kind === 'not_reachable' ||
    error.kind === 'timeout' ||
    (error.kind === 'not_set_up' && error.status !== 404)
  );
}

async function pushDirty(gen: number): Promise<void> {
  if (!apiRef || supported === false) return;
  const names = [...dirty];
  if (names.length === 0) return;
  const patch: Partial<SharedSettingsValues> = {};
  const sent: Partial<Record<SharedSettingName, unknown>> = {};
  for (const name of names) {
    const value = current.values[name];
    (patch as Record<string, unknown>)[name] = value;
    sent[name] = value;
  }
  const revision = current.revision;
  const api = apiRef;
  try {
    const saved = await api.patchSharedSettings(revision, patch);
    if (gen !== generation) return;
    for (const name of names) {
      if (sameSharedSettingValue(name, current.values[name], sent[name])) dirty.delete(name);
    }
    supported = true;
    adoptServer(saved, true);
  } catch (error) {
    if (gen !== generation) return;
    if (isOlderSharedServerError(error)) {
      supported = false;
      dirty.clear();
      return;
    }
    if (error instanceof MyAppsError && error.kind === 'conflict') {
      // The server kept the newer change: read it again and say so in one line.
      try {
        const fresh = await api.getSharedSettings();
        if (gen !== generation) return;
        dirty.clear();
        adoptServer(fresh, false);
        toast(SHARED_CONFLICT_LINE);
      } catch {
        // The next sync reads the server again.
      }
      return;
    }
    // Offline or a short failure: the local change waits and is sent later.
  }
}

async function syncNow(gen: number): Promise<void> {
  if (!apiRef || supported === false) return;
  const api = apiRef;
  if (!localLoaded) await ensureSharedLocalLoaded();
  if (gen !== generation) return;
  try {
    const server = await api.getSharedSettings();
    if (gen !== generation) return;
    supported = true;
    if (!migrated) {
      // First start after the update: hand over present local values once.
      const plan = planSharedMigration(current.values, server);
      const patchNames = Object.keys(plan.patch) as SharedSettingName[];
      let retryLater = false;
      if (patchNames.length > 0) {
        try {
          const saved = await api.patchSharedSettings(server.revision, plan.patch);
          if (gen !== generation) return;
          adoptServer(saved, true);
        } catch (error) {
          if (gen !== generation) return;
          if (isOlderSharedServerError(error)) {
            supported = false;
            dirty.clear();
            return;
          }
          if (error instanceof MyAppsError && error.kind === 'conflict') {
            const fresh = await api.getSharedSettings();
            if (gen !== generation) return;
            dirty.clear();
            // A newer value on the server is never overwritten.
            adoptServer(fresh, false);
            toast(SHARED_CONFLICT_LINE);
          } else if (isTransient(error)) {
            retryLater = true;
          } else {
            retryLater = true;
          }
        }
      } else {
        adoptServer(server, true);
      }
      if (retryLater) return;
      migrated = true;
      await safeSet(SHARED_MIGRATED_KEY, '1');
    } else {
      adoptServer(server, true);
    }
    if (gen !== generation) return;
    if (dirty.size > 0) await pushDirty(gen);
  } catch (error) {
    if (isOlderSharedServerError(error)) {
      // Older server without /api/shared-settings: work as before, local only.
      supported = false;
      dirty.clear();
    }
    // Offline or a short failure: the local values stay and are shown.
  }
}

function runSync(gen: number): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await syncNow(gen);
        if (gen !== generation) break;
      } while (again && apiRef && supported !== false);
    } finally {
      running = null;
    }
  })();
  return running;
}

/** The signed-in session's client, so writes can reach the server copy. */
export function configureSharedSettings(api: ApiClient | null): void {
  apiRef = api;
}

/** Read the shared settings from the server now (also used when a screen opens). */
export function refreshSharedSettings(api?: ApiClient | null): Promise<void> {
  if (api) apiRef = api;
  if (!apiRef) return Promise.resolve();
  if (supported === false) return Promise.resolve();
  return runSync(generation).catch(() => undefined);
}

function scheduleSync(): void {
  if (!apiRef || supported === false) return;
  void runSync(generation).catch(() => undefined);
}

/** Save one shared setting: local copy at once, server copy in the background. */
export function writeSharedSetting<N extends SharedSettingName>(
  name: N,
  value: SharedSettingsValues[N],
): void {
  const normalized = normalizeSharedSetting(name, value) as SharedSettingsValues[N];
  const same = sameSharedSettingValue(name, current.values[name], normalized);
  if (same && !dirty.has(name)) return;
  current = { ...current, values: { ...current.values, [name]: normalized } };
  dirty.add(name);
  void writeLocal(name, normalized);
  emit();
  scheduleSync();
}

/** Sign-out: remove every local copy of the shared settings and the handover marker. */
export async function clearSharedSettingsLocal(): Promise<void> {
  generation += 1;
  apiRef = null;
  supported = null;
  migrated = false;
  dirty.clear();
  localLoaded = true;
  localLoad = null;
  current = { revision: 0, values: defaultSharedSettings() };
  await Promise.all([
    safeDelete(LOCAL_DRAFT_KEY),
    safeDelete(LOCAL_LAST_CHAT_KEY),
    safeDelete(LOCAL_SPOKEN_REPLY_KEY),
    safeDelete(LOCAL_BRIEF_TICKS_KEY),
    safeDelete(LOCAL_NOTIFICATION_SETTINGS_KEY),
    safeDelete(LOCAL_SPEECH_LANGUAGE_KEY),
    safeDelete(SHARED_MIGRATED_KEY),
  ]);
  try {
    const target = libraryFile();
    if (target.exists) target.delete();
  } catch {
    // Nothing to remove.
  }
  emit();
}

function safeDelete(key: string): Promise<void> {
  return SecureStore.deleteItemAsync(key).catch(() => undefined);
}

/** Test hook: forget all in-memory state. */
export function resetSharedSettingsStateForTests(): void {
  current = { revision: 0, values: defaultSharedSettings() };
  localLoaded = false;
  localLoad = null;
  migrated = false;
  supported = null;
  apiRef = null;
  generation += 1;
  running = null;
  again = false;
  dirty.clear();
  listeners.clear();
}

export { parseSharedSettings };
