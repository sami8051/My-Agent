// Builds the JSON bodies for POST /api/messages and POST /api/messages/audio.
// Shapes follow API.md exactly.

import type { AnswerChoice, Message, SubmitMessageRequest } from '../api/types';

export interface DraftInput {
  text: string;
  threadId: string;
  botId?: string;
  attachmentIds?: string[];
  replyToMessageId?: string;
  chatClearedAt?: string;
}

function compact<T extends Record<string, unknown>>(value: T): T {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined && entry !== null && entry !== '') result[key] = entry;
  }
  return result as T;
}

/** Normal chat message. `text` is always present, even when it is empty. */
export function buildMessagePayload(input: DraftInput, clientMessageId: string): SubmitMessageRequest {
  return {
    text: input.text,
    clientMessageId,
    threadId: input.threadId,
    ...compact({
      botId: input.botId || undefined,
      attachmentIds: input.attachmentIds?.length ? input.attachmentIds : undefined,
      replyToMessageId: input.replyToMessageId || undefined,
      chatClearedAt: input.chatClearedAt || undefined,
    }),
  } as SubmitMessageRequest;
}

export interface ApprovalPayloadInput {
  message: Message;
  approved: boolean;
  threadId: string;
  clientMessageId: string;
  botId?: string;
}

/** Approve or decline a message's approval. The text is exactly "Yes" or "No". */
export function buildApprovalPayload(input: ApprovalPayloadInput): SubmitMessageRequest {
  const approval = input.message.approval;
  if (!approval) throw new Error('This message has no approval to answer.');
  return {
    text: input.approved ? 'Yes' : 'No',
    replyToMessageId: input.message.id,
    approvalAnswer: { approvalId: approval.id, approved: input.approved },
    clientMessageId: input.clientMessageId,
    threadId: input.threadId,
    ...(input.botId ? { botId: input.botId } : {}),
  };
}

export interface ChoicePayloadInput {
  message: Message;
  choiceIds: string[];
  threadId: string;
  clientMessageId: string;
  botId?: string;
}

/** Text for selected options, in option order. Mirrors Nod's choiceAnswerText. */
export function choiceAnswerText(options: AnswerChoice[]): string {
  return options
    .map(({ label, description }) => {
      const detail = description?.trim();
      return detail && detail.toLowerCase() !== label.trim().toLowerCase()
        ? `${label.trim()}: ${detail}`
        : label.trim();
    })
    .join('\n');
}

/** Chosen options in the order of the options list. */
export function chosenOptions(options: AnswerChoice[], choiceIds: string[]): AnswerChoice[] {
  const chosen = new Set(choiceIds);
  return options.filter((option) => chosen.has(option.id));
}

/** Text for chosen labels: one label per line, in the order of the options. */
export function chosenLabels(options: AnswerChoice[], choiceIds: string[]): string[] {
  return chosenOptions(options, choiceIds).map((option) => option.label);
}

/** Answer a question with the chosen option ids. */
export function buildChoiceAnswerPayload(input: ChoicePayloadInput): SubmitMessageRequest {
  const choices = input.message.answerChoices;
  if (!choices) throw new Error('This message has no choices to answer.');
  if (!input.choiceIds.length) throw new Error('Choose at least one option.');
  const chosen = chosenOptions(choices.options, input.choiceIds);
  return {
    text: choiceAnswerText(chosen),
    replyToMessageId: input.message.id,
    questionAnswer: { choiceIds: input.choiceIds },
    clientMessageId: input.clientMessageId,
    threadId: input.threadId,
    ...(input.botId ? { botId: input.botId } : {}),
  };
}

/** JSON part of POST /api/messages/audio. `text` may be empty. */
export function buildAudioMessagePayload(
  input: {
    threadId: string;
    text?: string;
    botId?: string;
    replyToMessageId?: string;
    chatClearedAt?: string;
  },
  clientMessageId: string,
): SubmitMessageRequest {
  return {
    text: input.text ?? '',
    clientMessageId,
    threadId: input.threadId,
    ...(input.botId ? { botId: input.botId } : {}),
    ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
    ...(input.chatClearedAt ? { chatClearedAt: input.chatClearedAt } : {}),
  };
}

/** A question can be answered until the owner submits an answer. */
export function canAnswerQuestion(message: Message): boolean {
  if (!message.answerChoices || !message.answerChoices.options.length) return false;
  if (message.choiceAnswer?.choiceIds?.length) return false;
  if (message.answerChoicesPending === false) return false;
  if (message.interaction && message.interaction.status !== 'open') return false;
  return true;
}

/** An approval can be answered only while it is pending. */
export function canAnswerApproval(message: Message): boolean {
  return !!message.approval && message.approval.state === 'pending';
}
