// Names for chats started with the one-tap New chat button. The name comes
// from the first message: first words, no markdown or line breaks, at most
// 24 characters as the engine counts them.

export const NEW_CHAT_NAME_LIMIT = 24;

const MARKDOWN_LINK = /\[([^\]]*)\]\([^)]*\)/g;
const EMPTY_NAME = 'New chat';

function clean(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(MARKDOWN_LINK, '$1')
    .replace(/[`*_~#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** First words of a message as a chat name. Empty or picture-only gives "New chat". */
export function newChatNameFromText(text: string, max: number = NEW_CHAT_NAME_LIMIT): string {
  const words = clean(text).split(' ').filter(Boolean);
  if (words.length === 0) return EMPTY_NAME;
  const picked: string[] = [];
  let count = 0;
  for (const word of words) {
    const chars = Array.from(word);
    const added = chars.length + (picked.length > 0 ? 1 : 0);
    if (count + added <= max) {
      picked.push(word);
      count += added;
      continue;
    }
    if (picked.length === 0) {
      return chars.slice(0, max).join('');
    }
    break;
  }
  const name = picked.join(' ');
  return name || EMPTY_NAME;
}

/**
 * Name of the chat made by a task that goes to My Agent: the first words of
 * the typed text (at most 24 characters, cut at a word). Only a voice message
 * keeps the name "Voice task" (TASK-18B 5).
 */
export function taskChatName(
  text: string,
  existing: string[],
  max: number = NEW_CHAT_NAME_LIMIT,
  voice = false,
): string {
  if (voice) return uniqueChatName('Voice task', existing, max);
  return uniqueChatName(newChatNameFromText(text, max), existing, max);
}

/** The same name twice gets a number, keeping within the limit. */
export function uniqueChatName(base: string, existing: string[], max: number = NEW_CHAT_NAME_LIMIT): string {
  const taken = new Set(existing.map((name) => name.trim().toLowerCase()));
  const cleanBase = newChatNameFromText(base, max);
  if (!taken.has(cleanBase.toLowerCase())) return cleanBase;
  for (let n = 2; n < 1000; n += 1) {
    const suffix = ` ${n}`;
    const room = max - suffix.length;
    const candidate = `${Array.from(cleanBase).slice(0, room).join('').trim()}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return Array.from(cleanBase).slice(0, max).join('');
}
