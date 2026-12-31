// Waits on /api/changes while a My apps screen is open and the app is in front.
// Growing pauses after an error. Stops on leaving the screen, in the background
// and on sign-out.

import { useEffect, useRef } from 'react';
import { AppState as RNAppState } from 'react-native';
import { MyAppsError } from '../api/client';
import { getSession } from '../api/session';
import { useApp } from './AppProvider';

export function useMyAppsLive(options: {
  revision: number;
  onChange: (revision: number) => void;
  enabled?: boolean;
}): void {
  const { api } = useApp();
  const revisionRef = useRef(options.revision);
  revisionRef.current = options.revision;
  const onChangeRef = useRef(options.onChange);
  onChangeRef.current = options.onChange;
  const enabled = options.enabled !== false;

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let mistake = 0;
    let running = false;

    const inFront = () => RNAppState.currentState === 'active';

    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void loop();
      }, delay);
    };

    const loop = async () => {
      if (stopped || running) return;
      if (!inFront() || !getSession()) return;
      running = true;
      controller = new AbortController();
      const since = revisionRef.current;
      try {
        const next = await api.getMyAppsChanges(since, controller.signal);
        if (stopped) return;
        mistake = 0;
        // A higher revision is new work; a lower one is a fresh PC. Load again in both cases.
        if (next !== since) {
          revisionRef.current = next;
          onChangeRef.current(next);
        }
        running = false;
        if (!stopped && inFront() && getSession()) schedule(100);
      } catch (error) {
        running = false;
        if (stopped) return;
        if (error instanceof MyAppsError && (error.kind === 'not_set_up' || error.kind === 'wrong_key')) {
          return;
        }
        if (error instanceof MyAppsError && (error.kind === 'not_reachable' || error.kind === 'timeout')) {
          mistake = Math.min(mistake + 1, 6);
          schedule(Math.min(60_000, 2000 * 2 ** (mistake - 1)));
          return;
        }
        mistake = Math.min(mistake + 1, 6);
        schedule(Math.min(60_000, 2000 * 2 ** (mistake - 1)));
      }
    };

    const backgroundSubscription = RNAppState.addEventListener('change', (state) => {
      if (state === 'active') {
        mistake = 0;
        void loop();
      } else {
        controller?.abort();
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      }
    });

    void loop();

    return () => {
      stopped = true;
      controller?.abort();
      if (timer) clearTimeout(timer);
      backgroundSubscription.remove();
    };
  }, [api, enabled]);
}
