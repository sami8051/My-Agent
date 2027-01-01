// Phone messages with on-phone OTP and bank filtering (Feature #21, version 1.9.7).
// Pure logic only. Messages are OFF by default and only apps the owner chooses
// may be read. Verification/OTP codes and bank/financial messages are filtered
// on the phone and never leave the device. Reply drafts never auto-send.

export type PhoneMessagesApp = {
  id: string;
  packageName: string;
  label: string;
  kind: 'sms' | 'chat' | 'mail';
};

export type PhoneMessagesPrefs = {
  enabled: boolean;
  allowedPackages: string[];
};

export type IncomingPhoneMessage = {
  id: string;
  packageName: string;
  sender: string;
  body: string;
  receivedAt: string;
};

export type FilterDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: 'disabled' | 'app_not_allowed' | 'otp_code' | 'bank_financial';
    };

export const DEFAULT_PHONE_MESSAGES_PREFS: PhoneMessagesPrefs = {
  enabled: false,
  allowedPackages: [],
};

export const PHONE_MESSAGES_PRIVACY_NOTE =
  'Off by default. Only apps you choose are read. Verification codes and bank messages are blocked on this phone and never leave it.';

export const SUPPORTED_MESSAGE_APPS: readonly PhoneMessagesApp[] = [
  {
    id: 'sms',
    packageName: 'com.google.android.apps.messaging',
    label: 'SMS / Messages',
    kind: 'sms',
  },
  { id: 'whatsapp', packageName: 'com.whatsapp', label: 'WhatsApp', kind: 'chat' },
  { id: 'telegram', packageName: 'org.telegram.messenger', label: 'Telegram', kind: 'chat' },
  { id: 'gmail', packageName: 'com.google.android.gm', label: 'Gmail', kind: 'mail' },
  { id: 'slack', packageName: 'com.Slack', label: 'Slack', kind: 'chat' },
  { id: 'signal', packageName: 'org.thoughtcrime.securesms', label: 'Signal', kind: 'chat' },
];

const SUPPORTED_PACKAGE_NAMES: ReadonlySet<string> = new Set(
  SUPPORTED_MESSAGE_APPS.map((app) => app.packageName),
);

/** Lowercases text and brings Persian/Arabic letters and digits into one shape. */
function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u064A\u0649]/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\u0623\u0625\u0622]/g, '\u0627')
    .replace(/\u0629/g, '\u0647')
    .replace(/[\u200C\u200D\u200E\u200F]/g, '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
}

const OTP_KEYWORD_PATTERNS: readonly RegExp[] = [
  /\b(?:otp|passcode|pin|code|2fa)\b/i,
  /کد/,
  /رمز/,
  /پین/,
];

/** A standalone 4 to 8 digit token, not part of a longer number. */
const STANDALONE_OTP_DIGITS = /(?:^|[^\d])\d{4,8}(?=$|[^\d])/;

const OTP_PATTERNS: readonly RegExp[] = [
  /\botp\b/i,
  /\bverification\s+code\b/i,
  /\bverification\s+pin\b/i,
  /\bone[-\s]?time(?:\s+(?:code|password|pin|passcode))?\b/i,
  /\b2fa\b/i,
  /\bpasscode\b/i,
  /\blogin\s+code\b/i,
  /\bsecurity\s+code\b/i,
  /\bauthentication\s+code\b/i,
  /\bconfirm(?:ation)?\s+code\b/i,
  /\bg-\d{4,8}\b/i,
  /\b\d{4,8}\s+is\s+your\s+(?:code|verification|login|security|otp)\b/i,
];

const PERSIAN_OTP_PATTERNS: readonly RegExp[] = [
  /کد\s*تایید/,
  /رمز\s*پویا/,
  /رمز\s*یک\s*بار\s*مصرف/,
  /کد\s*یک\s*بار\s*مصرف/,
  /کد\s*ورود/,
  /کد\s*فعالسازی/,
  /کد\s*فعال\s*سازی/,
  /کد\s*امنیتی/,
];

/** Detects English and Persian OTP / 2FA / login codes in a message. */
export function isOtpMessage(text: string, sender?: string): boolean {
  const source = typeof text === 'string' ? text : '';
  const from = typeof sender === 'string' ? sender : '';
  const haystack = normalizeForMatch(`${source}\n${from}`);
  if (!haystack.trim()) return false;
  if (
    OTP_PATTERNS.some((pattern) => pattern.test(haystack)) ||
    PERSIAN_OTP_PATTERNS.some((pattern) => pattern.test(haystack))
  ) {
    return true;
  }
  // Any standalone 4 to 8 digit code next to an OTP keyword, in either order.
  const hasKeyword = OTP_KEYWORD_PATTERNS.some((pattern) => pattern.test(haystack));
  return hasKeyword && STANDALONE_OTP_DIGITS.test(haystack);
}

const BANK_PATTERNS: readonly RegExp[] = [
  /\bbank\b/i,
  /\bdebited\b/i,
  /\bcredited\b/i,
  /\bwithdrawal\b/i,
  /\bbalance\b/i,
  /\bcard\s+ending\b/i,
  /\bcvv\b/i,
  /\biban\b/i,
  /\bswift\b/i,
  /\btransaction\s+alert\b/i,
  /\bfraud\s+alert\b/i,
  /\baccount\s+(?:balance|statement)\b/i,
  /\b(?:debit|credit)\s+card\b/i,
  /\bcharged\b/i,
  /\bpayment\s+sent\b/i,
  /\btransfer\s+successful\b/i,
  /\bdeposit\b/i,
  /\bdirect\s+debit\b/i,
];

const PERSIAN_BANK_PATTERNS: readonly RegExp[] = [
  /بانک/,
  /برداشت/,
  /واریز/,
  /مانده/,
  /موجودی/,
  /کارت/,
  /شبا/,
  /حساب\s*بانکی/,
  /رمز\s*دوم/,
  /پرداخت\s*موفق/,
  /انتقال\s*وجه/,
  /کسر\s*از\s*حساب/,
];

/** Detects English and Persian bank / card / transfer messages. */
export function isBankOrFinancialMessage(text: string, sender?: string): boolean {
  const source = typeof text === 'string' ? text : '';
  const from = typeof sender === 'string' ? sender : '';
  const haystack = normalizeForMatch(`${source}\n${from}`);
  if (!haystack.trim()) return false;
  return BANK_PATTERNS.some((pattern) => pattern.test(haystack)) ||
    PERSIAN_BANK_PATTERNS.some((pattern) => pattern.test(haystack));
}

/**
 * Decides whether one incoming phone message may be used. The OTP and bank
 * filters come last and cannot be bypassed by any preference or sender.
 */
export function filterPhoneMessage(
  prefs: PhoneMessagesPrefs,
  msg: IncomingPhoneMessage,
): FilterDecision {
  if (!prefs || prefs.enabled !== true) {
    return { allowed: false, reason: 'disabled' };
  }
  const allowedPackages = Array.isArray(prefs.allowedPackages) ? prefs.allowedPackages : [];
  if (!msg || typeof msg.packageName !== 'string' || !allowedPackages.includes(msg.packageName)) {
    return { allowed: false, reason: 'app_not_allowed' };
  }
  const body = typeof msg.body === 'string' ? msg.body : '';
  const sender = typeof msg.sender === 'string' ? msg.sender : undefined;
  if (isOtpMessage(body, sender)) {
    return { allowed: false, reason: 'otp_code' };
  }
  if (isBankOrFinancialMessage(body, sender)) {
    return { allowed: false, reason: 'bank_financial' };
  }
  return { allowed: true };
}

export interface CatchUpDigestItem {
  id: string;
  packageName: string;
  appLabel: string;
  sender: string;
  body: string;
  receivedAt: string;
}

export interface CatchUpDigest {
  items: CatchUpDigestItem[];
  blockedCount: number;
  blockedOtp: number;
  blockedBank: number;
}

function appLabelFor(packageName: string): string {
  const app = SUPPORTED_MESSAGE_APPS.find((item) => item.packageName === packageName);
  return app ? app.label : packageName;
}

/**
 * Builds a catch-up digest that holds ONLY allowed messages. Blocked messages
 * are dropped before they reach the digest and only their counts are kept.
 */
export function buildCatchUpDigest(
  prefs: PhoneMessagesPrefs,
  messages: IncomingPhoneMessage[],
): CatchUpDigest {
  const items: CatchUpDigestItem[] = [];
  let blockedCount = 0;
  let blockedOtp = 0;
  let blockedBank = 0;
  const list = Array.isArray(messages) ? messages : [];
  for (const msg of list) {
    if (!msg || typeof msg !== 'object') continue;
    const decision = filterPhoneMessage(prefs, msg);
    if (!decision.allowed) {
      blockedCount += 1;
      if (decision.reason === 'otp_code') blockedOtp += 1;
      if (decision.reason === 'bank_financial') blockedBank += 1;
      continue;
    }
    const packageName = typeof msg.packageName === 'string' ? msg.packageName : '';
    items.push({
      id: typeof msg.id === 'string' ? msg.id : '',
      packageName,
      appLabel: appLabelFor(packageName),
      sender: typeof msg.sender === 'string' ? msg.sender : '',
      body: typeof msg.body === 'string' ? msg.body : '',
      receivedAt: typeof msg.receivedAt === 'string' ? msg.receivedAt : '',
    });
  }
  return { items, blockedCount, blockedOtp, blockedBank };
}

export type ReplyDraftResult =
  | {
      ok: true;
      autoSend: false;
      requiresTap: true;
      summary: string;
      text: string;
    }
  | {
      ok: false;
      autoSend: false;
      requiresTap: true;
      error: string;
    };

/**
 * Prepares a reply draft. Sending is always left to an explicit tap later:
 * every result has autoSend: false and requiresTap: true.
 */
export function prepareReplyDraft(input: {
  sender: string;
  appLabel: string;
  replyText: string;
}): ReplyDraftResult {
  const data = input && typeof input === 'object' ? input : ({} as Partial<typeof input>);
  const reply = typeof data.replyText === 'string' ? data.replyText.trim() : '';
  if (!reply) {
    return {
      ok: false,
      autoSend: false,
      requiresTap: true,
      error: 'Enter a reply first.',
    };
  }
  if (reply.length > 1000) {
    return {
      ok: false,
      autoSend: false,
      requiresTap: true,
      error: 'Use 1000 characters or fewer for the reply.',
    };
  }
  const sender = typeof data.sender === 'string' && data.sender.trim() ? data.sender.trim() : 'Unknown sender';
  const appLabel =
    typeof data.appLabel === 'string' && data.appLabel.trim() ? data.appLabel.trim() : 'this app';
  return {
    ok: true,
    autoSend: false,
    requiresTap: true,
    summary: `Reply to ${sender} in ${appLabel}`,
    text: reply,
  };
}

/** Reads saved preferences defensively: unknown apps are dropped, default is OFF. */
export function normalizePhoneMessagesPrefs(raw: unknown): PhoneMessagesPrefs {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const enabled = data.enabled === true;
  const allowed: string[] = [];
  if (Array.isArray(data.allowedPackages)) {
    for (const entry of data.allowedPackages) {
      if (typeof entry !== 'string') continue;
      if (!SUPPORTED_PACKAGE_NAMES.has(entry)) continue;
      if (allowed.includes(entry)) continue;
      allowed.push(entry);
    }
  }
  return { enabled, allowedPackages: allowed };
}
