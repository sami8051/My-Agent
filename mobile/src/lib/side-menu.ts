// Pure helpers for the one side menu: reordering tabs, sorting chats,
// which channels are really connected, and the reply box attachment.

import type { Bot, ChannelsAnswer, Message } from '../api/types.ts';
import type { MyAppLayout } from './my-apps-layout.ts';

export interface SideMenuPageStyle {
  translateX: number;
  opacity: number;
  radius: number;
}

/**
 * Visual end state of the page while the side menu is open. It does not depend
 * on reduced motion: with animations off the page still moves aside and stays
 * opaque, so the menu is fully readable (TASK-17C A1). Only the duration of
 * the way there changes.
 */
export function sideMenuPageStyle(progress: number, menuWidth: number): SideMenuPageStyle {
  'worklet';
  const value = Math.max(0, Math.min(1, progress));
  return {
    translateX: value * menuWidth,
    opacity: 1,
    radius: value > 0.01 ? 20 : 0,
  };
}

export interface SideMenuAccessibility {
  /** Hide the menu panel from TalkBack while it is closed. */
  panelHidden: boolean;
  /** Hide the page from TalkBack while the menu is open. */
  pageHidden: boolean;
  /** The open menu is a modal view for TalkBack. */
  pageModal: boolean;
}

/** TalkBack sees only the part that is in front (TASK-17C A8). */
export function sideMenuAccessibility(open: boolean): SideMenuAccessibility {
  return { panelHidden: !open, pageHidden: open, pageModal: open };
}

export function sideMenuAnimationMs(reduceMotion: boolean): number {
  return reduceMotion ? 0 : 220;
}

/** A copy of the list with the item at `from` moved to `to` (bounds clamped). */
export function moveEntry<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return [...list];
  const target = Math.max(0, Math.min(list.length - 1, to));
  if (target === from) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item as T);
  return next;
}

/** The index a dragged row lands on for a vertical drag of `dy` over rows of `rowHeight`. */
export function draggedIndex(from: number, dy: number, rowHeight: number, length: number): number {
  if (!(rowHeight > 0) || length <= 0) return from;
  const shift = Math.round(dy / rowHeight);
  return Math.max(0, Math.min(length - 1, from + shift));
}

/** New layout with the tab at `from` moved to `to`. */
export function moveLayoutTab(layout: MyAppLayout, from: number, to: number): MyAppLayout {
  return { ...layout, tabs: moveEntry(layout.tabs, from, to) };
}

/** Next index for TalkBack "Move up" (-1) or "Move down" (+1); null when it would fall out. */
export function moveTabTarget(length: number, index: number, direction: -1 | 1): number | null {
  if (index < 0 || index >= length) return null;
  const target = index + direction;
  if (target < 0 || target >= length) return null;
  return target;
}

/** Other chats, newest first. Chats without any time go last. */
export function sortChatsNewestFirst(bots: readonly Bot[]): Bot[] {
  const time = (bot: Bot): number => {
    const raw = bot.lastMessage?.at ?? bot.latestReply?.at ?? '';
    const value = Date.parse(raw);
    return Number.isFinite(value) ? value : -Infinity;
  };
  return [...bots]
    .map((bot, index) => ({ bot, index, at: time(bot) }))
    .sort((a, b) => (b.at === a.at ? a.index - b.index : b.at - a.at))
    .map((entry) => entry.bot);
}

/**
 * Chats shown in the side menu: the newest six, but the chosen chat is always
 * one of them. With more than six an "All chats (n)" row opens the full list.
 */
export function visibleMenuChats(
  botsNewestFirst: readonly Bot[],
  chosenBotId: string | null,
  limit = 6,
): { visible: Bot[]; total: number; all: boolean } {
  const total = botsNewestFirst.length;
  if (total <= limit) return { visible: [...botsNewestFirst], total, all: false };
  const visible = botsNewestFirst.slice(0, limit);
  if (chosenBotId && !visible.some((bot) => bot.id === chosenBotId)) {
    const chosen = botsNewestFirst.find((bot) => bot.id === chosenBotId);
    if (chosen) visible[visible.length - 1] = chosen;
  }
  return { visible, total, all: true };
}

const CHANNEL_NAMES: Record<string, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
};

export interface ConnectedChannel {
  provider: string;
  name: string;
  state: string;
}

/**
 * Channels that are really connected according to GET /api/channels.
 * A channel counts only when it is configured, available and without error.
 */
export function connectedChannels(answer: ChannelsAnswer | null | undefined): ConnectedChannel[] {
  const list = answer?.channels?.channels;
  if (!Array.isArray(list)) return [];
  const result: ConnectedChannel[] = [];
  for (const entry of list) {
    if (!entry || typeof entry.provider !== 'string') continue;
    if (entry.status !== 'configured') continue;
    if (entry.available === false || entry.error) continue;
    const provider = entry.provider;
    result.push({
      provider,
      name: CHANNEL_NAMES[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1),
      state: 'Connected',
    });
  }
  return result;
}

export interface ReplyAttachment {
  id: string;
  name: string;
  url: string;
  isImage: boolean;
}

/** The attachment shown small in the reply box: the first image, or the first file. */
export function replyAttachment(message: Message | undefined): ReplyAttachment | null {
  const attachments = message?.attachments ?? [];
  if (!attachments.length) return null;
  const first = attachments.find((artifact) => artifact.mimeType.toLowerCase().startsWith('image/')) ?? attachments[0];
  if (!first) return null;
  return {
    id: first.id,
    name: first.name,
    url: first.url,
    isImage: first.mimeType.toLowerCase().startsWith('image/'),
  };
}
