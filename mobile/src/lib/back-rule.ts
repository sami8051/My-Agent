// Back rule (TASK-18B 3): a chat opened from another page returns to that
// page on Back, at the same scroll place. Chat as the first page leaves the app,
// as before. No React Native imports, so Node tests can check the rule.

import type { MenuPlace } from './menu-places.ts';

/** Where the owner was before a chat opened. null is Chat as the first page. */
export type ChatOpenSource = MenuPlace | 'notification' | null;

export type ChatBackResult = 'previous' | 'exit';

/**
 * Back from a chat opened from Tasks, Goals, Library, an app, search or a
 * notification while the app was open: return to that page. Back from Chat
 * as the first page, or opened from Chat itself: leave the app.
 */
export function chatBackResult(source: ChatOpenSource): ChatBackResult {
  if (source === null || source === 'chat') return 'exit';
  return 'previous';
}

/**
 * Value for the Tabs navigator. "history" walks the tabs the owner visited:
 * Back from a chat opened from another page returns there, and Back from Chat
 * as the first page leaves the app.
 */
export const TABS_BACK_BEHAVIOR = 'history' as const;
