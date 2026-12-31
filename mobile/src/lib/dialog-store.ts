// One app-wide place for the alert that is on screen. The queue in alert.ts
// shows requests one at a time through this store; AppDialog renders it.

import type { AlertRequest } from './alert-queue.ts';

type Listener = () => void;

let current: AlertRequest | null = null;
const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

export function showAppDialog(request: AlertRequest): void {
  current = request;
  notify();
}

export function getAppDialog(): AlertRequest | null {
  return current;
}

export function closeAppDialog(request: AlertRequest): void {
  if (current !== request) return;
  current = null;
  notify();
}

export function subscribeAppDialog(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
