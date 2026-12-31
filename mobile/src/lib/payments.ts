// Pure logic for TASK-18-CHANNELS: payment requests
// (GET /api/payment-requests/:id/status, GET /api/payment-requests/:id and
// POST /api/payment-requests/:id). Rules mirror ../nod/src/server/payments.ts.

import type { PaymentRequest, PaymentRequestStatus } from '../api/types';
import { ApiError } from '../api/client.ts';
import { isolateBidi } from './bidi.ts';
import { renameEngineText } from './engine-name.ts';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';

export const PAYMENTS_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const PAYMENT_READ_ERROR = 'This payment request could not be loaded. Try again.';
export const PAYMENT_SUBMIT_ERROR = 'The payment could not be sent. Try again.';
export const PAYMENT_CODE_LENGTH_ERROR = 'Enter the 3- or 4-digit security code from your card.';
export const PAYMENT_CODE_DIGITS_ERROR = 'Use only the digits from your card security code.';
export const PAYMENT_UNAVAILABLE_MESSAGE = 'This payment request is unavailable.';
export const PAYMENT_CLOSED_MESSAGE = 'This payment request is no longer open.';

const STATUSES = new Set(['pending', 'entering', 'completed', 'failed', 'expired']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Reads GET /api/payment-requests/:id/status. The task lists pending, entering,
 * completed, failed and expired plus an optional notEntered flag. Older or
 * consumed statuses become expired so the screen never offers a dead request.
 */
export function parsePaymentStatus(raw: unknown): PaymentRequestStatus | null {
  const value = rec(raw);
  if (!value) return null;
  const status = text(value.status);
  if (!status) return null;
  const normalized = STATUSES.has(status) ? status : 'expired';
  const result: PaymentRequestStatus = {
    status: normalized as PaymentRequestStatus['status'],
  };
  if (value.notEntered === true) result.notEntered = true;
  return result;
}

/** Reads GET /api/payment-requests/:id details without throwing on partial answers. */
export function parsePaymentRequest(raw: unknown): PaymentRequest | null {
  const value = rec(raw);
  if (!value) return null;
  const origin = text(value.origin);
  const amount = text(value.amount);
  const card = text(value.card);
  if (!origin || !amount || !card) return null;
  const destinations: string[] = [];
  if (Array.isArray(value.destinations)) {
    for (const entry of value.destinations) {
      const destination = text(entry);
      if (destination && !destinations.includes(destination)) destinations.push(destination);
    }
  }
  return { origin, amount, card, destinations };
}

/** Checks the owner's 3- or 4-digit card security code before it is sent. */
export function validateSecurityCode(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: PAYMENT_CODE_LENGTH_ERROR };
  if (!/^\d+$/.test(value)) return { ok: false, error: PAYMENT_CODE_DIGITS_ERROR };
  if (!/^\d{3,4}$/.test(value)) return { ok: false, error: PAYMENT_CODE_LENGTH_ERROR };
  return { ok: true, value };
}

function looksLikeUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** Origin, card and destinations for display. URLs stay exact; names say My Agent. */
export function paymentOriginText(origin: string): string {
  return isolateBidi(looksLikeUrl(origin) ? origin : renameEngineText(origin));
}

export function paymentCardText(card: string): string {
  return isolateBidi(renameEngineText(card));
}

export function paymentDestinationText(destination: string): string {
  return isolateBidi(looksLikeUrl(destination) ? destination : renameEngineText(destination));
}

/** Explicit confirmation copy that names the exact amount and origin. */
export function paymentApprovalCopy(request: PaymentRequest): { title: string; message: string } {
  const origin = isolateBidi(request.origin);
  const card = isolateBidi(renameEngineText(request.card));
  return {
    title: 'Approve this payment?',
    message:
      `Pay ${request.amount} at ${origin} with ${card}? ` +
      'My Agent will enter the security code for this checkout, then submit it. ' +
      'Do not approve a payment you did not start. ' +
      'My Agent never shows or keeps the code.',
  };
}

export function paymentStatusLabel(status: PaymentRequestStatus['status']): string {
  switch (status) {
    case 'pending':
      return 'Waiting for your code';
    case 'entering':
      return 'My Agent is entering the card details';
    case 'completed':
      return 'The payment was submitted';
    case 'failed':
      return 'The payment did not finish';
    default:
      return 'This request is closed';
  }
}

/** Plain words for each non-pending state. */
export function paymentStatusMessage(
  status: PaymentRequestStatus['status'],
  notEntered = false,
): string {
  switch (status) {
    case 'pending':
      return 'Check the website, amount and card below. Then enter your security code.';
    case 'entering':
      return 'My Agent is entering the card details and submitting the checkout. Do not submit it again.';
    case 'completed':
      return 'The payment was submitted. Check the shop to see if it accepted the payment. Do not submit it again.';
    case 'failed':
      return notEntered
        ? 'The card details were not entered. Check the order before a new attempt.'
        : 'The payment did not finish. Card details or the payment may have reached the shop. Check the order and payment status. Do not repeat this payment.';
    default:
      return notEntered
        ? 'The card details were not entered and this request expired. Check the order before a new attempt.'
        : 'This payment request expired or is no longer open. Check the order before a new request.';
  }
}

/** True when the PC answered 404/405: an older server without these routes. */
export function isPaymentsOlderServer(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 404 || error.status === 405;
}

/** Plain words for a failed payment call. Named 404/409 answers keep their text. */
export function paymentErrorMessage(error: unknown, fallback = PAYMENT_READ_ERROR): string {
  if (error instanceof ApiError) {
    if (error.status === 400) {
      return error.message || 'Check the payment fields.';
    }
    if (error.status === 409) {
      return error.message || PAYMENT_CLOSED_MESSAGE;
    }
    if (error.status === 404 || error.status === 405) {
      const clean = error.message.trim();
      if (!clean || /^not found/i.test(clean)) return PAYMENTS_OLDER_SERVER_MESSAGE;
      return clean;
    }
    return error.message || fallback;
  }
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

/**
 * Finds a payment request id in a link:
 * `/payment-requests/:id`, `/payments/:id`, server URLs and
 * `myagent://payment/:id` (also with `payment-requests` as the host).
 */
export function paymentRequestIdFromLink(raw: string): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  if (/^myagent:\/\//i.test(value)) {
    const rest = value.replace(/^myagent:\/\//i, '').replace(/^\/+/, '');
    const clean = (rest.split(/[?#]/)[0] ?? '').replace(/\/+$/, '');
    const parts = clean.split('/').filter(Boolean);
    if (
      parts.length === 2 &&
      (parts[0] === 'payment' ||
        parts[0] === 'payments' ||
        parts[0] === 'payment-requests') &&
      UUID_PATTERN.test(parts[1] ?? '')
    ) {
      return (parts[1] ?? '').toLowerCase();
    }
    return null;
  }
  let pathname = value;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    if (!/^https?:\/\//i.test(value)) return null;
    try {
      pathname = new URL(value).pathname;
    } catch {
      return null;
    }
  }
  const clean = (pathname.split(/[?#]/)[0] ?? '').replace(/\/+$/, '');
  const match = /^\/?(?:payment-requests|payments|payment)\/([^/]+)$/.exec(clean);
  if (!match) return null;
  let id: string;
  try {
    id = decodeURIComponent(match[1] ?? '');
  } catch {
    return null;
  }
  return UUID_PATTERN.test(id) ? id.toLowerCase() : null;
}
