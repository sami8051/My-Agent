// Small state machine for the one-tap new chat.
// A new chat has no name and no form. The first message (text, voice only or
// pictures only) creates the chat and sends the message. If the chat cannot be
// made or the message cannot be sent, the message waits in the new chat itself
// with Try again, never in the main chat.

import { newChatNameFromText, uniqueChatName } from './new-chat-name.ts';

export interface NewChatFirstMessage {
  text: string;
  hasVoice: boolean;
  hasPictures: boolean;
  attachmentIds?: string[];
}

export interface NewChatFailure {
  message: NewChatFirstMessage;
  error: string;
}

export type NewChatPhase = 'idle' | 'composing' | 'creating' | 'open';

export interface NewChatState {
  phase: NewChatPhase;
  /** The chat name: "New chat" (numbered) or the first words. */
  name: string | null;
  /** Set after the chat is made on the PC. */
  botId: string | null;
  /** True once the owner changed the name in Chat settings. */
  ownerRenamed: boolean;
  /** True when the name came from the first words of the first message. */
  namedFromWords: boolean;
  /** True for a voice-only or picture-only first message waiting for its words. */
  awaitingWords: boolean;
  /** The first message waiting to be sent after the chat is made. */
  pending: NewChatFirstMessage | null;
  /** A message that could not be created or sent, shown in the new chat. */
  failed: NewChatFailure | null;
  /** True while the first message is being sent to the made chat. */
  sending: boolean;
}

export const initialNewChatState: NewChatState = {
  phase: 'idle',
  name: null,
  botId: null,
  ownerRenamed: false,
  namedFromWords: false,
  awaitingWords: false,
  pending: null,
  failed: null,
  sending: false,
};

export type NewChatEvent =
  | { type: 'start' }
  | { type: 'leave' }
  | { type: 'submit'; message: NewChatFirstMessage; existingNames: string[] }
  | { type: 'created'; botId: string }
  | { type: 'createFailed'; message: string }
  | { type: 'sendFailed'; message: string }
  | { type: 'sent' }
  | { type: 'wordsKnown'; text: string; existingNames: string[] }
  | { type: 'ownerRenamed' }
  | { type: 'retry'; existingNames: string[] };

export type NewChatEffect =
  | { type: 'create'; name: string; message: NewChatFirstMessage }
  | { type: 'send'; botId: string; message: NewChatFirstMessage }
  | { type: 'rename'; botId: string; name: string };

export interface NewChatTransition {
  state: NewChatState;
  effects: NewChatEffect[];
}

/** The chat name for a first message and whether it came from words. */
export function firstChatName(
  message: NewChatFirstMessage,
  existingNames: string[],
  max?: number,
): { name: string; fromWords: boolean } {
  const fromWords = newChatNameFromText(message.text, max) !== 'New chat';
  const base = fromWords ? newChatNameFromText(message.text, max) : 'New chat';
  return { name: uniqueChatName(base, existingNames, max), fromWords };
}

function same(state: NewChatState): NewChatTransition {
  return { state, effects: [] };
}

/** One pure step. The caller runs the effects and feeds the answers back. */
export function reduceNewChat(state: NewChatState, event: NewChatEvent): NewChatTransition {
  switch (event.type) {
    case 'start': {
      if (state.phase === 'composing' || state.phase === 'creating') return same(state);
      return {
        state: {
          ...initialNewChatState,
          phase: 'composing',
        },
        effects: [],
      };
    }
    case 'leave': {
      if (state.phase === 'idle') return same(state);
      return { state: initialNewChatState, effects: [] };
    }
    case 'submit': {
      if (state.phase !== 'composing') return same(state);
      const picked = firstChatName(event.message, event.existingNames);
      const awaitingWords = !picked.fromWords && event.message.hasVoice;
      const next: NewChatState = {
        ...initialNewChatState,
        phase: 'creating',
        name: picked.name,
        namedFromWords: picked.fromWords,
        awaitingWords,
        pending: event.message,
      };
      return {
        state: next,
        effects: [{ type: 'create', name: picked.name, message: event.message }],
      };
    }
    case 'created': {
      if (state.phase !== 'creating' || !state.pending) return same(state);
      return {
        state: {
          ...state,
          phase: 'open',
          botId: event.botId,
          sending: true,
          failed: null,
        },
        effects: [{ type: 'send', botId: event.botId, message: state.pending }],
      };
    }
    case 'createFailed': {
      if (state.phase !== 'creating' || !state.pending) return same(state);
      return {
        state: {
          ...state,
          phase: 'composing',
          botId: null,
          pending: null,
          failed: { message: state.pending, error: event.message },
          sending: false,
        },
        effects: [],
      };
    }
    case 'sendFailed': {
      if (state.phase !== 'open' || !state.pending) return same(state);
      return {
        state: {
          ...state,
          pending: null,
          failed: { message: state.pending, error: event.message },
          sending: false,
        },
        effects: [],
      };
    }
    case 'sent': {
      if (state.phase !== 'open') return same(state);
      return {
        state: { ...state, pending: null, failed: null, sending: false },
        effects: [],
      };
    }
    case 'wordsKnown': {
      if (
        state.phase !== 'open' ||
        !state.botId ||
        !state.awaitingWords ||
        state.ownerRenamed ||
        state.namedFromWords
      ) {
        return same(state);
      }
      if (newChatNameFromText(event.text) === 'New chat') return same(state);
      const name = uniqueChatName(newChatNameFromText(event.text), event.existingNames);
      return {
        state: { ...state, name, namedFromWords: true, awaitingWords: false },
        effects: [{ type: 'rename', botId: state.botId, name }],
      };
    }
    case 'ownerRenamed': {
      if (state.ownerRenamed) return same(state);
      return {
        state: { ...state, ownerRenamed: true, awaitingWords: false },
        effects: [],
      };
    }
    case 'retry': {
      if (!state.failed) return same(state);
      const message = state.failed.message;
      if (state.botId) {
        return {
          state: {
            ...state,
            phase: 'open',
            pending: message,
            failed: null,
            sending: true,
          },
          effects: [{ type: 'send', botId: state.botId, message }],
        };
      }
      const picked = firstChatName(message, event.existingNames);
      const awaitingWords = !picked.fromWords && message.hasVoice;
      return {
        state: {
          ...state,
          phase: 'creating',
          name: picked.name,
          namedFromWords: picked.fromWords,
          awaitingWords,
          pending: message,
          failed: null,
          sending: false,
        },
        effects: [{ type: 'create', name: picked.name, message }],
      };
    }
    default:
      return same(state);
  }
}

/** The chat key this new chat owns. It is never the main chat. */
export function newChatChatKey(state: NewChatState): string {
  return state.botId ? `bot:${state.botId}` : 'new-chat';
}
