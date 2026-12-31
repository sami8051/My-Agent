// Pure helpers for chat list avatars and chat model selection.

import type { Bot, ModelChoice, ModelConnection, ModelsResponse, ModelSelection } from '../api/types';
import { ownerName } from './bidi.ts';

const UPLOADED_AVATAR = /^\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type BotAvatarKind =
  | { kind: 'upload'; path: string }
  | { kind: 'emoji'; emoji: string }
  | { kind: 'letter'; letter: string };

/** The first visible letter of a chat name for its quiet tinted circle. */
export function botInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const first = Array.from(trimmed)[0] ?? '?';
  return /[A-Za-z]/.test(first) ? first.toUpperCase() : first;
}

/** What a bot's avatar field means: an uploaded picture path, one emoji, or its first letter. */
export function botAvatarKind(avatar: string | undefined | null, name: string): BotAvatarKind {
  const value = (avatar ?? '').trim();
  if (value && UPLOADED_AVATAR.test(value)) return { kind: 'upload', path: value };
  if (value && Array.from(value).length <= 8 && !/^[A-Za-z0-9\s]+$/.test(value)) {
    return { kind: 'emoji', emoji: value };
  }
  return { kind: 'letter', letter: botInitial(name) };
}

export interface FoundSelection {
  connection: ModelConnection | null;
  model: ModelChoice | null;
}

export function findModelSelection(models: ModelsResponse | null, selection: ModelSelection | null | undefined): FoundSelection {
  if (!models || !selection) return { connection: null, model: null };
  const connection = models.connections.find((item) => item.id === selection.connectionId) ?? null;
  const model = connection?.models.find((item) => item.id === selection.modelId) ?? null;
  return { connection, model };
}

/** Drops a maker prefix only when the rest of the name starts with the same maker. */
export function shortModelName(name: string): string {
  const trimmed = name.trim();
  const match = /^([^:]+):\s*(.+)$/.exec(trimmed);
  if (!match) return trimmed;
  const maker = match[1]?.trim() ?? '';
  const rest = match[2]?.trim() ?? '';
  if (!maker || !rest) return trimmed;
  if (rest.toLowerCase().startsWith(`${maker.toLowerCase()} `) || rest.toLowerCase() === maker.toLowerCase()) {
    return rest;
  }
  return trimmed;
}

/** The name of the open chat for the message field, or the main chat name. */
/** Placeholder name width: short enough that the phone never cuts the name mid-letter. */
export const PLACEHOLDER_NAME_MAX = 32;

export function composerPlaceholder(chatName: string | null | undefined): string {
  const name = (chatName ?? '').trim();
  return `Message ${name ? ownerName(name, PLACEHOLDER_NAME_MAX) : 'My Agent'}`;
}

/** The short name shown under a chat's name in the header. */
export function modelShortName(models: ModelsResponse | null, selection: ModelSelection | null | undefined): string {
  const found = findModelSelection(models, selection);
  if (found.model) return shortModelName(found.model.name);
  if (selection) {
    const tail = selection.modelId.split('/').pop() || selection.modelId;
    return tail;
  }
  return '';
}

/**
 * True when a chat's chosen model is no longer available: its connection or
 * model is gone, or the connection needs a new sign-in. The app never switches by itself.
 */
export function isChatModelGone(models: ModelsResponse | null, selection: ModelSelection | null | undefined): boolean {
  if (!models || !selection) return false;
  const found = findModelSelection(models, selection);
  if (!found.connection || !found.model) return true;
  return found.connection.status !== 'connected';
}

export function sameModelSelection(a: ModelSelection | null | undefined, b: ModelSelection | null | undefined): boolean {
  if (!a || !b) return false;
  return a.connectionId === b.connectionId && a.modelId === b.modelId && a.effort === b.effort;
}

/** Chats that still need a model change for "Use in all chats". */
export function chatsNeedingModel(bots: Bot[], selection: ModelSelection | null | undefined): Bot[] {
  if (!selection) return [];
  return bots.filter((bot) => !sameModelSelection(bot.model, selection));
}

export interface BulkModelReport {
  changed: string[];
  unchanged: string[];
  failed: Array<{ name: string; reason: string }>;
}

export function bulkModelReport(
  bots: Bot[],
  selection: ModelSelection,
  outcomes: Array<{ bot: Bot; changed?: boolean; error?: string }>,
): BulkModelReport {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const failed: Array<{ name: string; reason: string }> = [];
  void bots;
  for (const outcome of outcomes) {
    if (outcome.error) {
      failed.push({ name: outcome.bot.name, reason: outcome.error });
      continue;
    }
    const didChange =
      typeof outcome.changed === 'boolean' ? outcome.changed : !sameModelSelection(outcome.bot.model, selection);
    if (didChange) changed.push(outcome.bot.name);
    else unchanged.push(outcome.bot.name);
  }
  return { changed, unchanged, failed };
}

/** A sentence that reports changed, unchanged and failed chats separately. */
export function bulkModelSentence(total: number, report: BulkModelReport): string {
  if (total === 0) return 'There are no other chats yet.';
  if (report.failed.length === 0 && report.unchanged.length === 0) {
    return `Saved in ${report.changed.length} ${report.changed.length === 1 ? 'chat' : 'chats'}.`;
  }
  const parts = [`Saved in ${report.changed.length} of ${total}.`];
  if (report.unchanged.length > 0) {
    parts.push(`${report.unchanged.length} already had it: ${report.unchanged.join(', ')}.`);
  }
  if (report.failed.length > 0) {
    const failed = report.failed.map((entry) => `${entry.name}: ${entry.reason}`).join('; ');
    parts.push(`Not changed: ${failed}.`);
  }
  return parts.join(' ');
}

/** Body for POST /api/bots: model is left out when no model was chosen. */
export function newChatBody(name: string, model: ModelSelection | null): { name: string; model?: ModelSelection } {
  return model ? { name, model } : { name };
}

export interface BotChangeBody {
  name?: string;
  instructions?: string;
  avatar?: string;
  model?: ModelSelection;
}

/** Only the fields that differ from the bot's current values go in PATCH /api/bots/:id. */
export function botChangeBody(
  bot: Pick<Bot, 'name' | 'instructions' | 'avatar' | 'model'>,
  next: Partial<Pick<Bot, 'name' | 'instructions' | 'avatar' | 'model'>>,
): BotChangeBody {
  const body: BotChangeBody = {};
  if (next.name !== undefined && next.name !== bot.name) body.name = next.name;
  if (next.instructions !== undefined && next.instructions !== (bot.instructions ?? '')) body.instructions = next.instructions;
  if (next.avatar !== undefined && next.avatar !== (bot.avatar ?? '')) body.avatar = next.avatar;
  if (next.model !== undefined && !sameModelSelection(next.model, bot.model)) body.model = next.model;
  return body;
}
