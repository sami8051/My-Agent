// Pure logic for TASK-18-MEMORY: notes archive, skills, added skills and
// import/export. Rules mirror ../nod/src/server/memory.ts,
// ../nod/src/server/learned-skills.ts and ../nod/src/server/added-skills.ts.

import { ApiError } from '../api/client.ts';
import type {
  AddedSkillPreview,
  LocalSkill,
  MemoryArea,
  SkillHistory,
} from '../api/types';
import { isolateBidi } from './bidi.ts';
import { renameEngineText } from './engine-name.ts';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';

export const MEMORY_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const MEMORY_READ_ERROR = 'Could not load memory. Try again.';
export const MEMORY_SAVE_ERROR = 'The memory change could not be saved. Try again.';
export const MEMORY_SKILL_ERROR = 'The skill change could not be saved. Try again.';
export const MEMORY_ADDED_ERROR = 'The added skill change could not be saved. Try again.';
export const MEMORY_IMPORT_ERROR = 'The memory import could not finish. Try again.';
export const MEMORY_EXPORT_ERROR = 'Could not export memory. Try again.';

export const NOTE_CHARS = 4000;
export const SKILL_DESCRIPTION_CHARS = 200;
export const SKILL_CHARS = 6000;

export const MEMORY_AREAS: readonly MemoryArea[] = [
  'about',
  'preferences',
  'people',
  'routines',
  'lessons',
];

const AREA_LABELS: Record<MemoryArea, string> = {
  about: 'About you',
  preferences: 'Preferences',
  people: 'People',
  routines: 'Routines',
  lessons: 'Lessons',
};

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const UNSAFE_TEXT =
  /\b(?:\d[ -]*?){13,19}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|passcode|api key|secret key)\s*[:=]\s*\S/i;

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function shorten(value: string, max = 80): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function isArea(value: string): value is MemoryArea {
  return (MEMORY_AREAS as readonly string[]).includes(value);
}

/** Plain display name for a skill id. */
export function skillDisplayName(name: string): string {
  const clean = name.trim();
  if (!clean) return '';
  return `${clean.charAt(0).toUpperCase()}${clean.slice(1).replace(/-/g, ' ')}`;
}

export function skillSlug(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

/** Checks one note's text before a note is added or imported. */
export function validateNoteText(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: 'A note needs text.' };
  if (value.length > NOTE_CHARS) {
    return { ok: false, error: `A note can be up to ${NOTE_CHARS} characters.` };
  }
  if (UNSAFE_TEXT.test(value)) {
    return { ok: false, error: 'Passwords, codes, card numbers and keys can’t be saved as notes.' };
  }
  return { ok: true, value };
}

/** Checks a new learned skill from the owner and derives its name. */
export function validateSkillDraft(input: {
  title: string;
  description: string;
  body: string;
}):
  | { ok: true; value: { title: string; name: string; description: string; body: string } }
  | { ok: false; error: string } {
  const title = input.title.trim();
  const name = skillSlug(title);
  if (!name || !SKILL_NAME_PATTERN.test(name)) {
    return { ok: false, error: 'Give the skill a name with letters or numbers.' };
  }
  if (name.length > 64) {
    return { ok: false, error: 'The skill name can be up to 64 characters.' };
  }
  const description = input.description.trim();
  if (!description) return { ok: false, error: 'Say when to use the skill.' };
  if (description.length > SKILL_DESCRIPTION_CHARS) {
    return {
      ok: false,
      error: `The description can be up to ${SKILL_DESCRIPTION_CHARS} characters.`,
    };
  }
  const body = input.body.trim();
  if (!body) return { ok: false, error: 'Write the steps for the skill.' };
  if (body.length > SKILL_CHARS) {
    return { ok: false, error: `The skill can be up to ${SKILL_CHARS} characters.` };
  }
  if (UNSAFE_TEXT.test(description) || UNSAFE_TEXT.test(body)) {
    return {
      ok: false,
      error: 'Passwords, codes, card numbers and keys can’t be saved in a skill.',
    };
  }
  return { ok: true, value: { title, name, description, body } };
}

/** Checks an edit to a learned skill. At least one field is required. */
export function validateSkillEdit(input: {
  description?: string;
  body?: string;
}):
  | { ok: true; value: { description?: string; body?: string } }
  | { ok: false; error: string } {
  const value: { description?: string; body?: string } = {};
  if (input.description !== undefined) {
    const description = input.description.trim();
    if (!description) return { ok: false, error: 'Say when to use the skill.' };
    if (description.length > SKILL_DESCRIPTION_CHARS) {
      return {
        ok: false,
        error: `The description can be up to ${SKILL_DESCRIPTION_CHARS} characters.`,
      };
    }
    value.description = description;
  }
  if (input.body !== undefined) {
    const body = input.body.trim();
    if (!body) return { ok: false, error: 'Write the steps for the skill.' };
    if (body.length > SKILL_CHARS) {
      return { ok: false, error: `The skill can be up to ${SKILL_CHARS} characters.` };
    }
    value.body = body;
  }
  if (Object.keys(value).length === 0) {
    return { ok: false, error: 'Change the description or the steps first.' };
  }
  const all = `${value.description ?? ''}\n${value.body ?? ''}`;
  if (UNSAFE_TEXT.test(all)) {
    return {
      ok: false,
      error: 'Passwords, codes, card numbers and keys can’t be saved in a skill.',
    };
  }
  return { ok: true, value };
}

function githubSkillUrl(parts: string[]): string[] | null {
  const github = parts[2] === 'blob' || parts[2] === 'tree';
  if (!github) return null;
  const path = [parts[0] ?? '', parts[1] ?? '', ...parts.slice(3)];
  if (parts[2] === 'tree' && path[path.length - 1] !== 'SKILL.md') path.push('SKILL.md');
  return path.length >= 4 ? path : null;
}

/**
 * Decides whether pasted text is a link or skill text and checks it before
 * POST /api/memory/added-skills/preview is called.
 */
export function validateAddedSkillInput(
  raw: string,
):
  | { ok: true; input: { text: string } | { url: string } }
  | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: 'Paste the skill text or send an https link.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    return { ok: true, input: { text: value } };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: 'Send an https link to a SKILL.md file.' };
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return {
      ok: false,
      error: 'Send an https link to a SKILL.md file or a GitHub folder that holds one.',
    };
  }
  let parts: string[];
  try {
    parts = url.pathname
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
  } catch {
    return { ok: false, error: 'The link has a path My Agent does not follow.' };
  }
  if (parts.some((part) => part === '.' || part === '..' || part.includes('/') || part.includes('\\'))) {
    return { ok: false, error: 'The link has a path My Agent does not follow.' };
  }
  if (url.hostname === 'github.com') {
    const path = githubSkillUrl(parts);
    if (!path || path[path.length - 1] !== 'SKILL.md') {
      return {
        ok: false,
        error: 'Send a link to a SKILL.md file or a GitHub folder that holds one.',
      };
    }
  } else if (parts[parts.length - 1] !== 'SKILL.md') {
    return {
      ok: false,
      error: 'Send a link to a SKILL.md file or a GitHub folder that holds one.',
    };
  }
  return { ok: true, input: { url: value } };
}

/** An added skill can be sent only after a preview of the same input arrived. */
export function addedSkillAddReady(
  preview: AddedSkillPreview | null,
  currentInput: string,
  previewedInput: string,
): boolean {
  if (!preview) return false;
  if (!HASH_PATTERN.test(preview.hash)) return false;
  const current = currentInput.trim();
  const previewed = previewedInput.trim();
  if (!current || !previewed || current !== previewed) return false;
  return preview.name.length > 0;
}

/** Builds the POST /api/memory/added-skills body, or null when preview is missing. */
export function addedSkillAddBody(
  preview: AddedSkillPreview | null,
  currentInput: string,
  previewedInput: string,
): ({ text: string } | { url: string }) & { hash: string } | null {
  if (!addedSkillAddReady(preview, currentInput, previewedInput)) return null;
  const checked = validateAddedSkillInput(previewedInput);
  if (!checked.ok) return null;
  return { ...checked.input, hash: preview!.hash };
}

/** Reads POST /api/memory/added-skills/preview safely. */
export function parseAddedSkillPreview(raw: unknown): AddedSkillPreview | null {
  const value = rec(raw);
  if (!value) return null;
  const name = str(value.name);
  const description = typeof value.description === 'string' ? value.description : '';
  const body = typeof value.body === 'string' ? value.body : '';
  const source = str(value.source);
  const hash = str(value.hash);
  if (!name || !description || !body || !source || !HASH_PATTERN.test(hash)) return null;
  const strings = (entry: unknown): string[] =>
    Array.isArray(entry)
      ? entry.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
  const preview: AddedSkillPreview = {
    name,
    description,
    body,
    source,
    leftOut: strings(value.leftOut),
    notes: strings(value.notes),
    warnings: strings(value.warnings),
    hash,
  };
  const replaces = rec(value.replaces);
  if (replaces) {
    const oldDescription = typeof replaces.description === 'string' ? replaces.description : '';
    const oldBody = typeof replaces.body === 'string' ? replaces.body : '';
    const oldSource = str(replaces.source);
    if (oldDescription || oldBody || oldSource) {
      preview.replaces = {
        description: oldDescription,
        body: oldBody,
        source: oldSource,
        added: str(replaces.added),
      };
    }
  }
  return preview;
}

/** Reads GET /api/memory/skills/:name/history safely. */
export function parseSkillHistory(raw: unknown): SkillHistory | null {
  const value = rec(raw);
  if (!value) return null;
  const name = str(value.name);
  if (!name) return null;
  const versionValue = typeof value.version === 'number' && Number.isInteger(value.version) && value.version > 0
    ? value.version
    : 1;
  const history: SkillHistory['history'] = [];
  if (Array.isArray(value.history)) {
    for (const entry of value.history) {
      const item = rec(entry);
      if (!item) continue;
      const version = typeof item.version === 'number' && Number.isInteger(item.version) && item.version > 0
        ? item.version
        : null;
      if (version === null) continue;
      const description = typeof item.description === 'string' ? item.description : '';
      const body = typeof item.body === 'string' ? item.body : '';
      const updated = str(item.updated);
      if (!body && !description) continue;
      history.push({ version, description, body, updated });
    }
  }
  return {
    name,
    version: versionValue,
    stale: value.stale === true,
    overlayFor: str(value.overlayFor) || null,
    history,
  };
}

/** Reads GET /api/memory/added-skills/local safely. */
export function parseLocalSkills(raw: unknown): LocalSkill[] {
  if (!Array.isArray(raw)) return [];
  const result: LocalSkill[] = [];
  for (const entry of raw) {
    const item = rec(entry);
    if (!item) continue;
    const path = str(item.path);
    if (!path) continue;
    const local: LocalSkill = { path };
    const name = str(item.name);
    if (name) local.name = name;
    if (item.added === true) local.added = true;
    if (item.changed === true) local.changed = true;
    if (item.replaces === true) local.replaces = true;
    const problem = str(item.problem);
    if (problem) local.problem = renameEngineText(problem);
    result.push(local);
  }
  return result;
}

/** Reads the filename out of a Content-Disposition header. */
export function parseMemoryExportFilename(header: string | null): string | null {
  if (!header) return null;
  const match = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i.exec(header);
  if (!match) return null;
  const name = (match[1] ?? '').trim();
  return name || null;
}

/**
 * Safe file name for GET /api/memory/export written to Paths.cache. Only
 * plain letters, digits, dots, dashes and underscores are allowed.
 */
export function safeMemoryExportName(header: string | null, now: Date = new Date()): string {
  const fallback = `my-agent-memory-${now.toISOString().slice(0, 10)}.md`;
  const parsed = parseMemoryExportFilename(header);
  if (!parsed) return fallback;
  const renamed = parsed.replace(/^nod-(?=memory)/i, 'my-agent-');
  if (
    renamed.length > 80 ||
    renamed.includes('..') ||
    renamed.includes('/') ||
    renamed.includes('\\') ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,78}\.md$/.test(renamed)
  ) {
    return fallback;
  }
  return renamed;
}

export type ParsedImport =
  | { ok: true; notes: Array<{ area: MemoryArea; text: string }>; skipped: number }
  | { ok: false; error: string };

function unescapeExportText(value: string): string {
  return value
    .replace(/\s+\(until \d{4}-\d{2}-\d{2}\)\s*$/, '')
    .replace(/\\([\\`*_[\]<>|~#])/g, '$1')
    .trim();
}

/**
 * Parses pasted memory text or a picked file: JSON `{notes:[{area,text}]}`,
 * a JSON array of notes, or the Markdown list that Export makes.
 */
export function parseMemoryImport(raw: string): ParsedImport {
  const value = raw.trim();
  if (!value) return { ok: false, error: 'Paste the memory text or choose a file.' };
  if (value.startsWith('{') || value.startsWith('[')) {
    let data: unknown;
    try {
      data = JSON.parse(value);
    } catch {
      return { ok: false, error: 'The memory text is not valid JSON.' };
    }
    const list = Array.isArray(data) ? data : rec(data)?.notes;
    if (!Array.isArray(list)) {
      return { ok: false, error: 'The memory text needs a list of notes.' };
    }
    const notes: Array<{ area: MemoryArea; text: string }> = [];
    let skipped = 0;
    for (const entry of list) {
      const item = rec(entry);
      const area = item ? str(item.area) : '';
      const text = item && typeof item.text === 'string' ? item.text.trim() : '';
      const checked = text ? validateNoteText(text) : { ok: false as const, error: '' };
      if (!item || !isArea(area) || !checked.ok) {
        skipped += 1;
        continue;
      }
      notes.push({ area, text: checked.value });
    }
    if (notes.length === 0) {
      return { ok: false, error: 'No notes were found in the memory text.' };
    }
    return { ok: true, notes, skipped };
  }

  const labels = new Map<string, MemoryArea>();
  for (const area of MEMORY_AREAS) {
    labels.set(AREA_LABELS[area].toLowerCase(), area);
    labels.set(area.toLowerCase(), area);
  }
  const notes: Array<{ area: MemoryArea; text: string }> = [];
  let skipped = 0;
  let area: MemoryArea | null = null;
  for (const line of value.split(/\r?\n/)) {
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      area = labels.get((heading[1] ?? '').toLowerCase()) ?? null;
      continue;
    }
    if (/^#{1,2}\s/.test(line)) {
      area = null;
      continue;
    }
    const bullet = /^-\s+(.+?)\s*$/.exec(line);
    if (!bullet) continue;
    if (!area) {
      skipped += 1;
      continue;
    }
    const text = unescapeExportText(bullet[1] ?? '');
    const checked = text ? validateNoteText(text) : { ok: false as const, error: '' };
    if (!checked.ok) {
      skipped += 1;
      continue;
    }
    notes.push({ area, text: checked.value });
  }
  if (notes.length === 0) {
    return { ok: false, error: 'No notes were found in the memory text.' };
  }
  return { ok: true, notes, skipped };
}

/** True when the PC answered 404/405: an older server without these routes. */
export function isMemoryOlderServer(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 404 || error.status === 405;
}

/** Plain words for a failed memory call. Named 404 answers keep their text. */
export function memoryErrorMessage(error: unknown, fallback = MEMORY_SAVE_ERROR): string {
  if (error instanceof ApiError) {
    if (error.status === 404 || error.status === 405) {
      const clean = error.message.trim();
      if (!clean || /^not found/i.test(clean)) return MEMORY_OLDER_SERVER_MESSAGE;
      return renameEngineText(clean);
    }
    return renameEngineText(error.message) || fallback;
  }
  if (error instanceof Error && error.message.trim()) return renameEngineText(error.message.trim());
  return fallback;
}

export function confirmForgetArchivedNoteCopy(text: string): { title: string; message: string } {
  return {
    title: 'Forget this archived note?',
    message: `This permanently removes the archived note ${isolateBidi(renameEngineText(shorten(text)))}. It cannot be undone.`,
  };
}

export function confirmDeleteSkillCopy(name: string): { title: string; message: string } {
  return {
    title: 'Delete this skill?',
    message: `My Agent will stop using the skill ${isolateBidi(renameEngineText(name))}. This cannot be undone.`,
  };
}

export function confirmForgetArchivedSkillCopy(name: string): { title: string; message: string } {
  return {
    title: 'Forget this archived skill?',
    message: `This permanently removes the archived skill ${isolateBidi(renameEngineText(name))}. It cannot be undone.`,
  };
}

export function confirmRestoreSkillVersionCopy(
  name: string,
  version: number,
): { title: string; message: string } {
  return {
    title: 'Restore this older version?',
    message: `My Agent will use version ${version} of the skill ${isolateBidi(renameEngineText(name))} again. The current version stays in history.`,
  };
}

export function confirmRemoveAddedSkillCopy(name: string): { title: string; message: string } {
  return {
    title: 'Remove this added skill?',
    message: `My Agent will stop using the added skill ${isolateBidi(renameEngineText(name))}. You can add it again with its link or text.`,
  };
}

export function confirmImportMemoryCopy(
  count: number,
  skipped = 0,
): { title: string; message: string } {
  const notes = `${count} ${count === 1 ? 'note' : 'notes'}`;
  const extra = skipped > 0 ? ` ${skipped} ${skipped === 1 ? 'entry was' : 'entries were'} skipped.` : '';
  return {
    title: 'Import these notes?',
    message: `My Agent will add ${notes} to memory. Notes you already have are kept.${extra}`,
  };
}
