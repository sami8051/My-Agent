// Obsidian / local Markdown vault: safe path helpers and the owner's vault settings.
// Only .md notes strictly inside the vault can be read or written, at most 512 KB each.
// The helpers take the vault folder explicitly so they are easy to test without a server.

import fs from 'node:fs';
import path from 'node:path';
import { AppError, isPlainObject } from './checks.mjs';

export const MAX_NOTE_BYTES = 512 * 1024;
export const MAX_SEARCH_RESULTS = 50;
export const MAX_VAULT_PATH = 1000;

const OBSIDIAN_SCHEMA = `
CREATE TABLE IF NOT EXISTS obsidian_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  vault_path TEXT
);
INSERT OR IGNORE INTO obsidian_settings (id, enabled, vault_path) VALUES (1, 0, NULL);
`;

/**
 * True only when candidate is strictly inside root.
 * @param {string} root
 * @param {string} candidate
 */
function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Check one relative note path and split it into its parts.
 * @param {unknown} relPath
 * @returns {string[]}
 */
function splitNotePath(relPath) {
  if (typeof relPath !== 'string') throw new AppError(400, 'path must be text.');
  if (relPath === '') throw new AppError(400, 'path is required: the note path inside the vault.');
  if (relPath.length > 400) throw new AppError(400, 'path must be at most 400 characters.');
  if (relPath.includes('\0')) throw new AppError(400, 'path must not have a null character.');
  if (/[\u0001-\u001f\u007f]/.test(relPath)) throw new AppError(400, 'path must not have control characters.');
  if (relPath.includes('\\')) throw new AppError(400, 'path must use forward slashes, for example "notes/idea.md".');
  if (relPath.startsWith('/')) throw new AppError(400, 'path must be relative to the vault folder.');
  if (/^[A-Za-z]:/.test(relPath)) throw new AppError(400, 'path must be relative to the vault folder, without a drive letter.');
  const segments = relPath.split('/');
  for (const segment of segments) {
    if (segment === '') throw new AppError(400, 'path must not have empty parts.');
    if (segment === '.' || segment === '..') throw new AppError(400, 'path must stay inside the vault folder.');
    if (segment.startsWith('.')) throw new AppError(400, 'path must not use hidden files or folders.');
    if (segment.includes(':')) throw new AppError(400, 'path must not contain a colon.');
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new AppError(400, 'path parts must not end with a dot or a space.');
    }
    const stem = segment.split('.')[0].toUpperCase();
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) {
      throw new AppError(400, 'path must not use a Windows reserved device name.');
    }
    if (segment.length > 255) throw new AppError(400, 'Each part of path must be at most 255 characters.');
  }
  if (!relPath.toLowerCase().endsWith('.md')) throw new AppError(400, 'Only .md notes can be used.');
  return segments;
}

/**
 * Resolve the vault folder to its real path. The folder must exist and be a directory.
 * @param {unknown} vaultRoot
 */
function vaultReal(vaultRoot) {
  if (typeof vaultRoot !== 'string' || vaultRoot === '') throw new AppError(400, 'The vault folder is not set.');
  if (vaultRoot.includes('\0')) throw new AppError(400, 'The vault folder path is not valid.');
  let real;
  try {
    real = fs.realpathSync(path.resolve(vaultRoot));
  } catch {
    throw new AppError(400, 'The vault folder does not exist.');
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new AppError(400, 'The vault folder does not exist.');
  }
  if (!stat.isDirectory()) throw new AppError(400, 'The vault folder is not a folder.');
  return real;
}

/**
 * Resolve a note path inside the vault. Refuses anything that leaves the vault:
 * "..", absolute paths, drive letters, UNC paths, null bytes, backslashes, hidden
 * files and folders (.obsidian, .git, .env and the like), non-.md files, and
 * links or junctions that point outside the vault.
 * @param {string} vaultRoot
 * @param {string} relPath
 * @returns {string} absolute resolved path inside the vault
 */
export function resolveVaultPath(vaultRoot, relPath) {
  const segments = splitNotePath(relPath);
  const root = vaultReal(vaultRoot);
  const full = path.resolve(root, ...segments);
  if (!isInside(root, full)) throw new AppError(400, 'path must stay inside the vault folder.');
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    let linkStat = null;
    try {
      linkStat = fs.lstatSync(current);
    } catch {
      linkStat = null;
    }
    if (linkStat === null) break;
    if (linkStat.isSymbolicLink()) {
      let real;
      try {
        real = fs.realpathSync(current);
      } catch {
        throw new AppError(400, 'The path goes through a broken link.');
      }
      if (!isInside(root, real)) throw new AppError(400, 'The path must stay inside the vault folder.');
    }
  }
  return full;
}

/**
 * @param {string} rel
 */
function titleOf(rel) {
  return path.posix.basename(rel).replace(/\.md$/i, '');
}

/**
 * @param {string} rootReal
 */
function listMarkdownFiles(rootReal) {
  /** @type {{ abs: string, rel: string }[]} */
  const out = [];
  const stack = [{ abs: rootReal, rel: '' }];
  while (stack.length > 0) {
    const { abs, rel } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;
      const childAbs = path.join(abs, entry.name);
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        let realDir;
        try {
          realDir = fs.realpathSync(childAbs);
        } catch {
          continue;
        }
        if (!isInside(rootReal, realDir)) continue;
        stack.push({ abs: childAbs, rel: childRel });
        continue;
      }
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith('.md')) continue;
      out.push({ abs: childAbs, rel: childRel });
      if (out.length >= 5000) break;
    }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

/**
 * Search .md notes in the vault by title and content, without case.
 * At most 50 results.
 * @param {string} vaultRoot
 * @param {string} query
 * @param {{ limit?: number }} [options]
 */
export function searchNotes(vaultRoot, query, { limit = 20 } = {}) {
  if (typeof query !== 'string') throw new AppError(400, 'query must be text to find in a note.');
  const needle = query.trim();
  if (needle === '') throw new AppError(400, 'query is required: text to find in a note.');
  if (needle.length > 200) throw new AppError(400, 'query must be at most 200 characters.');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_RESULTS) {
    throw new AppError(400, `limit must be a whole number from 1 to ${MAX_SEARCH_RESULTS}.`);
  }
  const rootReal = vaultReal(vaultRoot);
  const lowerNeedle = needle.toLowerCase();
  /** @type {{ path: string, title: string, size: number, match: string, snippet: string }[]} */
  const results = [];
  let truncated = false;
  for (const file of listMarkdownFiles(rootReal)) {
    let real;
    try {
      real = fs.realpathSync(file.abs);
    } catch {
      continue;
    }
    if (!isInside(rootReal, real)) continue;
    let stat;
    try {
      stat = fs.statSync(real);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_NOTE_BYTES) continue;
    let text;
    try {
      text = fs.readFileSync(real, 'utf8');
    } catch {
      continue;
    }
    const title = titleOf(file.rel);
    const titleHit = title.toLowerCase().includes(lowerNeedle);
    const lowerText = text.toLowerCase();
    const textHit = lowerText.includes(lowerNeedle);
    if (!titleHit && !textHit) continue;
    if (results.length >= limit) {
      truncated = true;
      break;
    }
    let snippet = '';
    if (textHit) {
      const index = lowerText.indexOf(lowerNeedle);
      const start = Math.max(0, index - 40);
      const end = Math.min(text.length, index + lowerNeedle.length + 80);
      snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
    }
    const match = titleHit && textHit ? 'both' : (titleHit ? 'title' : 'content');
    results.push({ path: file.rel, title, size: stat.size, match, snippet });
  }
  return { query: needle, results, count: results.length, truncated };
}

/**
 * Read one .md note inside the vault.
 * @param {string} vaultRoot
 * @param {string} relPath
 */
export function readNote(vaultRoot, relPath) {
  const rel = splitNotePath(relPath).join('/');
  const abs = resolveVaultPath(vaultRoot, relPath);
  const rootReal = vaultReal(vaultRoot);
  let real;
  try {
    real = fs.realpathSync(abs);
  } catch {
    throw new AppError(404, 'Note not found.');
  }
  if (!isInside(rootReal, real)) throw new AppError(400, 'The path must stay inside the vault folder.');
  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new AppError(404, 'Note not found.');
  }
  if (!stat.isFile()) throw new AppError(404, 'Note not found.');
  if (stat.size > MAX_NOTE_BYTES) throw new AppError(413, 'The note is bigger than 512 KB.');
  const content = fs.readFileSync(real, 'utf8');
  return { path: rel, title: titleOf(rel), size: stat.size, content };
}

/**
 * Create a new .md note or append to one. Append never deletes text: it adds to the end,
 * and creates the note when it is missing.
 * @param {string} vaultRoot
 * @param {string} relPath
 * @param {string} content
 * @param {{ mode?: 'create' | 'append' }} [options]
 */
export function writeNote(vaultRoot, relPath, content, { mode = 'create' } = {}) {
  if (typeof content !== 'string') throw new AppError(400, 'content must be text.');
  if (mode !== 'create' && mode !== 'append') throw new AppError(400, 'mode must be create or append.');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_NOTE_BYTES) throw new AppError(413, 'A note can be at most 512 KB.');
  const rel = splitNotePath(relPath).join('/');
  const abs = resolveVaultPath(vaultRoot, relPath);
  const rootReal = vaultReal(vaultRoot);

  let exists = false;
  let existingSize = 0;
  let lstat = null;
  try {
    lstat = fs.lstatSync(abs);
  } catch {
    lstat = null;
  }
  if (lstat !== null) {
    exists = true;
    if (lstat.isSymbolicLink()) {
      let real;
      try {
        real = fs.realpathSync(abs);
      } catch {
        throw new AppError(400, 'The path goes through a broken link.');
      }
      if (!isInside(rootReal, real)) throw new AppError(400, 'The path must stay inside the vault folder.');
    }
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      throw new AppError(400, 'The note could not be read.');
    }
    if (!stat.isFile()) throw new AppError(400, 'The path is not a note file.');
    existingSize = stat.size;
  }
  if (mode === 'create' && exists) {
    throw new AppError(409, 'The note already exists. Use mode append or another path.');
  }
  if (mode === 'append' && exists && existingSize + bytes > MAX_NOTE_BYTES) {
    throw new AppError(413, 'A note can be at most 512 KB.');
  }
  let parentReal;
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    parentReal = fs.realpathSync(path.dirname(abs));
  } catch {
    throw new AppError(400, 'The note folder could not be made.');
  }
  if (parentReal !== rootReal && !isInside(rootReal, parentReal)) {
    throw new AppError(400, 'The path must stay inside the vault folder.');
  }
  if (mode === 'create') {
    try {
      fs.writeFileSync(abs, content, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        throw new AppError(409, 'The note already exists. Use mode append or another path.');
      }
      throw new AppError(400, 'The note could not be written.');
    }
  } else {
    try {
      fs.appendFileSync(abs, content, { encoding: 'utf8', flag: 'a' });
    } catch {
      throw new AppError(400, 'The note could not be written.');
    }
  }
  const size = exists ? existingSize + bytes : bytes;
  return { path: rel, mode, size, created: !exists };
}

/**
 * Persist the vault path and the on/off setting in obsidian_settings (default off).
 */
export class ObsidianStore {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   */
  constructor(db) {
    this.db = db;
    this.db.exec(OBSIDIAN_SCHEMA);
  }

  getSettings() {
    const row = this.db.prepare('SELECT enabled, vault_path FROM obsidian_settings WHERE id = 1').get();
    return {
      enabled: Boolean(row && row.enabled),
      vaultPath: row && typeof row.vault_path === 'string' && row.vault_path !== '' ? row.vault_path : null,
    };
  }

  /**
   * @param {{ enabled: boolean, vaultPath: string | null }} settings
   */
  setSettings({ enabled, vaultPath }) {
    this.db.prepare('UPDATE obsidian_settings SET enabled = ?, vault_path = ? WHERE id = 1')
      .run(enabled ? 1 : 0, vaultPath ?? null);
    return this.getSettings();
  }
}

/**
 * @param {unknown} value
 */
function checkVaultPath(value) {
  if (typeof value !== 'string') throw new AppError(400, 'vaultPath must be a folder path.');
  if (value.length < 1 || value.length > MAX_VAULT_PATH) {
    throw new AppError(400, `vaultPath must be 1 to ${MAX_VAULT_PATH} characters.`);
  }
  if (value.includes('\0') || /[\u0001-\u001f\u007f]/.test(value)) {
    throw new AppError(400, 'vaultPath has a character that cannot be used.');
  }
  if (!path.isAbsolute(value)) throw new AppError(400, 'vaultPath must be an absolute folder path.');
  let stat;
  try {
    stat = fs.statSync(value);
  } catch {
    throw new AppError(400, 'vaultPath must be a folder that exists.');
  }
  if (!stat.isDirectory()) throw new AppError(400, 'vaultPath must be a folder.');
  return path.resolve(value);
}

/**
 * @param {ObsidianStore} settings
 */
function activeVault(settings) {
  const current = settings.getSettings();
  if (!current.enabled) throw new AppError(403, 'The Obsidian vault is off. Turn it on in the phone app first.');
  if (!current.vaultPath) throw new AppError(400, 'No Obsidian vault folder is set.');
  let stat;
  try {
    stat = fs.statSync(current.vaultPath);
  } catch {
    throw new AppError(400, 'The Obsidian vault folder does not exist.');
  }
  if (!stat.isDirectory()) throw new AppError(400, 'The Obsidian vault path is not a folder.');
  return current.vaultPath;
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} store
 */
export function createObsidianService({ store }) {
  const settings = new ObsidianStore(store.db);

  return {
    getSettings() {
      return settings.getSettings();
    },

    /**
     * @param {Record<string, unknown>} input
     */
    patchSettings(input) {
      if (!isPlainObject(input)) throw new AppError(400, 'The body must be a JSON object.');
      if (typeof input.enabled !== 'boolean') throw new AppError(400, 'enabled is required: true or false.');
      const current = settings.getSettings();
      let vaultPath = current.vaultPath;
      if (input.vaultPath !== undefined) vaultPath = checkVaultPath(input.vaultPath);
      if (input.enabled) {
        if (!vaultPath) throw new AppError(400, 'Set vaultPath to a folder before you turn Obsidian on.');
        let stat;
        try {
          stat = fs.statSync(vaultPath);
        } catch {
          throw new AppError(400, 'The vault folder does not exist.');
        }
        if (!stat.isDirectory()) throw new AppError(400, 'The vault folder is not a folder.');
      }
      return settings.setSettings({ enabled: input.enabled, vaultPath });
    },

    /**
     * @param {Record<string, unknown>} input
     */
    search(input) {
      if (!isPlainObject(input)) throw new AppError(400, 'Give query and optional limit.');
      const vaultRoot = activeVault(settings);
      let limit = 20;
      if (input.limit !== undefined) {
        if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > MAX_SEARCH_RESULTS) {
          throw new AppError(400, `limit must be a whole number from 1 to ${MAX_SEARCH_RESULTS}.`);
        }
        limit = input.limit;
      }
      return searchNotes(vaultRoot, input.query, { limit });
    },

    /**
     * @param {Record<string, unknown>} input
     */
    read(input) {
      if (!isPlainObject(input)) throw new AppError(400, 'Give path.');
      if (input.path === undefined) throw new AppError(400, 'path is required: the note path inside the vault.');
      const vaultRoot = activeVault(settings);
      return readNote(vaultRoot, input.path);
    },

    /**
     * @param {Record<string, unknown>} input
     */
    write(input) {
      if (!isPlainObject(input)) throw new AppError(400, 'Give path and content.');
      if (input.path === undefined) throw new AppError(400, 'path is required: the note path inside the vault.');
      if (input.content === undefined) throw new AppError(400, 'content is required: text to write or append.');
      const vaultRoot = activeVault(settings);
      const mode = input.mode === undefined ? 'create' : input.mode;
      return writeNote(vaultRoot, input.path, input.content, { mode });
    },
  };
}
