// Decides what sits where the answer will come (wave dots, streaming text or
// nothing) and the quiet status line under the name in the top bar.

export type AnswerIndicator = 'dots' | 'text' | 'nothing';

export interface AnswerIndicatorInput {
  /** Text is streaming into the answer right now. */
  streamingText: boolean;
  /** The agent is working in this chat (turn running or activity reported). */
  working: boolean;
  /** The owner has an open question or approval in this chat. */
  waitingForOwner: boolean;
  /** The connection to the PC is lost. */
  connectionLost: boolean;
  /** The last turn of this chat failed. */
  failed: boolean;
}

/** Dots while the agent works and no text arrives; text while streaming; nothing otherwise. */
export function answerIndicator(input: AnswerIndicatorInput): AnswerIndicator {
  if (input.streamingText) return 'text';
  if (input.waitingForOwner || input.connectionLost || input.failed) return 'nothing';
  return input.working ? 'dots' : 'nothing';
}

/** The quiet line under the name while it works: the step, or "is working". Empty when idle. */
export function statusLineText(input: { working: boolean; step?: string | null }): string {
  if (!input.working) return '';
  const step = (input.step ?? '').trim();
  if (!step) return 'is working';
  return step.charAt(0).toUpperCase() + step.slice(1);
}

/** True when the status line opens the details of what the agent does now. */
export function statusLineIsTappable(working: boolean): boolean {
  return working;
}
