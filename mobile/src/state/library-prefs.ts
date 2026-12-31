// Pinned and opened Library entries, kept on the phone (TASK-18A 3).

import { useSyncExternalStore } from 'react';
import { File, Paths } from 'expo-file-system';

import { markOpened, togglePin, type LibraryPrefs } from '../lib/library.ts';

const FILE = 'library-prefs.json';

let prefs: LibraryPrefs = { pinned: [], opened: [] };
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function file(): File {
  return new File(Paths.document, FILE);
}

function cleanIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  for (const value of raw) {
    if (typeof value === 'string' && value && !result.includes(value)) result.push(value);
  }
  return result;
}

export function ensureLibraryPrefsLoaded(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    try {
      const target = file();
      if (target.exists) {
        const parsed = JSON.parse(await target.text()) as { pinned?: unknown; opened?: unknown };
        prefs = { pinned: cleanIds(parsed?.pinned), opened: cleanIds(parsed?.opened) };
      }
    } catch {
      prefs = { pinned: [], opened: [] };
    } finally {
      loaded = true;
      loading = null;
      emit();
    }
  })();
  return loading;
}

async function persist(next: LibraryPrefs): Promise<void> {
  try {
    await file().write(JSON.stringify(next));
  } catch {
    // Best effort: the in-memory list still works for this session.
  }
}

export function getLibraryPrefs(): LibraryPrefs {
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
  void persist(prefs);
}

export function markLibraryOpened(id: string): void {
  const next = markOpened(prefs.opened, id);
  if (next.length === prefs.opened.length && next.every((value, index) => value === prefs.opened[index])) return;
  prefs = { ...prefs, opened: next };
  emit();
  void persist(prefs);
}

export function useLibraryPrefs(): LibraryPrefs {
  return useSyncExternalStore(subscribeLibraryPrefs, getLibraryPrefs, getLibraryPrefs);
}
