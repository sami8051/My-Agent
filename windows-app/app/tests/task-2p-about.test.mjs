// TASK-2P C: About page Update now, progress lines, newest n8n version, the
// restart question and the manual flag. Fake task runner and temp files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { freePort, nodDir } from './helpers.mjs';
import { startGateway } from '../gateway.mjs';
import { createPhones } from '../phones.mjs';
import { createMyAgentPhoneRequest } from '../phone-access.mjs';

const aboutModule = join(nodDir(), 'desktop', 'main', 'myagent', 'about.mjs');

function loadAbout() {
  return import(`${pathToFileURL(aboutModule).href}?t=${Date.now()}-${Math.random()}`);
}

test('readAbout shows the newest n8n version and the progress file while an update runs', async () => {
  const { readAbout, UPDATE_QUESTION } = await loadAbout();
  assert.equal(UPDATE_QUESTION, 'My Agent will restart. Now or tonight?');
  const dir = mkdtempSync(join(tmpdir(), 'myagent-about2p-'));
  try {
    const appData = join(dir, 'appdata');
    mkdirSync(join(appData, 'MyAgent'), { recursive: true });
    writeFileSync(
      join(appData, 'MyAgent', 'update-result.json'),
      `${JSON.stringify({ at: '2026-12-31T03:00:00Z', myAgent: '0.11.4', nod: '0.11.4', n8n: '2.50.23', n8nNewest: '3.7.9', result: 'An earlier update failed.' })}\n`,
    );
    const now = Date.parse('2026-12-31T03:01:00Z');
    writeFileSync(
      join(appData, 'MyAgent', 'update-progress.json'),
      `${JSON.stringify({
        at: '2026-12-31T03:00:30Z',
        step: 'nod',
        line: 'Building Nod 0.12.0...',
        done: false,
        question: UPDATE_QUESTION,
        lines: ['Checking...', 'Updating n8n...', 'Building Nod 0.12.0...', UPDATE_QUESTION],
      })}\n`,
    );
    const running = await readAbout({
      myAgent: '0.11.4',
      nod: '0.11.4',
      appData,
      env: {},
      testInstall: true,
      now,
    });
    assert.equal(running.automation, '2.50.23');
    assert.equal(running.newestAutomation, '3.7.9');
    assert.equal(running.updateRunning, true);
    assert.deepEqual(running.progress.lines, [
      'Checking...',
      'Updating n8n...',
      'Building Nod 0.12.0...',
      UPDATE_QUESTION,
    ]);
    assert.equal(running.progress.question, UPDATE_QUESTION);
    assert.equal(running.lastResult, 'An earlier update failed.');

    // A finished progress file is not shown as running.
    writeFileSync(
      join(appData, 'MyAgent', 'update-progress.json'),
      `${JSON.stringify({ at: '2026-12-31T03:00:30Z', step: 'done', line: 'done', done: true, question: '', lines: ['Checking...'] })}\n`,
    );
    const done = await readAbout({ appData, env: {}, testInstall: true, now });
    assert.equal(done.updateRunning, false);
    assert.equal(done.progress, null);
    assert.equal(done.newestAutomation, '3.7.9');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Update now starts only the fixed task, does nothing while one runs, and marks a start by hand', async () => {
  const { startUpdateCheck, restartChoice, UPDATE_ALREADY_RUNNING } = await loadAbout();
  const dir = mkdtempSync(join(tmpdir(), 'myagent-update2p-'));
  try {
    const appData = join(dir, 'appdata');
    mkdirSync(join(appData, 'MyAgent'), { recursive: true });
    const calls = [];
    const fake = (answer) => async (command, args) => {
      calls.push({ command, args });
      return { status: answer, stdout: '', stderr: '' };
    };
    const env = { MY_AGENT_TEST_SCHTASKS: join('C:', 'fake', 'schtasks.exe') };

    const started = await startUpdateCheck({ appData, testInstall: true, env, run: fake(0) });
    assert.deepEqual(started, { ok: true });
    assert.deepEqual(
      calls.map((call) => call.args),
      [
        ['/Query', '/TN', 'My Agent nightly update'],
        ['/Run', '/TN', 'My Agent nightly update'],
      ],
    );
    assert.equal(existsSync(join(appData, 'MyAgent', 'update-manual.flag')), true, 'a start by hand must be marked');

    // While the progress file shows a running update, a second press does nothing.
    calls.length = 0;
    writeFileSync(
      join(appData, 'MyAgent', 'update-progress.json'),
      `${JSON.stringify({ at: new Date().toISOString(), step: 'n8n', line: 'Updating n8n...', done: false, question: '', lines: [] })}\n`,
    );
    const again = await startUpdateCheck({
      appData,
      testInstall: true,
      env,
      run: fake(0),
      now: Date.parse(new Date().toISOString()),
    });
    assert.equal(again.ok, false);
    assert.equal(again.running, true);
    assert.equal(again.message, UPDATE_ALREADY_RUNNING);
    assert.equal(calls.length, 0, 'a second press must not start the task again');

    // The answer to the restart question is written beside the result file.
    rmSync(join(appData, 'MyAgent', 'update-progress.json'), { force: true });
    assert.deepEqual(restartChoice('now', { appData, testInstall: true, env: { MY_AGENT_TEST_UPDATER_RESULT: join(appData, 'MyAgent', 'update-result.json') } }), { ok: true, choice: 'now' });
    assert.equal(
      readFileSync(join(appData, 'MyAgent', 'update-restart-choice'), 'utf8').trim(),
      'now',
    );
    const bad = restartChoice('later', { appData, testInstall: true, env: {} });
    assert.equal(bad.ok, false);

    // Missing task: one plain sentence, no marker left behind.
    rmSync(join(appData, 'MyAgent', 'update-manual.flag'), { force: true });
    const missing = await startUpdateCheck({ appData, testInstall: true, env, run: fake(1) });
    assert.equal(missing.ok, false);
    assert.equal(missing.message, 'The update check task is not set up on this PC.');
    assert.equal(existsSync(join(appData, 'MyAgent', 'update-manual.flag')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('About and Models pages carry the Update now lines, newest version, restart question and Pictures/Videos rows', () => {
  const ui = readFileSync(join(nodDir(), 'src', 'web', 'components', 'settings-preferences.tsx'), 'utf8');
  assert.match(ui, /Update now/);
  assert.match(ui, /progressLines/);
  assert.match(ui, /newest \$\{about\.newestN8n\}/);
  assert.match(ui, /myAgentRestartChoice\('now'\)/);
  assert.match(ui, /myAgentRestartChoice\('tonight'\)/);
  assert.match(ui, /An update failed/);
  const bridge = readFileSync(join(nodDir(), 'src', 'web', 'lib', 'myagent-desktop.ts'), 'utf8');
  assert.match(bridge, /newestN8n\?: string/);
  assert.match(bridge, /progress\?: MyAgentProgress/);
  assert.match(bridge, /aboutRestart/);
  const preload = readFileSync(join(nodDir(), 'desktop', 'preload', 'engine.cjs'), 'utf8');
  assert.match(preload, /aboutRestart: \(choice\) => invoke\('myagent:about:restart', choice\)/);
  const main = readFileSync(join(nodDir(), 'desktop', 'main', 'main.mjs'), 'utf8');
  assert.match(main, /ipcMain\.handle\('myagent:about:restart'/);
  assert.match(main, /updateRunning: Boolean\(info\.updateRunning\)/);
  assert.match(main, /newestN8n: info\.newestAutomation/);
});

test('Models page has Pictures and Videos rows with chooser, key, limits and ask before; media calls are narrow', () => {
  const models = readFileSync(join(nodDir(), 'src', 'web', 'components', 'models.tsx'), 'utf8');
  assert.match(models, /<MediaModelSettings \/>/);
  assert.match(models, /import \{ MediaModelSettings \} from '\.\/media-model-settings'/);
  const component = readFileSync(join(nodDir(), 'src', 'web', 'components', 'media-model-settings.tsx'), 'utf8');
  for (const needed of [
    "'Pictures'",
    "'Videos'",
    'When My Agent makes or changes a picture',
    'When My Agent makes a video',
    'Search models',
    'Refresh',
    'This model list is old',
    'OpenRouter key',
    'Replace',
    'Remove',
    'Save limits',
    'asks before',
    'Daily USD',
    'Monthly USD',
    'Ask before',
    'type="checkbox"',
    'Size and shape, quality, length, sound',
  ]) {
    assert.ok(component.includes(needed), `Models media settings is missing: ${needed}`);
  }
  assert.match(component, /media-limit-label">Daily USD/);
  assert.match(component, /media-limit-label">Monthly USD/);
  assert.match(component, /media-ask-before/);
  assert.match(component, /myAgentMediaRequest\('models'/);
  assert.match(component, /myAgentMediaRequest\('patch-settings'/);
  const preload = readFileSync(join(nodDir(), 'desktop', 'preload', 'engine.cjs'), 'utf8');
  assert.match(preload, /media: \{\n    request: \(action, payload\) => invoke\('myagent:media:request', action, payload\),\n  \}/);
  const main = readFileSync(join(nodDir(), 'desktop', 'main', 'main.mjs'), 'utf8');
  assert.match(main, /ipcMain\.handle\('myagent:media:request'/);
  assert.match(main, /ipcMain\.handle\('myagent:shared:save'/);
  assert.match(main, /createSharedSync/);
  assert.match(main, /SERVICE_OFF_MESSAGE/);
  const media = readFileSync(join(nodDir(), 'desktop', 'main', 'myagent', 'media.mjs'), 'utf8');
  assert.match(media, /export const SERVICE_OFF_MESSAGE = 'My apps is not running on this PC\. Start My Agent again\.'/);
  assert.equal(/http:\/\//.test(media), false, 'media.mjs must not carry a free address');
});

function phoneRequest(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? null : JSON.stringify(body);
    const finalHeaders = { ...headers };
    if (text !== null) {
      finalHeaders['content-type'] = 'application/json';
      finalHeaders['content-length'] = Buffer.byteLength(text);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, text: raw, json });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (text !== null) req.end(text);
    else req.end();
  });
}

test('phone gateway About routes need a paired phone key and ignore version and command from the phone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'myagent-phone-about-'));
  const phones = createPhones({ file: join(dir, 'phones.json'), log: () => {} });
  const port = await freePort();
  const calls = [];
  const about = {
    myAgent: '0.11.4',
    nod: '0.11.4',
    n8n: '3.7.9',
    newestN8n: '3.7.9',
    lastLook: '2026-12-31T03:00:00Z',
    lastResult: 'n8n 3.7.9 was updated.',
    progress: null,
    updateRunning: false,
  };
  const localRequest = createMyAgentPhoneRequest({
    read: async () => {
      calls.push('read');
      return about;
    },
    update: async () => {
      calls.push('update');
      return { ok: true };
    },
    restart: async (choice) => {
      calls.push(`restart:${choice}`);
      return { ok: true, choice };
    },
  });
  // No engine or My apps target: a request that was not handled on the PC would get 503.
  const gateway = await startGateway({
    port,
    engine: () => null,
    myApps: () => null,
    phones,
    localRequest,
    log: () => {},
  });
  try {
    const added = phones.add('About phone');
    const auth = { authorization: `Bearer ${added.token}` };

    const noKey = await phoneRequest(port, { path: '/api/myagent/about' });
    assert.equal(noKey.status, 401);
    const wrongKey = await phoneRequest(port, {
      path: '/api/myagent/about',
      headers: { authorization: 'Bearer wrong-key' },
    });
    assert.equal(wrongKey.status, 401);
    assert.deepEqual(calls, [], 'no key or a wrong key reaches no action');

    const got = await phoneRequest(port, {
      path: '/api/myagent/about?version=9.9.9',
      headers: { ...auth, 'x-nod-version': '9.9.9' },
    });
    assert.equal(got.status, 200, got.text);
    assert.deepEqual(got.json, about, 'the PC reports its own versions, not a version from the phone');

    const updated = await phoneRequest(port, {
      method: 'POST',
      path: '/api/myagent/about/update',
      headers: auth,
      body: { version: '9.9.9', command: 'install-evil', force: true },
    });
    assert.equal(updated.status, 200, updated.text);
    assert.deepEqual(updated.json, { ok: true });

    const postRead = await phoneRequest(port, {
      method: 'POST',
      path: '/api/myagent/about',
      headers: auth,
      body: {},
    });
    assert.equal(postRead.status, 405);

    const now = await phoneRequest(port, {
      method: 'POST',
      path: '/api/myagent/about/restart',
      headers: auth,
      body: { choice: 'now', version: '9.9.9', command: 'restart-with-other' },
    });
    assert.equal(now.status, 200, now.text);
    assert.deepEqual(now.json, { ok: true, choice: 'now' });
    const tonight = await phoneRequest(port, {
      method: 'POST',
      path: '/api/myagent/about/restart',
      headers: auth,
      body: { choice: 'tonight' },
    });
    assert.equal(tonight.status, 200, tonight.text);
    assert.deepEqual(tonight.json, { ok: true, choice: 'tonight' });

    const bad = await phoneRequest(port, {
      method: 'POST',
      path: '/api/myagent/about/restart',
      headers: auth,
      body: { choice: 'later', command: 'restart' },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.ok, false);
    const missing = await phoneRequest(port, {
      method: 'POST',
      path: '/api/myagent/about/restart',
      headers: auth,
      body: { command: 'restart' },
    });
    assert.equal(missing.status, 400);
    const unknown = await phoneRequest(port, { path: '/api/myagent/about/other', headers: auth });
    assert.equal(unknown.status, 404);
    assert.deepEqual(calls, ['read', 'update', 'restart:now', 'restart:tonight']);

    assert.equal(phones.remove(added.id), true);
    const gone = await phoneRequest(port, { path: '/api/myagent/about', headers: auth });
    assert.equal(gone.status, 401, 'a removed phone is refused at once');
    assert.deepEqual(calls, ['read', 'update', 'restart:now', 'restart:tonight']);
  } finally {
    await gateway.close();
    phones.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('About phone routes are wired from main.mjs through phone-access to the gateway', () => {
  const main = readFileSync(join(nodDir(), 'desktop', 'main', 'main.mjs'), 'utf8');
  assert.match(main, /const myAgentAboutActions = \{/);
  assert.match(main, /read: myAgentAboutInfo/);
  assert.match(main, /aboutActions: myAgentAboutActions/);
  assert.match(main, /ipcMain\.handle\('myagent:about',[\s\S]*?return myAgentAboutInfo\(\)/);
  const access = readFileSync(join(nodDir(), 'desktop', 'main', 'myagent', 'phone-access.mjs'), 'utf8');
  assert.match(access, /export function createMyAgentPhoneRequest/);
  assert.match(access, /localRequest: createMyAgentPhoneRequest\(aboutActions \|\| \{\}\)/);
  const gateway = readFileSync(join(nodDir(), 'desktop', 'main', 'myagent', 'gateway.mjs'), 'utf8');
  assert.match(gateway, /localRequest/);
  assert.match(gateway, /url\.decodedPath\.startsWith\('\/api\/myagent\/'\)/);
});

test('made picture cards in chat have a Change model link to Settings > Models', () => {
  const presentation = readFileSync(
    join(nodDir(), 'src', 'web', 'components', 'message-presentation.tsx'),
    'utf8',
  );
  assert.match(presentation, /function PresentedImage/);
  const start = presentation.indexOf('function PresentedImage');
  const end = presentation.indexOf('function Diagram', start);
  const card = presentation.slice(start, end);
  assert.match(card, /Change model/);
  assert.match(card, /href="\/settings\/models"/);
});
