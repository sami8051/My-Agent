// TASK-2M: the About page reads update-result.json from %APPDATA%\MyAgent, takes
// the automation version from the running container when the file is older than
// the container, and Check now starts the scheduled task "My Agent nightly
// update" with no other arguments. Fake task runner, fake container and fake
// files only: the real scheduler and real containers are never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodDir } from './helpers.mjs';

const aboutModule = join(nodDir(), 'desktop', 'main', 'myagent', 'about.mjs');

function loadAbout() {
  return import(`${pathToFileURL(aboutModule).href}?t=${Date.now()}-${Math.random()}`);
}

test('update-result.json is read from %APPDATA%\\MyAgent and a test install keeps its own path', async () => {
  const { updateResultPath } = await loadAbout();
  assert.equal(
    updateResultPath({ appData: join('C:', 'Users', 'Ada', 'AppData', 'Roaming'), env: {} }),
    join('C:', 'Users', 'Ada', 'AppData', 'Roaming', 'MyAgent', 'update-result.json'),
  );
  assert.equal(
    updateResultPath({
      appData: join('C:', 'Users', 'Ada', 'AppData', 'Roaming'),
      testInstall: true,
      env: { MY_AGENT_TEST_UPDATER_RESULT: join('C:', 'temp', 'test-result.json') },
    }),
    join('C:', 'temp', 'test-result.json'),
  );
});

test('the n8n version comes from the running n8n when the file is older than the container', async () => {
  const { readAbout } = await loadAbout();
  const dir = mkdtempSync(join(tmpdir(), 'myagent-about-'));
  try {
    const appData = join(dir, 'appdata');
    mkdirSync(join(appData, 'MyAgent'), { recursive: true });
    const file = join(appData, 'MyAgent', 'update-result.json');
    writeFileSync(
      file,
      `${JSON.stringify({
        at: '2026-12-31T03:00:00Z',
        myAgent: '0.11.4',
        nod: '0.11.4',
        n8n: '1.42.0',
        result: 'n8n 1.42.0 was updated. Nod 0.11.4 is current.',
      })}\n`,
    );
    const calls = [];
    const fakeDocker = (startedAt, version) => async (command, args) => {
      calls.push({ command, args });
      if (args[0] === 'ps') return { status: 0, stdout: 'fakecontainerid\n', stderr: '' };
      if (args[0] === 'inspect') {
        return { status: 0, stdout: `${startedAt}|n8nio/n8n:stable\n`, stderr: '' };
      }
      if (args[0] === 'image') {
        return {
          status: 0,
          stdout: `${JSON.stringify({ 'org.opencontainers.image.version': version })}\n`,
          stderr: '',
        };
      }
      return { status: 1, stdout: '', stderr: 'unexpected' };
    };
    const newer = await readAbout({
      myAgent: '0.11.4',
      nod: '0.11.4',
      appData,
      env: {},
      run: fakeDocker('2027-01-01T00:00:00.000000000Z', '1.43.0'),
    });
    assert.equal(newer.automation, '1.43.0', 'the running container wins when the file is older');
    assert.equal(newer.lastLook, '2026-12-31T03:00:00Z');
    assert.equal(newer.lastResult, 'n8n 1.42.0 was updated. Nod 0.11.4 is current.');
    assert.deepEqual(calls[0].args, [
      'ps',
      '--quiet',
      '--filter',
      'label=com.docker.compose.project=my-agent',
    ]);
    const older = await readAbout({
      myAgent: '0.11.4',
      nod: '0.11.4',
      appData,
      env: {},
      run: fakeDocker('2026-12-30T00:00:00.000000000Z', '1.43.0'),
    });
    assert.equal(older.automation, '1.42.0', 'the file wins when it is newer than the container');
    const none = await readAbout({
      myAgent: '0.11.4',
      nod: '0.11.4',
      appData,
      env: {},
      run: async () => ({ status: 1, stdout: '', stderr: 'docker is not running' }),
    });
    assert.equal(none.automation, '1.42.0', 'without a running container the file is used');
    rmSync(file);
    const fresh = await readAbout({
      myAgent: '0.11.4',
      nod: '0.11.4',
      appData,
      env: {},
      run: fakeDocker('2026-12-30T00:00:00.000000000Z', '1.44.0'),
    });
    assert.equal(fresh.automation, '1.44.0', 'without a file the running version is shown');
    assert.equal(fresh.lastLook, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Check now starts only the fixed task "My Agent nightly update", or says in one sentence that it is missing', async () => {
  const { startUpdateCheck, UPDATE_TASK_NAME, UPDATE_CHECK_MISSING } = await loadAbout();
  assert.equal(UPDATE_TASK_NAME, 'My Agent nightly update');
  assert.equal(UPDATE_CHECK_MISSING, 'The update check task is not set up on this PC.');
  const dir = mkdtempSync(join(tmpdir(), 'myagent-about-now-'));
  const appData = join(dir, 'appdata');
  const cwdMarker = join(process.cwd(), 'MyAgent');
  const hadCwdMarker = existsSync(cwdMarker);
  try {
    mkdirSync(join(appData, 'MyAgent'), { recursive: true });
    const calls = [];
    const fake = (answer) => async (command, args) => {
      calls.push({ command, args });
      return { status: answer, stdout: '', stderr: '' };
    };
    const env = { MY_AGENT_TEST_SCHTASKS: join('C:', 'fake', 'schtasks.exe') };
    const ok = await startUpdateCheck({ appData, testInstall: true, env, run: fake(0) });
    assert.deepEqual(ok, { ok: true });
    assert.equal(calls.length, 2);
    assert.match(calls[0].command, /schtasks\.exe$/i);
    assert.deepEqual(calls[0].args, ['/Query', '/TN', 'My Agent nightly update']);
    assert.deepEqual(calls[1].args, ['/Run', '/TN', 'My Agent nightly update']);
    assert.equal(existsSync(join(appData, 'MyAgent', 'update-manual.flag')), true);
    assert.equal(existsSync(cwdMarker), hadCwdMarker, 'no MyAgent folder is made in the current folder');
    calls.length = 0;
    const missing = await startUpdateCheck({ appData, testInstall: true, env, run: fake(1) });
    assert.equal(missing.ok, false);
    assert.equal(missing.message, UPDATE_CHECK_MISSING);
    assert.deepEqual(
      calls.map((call) => call.args),
      [['/Query', '/TN', 'My Agent nightly update']],
    );
    calls.length = 0;
    const guarded = await startUpdateCheck({ appData, testInstall: true, env: {}, run: fake(0) });
    assert.equal(guarded.ok, false);
    assert.equal(guarded.message, UPDATE_CHECK_MISSING);
    assert.equal(calls.length, 0, 'a test install must never call the real scheduler');
    // An empty data folder must never write update-manual.flag beside the program.
    const empty = await startUpdateCheck({ appData: '', testInstall: true, env, run: fake(0) });
    assert.equal(empty.ok, true);
    assert.equal(existsSync(cwdMarker), hadCwdMarker, 'empty appData must not write to the current folder');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the About page has an Update now button that shows Checking… and then the new values', () => {
  const ui = readFileSync(
    join(nodDir(), 'src', 'web', 'components', 'settings-preferences.tsx'),
    'utf8',
  );
  assert.match(ui, /label="Last update check"/);
  assert.match(ui, /Update now/);
  assert.match(ui, /Checking…/);
  assert.match(ui, /myAgentCheckUpdate/);
  assert.match(ui, /setAbout\(next\)/);
  const bridge = readFileSync(
    join(nodDir(), 'src', 'web', 'lib', 'myagent-desktop.ts'),
    'utf8',
  );
  assert.match(bridge, /aboutCheck/);
  const preload = readFileSync(
    join(nodDir(), 'desktop', 'preload', 'engine.cjs'),
    'utf8',
  );
  assert.match(preload, /aboutCheck: \(\) => invoke\('myagent:about:check'\)/);
  const main = readFileSync(join(nodDir(), 'desktop', 'main', 'main.mjs'), 'utf8');
  assert.match(main, /ipcMain\.handle\('myagent:about:check'/);
  assert.match(main, /appData: app\.getPath\('appData'\)/);
  assert.doesNotMatch(main, /last-result\.json/);
  assert.match(main, /n8n: n8nVersion/);
});
