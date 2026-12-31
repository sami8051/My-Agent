import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createPhones, hashToken, senderOfRequest } from '../phones.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phones-test-'));
  return { dir, file: path.join(dir, 'phones.json') };
}

function finish(dir, phones) {
  phones.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test('add returns a 43 character key and keeps only its SHA-256', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    assert.equal(phones.codeTtlMs, 10 * 60 * 1000);
    assert.equal(phones.lastSeenIntervalMs, 60 * 1000);
    const added = phones.add('Pixel 9');
    assert.equal(added.token.length, 43);
    assert.equal(added.name, 'Pixel 9');
    assert.ok(Date.parse(added.expiresAt) - Date.parse(added.createdAt) === 10 * 60 * 1000);
    assert.equal(phones.list().length, 0, 'a pending code is not a phone yet');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes(added.token), 'the key must not be in the file');
    assert.ok(text.includes(hashToken(added.token).toString('hex')));
    assert.equal(phones.listPending().length, 1);
    assert.equal(phones.cancelPending(added.id), true);
    assert.equal(phones.listPending().length, 0);
    assert.equal(phones.authenticate(added.token, '1.1.1.1').ok, false);
  } finally {
    finish(dir, phones);
  }
});

test('a pending code ends after 10 minutes or when cancelled by its own function', async () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, codeTtlMs: 70, log: () => {} });
  try {
    const short = phones.add('Short code');
    const cancelled = phones.add('Cancelled code');
    assert.equal(cancelled.cancel(), true);
    assert.equal(phones.authenticate(cancelled.token, '1.1.1.2').ok, false);
    await sleep(140);
    assert.equal(phones.authenticate(short.token, '1.1.1.2').ok, false);
    assert.equal(phones.listPending().length, 0);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pending.length, 0);
  } finally {
    finish(dir, phones);
  }
});

test('confirm at the first right use, then rename, list, remove and the removed event', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, lastSeenIntervalMs: 1000, log: () => {} });
  try {
    const added = phones.add('New phone');
    assert.equal(phones.list().length, 0);
    const first = phones.authenticate(added.token, '2.2.2.2');
    assert.equal(first.ok, true);
    assert.equal(first.confirmedNow, true);
    assert.equal(first.phone.name, 'New phone');
    assert.equal(phones.list().length, 1);
    assert.equal(phones.listPending().length, 0);
    const second = phones.authenticate(added.token, '2.2.2.2');
    assert.equal(second.ok, true);
    assert.equal(second.confirmedNow, false);
    assert.equal(typeof phones.list()[0].lastSeen, 'string');
    assert.ok(!('hash' in phones.list()[0]));

    const renamed = phones.rename(added.id, '  Kitchen phone  ');
    assert.equal(renamed.name, 'Kitchen phone');
    assert.equal(phones.list()[0].name, 'Kitchen phone');
    assert.ok(fs.readFileSync(file, 'utf8').includes('Kitchen phone'));

    let removedId = null;
    phones.on('removed', (id) => { removedId = id; });
    assert.equal(phones.remove(added.id), true);
    assert.equal(removedId, added.id, 'removed is sent at once');
    assert.equal(phones.remove(added.id), false);
    assert.equal(phones.list().length, 0);
    assert.equal(phones.authenticate(added.token, '2.2.2.2').ok, false);
  } finally {
    finish(dir, phones);
  }
});

test('last seen is written at most once per interval', async () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, lastSeenIntervalMs: 150, log: () => {} });
  try {
    const added = phones.add('Pocket phone');
    phones.authenticate(added.token, '3.3.3.3');
    phones.authenticate(added.token, '3.3.3.3');
    phones.authenticate(added.token, '3.3.3.3');
    await sleep(60);
    const afterFirst = phones.stats().lastSeenWrites;
    assert.equal(afterFirst, 1, 'several uses in one interval give one write');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.phones[0].lastSeen, phones.list()[0].lastSeen);

    phones.authenticate(added.token, '3.3.3.3');
    phones.authenticate(added.token, '3.3.3.3');
    await sleep(60);
    assert.equal(phones.stats().lastSeenWrites, afterFirst, 'no extra write in the same interval');
    await sleep(180);
    assert.equal(phones.stats().lastSeenWrites, afterFirst + 1, 'one write in the next interval');
    const fresh = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(fresh.phones[0].lastSeen, phones.list()[0].lastSeen);
  } finally {
    finish(dir, phones);
  }
});

test('importKey takes over the present key as a phone and can be removed', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    const present = 'present-access-key-abcdefghijklmnopqrstuvwxyz';
    const first = phones.importKey(present, 'This PC');
    assert.equal(first.name, 'This PC');
    assert.equal(phones.list().length, 1);
    const again = phones.importKey(present, 'Another name');
    assert.equal(again.id, first.id);
    assert.equal(phones.list().length, 1);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes(present));
    assert.ok(text.includes(hashToken(present).toString('hex')));
    const auth = phones.authenticate(present, '4.4.4.4');
    assert.equal(auth.ok, true);
    assert.equal(auth.phone.id, first.id);
    assert.equal(phones.remove(first.id), true);
    assert.equal(phones.authenticate(present, '4.4.4.4').ok, false);
  } finally {
    finish(dir, phones);
  }
});

test('a damaged file is kept aside and reported, never silently emptied', () => {
  const { dir, file } = makeFile();
  const original = '{"version":1,"phones":[{"id":';
  fs.writeFileSync(file, original);
  const lines = [];
  const phones = createPhones({ file, log: (line) => lines.push(line) });
  try {
    assert.ok(phones.damaged, 'damage is reported');
    assert.notEqual(phones.damaged.path, file);
    assert.equal(fs.readFileSync(phones.damaged.path, 'utf8'), original);
    assert.ok(lines.some((line) => line.includes('damaged') && line.includes(phones.damaged.path)));
    assert.equal(phones.list().length, 0);
    phones.add('After damage');
    assert.ok(fs.existsSync(file));
    assert.equal(fs.readFileSync(phones.damaged.path, 'utf8'), original, 'the kept file is not changed');
  } finally {
    finish(dir, phones);
  }

  const bad = makeFile();
  fs.writeFileSync(bad.file, JSON.stringify({ version: 1, phones: [{ id: 'x', name: 'n', hash: 'not-a-hash', addedAt: new Date().toISOString() }] }));
  const badLines = [];
  const second = createPhones({ file: bad.file, log: (line) => badLines.push(line) });
  try {
    assert.ok(second.damaged);
    assert.ok(badLines.some((line) => line.includes('damaged')));
    assert.equal(second.list().length, 0);
  } finally {
    finish(bad.dir, second);
  }
});

test('atomic writes leave no temporary file behind', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    const added = phones.add('Atomic phone');
    phones.authenticate(added.token, '5.5.5.5');
    phones.rename(added.id, 'Renamed phone');
    phones.remove(added.id);
    const names = fs.readdirSync(dir);
    assert.deepEqual(names, ['phones.json']);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).phones.length, 0);
  } finally {
    finish(dir, phones);
  }
});

test('wrong keys pause per sender, the pause grows, and a right key is never locked out', async () => {
  const { dir, file } = makeFile();
  const phones = createPhones({
    file,
    wrongPauseBaseMs: 80,
    wrongPauseMaxMs: 500,
    lastSeenIntervalMs: 100000,
    log: () => {},
  });
  try {
    const added = phones.add('Owner');
    assert.equal(phones.authenticate('wrong-one', '6.6.6.1').status, 401);
    const paused = phones.authenticate('wrong-one', '6.6.6.1');
    assert.equal(paused.status, 429);
    assert.ok(paused.retryAfterMs > 0);
    const right = phones.authenticate(added.token, '6.6.6.1');
    assert.equal(right.ok, true, 'the right key works during the pause');
    assert.equal(phones.authenticate('another-wrong', '6.6.6.2').status, 401, 'another sender is not paused');

    assert.equal(phones.authenticate('x', '7.7.7.1').status, 401);
    await sleep(110);
    assert.equal(phones.authenticate('x', '7.7.7.1').status, 401);
    const secondPause = phones.authenticate('x', '7.7.7.1');
    assert.equal(secondPause.status, 429);
    await sleep(190);
    assert.equal(phones.authenticate('x', '7.7.7.1').status, 401);
    const thirdPause = phones.authenticate('x', '7.7.7.1');
    assert.equal(thirdPause.status, 429);
    assert.ok(thirdPause.retryAfterMs > secondPause.retryAfterMs, 'the pause grows');
  } finally {
    finish(dir, phones);
  }
});

test('ten wrong keys make one notice and the sender table stays bounded', () => {
  const { dir, file } = makeFile();
  const lines = [];
  const phones = createPhones({
    file,
    wrongPauseBaseMs: 0,
    wrongPauseMaxMs: 0,
    wrongAlertAfter: 10,
    maxSenders: 3,
    log: (line) => lines.push(line),
  });
  try {
    let events = 0;
    phones.on('notice', () => { events += 1; });
    for (let i = 0; i < 10; i += 1) {
      assert.equal(phones.authenticate('bad-key', '8.8.8.8').status, 401);
    }
    assert.equal(events, 1);
    const notices = phones.notices();
    assert.equal(notices.length, 1);
    assert.equal(notices[0].sender, '8.8.8.8');
    assert.equal(notices[0].count, 10);
    assert.ok(lines.some((line) => line.includes('10 wrong keys')));

    for (let i = 0; i < 8; i += 1) {
      phones.authenticate('bad-key', `9.9.9.${i}`);
      assert.ok(phones.rateLimitSize() <= 3, 'the sender table is bounded');
    }
    assert.ok(phones.rateLimitSize() <= 3);
  } finally {
    finish(dir, phones);
  }
});

test('no key or hash appears in the log', () => {
  const { dir, file } = makeFile();
  const lines = [];
  const phones = createPhones({ file, log: (line) => lines.push(line) });
  try {
    const added = phones.add('Log phone');
    phones.authenticate(added.token, '10.0.0.1');
    phones.authenticate('wrong-key-value', '10.0.0.2');
    phones.rename(added.id, 'Log phone 2');
    phones.remove(added.id);
    const all = lines.join('\n').toLowerCase();
    assert.ok(!all.includes(added.token.toLowerCase()));
    assert.ok(!all.includes(hashToken(added.token).toString('hex')));
    assert.ok(!all.includes('wrong-key-value'));
  } finally {
    finish(dir, phones);
  }
});

test('the sender address is the last X-Forwarded-For entry from the local proxy', () => {
  assert.equal(senderOfRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': 'spoofed, 198.51.100.7' } }), '198.51.100.7');
  assert.equal(senderOfRequest({ socket: { remoteAddress: '::ffff:10.0.0.5' }, headers: {} }), '10.0.0.5');
  assert.equal(senderOfRequest({ socket: { remoteAddress: '::1' }, headers: {} }), '::1');
});

function windowsAclEntries(file) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const out = execFileSync(path.join(root, 'System32', 'icacls.exe'), [file], { encoding: 'utf8', windowsHide: true });
  const entries = [];
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(.*?):((?:\([A-Z,]+\))+)$/.exec(line);
    if (match) entries.push({ principal: match[1].trim(), perms: match[2] });
  }
  return { out, entries };
}

function currentWindowsIdentity() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const who = execFileSync(path.join(root, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  const sidMatch = /"(S-1-[0-9-]+)"/.exec(who);
  const name = execFileSync(path.join(root, 'System32', 'whoami.exe'), [], { encoding: 'utf8', windowsHide: true }).trim();
  return { sid: sidMatch ? sidMatch[1] : '', name };
}

test('the phones file is limited to this Windows user', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    phones.add('Private phone');
    if (process.platform === 'win32') {
      const { out, entries } = windowsAclEntries(file);
      const identity = currentWindowsIdentity();
      assert.ok(!out.includes('(I)'), `inherited access must be removed: ${out}`);
      assert.ok(!out.includes('BUILTIN\\Users'));
      assert.ok(!out.includes('Everyone'));
      assert.ok(!out.includes('Administrators'));
      assert.equal(entries.length, 1, `only the current user is granted access: ${out}`);
      const principal = entries[0].principal.toLowerCase();
      assert.ok(
        (identity.sid && principal.includes(identity.sid.toLowerCase())) || principal.includes(identity.name.toLowerCase()),
        `the single grant is for the current user: ${entries[0].principal}`,
      );
    } else {
      assert.equal(fs.statSync(file).mode & 0o077, 0);
    }
  } finally {
    finish(dir, phones);
  }
});

test('invalid names and unknown phones are refused', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    assert.throws(() => phones.add(''));
    assert.throws(() => phones.add('   '));
    assert.throws(() => phones.add('a\u0000b'));
    assert.throws(() => phones.add('x'.repeat(61)));
    const added = phones.add('Good');
    phones.authenticate(added.token, '11.0.0.1');
    assert.throws(() => phones.rename(added.id, ''), /name/i);
    assert.throws(() => phones.rename('missing', 'Name'), /not found/i);
    assert.equal(phones.cancelPending('missing'), false);
    assert.equal(phones.get(added.id).name, 'Good');
  } finally {
    finish(dir, phones);
  }
});

test('a damaged file whose rename fails is still copied aside before a later write', () => {
  const { dir, file } = makeFile();
  const original = '{"version":1,"phones":[{"id":';
  fs.writeFileSync(file, original);
  const realRename = fs.renameSync;
  let failed = false;
  fs.renameSync = (from, to) => {
    if (from === file && String(to).includes('.damaged-') && !failed) {
      failed = true;
      const err = new Error('rename blocked');
      err.code = 'EACCES';
      throw err;
    }
    return realRename(from, to);
  };
  let phones = null;
  try {
    phones = createPhones({ file, log: () => {} });
    assert.equal(failed, true);
    assert.ok(phones.damaged, 'the damage is reported');
    assert.notEqual(phones.damaged.path, file);
    assert.equal(fs.readFileSync(phones.damaged.path, 'utf8'), original);
    phones.add('After copy');
    assert.equal(fs.readFileSync(phones.damaged.path, 'utf8'), original, 'the kept copy stays untouched');
  } finally {
    fs.renameSync = realRename;
    if (phones) finish(dir, phones);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('remove saves first, then changes memory and sends removed', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    const added = phones.add('Saved phone');
    assert.equal(phones.authenticate(added.token, 'a').ok, true);
    const realPersist = phones.persist.bind(phones);
    let sawPhoneDuringSave = false;
    let removedDuringSave = false;
    let saving = false;
    phones.on('removed', () => { if (saving) removedDuringSave = true; });
    phones.persist = (options) => {
      saving = true;
      sawPhoneDuringSave = Boolean(phones.get(added.id));
      const result = realPersist(options);
      saving = false;
      return result;
    };
    assert.equal(phones.remove(added.id), true);
    assert.equal(sawPhoneDuringSave, true, 'memory changes after the save');
    assert.equal(removedDuringSave, false, 'removed is sent after the save');
    assert.equal(phones.get(added.id), null);
    assert.equal(phones.authenticate(added.token, 'a').ok, false);
  } finally {
    finish(dir, phones);
  }
});

test('remove save failure still blocks the phone and sends removed', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    const added = phones.add('Will fail');
    assert.equal(phones.authenticate(added.token, 'a').ok, true);
    let removedId = null;
    phones.on('removed', (id) => { removedId = id; });
    phones.persist = () => { throw new Error('disk full'); };
    assert.throws(
      () => phones.remove(added.id),
      (err) => /blocked now|could not be changed/i.test(err.message),
    );
    assert.equal(removedId, added.id, 'the removed event still cuts connections');
    assert.equal(phones.authenticate(added.token, 'a').ok, false, 'the phone stays blocked');
  } finally {
    finish(dir, phones);
  }
});

test('cancelPending save failure still cancels the code and reports an error', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, log: () => {} });
  try {
    const added = phones.add('Temp code');
    let cancelledId = null;
    phones.on('cancelled', (id) => { cancelledId = id; });
    phones.persist = () => { throw new Error('disk full'); };
    assert.throws(
      () => phones.cancelPending(added.id),
      (err) => /cancelled|could not be changed/i.test(err.message),
    );
    assert.equal(cancelledId, added.id);
    assert.equal(phones.listPending().length, 0);
    assert.equal(phones.authenticate(added.token, 'a').ok, false);
  } finally {
    finish(dir, phones);
  }
});

test('long tokens during a pause do not add failures and reset after 15 minutes', () => {
  const { dir, file } = makeFile();
  let t = 1_000_000;
  const phones = createPhones({
    file,
    now: () => t,
    wrongPauseBaseMs: 100,
    wrongPauseMaxMs: 1000,
    log: () => {},
  });
  try {
    const long = 'x'.repeat(600);
    assert.equal(phones.authenticate(long, '5.5.5.5').status, 401);
    const state = phones.senders.get('5.5.5.5');
    assert.equal(state.failures, 1);
    const paused = phones.authenticate(long, '5.5.5.5');
    assert.equal(paused.status, 429);
    assert.equal(state.failures, 1, 'a paused long token does not add a failure');
    t += 16 * 60 * 1000;
    const reset = phones.authenticate(long, '5.5.5.5');
    assert.equal(reset.status, 401);
    assert.equal(state.failures, 1, 'the 15 minute reset applies to long tokens');
  } finally {
    finish(dir, phones);
  }
});

test('the last seen timer handle is removed from the timer set', async () => {
  const { dir, file } = makeFile();
  const phones = createPhones({ file, lastSeenIntervalMs: 20, log: () => {} });
  try {
    const added = phones.add('Timer phone');
    phones.authenticate(added.token, '1.2.3.4');
    phones.authenticate(added.token, '1.2.3.4');
    await sleep(80);
    assert.equal(phones.stats().lastSeenWrites, 1);
    assert.equal(phones.timers.size, 0, 'the cleared timer is removed from the set');
    assert.equal(phones.lastSeenTimer, null);
  } finally {
    finish(dir, phones);
  }
});

test('wrong keys are summed per minute for loopback, and a right key still works', () => {
  const { dir, file } = makeFile();
  const phones = createPhones({
    file,
    wrongPauseBaseMs: 0,
    wrongPauseMaxMs: 0,
    loopbackWrongLimit: 5,
    loopbackWindowMs: 60000,
    log: () => {},
  });
  try {
    const added = phones.add('Owner');
    assert.equal(phones.authenticate(added.token, 'setup').ok, true);
    for (let i = 0; i < 5; i += 1) {
      assert.equal(phones.authenticate('bad-key', `10.0.0.${i}`).status, 401);
    }
    const blocked = phones.authenticate('bad-key', '10.0.0.99');
    assert.equal(blocked.status, 429, 'the sum of wrong keys per minute is limited');
    const right = phones.authenticate(added.token, '10.0.0.99');
    assert.equal(right.ok, true, 'a right key is never touched by the sum limit');
  } finally {
    finish(dir, phones);
  }
});

test('a phones file that cannot be limited to the user reports the failure', () => {
  const { dir, file } = makeFile();
  const lines = [];
  const phones = createPhones({ file, protectFile: () => false, log: (line) => lines.push(line) });
  try {
    phones.add('Protected phone');
    assert.ok(lines.some((line) => line.includes('limited to this Windows user')));
  } finally {
    finish(dir, phones);
  }
});
