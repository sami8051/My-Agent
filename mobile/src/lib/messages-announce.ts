// Chooses which chat messages to announce: assistant messages that arrived
// since the last look and were not seen in the app, at most one per chat,
// with the start of the text. Never on the first look after signing in.

export interface AnnounceMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt?: string;
}

export interface AnnounceChat {
  /** "main" or "bot:<id>". */
  chat: string;
  name: string;
  /** Oldest first, as they come in /api/state. */
  messages: AnnounceMessage[];
}

export interface AnnounceInput {
  chats: AnnounceChat[];
  /** Last message id the task saw per chat. Null means the first look after signing in. */
  lastSeenIds: Record<string, string> | null;
  /** Last message id that AppProvider knows was on screen per chat (the app's own truth). */
  seenInApp?: Record<string, string>;
}

export interface Announcement {
  chat: string;
  messageId: string;
  title: string;
  body: string;
  botId: string | null;
}

export interface AnnounceResult {
  announcements: Announcement[];
  nextSeenIds: Record<string, string>;
}

const MAX_BODY = 140;

/**
 * Which chat counts as "seen" right now: only the chat that is open on the
 * screen while the phone app is in front. Null when nothing may be marked.
 */
export function chatSeenTarget(input: {
  chatOnScreen: boolean;
  appInFront: boolean;
  activeBotId: string | null;
}): string | null {
  if (!input.chatOnScreen || !input.appInFront) return null;
  return input.activeBotId ? `bot:${input.activeBotId}` : 'main';
}

/** Adds one chat's seen id to the map without touching the other chats. */
export function mergeSeenInApp(
  current: Record<string, string>,
  chat: string,
  messageId: string,
): Record<string, string> {
  if (!chat || !messageId) return current;
  if (current[chat] === messageId) return current;
  return { ...current, [chat]: messageId };
}

export function startOfText(text: string, max = MAX_BODY): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function indexOfId(messages: AnnounceMessage[], id: string | undefined): number {
  if (!id) return -1;
  return messages.findIndex((message) => message.id === id);
}

/**
 * Picks at most one announcement per chat: the newest unseen assistant message.
 * The "seen" mark comes from lastSeenIds (the task's last look) and from
 * seenInApp (what AppProvider already knows).
 */
export function chooseAnnouncements(input: AnnounceInput): AnnounceResult {
  const nextSeenIds: Record<string, string> = { ...(input.lastSeenIds ?? {}) };
  const announcements: Announcement[] = [];
  const firstLook = input.lastSeenIds === null;

  for (const chat of input.chats) {
    const messages = Array.isArray(chat.messages) ? chat.messages : [];
    const newest = messages[messages.length - 1];
    if (newest) nextSeenIds[chat.chat] = newest.id;
    if (firstLook) continue;

    const lastLookAt = indexOfId(messages, input.lastSeenIds?.[chat.chat]);
    const seenAt = indexOfId(messages, input.seenInApp?.[chat.chat]);
    const startIndex = Math.max(lastLookAt, seenAt) + 1;

    let chosen: AnnounceMessage | null = null;
    for (let i = startIndex; i < messages.length; i += 1) {
      const message = messages[i];
      if (!message) continue;
      if (message.role !== 'assistant') continue;
      if (!message.text || !message.text.trim()) continue;
      chosen = message;
    }
    if (!chosen) continue;

    const botId = chat.chat.startsWith('bot:') ? chat.chat.slice(4) : null;
    announcements.push({
      chat: chat.chat,
      messageId: chosen.id,
      title: 'My Agent',
      body: startOfText(chosen.text),
      botId,
    });
  }

  return { announcements, nextSeenIds };
}
