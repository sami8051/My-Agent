// TASK-09: Feature #9 triggers (web page change, webhook, phone event).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, MCP_KEY } from './helpers.mjs';
import {
  MIN_WEBPAGE_INTERVAL_MINUTES,
  DEFAULT_MAX_PER_HOUR,
  MAX_PER_HOUR_LIMIT,
  DEFAULT_HOURLY_BUDGET_USD,
  MAX_DIFF_CHARS,
  validateTriggerUrl,
  resolveAndValidateTriggerUrl,
  computeTextDiff,
  createTriggersService,
} from '../src/triggers.mjs';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('validateTriggerUrl blocks SSRF targets and allows public http and https addresses', () => {
  assert.equal(MIN_WEBPAGE_INTERVAL_MINUTES, 15);
  assert.equal(DEFAULT_MAX_PER_HOUR, 4);
  assert.equal(MAX_PER_HOUR_LIMIT, 20);
  assert.equal(DEFAULT_HOURLY_BUDGET_USD, 0.25);

  for (const bad of [
    'http://127.0.0.1/',
    'http://127.1.2.3:8080/a',
    'http://192.168.1.1/',
    'http://10.0.0.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://0.0.0.0/',
    'http://localhost/',
    'http://sub.localhost/',
    'http://[::1]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'javascript:alert(1)',
    'https://user:pass@example.com/',
    'http://router/',
    'not a url',
    '',
    5,
  ]) {
    assert.throws(() => validateTriggerUrl(bad), /url|address|http/i, `must refuse ${String(bad)}`);
  }

  assert.equal(validateTriggerUrl('https://example.com'), 'https://example.com');
  assert.equal(validateTriggerUrl('http://example.com/news'), 'http://example.com/news');
  assert.equal(validateTriggerUrl('https://93.184.216.34/page'), 'https://93.184.216.34/page');
  assert.equal(validateTriggerUrl('  https://example.com/  '), 'https://example.com/');
});

test('H1: validateTriggerUrl refuses shorthand/octal/hex/numeric hosts and DNS results that are private', async () => {
  for (const bad of [
    'http://127.1/',
    'http://127.0.1/',
    'http://10.1/',
    'http://192.168.1/',
    'http://0177.0.0.1/',
    'http://0x7f000001/',
    'http://2130706433/',
    'http://01.example.com/',
    'http://0x7f.0.0.1/',
  ]) {
    assert.throws(() => validateTriggerUrl(bad), /url|host|address|shorthand/i, `must refuse ${bad}`);
  }

  const lookupOf = (addresses) => async (hostname, options) => {
    assert.equal(hostname, 'example.com');
    assert.equal(options.all, true);
    return addresses.map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    }));
  };
  assert.equal(
    await resolveAndValidateTriggerUrl('https://example.com/', lookupOf(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'])),
    'https://example.com/'
  );
  for (const address of [
    '127.0.0.1', '10.0.0.5', '172.16.4.2', '192.168.1.9', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '::1', '::', 'fc00::1', 'fd00:ec2::254', 'fe80::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.5', '::ffff:169.254.169.254',
  ]) {
    await assert.rejects(
      resolveAndValidateTriggerUrl('https://example.com/', lookupOf([address])),
      /public|private|local/i,
      `must refuse resolved address ${address}`
    );
  }
  await assert.rejects(
    resolveAndValidateTriggerUrl('https://example.com/', lookupOf(['93.184.216.34', '10.0.0.5'])),
    /public|private|local/i,
    'must refuse when ANY resolved address is private'
  );
  await assert.rejects(
    resolveAndValidateTriggerUrl('https://example.com/', async () => { throw new Error('NXDOMAIN'); }),
    /resolved/i
  );
  await assert.rejects(resolveAndValidateTriggerUrl('https://example.com/', async () => []), /resolved/i);
});

test('computeTextDiff sends only the changed lines and caps the diff text', () => {
  const previous = 'alpha\nbeta\ngamma\ndelta';
  const current = 'alpha\nbeta changed\ngamma\ndelta\nepsilon';
  const diff = computeTextDiff(previous, current);
  assert.equal(diff.changed, true);
  assert.equal(diff.addedLines, 2);
  assert.equal(diff.removedLines, 1);
  assert.ok(diff.diffText.includes('- beta'), diff.diffText);
  assert.ok(diff.diffText.includes('+ beta changed'), diff.diffText);
  assert.ok(diff.diffText.includes('+ epsilon'), diff.diffText);
  assert.equal(diff.diffText.includes('alpha'), false, 'unchanged lines are not sent');
  assert.equal(diff.diffText.includes('gamma'), false, 'unchanged lines are not sent');
  assert.equal(diff.diffText.includes('delta'), false, 'unchanged lines are not sent');

  const same = computeTextDiff(previous, previous);
  assert.deepEqual(same, { changed: false, diffText: '', addedLines: 0, removedLines: 0 });

  const added = computeTextDiff('', 'one\ntwo');
  assert.equal(added.changed, true);
  assert.equal(added.addedLines, 2);
  assert.equal(added.removedLines, 0);

  const removed = computeTextDiff('one\ntwo', '');
  assert.equal(removed.changed, true);
  assert.equal(removed.addedLines, 0);
  assert.equal(removed.removedLines, 2);

  const manyLines = Array.from({ length: 600 }, (_, index) => `new line number ${index} with some text`).join('\n');
  const capped = computeTextDiff('', manyLines);
  assert.equal(capped.changed, true);
  assert.equal(capped.addedLines, 600);
  assert.ok(capped.diffText.length <= MAX_DIFF_CHARS, `diff length ${capped.diffText.length}`);
  assert.ok(capped.diffText.includes('truncated'));
});

test('webpage trigger enforces the 15 minute minimum, clamps limits and passes only changed lines', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const service = createTriggersService(db);
    const trigger = service.createTrigger({
      kind: 'webpage',
      name: 'Watch page',
      url: 'https://example.com/page',
      intervalMinutes: 5,
    });
    assert.equal(trigger.intervalMinutes, MIN_WEBPAGE_INTERVAL_MINUTES);
    assert.equal(trigger.maxPerHour, DEFAULT_MAX_PER_HOUR);
    assert.equal(trigger.hourlyBudgetUsd, DEFAULT_HOURLY_BUDGET_USD);

    const updated = service.updateTrigger(trigger.id, { intervalMinutes: 3 });
    assert.equal(updated.intervalMinutes, 15);

    const high = service.createTrigger({
      kind: 'webpage', url: 'https://example.org/', maxPerHour: 99, hourlyBudgetUsd: 99,
    });
    assert.equal(high.maxPerHour, MAX_PER_HOUR_LIMIT);
    assert.equal(high.hourlyBudgetUsd, 10);
    const low = service.createTrigger({
      kind: 'webpage', url: 'https://example.net/', maxPerHour: 0, hourlyBudgetUsd: 0.001,
    });
    assert.equal(low.maxPerHour, 1);
    assert.equal(low.hourlyBudgetUsd, 0.01);

    const first = service.checkWebpageSnapshot(trigger.id, 'header\nprice 10\nfooter');
    assert.equal(first.changed, false);
    assert.equal(first.firstSnapshot, true);
    const same = service.checkWebpageSnapshot(trigger.id, 'header\nprice 10\nfooter');
    assert.equal(same.changed, false);
    assert.equal(service.listEvents(trigger.id).length, 0, 'no event when nothing changed');

    const changed = service.checkWebpageSnapshot(trigger.id, 'header\nprice 12\nfooter\nnew item', 0.05);
    assert.equal(changed.changed, true);
    assert.ok(changed.diffText.includes('- price 10'));
    assert.ok(changed.diffText.includes('+ price 12'));
    assert.ok(changed.diffText.includes('+ new item'));
    assert.equal(changed.diffText.includes('header'), false);
    assert.equal(changed.diffText.includes('footer'), false);
    assert.equal(changed.addedLines, 2);
    assert.equal(changed.removedLines, 1);
    assert.equal(changed.event.origin, 'trigger');
    assert.equal(changed.event.countsAsOwnerWord, false);
    assert.equal(changed.event.costUsd, 0.05);
    assert.equal(changed.event.eventType, 'webpage_change');
    assert.equal(typeof changed.event.createdAt, 'string');
    assert.equal(changed.runsThisHour, 1);
    assert.equal(changed.costThisHourUsd, 0.05);

    for (const bad of [
      { kind: 'webpage', url: 'http://127.0.0.1/' },
      { kind: 'webpage', url: 'file:///etc/passwd' },
      { kind: 'nope' },
      {},
    ]) {
      assert.throws(() => service.createTrigger(bad), /url|kind|page|http/i, JSON.stringify(bad));
    }
  } finally {
    db.close();
  }
});

test('webhook key is shown once on create, never listed, and X-Trigger-Key is timing-safe checked', async () => {
  const srv = await startServer();
  try {
    assert.equal((await srv.request('/api/triggers', { key: null })).status, 401);
    assert.equal((await srv.request('/api/triggers', { key: MCP_KEY })).status, 403);

    const created = await srv.request('/api/triggers', {
      method: 'POST',
      body: { kind: 'webhook', name: 'Door sensor', maxPerHour: 5 },
    });
    assert.equal(created.status, 201, created.text);
    const trigger = created.body.trigger;
    const key = created.body.webhookKey;
    assert.equal(typeof key, 'string');
    assert.ok(key.length >= 32, 'webhook key is long');
    assert.equal(trigger.webhookKey, key, 'key is returned once on create');
    assert.equal(trigger.webhookPath, `/api/webhooks/${trigger.id}`);
    assert.equal(trigger.kind, 'webhook');

    const list = await srv.request('/api/triggers');
    assert.equal(list.status, 200, list.text);
    assert.equal(list.body.triggers.length, 1);
    assert.equal(list.text.includes(key), false, 'the key is never in GET /api/triggers');
    assert.equal(list.body.triggers[0].webhookKey, undefined);
    assert.equal(list.body.triggers[0].webhookKeyHash, undefined);

    const eventsEmpty = await srv.request(`/api/triggers/${trigger.id}/events`);
    assert.equal(eventsEmpty.status, 200, eventsEmpty.text);
    assert.equal(eventsEmpty.body.events.length, 0);

    const missingKey = await srv.request(`/api/webhooks/${trigger.id}`, {
      method: 'POST', key: null, body: { sensor: 'open' },
    });
    assert.equal(missingKey.status, 401);
    const wrongKey = await srv.request(`/api/webhooks/${trigger.id}`, {
      method: 'POST', key: null, body: { sensor: 'open' }, headers: { 'x-trigger-key': 'wrong-key' },
    });
    assert.equal(wrongKey.status, 401);
    const sameLengthWrong = await srv.request(`/api/webhooks/${trigger.id}`, {
      method: 'POST', key: null, body: { sensor: 'open' }, headers: { 'x-trigger-key': 'a'.repeat(key.length) },
    });
    assert.equal(sameLengthWrong.status, 401);

    // L7: the key is checked before the body is read or parsed. A wrong or missing key
    // returns 401 even for a huge invalid body that would otherwise be 413 or 400.
    const hugeInvalid = await srv.request(`/api/webhooks/${trigger.id}`, {
      method: 'POST',
      key: null,
      raw: `{${'x'.repeat(2 * 1024 * 1024 + 100)}`,
      headers: { 'x-trigger-key': 'wrong-key', 'content-type': 'application/json' },
    });
    assert.equal(hugeInvalid.status, 401, hugeInvalid.text);
    const missingInvalid = await srv.request(`/api/webhooks/${trigger.id}`, {
      method: 'POST',
      key: null,
      raw: '{not valid json',
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(missingInvalid.status, 401, missingInvalid.text);
    assert.equal(srv.output().includes('Body must be valid JSON'), false);

    const good = await srv.request(`/api/webhooks/${trigger.id}`, {
      method: 'POST', key: null, body: { sensor: 'open', room: 'hall' }, headers: { 'x-trigger-key': key },
    });
    assert.equal(good.status, 200, good.text);
    assert.equal(good.body.event.origin, 'trigger');
    assert.equal(good.body.event.countsAsOwnerWord, false);
    assert.equal(good.body.event.eventType, 'webhook');
    assert.equal(good.body.event.triggerId, trigger.id);
    assert.equal(good.body.event.payload.sensor, 'open');
    assert.equal(good.body.event.payload.room, 'hall');
    assert.equal(good.body.event.costUsd, 0);

    const events = await srv.request(`/api/triggers/${trigger.id}/events`);
    assert.equal(events.status, 200, events.text);
    assert.equal(events.body.events.length, 1);
    assert.equal(events.body.events[0].countsAsOwnerWord, false);
    assert.equal(events.text.includes(key), false, 'the key is never in the event history');

    const history = await srv.tool('trigger_history', { triggerId: trigger.id });
    assert.equal(history.isError, false, history.text);
    assert.equal(history.data.events.length, 1);
    assert.equal(history.data.events[0].countsAsOwnerWord, false);
    assert.equal(history.data.events[0].origin, 'trigger');
    assert.equal(history.text.includes(key), false, 'the key is never in MCP history');

    assert.equal((await srv.request(`/api/webhooks/${trigger.id}`, { method: 'GET', key: null })).status, 405);
  } finally {
    await srv.cleanup();
  }
});

test('hourly run cap and hourly budget cap refuse excess fires with countsAsOwnerWord false', async () => {
  const srv = await startServer();
  try {
    const runTrigger = await srv.request('/api/triggers', {
      method: 'POST',
      body: { kind: 'phone_event', name: 'arrived_home', maxPerHour: 2 },
    });
    assert.equal(runTrigger.status, 201, runTrigger.text);
    const runId = runTrigger.body.trigger.id;
    for (let i = 0; i < 2; i += 1) {
      const fired = await srv.request(`/api/triggers/${runId}/phone-event`, {
        method: 'POST', body: { event: 'arrived_home' },
      });
      assert.equal(fired.status, 200, fired.text);
      assert.equal(fired.body.event.origin, 'trigger');
      assert.equal(fired.body.event.countsAsOwnerWord, false);
    }
    const rateLimited = await srv.request(`/api/triggers/${runId}/phone-event`, {
      method: 'POST', body: { event: 'arrived_home' },
    });
    assert.equal(rateLimited.status, 429, rateLimited.text);
    assert.equal(rateLimited.body.code, 'rate_limited');
    assert.ok(rateLimited.text.includes('rate_limited'));
    const runEvents = await srv.request(`/api/triggers/${runId}/events`);
    assert.equal(runEvents.body.events.length, 2, 'refused fire records no event');
    assert.ok(runEvents.body.events.every((event) => event.countsAsOwnerWord === false));

    const budgetTrigger = await srv.request('/api/triggers', {
      method: 'POST',
      body: { kind: 'phone_event', name: 'left_home', maxPerHour: 10, hourlyBudgetUsd: 0.05 },
    });
    assert.equal(budgetTrigger.status, 201, budgetTrigger.text);
    const budgetId = budgetTrigger.body.trigger.id;
    const first = await srv.request(`/api/triggers/${budgetId}/phone-event`, {
      method: 'POST', body: { event: 'left_home', costUsd: 0.05 },
    });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.event.costUsd, 0.05);
    const overBudget = await srv.request(`/api/triggers/${budgetId}/phone-event`, {
      method: 'POST', body: { event: 'left_home', costUsd: 0.01 },
    });
    assert.equal(overBudget.status, 429, overBudget.text);
    assert.equal(overBudget.body.code, 'budget_exceeded');
    assert.ok(overBudget.text.includes('budget_exceeded'));
    const budgetEvents = await srv.request(`/api/triggers/${budgetId}/events`);
    assert.equal(budgetEvents.body.events.length, 1, 'refused fire records no event');
    assert.equal(budgetEvents.body.events[0].countsAsOwnerWord, false);
    assert.equal(budgetEvents.body.events[0].costUsd, 0.05);

    const changedBudget = await srv.request(`/api/triggers/${budgetId}`, {
      method: 'PATCH', body: { hourlyBudgetUsd: 0.5, maxPerHour: 3 },
    });
    assert.equal(changedBudget.status, 200, changedBudget.text);
    assert.equal(changedBudget.body.trigger.maxPerHour, 3);
    assert.equal(changedBudget.body.trigger.hourlyBudgetUsd, 0.5);
    const afterRaise = await srv.request(`/api/triggers/${budgetId}/phone-event`, {
      method: 'POST', body: { event: 'left_home' },
    });
    assert.equal(afterRaise.status, 200, afterRaise.text);
  } finally {
    await srv.cleanup();
  }
});

test('phone event trigger persists in SQLite across restart and MCP trigger tools work end to end', async () => {
  const dir = tempDir('my-apps-triggers-');
  let srv = await startServer({ dir });
  try {
    const created = await srv.tool('trigger_create', {
      kind: 'phone_event',
      name: 'charging_started',
      events: ['charging_started', 'custom'],
    });
    assert.equal(created.isError, false, created.text);
    const id = created.data.id;
    assert.equal(created.data.runsThisHour, 0);
    assert.equal(created.data.costThisHourUsd, 0);
    assert.deepEqual(created.data.events, ['charging_started', 'custom']);

    const page = await srv.tool('trigger_create', {
      kind: 'webpage', url: 'https://example.com', intervalMinutes: 1,
    });
    assert.equal(page.isError, false, page.text);
    assert.equal(page.data.intervalMinutes, 15);

    const hook = await srv.tool('trigger_create', { kind: 'webhook', name: 'MCP hook' });
    assert.equal(hook.isError, false, hook.text);
    assert.equal(typeof hook.data.webhookKey, 'string');

    const fired = await srv.request(`/api/triggers/${id}/phone-event`, {
      method: 'POST', body: { event: 'charging_started', level: 80 },
    });
    assert.equal(fired.status, 200, fired.text);
    assert.equal(fired.body.event.eventName, 'charging_started');
    assert.equal(fired.body.event.payload.level, 80);
    assert.equal(fired.body.event.origin, 'trigger');
    assert.equal(fired.body.event.countsAsOwnerWord, false);

    const notAllowed = await srv.request(`/api/triggers/${id}/phone-event`, {
      method: 'POST', body: { event: 'arrived_home' },
    });
    assert.equal(notAllowed.status, 400);

    const listed = await srv.tool('trigger_list', {});
    assert.equal(listed.isError, false, listed.text);
    assert.equal(listed.data.triggers.length, 3);
    assert.equal(listed.text.includes(hook.data.webhookKey), false, 'trigger_list never returns the webhook key');
    assert.ok(listed.data.triggers.some((one) => one.id === id));

    const history = await srv.tool('trigger_history', { triggerId: id });
    assert.equal(history.isError, false, history.text);
    assert.equal(history.data.count, 1);
    assert.equal(history.data.events[0].eventName, 'charging_started');
    assert.equal(history.data.events[0].countsAsOwnerWord, false);
    assert.equal(history.data.events[0].origin, 'trigger');
    assert.equal(typeof history.data.events[0].createdAt, 'string');
  } finally {
    await srv.stop();
  }

  const checkDb = new DatabaseSync(path.join(dir, 'my-apps.db'));
  try {
    assert.equal(checkDb.prepare('SELECT COUNT(*) AS n FROM triggers').get().n, 3);
    assert.equal(checkDb.prepare('SELECT COUNT(*) AS n FROM trigger_events').get().n, 1);
    const eventRow = checkDb.prepare('SELECT origin, counts_as_owner_word FROM trigger_events').get();
    assert.equal(eventRow.origin, 'trigger');
    assert.equal(eventRow.counts_as_owner_word, 0);
  } finally {
    checkDb.close();
  }

  srv = await startServer({ dir });
  try {
    const listed = await srv.tool('trigger_list', {});
    assert.equal(listed.isError, false, listed.text);
    assert.equal(listed.data.triggers.length, 3, 'triggers persist across a restart');
    const phone = listed.data.triggers.find((one) => one.name === 'charging_started');
    assert.ok(phone, 'the phone event trigger is still there');
    assert.equal(phone.runsThisHour, 1);
    const history = await srv.tool('trigger_history', { triggerId: phone.id });
    assert.equal(history.isError, false, history.text);
    assert.equal(history.data.events.length, 1);
    assert.equal(history.data.events[0].eventName, 'charging_started');

    const deleted = await srv.tool('trigger_delete', { id: phone.id });
    assert.equal(deleted.isError, false, deleted.text);
    assert.equal((await srv.tool('trigger_list', {})).data.triggers.length, 2);
    assert.equal((await srv.tool('trigger_history', { triggerId: phone.id })).isError, true);

    for (const bad of [
      {},
      { kind: 'nope' },
      { kind: 'webpage' },
      { kind: 'webpage', url: 'http://127.0.0.1/' },
      { kind: 'webpage', url: 'https://example.com', extra: 1 },
      { kind: 'webhook', url: 'https://example.com' },
    ]) {
      assert.equal((await srv.tool('trigger_create', bad)).isError, true, JSON.stringify(bad));
    }
    assert.equal((await srv.tool('trigger_delete', {})).isError, true);
    assert.equal((await srv.tool('trigger_delete', { id: 'missing' })).isError, true);
    assert.equal((await srv.tool('trigger_history', { limit: 0 })).isError, true);
    assert.equal((await srv.tool('trigger_history', { limit: 201 })).isError, true);
    assert.equal((await srv.tool('trigger_list', { extra: 1 })).isError, true);
    const allHistory = await srv.tool('trigger_history', { limit: 10 });
    assert.equal(allHistory.isError, false, allHistory.text);
    assert.equal(allHistory.data.events.length, 0, 'deleting a trigger removes its events');
  } finally {
    await srv.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
