import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError, vaultEntryIconUrl, type FetchLike } from '../src/api/client.ts';
import {
  CLIPBOARD_CLEAR_MS,
  VAULT_AUTH_UNAVAILABLE_MESSAGE,
  VAULT_COPIED_NOTICE,
  VAULT_OLDER_SERVER_MESSAGE,
  VAULT_PRIVACY_NOTE,
  authenticateVault,
  cardBrandFor,
  createVaultClipboardGuard,
  filterVaultEntries,
  formatCardNumber,
  formatVaultActivityRow,
  isVaultOlderServer,
  isVaultSessionCurrent,
  maskCardNumber,
  parseVaultActivity,
  parseVaultAuthResult,
  parseVaultCsvLogins,
  parseVaultEntries,
  summarizeVaultImport,
  validateCardDraft,
  validateLoginDraft,
  vaultAuthNotice,
  vaultErrorMessage,
  vaultOriginHost,
} from '../src/lib/vault.ts';
import type { VaultActivityEntry, VaultListEntry } from '../src/api/types.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

// ---------------------------------------------------------------------------
// 1. Clipboard guard: 30 seconds, then clear only the copied secret
// ---------------------------------------------------------------------------

function fakeClipboard() {
  let value = '';
  let nextId = 1;
  const timers: Array<{ id: number; fn: () => void; ms: number; cleared: boolean; ran: boolean }> = [];
  const deps = {
    setString: (next: string) => {
      value = next;
    },
    getString: () => value,
    setTimeoutFn: (fn: () => void, ms: number) => {
      const id = nextId += 1;
      timers.push({ id, fn, ms, cleared: false, ran: false });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (handle: ReturnType<typeof setTimeout>) => {
      const found = timers.find((timer) => timer.id === (handle as unknown as number));
      if (found) found.cleared = true;
    },
  };
  return {
    deps,
    timers,
    read: () => value,
    write: (next: string) => {
      value = next;
    },
    run(timer: { fn: () => void; ran: boolean }) {
      timer.ran = true;
      timer.fn();
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('clipboard guard copies a secret, starts a 30 second timer and clears it when unchanged', async () => {
  assert.equal(CLIPBOARD_CLEAR_MS, 30_000);
  assert.equal(VAULT_COPIED_NOTICE, 'Copied · clears in 30s');
  const clipboard = fakeClipboard();
  const guard = createVaultClipboardGuard(clipboard.deps);
  await guard.copy('hunter2-secret');
  assert.equal(clipboard.read(), 'hunter2-secret');
  assert.equal(guard.active, true);
  assert.equal(clipboard.timers.length, 1);
  assert.equal(clipboard.timers[0]?.ms, 30_000);
  clipboard.run(clipboard.timers[0]!);
  await flush();
  assert.equal(clipboard.read(), '');
  assert.equal(guard.active, false);
});

test('clipboard guard does not overwrite something else the owner copied', async () => {
  const clipboard = fakeClipboard();
  const guard = createVaultClipboardGuard(clipboard.deps);
  await guard.copy('secret-value');
  clipboard.write('a different note');
  clipboard.run(clipboard.timers[0]!);
  await flush();
  assert.equal(clipboard.read(), 'a different note');
});

test('clipboard guard clears at once on lock() and cancels the timer', async () => {
  const clipboard = fakeClipboard();
  const guard = createVaultClipboardGuard(clipboard.deps);
  await guard.copy('secret-value');
  await guard.lock();
  assert.equal(clipboard.read(), '');
  assert.equal(clipboard.timers[0]?.cleared, true);
  assert.equal(guard.active, false);
  // Lock again with nothing copied is harmless.
  await guard.lock();
  assert.equal(clipboard.read(), '');
});

test('copying a second secret cancels the first timer and keeps the second one', async () => {
  const clipboard = fakeClipboard();
  const guard = createVaultClipboardGuard(clipboard.deps);
  await guard.copy('first-secret');
  await guard.copy('second-secret');
  assert.equal(clipboard.read(), 'second-secret');
  assert.equal(clipboard.timers[0]?.cleared, true);
  clipboard.run(clipboard.timers[1]!);
  await flush();
  assert.equal(clipboard.read(), '');
});

test('lock does not overwrite something else after a new copy outside the app', async () => {
  const clipboard = fakeClipboard();
  const guard = createVaultClipboardGuard(clipboard.deps);
  await guard.copy('secret-value');
  clipboard.write('owner text');
  await guard.lock();
  assert.equal(clipboard.read(), 'owner text');
});

test('clipboard guard clears the secret when lock happens while the write is still pending', async () => {
  let value = '';
  let writes: string[] = [];
  let finishWrite: (() => void) | null = null;
  const timers: Array<() => void> = [];
  const guard = createVaultClipboardGuard({
    setString: (next: string) => {
      writes.push(next);
      if (writes.length === 1) {
        return new Promise<void>((resolve) => {
          finishWrite = () => {
            value = next;
            resolve();
          };
        });
      }
      value = next;
    },
    getString: () => value,
    setTimeoutFn: (fn: () => void) => {
      timers.push(fn);
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: () => {},
  });
  const copying = guard.copy('lock-race-secret');
  await flush();
  await guard.lock();
  assert.equal(guard.active, false);
  finishWrite!();
  await copying;
  assert.equal(value, '', 'the late write is cleared as soon as it finishes');
  assert.equal(timers.length, 0, 'no timer is left behind for a locked vault');
  assert.equal(guard.active, false);
  assert.equal(writes[writes.length - 1], '');
});

test('clipboard guard still clears when reading the clipboard throws', async () => {
  let value = 'secret';
  const guard = createVaultClipboardGuard({
    setString: (next: string) => {
      value = next;
    },
    getString: () => {
      throw new Error('clipboard unavailable');
    },
    setTimeoutFn: () => 1 as unknown as ReturnType<typeof setTimeout>,
    clearTimeoutFn: () => {},
  });
  await guard.copy('secret');
  await guard.lock();
  assert.equal(value, '', 'lock falls back to clearing the clipboard');
  assert.equal(guard.active, false);
});

// ---------------------------------------------------------------------------
// 2. Login and card validation, formatting, import summary and activity rows
// ---------------------------------------------------------------------------

test('valid login draft trims fields, keeps the origin and rejects unsafe input', () => {
  const ok = validateLoginDraft({
    label: '  Example account ',
    origin: 'example.com/login',
    username: ' alex@example.com ',
    password: 'pw-123',
  });
  assert.ok(ok.ok);
  assert.deepEqual(ok.body, {
    kind: 'login',
    label: 'Example account',
    origin: 'https://example.com',
    username: 'alex@example.com',
    password: 'pw-123',
  });

  const withKey = validateLoginDraft({
    label: 'GitHub',
    origin: 'https://github.com',
    username: 'alexdev',
    password: '',
    authenticatorKey: 'jbsw y3dp ehpk 3pxp',
  });
  assert.ok(withKey.ok);
  assert.equal(withKey.body.authenticatorKey, 'JBSWY3DPEHPK3PXP');
  assert.equal(withKey.body.password, '');

  const otpauth = validateLoginDraft({
    label: 'Site',
    origin: 'https://example.com',
    username: 'u',
    password: 'p',
    authenticatorKey: 'otpauth://totp/Site:u?secret=JBSWY3DPEHPK3PXP&issuer=Site',
  });
  assert.ok(otpauth.ok);
  assert.ok(otpauth.body.authenticatorKey?.startsWith('otpauth://'));

  assert.equal(validateLoginDraft({ label: '', origin: 'example.com', username: 'u', password: 'p' }).ok, false);
  assert.equal(validateLoginDraft({ label: 'x'.repeat(101), origin: 'example.com', username: 'u', password: 'p' }).ok, false);
  assert.equal(validateLoginDraft({ label: 'Site', origin: 'http://example.com', username: 'u', password: 'p' }).ok, false);
  assert.equal(validateLoginDraft({ label: 'Site', origin: 'https://example.com', username: '', password: '' }).ok, false);
  assert.equal(validateLoginDraft({ label: 'Site', origin: 'https://user:pw@example.com', username: 'u', password: 'p' }).ok, false);
  assert.equal(validateLoginDraft({ label: 'Site', origin: 'not a url', username: 'u', password: 'p' }).ok, false);
  assert.equal(validateLoginDraft({ label: 'Site', origin: 'https://example.com', username: 'u', password: 'p', authenticatorKey: 'bad key!' }).ok, false);

  const http = validateLoginDraft({ label: 'Local', origin: 'http://localhost:8080', username: 'u', password: 'p' });
  assert.ok(http.ok, 'loopback HTTP matches the PC rule');

  // Error text never repeats the secret or password.
  const bad = validateLoginDraft({ label: 'Site', origin: 'not a url', username: 'u', password: 'super-secret-pw' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.includes('super-secret-pw'), false);

  const keep = validateLoginDraft({ label: 'Site', origin: 'https://example.com', username: '', password: '' }, { keepPassword: true });
  assert.ok(keep.ok);
});

test('valid card draft checks Luhn, expiry and optional number on edit', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const ok = validateCardDraft(
    {
      label: ' Everyday card ',
      cardholder: ' Alex Morgan ',
      cardNumber: '4242 4242 4242 4242',
      expiryMonth: '8',
      expiryYear: '2029',
    },
    { now },
  );
  assert.ok(ok.ok);
  assert.deepEqual(ok.body, {
    kind: 'card',
    label: 'Everyday card',
    cardholder: 'Alex Morgan',
    expiryMonth: 8,
    expiryYear: 2029,
    cardNumber: '4242424242424242',
  });

  const edit = validateCardDraft(
    { label: 'Everyday card', cardholder: 'Alex Morgan', cardNumber: '', expiryMonth: '8', expiryYear: '2029' },
    { now, allowEmptyNumber: true },
  );
  assert.ok(edit.ok);
  assert.equal('cardNumber' in edit.body, false);
  assert.equal(
    validateCardDraft(
      { label: 'Everyday card', cardholder: 'Alex Morgan', cardNumber: '', expiryMonth: '8', expiryYear: '2029' },
      { now },
    ).ok,
    false,
  );

  assert.equal(
    validateCardDraft({ label: 'Card', cardholder: 'A', cardNumber: '4242424242424241', expiryMonth: '8', expiryYear: '2029' }, { now }).ok,
    false,
    'fails the Luhn check',
  );
  assert.equal(
    validateCardDraft({ label: 'Card', cardholder: 'A', cardNumber: '1111111111111111', expiryMonth: '8', expiryYear: '2029' }, { now }).ok,
    false,
  );
  assert.equal(
    validateCardDraft({ label: 'Card', cardholder: 'A', cardNumber: '4242424242424242', expiryMonth: '13', expiryYear: '2029' }, { now }).ok,
    false,
  );
  assert.equal(
    validateCardDraft({ label: 'Card', cardholder: 'A', cardNumber: '4242424242424242', expiryMonth: '5', expiryYear: '2026' }, { now }).ok,
    false,
    'expired last month',
  );
  assert.equal(
    validateCardDraft({ label: 'Card', cardholder: 'A', cardNumber: '4242424242424242', expiryMonth: '8', expiryYear: '2060' }, { now }).ok,
    false,
    'too far in the future',
  );
  assert.equal(
    validateCardDraft({ label: '', cardholder: 'A', cardNumber: '4242424242424242', expiryMonth: '8', expiryYear: '2029' }, { now }).ok,
    false,
  );
  assert.equal(
    validateCardDraft({ label: 'Card', cardholder: '', cardNumber: '4242424242424242', expiryMonth: '8', expiryYear: '2029' }, { now }).ok,
    false,
  );
});

test('card number formatting, masking and brand names', () => {
  assert.equal(formatCardNumber('4242424242424242'), '4242 4242 4242 4242');
  assert.equal(formatCardNumber('4242-4242-4242-4242'), '4242 4242 4242 4242');
  assert.equal(formatCardNumber('378282246310005'), '3782 8224 6310 005');
  assert.equal(formatCardNumber('abc'), '');
  assert.equal(maskCardNumber('4242'), '•••• 4242');
  assert.equal(maskCardNumber(''), '••••');
  assert.equal(cardBrandFor('4242424242424242'), 'Visa');
  assert.equal(cardBrandFor('5555555555554444'), 'Mastercard');
  assert.equal(cardBrandFor('2223003122003222'), 'Mastercard');
  assert.equal(cardBrandFor('6011111111111117'), 'Discover');
  assert.equal(cardBrandFor('378282246310005'), 'American Express');
  assert.equal(cardBrandFor('9999999999999999'), 'Card');
});

test('import summary lists imported, already saved, skipped and authenticator counts', () => {
  assert.equal(
    summarizeVaultImport({ imported: 2, existing: 1, skipped: 3, authenticatorKeys: 1 }),
    'Imported 2 logins, 1 already saved, 3 skipped, 1 authenticator key saved.',
  );
  assert.equal(
    summarizeVaultImport({ imported: 1, existing: 0, skipped: 0, authenticatorKeys: 0 }),
    'Imported 1 login.',
  );
  assert.equal(
    summarizeVaultImport({ imported: 0, existing: 2, skipped: 1, authenticatorKeys: 2 }),
    'Imported 0 logins, 2 already saved, 1 skipped, 2 authenticator keys saved.',
  );
});

test('activity rows say who used what and when in plain English', () => {
  const reveal: VaultActivityEntry = {
    id: 'a1',
    at: '2027-01-01T10:00:00.000Z',
    action: 'reveal',
    origin: 'https://www.example.com',
    itemKind: 'login',
    task: '',
    reason: 'owner',
  };
  const revealLine = formatVaultActivityRow(reveal);
  assert.ok(revealLine.startsWith('You opened details of a saved login on example.com'));

  const cardReveal: VaultActivityEntry = {
    id: 'a2',
    at: '2027-01-01T10:00:00.000Z',
    action: 'reveal',
    origin: 'nod:vault',
    itemKind: 'card',
    task: '',
    reason: 'owner',
  };
  assert.ok(formatVaultActivityRow(cardReveal).startsWith('You opened details of a saved card on your vault'));

  const agent: VaultActivityEntry = {
    id: 'a3',
    at: '2027-01-01T10:00:00.000Z',
    action: 'sign_in',
    origin: 'https://github.com',
    itemKind: 'login',
    task: 'Check the nightly build',
    reason: 'allowed',
  };
  const agentLine = formatVaultActivityRow(agent);
  assert.ok(agentLine.startsWith('My Agent signed in on github.com for “Check the nightly build”'));
  assert.ok(agentLine.includes(' · '));

  const paid: VaultActivityEntry = {
    id: 'a4',
    at: '2027-01-01T10:00:00.000Z',
    action: 'card',
    origin: 'https://shop.example.com',
    itemKind: 'card',
    task: '',
    reason: 'schedule',
  };
  assert.ok(formatVaultActivityRow(paid).startsWith('My Agent paid with a saved card on shop.example.com'));
  assert.equal(vaultOriginHost('https://www.example.com/x'), 'example.com');
  assert.equal(vaultOriginHost('nod:vault'), 'your vault');
});

test('CSV and JSON login exports from Chrome, 1Password and Bitwarden parse safely', () => {
  const chrome = parseVaultCsvLogins(
    'name,url,username,password,note\nExample,https://example.com,alex@example.com,"pa,ss""word",note\nGitHub,https://github.com,alexdev,pw2,\nMissing,,user,pw3,\n',
  );
  assert.ok(chrome.ok);
  assert.equal(chrome.logins.length, 2);
  assert.equal(chrome.skipped, 1);
  assert.deepEqual(chrome.logins[0], {
    label: 'Example',
    origin: 'https://example.com',
    username: 'alex@example.com',
    password: 'pa,ss"word',
  });

  const onePassword = parseVaultCsvLogins(
    'Title,Website,Username,Password,OTP\nBank,https://bank.example,me,bankpw,otpauth://totp/Bank:me?secret=JBSWY3DPEHPK3PXP\n',
  );
  assert.ok(onePassword.ok);
  assert.equal(onePassword.logins[0]?.label, 'Bank');
  assert.equal(onePassword.logins[0]?.authenticatorKey, 'otpauth://totp/Bank:me?secret=JBSWY3DPEHPK3PXP');

  const bitwarden = parseVaultCsvLogins(
    JSON.stringify({
      items: [
        { type: 1, name: 'Shop', login: { uri: 'https://shop.example', username: 'alex', password: 'shoppw', totp: 'JBSWY3DPEHPK3PXP' } },
        { type: 2, name: 'Note' },
      ],
    }),
  );
  assert.ok(bitwarden.ok);
  assert.equal(bitwarden.logins.length, 1);
  assert.equal(bitwarden.skipped, 1);
  assert.equal(bitwarden.logins[0]?.origin, 'https://shop.example');
  assert.equal(bitwarden.logins[0]?.authenticatorKey, 'JBSWY3DPEHPK3PXP');

  const list = parseVaultCsvLogins(JSON.stringify([{ name: 'A', url: 'https://a.example', username: 'u', password: 'p' }]));
  assert.ok(list.ok);
  assert.equal(list.logins.length, 1);

  assert.equal(parseVaultCsvLogins('').ok, false);
  assert.equal(parseVaultCsvLogins('name,note\nA,B\n').ok, false, 'needs url and password columns');
  assert.equal(parseVaultCsvLogins('name,url,username,password\n').ok, false, 'no login rows');
  assert.equal(parseVaultCsvLogins('{bad json').ok, false);
});

test('search filters logins by site, name and username, and cards by label and last4', () => {
  const entries: VaultListEntry[] = [
    {
      kind: 'login',
      id: 'l1',
      label: 'Example account',
      origin: 'https://example.com',
      usernameHint: 'al…',
      username: 'alex@example.com',
      updatedAt: '2027-01-01T00:00:00.000Z',
    },
    {
      kind: 'card',
      id: 'c1',
      label: 'Everyday card',
      brand: 'Visa',
      last4: '4242',
      expiryMonth: 8,
      expiryYear: 2029,
      updatedAt: '2027-01-01T00:00:00.000Z',
    },
  ];
  const logins = entries.filter((entry) => entry.kind === 'login');
  const cards = entries.filter((entry) => entry.kind === 'card');
  assert.equal(filterVaultEntries(logins, 'example').length, 1);
  assert.equal(filterVaultEntries(logins, 'alex@').length, 1);
  assert.equal(filterVaultEntries(logins, 'account').length, 1);
  assert.equal(filterVaultEntries(logins, 'github').length, 0);
  assert.equal(filterVaultEntries(cards, '4242').length, 1);
  assert.equal(filterVaultEntries(cards, 'visa').length, 1);
  assert.equal(filterVaultEntries(cards, '9999').length, 0);
  assert.equal(filterVaultEntries(entries, '   ').length, 2);
});

test('auth bridge and error helpers stay calm in Node and for older PCs', async () => {
  assert.deepEqual(parseVaultAuthResult({ ok: true }), { ok: true });
  const cancelled = parseVaultAuthResult({ ok: false, reason: 'cancelled' });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.reason, 'cancelled');
  assert.ok(cancelled.message);
  const junk = parseVaultAuthResult('not an object');
  assert.equal(junk.ok, false);
  assert.equal(junk.reason, 'failed');
  const unavailable = parseVaultAuthResult({ ok: false, reason: 'unavailable', message: 'No lock screen.' });
  assert.equal(unavailable.message, 'No lock screen.');
  assert.equal(vaultAuthNotice(unavailable), 'No lock screen.');
  assert.equal(vaultAuthNotice({ ok: true }), '');

  // No React Native module in Node: the bridge answers unavailable, never throws.
  const answer = await authenticateVault();
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, 'unavailable');
  assert.equal(answer.message, VAULT_AUTH_UNAVAILABLE_MESSAGE);

  const older = new ApiError('http', 'Not found.', 404);
  assert.equal(isVaultOlderServer(older), true);
  assert.equal(vaultErrorMessage(older, 'fallback'), VAULT_OLDER_SERVER_MESSAGE);
  assert.equal(vaultErrorMessage(new Error('Boom.'), 'fallback'), 'Boom.');
  assert.equal(vaultErrorMessage(null, 'fallback'), 'fallback');
});

test('defensive parsers read list and activity answers and refuse junk', () => {
  const list = parseVaultEntries([
    { kind: 'login', id: 'l1', label: 'Example', origin: 'https://example.com', usernameHint: 'al…', username: 'alex@example.com', updatedAt: '2027-01-01T00:00:00.000Z' },
    { kind: 'card', id: 'c1', label: 'Card', brand: 'Visa', last4: '4242', expiryMonth: 8, expiryYear: 2029, updatedAt: '2027-01-01T00:00:00.000Z' },
    { kind: 'other', id: 'x' },
  ]);
  assert.ok(list);
  assert.equal(list.length, 2);
  assert.equal(list[0]?.kind, 'login');
  assert.equal(parseVaultEntries('nope'), null);

  const activity = parseVaultActivity({
    week: { signIns: 2, payments: 1, held: 3 },
    entries: [{ id: 'a1', at: '2027-01-01T00:00:00.000Z', action: 'reveal', origin: 'https://example.com', task: '', reason: 'owner' }],
    next: { at: '2027-01-01T00:00:00.000Z', id: '11111111-1111-4111-8111-111111111111' },
  });
  assert.ok(activity);
  assert.equal(activity.week.held, 3);
  assert.equal(activity.entries.length, 1);
  assert.equal(activity.next?.id, '11111111-1111-4111-8111-111111111111');
  assert.equal(parseVaultActivity({ entries: 'nope' }), null);
});

test('activity parser keeps the card amount and because reason from the PC', () => {
  const activity = parseVaultActivity({
    week: { signIns: 0, payments: 1, held: 0 },
    entries: [
      {
        id: 'a1',
        at: '2027-01-01T00:00:00.000Z',
        action: 'card',
        origin: 'https://shop.example.com',
        itemKind: 'card',
        amount: { minor: 1250, currency: 'USD' },
        task: '',
        reason: 'schedule',
        because: { kind: 'schedule', text: 'Pay the monthly bill' },
      },
      {
        id: 'a2',
        at: '2027-01-01T00:01:00.000Z',
        action: 'reveal',
        origin: 'nod:vault',
        amount: { minor: 'bad', currency: 'USD' },
        task: '',
        reason: 'owner',
        because: { kind: 'unknown' },
      },
    ],
  });
  assert.ok(activity);
  assert.deepEqual(activity.entries[0]?.amount, { minor: 1250, currency: 'USD' });
  assert.deepEqual(activity.entries[0]?.because, {
    kind: 'schedule',
    text: 'Pay the monthly bill',
  });
  assert.equal(activity.entries[1]?.amount, undefined);
  assert.equal(activity.entries[1]?.because, undefined);
});

test('in-flight lock guard rejects stale responses after lock, background or unmount', () => {
  assert.equal(
    isVaultSessionCurrent({ mounted: true, unlocked: true, requestGeneration: 3, currentGeneration: 3 }),
    true,
  );
  assert.equal(
    isVaultSessionCurrent({ mounted: true, unlocked: true, requestGeneration: 2, currentGeneration: 3 }),
    false,
    'a lock after the request started invalidates it',
  );
  assert.equal(
    isVaultSessionCurrent({ mounted: true, unlocked: false, requestGeneration: 3, currentGeneration: 3 }),
    false,
    'a locked vault never accepts secrets',
  );
  assert.equal(
    isVaultSessionCurrent({ mounted: false, unlocked: true, requestGeneration: 3, currentGeneration: 3 }),
    false,
    'an unmounted screen never accepts secrets',
  );

  const vault = read('src/app/vault.tsx');
  assert.ok(vault.includes('lockGenRef.current += 1'), 'lock bumps the generation');
  assert.ok(vault.includes('const token = lockGenRef.current'), 'requests capture the generation');
  assert.ok(vault.includes('canWriteSecrets(token)'), 'responses check the generation before writing');
  assert.ok(vault.includes("AppState.currentState !== 'active'"), 'backgrounded unlock results are ignored');
});

test('import cache copy is deleted and the copied notice shows inside the detail Sheet', () => {
  const vault = read('src/app/vault.tsx');
  assert.ok(vault.includes('const picked = new File(asset.uri)'));
  assert.equal(vault.includes('await new File(asset.uri).text()'), false);
  const pickedAt = vault.indexOf('const picked = new File(asset.uri)');
  const finallyAt = vault.indexOf('} finally {', pickedAt);
  const deleteAt = vault.indexOf('picked.delete()', pickedAt);
  assert.ok(finallyAt > pickedAt && deleteAt > finallyAt, 'picked cache file is deleted in finally');

  const sheetStart = vault.indexOf('<Sheet', pickedAt);
  const sheetEnd = vault.indexOf('</Sheet>', sheetStart);
  assert.ok(sheetStart > 0 && sheetEnd > sheetStart);
  assert.ok(
    vault.slice(sheetStart, sheetEnd).includes('renderCopyNotice()'),
    'the 30 second copied notice is rendered inside the detail Sheet',
  );
  assert.ok(vault.includes('editSnapshot.current = details'), 'edit keeps the details snapshot');
  assert.ok(vault.includes('const snapshot = editSnapshot.current'), 'saveLogin reads the edit snapshot');
  assert.ok(vault.includes('setBusyAction(null)'));
  assert.ok(vault.includes('setFailedIcons({})'));
  assert.ok(vault.includes('setListLoading(false)'));
});

// ---------------------------------------------------------------------------
// 3. Source checks: safety, naming, native module and version
// ---------------------------------------------------------------------------

test('vault screen enables FLAG_SECURE, locks on background and keeps nothing on the phone', () => {
  const vault = read('src/app/vault.tsx');
  const lib = read('src/lib/vault.ts');
  const settings = read('src/app/settings.tsx');

  // FLAG_SECURE through the existing BrowserSecure module, restored on unmount.
  assert.ok(vault.includes('NativeModules.BrowserSecure'));
  assert.ok(vault.includes('setSecureFlag(true)'));
  assert.ok(vault.includes('setSecureFlag(false)'));
  assert.ok(vault.includes('FLAG_SECURE'));

  // Starts locked and locks again when the app leaves the front.
  assert.ok(vault.includes('useState(true)'));
  assert.ok(vault.includes("state === 'background' || state === 'inactive'"));
  assert.ok(vault.includes('lockNow'));
  assert.ok(vault.includes('guard.lock()'));
  assert.ok(vault.includes('wipeSecrets'));

  // Privacy note and 30 second clipboard clear.
  assert.equal(VAULT_PRIVACY_NOTE, 'Saved on your PC only. Nothing is kept on this phone.');
  assert.ok(vault.includes('VAULT_PRIVACY_NOTE'));
  assert.ok(lib.includes('CLIPBOARD_CLEAR_MS = 30_000'));

  // No storage of vault data on the phone, and no secret written to logs.
  for (const forbidden of ['SecureStore', 'expo-secure-store', 'AsyncStorage', 'setItemAsync', 'console.log', 'console.debug', 'console.warn', 'console.error']) {
    assert.equal(vault.includes(forbidden), false, `vault.tsx must not use ${forbidden}`);
  }
  assert.equal(/writeAsStringAsync|write\(/.test(vault), false, 'vault.tsx never writes files');
  assert.equal(/console\./.test(lib), false, 'vault library never logs');

  // KeyboardAvoider is never inside a Sheet.
  const sheetStart = vault.indexOf('<Sheet');
  const sheetEnd = vault.indexOf('</Sheet>');
  assert.ok(sheetStart > 0 && sheetEnd > sheetStart);
  assert.equal(vault.slice(sheetStart, sheetEnd).includes('KeyboardAvoider'), false);

  // Calm look, RTL safe and no engine name in the screen.
  assert.ok(vault.includes('SafeAreaView'));
  assert.ok(vault.includes('RequireSession'));
  assert.ok(vault.includes('KeyboardAvoider'));
  assert.ok(vault.includes('directionStyle'));
  assert.ok(vault.includes('isolateBidi'));
  assert.ok(vault.includes('makeImageSource(vaultEntryIconUrl(entry.id))'));
  assert.equal(/(?<![A-Za-z])Nod(?![A-Za-z])/.test(vault), false);
  assert.ok(vault.includes('Unlock with fingerprint or screen lock'));
  assert.ok(vault.includes('Copied · clears in 30s') || vault.includes('VAULT_COPIED_NOTICE'));

  // Settings entry opens the vault.
  assert.ok(settings.includes("router.push('/vault')"));
  assert.ok(settings.includes('<Heading>Passwords & cards</Heading>'));
  assert.ok(settings.includes('Passwords & cards'));
});

test('VaultAuthModule is registered in MainApplication and uses platform biometrics only', () => {
  const main = read('android/app/src/main/java/app/myagent/mobile/MainApplication.kt');
  assert.ok(main.includes('add(VaultAuthPackage())'));
  const pkgSource = read('android/app/src/main/java/app/myagent/mobile/VaultAuthPackage.kt');
  assert.ok(pkgSource.includes('VaultAuthModule(reactContext)'));
  const module = read('android/app/src/main/java/app/myagent/mobile/VaultAuthModule.kt');
  const helper = read('android/app/src/main/java/app/myagent/mobile/VaultBiometricPrompt.kt');
  const combined = module + '\n' + helper;
  assert.ok(module.includes('class VaultAuthModule'));
  assert.ok(module.includes('getName(): String = "VaultAuth"'));
  assert.ok(module.includes('@ReactMethod'));
  assert.ok(module.includes('fun authenticate('));
  assert.ok(combined.includes('android.hardware.biometrics.BiometricPrompt'));
  assert.ok(combined.includes('android.hardware.biometrics.BiometricManager'));
  assert.ok(combined.includes('setDeviceCredentialAllowed(true)'));
  assert.ok(combined.includes('setAllowedAuthenticators'));
  assert.ok(combined.includes('BIOMETRIC_STRONG'));
  assert.ok(combined.includes('BIOMETRIC_WEAK'));
  assert.ok(combined.includes('DEVICE_CREDENTIAL'));
  assert.ok(module.includes('createConfirmDeviceCredentialIntent'));
  assert.ok(module.includes('isDeviceSecure'));
  assert.ok(module.includes('"unavailable"'));
  assert.ok(module.includes('"cancelled"'));
  assert.ok(module.includes('"failed"'));
  assert.ok(module.includes('putBoolean("ok", true)'));
  assert.equal(/androidx\.biometric|FingerprintManager|TODO|FIXME/.test(combined), false);

  // API 24-27 safety: no API 28 mainExecutor, main-looper handler, UI thread dispatch.
  assert.equal(module.includes('mainExecutor'), false, 'must not use Context.getMainExecutor (API 28)');
  assert.equal(/reactContext\.mainExecutor|context\.mainExecutor/.test(module), false);
  assert.ok(module.includes('Handler(Looper.getMainLooper())'));
  assert.ok(module.includes('mainHandler.post'));
  assert.ok(module.includes('activity.isFinishing'));
  assert.ok(module.includes('activity.isDestroyed'));
  assert.equal(
    module.includes('android.hardware.biometrics.BiometricPrompt'),
    false,
    'API 29+ prompt classes stay in the isolated helper',
  );
  assert.ok(module.includes('removeActivityEventListener(activityListener)'));
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.ok(manifest.includes('android.permission.USE_BIOMETRIC'));
  assert.equal(/TODO|FIXME/.test(read('src/app/vault.tsx')), false);
  assert.equal(/TODO|FIXME/.test(read('src/lib/vault.ts')), false);

  // No new npm or Gradle biometric dependency.
  const pkg = JSON.parse(read('package.json')) as {
    version: string;
    dependencies: Record<string, string>;
  };
  assert.equal(pkg.version, '1.9.8');
  assert.equal('expo-local-authentication' in pkg.dependencies, false);
  assert.equal('androidx.biometric:biometric' in pkg.dependencies, false);
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.8');
  assert.equal(appJson.expo.android.versionCode, 48);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 48'));
  assert.ok(gradle.includes('versionName "1.9.8"'));
  assert.equal(/androidx\.biometric/.test(gradle), false);
});

test('all vault endpoints are called by the client with strict empty bodies where needed', () => {
  const client = read('src/api/client.ts');
  assert.ok(client.includes("'/api/vault'"));
  assert.ok(client.includes('/api/vault/activity'));
  assert.ok(client.includes("'/api/vault/import'"));
  assert.ok(client.includes('/api/vault/${encodeURIComponent(id)}/details'));
  assert.ok(client.includes('/api/vault/${encodeURIComponent(id)}/password'));
  assert.ok(client.includes('/api/vault/${encodeURIComponent(id)}/card-number'));
  assert.ok(client.includes('/api/vault/${encodeURIComponent(id)}/icon'));
  assert.equal(vaultEntryIconUrl('abc/123'), '/api/vault/abc%2F123/icon');
});

// ---------------------------------------------------------------------------
// 4. Real HTTP contract tests against dev/mock-server.mjs
// ---------------------------------------------------------------------------

const port = 39900 + Math.floor(Math.random() * 400);
const oldPort = port + 500;
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
const oldBaseUrl = `http://127.0.0.1:${oldPort}`;
let server: ChildProcess | null = null;
let oldServer: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/api/state`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

function makeClient(
  base = baseUrl,
  givenToken = token,
  fetchImpl?: FetchLike,
): ApiClient {
  return new ApiClient(
    () => ({ baseUrl: base, token: givenToken }),
    fetchImpl ?? ((target, init) => fetch(target, init)),
  );
}

async function statusOf(run: () => Promise<unknown>): Promise<number | 'throw'> {
  try {
    await run();
    return 'throw';
  } catch (caught) {
    return caught instanceof ApiError && caught.status !== null ? caught.status : 'throw';
  }
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  oldServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(oldPort), MOCK_KEEPALIVE_MS: '60000', MOCK_OLD: '1' },
    stdio: 'ignore',
  });
  await Promise.all([waitForPort(port), waitForPort(oldPort)]);
});

after(() => {
  server?.kill();
  oldServer?.kill();
});

test('all 10 TASK-18-VAULT endpoints answer with realistic engine shapes through ApiClient', async () => {
  const client = makeClient();

  // 1. GET /api/vault: seeded logins and card.
  const list = parseVaultEntries(await client.getVault());
  assert.ok(list);
  assert.ok(list.length >= 3);
  const example = list.find((entry) => entry.kind === 'login' && entry.origin === 'https://example.com');
  const card = list.find((entry) => entry.kind === 'card');
  assert.ok(example && example.kind === 'login');
  assert.equal(example.username, 'alex@example.com');
  assert.equal(example.identifierLabel, 'Email');
  const seedCard = card && card.kind === 'card' ? card : null;
  assert.ok(seedCard);
  assert.equal(seedCard.brand, 'Visa');
  assert.equal(seedCard.last4, '4242');

  // 8. GET /api/vault/:id/icon: site icon bytes with header auth only; cards and unknown ids answer 404.
  const iconResponse = await makeClient(baseUrl, token, async (target, init) => {
    assert.equal(String(target).includes(token), false, 'the key is never in the URL');
    assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${token}`);
    return fetch(target, init);
  }).getVaultEntryIcon(example.id);
  assert.equal(iconResponse.type.toLowerCase().startsWith('image/svg+xml'), true);
  const svg = Buffer.from(iconResponse.base64, 'base64').toString('utf8');
  assert.ok(svg.includes('<svg'));
  assert.ok(svg.includes('>E<'));
  assert.equal(await statusOf(() => client.getVaultEntryIcon(seedCard.id)), 404);
  assert.equal(await statusOf(() => client.getVaultEntryIcon('11111111-1111-4111-8111-111111111111')), 404);

  // 2. POST /api/vault: new login and new card; strict validation.
  const newLogin = await client.createVaultEntry({
    kind: 'login',
    label: 'News site',
    origin: 'https://news.example.com',
    username: 'reader@example.com',
    password: 'read-1234',
    authenticatorKey: 'JBSWY3DPEHPK3PXP',
  });
  assert.equal(newLogin.kind, 'login');
  assert.equal(newLogin.id.length, 36);
  if (newLogin.kind === 'login') {
    assert.equal(newLogin.origin, 'https://news.example.com');
    assert.equal(newLogin.identifierLabel, 'Email');
  }
  assert.equal(
    await statusOf(() => client.createVaultEntry({ kind: 'login', label: 'Bad', origin: 'http://plain.example.com', username: 'u', password: 'p' })),
    400,
  );
  assert.equal(
    await statusOf(() => client.createVaultEntry({ kind: 'login', label: 'Bad', origin: 'https://example.com', username: '', password: '' })),
    400,
  );
  assert.equal(
    await statusOf(() => client.createVaultEntry({ kind: 'login', label: 'Bad', origin: 'https://example.com', username: 'u', password: 'p', unknown: 1 } as never)),
    400,
  );

  const newCard = await client.createVaultEntry({
    kind: 'card',
    label: 'Travel card',
    cardholder: 'Alex Morgan',
    expiryMonth: 8,
    expiryYear: 2029,
    cardNumber: '4242 4242 4242 4242',
  });
  assert.equal(newCard.kind, 'card');
  if (newCard.kind === 'card') {
    assert.equal(newCard.brand, 'Visa');
    assert.equal(newCard.last4, '4242');
  }
  assert.equal(
    await statusOf(() => client.createVaultEntry({ kind: 'card', label: 'Bad', cardholder: 'A', expiryMonth: 8, expiryYear: 2029, cardNumber: '4242424242424241' })),
    400,
  );
  assert.equal(
    await statusOf(() => client.createVaultEntry({ kind: 'card', label: 'Bad', cardholder: 'A', expiryMonth: 1, expiryYear: 2020, cardNumber: '4242424242424242' })),
    400,
  );

  // 5. POST /api/vault/:id/details: strict empty body, login and card shapes.
  const loginDetails = await client.getVaultEntryDetails(newLogin.id);
  assert.equal(loginDetails.kind, 'login');
  if (loginDetails.kind === 'login') {
    assert.equal(loginDetails.username, 'reader@example.com');
    assert.equal(loginDetails.label, 'News site');
    assert.equal(loginDetails.origin, 'https://news.example.com');
  }
  const cardDetails = await client.getVaultEntryDetails(newCard.id);
  assert.equal(cardDetails.kind, 'card');
  if (cardDetails.kind === 'card') assert.equal(cardDetails.cardholder, 'Alex Morgan');
  assert.equal(
    await statusOf(() => client.request(`/api/vault/${newLogin.id}/details`, { method: 'POST', body: { extra: true } })),
    400,
    'details refuses a non-empty body',
  );
  assert.equal(await statusOf(() => client.getVaultEntryDetails('11111111-1111-4111-8111-111111111111')), 404);

  // 6. POST /api/vault/:id/password: strict empty object, login only.
  const password = await client.getVaultEntryPassword(newLogin.id);
  assert.deepEqual(password, { password: 'read-1234' });
  assert.equal(await statusOf(() => client.getVaultEntryPassword(newCard.id)), 404);
  assert.equal(
    await statusOf(() => client.request(`/api/vault/${newLogin.id}/password`, { method: 'POST', body: { extra: true } })),
    400,
  );

  // 7. POST /api/vault/:id/card-number: strict empty object, card only.
  const cardNumber = await client.getVaultCardNumber(newCard.id);
  assert.deepEqual(cardNumber, { cardNumber: '4242424242424242' });
  assert.equal(await statusOf(() => client.getVaultCardNumber(newLogin.id)), 404);
  assert.equal(
    await statusOf(() => client.request(`/api/vault/${newCard.id}/card-number`, { method: 'POST', body: { extra: true } })),
    400,
  );

  // 3. PATCH /api/vault/:id: login and card updates.
  const renamed = await client.updateVaultEntry(newLogin.id, {
    kind: 'login',
    label: 'Daily news',
    username: 'reader@example.com',
  });
  assert.equal(renamed.kind, 'login');
  if (renamed.kind === 'login') assert.equal(renamed.label, 'Daily news');
  const afterRename = await client.getVaultEntryDetails(newLogin.id);
  assert.equal(afterRename.kind, 'login');
  if (afterRename.kind === 'login') assert.equal(afterRename.label, 'Daily news');
  assert.deepEqual(await client.getVaultEntryPassword(newLogin.id), { password: 'read-1234' }, 'empty password keeps the saved one');

  const cardEdit = await client.updateVaultEntry(newCard.id, {
    kind: 'card',
    label: 'Travel card',
    cardholder: 'Alex Morgan',
    expiryMonth: 9,
    expiryYear: 2030,
  });
  assert.equal(cardEdit.kind, 'card');
  if (cardEdit.kind === 'card') assert.equal(cardEdit.expiryMonth, 9);
  assert.deepEqual(await client.getVaultCardNumber(newCard.id), { cardNumber: '4242424242424242' }, 'empty card number keeps the saved one');
  assert.equal(
    await statusOf(() => client.updateVaultEntry(newCard.id, { kind: 'card', label: 'Travel card', cardholder: 'Alex Morgan', expiryMonth: 9, expiryYear: 2030, cardNumber: '4242424242424241' })),
    400,
  );
  assert.equal(
    await statusOf(() => client.updateVaultEntry(newLogin.id, { kind: 'login', label: 'Daily news', username: 'reader@example.com', unknown: 1 } as never)),
    400,
  );
  assert.equal(
    await statusOf(() => client.updateVaultEntry('11111111-1111-4111-8111-111111111111', { kind: 'login', label: 'Missing', username: 'u' })),
    404,
  );

  // 10. POST /api/vault/import: imported/existing/skipped counts, then list shows the new login.
  const imported = await client.importVaultLogins([
    { label: '', origin: 'https://imported.example', username: 'imp', password: 'imp-pw', authenticatorKey: 'JBSWY3DPEHPK3PXP' },
    { label: 'Example', origin: 'https://example.com', username: 'alex@example.com', password: 'other-pw' },
    { label: 'Bad', origin: 'http://insecure.example', username: 'u', password: 'p' },
  ]);
  assert.deepEqual(imported, { imported: 1, existing: 1, skipped: 1, authenticatorKeys: 1 });
  const afterImport = parseVaultEntries(await client.getVault()) ?? [];
  const importedLogin = afterImport.find((entry) => entry.kind === 'login' && entry.origin === 'https://imported.example');
  assert.ok(importedLogin && importedLogin.kind === 'login');
  assert.equal(importedLogin.label, 'imported.example', 'empty label falls back to the hostname');
  assert.equal(await statusOf(() => client.importVaultLogins([])), 400);
  assert.equal(
    await statusOf(() => client.request('/api/vault/import', { method: 'POST', body: { logins: [], extra: true } })),
    400,
  );
  // The existing login keeps its password and gains no duplicate.
  assert.deepEqual(await client.getVaultEntryPassword(example.id), { password: 'correct-horse-battery-staple' });

  // 9. GET /api/vault/activity: week counts, pagination, filters and strict query.
  const firstPage = await client.getVaultActivity();
  assert.ok(firstPage.entries.length >= 1);
  assert.ok(firstPage.week.signIns > 0);
  assert.ok(firstPage.week.payments >= 1);
  assert.ok(firstPage.week.held >= 1);
  assert.ok(firstPage.next, '50 row page has a next cursor');
  const revealRow = firstPage.entries.find((entry) => entry.action === 'reveal' && entry.itemId === newLogin.id);
  assert.ok(revealRow && revealRow.reason === 'owner');
  const secondPage = await client.getVaultActivity({ at: firstPage.next!.at, id: firstPage.next!.id });
  assert.ok(secondPage.entries.length > 0);
  assert.equal(secondPage.next, undefined);
  const firstIds = new Set(firstPage.entries.map((entry) => entry.id));
  assert.equal(secondPage.entries.some((entry) => firstIds.has(entry.id)), false);

  const byOrigin = await client.getVaultActivity({ origin: 'https://github.com' });
  assert.ok(byOrigin.entries.length > 0);
  assert.equal(byOrigin.entries.every((entry) => entry.origin === 'https://github.com'), true);
  const byItem = await client.getVaultActivity({ item: example.id });
  assert.ok(byItem.entries.length > 0);
  assert.equal(byItem.entries.every((entry) => entry.itemId === example.id), true);
  assert.equal(await statusOf(() => client.request(`/api/vault/activity?at=${encodeURIComponent(new Date().toISOString())}`)), 400);
  assert.equal(await statusOf(() => client.request('/api/vault/activity?limit=5')), 400);

  // 4. DELETE /api/vault/:id: removes the entry; a missing id still answers ok.
  assert.deepEqual(await client.deleteVaultEntry(newLogin.id), { ok: true });
  assert.equal(await statusOf(() => client.getVaultEntryDetails(newLogin.id)), 404);
  assert.deepEqual(await client.deleteVaultEntry(newCard.id), { ok: true });
  assert.deepEqual(await client.deleteVaultEntry('11111111-1111-4111-8111-111111111111'), { ok: true });
  assert.equal(await statusOf(() => client.deleteVaultEntry('not-a-uuid')), 400);

  // Wrong saved key answers 401 auth on a vault call.
  const wrongBearer = makeClient(baseUrl, 'wrong-token');
  assert.equal(await statusOf(() => wrongBearer.getVault()), 401);
});

test('an older server answers 404 for every vault endpoint and the app shows a calm notice', async () => {
  const older = makeClient(oldBaseUrl);
  assert.equal(await statusOf(() => older.getVault()), 404);
  assert.equal(await statusOf(() => older.createVaultEntry({ kind: 'login', label: 'A', origin: 'https://a.example', username: 'u', password: 'p' })), 404);
  assert.equal(await statusOf(() => older.updateVaultEntry('11111111-1111-4111-8111-111111111111', { kind: 'login', label: 'A', username: 'u' })), 404);
  assert.equal(await statusOf(() => older.deleteVaultEntry('11111111-1111-4111-8111-111111111111')), 404);
  assert.equal(await statusOf(() => older.getVaultEntryDetails('11111111-1111-4111-8111-111111111111')), 404);
  assert.equal(await statusOf(() => older.getVaultEntryPassword('11111111-1111-4111-8111-111111111111')), 404);
  assert.equal(await statusOf(() => older.getVaultCardNumber('11111111-1111-4111-8111-111111111111')), 404);
  assert.equal(await statusOf(() => older.getVaultEntryIcon('11111111-1111-4111-8111-111111111111')), 404);
  assert.equal(await statusOf(() => older.getVaultActivity()), 404);
  assert.equal(await statusOf(() => older.importVaultLogins([{ label: 'A', origin: 'https://a.example', username: 'u', password: 'p' }])), 404);
  assert.equal(
    vaultErrorMessage(new ApiError('http', 'Not found.', 404), 'fallback'),
    VAULT_OLDER_SERVER_MESSAGE,
  );
});
