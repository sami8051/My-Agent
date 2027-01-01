// TASK-2U: Calm by design. Topic controls, daily maximum, quiet hours, weekends
// off, Morning brief deferral and per-message calm feedback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'calm-prefs.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function makePrefs(overrides = {}) {
  return {
    dailyMax: 3,
    quietHours: { enabled: true, start: '22:00', end: '08:00' },
    weekendsOff: false,
    topics: {
      calendar: { enabled: true, weekendsOff: false, lessCount: 0, autoPaused: false },
      mail: { enabled: true, weekendsOff: false, lessCount: 0, autoPaused: false },
      tasks: { enabled: true, weekendsOff: false, lessCount: 0, autoPaused: false },
      apps: { enabled: true, weekendsOff: false, lessCount: 0, autoPaused: false },
      finance: { enabled: true, weekendsOff: false, lessCount: 0, autoPaused: false },
      suggestions: { enabled: true, weekendsOff: false, lessCount: 0, autoPaused: false },
    },
    deferred: [],
    ...overrides,
  };
}

test('calm defaults and topic list match the calm contract', async () => {
  const { CALM_TOPICS, DEFAULT_CALM_PREFS } = await import(moduleUrl);
  assert.deepEqual(CALM_TOPICS, ['calendar', 'mail', 'tasks', 'apps', 'finance', 'suggestions']);
  assert.equal(DEFAULT_CALM_PREFS.dailyMax, 3);
  assert.deepEqual(DEFAULT_CALM_PREFS.quietHours, { enabled: true, start: '22:00', end: '08:00' });
  assert.equal(DEFAULT_CALM_PREFS.weekendsOff, false);
  for (const topic of CALM_TOPICS) {
    assert.deepEqual(DEFAULT_CALM_PREFS.topics[topic], {
      enabled: true,
      weekendsOff: false,
      lessCount: 0,
      autoPaused: false,
    });
  }
  assert.deepEqual(DEFAULT_CALM_PREFS.deferred, []);
});

test('validateCalmPrefsPatch accepts valid patches and rejects bad keys and values', async () => {
  const { validateCalmPrefsPatch } = await import(moduleUrl);
  const valid = validateCalmPrefsPatch({
    dailyMax: 20,
    quietHours: { enabled: false, start: '13:00', end: '15:00' },
    weekendsOff: true,
    topics: {
      calendar: { enabled: false, weekendsOff: true },
      mail: { enabled: true, weekendsOff: false, lessCount: 2, autoPaused: false },
    },
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.patch.dailyMax, 20);
  assert.equal(valid.patch.quietHours.start, '13:00');
  assert.equal(valid.patch.topics.calendar.enabled, false);
  assert.equal(valid.patch.topics.mail.lessCount, 2);

  assert.equal(validateCalmPrefsPatch({ dailyMax: 0 }).ok, true);
  assert.equal(validateCalmPrefsPatch({}).ok, true);

  for (const bad of [
    null,
    undefined,
    [],
    'dailyMax',
    { unknownKey: true },
    { dailyMax: -1 },
    { dailyMax: 21 },
    { dailyMax: 2.5 },
    { dailyMax: '3' },
    { weekendsOff: 'yes' },
    { quietHours: { start: '24:00' } },
    { quietHours: { start: '9:00' } },
    { quietHours: { end: '12:60' } },
    { quietHours: { end: '12:00:00' } },
    { quietHours: { enabled: true, extra: 1 } },
    { quietHours: '22:00-08:00' },
    { topics: { unknown: { enabled: true } } },
    { topics: { mail: { unknown: true } } },
    { topics: { mail: { enabled: 'true' } } },
    { topics: { mail: { lessCount: -1 } } },
    { topics: { mail: { lessCount: 1.5 } } },
  ]) {
    const answer = validateCalmPrefsPatch(bad);
    assert.equal(answer.ok, false, JSON.stringify(bad));
    assert.equal(typeof answer.message, 'string');
    assert.ok(answer.message.length > 5);
  }
});

test('isInQuietHours handles overnight, daytime and disabled ranges', async () => {
  const { isInQuietHours } = await import(moduleUrl);
  const overnight = { enabled: true, start: '22:00', end: '08:00' };
  const daytime = { enabled: true, start: '13:00', end: '15:00' };
  const at = (hours, minutes) => new Date(2027, 0, 6, hours, minutes, 0);

  assert.equal(isInQuietHours(at(22, 0), overnight), true);
  assert.equal(isInQuietHours(at(23, 30), overnight), true);
  assert.equal(isInQuietHours(at(0, 0), overnight), true);
  assert.equal(isInQuietHours(at(7, 59), overnight), true);
  assert.equal(isInQuietHours(at(8, 0), overnight), false);
  assert.equal(isInQuietHours(at(21, 59), overnight), false);
  assert.equal(isInQuietHours(at(12, 0), overnight), false);

  assert.equal(isInQuietHours(at(13, 0), daytime), true);
  assert.equal(isInQuietHours(at(14, 30), daytime), true);
  assert.equal(isInQuietHours(at(15, 0), daytime), false);
  assert.equal(isInQuietHours(at(12, 59), daytime), false);

  assert.equal(isInQuietHours(at(23, 0), { ...overnight, enabled: false }), false);
  assert.equal(isInQuietHours(at(14, 0), { ...daytime, enabled: false }), false);
  assert.equal(isInQuietHours(at(14, 0), null), false);
  assert.equal(isInQuietHours(at(14, 0), { enabled: true, start: '22:00', end: '22:00' }), false);
});

test('decideCalmDelivery chooses now, Morning brief or drop', async () => {
  const { decideCalmDelivery } = await import(moduleUrl);
  const wednesday = new Date(2027, 0, 6, 10, 0, 0);
  const saturday = new Date(2027, 0, 9, 10, 0, 0);
  const lateNight = new Date(2027, 0, 6, 23, 30, 0);

  const normal = decideCalmDelivery({
    topic: 'calendar',
    now: wednesday,
    prefs: makePrefs(),
    sentTodayCount: 1,
  });
  assert.deepEqual(normal, { deliverNow: true, destination: 'now', reason: 'ok' });

  const quiet = decideCalmDelivery({
    topic: 'calendar',
    now: lateNight,
    prefs: makePrefs(),
    sentTodayCount: 0,
  });
  assert.deepEqual(quiet, {
    deliverNow: false,
    destination: 'morning_brief',
    reason: 'quiet_hours',
  });

  const capped = decideCalmDelivery({
    topic: 'mail',
    now: wednesday,
    prefs: makePrefs({ dailyMax: 3 }),
    sentTodayCount: 3,
  });
  assert.deepEqual(capped, {
    deliverNow: false,
    destination: 'morning_brief',
    reason: 'daily_cap',
  });

  const zeroMax = decideCalmDelivery({
    topic: 'mail',
    now: wednesday,
    prefs: makePrefs({ dailyMax: 0 }),
    sentTodayCount: 0,
  });
  assert.equal(zeroMax.destination, 'morning_brief');
  assert.equal(zeroMax.reason, 'daily_cap');

  const globalWeekend = decideCalmDelivery({
    topic: 'apps',
    now: saturday,
    prefs: makePrefs({ weekendsOff: true }),
    sentTodayCount: 0,
  });
  assert.deepEqual(globalWeekend, {
    deliverNow: false,
    destination: 'morning_brief',
    reason: 'weekend_off',
  });

  const topicWeekendPrefs = makePrefs();
  topicWeekendPrefs.topics.finance.weekendsOff = true;
  const topicWeekend = decideCalmDelivery({
    topic: 'finance',
    now: saturday,
    prefs: topicWeekendPrefs,
    sentTodayCount: 0,
  });
  assert.deepEqual(topicWeekend, {
    deliverNow: false,
    destination: 'morning_brief',
    reason: 'weekend_off',
  });

  const topicOffPrefs = makePrefs();
  topicOffPrefs.topics.tasks.enabled = false;
  const off = decideCalmDelivery({
    topic: 'tasks',
    now: wednesday,
    prefs: topicOffPrefs,
    sentTodayCount: 0,
  });
  assert.deepEqual(off, { deliverNow: false, destination: 'drop', reason: 'topic_off' });

  const pausedPrefs = makePrefs();
  pausedPrefs.topics.suggestions.autoPaused = true;
  pausedPrefs.topics.suggestions.enabled = false;
  const paused = decideCalmDelivery({
    topic: 'suggestions',
    now: wednesday,
    prefs: pausedPrefs,
    sentTodayCount: 0,
  });
  assert.deepEqual(paused, { deliverNow: false, destination: 'drop', reason: 'auto_paused' });
});

test('recordCalmFeedback auto-pauses after three declines and restore_topic brings it back', async () => {
  const { recordCalmFeedback } = await import(moduleUrl);
  const now = new Date(2027, 0, 6, 10, 0, 0);
  let prefs = makePrefs();

  const first = recordCalmFeedback({ action: 'less_like_this', topic: 'mail', now, prefs });
  assert.equal(first.ok, true);
  assert.equal(first.prefs.topics.mail.lessCount, 1);
  assert.equal(first.prefs.topics.mail.autoPaused, false);
  assert.equal(first.notice, null);
  assert.equal(prefs.topics.mail.lessCount, 0, 'input prefs must not change');

  const second = recordCalmFeedback({
    action: 'less_like_this',
    topic: 'mail',
    now,
    prefs: first.prefs,
  });
  assert.equal(second.prefs.topics.mail.lessCount, 2);
  assert.equal(second.prefs.topics.mail.autoPaused, false);
  assert.equal(second.notice, null);

  const third = recordCalmFeedback({
    action: 'less_like_this',
    topic: 'mail',
    now,
    prefs: second.prefs,
  });
  assert.equal(third.prefs.topics.mail.lessCount, 3);
  assert.equal(third.prefs.topics.mail.autoPaused, true);
  assert.equal(third.prefs.topics.mail.enabled, false);
  assert.equal(
    third.notice,
    'Paused mail updates after three declines. You can turn it back on in Settings > Calm & quiet.',
  );

  const restored = recordCalmFeedback({
    action: 'restore_topic',
    topic: 'mail',
    now,
    prefs: third.prefs,
  });
  assert.equal(restored.prefs.topics.mail.lessCount, 0);
  assert.equal(restored.prefs.topics.mail.autoPaused, false);
  assert.equal(restored.prefs.topics.mail.enabled, true);

  const weekend = recordCalmFeedback({
    action: 'not_on_weekends',
    topic: 'calendar',
    now,
    prefs,
  });
  assert.equal(weekend.prefs.topics.calendar.weekendsOff, true);

  const badAction = recordCalmFeedback({ action: 'mute_all', topic: 'mail', now, prefs });
  assert.equal(badAction.ok, false);
  const badTopic = recordCalmFeedback({ action: 'later', topic: 'unknown', now, prefs });
  assert.equal(badTopic.ok, false);
  const noItem = recordCalmFeedback({ action: 'later', topic: 'mail', now, prefs });
  assert.equal(noItem.ok, false);
});

test('recordCalmFeedback later queues for the next Morning brief without duplicates', async () => {
  const { recordCalmFeedback } = await import(moduleUrl);
  const now = new Date(2027, 0, 6, 10, 0, 0);
  const prefs = makePrefs();

  const later = recordCalmFeedback({
    action: 'later',
    topic: 'calendar',
    itemId: 'item-1',
    title: 'Team stand-up at 11:00',
    now,
    prefs,
  });
  assert.equal(later.ok, true);
  assert.equal(later.prefs.deferred.length, 1);
  const entry = later.prefs.deferred[0];
  assert.equal(entry.itemId, 'item-1');
  assert.equal(entry.topic, 'calendar');
  assert.equal(entry.title, 'Team stand-up at 11:00');
  assert.equal(entry.deferredAt, now.toISOString());
  assert.equal(entry.forBriefDate, '2027-01-07');

  const duplicate = recordCalmFeedback({
    action: 'later',
    topic: 'calendar',
    itemId: 'item-1',
    title: 'Team stand-up at 11:00',
    now,
    prefs: later.prefs,
  });
  assert.equal(duplicate.prefs.deferred.length, 1);
  assert.equal(duplicate.prefs.deferred[0].itemId, 'item-1');

  let bounded = prefs;
  for (let index = 0; index < 60; index += 1) {
    bounded = recordCalmFeedback({
      action: 'later',
      topic: 'tasks',
      itemId: `item-${index}`,
      title: `Task ${index}`,
      now,
      prefs: bounded,
    }).prefs;
  }
  assert.equal(bounded.deferred.length, 50);
  assert.equal(bounded.deferred[0].itemId, 'item-10');
  assert.equal(bounded.deferred[49].itemId, 'item-59');
});

test('loadCalmPrefs and saveCalmPrefs round-trip atomically in a temp folder', async () => {
  const { loadCalmPrefs, saveCalmPrefs } = await import(moduleUrl);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'myagent-calm-'));
  const file = path.join(folder, 'nested', 'calm-prefs.json');
  try {
    const missing = await loadCalmPrefs(file);
    assert.equal(missing.dailyMax, 3);
    assert.equal(missing.quietHours.start, '22:00');
    assert.equal(missing.topics.mail.enabled, true);

    const prefs = makePrefs({
      dailyMax: 7,
      quietHours: { enabled: true, start: '23:00', end: '06:30' },
      weekendsOff: true,
      deferred: [
        {
          itemId: 'item-9',
          topic: 'mail',
          title: 'Invoice ready',
          deferredAt: '2027-01-06T10:00:00.000Z',
          forBriefDate: '2027-01-07',
        },
      ],
    });
    prefs.topics.mail = { enabled: false, weekendsOff: true, lessCount: 2, autoPaused: false };
    const saved = await saveCalmPrefs(file, prefs);
    assert.equal(saved.dailyMax, 7);

    const loaded = await loadCalmPrefs(file);
    assert.equal(loaded.dailyMax, 7);
    assert.deepEqual(loaded.quietHours, { enabled: true, start: '23:00', end: '06:30' });
    assert.equal(loaded.weekendsOff, true);
    assert.deepEqual(loaded.topics.mail, {
      enabled: false,
      weekendsOff: true,
      lessCount: 2,
      autoPaused: false,
    });
    assert.deepEqual(loaded.deferred, prefs.deferred);

    const entries = fs.readdirSync(path.dirname(file));
    assert.deepEqual(entries, ['calm-prefs.json'], 'no temp file may be left behind');

    fs.writeFileSync(file, '{ not valid json', 'utf8');
    const corrupt = await loadCalmPrefs(file);
    assert.equal(corrupt.dailyMax, 3);
    assert.equal(corrupt.weekendsOff, false);
    assert.deepEqual(corrupt.deferred, []);

    fs.writeFileSync(file, '"just a string"', 'utf8');
    const wrongShape = await loadCalmPrefs(file);
    assert.equal(wrongShape.dailyMax, 3);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('calm IPC, preload, bridge and Windows UI are wired with safe checks', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(main, /import \{\n  applyCalmPrefsPatch,\n  loadCalmPrefs,\n  recordCalmFeedback,\n  saveCalmPrefs,\n  validateCalmPrefsPatch,\n\} from '\.\/myagent\/calm-prefs\.mjs';/);
  assert.match(main, /function calmPrefsPath\(\) \{\n  return join\(app\.getPath\('userData'\), 'calm-prefs\.json'\);\n\}/);
  for (const channel of ['myagent:calm:get', 'myagent:calm:update', 'myagent:calm:feedback']) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('${channel}', async \\(event(?:, [a-z]+)?\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `${channel} must check isEngine(event)`,
    );
  }
  const start = main.indexOf("ipcMain.handle('myagent:calm:get'");
  const end = main.indexOf("ipcMain.handle('myagent:backup:status'");
  assert.ok(start > 0 && end > start, 'calm handlers must exist');
  const handler = main.slice(start, end);
  assert.match(handler, /validateCalmPrefsPatch\(patch\)/);
  assert.match(handler, /recordCalmFeedback\(\{/);
  assert.match(handler, /saveCalmPrefs\(calmPrefsPath\(\), next\)/);
  assert.equal(/authToken|engineOrigin|Bearer/.test(handler), false, 'tokens stay in main only');

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /calm: \{\n    get: \(\) => invoke\('myagent:calm:get'\),\n    update: \(patch\) => invoke\('myagent:calm:update', patch\),\n    feedback: \(payload\) => invoke\('myagent:calm:feedback', payload\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'calm?: {',
    'export async function myAgentCalmGet',
    'export async function myAgentCalmUpdate',
    'export async function myAgentCalmFeedback',
    'export type MyAgentCalmPrefs',
    'export type MyAgentCalmTopic',
    'export type MyAgentCalmAnswer',
    'feedback(payload: {',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.equal(bridge.includes('myagent:calm:get'), false, 'the renderer bridge must not name the IPC channel');
  assert.equal(bridge.includes('myagent:calm:update'), false);
  assert.equal(bridge.includes('myagent:calm:feedback'), false);

  const settings = read('src/web/components/calm-settings.tsx');
  for (const needed of [
    'Calm & quiet',
    'Daily maximum',
    'min={0}',
    'max={20}',
    'Quiet hours',
    'Not on weekends',
    'Calendar',
    'Mail',
    'Tasks',
    'Apps',
    'Finance',
    'Suggestions',
    'Restore',
    'next Morning brief',
    'myAgentCalmGet',
    'myAgentCalmUpdate',
    'myAgentCalmFeedback',
    'dir="auto"',
    'aria-live="polite"',
  ]) {
    assert.ok(settings.includes(needed), `calm settings UI is missing: ${needed}`);
  }

  const feedback = read('src/web/components/calm-feedback-bar.tsx');
  for (const needed of [
    'Less like this',
    'Not on weekends',
    'Later',
    'less_like_this',
    'not_on_weekends',
    'later',
    'myAgentCalmFeedback',
    'dir="auto"',
    'aria-live="polite"',
    'role="status"',
    "aria-label=\"Calm feedback\"",
    'myAgentCalmFeedback({ action, topic, itemId, title })',
  ]) {
    assert.ok(feedback.includes(needed), `calm feedback bar is missing: ${needed}`);
  }

  const brief = read('src/web/components/morning-brief-card.tsx');
  assert.match(brief, /import \{ CalmFeedbackBar \} from '\.\/calm-feedback-bar';/);
  assert.match(brief, /<CalmFeedbackBar topic="suggestions" itemId=\{message\.id\} title="Morning brief" \/>/);

  const message = read('src/web/components/message.tsx');
  assert.match(message, /import \{ MessageCalmFeedbackBar \} from '\.\/calm-feedback-bar';/);
  assert.match(message, /<MessageCalmFeedbackBar message=\{message\} \/>/);

  const accountSettings = read('src/web/components/account-settings.tsx');
  assert.match(accountSettings, /import \{ CalmSettings \} from '\.\/calm-settings';/);
  assert.match(accountSettings, /<CalmSettings \/>/);
  assert.match(accountSettings, /Calm &amp; quiet/);

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/settings/calm'], 'Settings > Calm & quiet');
  assert.ok(groups.settings.includes('/settings/calm'), 'settings group must include it');
  assert.ok(groups.workspace.includes('/settings/calm'), 'workspace routes must include it');
  assert.match(read('src/web/components/account-menu.tsx'), /\| 'Calm & quiet'/);

  for (const file of [
    'src/web/components/calm-settings.tsx',
    'src/web/components/calm-settings.css',
    'src/web/components/calm-feedback-bar.tsx',
    'src/web/components/calm-feedback-bar.css',
  ]) {
    assert.equal(fs.existsSync(path.join(nodDir(), file)), true, `${file} must exist`);
    const text = read(file);
    assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${file} must have no TODO`);
    assert.equal(/\bNod\b|\bn8n\b/.test(text), false, `${file} must not say old names`);
    assert.equal(text.includes('myagent:calm:'), false, `${file} must not name the IPC channel`);
  }

  const moduleText = fs.readFileSync(path.join(appRoot, 'app', 'calm-prefs.mjs'), 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'the module must not carry old names');
  assert.equal(
    moduleText.includes('authToken') || moduleText.includes('engineOrigin') || moduleText.includes('Bearer'),
    false,
    'the module must not handle tokens',
  );

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'calm-prefs\.mjs'/, 'check.mjs must require calm-prefs.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'calm-prefs.mjs');
  assert.equal(fs.existsSync(prepared), true, 'calm-prefs.mjs must be copied into the prepared main process');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(fs.readFileSync(prepared, 'utf8')), false);
});
