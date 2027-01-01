// Pure rules of the Library page (TASK-18A 3): "Changed today", the "New"
// mark until opened, pinned entries, and how a row shows its preview.

import type { ArtifactEntry } from '../api/types.ts';
import { localDateKey } from './reminders-plan.ts';
import { formatRelative } from './format.ts';
import { filePreviewKind } from './files.ts';

export interface LibraryPrefs {
  /** Entry ids pinned by the owner, kept on the phone. */
  pinned: string[];
  /** Entry ids the owner opened: they lose their "New" mark. */
  opened: string[];
}

export const EMPTY_PREFS: LibraryPrefs = { pinned: [], opened: [] };

function createdTime(entry: ArtifactEntry): number {
  const value = Date.parse(entry.createdAt);
  return Number.isFinite(value) ? value : -Infinity;
}

/** Entries made today on the phone's own clock, newest first. */
export function changedToday(entries: readonly ArtifactEntry[], now: Date): ArtifactEntry[] {
  const todayKey = localDateKey(now);
  return entries
    .filter((entry) => {
      const at = new Date(entry.createdAt);
      return !Number.isNaN(at.getTime()) && localDateKey(at) === todayKey;
    })
    .sort((a, b) => createdTime(b) - createdTime(a));
}

export function isNewEntry(entry: ArtifactEntry, opened: readonly string[]): boolean {
  return !opened.includes(entry.id);
}

export type PreviewKind = 'image' | 'doc' | 'other';

export function previewKind(entry: ArtifactEntry): PreviewKind {
  const mime = (entry.artifact.mimeType || '').toLowerCase();
  const name = (entry.artifact.name || '').toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(name)) return 'image';
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/pdf' ||
    entry.type === 'docs' ||
    entry.type === 'data' ||
    /\.(md|txt|csv|json|pdf)$/.test(name)
  ) {
    return 'doc';
  }
  return 'other';
}

/**
 * True only for plain UTF-8 text, Markdown, CSV/TSV, JSON and code files.
 * Binary documents (PDF, DOCX, XLSX, PPTX, ODT, ODS, ODP, DOC, XLS, PPT)
 * never pass, so a card never reads raw %PDF or PK bytes as text.
 */
export function canReadTextSnippet(entry: ArtifactEntry): boolean {
  const artifact = entry.artifact;
  if (!artifact) return false;
  const mime = (artifact.mimeType || '').toLowerCase().split(';')[0]?.trim() ?? '';
  const name = (artifact.name || '').toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  const binaryExtensions = new Set([
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pps', 'ppsx', 'odt', 'ods', 'odp', 'rtf', 'key',
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'mp3', 'm4a', 'wav', 'ogg', 'mp4', 'webm', 'mov',
    'mkv', 'zip', 'gz',
  ]);
  if (binaryExtensions.has(ext)) return false;
  if (
    mime === 'application/pdf' ||
    mime.startsWith('image/') ||
    mime.startsWith('audio/') ||
    mime.startsWith('video/') ||
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    mime.includes('powerpoint') ||
    mime.includes('presentation') ||
    mime === 'application/msword' ||
    mime === 'application/rtf' ||
    mime === 'text/rtf' ||
    mime.includes('openxmlformats') ||
    mime.includes('opendocument')
  ) {
    return false;
  }
  const kind = filePreviewKind(artifact.mimeType, artifact.name);
  return kind === 'text' || kind === 'table' || kind === 'code';
}

/** Splits entries into pinned (in the pinned order) and the rest (their own order). */
export function splitPinned(
  entries: readonly ArtifactEntry[],
  pinned: readonly string[],
): { pinned: ArtifactEntry[]; rest: ArtifactEntry[] } {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const pinnedList: ArtifactEntry[] = [];
  const used = new Set<string>();
  for (const id of pinned) {
    const entry = byId.get(id);
    if (!entry || used.has(id)) continue;
    used.add(id);
    pinnedList.push(entry);
  }
  const rest = entries.filter((entry) => !used.has(entry.id));
  return { pinned: pinnedList, rest };
}

export function togglePin(pinned: readonly string[], id: string): string[] {
  return pinned.includes(id) ? pinned.filter((entry) => entry !== id) : [...pinned, id];
}

export function markOpened(opened: readonly string[], id: string): string[] {
  return opened.includes(id) ? [...opened] : [...opened, id];
}

/** "Just now", "2 min ago", "1 h ago", as on the Library cards (TASK-18B 11). */
export function libraryTime(createdAt: string, now = Date.now()): string {
  return formatRelative(createdAt, now);
}

/** True while the Library list is unfiltered: All, no type filter, no search. */
export function libraryUnfiltered(input: { segment: string; type: string; query: string }): boolean {
  return input.segment === 'all' && !input.type && !input.query.trim();
}

/**
 * Drops the entries that already stand in "Changed today" while the list is
 * unfiltered; with a filter or search they stay in the list (TASK-18B 10).
 */
export function withoutChanged<T extends { id: string }>(
  entries: readonly T[],
  changedIds: readonly string[],
  unfiltered: boolean,
): T[] {
  if (!unfiltered) return [...entries];
  const hide = new Set(changedIds);
  return entries.filter((entry) => !hide.has(entry.id));
}

/** First lines of a text document, used under the preview card. */
export function previewLines(text: string, maxLines = 3, maxChars = 180): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, '').trim())
    .filter(Boolean);
  const picked = lines.slice(0, Math.max(1, maxLines));
  const joined = picked.join('\n');
  if (joined.length <= maxChars) return picked;
  return [joined.slice(0, maxChars - 1).trimEnd() + '…'];
}
