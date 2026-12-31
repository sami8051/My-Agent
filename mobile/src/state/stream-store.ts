// Holds the live reply streams in an external store, so a streaming update
// re-renders only the component that shows the streaming text.

import type { ActiveStream, StreamState } from '../lib/streams';

export class StreamStore {
  private active: Record<string, ActiveStream> = {};
  private version = 0;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  /** Raw open streams for one chat (null = main chat). */
  getCurrentActive = (): Record<string, ActiveStream> => this.active;

  /** Applies the stream state produced by the reducer and wakes subscribers. */
  apply = (state: StreamState): void => {
    this.active = state.active;
    this.version += 1;
    for (const listener of this.listeners) listener();
  };

  clear = (): void => {
    this.active = {};
    this.version += 1;
    for (const listener of this.listeners) listener();
  };
}
