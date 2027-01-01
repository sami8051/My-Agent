// TASK-2W: Access that ends by itself + Pause everything.
// The keep-access window, automatic pause after inactivity, the manual kill
// switch and an explicit unlock that owner activity can never do for you.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'access-timer.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);
const at = (offsetMs) => new Date(START + offsetMs);
const baseState = {
  keepAccessDays: 14,
  autoPauseEnabled: true,
  pausedEverything: false,
  pausedReason: 'none',
  lastOwnerActivityAt: new Date(START).toISOString(),
  pausedAt: null,
};

test('access timer constants and default state match the contract', async () => {
  const {
    MIN_KEEP_ACCESS_DAYS,
    MAX_KEEP_ACCESS_DAYS,
    DEFAULT_KEEP_ACCESS_DAYS,
    DEFAULT_ACCESS_TIMER_STATE,
  } = await import(moduleUrl);
  assert.equal(MIN_KEEP_ACCESS_DAYS, 1);
  assert.equal(MAX_KEEP_ACCESS_DAYS, 30);
  assert.equal(DEFAULT_KEEP_ACCESS_DAYS, 14);
  assert.equal(DEFAULT_ACCESS_TIMER_STATE.keepAccessDays, 14);
  assert.equal(DEFAULT_ACCESS_TIMER_STATE.autoPauseEnabled, true);
  assert.equal(DEFAULT_ACCESS_TIMER_STATE.pausedEverything, false);
  assert.equal(DEFAULT_ACCESS_TIMER_STATE.pausedReason, 'none');
  assert.equal(typeof DEFAULT_ACCESS_TIMER_STATE.lastOwnerActivityAt, 'string');
  assert.ok(Number.isFinite(Date.parse(DEFAULT_ACCESS_TIMER_STATE.lastOwnerActivityAt)));
  assert.equal(DEFAULT_ACCESS_TIMER_STATE.pausedAt, null);
});

test('validateAccessTimerPatch accepts 1..30 days and rejects bad values and unknown keys', async () => {
  const { validateAccessTimerPatch } = await import(moduleUrl);
  for (const days of [1, 7, 14, 30]) {
    const checked = validateAccessTimerPatch({ keepAccessDays: days });
    assert.equal(checked.ok, true, `${days} days must be accepted`);
    assert.equal(checked.patch.keepAccessDays, days);
  }
  assert.equal(validateAccessTimerPatch({ autoPauseEnabled: false }).ok, true);
  assert.equal(validateAccessTimerPatch({ autoPauseEnabled: true }).ok, true);
  assert.deepEqual(validateAccessTimerPatch({}), { ok: true, patch: {} });
  assert.equal(
    validateAccessTimerPatch({ keepAccessDays: 3, autoPauseEnabled: false }).patch.keepAccessDays,
    3,
  );

  for (const days of [0, 31, -1, 1.5, '7', null, NaN, Infinity]) {
    assert.equal(
      validateAccessTimerPatch({ keepAccessDays: days }).ok,
      false,
      `${String(days)} days must be rejected`,
    );
  }
  for (const key of ['pausedEverything', 'pausedReason', 'lastOwnerActivityAt', 'extra']) {
    assert.equal(
      validateAccessTimerPatch({ [key]: true }).ok,
      false,
      `unknown key ${key} must be rejected`,
    );
  }
  assert.equal(validateAccessTimerPatch({ autoPauseEnabled: 'yes' }).ok, false);
  assert.equal(validateAccessTimerPatch({ autoPauseEnabled: 1 }).ok, false);
  assert.equal(validateAccessTimerPatch(null).ok, false);
  assert.equal(validateAccessTimerPatch([]).ok, false);
  assert.equal(validateAccessTimerPatch('days').ok, false);
});

test('evaluateAccessStatus is active inside the window and asks to pause after it', async () => {
  const { evaluateAccessStatus } = await import(moduleUrl);

  const active = evaluateAccessStatus(baseState, at(5 * DAY));
  assert.equal(active.locked, false);
  assert.equal(active.shouldAutoPause, false);
  assert.equal(active.reason, 'none');
  assert.equal(active.remainingDays, 9);
  assert.equal(active.expiresAt, new Date(START + 14 * DAY).toISOString());
  assert.equal(active.headline, 'Access is active');
  assert.ok(active.detail.length > 5);

  const nearly = evaluateAccessStatus(baseState, at(13.5 * DAY));
  assert.equal(nearly.locked, false);
  assert.equal(nearly.remainingDays, 1, 'a half day rounds up to 1 day');

  const expired = evaluateAccessStatus(baseState, at(14 * DAY));
  assert.equal(expired.locked, true);
  assert.equal(expired.shouldAutoPause, true);
  assert.equal(expired.reason, 'inactivity_timeout');
  assert.equal(expired.remainingDays, 0);
  assert.equal(expired.headline, 'Access paused after inactivity');

  const later = evaluateAccessStatus(baseState, at(40 * DAY));
  assert.equal(later.locked, true);
  assert.equal(later.shouldAutoPause, true);

  const noAuto = evaluateAccessStatus(
    { ...baseState, autoPauseEnabled: false },
    at(40 * DAY),
  );
  assert.equal(noAuto.locked, false);
  assert.equal(noAuto.shouldAutoPause, false);
  assert.equal(noAuto.reason, 'none');
  assert.equal(noAuto.remainingDays, 0);

  const manual = evaluateAccessStatus(
    {
      ...baseState,
      pausedEverything: true,
      pausedReason: 'manual',
      pausedAt: at(2 * DAY).toISOString(),
    },
    at(3 * DAY),
  );
  assert.equal(manual.locked, true);
  assert.equal(manual.shouldAutoPause, false);
  assert.equal(manual.reason, 'manual');
  assert.equal(manual.remainingDays, 0);
  assert.equal(manual.headline, 'Everything is paused');

  const pausedByTimeout = evaluateAccessStatus(
    {
      ...baseState,
      pausedEverything: true,
      pausedReason: 'inactivity_timeout',
      pausedAt: at(14 * DAY).toISOString(),
    },
    at(15 * DAY),
  );
  assert.equal(pausedByTimeout.locked, true);
  assert.equal(pausedByTimeout.shouldAutoPause, false);
  assert.equal(pausedByTimeout.reason, 'inactivity_timeout');
  assert.equal(pausedByTimeout.remainingDays, 0);
});

test('recordOwnerActivity updates the timestamp while active and never unlocks', async () => {
  const { recordOwnerActivity, evaluateAccessStatus } = await import(moduleUrl);

  const touched = recordOwnerActivity(baseState, at(3 * DAY));
  assert.equal(touched.lastOwnerActivityAt, new Date(START + 3 * DAY).toISOString());
  assert.equal(baseState.lastOwnerActivityAt, new Date(START).toISOString(), 'input unchanged');
  assert.equal(touched.pausedEverything, false);

  const paused = {
    ...baseState,
    pausedEverything: true,
    pausedReason: 'manual',
    pausedAt: at(2 * DAY).toISOString(),
  };
  const whilePaused = recordOwnerActivity(paused, at(4 * DAY));
  assert.equal(whilePaused.pausedEverything, true);
  assert.equal(whilePaused.lastOwnerActivityAt, paused.lastOwnerActivityAt);
  assert.equal(whilePaused.pausedAt, paused.pausedAt);
  assert.equal(evaluateAccessStatus(whilePaused, at(4 * DAY)).locked, true);

  const expiredAt = at(20 * DAY);
  const whileExpired = recordOwnerActivity(baseState, expiredAt);
  assert.equal(whileExpired.lastOwnerActivityAt, baseState.lastOwnerActivityAt);
  assert.equal(whileExpired.pausedEverything, false);
  const status = evaluateAccessStatus(whileExpired, expiredAt);
  assert.equal(status.locked, true);
  assert.equal(status.shouldAutoPause, true, 'expired activity must not reset the window');

  const pausedByTimeout = {
    ...baseState,
    pausedEverything: true,
    pausedReason: 'inactivity_timeout',
    pausedAt: at(14 * DAY).toISOString(),
  };
  const afterTimeout = recordOwnerActivity(pausedByTimeout, at(16 * DAY));
  assert.equal(afterTimeout.pausedEverything, true);
  assert.equal(afterTimeout.pausedReason, 'inactivity_timeout');
  assert.equal(afterTimeout.lastOwnerActivityAt, pausedByTimeout.lastOwnerActivityAt);
});

test('pauseEverything and unlockAccess transition cleanly', async () => {
  const { pauseEverything, unlockAccess, evaluateAccessStatus } = await import(moduleUrl);

  const paused = pauseEverything(baseState, at(2 * DAY));
  assert.equal(paused.pausedEverything, true);
  assert.equal(paused.pausedReason, 'manual');
  assert.equal(paused.pausedAt, new Date(START + 2 * DAY).toISOString());
  assert.equal(paused.lastOwnerActivityAt, baseState.lastOwnerActivityAt);

  const timeout = pauseEverything(baseState, at(14 * DAY), 'inactivity_timeout');
  assert.equal(timeout.pausedReason, 'inactivity_timeout');

  const oddReason = pauseEverything(baseState, at(2 * DAY), 'something-else');
  assert.equal(oddReason.pausedReason, 'manual');

  const unlocked = unlockAccess(paused, at(5 * DAY));
  assert.equal(unlocked.pausedEverything, false);
  assert.equal(unlocked.pausedReason, 'none');
  assert.equal(unlocked.pausedAt, null);
  assert.equal(unlocked.lastOwnerActivityAt, new Date(START + 5 * DAY).toISOString());
  assert.equal(unlocked.keepAccessDays, baseState.keepAccessDays);
  assert.equal(unlocked.autoPauseEnabled, baseState.autoPauseEnabled);

  const status = evaluateAccessStatus(unlocked, at(6 * DAY));
  assert.equal(status.locked, false);
  assert.equal(status.reason, 'none');
  assert.equal(status.remainingDays, 13);
});

test('normalizeAccessTimerState repairs partial, damaged and out-of-range values', async () => {
  const { normalizeAccessTimerState } = await import(moduleUrl);
  const now = at(10 * DAY);

  const empty = normalizeAccessTimerState(null, now);
  assert.equal(empty.keepAccessDays, 14);
  assert.equal(empty.autoPauseEnabled, true);
  assert.equal(empty.pausedEverything, false);
  assert.equal(empty.pausedReason, 'none');
  assert.equal(empty.pausedAt, null);
  assert.equal(empty.lastOwnerActivityAt, now.toISOString());

  const badDays = normalizeAccessTimerState(
    { keepAccessDays: 31, autoPauseEnabled: 'yes', lastOwnerActivityAt: 'nope' },
    now,
  );
  assert.equal(badDays.keepAccessDays, 14);
  assert.equal(badDays.autoPauseEnabled, true);
  assert.equal(badDays.lastOwnerActivityAt, now.toISOString());

  const floatDays = normalizeAccessTimerState({ keepAccessDays: 2.5 }, now);
  assert.equal(floatDays.keepAccessDays, 14);

  const zeroDays = normalizeAccessTimerState({ keepAccessDays: 0 }, now);
  assert.equal(zeroDays.keepAccessDays, 14);

  const pausedNoReason = normalizeAccessTimerState(
    { pausedEverything: true, pausedReason: 'weird', pausedAt: 'bad' },
    now,
  );
  assert.equal(pausedNoReason.pausedEverything, true);
  assert.equal(pausedNoReason.pausedReason, 'manual');
  assert.equal(pausedNoReason.pausedAt, now.toISOString());

  const notPaused = normalizeAccessTimerState(
    { pausedEverything: false, pausedReason: 'manual', pausedAt: now.toISOString() },
    now,
  );
  assert.equal(notPaused.pausedEverything, false);
  assert.equal(notPaused.pausedReason, 'none');
  assert.equal(notPaused.pausedAt, null);

  const kept = normalizeAccessTimerState(
    { keepAccessDays: 30, autoPauseEnabled: false, lastOwnerActivityAt: new Date(START).toISOString() },
    now,
  );
  assert.equal(kept.keepAccessDays, 30);
  assert.equal(kept.autoPauseEnabled, false);
  assert.equal(kept.lastOwnerActivityAt, new Date(START).toISOString());
});

test('loadAccessTimer and saveAccessTimer round-trip atomically in a temp folder', async () => {
  const { loadAccessTimer, saveAccessTimer } = await import(moduleUrl);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'myagent-access-'));
  const file = path.join(folder, 'nested', 'access-timer.json');
  const now = at(10 * DAY);
  try {
    const missing = await loadAccessTimer(file, now);
    assert.equal(missing.keepAccessDays, 14);
    assert.equal(missing.autoPauseEnabled, true);
    assert.equal(missing.pausedEverything, false);
    assert.equal(missing.pausedReason, 'none');
    assert.equal(missing.pausedAt, null);
    assert.equal(missing.lastOwnerActivityAt, now.toISOString());

    const state = {
      keepAccessDays: 7,
      autoPauseEnabled: false,
      pausedEverything: true,
      pausedReason: 'manual',
      lastOwnerActivityAt: new Date(START).toISOString(),
      pausedAt: new Date(START + 2 * DAY).toISOString(),
    };
    const saved = await saveAccessTimer(file, state);
    assert.equal(saved.keepAccessDays, 7);
    assert.equal(saved.pausedEverything, true);

    const loaded = await loadAccessTimer(file, now);
    assert.deepEqual(loaded, saved);

    const entries = fs.readdirSync(path.dirname(file));
    assert.deepEqual(entries, ['access-timer.json'], 'no temp file may be left behind');

    fs.writeFileSync(file, '{ not valid json', 'utf8');
    const corrupt = await loadAccessTimer(file, now);
    assert.equal(corrupt.keepAccessDays, 14);
    assert.equal(corrupt.pausedEverything, false);
    assert.equal(corrupt.lastOwnerActivityAt, now.toISOString());

    fs.writeFileSync(file, '"just a string"', 'utf8');
    assert.equal((await loadAccessTimer(file, now)).keepAccessDays, 14);

    fs.writeFileSync(file, '[]', 'utf8');
    assert.equal((await loadAccessTimer(file, now)).pausedEverything, false);

    fs.writeFileSync(
      file,
      JSON.stringify({ keepAccessDays: 99, autoPauseEnabled: 5, pausedEverything: 'yes' }),
      'utf8',
    );
    const repaired = await loadAccessTimer(file, now);
    assert.equal(repaired.keepAccessDays, 14);
    assert.equal(repaired.autoPauseEnabled, true);
    assert.equal(repaired.pausedEverything, false);

    assert.equal((await loadAccessTimer('', now)).keepAccessDays, 14);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('access IPC, preload, bridge, banner and Access & safety UI are wired safely', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /import \{\n  evaluateAccessStatus,\n  loadAccessTimer,\n  pauseEverything,\n  recordOwnerActivity,\n  saveAccessTimer,\n  unlockAccess,\n  validateAccessTimerPatch,\n\} from '\.\/myagent\/access-timer\.mjs';/,
  );
  assert.match(
    main,
    /function accessTimerPath\(\) \{\n  return join\(app\.getPath\('userData'\), 'access-timer\.json'\);\n\}/,
  );
  const channels = [
    'myagent:access:get',
    'myagent:access:update',
    'myagent:access:pauseAll',
    'myagent:access:unlock',
    'myagent:access:touch',
  ];
  for (const channel of channels) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('${channel}', async \\(event(?:, [a-z]+)?\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `${channel} must check isEngine(event)`,
    );
  }
  const start = main.indexOf("ipcMain.handle('myagent:access:get'");
  const end = main.indexOf("ipcMain.handle('myagent:backup:status'");
  assert.ok(start > 0 && end > start, 'access handlers must exist');
  const handler = main.slice(start, end);
  assert.match(handler, /loadAccessTimer\(accessTimerPath\(\), now\)/);
  assert.match(handler, /evaluateAccessStatus\(state, now\)/);
  assert.match(handler, /pauseEverything\(state, now, 'inactivity_timeout'\)/);
  assert.match(handler, /shouldAutoPause/);
  assert.match(handler, /saveAccessTimer\(accessTimerPath\(\), state\)/);
  assert.match(handler, /validateAccessTimerPatch\(patch\)/);
  assert.match(handler, /pauseEverything\(current, now, 'manual'\)/);
  assert.match(handler, /unlockAccess\(current, now\)/);
  assert.match(handler, /recordOwnerActivity\(current, now\)/);
  assert.equal(/authToken|engineOrigin|Bearer/.test(handler), false, 'tokens stay in main only');

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /access: \{\n    get: \(\) => invoke\('myagent:access:get'\),\n    update: \(patch\) => invoke\('myagent:access:update', patch\),\n    pauseAll: \(\) => invoke\('myagent:access:pauseAll'\),\n    unlock: \(\) => invoke\('myagent:access:unlock'\),\n    touch: \(\) => invoke\('myagent:access:touch'\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'access?: {',
    'get(): Promise<MyAgentAccessAnswer>;',
    'update(patch: Record<string, unknown>): Promise<MyAgentAccessAnswer>;',
    'pauseAll(): Promise<MyAgentAccessAnswer>;',
    'unlock(): Promise<MyAgentAccessAnswer>;',
    'touch(): Promise<MyAgentAccessAnswer>;',
    'export type MyAgentAccessState',
    'export type MyAgentAccessStatus',
    'export type MyAgentAccessAnswer',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  for (const channel of channels) {
    assert.equal(bridge.includes(channel), false, 'the renderer bridge must not name the IPC channel');
  }

  const banner = read('src/web/components/access-paused-banner.tsx');
  for (const needed of [
    'if (!status || !status.locked) return null;',
    'Unlock',
    'status.headline',
    'status.detail',
    'myAgentDesktop',
    'bridge?.access',
    'bridge.unlock()',
    'bridge.touch()',
    'dir="auto"',
    'aria-live="polite"',
  ]) {
    assert.ok(banner.includes(needed), `paused banner is missing: ${needed}`);
  }

  const settings = read('src/web/components/access-timer-settings.tsx');
  for (const needed of [
    'Pause everything',
    'Keep access for',
    'Pause automatically if I do not open My Agent',
    'Pauses connected apps, saved logins and background work until you unlock.',
    'Unlock',
    'Last activity',
    'Next auto-pause',
    'min={MIN_DAYS}',
    'max={MAX_DAYS}',
    'const MIN_DAYS = 1;',
    'const MAX_DAYS = 30;',
    'bridge.pauseAll()',
    'bridge.unlock()',
    'bridge.update(patch)',
    'dir="auto"',
    'aria-live="polite"',
  ]) {
    assert.ok(settings.includes(needed), `access settings UI is missing: ${needed}`);
  }

  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /const AccessPausedBanner = lazy\(/);
  assert.match(workspace, /<AccessPausedBanner \/>/);
  assert.match(workspace, /const AccessTimerSettings = lazy\(/);
  assert.match(workspace, /\{path === '\/settings\/access' && <AccessTimerSettings \/>\}/);

  const accountSettings = read('src/web/components/account-settings.tsx');
  assert.match(accountSettings, /import \{ AccessTimerSettings \} from '\.\/access-timer-settings';/);
  assert.match(accountSettings, /<AccessTimerSettings \/>/);
  assert.match(accountSettings, /Access &amp; safety/);
  assert.match(read('src/web/components/account-menu.tsx'), /\| 'Access & safety'/);
  assert.match(read('src/web/lib/settings-sections.ts'), /'\/settings\/access': 'access'/);
  assert.match(read('src/web/components/settings-nav.tsx'), /access: ShieldCheck,/);
  assert.match(read('src/web/components/page-title.tsx'), /'\/settings\/access':/);
  assert.match(read('src/web/lib/navigation.ts'), /'\/settings\/access': '0'/);

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/settings/access'], 'Settings > Access & safety');
  assert.ok(groups.settings.includes('/settings/access'), 'settings group must include it');
  assert.ok(groups.workspace.includes('/settings/access'), 'workspace routes must include it');
  assert.ok(groups.settings.includes('/settings/calm'), 'existing settings stay intact');

  for (const file of [
    'src/web/components/access-paused-banner.tsx',
    'src/web/components/access-paused-banner.css',
    'src/web/components/access-timer-settings.tsx',
    'src/web/components/access-timer-settings.css',
  ]) {
    assert.equal(fs.existsSync(path.join(nodDir(), file)), true, `${file} must exist`);
    const text = read(file);
    assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${file} must have no TODO`);
    assert.equal(/\bNod\b|\bn8n\b/.test(text), false, `${file} must not say old names`);
    assert.equal(text.includes('myagent:access:'), false, `${file} must not name the IPC channel`);
  }

  const moduleText = fs.readFileSync(path.join(appRoot, 'app', 'access-timer.mjs'), 'utf8');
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
  assert.match(partsBlock, /'access-timer\.mjs'/, 'check.mjs must require access-timer.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'access-timer.mjs');
  assert.equal(fs.existsSync(prepared), true, 'access-timer.mjs must be copied into the prepared main process');

  const patchFile = path.join(appRoot, 'rebrand', 'patches', '43-task-2w-access-timer.patch');
  assert.equal(fs.existsSync(patchFile), true, 'patch 43 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  for (const needed of [
    'myagent:access:get',
    'myagent:access:update',
    'myagent:access:pauseAll',
    'myagent:access:unlock',
    'myagent:access:touch',
    'isEngine(event)',
    'src/web/components/access-paused-banner.tsx',
    'src/web/components/access-timer-settings.tsx',
  ]) {
    assert.ok(patchText.includes(needed), `patch 43 is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'the patch must have no TODO');
});
