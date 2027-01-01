// Share to My Agent (Phone 1.9.0, FEATURES.md #1).
// Pure logic for an incoming Android share, the offline queue and the thin
// native bridge. Nothing here sends a message on its own: a share goes out
// only after an explicit tap (canSendShare requires confirmedByTap).

import { uuidv4 } from './ids.ts';

export const SHARE_FILES_LIMIT = 20;
export const SHARE_MAX_FILE_BYTES = 90 * 1024 * 1024;
export const SHARE_TEXT_LIMIT = 100_000;
export const OFFLINE_SHARES_LIMIT = 20;
export const PENDING_SHARES_KEY = 'myagent.pendingShares.v1';
export const SHARE_RECEIVED_EVENT = 'MyAgentShareReceived';

export interface SharedFileItem {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface IncomingSharePayload {
  id: string;
  subject?: string;
  text?: string;
  files: SharedFileItem[];
  skippedCount?: number;
  receivedAt: string;
}

export interface QueuedShareItem {
  id: string;
  targetBotId: string | null;
  targetName: string;
  note: string;
  text: string;
  files: SharedFileItem[];
  createdAt: string;
  status: 'waiting' | 'failed';
  error?: string;
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length > SHARE_TEXT_LIMIT) return trimmed.slice(0, SHARE_TEXT_LIMIT);
  return trimmed;
}

function normalizeFile(raw: unknown): SharedFileItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const uri = typeof data.uri === 'string' ? data.uri.trim() : '';
  if (!uri) return null;
  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'File';
  const mimeType =
    typeof data.mimeType === 'string' && data.mimeType.trim()
      ? data.mimeType.trim()
      : 'application/octet-stream';
  const size =
    typeof data.size === 'number' && Number.isFinite(data.size) && data.size >= 0
      ? Math.floor(data.size)
      : 0;
  return { uri, name, mimeType, size };
}

/**
 * Turns a raw native share payload into a clean one. Text and subject are
 * trimmed and capped, files are filtered and capped at 20 (extra valid files
 * are counted in skippedCount), and an empty share returns null.
 */
export function normalizeIncomingShare(raw: unknown): IncomingSharePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const subject = cleanText(data.subject);
  const text = cleanText(data.text);
  const rawFiles = Array.isArray(data.files) ? data.files : [];
  const files: SharedFileItem[] = [];
  let extraSkipped = 0;
  for (const entry of rawFiles) {
    const file = normalizeFile(entry);
    if (!file) continue;
    if (files.length >= SHARE_FILES_LIMIT) {
      extraSkipped += 1;
      continue;
    }
    files.push(file);
  }
  if (!text && files.length === 0) return null;
  const givenId = typeof data.id === 'string' ? data.id.trim() : '';
  const givenReceivedAt = typeof data.receivedAt === 'string' ? data.receivedAt.trim() : '';
  const rawSkipped =
    typeof data.skippedCount === 'number' && Number.isFinite(data.skippedCount) && data.skippedCount > 0
      ? Math.floor(data.skippedCount)
      : 0;
  const skippedCount = rawSkipped + extraSkipped;
  const payload: IncomingSharePayload = {
    id: givenId || uuidv4(),
    files,
    receivedAt: givenReceivedAt || new Date().toISOString(),
  };
  if (subject) payload.subject = subject;
  if (text) payload.text = text;
  if (skippedCount > 0) payload.skippedCount = skippedCount;
  return payload;
}

/**
 * Combines the owner's optional note with the shared subject and text. A
 * subject that already appears inside the text is not repeated.
 */
export function composeShareMessage(input: {
  text?: string | null;
  subject?: string | null;
  note?: string | null;
}): string {
  const note = cleanText(input?.note);
  const subject = cleanText(input?.subject);
  const text = cleanText(input?.text);
  let body = text;
  if (subject && !(text && text.toLowerCase().includes(subject.toLowerCase()))) {
    body = body ? `${subject}\n\n${body}` : subject;
  }
  const parts = [note, body].filter((part) => part.length > 0);
  return parts.join('\n\n');
}

export interface CanSendShareInput {
  text?: string | null;
  subject?: string | null;
  note?: string | null;
  files?: SharedFileItem[];
  confirmedByTap?: boolean;
}

/**
 * True only with an explicit tap and some content to send. Without
 * confirmedByTap === true nothing is allowed to go out.
 */
export function canSendShare(input: CanSendShareInput | null | undefined): boolean {
  if (!input || input.confirmedByTap !== true) return false;
  const hasText = Boolean(cleanText(input.text) || cleanText(input.subject) || cleanText(input.note));
  const hasFiles = Array.isArray(input.files) && input.files.length > 0;
  return hasText || hasFiles;
}

/** Adds a share to the offline queue, replacing the same id, capped at 20 items. */
export function enqueueOfflineShare(
  list: readonly QueuedShareItem[],
  item: QueuedShareItem,
): QueuedShareItem[] {
  const rest = (Array.isArray(list) ? list : []).filter((entry) => entry.id !== item.id);
  const next = [...rest, item];
  return next.length > OFFLINE_SHARES_LIMIT ? next.slice(next.length - OFFLINE_SHARES_LIMIT) : next;
}

export function removeOfflineShare(list: readonly QueuedShareItem[], id: string): QueuedShareItem[] {
  return (Array.isArray(list) ? list : []).filter((entry) => entry.id !== id);
}

/** Builds a queue entry from an incoming share. The note is already in text. */
export function queuedShareFromIncoming(
  share: IncomingSharePayload,
  options: {
    targetBotId: string | null;
    targetName: string;
    note?: string;
    status?: 'waiting' | 'failed';
    error?: string;
    createdAt?: string;
  },
): QueuedShareItem {
  const note = (options.note ?? '').trim();
  const item: QueuedShareItem = {
    id: share.id,
    targetBotId: options.targetBotId ?? null,
    targetName: options.targetName || 'My Agent',
    note,
    text: composeShareMessage({ text: share.text, subject: share.subject, note }),
    files: share.files.map((file) => ({ ...file })),
    createdAt: options.createdAt ?? new Date().toISOString(),
    status: options.status === 'failed' ? 'failed' : 'waiting',
  };
  if (options.error) item.error = options.error;
  return item;
}

/** Reads the saved queue defensively; a broken entry is dropped, never thrown. */
export function parseQueuedShares(raw: string | null | undefined): QueuedShareItem[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const items: QueuedShareItem[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const data = entry as Record<string, unknown>;
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    if (!id) continue;
    const targetBotId = typeof data.targetBotId === 'string' && data.targetBotId.trim() ? data.targetBotId.trim() : null;
    const targetName = typeof data.targetName === 'string' && data.targetName.trim() ? data.targetName.trim() : 'My Agent';
    const note = typeof data.note === 'string' ? data.note : '';
    const text = typeof data.text === 'string' ? data.text : '';
    const files = Array.isArray(data.files)
      ? data.files.map(normalizeFile).filter((file): file is SharedFileItem => file !== null)
      : [];
    const createdAt = typeof data.createdAt === 'string' ? data.createdAt : new Date().toISOString();
    const status = data.status === 'failed' ? 'failed' : 'waiting';
    const item: QueuedShareItem = {
      id,
      targetBotId,
      targetName,
      note: cleanText(note),
      text: cleanText(text),
      files,
      createdAt,
      status,
    };
    if (typeof data.error === 'string' && data.error.trim()) item.error = data.error.trim();
    if (items.length < OFFLINE_SHARES_LIMIT) items.push(item);
  }
  return items;
}

/** Turns a shared file into the upload file shape api.uploadFile expects. */
export function sharedFileUpload(file: SharedFileItem): { uri: string; name: string; type: string } {
  return {
    uri: file.uri,
    name: file.name || 'file',
    type: file.mimeType || 'application/octet-stream',
  };
}

// --- In-memory active share slot -------------------------------------------

let activeShare: IncomingSharePayload | null = null;

export function getActiveShare(): IncomingSharePayload | null {
  return activeShare;
}

export function setActiveShare(payload: IncomingSharePayload | null): void {
  activeShare = payload;
}

// --- Persistence (SecureStore) ---------------------------------------------

interface SecureStoreLike {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
}

function secureStore(): SecureStoreLike | null {
  try {
    const module = require('expo-secure-store') as Partial<SecureStoreLike>;
    if (module && typeof module.getItemAsync === 'function' && typeof module.setItemAsync === 'function') {
      return module as SecureStoreLike;
    }
    return null;
  } catch {
    return null;
  }
}

export async function loadOfflineShares(): Promise<QueuedShareItem[]> {
  const store = secureStore();
  if (!store) return [];
  try {
    return parseQueuedShares(await store.getItemAsync(PENDING_SHARES_KEY));
  } catch {
    return [];
  }
}

export async function saveOfflineShares(items: readonly QueuedShareItem[]): Promise<void> {
  const store = secureStore();
  if (!store) return;
  const trimmed = items.slice(0, OFFLINE_SHARES_LIMIT);
  try {
    await store.setItemAsync(PENDING_SHARES_KEY, JSON.stringify(trimmed));
  } catch {
    // Best effort: the in-memory list still shows the saved share.
  }
}

// --- Native bridge ---------------------------------------------------------

interface ShareIntentNative {
  consumePendingShare?: () => Promise<unknown>;
  clearSharedFiles?: (uris: string[]) => Promise<unknown>;
}

function shareNative(): ShareIntentNative | null {
  try {
    const reactNative = require('react-native') as {
      NativeModules?: { ShareIntent?: ShareIntentNative };
    };
    return reactNative?.NativeModules?.ShareIntent ?? null;
  } catch {
    return null;
  }
}

export async function consumePendingShare(): Promise<IncomingSharePayload | null> {
  const native = shareNative();
  if (!native || typeof native.consumePendingShare !== 'function') return null;
  try {
    return normalizeIncomingShare(await native.consumePendingShare());
  } catch {
    return null;
  }
}

export async function clearSharedFiles(uris: readonly string[]): Promise<void> {
  const native = shareNative();
  if (!native || typeof native.clearSharedFiles !== 'function') return;
  const list = Array.from(new Set(uris.filter((uri) => typeof uri === 'string' && uri.trim())));
  if (list.length === 0) return;
  try {
    await native.clearSharedFiles(list);
  } catch {
    // Best effort cleanup.
  }
}

/** Listens for a new share while the app is open; returns an unsubscribe function. */
export function subscribeShareEvents(listener: (payload: IncomingSharePayload) => void): () => void {
  try {
    const reactNative = require('react-native') as {
      DeviceEventEmitter?: {
        addListener?: (event: string, handler: () => void) => { remove: () => void };
      };
    };
    const emitter = reactNative?.DeviceEventEmitter;
    if (!emitter || typeof emitter.addListener !== 'function') return () => undefined;
    let active = true;
    const subscription = emitter.addListener(SHARE_RECEIVED_EVENT, () => {
      void consumePendingShare().then((payload) => {
        if (active && payload) listener(payload);
      });
    });
    return () => {
      active = false;
      try {
        subscription.remove();
      } catch {
        // Best effort.
      }
    };
  } catch {
    return () => undefined;
  }
}
