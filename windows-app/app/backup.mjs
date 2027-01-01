// TASK-2Q: encrypted backup and restore for My Agent on Windows.
// One file holds all owner data with a password: scrypt key, AES-256-GCM
// encrypted gzip bundle. A backup counts only after it is opened, decrypted
// and every entry is verified. Node built-ins only, zero new packages.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export const BACKUP_MAGIC = 'MYAGENTBKP01';
export const BACKUP_EXTENSION = '.myagent-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const DEFAULT_KEEP_COUNT = 7;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_KEEP_COUNT = 30;
export const KDF_PARAMS = { name: 'scrypt', N: 32768, r: 8, p: 1, keyLen: 32 };
export const CONFIG_FILE_NAME = 'backup-config.json';
export const STATE_FILE_NAME = 'backup-state.json';

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CHECK_LABEL = 'MYAGENTBKP01-password-check';
const MAX_MANIFEST_FILES = 200000;
const MAX_TEXT = 500;

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  'cache',
  'gpucache',
  'code cache',
  'logs',
  'desktop-runtime',
  'crashpad',
  'blob_storage',
  'dawncache',
  'shadercache',
  'grshadercache',
  '.git',
  'tmp',
  'temp',
]);
const SKIP_FILE_NAMES = new Set(['chrome-bridge.token', STATE_FILE_NAME]);

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeMessage(error, password) {
  const raw = error && typeof error.message === 'string' ? error.message.trim() : '';
  let text = raw && raw.length <= MAX_TEXT ? raw : 'The backup action did not finish.';
  if (typeof password === 'string' && password.length > 0) {
    text = text.split(password).join('[hidden]');
  }
  return text;
}

/** Check one backup source name (a top-level folder in the archive). */
export function isSafeSourceName(value) {
  if (typeof value !== 'string') return false;
  const name = value.trim();
  if (!name || name.length > 64) return false;
  if (!NAME_PATTERN.test(name)) return false;
  if (name.includes('..')) return false;
  return true;
}

/**
 * Strict path safety for an entry inside a backup: no traversal, no leading
 * slash, no backslash, no drive letter or colon, no NUL or control chars.
 */
export function isSafeRelPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false;
  if (value.startsWith('/') || value.startsWith('\\')) return false;
  if (value.includes('\\')) return false;
  if (value.includes(':')) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const parts = value.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return false;
    if (part.endsWith(' ') || part.endsWith('.')) return false;
  }
  return true;
}

function checkPassword(password, { creating = false } = {}) {
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false, message: 'Enter the backup password.' };
  }
  if (creating && password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      message: `The backup password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  if (password.length > 512 || /[\u0000\u007f]/.test(password)) {
    return { ok: false, message: 'The backup password is not valid.' };
  }
  return { ok: true };
}

function isExistingFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isExistingDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function skipFile(name) {
  const lower = name.toLowerCase();
  if (SKIP_FILE_NAMES.has(lower)) return true;
  if (lower.endsWith('.lock') || lower.endsWith('.log') || lower.endsWith('.tmp')) return true;
  if (lower.endsWith(BACKUP_EXTENSION)) return true;
  if (lower.endsWith('.key')) return true;
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  return false;
}

function collectFiles(sources) {
  const files = [];
  for (const source of sources) {
    const name = source.name;
    const rootPath = resolve(source.path);
    let info;
    try {
      info = lstatSync(rootPath);
    } catch {
      continue;
    }
    if (info.isSymbolicLink()) continue;
    if (info.isFile()) {
      if (skipFile(basename(rootPath))) continue;
      const data = readFileSync(rootPath);
      files.push({
        relPath: name,
        data,
        size: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      });
      continue;
    }
    if (!info.isDirectory()) continue;
    const walk = (folder, relBase) => {
      let entries;
      try {
        entries = readdirSync(folder, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        const full = join(folder, entry.name);
        let item;
        try {
          item = lstatSync(full);
        } catch {
          continue;
        }
        if (item.isSymbolicLink()) continue;
        if (item.isDirectory()) {
          if (SKIP_DIR_NAMES.has(entry.name.toLowerCase())) continue;
          walk(full, `${relBase}/${entry.name}`);
          continue;
        }
        if (!item.isFile()) continue;
        if (skipFile(entry.name)) continue;
        const relPath = `${relBase}/${entry.name}`;
        if (!isSafeRelPath(relPath)) continue;
        const data = readFileSync(full);
        files.push({
          relPath,
          data,
          size: data.length,
          sha256: createHash('sha256').update(data).digest('hex'),
        });
      }
    };
    walk(rootPath, name);
  }
  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return files;
}

function headerAad(magic, header) {
  const kdf = header.kdf;
  return Buffer.from(
    [
      magic,
      String(header.version),
      `${kdf.name}:${kdf.N}:${kdf.r}:${kdf.p}:${kdf.keyLen}`,
      header.salt,
      header.iv,
      header.createdAt,
      header.check,
    ].join('\n'),
    'utf8',
  );
}

function passwordCheck(key) {
  return createHmac('sha256', key).update(CHECK_LABEL, 'utf8').digest().subarray(0, 16).toString('base64');
}

function deriveKey(password, salt, kdf) {
  return scryptSync(password, salt, kdf.keyLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: Math.max(64 * 1024 * 1024, 256 * kdf.N * kdf.r * kdf.p),
  });
}

function checkKdf(value) {
  if (!isPlain(value)) return false;
  if (value.name !== 'scrypt') return false;
  if (!Number.isInteger(value.N) || value.N < 16384 || value.N > 262144) return false;
  if ((value.N & (value.N - 1)) !== 0) return false;
  if (!Number.isInteger(value.r) || value.r < 1 || value.r > 16) return false;
  if (!Number.isInteger(value.p) || value.p < 1 || value.p > 8) return false;
  if (!Number.isInteger(value.keyLen) || value.keyLen !== 32) return false;
  return true;
}

function encodeArchive({ manifest, blobs, password, createdAt }) {
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = deriveKey(password, salt, KDF_PARAMS);
  const check = passwordCheck(key);
  const header = {
    version: BACKUP_FORMAT_VERSION,
    kdf: { ...KDF_PARAMS },
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    createdAt,
    check,
  };
  const payload = gzipSync(Buffer.from(JSON.stringify({ manifest, blobs }), 'utf8'));
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(headerAad(BACKUP_MAGIC, header));
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  const storedHeader = { ...header, authTag: tag.toString('base64') };
  const headerBytes = Buffer.from(JSON.stringify(storedHeader), 'utf8');
  const magicBytes = Buffer.from(BACKUP_MAGIC, 'ascii');
  const lengthBytes = Buffer.alloc(4);
  lengthBytes.writeUInt32BE(headerBytes.length, 0);
  return Buffer.concat([magicBytes, lengthBytes, headerBytes, ciphertext]);
}

function fail(message) {
  return { ok: false, message };
}

function openArchive(filePath, password) {
  const checked = checkPassword(password);
  if (!checked.ok) return checked;
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return fail('Choose a backup file.');
  }
  let raw;
  try {
    raw = readFileSync(filePath);
  } catch {
    return fail('The backup file could not be read.');
  }
  const magicBytes = Buffer.from(BACKUP_MAGIC, 'ascii');
  if (raw.length < magicBytes.length + 4) return fail('This file is not a My Agent backup.');
  if (!raw.subarray(0, magicBytes.length).equals(magicBytes)) {
    return fail('This file is not a My Agent backup.');
  }
  const headerLength = raw.readUInt32BE(magicBytes.length);
  if (headerLength <= 0 || headerLength > 65536) return fail('This backup file is damaged.');
  const headerStart = magicBytes.length + 4;
  const headerEnd = headerStart + headerLength;
  if (headerEnd > raw.length) return fail('This backup file is damaged.');
  let header;
  try {
    header = JSON.parse(raw.subarray(headerStart, headerEnd).toString('utf8'));
  } catch {
    return fail('This backup file is damaged or was not made by My Agent.');
  }
  if (!isPlain(header) || header.version !== BACKUP_FORMAT_VERSION) {
    return fail('This backup file is damaged or was not made by My Agent.');
  }
  if (!checkKdf(header.kdf)) return fail('This backup file is damaged or was not made by My Agent.');
  if (typeof header.createdAt !== 'string' || Number.isNaN(Date.parse(header.createdAt))) {
    return fail('This backup file is damaged or was not made by My Agent.');
  }
  const salt = Buffer.from(String(header.salt || ''), 'base64');
  const iv = Buffer.from(String(header.iv || ''), 'base64');
  const tag = Buffer.from(String(header.authTag || ''), 'base64');
  if (salt.length !== 32 || iv.length !== 12 || tag.length !== 16) {
    return fail('This backup file is damaged.');
  }
  if (typeof header.check !== 'string' || header.check.length === 0) {
    return fail('This backup file is damaged.');
  }
  let key;
  try {
    key = deriveKey(password, salt, header.kdf);
  } catch {
    return fail('This backup file is damaged.');
  }
  const expectedCheck = Buffer.from(passwordCheck(key), 'base64');
  const storedCheck = Buffer.from(header.check, 'base64');
  if (storedCheck.length !== expectedCheck.length || !timingSafeEqual(storedCheck, expectedCheck)) {
    return fail('The password is not correct for this backup.');
  }
  const ciphertext = raw.subarray(headerEnd);
  let payload;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(headerAad(BACKUP_MAGIC, header));
    decipher.setAuthTag(tag);
    payload = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return fail('This backup file is damaged or was changed.');
  }
  let bundle;
  try {
    bundle = JSON.parse(gunzipSync(payload).toString('utf8'));
  } catch {
    return fail('This backup file is damaged or was changed.');
  }
  if (!isPlain(bundle) || !isPlain(bundle.manifest) || !isPlain(bundle.blobs)) {
    return fail('This backup file is damaged or was changed.');
  }
  const manifest = bundle.manifest;
  if (manifest.version !== BACKUP_FORMAT_VERSION) {
    return fail('This backup file was made by a newer version of My Agent.');
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    return fail('This backup file is damaged or was changed.');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length > MAX_MANIFEST_FILES) {
    return fail('This backup file is damaged or was changed.');
  }
  const sources = [];
  if (Array.isArray(manifest.sources)) {
    for (const name of manifest.sources) {
      if (!isSafeSourceName(name)) return fail('This backup has an unsafe entry path.');
      if (!sources.includes(name)) sources.push(name);
    }
  }
  const blobs = bundle.blobs;
  const blobKeys = Object.keys(blobs);
  if (blobKeys.length !== manifest.files.length) {
    return fail('This backup file is damaged or was changed.');
  }
  const seen = new Set();
  const files = [];
  let totalBytes = 0;
  for (const entry of manifest.files) {
    if (!isPlain(entry)) return fail('This backup file is damaged or was changed.');
    if (typeof entry.relPath !== 'string' || !isSafeRelPath(entry.relPath)) {
      return fail('This backup has an unsafe entry path.');
    }
    if (seen.has(entry.relPath)) return fail('This backup file is damaged or was changed.');
    seen.add(entry.relPath);
    const top = entry.relPath.split('/')[0];
    if (!isSafeSourceName(top)) return fail('This backup has an unsafe entry path.');
    if (sources.length && !sources.includes(top)) {
      return fail('This backup has an unsafe entry path.');
    }
    if (!Number.isInteger(entry.size) || entry.size < 0) {
      return fail('This backup file is damaged or was changed.');
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      return fail('This backup file is damaged or was changed.');
    }
    if (!Object.prototype.hasOwnProperty.call(blobs, entry.relPath)) {
      return fail('This backup file is damaged or was changed.');
    }
    const encoded = blobs[entry.relPath];
    if (typeof encoded !== 'string') return fail('This backup file is damaged or was changed.');
    const data = Buffer.from(encoded, 'base64');
    if (data.length !== entry.size) return fail('This backup file is damaged or was changed.');
    const actual = createHash('sha256').update(data).digest('hex');
    if (actual !== entry.sha256) return fail('This backup file is damaged or was changed.');
    totalBytes += data.length;
    files.push({ relPath: entry.relPath, size: entry.size, sha256: entry.sha256, data });
  }
  const derivedSources = [...new Set(files.map((item) => item.relPath.split('/')[0]))].sort();
  const finalSources = sources.length ? sources.slice().sort() : derivedSources;
  return {
    ok: true,
    header,
    manifest,
    files,
    sources: finalSources,
    createdAt: header.createdAt,
    fileCount: files.length,
    totalBytes,
    appVersion: typeof manifest.appVersion === 'string' ? manifest.appVersion : '',
  };
}

/**
 * Open, decrypt and check every file of one backup file. Never changes files.
 * @returns {{ ok: true, createdAt: string, fileCount: number, totalBytes: number, sources: string[] } | { ok: false, message: string }}
 */
export function verifyBackup(filePath, password) {
  const opened = openArchive(filePath, password);
  if (!opened.ok) return { ok: false, message: opened.message };
  return {
    ok: true,
    createdAt: opened.createdAt,
    fileCount: opened.fileCount,
    totalBytes: opened.totalBytes,
    sources: opened.sources,
  };
}

function formatStamp(date) {
  const iso = date.toISOString().slice(0, 19);
  return iso.replace('T', '-').replace(/:/g, '');
}

function nextBackupPath(destDir, now) {
  let existing = [];
  try {
    existing = readdirSync(destDir).filter(
      (name) => name.startsWith('my-agent-backup-') && name.endsWith(BACKUP_EXTENSION),
    );
  } catch {
    existing = [];
  }
  // Never reuse a pruned name inside the same second: stay after the newest file.
  const newest = existing.sort().at(-1) ?? '';
  let stampDate = new Date(now.getTime());
  for (let step = 0; step < 86400; step += 1) {
    const name = `my-agent-backup-${formatStamp(stampDate)}${BACKUP_EXTENSION}`;
    const target = join(destDir, name);
    if (name > newest && !existsSync(target)) return { name, path: target };
    stampDate = new Date(stampDate.getTime() + 1000);
  }
  return null;
}

function readState(destDir) {
  try {
    const parsed = JSON.parse(readFileSync(join(destDir, STATE_FILE_NAME), 'utf8'));
    return isPlain(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(destDir, state) {
  try {
    writeFileSync(join(destDir, STATE_FILE_NAME), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {
    // State metadata is helpful, not required for the backup itself.
  }
}

function pruneBackups(destDir, keepCount) {
  const count = Number.isInteger(keepCount) && keepCount >= 1 ? keepCount : DEFAULT_KEEP_COUNT;
  let names;
  try {
    names = readdirSync(destDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(BACKUP_EXTENSION))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
  const removed = [];
  for (const name of names.slice(count)) {
    try {
      rmSync(join(destDir, name), { force: true });
      removed.push(name);
    } catch {
      // Keep going: the next backup can try again.
    }
  }
  return removed;
}

/**
 * Build an encrypted backup, verify it at once, rename it into place, record
 * metadata and only then prune older backups beyond keepCount.
 */
export function createBackup({
  sources,
  destDir,
  password,
  keepCount = DEFAULT_KEEP_COUNT,
  appVersion = '0.0.0',
  verify = verifyBackup,
  now = new Date(),
} = {}) {
  const checked = checkPassword(password, { creating: true });
  if (!checked.ok) return fail(checked.message);
  if (typeof destDir !== 'string' || destDir.trim().length === 0) {
    return fail('Choose a backup folder.');
  }
  const folder = resolve(destDir);
  try {
    if (existsSync(folder) && !isExistingDir(folder)) return fail('The backup folder is not a folder.');
    mkdirSync(folder, { recursive: true });
  } catch {
    return fail('The backup folder could not be created.');
  }
  const count = Number.isInteger(keepCount) && keepCount >= 1 && keepCount <= MAX_KEEP_COUNT
    ? keepCount
    : null;
  if (count === null) return fail(`Keep between 1 and ${MAX_KEEP_COUNT} backups.`);
  if (!Array.isArray(sources) || sources.length === 0) {
    return fail('Choose what to back up.');
  }
  const cleanSources = [];
  for (const source of sources) {
    if (!isPlain(source) || !isSafeSourceName(source.name)) {
      return fail('A backup source name is not valid.');
    }
    if (typeof source.path !== 'string' || source.path.trim().length === 0) {
      return fail('A backup source folder is missing.');
    }
    if (cleanSources.some((item) => item.name === source.name)) {
      return fail('Each backup source needs a different name.');
    }
    cleanSources.push({ name: source.name.trim(), path: resolve(source.path) });
  }
  let files;
  try {
    files = collectFiles(cleanSources);
  } catch (error) {
    return fail(safeMessage(error, password));
  }
  if (files.length === 0) return fail('There is nothing to back up yet.');
  const createdAt = now.toISOString();
  const manifest = {
    version: BACKUP_FORMAT_VERSION,
    createdAt,
    appVersion: typeof appVersion === 'string' && appVersion ? appVersion.slice(0, 64) : '0.0.0',
    sources: cleanSources.map((item) => item.name),
    files: files.map((item) => ({ relPath: item.relPath, size: item.size, sha256: item.sha256 })),
  };
  const blobs = {};
  for (const item of files) blobs[item.relPath] = item.data.toString('base64');
  let archive;
  try {
    archive = encodeArchive({ manifest, blobs, password, createdAt });
  } catch (error) {
    return fail(safeMessage(error, password));
  }
  const planned = nextBackupPath(folder, now);
  if (!planned) return fail('The backup name could not be made.');
  const tmpPath = `${planned.path}.tmp`;
  try {
    writeFileSync(tmpPath, archive);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    return fail(safeMessage(error, password));
  }
  let verified;
  try {
    verified = verify(tmpPath, password);
  } catch (error) {
    verified = fail(safeMessage(error, password));
  }
  if (!verified || !verified.ok) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    const reason = verified && verified.message ? verified.message : 'The backup could not be verified.';
    const message = `The backup could not be verified. ${reason}`;
    const state = readState(folder);
    writeState(folder, {
      ...state,
      lastError: message,
    });
    return fail(message);
  }
  try {
    renameSync(tmpPath, planned.path);
  } catch (error) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    return fail(safeMessage(error, password));
  }
  const stat = statSync(planned.path);
  const verifiedAt = new Date().toISOString();
  const previous = readState(folder);
  const history = Array.isArray(previous.verified) ? previous.verified.filter(isPlain) : [];
  const verifiedList = [
    {
      file: planned.name,
      verifiedAt,
      size: stat.size,
      fileCount: verified.fileCount,
      totalBytes: verified.totalBytes,
    },
    ...history.filter((item) => item.file !== planned.name),
  ].slice(0, Math.max(count, 30));
  const state = {
    version: 1,
    lastVerifiedAt: verifiedAt,
    lastFile: planned.name,
    lastSize: stat.size,
    lastFileCount: verified.fileCount,
    lastTotalBytes: verified.totalBytes,
    lastError: null,
    verified: verifiedList,
  };
  writeState(folder, state);
  const removed = pruneBackups(folder, count);
  const remainingState = readState(folder);
  if (Array.isArray(remainingState.verified)) {
    const names = new Set(
      readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(BACKUP_EXTENSION))
        .map((entry) => entry.name),
    );
    writeState(folder, {
      ...remainingState,
      verified: remainingState.verified.filter((item) => isPlain(item) && names.has(item.file)),
    });
  }
  return {
    ok: true,
    file: planned.name,
    path: planned.path,
    size: stat.size,
    fileCount: verified.fileCount,
    totalBytes: verified.totalBytes,
    createdAt,
    verifiedAt,
    sources: verified.sources,
    removed,
  };
}

function normalizeTargets(targets) {
  const map = new Map();
  if (Array.isArray(targets)) {
    for (const item of targets) {
      if (!isPlain(item) || !isSafeSourceName(item.name)) {
        return fail('A restore target name is not valid.');
      }
      if (typeof item.path !== 'string' || item.path.trim().length === 0) {
        return fail('A restore folder is missing.');
      }
      const name = item.name.trim();
      if (map.has(name)) return fail('Each restore target needs a different name.');
      map.set(name, resolve(item.path));
    }
  } else if (isPlain(targets)) {
    for (const [rawName, target] of Object.entries(targets)) {
      if (!isSafeSourceName(rawName)) return fail('A restore target name is not valid.');
      if (typeof target !== 'string' || target.trim().length === 0) {
        return fail('A restore folder is missing.');
      }
      map.set(rawName.trim(), resolve(target));
    }
  } else {
    return fail('Choose where to restore your data.');
  }
  if (map.size === 0) return fail('Choose where to restore your data.');
  return { ok: true, map };
}

function movePath(from, to) {
  try {
    renameSync(from, to);
    return;
  } catch (error) {
    const code = error && error.code;
    if (!['EXDEV', 'EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'].includes(code)) throw error;
  }
  const info = lstatSync(from);
  if (info.isDirectory()) {
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
    return;
  }
  try {
    renameSync(from, to);
  } catch {
    copyFileSync(from, to);
    rmSync(from, { force: true });
  }
}

/**
 * Restore a backup after a full verify: stage files first, move current
 * folders aside, then move the staged files into place.
 */
export function restoreBackup({ filePath, password, targets, backupAsideDir } = {}) {
  const opened = openArchive(filePath, password);
  if (!opened.ok) return opened;
  if (typeof backupAsideDir !== 'string' || backupAsideDir.trim().length === 0) {
    return fail('Choose a folder for the data moved aside.');
  }
  const asideRoot = resolve(backupAsideDir);
  const checkedTargets = normalizeTargets(targets);
  if (!checkedTargets.ok) return checkedTargets;
  const targetMap = checkedTargets.map;
  for (const name of opened.sources) {
    if (!targetMap.has(name)) {
      return fail(`Choose where to restore the "${name}" data.`);
    }
  }
  try {
    mkdirSync(asideRoot, { recursive: true });
  } catch {
    return fail('The folder for data moved aside could not be created.');
  }
  const token = randomBytes(6).toString('hex');
  const staging = join(asideRoot, `.restore-staging-${token}`);
  try {
    mkdirSync(staging, { recursive: true });
  } catch {
    return fail('The restore could not start.');
  }
  const stagingRoot = resolve(staging);
  try {
    for (const file of opened.files) {
      const segments = file.relPath.split('/');
      const destination = resolve(stagingRoot, ...segments);
      const prefix = stagingRoot.endsWith(sep) ? stagingRoot : `${stagingRoot}${sep}`;
      if (destination !== stagingRoot && !destination.startsWith(prefix)) {
        throw new Error('This backup has an unsafe entry path.');
      }
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, file.data);
    }
  } catch (error) {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {}
    return fail(error && error.message === 'This backup has an unsafe entry path.'
      ? error.message
      : 'The backup could not be prepared for restore.');
  }
  const asideRun = join(asideRoot, `restore-${formatStamp(new Date())}-${token}`);
  const movedAside = [];
  const placed = [];
  try {
    mkdirSync(asideRun, { recursive: true });
    for (const name of opened.sources) {
      const target = targetMap.get(name);
      const staged = join(stagingRoot, name);
      const asidePath = join(asideRun, name);
      if (!staged.startsWith(stagingRoot)) throw new Error('unsafe staging path');
      if (existsSync(target)) {
        mkdirSync(dirname(asidePath), { recursive: true });
        movePath(target, asidePath);
        movedAside.push({ name, from: asidePath, to: target });
      }
      mkdirSync(dirname(target), { recursive: true });
      if (!existsSync(staged)) continue;
      movePath(staged, target);
      placed.push({ name, from: staged, to: target });
    }
  } catch {
    try {
      for (const item of placed.reverse()) {
        if (existsSync(item.to)) movePath(item.to, item.from);
      }
      for (const item of movedAside.reverse()) {
        if (existsSync(item.from)) {
          rmSync(item.to, { recursive: true, force: true });
          movePath(item.from, item.to);
        }
      }
    } catch {}
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {}
    return fail('The restore did not finish. Your earlier data was kept and put back.');
  }
  try {
    rmSync(staging, { recursive: true, force: true });
  } catch {}
  return {
    ok: true,
    restoredFiles: opened.files.map((item) => item.relPath),
    restoredCount: opened.files.length,
    asideDir: asideRun,
    needsRestart: true,
  };
}

/**
 * Verified backups in a folder, newest first.
 * @returns {Array<{ name: string, path: string, size: number, createdAt: string, verified: boolean, verifiedAt: string | null }>}
 */
export function listBackups(destDir) {
  if (typeof destDir !== 'string' || destDir.trim().length === 0) return [];
  const folder = resolve(destDir);
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const state = readState(folder);
  const verifiedAt = new Map();
  if (Array.isArray(state.verified)) {
    for (const item of state.verified) {
      if (isPlain(item) && typeof item.file === 'string') {
        verifiedAt.set(item.file, typeof item.verifiedAt === 'string' ? item.verifiedAt : null);
      }
    }
  }
  if (typeof state.lastFile === 'string' && typeof state.lastVerifiedAt === 'string') {
    verifiedAt.set(state.lastFile, state.lastVerifiedAt);
  }
  const list = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(BACKUP_EXTENSION)) continue;
    if (entry.name.endsWith('.tmp')) continue;
    if (!entry.name.startsWith('my-agent-backup-')) continue;
    const full = join(folder, entry.name);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    const at = verifiedAt.get(entry.name) || null;
    list.push({
      name: entry.name,
      path: full,
      size: info.size,
      createdAt: at || info.mtime.toISOString(),
      verified: Boolean(at),
      verifiedAt: at,
    });
  }
  list.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  return list;
}

export function defaultBackupConfig() {
  return {
    folder: '',
    nightlyEnabled: false,
    keepCount: DEFAULT_KEEP_COUNT,
    lastVerifiedAt: null,
    lastFile: null,
    lastError: null,
  };
}

function cleanConfig(value) {
  const base = defaultBackupConfig();
  if (!isPlain(value)) return base;
  if (typeof value.folder === 'string' && value.folder.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value.folder)) {
    base.folder = value.folder;
  }
  if (typeof value.nightlyEnabled === 'boolean') base.nightlyEnabled = value.nightlyEnabled;
  if (
    Number.isInteger(value.keepCount) &&
    value.keepCount >= 1 &&
    value.keepCount <= MAX_KEEP_COUNT
  ) {
    base.keepCount = value.keepCount;
  }
  if (typeof value.lastVerifiedAt === 'string' && !Number.isNaN(Date.parse(value.lastVerifiedAt))) {
    base.lastVerifiedAt = value.lastVerifiedAt;
  }
  if (
    typeof value.lastFile === 'string' &&
    value.lastFile.length > 0 &&
    value.lastFile.length <= 255 &&
    !/[\\/:\u0000-\u001f\u007f]/.test(value.lastFile)
  ) {
    base.lastFile = value.lastFile;
  }
  if (typeof value.lastError === 'string' && value.lastError.length <= MAX_TEXT) {
    base.lastError = value.lastError;
  }
  return base;
}

export function readBackupConfig(configPath) {
  if (typeof configPath !== 'string' || configPath.trim().length === 0) return defaultBackupConfig();
  try {
    return cleanConfig(JSON.parse(readFileSync(configPath, 'utf8')));
  } catch {
    return defaultBackupConfig();
  }
}

const CONFIG_KEYS = [
  'folder',
  'nightlyEnabled',
  'keepCount',
  'lastVerifiedAt',
  'lastFile',
  'lastError',
];

/**
 * Merge and save the backup config. A password is never accepted or stored.
 */
export function saveBackupConfig(configPath, patch) {
  if (typeof configPath !== 'string' || configPath.trim().length === 0) {
    return fail('The settings file path is missing.');
  }
  if (!isPlain(patch)) return fail('The backup setting is not valid.');
  for (const key of Object.keys(patch)) {
    if (/pass(word|phrase|code)/i.test(key)) {
      return fail('The backup password is never saved.');
    }
    if (!CONFIG_KEYS.includes(key)) return fail('One backup setting is not allowed.');
  }
  const next = readBackupConfig(configPath);
  if (patch.folder !== undefined) {
    if (typeof patch.folder !== 'string' || patch.folder.length > 1024 || /[\u0000-\u001f\u007f]/.test(patch.folder)) {
      return fail('Choose a valid backup folder.');
    }
    const folder = patch.folder.trim();
    if (folder && !isAbsolute(folder)) return fail('Choose a full backup folder path.');
    next.folder = folder;
  }
  if (patch.nightlyEnabled !== undefined) {
    if (typeof patch.nightlyEnabled !== 'boolean') return fail('Nightly backup must be on or off.');
    next.nightlyEnabled = patch.nightlyEnabled;
  }
  if (patch.keepCount !== undefined) {
    if (!Number.isInteger(patch.keepCount) || patch.keepCount < 1 || patch.keepCount > MAX_KEEP_COUNT) {
      return fail(`Keep between 1 and ${MAX_KEEP_COUNT} backups.`);
    }
    next.keepCount = patch.keepCount;
  }
  if (patch.lastVerifiedAt !== undefined) {
    if (
      patch.lastVerifiedAt !== null &&
      (typeof patch.lastVerifiedAt !== 'string' || Number.isNaN(Date.parse(patch.lastVerifiedAt)))
    ) {
      return fail('The last backup time is not valid.');
    }
    next.lastVerifiedAt = patch.lastVerifiedAt;
  }
  if (patch.lastFile !== undefined) {
    if (
      patch.lastFile !== null &&
      (typeof patch.lastFile !== 'string' ||
        patch.lastFile.length === 0 ||
        patch.lastFile.length > 255 ||
        /[\\/:\u0000-\u001f\u007f]/.test(patch.lastFile))
    ) {
      return fail('The last backup file name is not valid.');
    }
    next.lastFile = patch.lastFile;
  }
  if (patch.lastError !== undefined) {
    if (patch.lastError !== null && (typeof patch.lastError !== 'string' || patch.lastError.length > MAX_TEXT)) {
      return fail('The backup error text is not valid.');
    }
    next.lastError = patch.lastError;
  }
  const target = resolve(configPath);
  try {
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(cleanConfig(next), null, 2)}\n`, 'utf8');
    renameSync(tmp, target);
  } catch {
    return fail('The backup settings could not be saved.');
  }
  return { ok: true, config: cleanConfig(next) };
}

/**
 * Read the backup metadata in the configured folder for pre-update checks.
 */
export function preUpdateBackupStatus({ appData, testProfile = false } = {}) {
  const profileName = testProfile ? 'My Agent Setup Test' : 'MyAgent';
  if (typeof appData !== 'string' || appData.trim().length === 0) {
    return { configured: false, ok: false, line: 'Backup is not set up.' };
  }
  const configPath = join(appData, profileName, CONFIG_FILE_NAME);
  const config = readBackupConfig(configPath);
  if (!config.folder) {
    return { configured: false, ok: false, line: 'Backup folder is not set.' };
  }
  if (!config.lastFile || !config.lastVerifiedAt) {
    return {
      configured: true,
      ok: false,
      folder: config.folder,
      line: 'No verified backup is recorded yet.',
    };
  }
  const backupPath = join(config.folder, config.lastFile);
  const exists = isExistingFile(backupPath);
  return {
    configured: true,
    ok: exists,
    folder: config.folder,
    file: config.lastFile,
    lastVerifiedAt: config.lastVerifiedAt,
    line: exists
      ? `Last verified backup: ${config.lastFile}.`
      : 'The last backup file was not found.',
  };
}

export default {
  BACKUP_MAGIC,
  BACKUP_EXTENSION,
  DEFAULT_KEEP_COUNT,
  MIN_PASSWORD_LENGTH,
  KDF_PARAMS,
  createBackup,
  verifyBackup,
  restoreBackup,
  listBackups,
  readBackupConfig,
  saveBackupConfig,
  defaultBackupConfig,
  isSafeRelPath,
  isSafeSourceName,
  preUpdateBackupStatus,
};
