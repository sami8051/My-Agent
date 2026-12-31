// Answer choices in a message: state, answer body and dismissal paths.
// Shapes follow ../nod/src/server/app.ts (answer-choices and card-interactions).

import type { AnswerChoice, Message, QuestionAnswer } from '../api/types.ts';

export type QuestionState =
  | 'open'
  | 'sending'
  | 'answered'
  | 'answered_elsewhere'
  | 'expired'
  | 'dismissed';

export const CHOICE_STATUS_TEXT: Record<Exclude<QuestionState, 'open' | 'sending'>, string> = {
  answered: 'Answered',
  answered_elsewhere: 'Answered in another place',
  expired: 'This question has expired.',
  dismissed: 'Dismissed',
};

export interface QuestionStateInput {
  message: Message;
  decision?: { status: 'queued' | 'sending' | 'accepted' | 'failed' } | null;
  legacyLocked?: 'answered' | 'approved' | 'declined' | null;
  dismissed?: boolean;
  now: number;
}

/** State of one question card from server data and local send state. */
export function questionState(input: QuestionStateInput): QuestionState {
  const { message, decision, legacyLocked, dismissed, now } = input;
  if (decision?.status === 'sending' || decision?.status === 'queued') return 'sending';
  if (decision?.status === 'accepted') return 'answered';
  if (dismissed) return 'dismissed';
  if (legacyLocked === 'answered') return 'answered';

  const interaction = message.interaction;
  if (interaction) {
    if (interaction.status === 'expired') return 'expired';
    if (interaction.status === 'cancelled') return 'dismissed';
    if (interaction.status === 'superseded') return 'expired';
    if (interaction.status === 'open' && interaction.validUntil) {
      const until = Date.parse(interaction.validUntil);
      if (Number.isFinite(until) && until <= now) return 'expired';
    }
    if (interaction.status === 'selected' || interaction.status === 'fulfilled') {
      return message.choiceAnswer ? 'answered' : 'answered_elsewhere';
    }
  }
  if (message.choiceAnswer) return 'answered';
  if (message.answerChoicesPending) return 'open';
  if (message.answerChoices) return 'answered_elsewhere';
  return 'open';
}

export interface BuildQuestionAnswerInput {
  options: AnswerChoice[];
  choiceIds: string[];
  customText?: string;
}

export interface BuiltQuestionAnswer {
  answer: QuestionAnswer;
  text: string;
}

function optionLine(option: AnswerChoice): string {
  const label = option.label.trim();
  const detail = option.description?.trim();
  return detail && detail.toLowerCase() !== label.toLowerCase() ? `${label}: ${detail}` : label;
}

/**
 * Builds the questionAnswer body and the message text. Chosen options keep the
 * option order, not the tap order. Empty typed text counts as no custom answer.
 */
export function buildQuestionAnswer(input: BuildQuestionAnswerInput): BuiltQuestionAnswer | null {
  const chosen = new Set(input.choiceIds);
  const selected = input.options.filter((option) => chosen.has(option.id));
  const custom = (input.customText ?? '').trim();
  if (!selected.length && !custom) return null;
  const lines = selected.map(optionLine);
  if (custom) lines.push(custom);
  const answer: QuestionAnswer = custom
    ? selected.length
      ? { choiceIds: selected.map((option) => option.id), custom: true }
      : { custom: true }
    : { choiceIds: selected.map((option) => option.id) };
  return { answer, text: lines.join('\n') };
}

/** A plain pick goes to the interaction select route; a typed answer is a message. */
export function usesInteractionSelect(message: Message, hasCustomText: boolean): boolean {
  if (hasCustomText) return false;
  const interaction = message.interaction;
  if (!interaction) return false;
  return interaction.status === 'open' && !message.choiceAnswer;
}

/** The dismiss route for a question, or null when it is already closed. */
export function questionDismissPath(message: Message): string | null {
  const interaction = message.interaction;
  if (interaction) {
    if (interaction.status !== 'open') return null;
    return `/api/interactions/${encodeURIComponent(interaction.id)}/dismiss`;
  }
  return `/api/messages/${encodeURIComponent(message.id)}/dismiss`;
}

/** Errors that mean the question was answered or closed elsewhere. */
export function isQuestionGoneError(error: {
  status?: number | null;
  code?: string | null;
}): boolean {
  const code = error.code ?? '';
  if (error.status === 404) {
    return code === 'question_not_found' || code === 'question_unavailable' || code === 'interaction_not_found';
  }
  if (error.status === 409) {
    return (
      code === 'interaction_closed' ||
      code === 'interaction_expired' ||
      code === 'question_unavailable' ||
      code === 'question_dismissed'
    );
  }
  return false;
}
