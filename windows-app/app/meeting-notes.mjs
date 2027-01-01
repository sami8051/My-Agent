// TASK-3B: Meeting notes on Windows and two community fixes.
// Pure helpers (no Electron imports) for the My Agent main process:
// - extractMeetingSummaryAndTodos: concise summary bullets and action items
//   from an English or Persian transcript. Persian half-spaces (U+200C) stay.
// - finalizeMeetingAudioCleanup: delete the temporary audio file and confirm.
// - loadMeetingNotes / saveMeetingNotes: atomic store in meeting-notes.json,
//   capped at MAX_MEETING_NOTES, never stores audio bytes or audio paths.
// - shouldSwitchToBackupModel: rate and quota errors that move to the backup model.
// - resolveDownloadFilename: keep the real browser download name and extension.
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const MEETING_NOTICE_TEXT =
  'Before recording, let everyone in the meeting know you are taking notes. The audio is deleted right after the notes are made.';
export const MAX_MEETING_NOTES = 100;
export const MEETING_NOTES_FORMAT = 'myagent-meeting-notes-v1';
export const MAX_TRANSCRIPT_LENGTH = 120_000;
export const MAX_TITLE_LENGTH = 120;

const MAX_SUMMARY_BULLETS = 6;
const MAX_TODO_ITEMS = 12;
const MAX_BULLET_LENGTH = 180;

const BULLET_PREFIX = /^(?:[-*•‣◦▪–—]+|\d{1,2}[.)])\s*/u;
const ACTION_PREFIX_EN =
  /^(?:todo|to-?do|action(?:\s+items?)?|task|next\s+step|follow[\s-]?up)\s*[:：\-–—]\s*/i;
const ACTION_PREFIX_FA = /^(?:کار|کارها|اقدام|انجام|پیگیری|وظیفه)\s*[:：\-–—]\s*/u;
const ACTION_WORDS_EN =
  /\b(?:todo|to-?do|action item|action required|follow[\s-]?up|must|need to|needs to|should|have to|has to)\b/i;
const ACTION_WORDS_FA = /(?:^|[^\p{L}\u200c])(?:باید|پیگیری|انجام|کار)(?=$|[^\p{L}\u200c])/u;
const PERSIAN_LETTER = /[\u0600-\u06FF]/u;
const LATIN_LETTER = /[A-Za-z]/;

const MIME_EXTENSIONS = new Map([
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xlsx',
  ],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['text/csv', '.csv'],
  ['application/csv', '.csv'],
  ['application/zip', '.zip'],
  ['application/x-zip-compressed', '.zip'],
  ['video/mp4', '.mp4'],
  ['text/plain', '.txt'],
]);

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanSpaces(value) {
  // Keep U+200C (Persian half-space) exactly as it is.
  return String(value ?? '')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .trim();
}

function trimBullet(value) {
  const text = cleanSpaces(value);
  const characters = Array.from(text);
  if (characters.length <= MAX_BULLET_LENGTH) return text;
  const cut = characters.slice(0, MAX_BULLET_LENGTH - 1).join('').trimEnd();
  return `${cut}…`;
}

function uniquePush(list, seen, value) {
  const text = trimBullet(value);
  if (!text) return;
  const key = text.toLocaleLowerCase().replace(/[.!?؟…:;،,]+$/u, '');
  if (!key || seen.has(key)) return;
  seen.add(key);
  list.push(text);
}

/**
 * Split a transcript into lines and sentences, and pull out summary bullets
 * and action items. English markers: todo:, Action:, to-do, follow up, must,
 * need to, should. Persian markers: کار:, انجام, پیگیری, باید. Bullet lists are
 * summary bullets unless they carry an action marker. U+200C is preserved.
 * @param {unknown} transcript
 * @param {unknown} [title]
 * @returns {{ summary: string[], todos: string[], wordCount: number, language: 'en' | 'fa' | 'other' }}
 */
export function extractMeetingSummaryAndTodos(transcript, title) {
  const text = typeof transcript === 'string' ? transcript : '';
  const words = text.match(/[\p{L}\p{N}\u200c]+/gu) ?? [];
  const persianCount = (text.match(/[\u0600-\u06FF]/gu) ?? []).length;
  const latinCount = (text.match(/[A-Za-z]/g) ?? []).length;
  const language =
    persianCount > 0 && persianCount * 2 >= latinCount
      ? 'fa'
      : latinCount > 0
        ? 'en'
        : persianCount > 0
          ? 'fa'
          : 'other';

  const summary = [];
  const todos = [];
  const seenSummary = new Set();
  const seenTodos = new Set();
  const lines = text.slice(0, MAX_TRANSCRIPT_LENGTH).split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const isBullet = BULLET_PREFIX.test(trimmed);
    const line = isBullet ? trimmed.replace(BULLET_PREFIX, '').trim() : trimmed;
    if (!line) continue;
    const pieces = isBullet ? [line] : line.split(/(?<=[.!?؟…])\s+/u).filter(Boolean);

    for (const rawPiece of pieces) {
      const piece = cleanSpaces(rawPiece);
      if (!piece || Array.from(piece).length < 2) continue;
      let todoText = '';
      if (ACTION_PREFIX_EN.test(piece)) {
        todoText = piece.replace(ACTION_PREFIX_EN, '').trim();
      } else if (ACTION_PREFIX_FA.test(piece)) {
        todoText = piece.replace(ACTION_PREFIX_FA, '').trim();
      } else if (ACTION_WORDS_EN.test(piece) || ACTION_WORDS_FA.test(piece)) {
        todoText = piece;
      }
      if (todoText) {
        if (Array.from(todoText).length >= 2) uniquePush(todos, seenTodos, todoText);
        continue;
      }
      const key = piece.toLocaleLowerCase().replace(/[.!?؟…:;،,]+$/u, '');
      if (key) uniquePush(summary, seenSummary, piece);
    }
  }

  if (todos.length > MAX_TODO_ITEMS) todos.length = MAX_TODO_ITEMS;
  if (summary.length > MAX_SUMMARY_BULLETS) summary.length = MAX_SUMMARY_BULLETS;

  const cleanTitle = cleanSpaces(title);
  if (!summary.length) {
    if (todos.length) {
      for (const item of todos.slice(0, MAX_SUMMARY_BULLETS)) {
        uniquePush(summary, seenSummary, item);
      }
    } else if (cleanTitle) {
      summary.push(trimBullet(cleanTitle));
    }
  }

  return { summary, todos, wordCount: words.length, language };
}

/**
 * Delete the temporary meeting audio file and confirm that it is gone.
 * A missing file is already clean, so it counts as deleted. When baseDir is
 * given, only a regular file strictly inside it is deleted.
 * @param {unknown} audioFilePath
 * @param {unknown} [baseDir]
 * @returns {Promise<{ deleted: boolean, reason?: string, message?: string }>}
 */
export async function finalizeMeetingAudioCleanup(audioFilePath, baseDir) {
  if (typeof audioFilePath !== 'string' || !audioFilePath.trim()) {
    return { deleted: false, message: 'Choose the temporary audio file to delete.' };
  }
  const path = audioFilePath.trim();
  if (baseDir !== undefined) {
    if (typeof baseDir !== 'string' || !baseDir.trim()) {
      return {
        deleted: false,
        reason: 'outside_base_dir',
        message: 'The temporary audio file is not in the meeting audio folder.',
      };
    }
    const base = resolve(baseDir.trim());
    const target = resolve(path);
    const rel = relative(base, target);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      return {
        deleted: false,
        reason: 'outside_base_dir',
        message: 'The temporary audio file is not in the meeting audio folder.',
      };
    }
  }
  const info = await lstat(path).catch((error) => {
    if (error && error.code === 'ENOENT') return null;
    return undefined;
  });
  if (info === null && baseDir === undefined) {
    try {
      await rm(path, { force: true });
    } catch {
      // A file that cannot be removed is checked just below.
    }
    const exists = await stat(path).then(
      () => true,
      () => false,
    );
    if (exists) return { deleted: false, message: 'The temporary audio file is still there.' };
    return { deleted: true };
  }
  if (info === null) return { deleted: true };
  if (!info || info.isSymbolicLink() || !info.isFile()) {
    return {
      deleted: false,
      reason: 'not_regular_file',
      message: 'Only a regular meeting audio file can be deleted.',
    };
  }
  try {
    await rm(path, { force: true });
  } catch {
    // A file that cannot be removed is checked just below.
  }
  const exists = await stat(path).then(
    () => true,
    () => false,
  );
  if (exists) return { deleted: false, message: 'The temporary audio file is still there.' };
  return { deleted: true };
}

/**
 * Delete every temporary audio file in a folder and confirm they are gone.
 * @param {unknown} directory
 * @returns {Promise<{ deleted: number }>}
 */
export async function cleanupMeetingAudioDirectory(directory) {
  if (typeof directory !== 'string' || !directory.trim()) return { deleted: 0 };
  const base = directory.trim();
  const names = await readdir(base).catch(() => []);
  let deleted = 0;
  for (const name of names) {
    const path = join(base, name);
    const info = await lstat(path).catch(() => undefined);
    if (!info || !info.isFile() || info.isSymbolicLink()) continue;
    const result = await finalizeMeetingAudioCleanup(path, base);
    if (result.deleted) deleted += 1;
  }
  return { deleted };
}

function cleanStringList(value, limit) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = cleanSpaces(item);
    if (!text) continue;
    out.push(Array.from(text).length > MAX_BULLET_LENGTH ? trimBullet(text) : text);
    if (out.length >= limit) break;
  }
  return out;
}

function cleanLanguage(value, text) {
  if (value === 'en' || value === 'fa' || value === 'other') return value;
  const persian = PERSIAN_LETTER.test(text);
  const latin = LATIN_LETTER.test(text);
  if (persian && !latin) return 'fa';
  if (latin && !persian) return 'en';
  return persian ? 'fa' : 'other';
}

/**
 * Keep only the safe meeting note fields. Audio bytes, audio paths and any
 * other unknown field are dropped here, before saving or returning.
 */
function normalizeNote(value) {
  if (!isPlain(value)) return null;
  const text = typeof value.transcript === 'string' ? value.transcript.slice(0, MAX_TRANSCRIPT_LENGTH) : '';
  const createdAt =
    typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt))
      ? new Date(Date.parse(value.createdAt)).toISOString()
      : null;
  const title = cleanSpaces(value.title).slice(0, MAX_TITLE_LENGTH);
  const summary = cleanStringList(value.summary, MAX_SUMMARY_BULLETS);
  const todos = cleanStringList(value.todos, MAX_TODO_ITEMS);
  const wordCountSource = Number(value.wordCount);
  const wordCount = Number.isFinite(wordCountSource)
    ? Math.max(0, Math.min(1_000_000, Math.trunc(wordCountSource)))
    : (text.match(/[\p{L}\p{N}\u200c]+/gu) ?? []).length;
  if (!title && !text && !summary.length && !todos.length) return null;
  return {
    id: typeof value.id === 'string' && value.id.trim() ? value.id.trim().slice(0, 80) : randomUUID(),
    title: title || 'Meeting notes',
    createdAt: createdAt ?? new Date().toISOString(),
    language: cleanLanguage(value.language, text),
    wordCount,
    summary,
    todos,
    transcript: text,
  };
}

/**
 * Build one meeting note from a title and a transcript.
 * @param {{ title?: unknown, transcript?: unknown }} input
 * @param {Date} [now]
 */
export function buildMeetingNote(input, now = new Date()) {
  const value = isPlain(input) ? input : {};
  const transcript = typeof value.transcript === 'string' ? value.transcript : '';
  const title = cleanSpaces(value.title).slice(0, MAX_TITLE_LENGTH);
  const when = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const analysis = extractMeetingSummaryAndTodos(transcript, title);
  return {
    id: randomUUID(),
    title: title || `Meeting ${when.toISOString().slice(0, 10)}`,
    createdAt: when.toISOString(),
    language: analysis.language,
    wordCount: analysis.wordCount,
    summary: analysis.summary,
    todos: analysis.todos,
    transcript: transcript.slice(0, MAX_TRANSCRIPT_LENGTH),
  };
}

/**
 * Load meeting notes from a JSON file. A missing or broken file gives an
 * empty list. Notes are capped at MAX_MEETING_NOTES and cleaned.
 * @param {unknown} filePath
 * @returns {Promise<Array<object>>}
 */
export async function loadMeetingNotes(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return [];
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : isPlain(parsed) && Array.isArray(parsed.notes)
      ? parsed.notes
      : [];
  const notes = [];
  for (const item of list) {
    const note = normalizeNote(item);
    if (note) notes.push(note);
    if (notes.length >= MAX_MEETING_NOTES) break;
  }
  return notes;
}

/**
 * Save meeting notes atomically: write a temp file in the same folder, then
 * rename it over the real file. Notes are cleaned and capped at
 * MAX_MEETING_NOTES. Returns the list that was saved.
 * @param {unknown} filePath
 * @param {unknown} notes
 * @returns {Promise<Array<object>>}
 */
export async function saveMeetingNotes(filePath, notes) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('A meeting notes file path is required.');
  }
  const list = [];
  for (const item of Array.isArray(notes) ? notes : []) {
    const note = normalizeNote(item);
    if (note) list.push(note);
    if (list.length >= MAX_MEETING_NOTES) break;
  }
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const payload = `${JSON.stringify(
    { format: MEETING_NOTES_FORMAT, version: 1, notes: list },
    null,
    2,
  )}\n`;
  try {
    await writeFile(tempPath, payload, { mode: 0o600 });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return list;
}

const RATE_OR_QUOTA_PATTERN =
  /\bHTTP\s*429\b|\b429\b|\bRESOURCE_EXHAUSTED\b|\brate[\s_-]?limit(?:ed|ing)?\b|\btoo many requests\b|\b5[\s-]?hour\b|\busage[\s_-]?limit\b|\bquota[\s_-]?(?:exceeded|exhausted|limit|reached)?\b|\bexceeded\b.{0,30}\bquota\b|\binsufficient[_\s-]?quota\b|\brequests? per (?:minute|hour|day)\b/i;

const NEVER_SWITCH_PATTERN =
  /\binvalid[_\s-]?api[_\s-]?key\b|\bauthentication[_ ]error\b|\bunauthori[sz]ed\b|\bforbidden\b|\baccess[_ ]denied\b|\bcontext (?:length|window)\b|\bcontext[_ ]overflow\b|\brequest too large\b|\bmax(?:imum)? tokens\b|\btools? (?:are )?not supported\b|\bmodel[_ ]not[_ ]found\b|\bbad request\b/i;

const BLOCKED_STATUSES = new Set([400, 401, 403, 404, 405, 406, 410, 413, 422]);

function failureStatus(error, text) {
  if (typeof error === 'number' && Number.isInteger(error)) return error;
  if (isPlain(error)) {
    const value = Number(error.status ?? error.statusCode);
    if (Number.isInteger(value) && value >= 100 && value <= 599) return value;
  }
  const match =
    /\bHTTP\s*([1-5]\d{2})\b/i.exec(text) ??
    /\bstatus(?:[_ ]?code)?\s*[:=]?\s*([1-5]\d{2})\b/i.exec(text) ??
    /(?:^|\s)(400|401|402|403|404|405|406|410|413|422|429|500|502|503|504)(?:\s|$)/.exec(
      text,
    );
  return match ? Number(match[1]) : 0;
}

function failureText(error) {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (typeof error === 'number') return `HTTP ${error}`;
  if (isPlain(error)) {
    return ['HTTP ' + (error.status ?? error.statusCode ?? ''), error.message, error.code, error.error]
      .filter((value) => typeof value === 'string' || typeof value === 'number')
      .join(' ');
  }
  return '';
}

/**
 * True when a failed model request should move to the configured backup model:
 * HTTP 429, "rate limit", "5-hour", "usage limit", "quota exceeded" and
 * "too many requests". Sign-in, bad request and context errors stay put.
 * @param {unknown} error
 * @returns {boolean}
 */
export function shouldSwitchToBackupModel(error) {
  const text = failureText(error).replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const status = failureStatus(error, text);
  if (status === 429 || status === 402) return true;
  if (status && BLOCKED_STATUSES.has(status)) return false;
  if (NEVER_SWITCH_PATTERN.test(text)) return false;
  if (/\b(?:abort|cancel)led?\b/i.test(text) && !RATE_OR_QUOTA_PATTERN.test(text)) return false;
  return RATE_OR_QUOTA_PATTERN.test(text);
}

function decodeMaybe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function filenameFromDisposition(disposition) {
  if (!disposition) return '';
  const extended = /filename\*\s*=\s*([^;]+)/i.exec(disposition);
  if (extended) {
    let value = extended[1].trim().replace(/^"|"$/g, '');
    const parts = value.split("'");
    if (parts.length >= 3) value = parts.slice(2).join("'");
    const decoded = decodeMaybe(value);
    if (decoded.trim()) return decoded;
  }
  const quoted = /(?:^|[;\s])filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(disposition);
  if (quoted) return quoted[1].replace(/\\(.)/g, '$1');
  const plain = /(?:^|[;\s])filename\s*=\s*([^;]+)/i.exec(disposition);
  if (plain) return plain[1].trim().replace(/^"|"$/g, '');
  return '';
}

function basenameFromUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    const parts = url.pathname.split('/').filter(Boolean);
    const last = parts.at(-1) ?? '';
    return decodeMaybe(last);
  } catch {
    const clean = value.split(/[?#]/)[0];
    const parts = clean.split('/').filter(Boolean);
    return decodeMaybe(parts.at(-1) ?? '');
  }
}

const RESERVED_DEVICE_PATTERN = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function avoidReservedDeviceName(name) {
  const dot = name.indexOf('.');
  const stem = (dot < 0 ? name : name.slice(0, dot)).replace(/[. ]+$/, '');
  if (RESERVED_DEVICE_PATTERN.test(stem)) return `_${name}`;
  return name;
}

function sanitizeFilename(value) {
  let name = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  name = name.replace(/\\/g, '/');
  const parts = name.split('/');
  name = parts.at(-1) ?? '';
  name = name.replace(/[:*?"<>|]/g, '-');
  name = name.replace(/\.{2,}/g, '.');
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/^\.+/, '').replace(/\.+$/, '').trim();
  if (!name) return 'download';
  name = avoidReservedDeviceName(name);
  if (Array.from(name).length > 200) {
    const characters = Array.from(name);
    const dot = name.lastIndexOf('.');
    const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    const stem = characters.slice(0, 200 - Array.from(extension).length).join('').replace(/\.+$/, '');
    name = `${stem}${extension}`;
  }
  return avoidReservedDeviceName(name || 'download');
}

function hasExtension(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  return /^[A-Za-z0-9]{1,8}$/.test(name.slice(dot + 1));
}

/**
 * Choose the real filename for a browser download: Content-Disposition
 * (filename*= UTF-8 or filename=), then suggestedFilename when it is not bare
 * "download", then the URL path basename, then "download". Unsafe path
 * characters are removed and a missing extension is added from mimeType.
 * @param {{ suggestedFilename?: unknown, contentDisposition?: unknown, url?: unknown, mimeType?: unknown }} [input]
 * @returns {string}
 */
export function resolveDownloadFilename(input) {
  const options = isPlain(input) ? input : {};
  const disposition =
    typeof options.contentDisposition === 'string' ? options.contentDisposition : '';
  const suggested = typeof options.suggestedFilename === 'string' ? options.suggestedFilename : '';
  const url = typeof options.url === 'string' ? options.url : '';
  const mimeType =
    typeof options.mimeType === 'string'
      ? options.mimeType.split(';')[0].trim().toLowerCase()
      : '';

  let candidate = filenameFromDisposition(disposition);
  if (!candidate.trim()) {
    const suggestedClean = cleanSpaces(suggested);
    if (suggestedClean && suggestedClean.toLowerCase() !== 'download') {
      candidate = suggestedClean;
    }
  }
  if (!candidate.trim()) candidate = basenameFromUrl(url);
  if (!candidate.trim()) candidate = 'download';

  let name = sanitizeFilename(candidate);
  const extension = MIME_EXTENSIONS.get(mimeType);
  if (extension && !hasExtension(name)) name = `${name}${extension}`;
  return avoidReservedDeviceName(name);
}

export default {
  MEETING_NOTICE_TEXT,
  MAX_MEETING_NOTES,
  MEETING_NOTES_FORMAT,
  MAX_TRANSCRIPT_LENGTH,
  extractMeetingSummaryAndTodos,
  finalizeMeetingAudioCleanup,
  cleanupMeetingAudioDirectory,
  buildMeetingNote,
  loadMeetingNotes,
  saveMeetingNotes,
  shouldSwitchToBackupModel,
  resolveDownloadFilename,
};
