// Text extras in messages: @mentions of chats and the link preview opened call.
// Shapes follow ../nod/src/server/link-previews.ts and the engine's mention pins.

import type { Bot } from '../api/types.ts';

export type LinkPreviewSource = 'text' | 'preview' | 'tooltip' | 'player';

export const LINK_PREVIEW_MAX_URL = 2048;

/** Body for POST /api/link-preview/opened, or null for an unusable address. */
export function linkOpenedBody(
  url: string,
  source: LinkPreviewSource,
): { url: string; source: LinkPreviewSource } | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > LINK_PREVIEW_MAX_URL) return null;
  return { url: trimmed, source };
}

export interface MentionPin {
  botId: string;
  name: string;
  start: number;
  end: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Finds @Name mentions of known chats in the text. */
export function parseMentions(text: string, bots: Bot[]): MentionPin[] {
  if (!text || !bots.length) return [];
  const names = bots
    .filter((bot) => bot && typeof bot.name === 'string' && bot.name.trim())
    .map((bot) => ({ bot, name: bot.name.trim() }))
    .sort((a, b) => b.name.length - a.name.length);
  if (!names.length) return [];
  const pins: MentionPin[] = [];
  let index = 0;
  while (index < text.length) {
    const at = text.indexOf('@', index);
    if (at === -1) break;
    const boundaryBefore = at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1] ?? '');
    if (!boundaryBefore) {
      index = at + 1;
      continue;
    }
    let matched: MentionPin | null = null;
    for (const entry of names) {
      const candidate = `@${entry.name}`;
      if (text.slice(at, at + candidate.length).toLowerCase() !== candidate.toLowerCase()) continue;
      const after = text[at + candidate.length] ?? '';
      if (/[\p{L}\p{N}]/u.test(after)) continue;
      matched = { botId: entry.bot.id, name: entry.name, start: at, end: at + candidate.length };
      break;
    }
    if (matched) {
      pins.push(matched);
      index = matched.end;
    } else {
      index = at + 1;
    }
  }
  return pins;
}

export interface MentionPart {
  text: string;
  botId?: string;
}

/** Splits text around known mentions; unknown @words stay plain text of their own. */
export function splitMentions(text: string, bots: Bot[]): MentionPart[] {
  if (!text) return [];
  const pins = parseMentions(text, bots);
  const parts: MentionPart[] = [];
  const pushPlain = (value: string) => {
    if (!value) return;
    // Unknown @tokens get their own part so they are easy to style or ignore.
    const pattern = new RegExp(`(@[^\\s@]+)`, 'g');
    let last = 0;
    for (const match of value.matchAll(pattern)) {
      const index = match.index ?? 0;
      if (index > last) parts.push({ text: value.slice(last, index) });
      parts.push({ text: match[0] });
      last = index + match[0].length;
    }
    if (last < value.length) parts.push({ text: value.slice(last) });
  };
  let cursor = 0;
  for (const pin of pins) {
    if (pin.start > cursor) pushPlain(text.slice(cursor, pin.start));
    parts.push({ text: text.slice(pin.start, pin.end), botId: pin.botId });
    cursor = pin.end;
  }
  if (cursor < text.length) pushPlain(text.slice(cursor));
  return parts;
}

export { escapeRegExp };
