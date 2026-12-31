// TASK-2Q: encrypted backup and restore on Windows.
// Tests the real engine round trip (nested folders, binary and Persian text),
// wrong password, one-byte tampering, malicious paths, retention, password
// storage, pre-update status, IPC/preload/bridge wiring and route registration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import fs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { appRoot, nodDir } from './helpers.mjs';

const backupModule = pathToFileURL(path.join(appRoot, 'app', 'backup.mjs')).href;
const updateModule = pathToFileURL(path.join(appRoot, 'updater', 'update.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(nodeOs.tmpdir(), prefix));
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // A Windows handle can stay open for a moment.
  }
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

function makeArchive(filePath, relPath, data, password) {
  const BACKUP_MAGIC = 'MYAGENTBKP01';
  const kdf = { name: 'scrypt', N: 32768, r: 8, p: 1, keyLen: 32 };
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = scryptSync(password, salt, kdf.keyLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: 128 * 1024 * 1024,
  });
  const createdAt = '2026-12-31T00:00:00.000Z';
  const sha256 = createHash('sha256').update(data).digest('hex');
  const manifest = {
    version: 1,
    createdAt,
    appVersion: '9.9.9',
    sources: ['profile'],
    files: [{ relPath, size: data.length, sha256 }],
  };
  const blobs = { [relPath]: data.toString('base64') };
  const check = createHmac('sha256', key)
    .update('MYAGENTBKP01-password-check', 'utf8')
    .digest()
    .subarray(0, 16)
    .toString('base64');
  const header = {
    version: 1,
    kdf,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    createdAt,
    check,
  };
  const aad = Buffer.from(
    [
      BACKUP_MAGIC,
      String(header.version),
      `${kdf.name}:${kdf.N}:${kdf.r}:${kdf.p}:${kdf.keyLen}`,
      header.salt,
      header.iv,
      header.createdAt,
      header.check,
    ].join('\n'),
    'utf8',
  );
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const payload = gzipSync(Buffer.from(JSON.stringify({ manifest, blobs }), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const stored = { ...header, authTag: cipher.getAuthTag().toString('base64') };
  const headerBytes = Buffer.from(JSON.stringify(stored), 'utf8');
  const lengthBytes = Buffer.alloc(4);
  lengthBytes.writeUInt32BE(headerBytes.length, 0);
  fs.writeFileSync(
    filePath,
    Buffer.concat([Buffer.from(BACKUP_MAGIC, 'ascii'), lengthBytes, headerBytes, ciphertext]),
  );
}

function makeSources(base) {
  const profile = path.join(base, 'profile');
  const phone = path.join(base, 'phone-access');
  const persian = 'سلام دنیا، این یک یادداشت است.';
  const binary = Buffer.from([0, 1, 2, 3, 254, 255, 128, 64, 0, 10, 13]);
  const settings = JSON.stringify({ theme: 'dark', name: 'سارا' });
  write(path.join(profile, 'chats', 'chat.json'), JSON.stringify({ text: persian }));
  write(path.join(profile, 'memory', 'notes.md'), persian);
  write(path.join(profile, 'files', 'image.bin'), binary);
  write(path.join(profile, 'settings.json'), settings);
  write(path.join(phone, 'my-apps', 'my-apps.db'), Buffer.concat([Buffer.from('SQLite'), binary]));
  write(path.join(phone, 'phones.json'), JSON.stringify({ phones: [{ name: 'Phone' }] }));
  // All of these are volatile, unsafe or runtime files and must be skipped.
  write(path.join(profile, 'chat.lock'), 'lock');
  write(path.join(profile, 'logs', 'startup.log'), 'log');
  write(path.join(profile, 'draft.tmp'), 'tmp');
  write(path.join(profile, 'Cache', 'entry.bin'), 'cache');
  write(path.join(profile, 'GPUCache', 'gpu.bin'), 'gpu');
  write(path.join(profile, 'Code Cache', 'code.bin'), 'code');
  write(path.join(profile, 'chrome-bridge.token'), 'secret token');
  write(path.join(profile, 'node_modules', 'pkg', 'index.js'), 'module');
  write(path.join(profile, '.env'), 'KEY=value');
  write(path.join(profile, 'my-apps.key'), 'key text');
  write(path.join(phone, 'my-apps', 'my-apps.lock'), 'lock');
  return {
    sources: [
      { name: 'profile', path: profile },
      { name: 'phone-access', path: phone },
    ],
    profile,
    phone,
    persian,
    binary,
    expectedFiles: [
      'phone-access/my-apps/my-apps.db',
      'phone-access/phones.json',
      'profile/chats/chat.json',
      'profile/files/image.bin',
      'profile/memory/notes.md',
      'profile/settings.json',
    ],
    expectedBytes:
      Buffer.byteLength(JSON.stringify({ text: persian })) +
      Buffer.byteLength(persian) +
      binary.length +
      Buffer.byteLength(settings) +
      ('SQLite'.length + binary.length) +
      Buffer.byteLength(JSON.stringify({ phones: [{ name: 'Phone' }] })),
  };
}

test('backup engine encrypts, verifies and restores nested, binary and Persian files', async () => {
  const { createBackup, verifyBackup, restoreBackup, listBackups } = await import(backupModule);
  const base = tempDir('myagent-bkp-roundtrip-');
  try {
    const fixture = makeSources(base);
    const dest = path.join(base, 'backups');
    const password = 'My strong backup pass 1';
    const made = createBackup({
      sources: fixture.sources,
      destDir: dest,
      password,
      keepCount: 7,
      appVersion: '9.9.9',
    });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.match(made.file, /^my-agent-backup-\d{4}-\d{2}-\d{2}-\d{6}\.myagent-backup$/);
    assert.equal(fs.existsSync(made.path), true);
    assert.equal(made.fileCount, fixture.expectedFiles.length);
    assert.equal(made.totalBytes, fixture.expectedBytes);
    assert.deepEqual(made.sources, ['phone-access', 'profile']);

    const raw = fs.readFileSync(made.path);
    assert.equal(raw.subarray(0, 12).toString('ascii'), 'MYAGENTBKP01');
    assert.equal(raw.includes(Buffer.from(password, 'utf8')), false, 'the password must not be stored');
    assert.equal(raw.includes(Buffer.from('سلام', 'utf8')), false, 'file text must be encrypted');

    const checked = verifyBackup(made.path, password);
    assert.deepEqual(checked, {
      ok: true,
      createdAt: made.createdAt,
      fileCount: fixture.expectedFiles.length,
      totalBytes: fixture.expectedBytes,
      sources: ['phone-access', 'profile'],
    });

    const listed = listBackups(dest);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, made.file);
    assert.equal(listed[0].size, made.size);
    assert.equal(listed[0].verified, true);
    assert.ok(Date.parse(listed[0].createdAt) > 0);

    const restoredProfile = path.join(base, 'restored', 'profile');
    const restoredPhone = path.join(base, 'restored', 'phone-access');
    write(path.join(restoredProfile, 'chats', 'chat.json'), 'old data');
    const aside = path.join(base, 'aside');
    const restored = restoreBackup({
      filePath: made.path,
      password,
      targets: [
        { name: 'profile', path: restoredProfile },
        { name: 'phone-access', path: restoredPhone },
      ],
      backupAsideDir: aside,
    });
    assert.equal(restored.ok, true, JSON.stringify(restored));
    assert.equal(restored.needsRestart, true);
    assert.equal(restored.restoredCount, fixture.expectedFiles.length);
    assert.deepEqual([...restored.restoredFiles].sort(), fixture.expectedFiles);
    assert.equal(fs.existsSync(restored.asideDir), true);

    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(restoredProfile, 'chats', 'chat.json'), 'utf8')),
      { text: fixture.persian },
    );
    assert.equal(fs.readFileSync(path.join(restoredProfile, 'memory', 'notes.md'), 'utf8'), fixture.persian);
    assert.deepEqual(fs.readFileSync(path.join(restoredProfile, 'files', 'image.bin')), fixture.binary);
    assert.deepEqual(
      fs.readFileSync(path.join(restoredPhone, 'my-apps', 'my-apps.db')),
      Buffer.concat([Buffer.from('SQLite'), fixture.binary]),
    );
    // Old data was moved aside, not deleted.
    let asideCopies = [];
    const walk = (folder) => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === 'chat.json') asideCopies.push(full);
      }
    };
    walk(restored.asideDir);
    assert.equal(
      asideCopies.some((file) => fs.readFileSync(file, 'utf8') === 'old data'),
      true,
      'the earlier chat file must be kept in the aside folder',
    );
    // Volatile and unsafe files were not included and are not restored.
    for (const skipped of [
      'chat.lock',
      'logs/startup.log',
      'draft.tmp',
      'Cache/entry.bin',
      'GPUCache/gpu.bin',
      'Code Cache/code.bin',
      'chrome-bridge.token',
      'node_modules/pkg/index.js',
      '.env',
      'my-apps.key',
    ]) {
      assert.equal(fs.existsSync(path.join(restoredProfile, skipped)), false, `${skipped} must be skipped`);
    }
    assert.equal(fs.existsSync(path.join(restoredPhone, 'my-apps', 'my-apps.lock')), false);
  } finally {
    cleanup(base);
  }
});

test('a wrong password and a single changed byte are refused with plain words', async () => {
  const { createBackup, verifyBackup, restoreBackup } = await import(backupModule);
  const base = tempDir('myagent-bkp-wrong-');
  try {
    const fixture = makeSources(base);
    const dest = path.join(base, 'backups');
    const password = 'correct horse battery';
    const made = createBackup({
      sources: fixture.sources,
      destDir: dest,
      password,
    });
    assert.equal(made.ok, true);

    const wrong = verifyBackup(made.path, 'not the right pass');
    assert.equal(wrong.ok, false);
    assert.match(wrong.message, /password is not correct/i);
    assert.equal(wrong.message.includes(password), false);

    const target = path.join(base, 'target', 'profile');
    write(path.join(target, 'keep.txt'), 'keep me');
    const wrongRestore = restoreBackup({
      filePath: made.path,
      password: 'not the right pass',
      targets: [{ name: 'profile', path: target }],
      backupAsideDir: path.join(base, 'aside'),
    });
    assert.equal(wrongRestore.ok, false);
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'keep me');

    const tampered = path.join(base, 'tampered.myagent-backup');
    const bytes = fs.readFileSync(made.path);
    bytes[bytes.length - 1] ^= 0x01;
    fs.writeFileSync(tampered, bytes);
    const bad = verifyBackup(tampered, password);
    assert.equal(bad.ok, false);
    assert.match(bad.message, /damaged or was changed/i);
    const tamperRestore = restoreBackup({
      filePath: tampered,
      password,
      targets: [{ name: 'profile', path: target }],
      backupAsideDir: path.join(base, 'aside'),
    });
    assert.equal(tamperRestore.ok, false);
    assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'keep me');

    const badMagic = path.join(base, 'bad-magic.myagent-backup');
    const other = Buffer.from(bytes);
    other[0] = 0x58;
    fs.writeFileSync(badMagic, other);
    const magic = verifyBackup(badMagic, password);
    assert.equal(magic.ok, false);
    assert.match(magic.message, /not a My Agent backup/i);

    const shortFile = path.join(base, 'short.myagent-backup');
    fs.writeFileSync(shortFile, 'MYAGENT');
    const short = verifyBackup(shortFile, password);
    assert.equal(short.ok, false);
    assert.match(short.message, /not a My Agent backup|damaged/i);
  } finally {
    cleanup(base);
  }
});

test('malicious path entries are refused without writing outside the target', async () => {
  const { verifyBackup, restoreBackup, isSafeRelPath } = await import(backupModule);
  assert.equal(isSafeRelPath('profile/chats/chat.json'), true);
  assert.equal(isSafeRelPath('profile/یادداشت.txt'), true);
  for (const badPath of [
    '../evil',
    'C:\\evil',
    '\\\\server\\share',
    '/etc/passwd',
    'profile/../../escape',
    'profile\\..\\evil',
    'profile\\evil',
    'C:/evil',
    'profile/bad\u0000name',
    'profile/bad\u0001name',
    'profile//empty',
    './profile/file',
  ]) {
    assert.equal(isSafeRelPath(badPath), false, `${badPath} must be unsafe`);
  }

  const base = tempDir('myagent-bkp-paths-');
  try {
    const target = path.join(base, 'target', 'profile');
    write(path.join(target, 'sentinel.txt'), 'untouched');
    const aside = path.join(base, 'aside');
    let index = 0;
    for (const badPath of [
      '../evil',
      'C:\\evil',
      '\\\\server\\share',
      '/etc/passwd',
      'profile/../../escape',
      'profile\\..\\evil',
      'profile/bad\u0000name',
    ]) {
      index += 1;
      const file = path.join(base, `bad-${index}.myagent-backup`);
      makeArchive(file, badPath, Buffer.from('evil content'), 'password123');
      const checked = verifyBackup(file, 'password123');
      assert.equal(checked.ok, false, `${badPath} must be refused by verify`);
      assert.match(checked.message, /unsafe entry path/i);
      const restored = restoreBackup({
        filePath: file,
        password: 'password123',
        targets: [{ name: 'profile', path: target }],
        backupAsideDir: aside,
      });
      assert.equal(restored.ok, false, `${badPath} must be refused by restore`);
      assert.equal(fs.existsSync(path.join(base, 'evil')), false, 'no file outside the target');
      assert.equal(fs.existsSync(path.join(base, 'target', 'evil')), false, 'no escaped file');
      assert.equal(fs.existsSync(path.join(base, 'escape')), false, 'no escaped file');
      assert.equal(fs.readFileSync(path.join(target, 'sentinel.txt'), 'utf8'), 'untouched');
    }
  } finally {
    cleanup(base);
  }
});

test('retention keeps the last 7 verified backups and never prunes when a new backup fails', async () => {
  const { createBackup, listBackups } = await import(backupModule);
  const base = tempDir('myagent-bkp-keep-');
  try {
    const profile = path.join(base, 'profile');
    const dest = path.join(base, 'backups');
    write(path.join(profile, 'chat.txt'), 'hello');
    const sources = [{ name: 'profile', path: profile }];
    const password = 'retention-password';
    const names = [];
    for (let index = 0; index < 9; index += 1) {
      write(path.join(profile, 'chat.txt'), `hello ${index}`);
      const made = createBackup({
        sources,
        destDir: dest,
        password,
        keepCount: 7,
        appVersion: '1.0.0',
      });
      assert.equal(made.ok, true, JSON.stringify(made));
      names.push(made.file);
    }
    assert.equal(new Set(names).size, 9, 'each backup needs its own file name');
    const listed = listBackups(dest);
    assert.equal(listed.length, 7);
    assert.equal(fs.existsSync(path.join(dest, names[0])), false, 'the oldest backups are pruned');
    assert.equal(fs.existsSync(path.join(dest, names[1])), false);
    for (const name of names.slice(2)) {
      assert.equal(fs.existsSync(path.join(dest, name)), true, `${name} must stay`);
    }

    const before = fs.readdirSync(dest).filter((name) => name.endsWith('.myagent-backup')).sort();
    const failed = createBackup({
      sources,
      destDir: dest,
      password,
      keepCount: 7,
      verify: () => ({ ok: false, message: 'Simulated check failure.' }),
    });
    assert.equal(failed.ok, false);
    assert.match(failed.message, /could not be verified/i);
    const after = fs.readdirSync(dest).filter((name) => name.endsWith('.myagent-backup')).sort();
    assert.deepEqual(after, before, 'a failed backup must not prune older backups');
    assert.deepEqual(
      fs.readdirSync(dest).filter((name) => name.endsWith('.tmp')),
      [],
      'the temporary file must be removed',
    );
    const state = JSON.parse(fs.readFileSync(path.join(dest, 'backup-state.json'), 'utf8'));
    assert.match(state.lastError, /Simulated check failure/);
    assert.equal(state.lastFile, names[8], 'the last verified file stays recorded');
  } finally {
    cleanup(base);
  }
});

test('the password is never stored in state, config or metadata', async () => {
  const { createBackup, saveBackupConfig, readBackupConfig, verifyBackup, listBackups } =
    await import(backupModule);
  const { preUpdateBackupStatus, recordPreUpdateBackup } = await import(updateModule);
  const base = tempDir('myagent-bkp-secret-');
  try {
    const profile = path.join(base, 'profile');
    const dest = path.join(base, 'backups');
    const configFile = path.join(base, 'appdata', 'MyAgent', 'backup-config.json');
    write(path.join(profile, 'chat.txt'), 'hello');
    const password = 'Secret-Password-9876';
    const made = createBackup({
      sources: [{ name: 'profile', path: profile }],
      destDir: dest,
      password,
    });
    assert.equal(made.ok, true);
    assert.equal(JSON.stringify(made).includes(password), false);
    const saved = saveBackupConfig(configFile, {
      folder: dest,
      nightlyEnabled: true,
      keepCount: 5,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(Object.keys(saved.config).sort(), [
      'folder',
      'keepCount',
      'lastError',
      'lastFile',
      'lastVerifiedAt',
      'nightlyEnabled',
    ]);
    const refused = saveBackupConfig(configFile, { password });
    assert.equal(refused.ok, false);
    assert.match(refused.message, /password is never saved/i);

    const stateText = fs.readFileSync(path.join(dest, 'backup-state.json'), 'utf8');
    const configText = fs.readFileSync(configFile, 'utf8');
    const state = JSON.parse(stateText);
    const config = JSON.parse(configText);
    assert.equal(stateText.includes(password), false);
    assert.equal(configText.includes(password), false);
    assert.equal(Object.hasOwn(state, 'password'), false);
    assert.equal(Object.hasOwn(config, 'password'), false);
    assert.equal(
      JSON.stringify(verifyBackup(made.path, password)).includes(password),
      false,
    );
    assert.equal(JSON.stringify(listBackups(dest)).includes(password), false);
    assert.equal(JSON.stringify(readBackupConfig(configFile)).includes(password), false);

    const badDest = path.join(base, 'not-a-folder');
    fs.writeFileSync(badDest, 'file');
    const bad = createBackup({
      sources: [{ name: 'profile', path: profile }],
      destDir: badDest,
      password,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.message.includes(password), false);

    // Pre-update helper reads only metadata and never a password.
    const status = preUpdateBackupStatus({ appData: path.join(base, 'appdata') });
    assert.equal(status.configured, true);
    assert.equal(status.ok, true);
    assert.equal(status.file, made.file);
    assert.match(status.line, /Last verified backup/);
    assert.equal(status.line.includes(password), false);
    const recorded = recordPreUpdateBackup({ appData: path.join(base, 'appdata') });
    assert.equal(recorded.ok, true);
    const beforeUpdate = fs.readFileSync(
      path.join(base, 'appdata', 'MyAgent', 'backup-before-update.json'),
      'utf8',
    );
    assert.match(beforeUpdate, /Last verified backup/);
    assert.equal(beforeUpdate.includes(password), false);
  } finally {
    cleanup(base);
  }
});

test('IPC, preload, bridge and Settings > Backup & restore are wired; no user text says Nod', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(main, /import \{\n  createBackup,\n  verifyBackup,\n  restoreBackup,/);
  assert.match(main, /from '\.\/myagent\/backup\.mjs';/);
  for (const channel of [
    'status',
    'choose-folder',
    'choose-file',
    'save-config',
    'run',
    'verify',
    'restore',
  ]) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('myagent:backup:${channel}', async \\(event(?:, [^)]+)?\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `missing sender-checked handler for ${channel}`,
    );
  }
  assert.match(main, /properties: \['openDirectory', 'createDirectory'\]/);
  assert.match(main, /filters: \[\{ name: 'My Agent backup', extensions: \['myagent-backup'\] \}\]/);
  assert.match(main, /if \(payload\.confirmed !== true\)/);
  assert.match(main, /password = '';/);
  assert.ok((main.match(/password = '';/g) || []).length >= 3, 'each password use is cleared');
  assert.match(main, /restoredFiles: result\.restoredFiles,/);
  assert.match(main, /needsRestart: true/);

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /backup: \{\n    status: \(\) => invoke\('myagent:backup:status'\),\n    chooseFolder: \(\) => invoke\('myagent:backup:choose-folder'\),\n    chooseFile: \(\) => invoke\('myagent:backup:choose-file'\),\n    saveConfig: \(patch\) => invoke\('myagent:backup:save-config', patch\),\n    run: \(payload\) => invoke\('myagent:backup:run', payload\),\n    verify: \(payload\) => invoke\('myagent:backup:verify', payload\),\n    restore: \(payload\) => invoke\('myagent:backup:restore', payload\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'backup?: {',
    'export async function myAgentBackupStatus',
    'export async function myAgentBackupChooseFolder',
    'export async function myAgentBackupChooseFile',
    'export async function myAgentBackupSaveConfig',
    'export async function myAgentBackupRun',
    'export async function myAgentBackupVerify',
    'export async function myAgentBackupRestore',
    'confirmPassword?: string',
    'confirmed: boolean',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }

  const page = read('src/web/pages/backup.tsx');
  for (const needed of [
    'Backup & restore',
    'Choose folder',
    'Nightly backup',
    'Back up now',
    'Confirm password',
    'Verify a backup file',
    'Verify backup',
    'Restore a backup file',
    'Restore backup',
    'Verify a backup file',
    'moved aside',
    'My Agent will restart',
    'role="alertdialog"',
    'dir="auto"',
    "type=\"password\"",
    'minLength={8}',
    'Verified',
    'myAgentBackupStatus',
    'myAgentBackupChooseFolder',
    'myAgentBackupChooseFile',
    'myAgentBackupSaveConfig',
    'myAgentBackupRun',
    'myAgentBackupVerify',
    'myAgentBackupRestore',
    'confirmed: true',
  ]) {
    assert.ok(page.includes(needed), `backup page is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b/.test(page), false, 'the backup page must have no TODO');
  assert.equal(/\bNod\b/.test(page), false, 'the backup page must not say Nod');
  const css = read('src/web/pages/backup.css');
  assert.match(css, /\.backup-settings/);
  assert.match(css, /--color-bg-raised/);
  assert.match(css, /--color-text-secondary/);

  const backupEngine = fs.readFileSync(path.join(appRoot, 'app', 'backup.mjs'), 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(backupEngine), false, 'the engine must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(backupEngine), false, 'the engine must not carry old names');
  for (const needed of ['scryptSync', 'aes-256-gcm', 'gzipSync', 'gunzipSync', 'MYAGENTBKP01']) {
    assert.ok(backupEngine.includes(needed), `backup engine is missing: ${needed}`);
  }

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/settings/backup'], 'Settings > Backup & restore');
  assert.ok(groups.settings.includes('/settings/backup'), 'settings group must include the route');
  assert.ok(groups.workspace.includes('/settings/backup'), 'workspace routes must include it');
  const sections = read('src/web/lib/settings-sections.ts');
  assert.match(sections, /'\/settings\/backup': 'backup'/);
  const nav = read('src/web/components/settings-nav.tsx');
  assert.match(nav, /backup: FileArchive/);
  const menu = read('src/web/components/account-menu.tsx');
  assert.match(menu, /\| 'Backup & restore'/);
  const accountSettings = read('src/web/components/account-settings.tsx');
  assert.match(accountSettings, /import \{ BackupSettings \} from '\.\.\/pages\/backup';/);
  assert.match(accountSettings, /hidden=\{section !== 'backup'\}/);
  assert.match(accountSettings, /<BackupSettings \/>/);
  const title = read('src/web/components/page-title.tsx');
  assert.match(title, /'\/settings\/backup':/);
  const navigation = read('src/web/lib/navigation.ts');
  assert.match(navigation, /'\/settings\/backup': '0'/);
  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /import\('\.\/pages\/backup'\)/);
  assert.match(workspace, /path === '\/settings\/backup' && <BackupSettings \/>/);
  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'pages', 'backup.css')), true);

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(check.indexOf('const myagentParts = ['), check.indexOf('for (const part of myagentParts)'));
  assert.match(partsBlock, /'backup\.mjs'/, 'check.mjs must require backup.mjs in the packaged main process');
  assert.equal(
    fs.existsSync(path.join(nodDir(), 'desktop', 'main', 'myagent', 'backup.mjs')),
    true,
    'backup.mjs must be copied into the prepared main process',
  );

  const updateScript = fs.readFileSync(path.join(appRoot, 'updater', 'update.ps1'), 'utf8');
  assert.equal(/[^\x00-\x7F]/.test(updateScript), false, 'update.ps1 must be plain ASCII');
  assert.match(updateScript, /Get-PreUpdateBackupStatus/);
  assert.match(updateScript, /backup-config\.json/);
  assert.match(updateScript, /backup-before-update\.json/);
  const updateHelper = fs.readFileSync(path.join(appRoot, 'updater', 'update.mjs'), 'utf8');
  assert.equal(/[^\x00-\x7F]/.test(updateHelper), false, 'update.mjs must be plain ASCII');
  assert.equal(/["']?password["']?\s*[:=]/i.test(updateHelper), false, 'the updater helper must not store or pass a password');
});
