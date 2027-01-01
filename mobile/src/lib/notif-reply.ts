// Answer from the notification (Phone 1.9.1, FEATURES.md #2).
// Pure logic: classification of an approval for a notification button, the
// stale-approval guard and the inline reply check. No React Native imports.

export const MESSAGE_REPLY_CATEGORY = 'myagent-message-reply';
export const APPROVAL_ACTION_CATEGORY = 'myagent-approval-action';
export const APPROVAL_OPEN_ONLY_CATEGORY = 'myagent-approval-open';
export const ACTION_REPLY = 'reply';
export const ACTION_APPROVE = 'approve';
export const ACTION_DENY = 'deny';
export const ACTION_OPEN = 'open';
export const MAX_NOTIF_APPROVAL_CHARS = 240;
export const MAX_INLINE_REPLY_CHARS = 4000;
export const APPROVAL_CHANGED_REFUSAL = 'This approval changed or already ended. Open My Agent to check.';

export interface ApprovalNotificationInput {
  id: string;
  title?: string;
  summary?: string;
  question?: string;
  actionLabel?: string;
  kind?: string;
  warning?: boolean;
  isPayment?: boolean;
  isDestructive?: boolean;
  bodyCut?: boolean;
  revision?: string | number | null;
}

export interface LiveApproval extends ApprovalNotificationInput {
  state?: string;
  answered?: boolean;
  expired?: boolean;
}

export type OpenOnlyReason = 'payment' | 'destructive' | 'too_long' | 'incomplete';

export type ApprovalClassification =
  | {
      mode: 'open_only';
      category: typeof APPROVAL_OPEN_ONLY_CATEGORY;
      reason: OpenOnlyReason;
      title: string;
      body: string;
    }
  | {
      mode: 'inline_approve';
      category: typeof APPROVAL_ACTION_CATEGORY;
      title: string;
      body: string;
      fingerprint: string;
    };

const PAYMENT_WORDS = /(?:^|[^a-z])(pay|payment|charge|purchase|buy|card|transfer|invoice|checkout|subscribe|usd|eur)/i;
const PAYMENT_SYMBOLS = /[$€£]/;
const DESTRUCTIVE_WORDS = /(?:^|[^a-z])(delet|remov|eras|wip|destroy|uninstall|drop|revok|purg)/i;

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hasPayment(input: ApprovalNotificationInput, text: string): boolean {
  if (input.isPayment === true) return true;
  if (PAYMENT_SYMBOLS.test(text)) return true;
  return PAYMENT_WORDS.test(text);
}

function hasDestructive(input: ApprovalNotificationInput, text: string): boolean {
  if (input.isDestructive === true || input.warning === true) return true;
  return DESTRUCTIVE_WORDS.test(text);
}

/** Exact approval text: title plus summary and question, without repeats. */
export function approvalExactText(input: ApprovalNotificationInput): string {
  const parts: string[] = [];
  for (const value of [cleanText(input.title), cleanText(input.summary), cleanText(input.question)]) {
    if (value && !parts.includes(value)) parts.push(value);
  }
  return parts.join('\n');
}

export function approvalFingerprint(
  id: string,
  revision: string | number | null | undefined,
  exactText: string,
): string {
  return `${id}|${revision ?? ''}|${exactText}`;
}

/**
 * Decides whether an approval may have inline Approve/Don't buttons in a
 * notification. Payments, deletes, cut or long approvals and incomplete ones
 * get ONLY Open.
 */
export function classifyApprovalForNotification(input: ApprovalNotificationInput): ApprovalClassification {
  const id = cleanText(input.id);
  const title = cleanText(input.title);
  const exactText = approvalExactText(input);
  const scanText = [title, cleanText(input.summary), cleanText(input.question), cleanText(input.actionLabel), cleanText(input.kind)].join(' ');
  const displayTitle = title || 'Approval needed';
  const displayBody = exactText || 'Open My Agent to check this approval.';

  let reason: OpenOnlyReason | null = null;
  if (hasPayment(input, scanText)) reason = 'payment';
  else if (hasDestructive(input, scanText)) reason = 'destructive';
  else if (input.bodyCut === true) reason = 'too_long';
  else if (exactText.length > MAX_NOTIF_APPROVAL_CHARS) reason = 'too_long';
  else if (!id || !exactText) reason = 'incomplete';

  if (reason) {
    return {
      mode: 'open_only',
      category: APPROVAL_OPEN_ONLY_CATEGORY,
      reason,
      title: displayTitle,
      body: displayBody,
    };
  }

  return {
    mode: 'inline_approve',
    category: APPROVAL_ACTION_CATEGORY,
    title: displayTitle,
    body: exactText,
    fingerprint: approvalFingerprint(id, input.revision, exactText),
  };
}

/**
 * Re-checks the live server state before submitting Approve or Don't.
 * The approval must still be pending and must still classify as inline.
 */
export function validateApprovalStillCurrent(input: {
  expectedId: string;
  expectedFingerprint: string;
  liveApprovals: LiveApproval[];
}):
  | { ok: false; refusalText: typeof APPROVAL_CHANGED_REFUSAL }
  | { ok: true; approval: LiveApproval } {
  const list = Array.isArray(input.liveApprovals) ? input.liveApprovals : [];
  const approval = list.find((entry) => entry && entry.id === input.expectedId);
  const refuse: { ok: false; refusalText: typeof APPROVAL_CHANGED_REFUSAL } = {
    ok: false,
    refusalText: APPROVAL_CHANGED_REFUSAL,
  };
  if (!approval) return refuse;
  if (approval.state !== 'pending' || approval.answered === true || approval.expired === true) return refuse;
  const classified = classifyApprovalForNotification(approval);
  if (classified.mode !== 'inline_approve') return refuse;
  if (!input.expectedFingerprint || classified.fingerprint !== input.expectedFingerprint) return refuse;
  return { ok: true, approval };
}

/** Trims an inline reply and caps its length; empty text is refused. */
export function validateInlineReply(rawText: unknown): { ok: true; text: string } | { ok: false } {
  if (typeof rawText !== 'string') return { ok: false };
  const text = rawText.trim();
  if (!text) return { ok: false };
  return { ok: true, text: text.slice(0, MAX_INLINE_REPLY_CHARS) };
}
