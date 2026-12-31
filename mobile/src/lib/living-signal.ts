// Tiny signal from the message field to the living mark: when the owner types,
// the mark glances down once (TASK-19A 2). Throttled so one glance follows a
// short burst of keys, not every letter.

type Listener = () => void;

const listeners = new Set<Listener>();
let lastAt = Number.NEGATIVE_INFINITY;

export const TYPING_GLANCE_THROTTLE_MS = 400;

export function noteTyping(now: number = Date.now()): void {
  if (now - lastAt < TYPING_GLANCE_THROTTLE_MS) return;
  lastAt = now;
  for (const listener of [...listeners]) listener();
}

export function subscribeTyping(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper: forget the last signal. */
export function resetTypingSignal(): void {
  lastAt = Number.NEGATIVE_INFINITY;
}
