// Small values of the signed-in owner that are kept on this phone.
// Everything here is deleted at sign-out.
import * as SecureStore from 'expo-secure-store';

import type { PauseStore } from '../lib/background-work';

const PAUSE_KEY = 'myagent.backgroundPause.v1';
export const BRIEF_TICKS_KEY = 'myagent.brief.ticks.v2';
/** 1.7.2 kept the titles of the points here. */
export const OLD_BRIEF_TICKS_KEY = 'phase19b.brief.ticks.v1';

export const pauseStore: PauseStore = {
  read: () => SecureStore.getItemAsync(PAUSE_KEY),
  write: (value) => SecureStore.setItemAsync(PAUSE_KEY, value),
  remove: () => SecureStore.deleteItemAsync(PAUSE_KEY),
};

export async function clearOwnerStorage(): Promise<void> {
  for (const key of [PAUSE_KEY, BRIEF_TICKS_KEY, OLD_BRIEF_TICKS_KEY]) {
    await SecureStore.deleteItemAsync(key).catch(() => undefined);
  }
}
