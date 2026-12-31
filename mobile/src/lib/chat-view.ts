// Pure helpers for the chat screen: what a new chat shows and owns.

export const NEW_CHAT_EMPTY_LINE = 'What can I do for you?';

/** The one quiet line above the message field while the chat has no messages (TASK-19A 4). */
export const EMPTY_CHAT_NOTE = 'My Agent can make mistakes.';

/**
 * The name in the message placeholder. The server does not say whether a chat
 * name was typed by the owner or made from its first sentence, so after a
 * restart the app cannot tell them apart. The message field says My Agent
 * everywhere.
 */
export function composerChatName(input: {
  composingChat: boolean;
  activeBotName?: string | null;
}): string {
  // A new chat and the main chat keep the app name; every saved chat uses its own name (TASK-18C A4).
  if (input.composingChat) return 'My Agent';
  const name = (input.activeBotName ?? '').trim();
  return name || 'My Agent';
}

/** The "model is gone" notice belongs to the open saved chat, never to a new chat. */
export function showChatModelGone(input: { composingChat: boolean; modelGone: boolean }): boolean {
  return input.modelGone && !input.composingChat;
}
