// Local persistence for Phone tools preferences and the on-phone audit log.
// Uses AsyncStorage. Raw health metrics are never stored: the log keeps only
// short summaries and the health response always stays ephemeral.

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  appendPhoneToolLog,
  normalizePhoneToolLog,
  normalizePhoneToolsPrefs,
  type PhoneToolLogEntry,
  type PhoneToolsPrefs,
} from './phone-tools.ts';

export const PHONE_TOOLS_PREFS_KEY = 'myagent.phoneTools.prefs.v1';
export const PHONE_TOOLS_LOG_KEY = 'myagent.phoneTools.log.v1';

/** Loads saved preferences; a missing or broken value returns all OFF + ask. */
export async function loadPhoneToolsPrefs(): Promise<PhoneToolsPrefs> {
  try {
    const raw = await AsyncStorage.getItem(PHONE_TOOLS_PREFS_KEY);
    if (!raw) return normalizePhoneToolsPrefs(null);
    return normalizePhoneToolsPrefs(JSON.parse(raw));
  } catch {
    return normalizePhoneToolsPrefs(null);
  }
}

export async function savePhoneToolsPrefs(prefs: PhoneToolsPrefs): Promise<void> {
  try {
    await AsyncStorage.setItem(PHONE_TOOLS_PREFS_KEY, JSON.stringify(normalizePhoneToolsPrefs(prefs)));
  } catch {
    // Best effort: the in-memory choice still applies for this session.
  }
}

/** Loads the audit log newest first; a missing or broken value returns []. */
export async function loadPhoneToolLog(): Promise<PhoneToolLogEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(PHONE_TOOLS_LOG_KEY);
    if (!raw) return [];
    return normalizePhoneToolLog(JSON.parse(raw));
  } catch {
    return [];
  }
}

export async function savePhoneToolLog(log: readonly PhoneToolLogEntry[]): Promise<void> {
  try {
    await AsyncStorage.setItem(PHONE_TOOLS_LOG_KEY, JSON.stringify(normalizePhoneToolLog(log)));
  } catch {
    // Best effort.
  }
}

/** Adds one entry and writes the capped log. Returns the new list. */
export async function recordPhoneToolLogEntry(
  log: readonly PhoneToolLogEntry[],
  entry: PhoneToolLogEntry,
): Promise<PhoneToolLogEntry[]> {
  const next = normalizePhoneToolLog(appendPhoneToolLog(log, entry));
  await savePhoneToolLog(next);
  return next;
}

export async function clearPhoneToolLog(): Promise<void> {
  try {
    await AsyncStorage.removeItem(PHONE_TOOLS_LOG_KEY);
  } catch {
    // Best effort.
  }
}
