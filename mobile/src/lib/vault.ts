// Pure logic and the native bridge for the Passwords & cards vault (TASK-18-VAULT).
// Decrypted secrets live only in memory while the vault is unlocked. Nothing
// here writes a secret to storage or to a log.

import { formatDateTime } from './format.ts';
import { parseBecause } from './trust.ts';
import type {
  VaultActivity,
  VaultActivityEntry,
  VaultCardInput,
  VaultCardUpdate,
  VaultImportItem,
  VaultImportResult,
  VaultListEntry,
  VaultLoginInput,
} from '../api/types.ts';

/** A copied password, username or card number leaves the clipboard after 30 seconds. */
export const CLIPBOARD_CLEAR_MS = 30_000;
export const VAULT_COPIED_NOTICE = 'Copied · clears in 30s';
export const VAULT_PRIVACY_NOTE = 'Saved on your PC only. Nothing is kept on this phone.';
export const VAULT_AUTH_UNAVAILABLE_MESSAGE =
  'A screen lock is needed to view saved logins and cards. Set a PIN, pattern, password or fingerprint in the phone settings, then try again.';
export const VAULT_AUTH_CANCELLED_MESSAGE = 'Unlock was cancelled.';
export const VAULT_AUTH_FAILED_MESSAGE = 'The phone could not confirm it is you. Try again.';
export const VAULT_OLDER_SERVER_MESSAGE =
  'This PC does not have the Passwords & cards vault yet. Update My Agent on your PC.';

/** True for a PC that has no vault routes yet (404 or 405). */
export function isVaultOlderServer(caught: unknown): boolean {
  const status = (caught as { status?: unknown } | null)?.status;
  return status === 404 || status === 405;
}

export function vaultErrorMessage(caught: unknown, fallback: string): string {
  if (isVaultOlderServer(caught)) return VAULT_OLDER_SERVER_MESSAGE;
  if (caught instanceof Error && caught.message && caught.message.trim()) {
    return caught.message.trim();
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Clipboard guard: 30 seconds, then clear only if the secret is still there
// ---------------------------------------------------------------------------

export type VaultTimerHandle = ReturnType<typeof setTimeout>;

export interface VaultClipboardDeps {
  setString: (value: string) => Promise<void> | void;
  getString: () => Promise<string> | string;
  setTimeoutFn?: (callback: () => void, ms: number) => VaultTimerHandle;
  clearTimeoutFn?: (handle: VaultTimerHandle) => void;
}

export interface VaultClipboardGuard {
  /** Copies one secret and starts the 30 second clear timer. */
  copy: (secret: string) => Promise<void>;
  /** Stops the timer and clears the clipboard now when it still holds a copied secret. */
  lock: () => Promise<void>;
  /** True while a clear timer is waiting. */
  readonly active: boolean;
}

export function createVaultClipboardGuard(deps: VaultClipboardDeps): VaultClipboardGuard {
  const setTimeoutFn =
    deps.setTimeoutFn ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimeoutFn = deps.clearTimeoutFn ?? ((handle: VaultTimerHandle) => clearTimeout(handle));
  let timer: VaultTimerHandle | null = null;
  let lastCopied: string | null = null;
  let active = false;
  let seq = 0;

  const stopTimer = () => {
    if (timer !== null) {
      clearTimeoutFn(timer);
      timer = null;
    }
  };

  const clearIfUnchanged = async () => {
    const secret = lastCopied;
    lastCopied = null;
    active = false;
    if (secret === null || secret === '') return;
    try {
      const current = await deps.getString();
      if (current === secret) await deps.setString('');
    } catch {
      // If reading fails, still try to clear so the secret cannot stay behind.
      try {
        await deps.setString('');
      } catch {
        // The clipboard could not be cleared; the owner can clear it by hand.
      }
    }
  };

  const copy = async (secret: string): Promise<void> => {
    const token = (seq += 1);
    stopTimer();
    lastCopied = secret;
    active = true;
    try {
      await deps.setString(secret);
    } catch (error) {
      if (token === seq) {
        lastCopied = null;
        active = false;
      }
      throw error;
    }
    if (token !== seq) {
      // A lock or newer copy happened while the secret was being written.
      // Clear the stale secret so it cannot stay in the clipboard.
      try {
        const current = await deps.getString();
        if (current === secret) await deps.setString('');
      } catch {
        try {
          await deps.setString('');
        } catch {
          // The clipboard could not be cleared; the owner can clear it by hand.
        }
      }
      return;
    }
    timer = setTimeoutFn(() => {
      timer = null;
      void clearIfUnchanged();
    }, CLIPBOARD_CLEAR_MS);
  };

  const lock = async (): Promise<void> => {
    seq += 1;
    stopTimer();
    await clearIfUnchanged();
  };

  return {
    copy,
    lock,
    get active() {
      return active;
    },
  };
}

// ---------------------------------------------------------------------------
// Unlock with fingerprint or screen lock
// ---------------------------------------------------------------------------

export type VaultAuthReason = 'cancelled' | 'unavailable' | 'failed';

export interface VaultAuthResult {
  ok: boolean;
  reason?: VaultAuthReason;
  message?: string;
}

interface VaultAuthNative {
  authenticate?: (title: string, subtitle: string) => Promise<unknown>;
}

function vaultAuthNative(): VaultAuthNative | null {
  try {
    const reactNative = require('react-native') as {
      NativeModules?: { VaultAuth?: VaultAuthNative };
    };
    return reactNative?.NativeModules?.VaultAuth ?? null;
  } catch {
    return null;
  }
}

/** Reads the Android module answer, or a failed answer for anything unexpected. */
export function parseVaultAuthResult(raw: unknown): VaultAuthResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'failed', message: VAULT_AUTH_FAILED_MESSAGE };
  }
  const data = raw as { ok?: unknown; reason?: unknown; message?: unknown };
  if (data.ok === true) return { ok: true };
  const reason: VaultAuthReason =
    data.reason === 'cancelled' || data.reason === 'unavailable' || data.reason === 'failed'
      ? data.reason
      : 'failed';
  const fallback =
    reason === 'cancelled'
      ? VAULT_AUTH_CANCELLED_MESSAGE
      : reason === 'unavailable'
        ? VAULT_AUTH_UNAVAILABLE_MESSAGE
        : VAULT_AUTH_FAILED_MESSAGE;
  const message =
    typeof data.message === 'string' && data.message.trim() ? data.message.trim() : fallback;
  return { ok: false, reason, message };
}

export async function authenticateVault(
  title = 'Unlock passwords and cards',
  subtitle = 'Use your fingerprint or screen lock to open saved logins and cards.',
): Promise<VaultAuthResult> {
  const module = vaultAuthNative();
  if (!module || typeof module.authenticate !== 'function') {
    return { ok: false, reason: 'unavailable', message: VAULT_AUTH_UNAVAILABLE_MESSAGE };
  }
  try {
    return parseVaultAuthResult(await module.authenticate(title, subtitle));
  } catch {
    return { ok: false, reason: 'failed', message: VAULT_AUTH_FAILED_MESSAGE };
  }
}

export function vaultAuthNotice(result: VaultAuthResult): string {
  if (result.ok) return '';
  if (result.message) return result.message;
  return result.reason === 'cancelled'
    ? VAULT_AUTH_CANCELLED_MESSAGE
    : result.reason === 'unavailable'
      ? VAULT_AUTH_UNAVAILABLE_MESSAGE
      : VAULT_AUTH_FAILED_MESSAGE;
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

export function maskCardNumber(last4: string): string {
  const digits = String(last4 ?? '')
    .replace(/\D/g, '')
    .slice(-4);
  return digits ? `•••• ${digits}` : '••••';
}

/** Groups digits of a card number in fours. */
export function formatCardNumber(raw: string): string {
  const digits = String(raw ?? '')
    .replace(/\D/g, '')
    .slice(0, 19);
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function cardBrandFor(number: string): string {
  if (number.startsWith('4')) return 'Visa';
  if (/^3[47]/.test(number)) return 'American Express';
  const prefix = Number(number.slice(0, 4));
  if (/^5[1-5]/.test(number) || (prefix >= 2221 && prefix <= 2720)) return 'Mastercard';
  if (/^(6011|65|64[4-9])/.test(number)) return 'Discover';
  return 'Card';
}

function luhnValid(number: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = number.length - 1; index >= 0; index -= 1) {
    let digit = Number(number[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type DraftResult<T> = { ok: true; body: T } | { ok: false; error: string };

function loopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
}

/** Checks a website address the way the PC does and returns its origin. */
export function checkVaultOrigin(raw: string): { ok: true; origin: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'The website address is not valid. Enter an address such as https://example.com.',
    };
  }
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return {
      ok: false,
      error: 'The website address is not valid. Enter an address such as https://example.com.',
    };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackHost(url.hostname))) {
    return {
      ok: false,
      error:
        'This website address needs HTTPS. Use an address that starts with https://, such as https://example.com.',
    };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      error: 'Remove the username and password from the website address. Enter them in the login fields.',
    };
  }
  if (!loopbackHost(url.hostname) && !/[^.]\.[^.]/.test(url.hostname)) {
    return {
      ok: false,
      error: 'The website domain is incomplete. Enter the full domain, such as example.com.',
    };
  }
  return { ok: true, origin: url.origin };
}

export function normalizeVaultOrigin(raw: string): string | null {
  const checked = checkVaultOrigin(raw);
  return checked.ok ? checked.origin : null;
}

/** Accepts an otpauth:// link or a base32 setup key; empty input means no key. */
export function normalizeAuthenticatorKey(
  raw: string | undefined,
): { ok: true; value: string | undefined } | { ok: false } {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (/^otpauth:\/\//i.test(trimmed)) {
    if (!/[?&]secret=[A-Za-z2-7]+=*/i.test(trimmed)) return { ok: false };
    return { ok: true, value: trimmed };
  }
  const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z2-7]{16,}$/.test(compact)) return { ok: false };
  return { ok: true, value: compact };
}

export interface LoginDraft {
  label: string;
  origin: string;
  username: string;
  password: string;
  authenticatorKey?: string;
}

export function validateLoginDraft(
  draft: LoginDraft,
  options: { keepPassword?: boolean } = {},
): DraftResult<VaultLoginInput> {
  const label = String(draft.label ?? '').trim();
  if (!label) {
    return { ok: false, error: 'Add a name for this login, such as the website name.' };
  }
  if (label.length > 100) {
    return { ok: false, error: 'Keep the name to 100 letters or fewer.' };
  }
  const checked = checkVaultOrigin(draft.origin);
  if (!checked.ok) return { ok: false, error: checked.error };
  const username = String(draft.username ?? '').trim();
  const password = String(draft.password ?? '');
  if (!username && !password && !options.keepPassword) {
    return { ok: false, error: 'Add a username, email or password for this login.' };
  }
  const authenticator = normalizeAuthenticatorKey(draft.authenticatorKey);
  if (!authenticator.ok) {
    return {
      ok: false,
      error:
        'The authenticator key is not valid. Paste the setup key or otpauth:// link from the website.',
    };
  }
  const body: VaultLoginInput = { kind: 'login', label, origin: checked.origin, username, password };
  if (authenticator.value) body.authenticatorKey = authenticator.value;
  return { ok: true, body };
}

export interface CardDraft {
  label: string;
  cardholder: string;
  cardNumber: string;
  expiryMonth: string;
  expiryYear: string;
}

export function validateCardDraft(
  draft: CardDraft,
  options: { allowEmptyNumber?: boolean; now?: Date } = {},
): DraftResult<VaultCardUpdate> {
  const label = String(draft.label ?? '').trim();
  if (!label) {
    return { ok: false, error: 'Add a name for this card, such as Everyday card.' };
  }
  if (label.length > 100) {
    return { ok: false, error: 'Keep the name to 100 letters or fewer.' };
  }
  const cardholder = String(draft.cardholder ?? '').trim();
  if (!cardholder) {
    return { ok: false, error: 'Add the name on the card.' };
  }
  if (cardholder.length > 200) {
    return { ok: false, error: 'Keep the name on the card to 200 letters or fewer.' };
  }
  const rawNumber = String(draft.cardNumber ?? '').trim();
  let cardNumber: string | undefined;
  if (rawNumber) {
    if (!/^[0-9 -]+$/.test(rawNumber)) {
      return { ok: false, error: 'The card number is not valid. Check that all digits match your card.' };
    }
    const digits = rawNumber.replace(/[ -]/g, '');
    if (!/^\d{12,19}$/.test(digits) || /^(\d)\1+$/.test(digits) || !luhnValid(digits)) {
      return { ok: false, error: 'The card number is not valid. Check that all digits match your card.' };
    }
    cardNumber = digits;
  } else if (!options.allowEmptyNumber) {
    return { ok: false, error: 'Enter the card number shown on your card.' };
  }
  const monthText = String(draft.expiryMonth ?? '').trim();
  if (!/^\d{1,2}$/.test(monthText) || Number(monthText) < 1 || Number(monthText) > 12) {
    return { ok: false, error: 'Enter the expiry month as a number from 1 to 12.' };
  }
  const expiryMonth = Number(monthText);
  const yearText = String(draft.expiryYear ?? '').trim();
  if (!/^\d{4}$/.test(yearText) || Number(yearText) < 2000 || Number(yearText) > 9999) {
    return { ok: false, error: 'Enter the expiry year as four digits, such as 2028.' };
  }
  const expiryYear = Number(yearText);
  const now = options.now ?? new Date();
  const nowYear = now.getUTCFullYear();
  const nowMonth = now.getUTCMonth() + 1;
  if (expiryYear > nowYear + 30) {
    return {
      ok: false,
      error: 'The expiry year is too far in the future. Enter the year shown on your card.',
    };
  }
  if (expiryYear < nowYear || (expiryYear === nowYear && expiryMonth < nowMonth)) {
    return { ok: false, error: 'This card has expired. Use a card that has not expired.' };
  }
  const body: VaultCardUpdate = {
    kind: 'card',
    label,
    cardholder,
    expiryMonth,
    expiryYear,
  };
  if (cardNumber !== undefined) body.cardNumber = cardNumber;
  return { ok: true, body };
}

// ---------------------------------------------------------------------------
// Import summary and CSV/JSON reading
// ---------------------------------------------------------------------------

export function summarizeVaultImport(result: VaultImportResult): string {
  const imported = Math.max(0, Math.floor(Number(result?.imported) || 0));
  const existing = Math.max(0, Math.floor(Number(result?.existing) || 0));
  const skipped = Math.max(0, Math.floor(Number(result?.skipped) || 0));
  const keys = Math.max(0, Math.floor(Number(result?.authenticatorKeys) || 0));
  const parts = [`Imported ${imported} ${imported === 1 ? 'login' : 'logins'}`];
  if (existing > 0) parts.push(`${existing} already saved`);
  if (skipped > 0) parts.push(`${skipped} skipped`);
  if (keys > 0) parts.push(`${keys} authenticator ${keys === 1 ? 'key' : 'keys'} saved`);
  return `${parts.join(', ')}.`;
}

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}

export interface VaultImportParse {
  ok: boolean;
  logins: VaultImportItem[];
  skipped: number;
  error?: string;
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function recordToLogin(record: Record<string, unknown>): VaultImportItem | null {
  const nested =
    record.login && typeof record.login === 'object'
      ? (record.login as Record<string, unknown>)
      : null;
  const label =
    textValue(record.label) || textValue(record.name) || textValue(record.title);
  const origin =
    textValue(record.origin) ||
    textValue(record.url) ||
    textValue(record.website) ||
    textValue(record.login_uri) ||
    textValue(nested?.uri) ||
    textValue(nested?.uris?.[0 as never]) ||
    '';
  const username =
    textValue(record.username) ||
    textValue(record.email) ||
    textValue(record.user) ||
    textValue(record.login_username) ||
    textValue(nested?.username);
  const password =
    textValue(record.password) || textValue(record.login_password) || textValue(nested?.password);
  const authenticatorKey =
    textValue(record.authenticatorKey) ||
    textValue(record.otp) ||
    textValue(record.totp) ||
    textValue(record.login_totp) ||
    textValue(nested?.totp) ||
    undefined;
  if (!origin.trim() || !password) return null;
  const item: VaultImportItem = {
    label: label.trim(),
    origin: origin.trim(),
    username: username.trim(),
    password,
  };
  if (authenticatorKey?.trim()) item.authenticatorKey = authenticatorKey.trim();
  return item;
}

function parseJsonLogins(text: string): VaultImportParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, logins: [], skipped: 0, error: 'That file is not valid JSON.' };
  }
  let list: unknown[];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const data = parsed as { logins?: unknown; items?: unknown };
    if (Array.isArray(data.logins)) list = data.logins;
    else if (Array.isArray(data.items)) list = data.items;
    else list = [];
  } else {
    list = [];
  }
  const logins: VaultImportItem[] = [];
  let skipped = 0;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      skipped += 1;
      continue;
    }
    const item = recordToLogin(entry as Record<string, unknown>);
    if (item) logins.push(item);
    else skipped += 1;
  }
  if (!logins.length) {
    return {
      ok: false,
      logins: [],
      skipped,
      error: 'No logins with a website address and password were found in that file.',
    };
  }
  return { ok: true, logins, skipped };
}

function parseCsvLogins(text: string): VaultImportParse {
  const rows = csvRows(text);
  const header = rows[0];
  if (!header || rows.length < 2) {
    return {
      ok: false,
      logins: [],
      skipped: 0,
      error: 'No logins with a website address and password were found in that file.',
    };
  }
  const columns = header.map((cell) => cell.trim().toLowerCase());
  const find = (...names: string[]): number => columns.findIndex((name) => names.includes(name));
  const labelAt = find('name', 'title', 'account', 'label');
  const originAt = find('url', 'website', 'origin', 'login_uri');
  const usernameAt = find('username', 'user', 'email', 'login_username');
  const passwordAt = find('password', 'login_password');
  const keyAt = find('otp', 'otp_uri', 'totp', '2fa', 'authenticator', 'login_totp');
  if (originAt < 0 || passwordAt < 0) {
    return {
      ok: false,
      logins: [],
      skipped: 0,
      error: 'The CSV needs columns for the website address and the password.',
    };
  }
  const logins: VaultImportItem[] = [];
  let skipped = 0;
  for (const row of rows.slice(1)) {
    const origin = (row[originAt] ?? '').trim();
    const password = row[passwordAt] ?? '';
    if (!origin || !password) {
      skipped += 1;
      continue;
    }
    const item: VaultImportItem = {
      label: (labelAt >= 0 ? row[labelAt] ?? '' : '').trim(),
      origin,
      username: (usernameAt >= 0 ? row[usernameAt] ?? '' : '').trim(),
      password,
    };
    const key = keyAt >= 0 ? (row[keyAt] ?? '').trim() : '';
    if (key) item.authenticatorKey = key;
    logins.push(item);
  }
  if (!logins.length) {
    return {
      ok: false,
      logins: [],
      skipped,
      error: 'No logins with a website address and password were found in that file.',
    };
  }
  return { ok: true, logins, skipped };
}

/** Reads a CSV or JSON export of logins from Chrome, 1Password or Bitwarden. */
export function parseVaultCsvLogins(text: string): VaultImportParse {
  const trimmed = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { ok: false, logins: [], skipped: 0, error: 'Paste or pick a login file first.' };
  }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return parseJsonLogins(trimmed);
  return parseCsvLogins(trimmed);
}

// ---------------------------------------------------------------------------
// Activity rows and list filtering
// ---------------------------------------------------------------------------

/** True only when the screen is mounted, unlocked, and no lock happened since a request began. */
export function isVaultSessionCurrent(options: {
  mounted: boolean;
  unlocked: boolean;
  requestGeneration: number;
  currentGeneration: number;
}): boolean {
  return (
    options.mounted &&
    options.unlocked &&
    options.requestGeneration === options.currentGeneration
  );
}

export function vaultOriginHost(origin: string): string {
  if (origin === 'nod:vault') return 'your vault';
  try {
    const host = new URL(origin).host.replace(/^www\./, '');
    if (host) return host;
  } catch {
    // Fall back to the plain text below.
  }
  return String(origin ?? '').replace(/^https?:\/\//, '');
}

const ACTIVITY_WORDS: Record<string, string> = {
  reveal: 'opened details of',
  sign_in: 'signed in on',
  session: 'used a saved session on',
  card: 'paid with a saved card on',
  held: 'held a payment on',
  asked: 'asked to sign in on',
  allowed: 'allowed access to',
};

/** Who used what and when, in plain English. */
export function formatVaultActivityRow(entry: VaultActivityEntry): string {
  const byOwner = entry.reason === 'owner' || entry.action === 'reveal';
  const who = byOwner ? 'You' : 'My Agent';
  const host = vaultOriginHost(entry.origin);
  const what = ACTIVITY_WORDS[entry.action] ?? `${String(entry.action || 'used').replace(/_/g, ' ')} on`;
  let text: string;
  if (entry.action === 'reveal') {
    const item =
      entry.itemKind === 'card'
        ? 'a saved card'
        : entry.itemKind === 'login'
          ? 'a saved login'
          : 'a vault item';
    text = `${what} ${item} on ${host}`;
  } else {
    text = `${what} ${host}`;
  }
  const task = typeof entry.task === 'string' ? entry.task.trim() : '';
  if (!byOwner && task) text += ` for “${task}”`;
  const when = formatDateTime(entry.at);
  return when ? `${who} ${text} · ${when}` : `${who} ${text}`;
}

export function filterVaultEntries(
  entries: readonly VaultListEntry[],
  query: string,
): VaultListEntry[] {
  const needle = String(query ?? '').trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) => {
    if (entry.kind === 'card') {
      const hay = [entry.label, entry.brand, entry.last4, maskCardNumber(entry.last4)]
        .join(' ')
        .toLowerCase();
      return hay.includes(needle);
    }
    const hay = [
      entry.label,
      entry.origin,
      vaultOriginHost(entry.origin),
      entry.username ?? '',
      entry.usernameHint,
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(needle);
  });
}

// ---------------------------------------------------------------------------
// Defensive readers for server answers
// ---------------------------------------------------------------------------

export function parseVaultEntries(raw: unknown): VaultListEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const entries: VaultListEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = textValue(row.id);
    const label = textValue(row.label);
    const updatedAt = textValue(row.updatedAt);
    if (!id) continue;
    if (row.kind === 'card') {
      entries.push({
        kind: 'card',
        id,
        label,
        brand: textValue(row.brand) || 'Card',
        last4: textValue(row.last4).replace(/\D/g, '').slice(-4),
        expiryMonth: Number(row.expiryMonth) || 1,
        expiryYear: Number(row.expiryYear) || 2000,
        updatedAt,
      });
    } else if (row.kind === 'login') {
      const entry: VaultListEntry = {
        kind: 'login',
        id,
        label,
        origin: textValue(row.origin),
        usernameHint: textValue(row.usernameHint),
        updatedAt,
      };
      if (typeof row.username === 'string') entry.username = row.username;
      if (row.identifierLabel === 'Email' || row.identifierLabel === 'Username') {
        entry.identifierLabel = row.identifierLabel;
      }
      if (row.unreadable === true) entry.unreadable = true;
      entries.push(entry);
    }
  }
  return entries;
}

export function parseVaultActivity(raw: unknown): VaultActivity | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as { week?: unknown; entries?: unknown; next?: unknown };
  if (!Array.isArray(data.entries)) return null;
  const entries: VaultActivityEntry[] = [];
  for (const item of data.entries) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = textValue(row.id);
    const at = textValue(row.at);
    if (!id || !at) continue;
    const entry: VaultActivityEntry = {
      id,
      at,
      action: textValue(row.action),
      origin: textValue(row.origin),
      task: textValue(row.task),
      reason: textValue(row.reason),
    };
    if (typeof row.itemId === 'string') entry.itemId = row.itemId;
    if (row.itemKind === 'login' || row.itemKind === 'card') entry.itemKind = row.itemKind;
    if (row.amount && typeof row.amount === 'object' && !Array.isArray(row.amount)) {
      const amount = row.amount as Record<string, unknown>;
      if (
        typeof amount.minor === 'number' &&
        Number.isFinite(amount.minor) &&
        typeof amount.currency === 'string' &&
        amount.currency.trim()
      ) {
        entry.amount = { minor: amount.minor, currency: amount.currency };
      }
    }
    const because = parseBecause(row.because);
    if (because) entry.because = because;
    entries.push(entry);
  }
  const weekData =
    data.week && typeof data.week === 'object' ? (data.week as Record<string, unknown>) : {};
  const result: VaultActivity = {
    week: {
      signIns: Number(weekData.signIns) || 0,
      payments: Number(weekData.payments) || 0,
      held: Number(weekData.held) || 0,
    },
    entries,
  };
  const next = data.next;
  if (next && typeof next === 'object') {
    const at = textValue((next as Record<string, unknown>).at);
    const id = textValue((next as Record<string, unknown>).id);
    if (at && id) result.next = { at, id };
  }
  return result;
}
