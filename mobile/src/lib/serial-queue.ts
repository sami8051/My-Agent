// One queue that runs async tasks one after another, in the order they were
// added. A failing task never stops the next one.

export interface SerialQueue {
  run<T>(task: () => Promise<T>): Promise<T>;
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(
        () => task(),
        () => task(),
      );
      tail = next.catch(() => undefined);
      return next;
    },
  };
}

export interface ValueGuard<T> {
  /** True when the value is not the same as the last accepted one. */
  accept(value: T): boolean;
  reset(): void;
}

/** Accepts a value once and ignores a repeated same value until it changes or resets. */
export function createValueGuard<T>(): ValueGuard<T> {
  let has = false;
  let last: T | undefined;
  return {
    accept(value: T): boolean {
      if (has && Object.is(last, value)) return false;
      has = true;
      last = value;
      return true;
    },
    reset(): void {
      has = false;
      last = undefined;
    },
  };
}
