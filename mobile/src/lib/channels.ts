// Pure logic for TASK-18-CHANNELS: the Channels screen
// (GET/PUT/DELETE /api/channel-settings, reconnect, Telegram pairing and
// WhatsApp linked pairing). Rules mirror ../nod/src/server/channel-settings.ts,
// ../nod/src/providers/chat-sdk/settings.ts and ../nod/src/shared/contracts.ts.

import type {
  ChannelChangeResponse,
  ChannelLinkStatus,
  ChannelProvider,
  ChannelSettings,
  ChannelSetupSummary,
} from '../api/types';
import { ApiError } from '../api/client.ts';
import { renameEngineText } from './engine-name.ts';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';

export const CHANNELS_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const CHANNELS_READ_ERROR = 'Channels could not be loaded. Try again.';
export const CHANNELS_SAVE_ERROR = 'The channel setup could not be saved. Try again.';
export const CHANNELS_REMOVE_ERROR = 'The channel could not be disconnected. Try again.';
export const CHANNELS_RECONNECT_ERROR = 'The channel could not reconnect. Try again.';
export const CHANNELS_PAIRING_ERROR = 'The pairing step could not be started. Try again.';
export const CHANNELS_SUBTITLE_DEFAULT = 'Telegram, WhatsApp and other channels.';
export const CHANNELS_SERVER_MANAGED_MESSAGE =
  'This channel is managed by the server environment. Update it there and restart My Agent.';

const MODES = new Set(['polling', 'webhook', 'linked']);
const CONNECTION_STATES = new Set([
  'connecting',
  'awaiting_scan',
  'connected',
  'disconnected',
  'logged_out',
  'expired',
  'failed',
]);
const WEBHOOK_STATUSES = new Set(['registered', 'manual_setup', 'registration_pending']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TELEGRAM_TOKEN = /^\d+:[A-Za-z0-9_-]+$/;
const TELEGRAM_TOKEN_FIND = /(?<![\w:-])\d+:[\w-]+(?![\w:-])/g;

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalText(value: unknown): string | undefined {
  const clean = text(value);
  return clean ? clean : undefined;
}

/** Plain display name for a provider id. */
export function channelName(provider: string): string {
  if (provider === 'telegram') return 'Telegram';
  if (provider === 'whatsapp') return 'WhatsApp';
  const clean = provider.trim();
  if (!clean) return 'Channel';
  return `${clean.charAt(0).toUpperCase()}${clean.slice(1)}`;
}

/** Reads one channel summary from GET /api/channel-settings or a change answer. */
export function parseChannelSummary(raw: unknown): ChannelSetupSummary | null {
  const value = rec(raw);
  if (!value) return null;
  const provider = text(value.provider);
  if (!provider) return null;
  const summary: ChannelSetupSummary = { provider, enabled: value.enabled === true };
  if (value.managed === true) summary.managed = true;
  const accountName = optionalText(value.accountName);
  if (accountName) summary.accountName = accountName;
  const accountHandle = optionalText(value.accountHandle);
  if (accountHandle) summary.accountHandle = accountHandle;
  const mode = text(value.mode);
  if (MODES.has(mode)) summary.mode = mode as ChannelSetupSummary['mode'];
  const connectionState = text(value.connectionState);
  if (CONNECTION_STATES.has(connectionState)) {
    summary.connectionState = connectionState as ChannelSetupSummary['connectionState'];
  }
  const webhookStatus = text(value.webhookStatus);
  if (WEBHOOK_STATUSES.has(webhookStatus)) {
    summary.webhookStatus = webhookStatus as ChannelSetupSummary['webhookStatus'];
  }
  const webhookUrl = optionalText(value.webhookUrl);
  if (webhookUrl) summary.webhookUrl = webhookUrl;
  const pairedUser = optionalText(value.pairedUser);
  if (pairedUser) summary.pairedUser = pairedUser;
  const pairedUsername = optionalText(value.pairedUsername);
  if (pairedUsername) summary.pairedUsername = pairedUsername;
  const allowedUserId = optionalText(value.allowedUserId);
  if (allowedUserId) summary.allowedUserId = allowedUserId;
  const pairingExpiresAt = optionalText(value.pairingExpiresAt);
  if (pairingExpiresAt) summary.pairingExpiresAt = pairingExpiresAt;
  const error = optionalText(value.error);
  if (error) summary.error = renameEngineText(error);
  return summary;
}

/** Reads GET /api/channel-settings without throwing on partial answers. */
export function parseChannelSettings(raw: unknown): ChannelSettings | null {
  const value = rec(raw);
  if (!value) return null;
  const channels: ChannelSetupSummary[] = [];
  if (Array.isArray(value.channels)) {
    for (const entry of value.channels) {
      const channel = parseChannelSummary(entry);
      if (channel) channels.push(channel);
    }
  }
  return { ready: value.ready === true, channels };
}

/** Reads the WhatsApp link status from GET/POST /api/channel-settings/whatsapp/pairing. */
export function parseChannelLinkStatus(raw: unknown): ChannelLinkStatus | null {
  const value = rec(raw);
  if (!value) return null;
  const state = text(value.state);
  if (!CONNECTION_STATES.has(state)) return null;
  const status: ChannelLinkStatus = { state: state as ChannelLinkStatus['state'] };
  const pairingId = optionalText(value.pairingId);
  if (pairingId) status.pairingId = pairingId;
  const qr = optionalText(value.qr);
  if (qr) status.qr = qr;
  const expiresAt = optionalText(value.expiresAt);
  if (expiresAt) status.expiresAt = expiresAt;
  if (value.rescan === true) status.rescan = true;
  const linkedAt = optionalText(value.linkedAt);
  if (linkedAt) status.linkedAt = linkedAt;
  const accountHandle = optionalText(value.accountHandle);
  if (accountHandle) status.accountHandle = accountHandle;
  const accountName = optionalText(value.accountName);
  if (accountName) status.accountName = accountName;
  const error = optionalText(value.error);
  if (error) status.error = renameEngineText(error);
  return status;
}

/** Reads a channel change answer ({ ok, channel, pairingUrl? }). */
export function parseChannelChange(raw: unknown): ChannelChangeResponse | null {
  const value = rec(raw);
  if (!value) return null;
  const channel = parseChannelSummary(value.channel);
  if (!channel) return null;
  const pairingUrl = optionalText(value.pairingUrl);
  return {
    ok: value.ok === true,
    channel,
    ...(pairingUrl && /^https:\/\//i.test(pairingUrl) ? { pairingUrl } : {}),
  };
}

/** Plain status label for one channel card. */
export function channelStatusLabel(
  channel: ChannelSetupSummary,
  now: number = Date.now(),
): 'Connected' | 'Pairing' | 'Needs reconnect' | 'Off' | 'Managed by server' {
  if (channel.managed) return 'Managed by server';
  if (!channel.enabled) return 'Off';
  if (channel.provider === 'telegram') {
    if (channel.webhookStatus === 'registration_pending') return 'Pairing';
    if (!channel.allowedUserId) {
      const expires = channel.pairingExpiresAt ? Date.parse(channel.pairingExpiresAt) : NaN;
      return Number.isFinite(expires) && expires <= now ? 'Needs reconnect' : 'Pairing';
    }
    if (channel.mode === 'webhook' && channel.webhookStatus && channel.webhookStatus !== 'registered') {
      return 'Needs reconnect';
    }
    return 'Connected';
  }
  if (channel.provider === 'whatsapp') {
    if (channel.mode === 'linked' || channel.connectionState) {
      const state = channel.connectionState;
      if (state === 'connected') return 'Connected';
      if (!state || state === 'connecting' || state === 'awaiting_scan') return 'Pairing';
      return 'Needs reconnect';
    }
    if (channel.mode === 'webhook') {
      return channel.webhookStatus === 'registration_pending' ? 'Pairing' : 'Connected';
    }
    return 'Pairing';
  }
  if (channel.connectionState === 'connected') return 'Connected';
  if (
    channel.connectionState === 'connecting' ||
    channel.connectionState === 'awaiting_scan'
  ) {
    return 'Pairing';
  }
  if (channel.connectionState) return 'Needs reconnect';
  return 'Connected';
}

function subtitleWord(channel: ChannelSetupSummary | undefined): string {
  if (!channel) return 'off';
  if (channel.managed) return 'managed by server';
  switch (channelStatusLabel(channel)) {
    case 'Connected':
      return 'connected';
    case 'Pairing':
      return 'pairing';
    case 'Needs reconnect':
      return 'needs reconnect';
    default:
      return 'off';
  }
}

/** Live line under the Channels entry in Settings. */
export function channelSubtitle(settings: ChannelSettings | null): string {
  if (!settings) return CHANNELS_SUBTITLE_DEFAULT;
  const parts = [
    `Telegram ${subtitleWord(settings.channels.find((item) => item.provider === 'telegram'))}`,
    `WhatsApp ${subtitleWord(settings.channels.find((item) => item.provider === 'whatsapp'))}`,
  ];
  for (const channel of settings.channels) {
    if (channel.provider === 'telegram' || channel.provider === 'whatsapp') continue;
    parts.push(`${channelName(channel.provider)} ${subtitleWord(channel)}`);
  }
  return parts.join(' · ');
}

/** Plain line for a WhatsApp link state. */
export function channelLinkStateLabel(state: ChannelLinkStatus['state']): string {
  switch (state) {
    case 'connected':
      return 'Connected';
    case 'awaiting_scan':
      return 'Waiting for scan';
    case 'connecting':
      return 'Connecting';
    case 'disconnected':
      return 'Disconnected';
    case 'logged_out':
      return 'Signed out';
    case 'expired':
      return 'Expired';
    case 'failed':
      return 'Failed';
    default:
      return 'Unknown';
  }
}

/** True when the PC answered 404/405: an older server without these routes. */
export function isChannelsOlderServer(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 404 || error.status === 405;
}

/** Plain words for a failed channel call. */
export function channelErrorMessage(error: unknown, fallback = CHANNELS_READ_ERROR): string {
  if (error instanceof ApiError) {
    if (error.status === 404 || error.status === 405) {
      const clean = error.message.trim();
      if (!clean || /^not found/i.test(clean)) return CHANNELS_OLDER_SERVER_MESSAGE;
      return clean;
    }
    if (error.status === 409) {
      return error.message || CHANNELS_SERVER_MANAGED_MESSAGE;
    }
    return error.message || fallback;
  }
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

/** True when the text is a UUID (pairingId for WhatsApp restart and cancel). */
export function isChannelPairingId(value: string | undefined | null): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value.trim());
}

/** Extracts the pairing code from a Telegram or WhatsApp pairing URL. */
export function pairingCodeFromUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const code =
    url.hostname === 't.me'
      ? url.searchParams.get('start')
      : url.hostname === 'wa.me'
        ? url.searchParams.get('text')
        : null;
  if (!code || !/^[A-Za-z0-9_-]{8,256}$/.test(code)) return null;
  return code;
}

/** Checks an optional public HTTPS webhook URL for the channel path. */
export function validateWebhookUrl(
  raw: string | undefined,
  provider: ChannelProvider,
): { ok: true; value?: string } | { ok: false; error: string } {
  const clean = raw?.trim() ?? '';
  if (!clean) return { ok: true };
  let url: URL;
  try {
    url = new URL(clean);
  } catch {
    return { ok: false, error: 'Enter a full HTTPS webhook address.' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const expected =
    url.pathname === `/api/webhooks/${provider}` ||
    new RegExp(`^/api/webhooks/${provider}/[A-Za-z0-9_-]{32,256}$`).test(url.pathname);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /^[\d.]+$/.test(host) ||
    /:/.test(host) ||
    !host.includes('.') ||
    /(^|\.)(localhost|local|internal|test|invalid)$/.test(host) ||
    !expected
  ) {
    return {
      ok: false,
      error: `Use a public HTTPS address that ends in /api/webhooks/${provider}.`,
    };
  }
  return { ok: true, value: url.href };
}

/** PUT /api/channel-settings/telegram body. */
export function telegramConnectBody(input: {
  botToken: string;
  webhookUrl?: string;
}): { ok: true; body: { botToken: string; webhookUrl?: string } } | { ok: false; error: string } {
  const raw = input.botToken.trim();
  const matches = raw.match(TELEGRAM_TOKEN_FIND) ?? [];
  const token = matches.length === 1 ? (matches[0] ?? '') : '';
  if (!token || !TELEGRAM_TOKEN.test(token) || token.length > 512) {
    return { ok: false, error: 'Paste the bot token from BotFather.' };
  }
  const webhook = validateWebhookUrl(input.webhookUrl, 'telegram');
  if (!webhook.ok) return webhook;
  return {
    ok: true,
    body: { botToken: token, ...(webhook.value ? { webhookUrl: webhook.value } : {}) },
  };
}

/** PUT /api/channel-settings/whatsapp body for the linked (QR) mode. */
export function whatsappLinkedBody(
  policyConfirmed: boolean,
): { ok: true; body: { mode: 'linked'; policyConfirmed: true } } | { ok: false; error: string } {
  if (!policyConfirmed) {
    return { ok: false, error: 'Confirm that you accept the WhatsApp linking policy first.' };
  }
  return { ok: true, body: { mode: 'linked', policyConfirmed: true } };
}

export interface WhatsappCloudDraft {
  accessToken: string;
  appSecret: string;
  phoneNumberId: string;
  allowedNumber: string;
  verifyToken: string;
  webhookUrl?: string;
  policyConfirmed: boolean;
}

export interface WhatsappCloudBody {
  accessToken: string;
  appSecret: string;
  phoneNumberId: string;
  allowedNumber: string;
  verifyToken: string;
  webhookUrl?: string;
  policyConfirmed: true;
}

/** PUT /api/channel-settings/whatsapp body for the Meta Cloud API mode. */
export function whatsappCloudBody(
  draft: WhatsappCloudDraft,
): { ok: true; body: WhatsappCloudBody } | { ok: false; error: string } {
  if (!draft.policyConfirmed) {
    return { ok: false, error: 'Confirm that your use is allowed under the WhatsApp terms first.' };
  }
  const accessToken = draft.accessToken.trim();
  if (accessToken.length < 10 || accessToken.length > 4096) {
    return { ok: false, error: 'Paste the business access token from Meta.' };
  }
  const appSecret = draft.appSecret.trim();
  if (!/^[a-fA-F0-9]{32}$/.test(appSecret)) {
    return { ok: false, error: 'Enter the 32-character Meta app secret.' };
  }
  const phoneNumberId = draft.phoneNumberId.trim();
  if (!/^\d{1,30}$/.test(phoneNumberId)) {
    return { ok: false, error: 'Enter the business phone number ID from Meta.' };
  }
  const allowedNumber = draft.allowedNumber.trim();
  if (!/^\d{7,15}$/.test(allowedNumber)) {
    return { ok: false, error: 'Enter your WhatsApp number as 7 to 15 digits without +.' };
  }
  const verifyToken = draft.verifyToken.trim();
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(verifyToken)) {
    return { ok: false, error: 'Choose a verification token of 16 to 256 letters, digits, _ or -.' };
  }
  const webhook = validateWebhookUrl(draft.webhookUrl, 'whatsapp');
  if (!webhook.ok) return webhook;
  return {
    ok: true,
    body: {
      accessToken,
      appSecret,
      phoneNumberId,
      allowedNumber,
      verifyToken,
      ...(webhook.value ? { webhookUrl: webhook.value } : {}),
      policyConfirmed: true,
    },
  };
}
