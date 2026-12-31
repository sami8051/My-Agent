// Chat data reducer: server state, older pages, outgoing messages,
// decisions, draft and reply target. Each chat (the main chat and each bot)
// keeps its own bucket; top-level fields mirror the open chat.

import type { Activity, AppState, Bot, Message, Task, Turn } from '../api/types';
import type { Outgoing } from './outbox';
import { canAnswerApproval, canAnswerQuestion } from './payloads.ts';

export type DecisionKind = 'approved' | 'declined' | 'answered';

export interface DecisionEntry {
  clientMessageId: string;
  status: 'sending' | 'failed' | 'accepted';
  error?: string;
  errorKind?: string;
  decision: DecisionKind;
}

export interface ChatBucket {
  /** Messages from /api/state (main) or the newest bot page (bot). */
  stateMessages: Message[];
  /** Older pages loaded with GET /api/messages or GET /api/bots/:id/messages, oldest first. */
  earlierMessages: Message[];
  turns: Turn[];
  tasks: Task[];
  activity: Activity[];
  llmReady: boolean;
  hasEarlierState: boolean;
  chatClearedAt: string | null;
  outgoing: Outgoing[];
  /** Message ids where the owner tapped Approve, Decline or sent choices. */
  lockedDecisions: Record<string, DecisionKind>;
  /** Outgoing decision item per card message. */
  decisions: Record<string, DecisionEntry>;
  draft: string;
  replyToId: string | null;
  workingTurnIds: string[];
  /** When a working turn id first went missing from server state. */
  missingTurnSince: Record<string, number>;
}

export interface CreatedBot {
  bot: Bot;
  /** State request number at the moment the bot was created. */
  seq: number;
}

export interface DeletedBot {
  id: string;
  /** State request number at the moment the bot was deleted. */
  seq: number;
}

export interface ChatState extends ChatBucket {
  threadId: string;
  activeBotId: string | null;
  bots: Bot[];
  /** Bots created in this session, kept until a state answer decides their fate. */
  createdBots: CreatedBot[];
  /** Bots deleted in this session; older state answers must not bring them back. */
  deletedBots: DeletedBot[];
  buckets: Record<string, ChatBucket>;
}

export const emptyBucket: ChatBucket = {
  stateMessages: [],
  earlierMessages: [],
  turns: [],
  tasks: [],
  activity: [],
  llmReady: true,
  hasEarlierState: false,
  chatClearedAt: null,
  outgoing: [],
  lockedDecisions: {},
  decisions: {},
  draft: '',
  replyToId: null,
  workingTurnIds: [],
  missingTurnSince: {},
};

export const initialChatState: ChatState = {
  ...emptyBucket,
  threadId: '',
  activeBotId: null,
  bots: [],
  createdBots: [],
  deletedBots: [],
  buckets: {},
};

const TERMINAL_TURN_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

export function chatKey(botId: string | null): string {
  return botId ? `bot:${botId}` : 'main';
}

/**
 * Bots after a server state answer. A created bot stays while the answer is
 * older than the create (its request started before the create finished).
 * A newer answer that does not have the bot drops it.
 */
export function mergeServerBots(
  serverBots: Bot[] | undefined,
  previousBots: Bot[],
  created: CreatedBot[],
  stateSeq: number,
  deleted: DeletedBot[] = [],
): { bots: Bot[]; created: CreatedBot[]; deleted: DeletedBot[] } {
  if (!serverBots) {
    return { bots: previousBots, created, deleted: deleted.filter((entry) => stateSeq <= entry.seq) };
  }
  // A state answer that started before the delete finished still lists the
  // chat; it must not show again. A newer answer is the server's truth.
  const late = deleted.filter((entry) => stateSeq <= entry.seq);
  const hidden = new Set(late.map((entry) => entry.id));
  const visible = serverBots.filter((bot) => !hidden.has(bot.id));
  const known = new Set(visible.map((bot) => bot.id));
  const remaining = created.filter((entry) => !known.has(entry.bot.id) && stateSeq <= entry.seq);
  const bots = [...visible, ...remaining.map((entry) => entry.bot)];
  return { bots, created: remaining, deleted: late };
}

/** True when a late response still belongs to the open chat and the same session. */
export function isCurrentChatTarget(
  target: { chat: string; threadId: string; epoch: number },
  current: { chat: string; threadId: string; epoch: number; hasSession: boolean },
): boolean {
  return (
    current.hasSession &&
    current.epoch === target.epoch &&
    current.chat === target.chat &&
    current.threadId === target.threadId
  );
}

export function bucketOf(state: ChatState): ChatBucket {
  return {
    stateMessages: state.stateMessages,
    earlierMessages: state.earlierMessages,
    turns: state.turns,
    tasks: state.tasks,
    activity: state.activity,
    llmReady: state.llmReady,
    hasEarlierState: state.hasEarlierState,
    chatClearedAt: state.chatClearedAt,
    outgoing: state.outgoing,
    lockedDecisions: state.lockedDecisions,
    decisions: state.decisions,
    draft: state.draft,
    replyToId: state.replyToId,
    workingTurnIds: state.workingTurnIds,
    missingTurnSince: state.missingTurnSince,
  };
}

export type ChatAction =
  | { type: 'state'; state: AppState; seq?: number; now?: number }
  | { type: 'botCreated'; bot: Bot; seq: number }
  | { type: 'botUpdated'; bot: Bot }
  | { type: 'botDeleted'; botId: string; seq?: number }
  | { type: 'botPage'; botId: string; messages: Message[]; hasMore: boolean }
  | { type: 'switchChat'; botId: string | null; draft?: string; replyToId?: string | null }
  | { type: 'older'; messages: Message[]; hasMore: boolean; chat?: string; threadId?: string }
  | { type: 'outgoing/add'; item: Outgoing; chat?: string }
  | { type: 'outgoing/update'; item: Outgoing; chat?: string }
  | { type: 'outgoing/remove'; clientMessageId: string; chat?: string }
  | { type: 'decision/start'; messageId: string; decision: DecisionKind; item: Outgoing; chat?: string }
  | { type: 'decision/release'; messageId: string; chat?: string }
  | { type: 'draft'; text: string }
  | { type: 'replyTo'; messageId: string | null }
  | { type: 'activity'; items: Activity[] }
  | { type: 'working/prune'; now?: number; chat?: string }
  | { type: 'working/lost' }
  | { type: 'reset'; draft?: string };

/** A turn of the chat itself: an owner message (or its resume). Background job and schedule turns stay out. */
export function isChatTurn(turn: Turn): boolean {
  if (turn.background === true) return false;
  return turn.source === 'user' || turn.source === 'resume';
}

/** Turns that belong to one chat and are answers in that chat. */
export function turnsForChat(turns: Turn[], botId: string | null): Turn[] {
  const own = botId ? turns.filter((turn) => turn.botId === botId) : turns.filter((turn) => !turn.botId);
  return own.filter(isChatTurn);
}

/** Activity items that belong to one chat. Background and schedule work stays out of chat. */
export function activityForChat(items: Activity[], botId: string | null): Activity[] {
  return items.filter(
    (item) =>
      (botId ? item.botId === botId : !item.botId) && !item.background && !item.scheduleId,
  );
}

/** An unknown working turn id ends after this long. */
export const UNKNOWN_TURN_GRACE_MS = 10_000;

/**
 * Keeps only working turns that belong to the chat itself. A known turn follows
 * the server state: finished, failed, cancelled or background turns go at once.
 * A turn still missing from server state goes after UNKNOWN_TURN_GRACE_MS.
 */
export function pruneWorkingTurnIds(
  ids: string[],
  turns: Turn[],
  missingSince: Record<string, number>,
  now: number,
): { ids: string[]; missingSince: Record<string, number> } {
  if (!ids.length) return { ids: [], missingSince: {} };
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const kept: string[] = [];
  const nextMissing: Record<string, number> = {};
  for (const id of ids) {
    const turn = byId.get(id);
    if (turn) {
      if (TERMINAL_TURN_STATUSES.has(turn.status) || !isChatTurn(turn)) continue;
      kept.push(id);
      continue;
    }
    const since = missingSince[id] ?? now;
    if (now - since >= UNKNOWN_TURN_GRACE_MS) continue;
    kept.push(id);
    nextMissing[id] = since;
  }
  return { ids: kept, missingSince: nextMissing };
}

function mergeOlder(earlier: Message[], added: Message[]): Message[] {
  const existing = new Set(earlier.map((message) => message.id));
  const seen = new Set<string>();
  const prefix: Message[] = [];
  for (const message of added) {
    if (existing.has(message.id) || seen.has(message.id)) continue;
    seen.add(message.id);
    prefix.push(message);
  }
  return [...prefix, ...earlier];
}

function releaseResolvedDecisions<T extends ChatBucket>(state: T, messages: Message[]): T {
  if (!Object.keys(state.decisions).length) return state;
  const byId = new Map(messages.map((message) => [message.id, message]));
  const decisions = { ...state.decisions };
  const lockedDecisions = { ...state.lockedDecisions };
  let changed = false;
  for (const [messageId, entry] of Object.entries(state.decisions)) {
    const message = byId.get(messageId);
    if (!message) continue;
    const pending =
      entry.decision === 'answered'
        ? message.answerChoices
          ? canAnswerQuestion(message)
          : false
        : message.approval
          ? canAnswerApproval(message)
          : false;
    if (!pending && entry.status !== 'failed') {
      delete decisions[messageId];
      delete lockedDecisions[messageId];
      changed = true;
    }
  }
  if (!changed) return state;
  return { ...state, decisions, lockedDecisions };
}

/** Applies an action's change to the chat bucket that owns it. */
function withBucket(
  state: ChatState,
  chat: string | undefined,
  change: (bucket: ChatBucket) => ChatBucket,
): ChatState {
  const activeKey = chatKey(state.activeBotId);
  const key = chat ?? activeKey;
  if (key === activeKey) {
    const next = change(bucketOf(state));
    const buckets = key in state.buckets ? { ...state.buckets, [key]: next } : state.buckets;
    return { ...state, ...next, buckets };
  }
  const existing = state.buckets[key];
  if (!existing) return state;
  const next = change(existing);
  return { ...state, buckets: { ...state.buckets, [key]: next } };
}

function addOutgoing(bucket: ChatBucket, item: Outgoing): ChatBucket {
  return {
    ...bucket,
    outgoing: [...bucket.outgoing.filter((o) => o.clientMessageId !== item.clientMessageId), item],
  };
}

function updateOutgoing(bucket: ChatBucket, item: Outgoing): ChatBucket {
  const outgoing = bucket.outgoing.map((entry) =>
    entry.clientMessageId === item.clientMessageId ? item : entry,
  );
  let decisions = bucket.decisions;
  for (const [messageId, entry] of Object.entries(bucket.decisions)) {
    if (entry.clientMessageId !== item.clientMessageId) continue;
    decisions = {
      ...bucket.decisions,
      [messageId]: {
        ...entry,
        status: item.status,
        error: item.error,
        errorKind: item.errorKind,
      },
    };
    break;
  }
  const workingTurnIds =
    item.status === 'accepted' && item.turnId && !bucket.workingTurnIds.includes(item.turnId)
      ? [...bucket.workingTurnIds, item.turnId]
      : bucket.workingTurnIds;
  return {
    ...bucket,
    outgoing,
    decisions,
    workingTurnIds,
  };
}

function removeOutgoing(bucket: ChatBucket, clientMessageId: string): ChatBucket {
  const outgoing = bucket.outgoing.filter((item) => item.clientMessageId !== clientMessageId);
  const decisions: Record<string, DecisionEntry> = {};
  const lockedDecisions = { ...bucket.lockedDecisions };
  for (const [messageId, entry] of Object.entries(bucket.decisions)) {
    if (entry.clientMessageId === clientMessageId) {
      delete lockedDecisions[messageId];
    } else {
      decisions[messageId] = entry;
    }
  }
  return {
    ...bucket,
    outgoing,
    decisions,
    lockedDecisions,
  };
}

function startDecision(
  bucket: ChatBucket,
  messageId: string,
  decision: DecisionKind,
  item: Outgoing,
): ChatBucket {
  return {
    ...bucket,
    lockedDecisions: { ...bucket.lockedDecisions, [messageId]: decision },
    decisions: {
      ...bucket.decisions,
      [messageId]: {
        clientMessageId: item.clientMessageId,
        status: item.status,
        error: item.error,
        errorKind: item.errorKind,
        decision,
      },
    },
    outgoing: [...bucket.outgoing.filter((o) => o.clientMessageId !== item.clientMessageId), item],
  };
}

function releaseDecision(bucket: ChatBucket, messageId: string): ChatBucket {
  const entry = bucket.decisions[messageId];
  const decisions = { ...bucket.decisions };
  delete decisions[messageId];
  const lockedDecisions = { ...bucket.lockedDecisions };
  delete lockedDecisions[messageId];
  return {
    ...bucket,
    decisions,
    lockedDecisions,
    outgoing: entry
      ? bucket.outgoing.filter((item) => item.clientMessageId !== entry.clientMessageId)
      : bucket.outgoing,
  };
}

function applyOlderPage(bucket: ChatBucket, messages: Message[], hasMore: boolean): ChatBucket {
  if (!messages.length && !hasMore) {
    return { ...bucket, hasEarlierState: false };
  }
  return {
    ...bucket,
    earlierMessages: mergeOlder(bucket.earlierMessages, messages),
    hasEarlierState: hasMore,
  };
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return { ...initialChatState, draft: action.draft ?? '' };
    case 'botCreated': {
      const createdBots = [
        ...state.createdBots.filter((entry) => entry.bot.id !== action.bot.id),
        { bot: action.bot, seq: action.seq },
      ];
      const bots = state.bots.some((bot) => bot.id === action.bot.id)
        ? state.bots.map((bot) => (bot.id === action.bot.id ? action.bot : bot))
        : [...state.bots, action.bot];
      return { ...state, bots, createdBots };
    }
    case 'botDeleted': {
      const bots = state.bots.filter((bot) => bot.id !== action.botId);
      const createdBots = state.createdBots.filter((entry) => entry.bot.id !== action.botId);
      const deletedBots =
        action.seq !== undefined
          ? [
              ...state.deletedBots.filter((entry) => entry.id !== action.botId),
              { id: action.botId, seq: action.seq },
            ]
          : state.deletedBots.filter((entry) => entry.id !== action.botId);
      const buckets = { ...state.buckets };
      // Remove the deleted chat's bucket (outgoing, draft) even when it is not open.
      delete buckets[chatKey(action.botId)];
      if (state.activeBotId !== action.botId) {
        return { ...state, bots, createdBots, deletedBots, buckets };
      }
      const restored = buckets.main ?? {
        ...emptyBucket,
        llmReady: state.llmReady,
        tasks: state.tasks,
      };
      buckets.main = restored;
      return {
        ...state,
        ...restored,
        activeBotId: null,
        bots,
        createdBots,
        deletedBots,
        buckets,
        draft: restored.draft,
        replyToId: restored.replyToId,
      };
    }
    case 'botUpdated': {
      if (!state.bots.some((bot) => bot.id === action.bot.id)) return state;
      return {
        ...state,
        bots: state.bots.map((bot) => (bot.id === action.bot.id ? { ...bot, ...action.bot } : bot)),
        createdBots: state.createdBots.map((entry) =>
          entry.bot.id === action.bot.id ? { ...entry, bot: { ...entry.bot, ...action.bot } } : entry,
        ),
      };
    }
    case 'switchChat': {
      const targetBot = action.botId;
      if (targetBot === state.activeBotId) {
        return {
          ...state,
          ...(action.draft !== undefined ? { draft: action.draft } : {}),
          ...(action.replyToId !== undefined ? { replyToId: action.replyToId } : {}),
        };
      }
      const savedBuckets = { ...state.buckets, [chatKey(state.activeBotId)]: bucketOf(state) };
      const targetKey = chatKey(targetBot);
      const restored = savedBuckets[targetKey] ?? {
        ...emptyBucket,
        llmReady: state.llmReady,
        tasks: state.tasks,
      };
      return {
        ...state,
        ...restored,
        activeBotId: targetBot,
        buckets: savedBuckets,
        threadId: state.threadId,
        bots: state.bots,
        draft: action.draft ?? restored.draft,
        replyToId: action.replyToId !== undefined ? action.replyToId : restored.replyToId,
      };
    }
    case 'state': {
      const next = action.state;
      const now = action.now ?? Date.now();
      const stateSeq = action.seq ?? Number.POSITIVE_INFINITY;
      const botMerge = mergeServerBots(
        next.bots,
        state.bots,
        state.createdBots,
        stateSeq,
        state.deletedBots,
      );
      const bots = botMerge.bots;
      const createdBots = botMerge.created;
      const deletedBots = botMerge.deleted;
      if (next.threadId !== state.threadId && state.threadId) {
        // A different chat thread: start again and keep the current draft.
        const fresh = applyMainBucket(emptyBucket, next, now);
        return {
          ...initialChatState,
          ...fresh,
          threadId: next.threadId,
          draft: state.draft,
          bots,
          createdBots,
          deletedBots,
        };
      }
      if (state.activeBotId) {
        const main = applyMainBucket(state.buckets.main ?? emptyBucket, next, now);
        const turns = turnsForChat(next.turns, state.activeBotId);
        const activity = activityForChat(next.activity ?? state.activity, state.activeBotId);
        const pruned = pruneWorkingTurnIds(
          state.workingTurnIds,
          next.turns,
          state.missingTurnSince,
          now,
        );
        let merged: ChatState = {
          ...state,
          threadId: next.threadId,
          turns,
          tasks: next.tasks ?? state.tasks,
          activity,
          llmReady: next.configuration?.llmReady ?? state.llmReady,
          chatClearedAt: next.chatClearedAt ?? null,
          workingTurnIds: pruned.ids,
          missingTurnSince: pruned.missingSince,
          buckets: { ...state.buckets, main },
        };
        merged = releaseResolvedDecisions(merged, merged.stateMessages);
        return { ...merged, bots, createdBots, deletedBots };
      }
      const main = applyMainBucket(state, next, now);
      const activeKey = chatKey(null);
      const buckets = activeKey in state.buckets ? { ...state.buckets, [activeKey]: main } : state.buckets;
      return {
        ...state,
        ...main,
        threadId: next.threadId,
        bots,
        createdBots,
        deletedBots,
        buckets,
      };
    }
    case 'botPage': {
      if (action.botId !== state.activeBotId) return state;
      const pageIds = new Set(action.messages.map((message) => message.id));
      const earlier = state.earlierMessages.filter((message) => !pageIds.has(message.id));
      const outgoing = state.outgoing.filter(
        (item) => !(item.status === 'accepted' && item.serverMessageId && pageIds.has(item.serverMessageId)),
      );
      const live = new Set(outgoing.map((item) => item.clientMessageId));
      const decisions = Object.fromEntries(
        Object.entries(state.decisions).filter(([, entry]) => live.has(entry.clientMessageId)),
      );
      const lockedDecisions = Object.fromEntries(
        Object.entries(state.lockedDecisions).filter(([id]) => id in decisions),
      );
      let result: ChatState = {
        ...state,
        stateMessages: action.messages,
        earlierMessages: earlier,
        hasEarlierState: action.hasMore || earlier.length > 0,
        outgoing,
        decisions,
        lockedDecisions,
      };
      result = releaseResolvedDecisions(result, [...result.earlierMessages, ...result.stateMessages]);
      return result;
    }
    case 'older': {
      if (action.threadId !== undefined && action.threadId !== state.threadId) return state;
      return withBucket(state, action.chat, (bucket) =>
        applyOlderPage(bucket, action.messages, action.hasMore),
      );
    }
    case 'outgoing/add':
      return withBucket(state, action.chat, (bucket) => addOutgoing(bucket, action.item));
    case 'outgoing/update':
      return withBucket(state, action.chat, (bucket) => updateOutgoing(bucket, action.item));
    case 'outgoing/remove':
      return withBucket(state, action.chat, (bucket) => removeOutgoing(bucket, action.clientMessageId));
    case 'working/lost':
      return withBucket(state, undefined, (bucket) => ({
        ...bucket,
        workingTurnIds: [],
        missingTurnSince: {},
        // A lost connection ends the shown work; the next server state is the truth.
        turns: bucket.turns.filter((turn) => TERMINAL_TURN_STATUSES.has(turn.status)),
      }));
    case 'working/prune':
      return withBucket(state, action.chat, (bucket) => {
        const key = action.chat ?? chatKey(state.activeBotId);
        const turns = key === chatKey(state.activeBotId) ? state.turns : bucket.turns;
        const pruned = pruneWorkingTurnIds(
          bucket.workingTurnIds,
          turns,
          bucket.missingTurnSince,
          action.now ?? Date.now(),
        );
        return { ...bucket, workingTurnIds: pruned.ids, missingTurnSince: pruned.missingSince };
      });
    case 'decision/start':
      return withBucket(state, action.chat, (bucket) =>
        startDecision(bucket, action.messageId, action.decision, action.item),
      );
    case 'decision/release':
      return withBucket(state, action.chat, (bucket) => releaseDecision(bucket, action.messageId));
    case 'draft':
      return { ...state, draft: action.text };
    case 'replyTo':
      return { ...state, replyToId: action.messageId };
    case 'activity':
      return { ...state, activity: action.items };
    default:
      return state;
  }
}

function applyMainBucket(bucket: ChatBucket, next: AppState, now: number): ChatBucket {
  const merged = applyMainState(bucket, next);
  const messageIds = new Set([...merged.earlierMessages, ...next.messages].map((message) => message.id));
  const pruned = pruneWorkingTurnIds(merged.workingTurnIds, next.turns, bucket.missingTurnSince, now);
  const working = pruned.ids;
  const outgoing = merged.outgoing.filter(
    (item) => !(item.status === 'accepted' && item.serverMessageId && messageIds.has(item.serverMessageId)),
  );
  const live = new Set(outgoing.map((item) => item.clientMessageId));
  const decisions = Object.fromEntries(
    Object.entries(merged.decisions).filter(([, entry]) => live.has(entry.clientMessageId)),
  );
  const lockedDecisions = Object.fromEntries(
    Object.entries(merged.lockedDecisions).filter(([id]) => id in decisions),
  );
  const cleaned: ChatBucket = {
    ...merged,
    workingTurnIds: working,
    missingTurnSince: pruned.missingSince,
    outgoing,
    decisions,
    lockedDecisions,
  };
  return releaseResolvedDecisions(cleaned, [...cleaned.earlierMessages, ...cleaned.stateMessages]);
}

function applyMainState(state: ChatBucket, next: AppState): ChatBucket {
  const earlier = state.earlierMessages.filter(
    (older) => !next.messages.some((message) => message.id === older.id),
  );
  const working = [...state.workingTurnIds];
  return {
    ...emptyBucket,
    ...localFields(state),
    stateMessages: next.messages,
    earlierMessages: earlier,
    turns: turnsForChat(next.turns, null),
    tasks: next.tasks ?? [],
    activity: activityForChat(next.activity ?? state.activity, null),
    llmReady: next.configuration?.llmReady ?? true,
    hasEarlierState: next.hasEarlierMessages ?? false,
    chatClearedAt: next.chatClearedAt ?? null,
    workingTurnIds: working,
  };
}

function localFields(state: ChatBucket): Partial<ChatBucket> {
  return {
    outgoing: state.outgoing,
    lockedDecisions: state.lockedDecisions,
    decisions: state.decisions,
    draft: state.draft,
    replyToId: state.replyToId,
    earlierMessages: state.earlierMessages,
    workingTurnIds: state.workingTurnIds,
    missingTurnSince: state.missingTurnSince,
    llmReady: state.llmReady,
  };
}

/** Hides assistant messages before the owner's first message (a new chat's greeting). */
export function hideLeadingAssistantMessages(messages: Message[]): Message[] {
  const firstOwner = messages.findIndex((message) => message.role === 'user');
  const end = firstOwner === -1 ? messages.length : firstOwner;
  let changed = false;
  for (let i = 0; i < end; i += 1) {
    if (messages[i]?.role === 'assistant') {
      changed = true;
      break;
    }
  }
  if (!changed) return messages;
  return messages.filter((message, index) => index >= end || message.role !== 'assistant');
}

/** Messages shown in a chat. Chats made by New chat hide their leading greeting. */
export function visibleChatMessages(
  messages: Message[],
  options: { botId: string | null; hiddenGreetingBots: string[] },
): Message[] {
  if (options.botId && options.hiddenGreetingBots.includes(options.botId)) {
    return hideLeadingAssistantMessages(messages);
  }
  return messages;
}

/** All messages in order, oldest first, without duplicates. */
export function allMessages(state: ChatState): Message[] {
  const seen = new Set<string>();
  const result: Message[] = [];
  for (const message of [...state.earlierMessages, ...state.stateMessages]) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    result.push(message);
  }
  return result;
}

/** Outgoing items that are not in the saved transcript yet. */
export function visibleOutgoing(state: ChatState): Outgoing[] {
  const saved = new Set(state.stateMessages.map((message) => message.id));
  return state.outgoing.filter(
    (item) => !(item.status === 'accepted' && item.serverMessageId && saved.has(item.serverMessageId)),
  );
}

/** The agent is working when a turn is running or activity is reported for the open chat. */
export function isAgentWorking(state: ChatState): boolean {
  const botId = state.activeBotId ?? null;
  if (state.workingTurnIds.length > 0) return true;
  if (activityForChat(state.activity, botId).length > 0) return true;
  return turnsForChat(state.turns, botId).some((turn) => turn.status === 'queued' || turn.status === 'running');
}

export function hasPendingDecision(messages: Message[], decisions?: Record<string, unknown>): boolean {
  return messages.some(
    (message) =>
      !(decisions && message.id in decisions) &&
      (canAnswerApproval(message) || canAnswerQuestion(message)),
  );
}

export function findMessage(messages: Message[], id: string | null | undefined): Message | undefined {
  if (!id) return undefined;
  return messages.find((message) => message.id === id);
}

/** Stable key for what the owner has already seen in a bot chat. */
export function botSeenKey(bot: Bot): string {
  return `${bot.latestReply?.id ?? ''}|${bot.lastMessage?.at ?? ''}|${bot.status === 'needs_you' ? '1' : '0'}`;
}

/** True when a bot has a reply or question the owner has not opened yet. */
export function isBotUnread(bot: Bot, seenKey: string | undefined): boolean {
  if (seenKey === botSeenKey(bot)) return false;
  return Boolean(bot.latestReply) || bot.status === 'needs_you' || bot.lastMessage?.from === 'bot';
}

export function findReplyPreview(
  messages: Message[],
  outgoing: Outgoing[],
  replyToId: string,
): string {
  const message = findMessage(messages, replyToId);
  if (message) return message.text || message.displayText || 'Attachment';
  const local = outgoing.find((item) => item.clientMessageId === replyToId);
  if (local) return local.displayText;
  return '';
}
