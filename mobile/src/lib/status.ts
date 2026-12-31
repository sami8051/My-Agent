// The ring is the only status language. These helpers pick the ring state and
// its text label from chat, goal and feed data.

import type { Activity, AppState, Bot, Message, Turn } from '../api/types';
import { hasPendingDecision, type ChatState } from './chat-state.ts';

export type RingState = 'working' | 'needs_you' | 'done' | 'failed' | 'waiting';

export const ringLabels: Record<RingState, string> = {
  working: 'Working',
  needs_you: 'Needs you',
  done: 'Done',
  failed: 'Failed',
  waiting: 'Waiting',
};

/** The top bar shows one status for the whole app. "Ready" when nothing runs. */
export function topBarStatusLabel(state: RingState): string {
  return state === 'done' ? 'Ready' : ringLabels[state];
}

/**
 * One status for the whole app, worked out from the server state and the open chat.
 */
export function appRingState(input: {
  appState: AppState | null;
  chat: ChatState;
  busy: boolean;
}): RingState {
  const { appState, chat, busy } = input;
  const tasks = appState?.tasks ?? [];
  const turns = appState?.turns ?? [];
  const bots = appState?.bots ?? chat.bots;

  const pendingDecision =
    hasPendingDecision(appState?.messages ?? [], chat.decisions) ||
    Object.entries(chat.decisions).some(([messageId, entry]) => entry.status === 'failed' && Boolean(messageId));
  const needsYou =
    pendingDecision ||
    tasks.some((task) => task.status === 'needs_you') ||
    bots.some((bot) => bot.status === 'needs_you' || Boolean(bot.question));
  if (needsYou) return 'needs_you';

  const working =
    busy ||
    chat.outgoing.some((item) => item.status === 'sending') ||
    turns.some((turn) => turn.status === 'running') ||
    (appState?.activity?.length ?? 0) > 0 ||
    tasks.some((task) => task.status === 'working') ||
    bots.some((bot) => bot.status === 'working');
  if (working) return 'working';

  const waiting =
    chat.queue.length > 0 ||
    turns.some((turn) => turn.status === 'queued' || turn.status === 'waiting') ||
    tasks.some((task) => task.status === 'queued' || task.status === 'scheduled' || task.status === 'waiting');
  if (waiting) return 'waiting';

  const lastUserTurn = [...turns]
    .filter((turn) => !turn.botId && turn.source === 'user')
    .reverse()[0];
  if (lastUserTurn?.status === 'failed') return 'failed';

  return 'done';
}

export function chatRingState(input: {
  working: boolean;
  hasPendingDecision: boolean;
  queued: boolean;
  lastTurnFailed: boolean;
}): RingState {
  if (input.hasPendingDecision) return 'needs_you';
  if (input.working) return 'working';
  if (input.queued) return 'waiting';
  if (input.lastTurnFailed) return 'failed';
  return 'done';
}

export interface ChatOwnInput {
  messages: Message[];
  turns: Turn[];
  activity: Activity[];
  outgoing: Array<{ status: string }>;
  queue: string[];
  decisions: Record<string, { status: string }>;
  botId: string | null;
  working?: boolean;
}

/**
 * The state of one chat from its own messages, turns, decisions, queue and
 * activity only. Another chat's work never colours it.
 */
export function chatOwnRingState(input: ChatOwnInput): RingState {
  const pendingDecision =
    hasPendingDecision(input.messages, input.decisions) ||
    Object.entries(input.decisions).some(([messageId, entry]) => entry.status === 'failed' && Boolean(messageId));
  if (pendingDecision) return 'needs_you';
  const ownTurns = input.turns.filter((turn) => (input.botId ? turn.botId === input.botId : !turn.botId));
  const working =
    input.working === true ||
    input.outgoing.some((item) => item.status === 'sending') ||
    input.activity.length > 0 ||
    ownTurns.some((turn) => turn.status === 'running');
  if (working) return 'working';
  const waiting =
    input.queue.length > 0 || ownTurns.some((turn) => turn.status === 'queued' || turn.status === 'waiting');
  if (waiting) return 'waiting';
  const lastUserTurn = [...ownTurns].filter((turn) => turn.source === 'user').reverse()[0];
  if (lastUserTurn?.status === 'failed') return 'failed';
  return 'done';
}

/**
 * The state of the main chat only, for the "My Agent" row in the chat list:
 * its own messages, turns without a bot, its decisions and its queue. Bot work,
 * background tasks and scheduled work do not touch it.
 */
export function mainChatRingState(input: { appState: AppState | null; chat: ChatState; busy?: boolean }): RingState {
  const { appState, chat } = input;
  const bucket = chat.activeBotId === null ? chat : chat.buckets.main ?? null;
  const messages = appState?.messages ?? bucket?.stateMessages ?? [];
  const turns = appState?.turns ?? bucket?.turns ?? [];
  const allActivity = appState?.activity ?? bucket?.activity ?? [];
  const activity = allActivity.filter((item) => !item.botId && !item.background && !item.scheduleId);
  return chatOwnRingState({
    messages,
    turns,
    activity,
    outgoing: bucket?.outgoing ?? [],
    queue: bucket?.queue ?? [],
    decisions: bucket?.decisions ?? {},
    botId: null,
    working: (input.busy === true && chat.activeBotId === null) || (bucket?.workingTurnIds.length ?? 0) > 0,
  });
}

/**
 * One state for a chat row in the chat list and for the open chat header.
 * Uses the same chat data and bot status for both places.
 */
export function chatEntryRingState(input: {
  bot: Bot | null;
  appState: AppState | null;
  chat: ChatState;
  busy?: boolean;
}): RingState {
  const { bot, appState, chat, busy } = input;
  if (!bot) return mainChatRingState({ appState, chat, busy });
  const active = chat.activeBotId === bot.id;
  const bucket = active ? chat : chat.buckets[`bot:${bot.id}`] ?? null;
  const messages = bucket ? [...(bucket.earlierMessages ?? []), ...(bucket.stateMessages ?? [])] : [];
  const turns = active ? chat.turns : bucket?.turns ?? [];
  const activity = active ? chat.activity : bucket?.activity ?? [];
  if (bot.status === 'needs_you' || bot.question) return 'needs_you';
  if (bot.status === 'working') return 'working';
  const own = chatOwnRingState({
    messages,
    turns,
    activity,
    outgoing: bucket?.outgoing ?? [],
    queue: bucket?.queue ?? [],
    decisions: bucket?.decisions ?? {},
    botId: bot.id,
    working: active && busy === true,
  });
  if (own !== 'done') return own;
  return botRingState(bot.status);
}

export function botRingState(status: string): RingState {
  switch (status) {
    case 'working':
      return 'working';
    case 'needs_you':
      return 'needs_you';
    case 'failed':
      return 'failed';
    case 'idle':
    default:
      return 'done';
  }
}

export function taskRingState(status: string): RingState {
  switch (status) {
    case 'needs_you':
      return 'needs_you';
    case 'working':
    case 'queued':
      return 'working';
    case 'scheduled':
    case 'waiting':
      return 'waiting';
    case 'failed':
    case 'cancelled':
      return 'failed';
    case 'done':
      return 'done';
    default:
      return 'waiting';
  }
}

export function taskStatusLabel(status: string): string {
  switch (status) {
    case 'needs_you':
      return 'Needs you';
    case 'working':
      return 'Running';
    case 'queued':
      return 'Queued';
    case 'scheduled':
      return 'Scheduled';
    case 'waiting':
      return 'Waiting';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Stopped';
    case 'done':
      return 'Done';
    default:
      return status;
  }
}

export function turnRingState(status: string): RingState {
  switch (status) {
    case 'running':
      return 'working';
    case 'queued':
      return 'waiting';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'failed';
    case 'waiting':
      return 'needs_you';
    case 'succeeded':
    default:
      return 'done';
  }
}

export function runningStepText(activity: Array<{ step: string | null; title: string | null; site: string | null }>): string {
  const first = activity[0];
  if (!first) return '';
  const text = first.step || first.title || first.site || '';
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : '';
}
