// Outgoing message bookkeeping.
// Every outgoing message has a stable clientMessageId. A retry sends the same
// payload with the same clientMessageId, so the server never handles it twice.

import type { Message, SubmitMessageRequest, SubmitMessageResponse } from '../api/types';
import { uuidv4 } from './ids.ts';
import {
  buildApprovalPayload,
  buildMessagePayload,
  chosenOptions,
} from './payloads.ts';
import type { DraftInput } from './payloads.ts';
import { buildQuestionAnswer } from './interactions.ts';

export type OutgoingStatus = 'sending' | 'failed' | 'accepted';

/** A bubble shows "Sending…" only when the server has not answered after this long. */
export const SENDING_LABEL_DELAY_MS = 1000;

/** True when a sending item should show the "Sending…" line. */
export function showsSendingLabel(item: Pick<OutgoingBase, 'status' | 'createdAt'>, now: number): boolean {
  return item.status === 'sending' && now - item.createdAt >= SENDING_LABEL_DELAY_MS;
}

/** One outgoing text message saved on the phone, kept so an update or restart sends it once. */
export interface SavedOutgoing {
  clientMessageId: string;
  chat?: string;
  payload: SubmitMessageRequest;
  displayText: string;
  replyToId?: string;
  replyToPreview?: string;
  attachments?: OutgoingText['attachments'];
  /** Server address this message belongs to. Older entries have no address. */
  serverUrl?: string;
  createdAt: number;
}

/** Session identity a message was put in under: the session counter and the server address. */
export interface SessionStamp {
  epoch: number;
  serverUrl: string;
}

/** The stamp of the connected session, or null when there is no session. */
export function currentSessionStamp(
  session: { baseUrl: string } | null | undefined,
  epoch: number,
): SessionStamp | null {
  if (!session) return null;
  return { epoch, serverUrl: session.baseUrl };
}

/** True only when the same session counter and the same PC are still connected. */
export function sessionIsCurrent(
  stamp: SessionStamp | null | undefined,
  current: SessionStamp | null | undefined,
): boolean {
  return Boolean(stamp && current && stamp.epoch === current.epoch && stamp.serverUrl === current.serverUrl);
}

export interface SavedOutboxSplit {
  /** Entries of the connected PC that may be sent. */
  keep: SavedOutgoing[];
  /** Entries of another PC, or old entries after a new connection; deleted. */
  drop: SavedOutgoing[];
}

/**
 * At start only entries of the connected address are sent, others are deleted.
 * Old entries without an address are sent only when the app starts on the same
 * saved session it loaded at boot, never after a new connection.
 */
export function splitSavedOutbox(
  entries: SavedOutgoing[],
  connectedUrl: string | null,
  startedUrl: string | null,
): SavedOutboxSplit {
  const keep: SavedOutgoing[] = [];
  const drop: SavedOutgoing[] = [];
  for (const entry of entries) {
    let allowed = false;
    if (connectedUrl) {
      if (entry.serverUrl) allowed = entry.serverUrl === connectedUrl;
      else allowed = startedUrl !== null && connectedUrl === startedUrl;
    }
    if (allowed) keep.push(entry);
    else drop.push(entry);
  }
  return { keep, drop };
}

/** Key of the saved outgoing list this version writes. */
export const SAVED_OUTBOX_KEY = 'myagent.outbox.v1';
/** Keys an older version could have used for messages it saved as queued. */
export const LEGACY_QUEUE_KEYS = ['myagent.chatQueue', 'myagent.queue', 'myagent.outbox'];

function asSavedOutgoing(value: unknown): SavedOutgoing | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const payload = raw.payload as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.text !== 'string' || typeof payload.threadId !== 'string') return null;
  const id = typeof raw.clientMessageId === 'string' ? raw.clientMessageId : typeof payload.clientMessageId === 'string' ? payload.clientMessageId : '';
  if (!id) return null;
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.parse(String(raw.createdAt ?? ''));
  return {
    clientMessageId: id,
    ...(typeof raw.chat === 'string' ? { chat: raw.chat } : {}),
    payload: { ...(payload as unknown as SubmitMessageRequest), clientMessageId: id },
    displayText: typeof raw.displayText === 'string' ? raw.displayText : payload.text,
    ...(typeof raw.replyToId === 'string' ? { replyToId: raw.replyToId } : {}),
    ...(typeof raw.replyToPreview === 'string' ? { replyToPreview: raw.replyToPreview } : {}),
    ...(Array.isArray(raw.attachments) ? { attachments: raw.attachments as OutgoingText['attachments'] } : {}),
    ...(typeof raw.serverUrl === 'string' && raw.serverUrl ? { serverUrl: raw.serverUrl } : {}),
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
  };
}

/** Entries of one saved outbox value: an array or an object with `items`. */
export function savedOutgoingEntries(raw: unknown): SavedOutgoing[] {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && Array.isArray((value as { items?: unknown }).items) ? (value as { items: unknown[] }).items : [];
  const seen = new Set<string>();
  const result: SavedOutgoing[] = [];
  for (const entry of list) {
    const item = asSavedOutgoing(entry);
    if (!item || seen.has(item.clientMessageId)) continue;
    const status = (entry as { status?: unknown }).status;
    if (status === 'accepted' || status === 'failed') continue;
    seen.add(item.clientMessageId);
    result.push(item);
  }
  return result;
}

/**
 * Messages an older version saved as queued, plus messages this version saved
 * while sending: one list in saved order, one entry per clientMessageId. Once
 * a message is accepted it is no longer saved, so it is never sent twice.
 */
export function mergeSavedOutbox(current: unknown, legacy: unknown[]): SavedOutgoing[] {
  const seen = new Set<string>();
  const result: SavedOutgoing[] = [];
  for (const raw of [current, ...legacy]) {
    for (const item of savedOutgoingEntries(raw)) {
      if (seen.has(item.clientMessageId)) continue;
      seen.add(item.clientMessageId);
      result.push(item);
    }
  }
  return result;
}

/** The saved outbox after one item was accepted or removed. */
export function withoutSavedOutgoing(saved: SavedOutgoing[], clientMessageId: string): SavedOutgoing[] {
  return saved.filter((item) => item.clientMessageId !== clientMessageId);
}

export function savedOutgoing(value: OutgoingText, serverUrl?: string): SavedOutgoing {
  return {
    clientMessageId: value.clientMessageId,
    ...(value.chat ? { chat: value.chat } : {}),
    payload: value.payload,
    displayText: value.displayText,
    ...(value.replyToId ? { replyToId: value.replyToId } : {}),
    ...(value.replyToPreview ? { replyToPreview: value.replyToPreview } : {}),
    ...(value.attachments?.length ? { attachments: value.attachments } : {}),
    ...(serverUrl ? { serverUrl } : {}),
    createdAt: value.createdAt,
  };
}

export interface OutgoingBase {
  clientMessageId: string;
  /** Chat key that owns this item: main or bot:<id>. */
  chat?: string;
  status: OutgoingStatus;
  error?: string;
  errorKind?: 'no_model' | 'not_reachable' | 'server' | 'auth' | 'offline';
  errorStatus?: number;
  serverMessageId?: string;
  turnId?: string;
  createdAt: number;
}

export interface OutgoingAudioFile {
  uri: string;
  name: string;
  type: string;
}

export interface OutgoingText extends OutgoingBase {
  kind: 'text';
  payload: SubmitMessageRequest;
  /** For display while the message is not saved yet. */
  displayText: string;
  replyToId?: string;
  replyToPreview?: string;
  /** Set for voice messages: the audio file is sent as multipart with the JSON message. */
  audioFile?: OutgoingAudioFile;
  /** Local files that are still uploading or already uploaded. */
  attachments?: Array<{ id: string; name: string; mimeType: string; previewUri?: string }>;
}

export interface OutgoingDecision extends OutgoingBase {
  kind: 'approval' | 'question';
  payload: SubmitMessageRequest;
  displayText: string;
  replyToId: string;
  replyToPreview: string;
}

export type Outgoing = OutgoingText | OutgoingDecision;

export interface PostResult {
  ok: true; 
  response: SubmitMessageResponse;
}
export interface PostError {
  ok: false;
  kind: 'no_model' | 'not_reachable' | 'server' | 'auth' | 'offline';
  message: string;
  status?: number;
}
export type PostOutcome = PostResult | PostError;

export type PostMessage = (
  payload: SubmitMessageRequest,
  audioFile?: OutgoingAudioFile,
) => Promise<PostOutcome>;

export function createOutgoingText(
  draft: DraftInput,
  options: {
    id?: string;
    replyToPreview?: string;
    attachments?: OutgoingText['attachments'];
    now?: number;
  } = {},
): OutgoingText {
  const clientMessageId = options.id ?? uuidv4();
  return {
    kind: 'text',
    clientMessageId,
    status: 'sending',
    payload: buildMessagePayload(draft, clientMessageId),
    displayText: draft.text,
    replyToId: draft.replyToMessageId,
    replyToPreview: options.replyToPreview,
    attachments: options.attachments,
    createdAt: options.now ?? Date.now(),
  };
}

export function createApprovalOutgoing(
  message: Message,
  approved: boolean,
  threadId: string,
  id?: string,
  now?: number,
  botId?: string,
): OutgoingDecision {
  const clientMessageId = id ?? uuidv4();
  return {
    kind: 'approval',
    clientMessageId,
    status: 'sending',
    payload: buildApprovalPayload({ message, approved, threadId, clientMessageId, botId }),
    displayText: approved ? 'Yes' : 'No',
    replyToId: message.id,
    replyToPreview: message.approval?.title ?? message.text,
    createdAt: now ?? Date.now(),
  };
}

export function createChoiceOutgoing(
  message: Message,
  choiceIds: string[],
  threadId: string,
  id?: string,
  now?: number,
  botId?: string,
  customText?: string,
): OutgoingDecision {
  const clientMessageId = id ?? uuidv4();
  const choices = message.answerChoices;
  const chosen = choices ? chosenOptions(choices.options, choiceIds) : [];
  const built = buildQuestionAnswer({
    options: choices?.options ?? [],
    choiceIds: chosen.map((option) => option.id),
    customText,
  });
  const answer = built?.answer ?? { choiceIds: chosen.map((option) => option.id) };
  const text = built?.text ?? (customText?.trim() ? customText.trim() : '');
  return {
    kind: 'question',
    clientMessageId,
    status: 'sending',
    payload: {
      text,
      replyToMessageId: message.id,
      questionAnswer: answer,
      clientMessageId,
      threadId,
      ...(botId ? { botId } : {}),
    },
    displayText: text,
    replyToId: message.id,
    replyToPreview: message.text,
    createdAt: now ?? Date.now(),
  };
}

/**
 * Sends one outgoing item through the transport. The payload is never rebuilt,
 * so a retry keeps the same clientMessageId.
 */
export async function deliverOutgoing(item: Outgoing, post: PostMessage): Promise<Outgoing> {
  try {
    const outcome = await post(item.payload, item.kind === 'text' ? item.audioFile : undefined);
    if (outcome.ok) {
      return {
        ...item,
        status: 'accepted',
        serverMessageId: outcome.response.messageId,
        turnId: outcome.response.turnId,
        error: undefined,
        errorKind: undefined,
      };
    }
    return {
      ...item,
      status: 'failed',
      error: outcome.message,
      errorKind: outcome.kind,
      errorStatus: outcome.status,
    };
  } catch (error) {
    return {
      ...item,
      status: 'failed',
      error: error instanceof Error ? error.message : 'The message could not be sent.',
      errorKind: 'not_reachable',
    };
  }
}

/** Retry keeps the clientMessageId and the exact payload of the failed attempt. */
export function retryOutgoing(item: Outgoing, post: PostMessage): Promise<Outgoing> {
  return deliverOutgoing(
    { ...item, status: 'sending', error: undefined, errorKind: undefined, errorStatus: undefined },
    post,
  );
}

/** A 4xx answer other than timeout or rate limit will not change on retry. */
/** Restores a saved outgoing message as a fresh sending item with its old clientMessageId. */
export function restoreSavedOutgoing(saved: SavedOutgoing, chat?: string): OutgoingText {
  return {
    kind: 'text',
    clientMessageId: saved.clientMessageId,
    ...(saved.chat ?? chat ? { chat: saved.chat ?? chat } : {}),
    status: 'sending',
    payload: { ...saved.payload, clientMessageId: saved.clientMessageId },
    displayText: saved.displayText,
    ...(saved.replyToId ? { replyToId: saved.replyToId } : {}),
    ...(saved.replyToPreview ? { replyToPreview: saved.replyToPreview } : {}),
    ...(saved.attachments?.length ? { attachments: saved.attachments } : {}),
    createdAt: saved.createdAt,
  };
}

/**
 * One post at a time for each chat. Messages typed quickly go one after
 * another in typed order; a failed post never blocks the next one.
 * `clear()` raises the generation: work of an older generation never starts
 * (TASK-19V 1), so a signed-out session cannot post to a new PC.
 */
export function createOrderedOutbox() {
  const chains = new Map<string, Promise<void>>();
  let generation = 0;
  const guarded = (gen: number, work: () => Promise<void>) => () =>
    gen === generation ? work() : undefined;
  return {
    get generation(): number {
      return generation;
    },
    enqueue(chat: string, work: () => Promise<void>): Promise<void> {
      const gen = generation;
      const previous = chains.get(chat) ?? Promise.resolve();
      const run = previous.then(guarded(gen, work), guarded(gen, work)).catch(() => undefined);
      chains.set(chat, run);
      void run.finally(() => {
        if (chains.get(chat) === run) chains.delete(chat);
      });
      return run;
    },
    clear(): void {
      generation += 1;
      chains.clear();
    },
  };
}

export interface OutboxWriterOptions {
  /** Current session counter. */
  currentEpoch: () => number;
  /** False after sign-out: no write may recreate the saved list. */
  hasSession: () => boolean;
  write: (snapshot: string) => Promise<void>;
  remove: () => Promise<void>;
}

export interface OutboxWriter {
  /** Queues a write of the list. Checks the epoch directly before the store call. */
  save(items: SavedOutgoing[]): Promise<void>;
  /** Waits for the running write. */
  settled(): Promise<void>;
  /** Waits for the running write, then deletes the saved list. */
  clear(): Promise<void>;
}

/**
 * One write at a time. A write checks the session counter directly before it
 * calls the store, so an old session never puts a list back. `clear()` waits
 * for the running write and deletes after it (TASK-19V 2).
 */
export function createOutboxWriter(options: OutboxWriterOptions): OutboxWriter {
  let tail: Promise<void> = Promise.resolve();
  const save = (items: SavedOutgoing[]): Promise<void> => {
    const epoch = options.currentEpoch();
    const snapshot = JSON.stringify(items);
    const run = tail
      .catch(() => undefined)
      .then(async () => {
        if (epoch !== options.currentEpoch() || !options.hasSession()) return;
        await options.write(snapshot).catch(() => undefined);
      });
    tail = run;
    return run;
  };
  const settled = () => tail.catch(() => undefined);
  const clear = async (): Promise<void> => {
    await settled();
    await options.remove().catch(() => undefined);
  };
  return { save, settled, clear };
}

export function isPermanentFailure(item: Outgoing): boolean {
  return (
    item.status === 'failed' &&
    item.errorKind === 'server' &&
    typeof item.errorStatus === 'number' &&
    item.errorStatus >= 400 &&
    item.errorStatus < 500 &&
    item.errorStatus !== 408 &&
    item.errorStatus !== 429
  );
}
