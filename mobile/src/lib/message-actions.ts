// Message reactions and the pass card (Send to another chat).
// Names and toggle rules follow ../nod/src/web/lib/reactions.ts and shared/emoji.ts.

import type { Bot, Message } from '../api/types.ts';

export const REACTIONS = ['👍', '❤️', '😂', '🎉', '😮', '🙏', '😢'] as const;

/** Small round badge of the agent's reaction on the owner's bubble (TASK-18C A2). */
export const REACTION_BADGE_SIZE = 26;
/** Ring in the page colour around the badge. */
export const REACTION_BADGE_RING = 2;
/** The badge sits half outside the lower right edge of the bubble. */
export const REACTION_BADGE_OFFSET = REACTION_BADGE_SIZE / 2;
export const REACTION_BADGE_EMOJI = 14;

const REACTION_NAMES: Record<string, string> = {
  '👍': 'thumbs up',
  '👎': 'thumbs down',
  '❤️': 'red heart',
  '😂': 'face with tears of joy',
  '🎉': 'party popper',
  '😮': 'face with open mouth',
  '😢': 'crying face',
  '🙏': 'folded hands',
};

function stripVariation(value: string): string {
  return value.replace(/\uFE0F/g, '');
}

/** Compares two reactions the way the engine does (variation selectors ignored). */
export function sameReaction(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return stripVariation(a) === stripVariation(b);
}

/** Tapping the chosen emoji again takes the reaction away. */
export function nextReaction(current: string | null, selected: string): string | null {
  return current && sameReaction(current, selected) ? null : selected;
}

export function reactionName(value: string): string {
  return REACTION_NAMES[stripVariation(value)] ?? value;
}

/** Emoji accepted by the engine: one grapheme that is an emoji. */
export function isReactionEmoji(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try {
    const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
    if ([...segmenter.segment(value)].length !== 1) return false;
  } catch {
    if ([...value].length > 4) return false;
  }
  if (/^\p{Emoji_Modifier}$/u.test(value)) return false;
  return /\p{Extended_Pictographic}/u.test(value);
}

export function isPassCard(message: Message): boolean {
  return message.presentation?.type === 'pass';
}

/** The chat a pass card targets, by name. */
export function passTargetName(message: Message, bots: Bot[]): string {
  const presentation = message.presentation as { botId?: unknown } | undefined;
  const botId = typeof presentation?.botId === 'string' ? presentation.botId : null;
  const bot = botId ? bots.find((entry) => entry.id === botId) : undefined;
  return bot?.name || 'the chat';
}

/** A message may be answered when it is not a card-only or system-only row. */
export function canReplyToMessage(message: Message): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false;
  return Boolean(message.text || message.displayText || message.attachments?.length || message.presentation);
}

/** The clean text used by Copy and Share. */
export function cleanMessageText(message: Message): string {
  return (message.displayText || message.text || '').trim();
}
