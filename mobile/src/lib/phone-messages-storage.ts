// Local persistence for Phone messages preferences and aggregate blocked counters.
// Uses AsyncStorage. Raw SMS or notification text and blocked codes are NEVER
// stored: only preferences, chosen package names and two totals are kept.

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  normalizePhoneMessagesPrefs,
  type PhoneMessagesPrefs,
} from './phone-messages.ts';

export const PHONE_MESSAGES_PREFS_KEY = 'myagent.phoneMessages.prefs.v1';
export const PHONE_MESSAGES_BLOCKED_KEY = 'myagent.phoneMessages.blocked.v1';

export interface BlockedCounters {
  blockedOtp: number;
  blockedBank: number;
}

function toCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

export function normalizeBlockedCounters(raw: unknown): BlockedCounters {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    blockedOtp: toCount(data.blockedOtp),
    blockedBank: toCount(data.blockedBank),
  };
}

/** Loads saved preferences; a missing or broken value returns OFF with no apps. */
export async function loadPhoneMessagesPrefs(): Promise<PhoneMessagesPrefs> {
  try {
    const raw = await AsyncStorage.getItem(PHONE_MESSAGES_PREFS_KEY);
    if (!raw) return normalizePhoneMessagesPrefs(null);
    return normalizePhoneMessagesPrefs(JSON.parse(raw));
  } catch {
    return normalizePhoneMessagesPrefs(null);
  }
}

export async function savePhoneMessagesPrefs(prefs: PhoneMessagesPrefs): Promise<void> {
  try {
    await AsyncStorage.setItem(
      PHONE_MESSAGES_PREFS_KEY,
      JSON.stringify(normalizePhoneMessagesPrefs(prefs)),
    );
  } catch {
    // Best effort: the in-memory choice still applies for this session.
  }
}

/** Loads the aggregate blocked counters; a missing or broken value returns zeros. */
export async function loadBlockedCounters(): Promise<BlockedCounters> {
  try {
    const raw = await AsyncStorage.getItem(PHONE_MESSAGES_BLOCKED_KEY);
    if (!raw) return normalizeBlockedCounters(null);
    return normalizeBlockedCounters(JSON.parse(raw));
  } catch {
    return normalizeBlockedCounters(null);
  }
}

export async function saveBlockedCounters(counters: BlockedCounters): Promise<void> {
  try {
    await AsyncStorage.setItem(
      PHONE_MESSAGES_BLOCKED_KEY,
      JSON.stringify(normalizeBlockedCounters(counters)),
    );
  } catch {
    // Best effort.
  }
}

/** Adds counts to the saved totals and returns the new totals. */
export async function addBlockedCounters(patch: Partial<BlockedCounters>): Promise<BlockedCounters> {
  const current = await loadBlockedCounters();
  const clean = normalizeBlockedCounters(patch);
  const next: BlockedCounters = {
    blockedOtp: current.blockedOtp + clean.blockedOtp,
    blockedBank: current.blockedBank + clean.blockedBank,
  };
  await saveBlockedCounters(next);
  return next;
}
