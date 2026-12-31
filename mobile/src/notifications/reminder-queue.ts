// Durable queue of reminder changes made from notification buttons (TASK-15 A2).
// Changes belong to the signed-in server; sign-out deletes the queue for good.

import * as SecureStore from 'expo-secure-store';
import type { ApiClient } from '../api/client';
import { MyAppsError } from '../api/client';
import {
  clearQueueOnSignOut,
  enqueueChange,
  queueForServer,
  createPressDeduper,
  removeChanges,
  type QueuedChange,
} from '../lib/reminder-actions.ts';

const QUEUE_KEY = 'myagent.reminders.queue.v1';
const PRESSES_KEY = 'myagent.reminders.presses.v1';

let chain: Promise<unknown> = Promise.resolve();

function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.catch(() => undefined).then(work);
  chain = run.catch(() => undefined);
  return run;
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await SecureStore.getItemAsync(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(key: string, value: unknown): Promise<void> {
  try {
    await SecureStore.setItemAsync(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the change stays in memory for this process only.
  }
}

export async function readReminderQueue(): Promise<QueuedChange[]> {
  const value = await readJson<unknown>(QUEUE_KEY, []);
  return Array.isArray(value) ? (value as QueuedChange[]) : [];
}

export function enqueueReminderChange(change: QueuedChange): Promise<QueuedChange[]> {
  return serial(async () => {
    const current = await readReminderQueue();
    const next = enqueueChange(current, change);
    if (next !== current) await writeJson(QUEUE_KEY, next);
    return next;
  });
}

export function removeQueuedChanges(clientIds: string[]): Promise<QueuedChange[]> {
  return serial(async () => {
    const current = await readReminderQueue();
    const next = removeChanges(current, clientIds);
    if (next.length !== current.length) await writeJson(QUEUE_KEY, next);
    return next;
  });
}

export function clearReminderQueue(): Promise<void> {
  return serial(async () => {
    const empty = clearQueueOnSignOut();
    await writeJson(QUEUE_KEY, empty);
    try {
      await SecureStore.deleteItemAsync(QUEUE_KEY);
      await SecureStore.deleteItemAsync(PRESSES_KEY);
    } catch {
      // Nothing stored.
    }
  });
}

/** Accepts a press once by notification identifier + action, also across app restarts. */
export function acceptReminderPress(key: string): Promise<boolean> {
  return serial(async () => {
    const seen = await readJson<string[]>(PRESSES_KEY, []);
    const deduper = createPressDeduper(Array.isArray(seen) ? seen : []);
    if (!deduper.accept(key)) return false;
    const keys: string[] = [];
    const all = [...(Array.isArray(seen) ? seen : []), key];
    for (let i = Math.max(0, all.length - 100); i < all.length; i += 1) keys.push(all[i] as string);
    await writeJson(PRESSES_KEY, keys);
    return true;
  });
}

/** Sends the queued changes of this server to it; keeps what could not be sent. */
export async function flushReminderQueue(api: ApiClient, server: string): Promise<number> {
  const queue = queueForServer(await readReminderQueue(), server);
  const sent: string[] = [];
  for (const change of queue) {
    try {
      if (change.action === 'done' && change.reminderId) {
        await api.doneMyAppReminder(change.reminderId, {
          clientId: change.clientId,
          at: change.at,
          ...(change.date ? { date: change.date } : {}),
        });
      } else if (change.action === 'snooze' && change.reminderId && change.snooze) {
        await api.snoozeMyAppReminder(change.reminderId, change.snooze, { clientId: change.clientId, at: change.at });
      } else if (change.action === 'delete' && change.reminderId) {
        await api.deleteMyAppReminder(change.reminderId);
      } else if (change.action === 'update' && change.reminderId) {
        await api.updateMyAppReminderFull(change.reminderId, change.body ?? {}, { clientId: change.clientId, at: change.at });
      } else if (change.action === 'create') {
        await api.createMyAppReminder(change.body ?? {}, { clientId: change.clientId, at: change.at });
      } else if (change.action === 'dailyAt') {
        const value = change.body?.dailyAt;
        await api.patchMyAppsTodoSettings({ dailyAt: typeof value === 'string' ? value : null });
      } else {
        // Nothing to send for this entry.
      }
      sent.push(change.clientId);
    } catch (error) {
      if (error instanceof MyAppsError) {
        if (error.kind === 'not_reachable' || error.kind === 'timeout') break;
        if (error.kind === 'wrong_key') break;
        if (error.kind === 'not_set_up' && error.status !== 404) break;
        // A refusal from the server (deleted reminder, bad body): drop this change so it never loops.
        sent.push(change.clientId);
        continue;
      }
      break;
    }
  }
  if (sent.length > 0) await removeQueuedChanges(sent);
  return sent.length;
}
