// Keeper decisions with a fake clock, stop marker and state files, task XML,
// and the Settings/installer orchestration with fake task runner and login
// action. No real scheduled task, login entry or Windows setting is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CRASH_LIMIT,
  CRASH_PAUSE_MS,
  CRASH_WINDOW_MS,
  KEEPER_TASK_NAME,
  applyKeeperPreference,
  applyKeeperSetup,
  buildKeeperTaskXml,
  clearKeeperFiles,
  decideKeeper,
  isKeeperStart,
  keeperDecisionForProfile,
  normalStartKeeperBookkeeping,
  readKeeperState,
  registerKeeperTask,
  removeKeeperTask,
  writeStopMarker,
} from '../keeper.mjs';
import { nodDir } from './helpers.mjs';

const BASE = Date.UTC(2026, 11, 30, 12, 0, 0);
const MINUTE = 60 * 1000;

function tempProfile() {
  return fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'keeper-test-'));
}

test('keeper decisions: running, crashed, quit by owner, sign-in and update', () => {
  // App is running: do nothing and clear the crash streak.
  const running = decideKeeper({
    now: BASE,
    running: true,
    state: { starts: [BASE - MINUTE], pausedUntil: 0, notice: false },
  });
  assert.equal(running.action, 'noop');
  assert.equal(running.reason, 'running');
  assert.deepEqual(running.state.starts, []);

  // The app is gone after a crash: start it in the background.
  const crashed = decideKeeper({ now: BASE, running: false, stoppedByOwner: false, state: {} });
  assert.equal(crashed.action, 'launch');
  assert.equal(crashed.reason, 'not-running');
  assert.deepEqual(crashed.state.starts, [BASE]);

  // Owner quit from the tray or menu: never start again while the marker is there.
  const stopped = decideKeeper({
    now: BASE + 10 * MINUTE,
    running: false,
    stoppedByOwner: true,
    state: crashed.state,
  });
  assert.equal(stopped.action, 'noop');
  assert.equal(stopped.reason, 'stopped-by-owner');
  assert.deepEqual(stopped.state.starts, [BASE]);

  // Keeper runs are the only starts that read the owner stop marker.
  assert.equal(isKeeperStart(['My Agent.exe', '--background', '--keeper']), true);
  assert.equal(isKeeperStart(['My Agent.exe', '--background']), false);

  // Update marker also stops the keeper until the installer replaces things.
  const update = decideKeeper({ now: BASE, running: false, stoppedByOwner: true, state: {} });
  assert.equal(update.action, 'noop');
  const uninstall = decideKeeper({ now: BASE, running: false, stoppedByOwner: true, state: {} });
  assert.equal(uninstall.action, 'noop');
});

test('keeper decisions: more than 3 crash starts in 15 minutes waits 1 hour, then tries again', () => {
  let now = BASE;
  let state = {};
  for (let index = 0; index < CRASH_LIMIT; index++) {
    const decision = decideKeeper({ now, running: false, stoppedByOwner: false, state });
    assert.equal(decision.action, 'launch');
    state = decision.state;
    now += 5 * MINUTE;
  }
  const pause = decideKeeper({ now, running: false, stoppedByOwner: false, state });
  assert.equal(pause.action, 'wait');
  assert.equal(pause.reason, 'too-many-crashes');
  assert.equal(pause.state.notice, true);
  assert.equal(pause.state.pausedUntil, now + CRASH_PAUSE_MS);

  // While the 1 hour pause lasts, the keeper does nothing.
  const inside = decideKeeper({
    now: pause.state.pausedUntil - 1,
    running: false,
    stoppedByOwner: false,
    state: pause.state,
  });
  assert.equal(inside.action, 'wait');
  assert.equal(inside.reason, 'paused');
  assert.deepEqual(inside.state.starts, pause.state.starts);

  // After 1 hour it starts the app again; the notice stays for the next window.
  const after = decideKeeper({
    now: pause.state.pausedUntil + 1,
    running: false,
    stoppedByOwner: false,
    state: pause.state,
  });
  assert.equal(after.action, 'launch');
  assert.equal(after.state.notice, true);

  // Old starts outside the 15 minute window do not count.
  const old = decideKeeper({
    now: BASE + 20 * MINUTE,
    running: false,
    stoppedByOwner: false,
    state: { starts: [BASE, BASE + MINUTE, BASE + 2 * MINUTE], pausedUntil: 0, notice: false },
  });
  assert.equal(old.action, 'launch');
  assert.equal(old.state.starts.length, 1);
  assert.equal(old.state.starts[0], BASE + 20 * MINUTE);
  assert.ok(CRASH_WINDOW_MS > 0);
});

test('marker and state files: normal start clears the owner stop marker and crash streak, keeps the notice', () => {
  const profile = tempProfile();
  try {
    writeStopMarker(profile, 'quit', BASE);
    const stopped = keeperDecisionForProfile({ userData: profile, now: BASE + MINUTE });
    assert.equal(stopped.action, 'noop');
    assert.equal(stopped.reason, 'stopped-by-owner');
    assert.equal(fs.existsSync(path.join(profile, 'keeper-off.json')), true);

    const state = normalStartKeeperBookkeeping({ userData: profile });
    assert.equal(fs.existsSync(path.join(profile, 'keeper-off.json')), false, 'normal start clears marker');
    assert.deepEqual(state.starts, []);

    // A crash streak and notice survive a normal start, except the streak.
    fs.writeFileSync(
      path.join(profile, 'keeper-state.json'),
      JSON.stringify({ version: 1, starts: [BASE], pausedUntil: BASE + CRASH_PAUSE_MS, notice: true }),
    );
    const after = normalStartKeeperBookkeeping({ userData: profile });
    assert.equal(after.notice, true, 'the next window still shows the notice');
    assert.deepEqual(after.starts, []);
    assert.equal(after.pausedUntil, 0);

    // Keeper starts record attempts; a marker blocks them.
    writeStopMarker(profile, 'update', BASE);
    const update = keeperDecisionForProfile({ userData: profile, now: BASE + MINUTE });
    assert.equal(update.action, 'noop');

    fs.rmSync(path.join(profile, 'keeper-off.json'), { force: true });
    let stateNow = readKeeperState(profile);
    const launch1 = keeperDecisionForProfile({ userData: profile, now: BASE + 2 * MINUTE });
    assert.equal(launch1.action, 'launch');
    stateNow = readKeeperState(profile);
    assert.deepEqual(stateNow.starts, [BASE + 2 * MINUTE]);

    // clearKeeperFiles removes marker and state (uninstaller path).
    writeStopMarker(profile, 'uninstall', BASE);
    clearKeeperFiles(profile);
    assert.equal(fs.existsSync(path.join(profile, 'keeper-off.json')), false);
    assert.equal(fs.existsSync(path.join(profile, 'keeper-state.json')), false);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('keeper task XML: per-user, no admin, battery, hidden, no time limit, ignore new, sign-in and every 5 minutes', () => {
  const exePath = 'C:\\Users\\Ada & Co\\AppData\\Local\\Programs\\MyAgent\\My Agent.exe';
  const xml = buildKeeperTaskXml({
    exePath,
    userId: 'PC\\Ada',
  });
  assert.match(xml, /<URI>\\My Agent keeper<\/URI>/);
  assert.match(xml, /<LogonTrigger>[\s\S]*<UserId>PC\\Ada<\/UserId>/);
  assert.match(xml, /<Interval>PT5M<\/Interval>/);
  assert.match(xml, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
  assert.match(xml, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/);
  assert.match(xml, /<StopIfGoingOnBatteries>false<\/StopIfGoingOnBatteries>/);
  assert.match(xml, /<Hidden>true<\/Hidden>/);
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
  assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert.doesNotMatch(xml, /HighestAvailable/);
  assert.match(xml, /<Command>"C:\\Users\\Ada &amp; Co\\AppData\\Local\\Programs\\MyAgent\\My Agent\.exe"<\/Command>/);
  assert.match(xml, /<Arguments>--background --keeper<\/Arguments>/);
  assert.ok(KEEPER_TASK_NAME === 'My Agent keeper');
});

test('task register and remove use schtasks with the task name and clean the XML file (fake runner)', async () => {
  const temp = tempProfile();
  const calls = [];
  const run = async (command, args) => {
    const xmlPath = args[args.indexOf('/XML') + 1];
    calls.push({
      command,
      args,
      xml: fs.existsSync(xmlPath)
        ? fs.readFileSync(xmlPath).subarray(2).toString('utf16le')
        : '',
    });
    return { status: 0, stdout: 'SUCCESS', stderr: '' };
  };
  try {
    await registerKeeperTask({
      exePath: 'C:\\Program Files\\MyAgent\\My Agent.exe',
      userId: 'PC\\Ada',
      run,
      tmpDir: temp,
      env: { SystemRoot: 'C:\\Windows' },
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].command, /schtasks\.exe$/i);
    assert.deepEqual(calls[0].args.slice(0, 3), ['/Create', '/TN', 'My Agent keeper']);
    assert.equal(calls[0].args[3], '/XML');
    assert.equal(calls[0].args[5], '/F');
    assert.match(calls[0].xml, /--background --keeper/);
    assert.equal(fs.existsSync(calls[0].args[4]), false, 'temporary task XML is removed');

    const removed = await removeKeeperTask({
      run: async (command, args) => {
        calls.push({ command, args });
        return { status: 0, stdout: '', stderr: '' };
      },
      env: { SystemRoot: 'C:\\Windows' },
    });
    assert.equal(removed.removed, true);
    assert.deepEqual(calls.at(-1).args, ['/Delete', '/TN', 'My Agent keeper', '/F']);

    await assert.rejects(
      registerKeeperTask({
        exePath: 'C:\\MyAgent\\My Agent.exe',
        userId: 'PC\\Ada',
        run: async () => ({ status: 1, stdout: '', stderr: 'Access is denied.' }),
        tmpDir: temp,
        env: { SystemRoot: 'C:\\Windows' },
      }),
      /scheduled task could not be created/,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('Switch and installer keep the login entry and keeper task together (fake login and runner)', async () => {
  const profile = tempProfile();
  const events = [];
  const login = (open) => events.push(['login', open]);
  let taskPresent = false;
  const run = async (command, args) => {
    events.push(['task', args[0], args[2], args]);
    if (args[0] === '/Create') taskPresent = true;
    if (args[0] === '/Delete') taskPresent = false;
    if (args[0] === '/Query') {
      return taskPresent
        ? { status: 0, stdout: 'My Agent keeper', stderr: '' }
        : { status: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  try {
    writeStopMarker(profile, 'quit', BASE);
    const on = await applyKeeperSetup({
      enabled: true,
      exePath: 'C:\\MyAgent\\My Agent.exe',
      userId: 'PC\\Ada',
      userData: profile,
      login,
      run,
      env: { SystemRoot: 'C:\\Windows' },
      now: BASE,
    });
    assert.equal(on.enabled, true);
    assert.deepEqual(events[0], ['login', true]);
    assert.equal(events[1][0], 'task');
    assert.equal(events[1][1], '/Create');
    assert.equal(events[1][2], 'My Agent keeper');
    assert.equal(fs.existsSync(path.join(profile, 'keeper-off.json')), false);

    events.length = 0;
    const off = await applyKeeperSetup({
      enabled: false,
      exePath: 'C:\\MyAgent\\My Agent.exe',
      userId: 'PC\\Ada',
      userData: profile,
      login,
      run,
      env: { SystemRoot: 'C:\\Windows' },
      now: BASE,
    });
    assert.equal(off.enabled, false);
    assert.deepEqual(events[0], ['login', false]);
    assert.equal(events[1][1], '/Delete');
    assert.equal(events[1][2], 'My Agent keeper');

    // A test profile never touches real Windows tasks or login entries.
    events.length = 0;
    const skipped = await applyKeeperPreference({
      enabled: true,
      exePath: 'C:\\MyAgent\\My Agent.exe',
      userId: 'PC\\Ada',
      login,
      run,
      testProfile: true,
    });
    assert.equal(skipped.skipped, true);
    assert.deepEqual(events, []);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test('turning Keep My Agent running off fails in plain words when the keeper task cannot be removed', async () => {
  const events = [];
  const login = (open) => events.push(['login', open]);
  await assert.rejects(
    applyKeeperPreference({
      enabled: false,
      exePath: 'C:\\MyAgent\\My Agent.exe',
      userId: 'PC\\Ada',
      login,
      run: async (command, args) => {
        events.push(['task', args[0], args[2]]);
        return args[0] === '/Delete'
          ? { status: 1, stdout: '', stderr: 'Access is denied.' }
          : { status: 0, stdout: '', stderr: '' };
      },
      env: { SystemRoot: 'C:\\Windows' },
    }),
    /could not turn off “Keep My Agent running”.*scheduled task is still there/,
  );
  assert.deepEqual(events, [
    ['login', false],
    ['task', '/Delete', 'My Agent keeper'],
  ]);
});

test('turning Keep My Agent running off fails when the task is still listed after a reported delete', async () => {
  const calls = [];
  await assert.rejects(
    applyKeeperPreference({
      enabled: false,
      exePath: 'C:\\MyAgent\\My Agent.exe',
      userId: 'PC\\Ada',
      login: () => {},
      run: async (command, args) => {
        calls.push(args[0]);
        return { status: 0, stdout: '', stderr: '' };
      },
      env: { SystemRoot: 'C:\\Windows' },
    }),
    /could not turn off “Keep My Agent running”/,
  );
  assert.deepEqual(calls, ['/Delete', '/Query']);
});

test('new installation defaults launchAtLogin on and keeps the onboarding preference step open', async () => {
  const settingsFile = path.join(nodDir(), 'desktop', 'main', 'settings.mjs');
  assert.equal(fs.existsSync(settingsFile), true, 'run "node build.mjs prepare" first');
  const { createSettingsStore } = await import(pathToFileURL(settingsFile).href);
  const dir = tempProfile();
  try {
    const store = createSettingsStore(
      path.join(dir, 'settings.json'),
      {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'dpapi',
        encryptString: (value) => Buffer.from(value),
        decryptString: (value) => value.toString(),
      },
      'win32',
    );
    const saved = await store.get();
    assert.equal(saved.launchAtLogin, true, 'launchAtLogin is on by default');
    assert.equal(saved.onboardingPreferenceStep, 'launchAtLogin');
    await store.save({ launchAtLogin: false });
    assert.equal((await store.get()).launchAtLogin, false, 'the switch can turn it off');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
