// Approval card rules (TASK-19B 3). Pure, so Node tests can check the look
// rules: names, quiet line, folding, result line and the "Change…" quote.

import type { MessageApproval } from '../api/types.ts';

export type ApprovalKind = 'email' | 'event' | 'delete' | 'pay' | 'general';

export const APPROVAL_FOLD_LINES = 8;

export interface ApprovalAction {
  kind: ApprovalKind;
  label: string;
  warning: boolean;
}

function hasField(approval: MessageApproval, wanted: RegExp): boolean {
  return (approval.fields ?? []).some((field) => wanted.test(field.label.trim()));
}

/** Whole words in any script: \b only knows Latin letters. */
function hasWord(text: string, words: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

/**
 * The engine sends no type of action. So the kind comes only from the word the
 * title begins with, which the owner reads right above the button, and never
 * from a guess. Words that warn count anywhere: too many warnings do no harm.
 */
export function approvalKind(approval: MessageApproval): ApprovalKind {
  const title = approval.title.trim();
  if (hasWord(title, 'pay|payment|buy|purchase|transfer|send money|پرداخت|خرید')) return 'pay';
  if (hasWord(title, 'delete|remove|trash|erase|حذف')) return 'delete';
  if (/^send\b/i.test(title) && hasField(approval, /^to$/i)) return 'email';
  if (/^add\b/i.test(title) && /calendar/i.test(`${approval.slug} ${approval.app}`)) return 'event';
  return 'general';
}

/** The named action button, or "Approve" when the title does not begin with that very word. */
export function approvalAction(approval: MessageApproval): ApprovalAction {
  const kind = approvalKind(approval);
  if (kind === 'email') return { kind, label: 'Send', warning: false };
  if (kind === 'event') return { kind, label: 'Add event', warning: false };
  if (kind === 'delete' && /^delete\b/i.test(approval.title.trim())) return { kind, label: 'Delete', warning: true };
  return { kind, label: 'Approve', warning: kind === 'delete' || kind === 'pay' };
}

/** Quiet line under the item: what has not happened yet. */
export function approvalQuietLine(approval: MessageApproval): string {
  return approvalKind(approval) === 'email' ? 'Not sent yet.' : 'Nothing has happened yet.';
}

/** Text quoted into the message field by "Change…". It approves nothing. */
export function approvalChangeQuote(approval: MessageApproval): string {
  return `About "${approval.title}": `;
}

/** Folds a long text after 8 lines; returns the shown text and the hidden count. */
export function foldText(text: string, maxLines = APPROVAL_FOLD_LINES): { text: string; hidden: number; canFold: boolean } {
  const lines = text.split('\n');
  if (lines.length <= maxLines) return { text, hidden: 0, canFold: false };
  return { text: lines.slice(0, maxLines).join('\n'), hidden: lines.length - maxLines, canFold: true };
}

export interface ApprovalPreview {
  kind: ApprovalKind;
  /** Every field the engine sent (Cc, Bcc, account, amount…): never folded, never mixed with the text. */
  head: Array<{ label: string; value: string }>;
  /** Long text, folded after 8 lines. */
  body: string | null;
}

/** What the card shows: the item itself, not only the title. */
export function approvalPreview(approval: MessageApproval): ApprovalPreview {
  return { kind: approvalKind(approval), head: [...(approval.fields ?? [])], body: approval.body || null };
}

/** One-line result after a decision: "Sent, 11:05", "Declined, 11:05". */
export function approvalOutcomeLine(
  approval: MessageApproval,
  approved: boolean,
  at: Date,
): string {
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (!approved) return `Declined, ${time}`;
  const { label } = approvalAction(approval);
  const done = label === 'Send' ? 'Sent' : label === 'Add event' ? 'Added' : label === 'Delete' ? 'Deleted' : 'Approved';
  return `${done}, ${time}`;
}

/** True while the failure or "Not sure it worked" card stays open. */
export function approvalStaysOpen(approval: MessageApproval, failed: boolean): boolean {
  return failed || approval.state === 'uncertain' || approval.state === 'working';
}

/** True when the card folds to a single result line after a decision. */
export function approvalFoldsAfterDecision(approval: MessageApproval): boolean {
  return approval.state === 'done' || approval.state === 'declined';
}
