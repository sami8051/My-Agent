// Pinned and opened Library entries (TASK-18A 3). The server /api/shared-settings
// keeps the truth (TASK-19W 1); the phone keeps library-prefs.json only as an
// offline copy.

import { useSyncExternalStore } from 'react';

import { markOpened, removePinnedId, togglePin, type LibraryPrefs } from '../lib/library.ts';
import {
  ensureSharedLocalLoaded,
  getSharedSettingsValues,
  subscribeSharedSettings,
  writeSharedSetting,
} from './shared-settings';

let prefs: LibraryPrefs = { pinned: [], opened: [] };
let loaded = false;
let loading: Promise<void> | null = null;
let subscribed = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;
  subscribeSharedSettings(() => {
    const next = getSharedSettingsValues().libraryPrefs;
    if (
      next === prefs ||
      (next.pinned.length === prefs.pinned.length &&
        next.opened.length === prefs.opened.length &&
        next.pinned.every((value, index) => value === prefs.pinned[index]) &&
        next.opened.every((value, index) => value === prefs.opened[index]))
    ) {
      return;
    }
    prefs = next;
    loaded = true;
    emit();
  });
}

export function ensureLibraryPrefsLoaded(): Promise<void> {
  ensureSubscribed();
  if (loaded) return Promise.resolve();
  if (loading) return loading;
  loading = ensureSharedLocalLoaded()
    .then(() => {
      prefs = getSharedSettingsValues().libraryPrefs;
    })
    .catch(() => {
      prefs = { pinned: [], opened: [] };
    })
    .then(() => {
      loaded = true;
      loading = null;
      emit();
    });
  return loading;
}

export function getLibraryPrefs(): LibraryPrefs {
  ensureSubscribed();
  void ensureLibraryPrefsLoaded();
  return prefs;
}

export const EMPTY_SERVER_PREFS: LibraryPrefs = { pinned: [], opened: [] };

export function subscribeLibraryPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pinLibraryEntry(id: string): void {
  prefs = { ...prefs, pinned: togglePin(prefs.pinned, id) };
  emit();
  writeSharedSetting('libraryPrefs', prefs);
}

/** Removes one entry from the pinned list after it is deleted. */
export function unpinLibraryEntry(id: string): void {
  if (!prefs.pinned.includes(id)) return;
  prefs = { ...prefs, pinned: removePinnedId(prefs.pinned, id) };
  emit();
  writeSharedSetting('libraryPrefs', prefs);
}

export function markLibraryOpened(id: string): void {
  const next = markOpened(prefs.opened, id);
  if (next.length === prefs.opened.length && next.every((value, index) => value === prefs.opened[index])) return;
  prefs = { ...prefs, opened: next };
  emit();
  writeSharedSetting('libraryPrefs', prefs);
}

export function useLibraryPrefs(): LibraryPrefs {
  return useSyncExternalStore(subscribeLibraryPrefs, getLibraryPrefs, getLibraryPrefs);
}
