// Opened message ids for the Tasks page, kept on the phone. Finished work
// leaves the "Important" section once the owner opened its message, and the
// Tasks badge on the bar counts the same list (TASK-18A 1 and 2).

import { useSyncExternalStore } from 'react';
import { File, Paths } from 'expo-file-system';
import { addOpenedId, removeOpenedId } from '../lib/tasks';

const FILE = 'tasks-opened.json';

let opened: string[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function file(): File {
  return new File(Paths.document, FILE);
}

function parseIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  for (const value of raw) {
    if (typeof value === 'string' && value && !result.includes(value)) result.push(value);
  }
  return result.slice(-500);
}

/** Reads the saved list once; a missing or damaged file is simply empty. */
export function ensureOpenedLoaded(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    try {
      const target = file();
      if (target.exists) {
        const parsed = JSON.parse(await target.text()) as unknown;
        opened = parseIds(Array.isArray(parsed) ? parsed : (parsed as { opened?: unknown })?.opened);
      }
    } catch {
      opened = [];
    } finally {
      loaded = true;
      loading = null;
      emit();
    }
  })();
  return loading;
}

async function persist(next: string[]): Promise<void> {
  try {
    await file().write(JSON.stringify({ opened: next }));
  } catch {
    // Best effort: the in-memory list still works for this session.
  }
}

export function getOpenedIds(): string[] {
  void ensureOpenedLoaded();
  return opened;
}

export function subscribeOpened(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Marks a message as opened; the change is saved on the phone. */
export function markTaskOpened(messageId: string | null | undefined): void {
  if (!messageId || opened.includes(messageId)) return;
  opened = addOpenedId(opened, messageId);
  emit();
  void persist(opened);
}

/** Removes the opened mark again so the task goes back to Important (TASK-19X). */
export function unmarkTaskOpened(messageId: string | null | undefined): void {
  if (!messageId || !opened.includes(messageId)) return;
  opened = removeOpenedId(opened, messageId);
  emit();
  void persist(opened);
}

export function useOpenedIds(): string[] {
  return useSyncExternalStore(subscribeOpened, getOpenedIds, getOpenedIds);
}
