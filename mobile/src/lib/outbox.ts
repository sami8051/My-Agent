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

export type OutgoingStatus = 'sending' | 'queued' | 'failed' | 'accepted';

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
