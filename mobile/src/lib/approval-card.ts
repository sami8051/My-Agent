// Approval card rules (TASK-19B 3). Pure, so Node tests can check the look
// rules: names, quiet line, folding, result line and the "Change…" quote.

import type { MessageApproval } from '../api/types.ts';

export type ApprovalKind = 'email' | 'event' | 'file' | 'delete' | 'pay' | 'general';

export const APPROVAL_FOLD_LINES = 8;

export interface ApprovalAction {
  kind: ApprovalKind;
  label: string;
  warning: boolean;
}

function fieldValue(approval: MessageApproval, ...labels: string[]): string {
  for (const field of approval.fields ?? []) {
    const label = field.label.trim().toLowerCase();
    if (labels.some((wanted) => label === wanted || label.includes(wanted))) return field.value;
  }
  return '';
}

function haystack(approval: MessageApproval): string {
  return `${approval.slug} ${approval.app} ${approval.title}`.toLowerCase();
}

/** What kind of thing the card shows. */
export function approvalKind(approval: MessageApproval): ApprovalKind {
  const text = haystack(approval);
  const to = fieldValue(approval, 'to', 'recipient', 'گیرنده');
  const subject = fieldValue(approval, 'subject', 'موضوع');
  if (/\b(delete|remove|trash|erase|حذف)\b/.test(text)) return 'delete';
  if (/\b(pay|payment|buy|purchase|transfer|send money|پرداخت|خرید)\b/.test(text)) return 'pay';
  if (to && (subject || /gmail|mail|outlook|email|ایمیل/.test(text))) return 'email';
  if (
    fieldValue(approval, 'date', 'start', 'when', 'time', 'تاریخ', 'زمان') ||
    /calendar|event|meeting|تقویم|رویداد/.test(text)
  ) {
    return 'event';
  }
  if (fieldValue(approval, 'name', 'file') || fieldValue(approval, 'size') || /drive|file|upload|document|فایل/.test(text)) {
    return 'file';
  }
  return 'general';
}

/** The named action button, or "Approve" when the action is not certain. */
export function approvalAction(approval: MessageApproval): ApprovalAction {
  const kind = approvalKind(approval);
  switch (kind) {
    case 'email':
      return { kind, label: 'Send', warning: false };
    case 'event':
      return { kind, label: 'Add event', warning: false };
    case 'delete':
      return { kind, label: 'Delete', warning: true };
    case 'pay':
      return { kind, label: 'Approve', warning: true };
    default:
      return { kind, label: 'Approve', warning: false };
  }
}

/** Quiet line under the item: what has not happened yet. */
export function approvalQuietLine(approval: MessageApproval): string {
  const kind = approvalKind(approval);
  return kind === 'email' || kind === 'general' ? 'Not sent yet.' : 'Nothing has happened yet.';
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
  /** Short rows that are never folded (recipients, amounts, dates, file name and size). */
  head: Array<{ label: string; value: string }>;
  /** Long text, folded after 8 lines. */
  body: string | null;
}

/** What the card shows: the item itself, not only the title. */
export function approvalPreview(approval: MessageApproval): ApprovalPreview {
  const kind = approvalKind(approval);
  const fields = approval.fields ?? [];
  if (kind === 'email') {
    const head: Array<{ label: string; value: string }> = [];
    const to = fields.find((field) => /^to$/i.test(field.label.trim()));
    const subject = fields.find((field) => /^subject$/i.test(field.label.trim()));
    if (to) head.push({ label: 'To', value: to.value });
    if (subject) head.push({ label: 'Subject', value: subject.value });
    const rest = fields.filter((field) => field !== to && field !== subject);
    const body = [approval.body ?? '', ...rest.map((field) => `${field.label}: ${field.value}`)].filter(Boolean).join('\n');
    return { kind, head, body: body || null };
  }
  const neverFold = /^(to|amount|total|price|cost|date|time|when|start|end|name|size|مبلغ|تاریخ|زمان|نام|اندازه)$/i;
  const head = fields.filter((field) => neverFold.test(field.label.trim()));
  const other = fields.filter((field) => !neverFold.test(field.label.trim()));
  const body = [approval.body ?? '', ...other.map((field) => `${field.label}: ${field.value}`)].filter(Boolean).join('\n');
  return { kind, head, body: body || null };
}

/** One-line result after a decision: "Sent, 11:05", "Declined, 11:05". */
export function approvalOutcomeLine(
  approval: MessageApproval,
  approved: boolean,
  at: Date,
): string {
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (!approved) return `Declined, ${time}`;
  const kind = approvalKind(approval);
  const done = kind === 'email' ? 'Sent' : kind === 'event' ? 'Added' : kind === 'delete' ? 'Deleted' : 'Approved';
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
