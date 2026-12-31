// Start fresh in a chat: clear the context or start the conversation over.
// Calls follow ../nod/src/server/app.ts (/api/conversation/restart-context and
// /api/conversation/reset) and ../nod/src/web/pages/chat.tsx.

import type { AppState } from '../api/types.ts';

export const CLEAR_CONTEXT_TITLE = 'Clear what this chat keeps in mind';
export const CLEAR_CONTEXT_BODY =
  'My Agent will forget the earlier messages in this chat when it answers next. The messages stay in the chat. Nothing else is removed.';
export const CLEAR_CONTEXT_ACTION = 'Clear context';

export const RESET_CHAT_TITLE = 'Start the conversation over';
export const RESET_CHAT_BODY =
  'A new empty conversation starts for this chat. Earlier messages are no longer used, open work in this chat stops, and this cannot be undone.';
export const RESET_CHAT_ACTION = 'Start over';

export const RESET_NOT_ALLOWED_TEXT = 'This server does not allow starting the conversation over.';

/** The turn that restart-context clears up to, or null when there is none. */
export function clearContextTurnId(state: AppState): string | null {
  if (state.chatRecovery?.turnId) return state.chatRecovery.turnId;
  const turns = state.turns ?? [];
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn?.id) return turn.id;
  }
  return null;
}

/** The engine offers reset only when the server configuration allows it. */
export function canResetConversation(state: AppState): boolean {
  return Boolean(state.configuration?.conversationResetEnabled);
}

export function isResetNotAllowed(error: { status?: number | null }): boolean {
  return error.status === 404;
}
