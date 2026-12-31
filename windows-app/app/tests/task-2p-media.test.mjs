// TASK-2P A and B3: tests with a fake media service. Fixed actions and paths,
// checked fields, a change made by "the phone" shows within 5 seconds, an
// older revision reloads and says so in one line, offline changes wait, and a
// service that is off gives one plain sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { appRoot } from './helpers.mjs';

const mediaModule = pathToFileURL(join(appRoot, 'app', 'media.mjs')).href;
const syncModule = pathToFileURL(join(appRoot, 'app', 'sync.mjs')).href;

function fetchCall(baseUrl, key = 'test-key') {
  return async (method, path, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? 5000, 5000));
    try {
      const res = await fetch(baseUrl + path, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json };
    } catch (error) {
      throw new Error('The service is not reachable.');
    } finally {
      clearTimeout(timer);
    }
  };
}

function startFakeService() {
  let revision = 1;
  const values = {
    messageDrafts: {},
    lastOpenedChat: '',
    spokenReply: 'auto',
    morningBriefTicks: {},
    libraryPrefs: { pinned: [], opened: [] },
    notificationSettings: { reminders: true, messages: true },
    voiceLanguage: 'auto',
  };
  const media = {
    settings: { defaultPictureModel: 'meta/muse-image-2', defaultVideoModel: 'meta/muse-video-2', dailyLimitUsd: 1, monthlyLimitUsd: 10 },
    key: false,
  };
  const calls = [];
  const waiters = new Set();
  function finish() {
    for (const waiter of [...waiters]) {
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.res.end(JSON.stringify({ revision }));
    }
  }
  function bump() {
    revision += 1;
    finish();
    return revision;
  }
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      calls.push({ method: req.method, path: url.pathname + url.search, body });
      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === '/api/changes' && req.method === 'GET') {
        const since = Number(url.searchParams.get('since'));
        if (revision > since) return send(200, { revision });
        const waiter = { res, timer: null };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          send(200, { revision });
        }, 5000);
        waiters.add(waiter);
        req.on('close', () => {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
        });
        return;
      }
      if (url.pathname === '/api/shared-settings') {
        if (req.method === 'GET') return send(200, { revision, ...values });
        if (body.revision !== revision) {
          return send(409, { error: 'These settings changed on another device. The newer change was kept; read the settings again.' });
        }
        for (const key of Object.keys(body)) if (key !== 'revision') values[key] = body[key];
        bump();
        return send(200, { revision, ...values });
      }
      if (url.pathname === '/api/media/models') {
        assert.equal(req.headers.authorization, 'Bearer test-key');
        const kind = url.searchParams.get('kind');
        return send(200, {
          kind,
          stale: false,
          models: [{ id: kind === 'picture' ? 'meta/muse-image-2' : 'meta/muse-video-2', name: kind === 'picture' ? 'Muse Image' : 'Muse Video', maker: 'Meta', new: true, priceText: '$0.02' }],
        });
      }
      if (url.pathname === '/api/media/settings') {
        if (req.method === 'GET') return send(200, media.settings);
        Object.assign(media.settings, body);
        bump();
        return send(200, media.settings);
      }
      if (url.pathname === '/api/media/key') {
        if (req.method === 'GET') return send(200, { set: media.key, connect: false, checkedAt: null, limit: null, remaining: null });
        if (req.method === 'PUT') {
          media.key = true;
          return send(200, { set: true, connect: false, checkedAt: null, limit: null, remaining: null });
        }
        if (req.method === 'DELETE') {
          media.key = false;
          return send(200, { ok: true });
        }
      }
      return send(404, { error: 'Not found.' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve({
        baseUrl,
        calls,
        phoneChange: (patch) => {
          Object.assign(values, patch);
          bump();
        },
        stop: () => new Promise((done) => {
          finish();
          server.close(() => done());
          server.closeAllConnections?.();
        }),
      });
    });
  });
}

test('media actions use fixed paths and checked fields; the key is not stored on Windows', async () => {
  const { planMediaAction, isSafeConnectUrl } = await import(mediaModule);
  assert.deepEqual(
    { method: 'GET', path: '/api/media/models?kind=picture' },
    (({ method, path }) => ({ method, path }))(planMediaAction('models', { kind: 'picture' })),
  );
  assert.equal(planMediaAction('models', { kind: 'picture', refresh: true }).path, '/api/media/models?kind=picture&refresh=1');
  assert.equal(planMediaAction('models', { kind: 'sound' }).ok, false);
  assert.equal(planMediaAction('models', { kind: 'picture', url: 'http://evil' }).ok, false);
  assert.equal(planMediaAction('anything-else', {}).ok, false);
  assert.equal(planMediaAction('patch-settings', { dailyLimitUsd: 5, monthlyLimitUsd: 20 }).ok, true);
  assert.equal(planMediaAction('patch-settings', { dailyLimitUsd: -1 }).ok, false);
  assert.equal(planMediaAction('patch-settings', { defaultPictureModel: 'bad id with space' }).ok, false);
  assert.equal(planMediaAction('patch-settings', { unknown: 1 }).ok, false);
  assert.equal(planMediaAction('key-put', { key: 'sk-or-v1-abcdefgh12345678' }).ok, true);
  assert.equal(planMediaAction('key-put', { key: 'has spaces inside' }).ok, false);
  assert.equal(isSafeConnectUrl('https://openrouter.ai/auth?state=1'), true);
  assert.equal(isSafeConnectUrl('http://openrouter.ai/auth'), false);
  assert.equal(isSafeConnectUrl('https://openrouter.ai.evil.test/auth'), false);

  const service = await startFakeService();
  try {
    const { mediaRequest } = await import(mediaModule);
    const call = fetchCall(service.baseUrl);
    const models = await mediaRequest(call, 'models', { kind: 'video' });
    assert.equal(models.ok, true);
    assert.equal(models.data.models[0].name, 'Muse Video');
    const saved = await mediaRequest(call, 'patch-settings', { defaultPictureModel: 'meta/muse-image-2', dailyLimitUsd: 2 });
    assert.equal(saved.ok, true);
    assert.equal(service.calls.at(-1).path, '/api/media/settings');
    const key = await mediaRequest(call, 'key-put', { key: 'sk-or-v1-abcdefgh12345678' });
    assert.equal(key.ok, true);
    assert.equal(key.data.set, true);
    // The key value goes only to the service and is never part of the answer to a page.
    assert.equal(JSON.stringify(key.data).includes('sk-or-v1'), false);
    assert.equal(service.calls.at(-1).path, '/api/media/key');
    assert.equal(JSON.stringify(service.calls.at(-1).body), JSON.stringify({ key: 'sk-or-v1-abcdefgh12345678' }));
  } finally {
    await service.stop();
  }
});

test('service off gives one plain sentence', async () => {
  const { mediaRequest, SERVICE_OFF_MESSAGE } = await import(mediaModule);
  const off = await mediaRequest(async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:4320');
  }, 'settings', {});
  assert.equal(off.ok, false);
  assert.equal(off.off, true);
  assert.equal(off.message, SERVICE_OFF_MESSAGE);
  assert.equal(SERVICE_OFF_MESSAGE, 'My apps is not running on this PC. Start My Agent again.');
  const missing = await mediaRequest(null, 'settings', {});
  assert.equal(missing.message, SERVICE_OFF_MESSAGE);
});

test('a change made by the phone shows within 5 seconds; an older revision reloads and says so in one line', { timeout: 20000 }, async () => {
  const { createSharedSync, STALE_MESSAGE } = await import(syncModule);
  const service = await startFakeService();
  const call = fetchCall(service.baseUrl);
  const changes = [];
  const notices = [];
  const sync = createSharedSync({
    call,
    retryBaseMs: 100,
    retryMaxMs: 300,
    onChanged: (values, revision) => changes.push({ values, revision }),
    onNotice: (line) => notices.push(line),
  });
  try {
    sync.start();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(changes.length >= 1, 'the first load must happen at start');
    const started = Date.now();
    service.phoneChange({ spokenReply: 'on', lastOpenedChat: 'bot-9' });
    while (Date.now() - started < 5000) {
      const latest = sync.status().values;
      if (latest && latest.spokenReply === 'on' && latest.lastOpenedChat === 'bot-9') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(sync.status().values.spokenReply, 'on', 'the phone change did not show within 5 seconds');
    assert.ok(Date.now() - started < 5000, 'the phone change took too long');

    // This side saves with its current revision.
    const saved = await sync.save({ voiceLanguage: 'fa' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(sync.status().values.voiceLanguage, 'fa');

    // Two changes at the same time: the phone wins (newer revision); this side reloads and says so in one line.
    const fromPhone = await call('PATCH', '/api/shared-settings', { body: { revision: service.calls[0] && 0, spokenReply: 'auto' } });
    assert.ok(fromPhone.status === 409 || fromPhone.status === 200);
    service.phoneChange({ spokenReply: 'auto' });
    const stale = await sync.save({ spokenReply: 'on' });
    assert.equal(stale.ok, false);
    assert.equal(stale.stale, true);
    assert.equal(stale.message, STALE_MESSAGE);
    assert.match(STALE_MESSAGE, /^These settings changed on another device\./);
    assert.equal(STALE_MESSAGE.split('.').filter(Boolean).length <= 2, true, 'one line');
    assert.equal(sync.status().values.spokenReply, 'auto', 'the newer phone value won');
  } finally {
    sync.stop();
    await service.stop();
  }
});

test('offline: a change waits and is saved when the service is back; it is never lost silently', { timeout: 20000 }, async () => {
  const { createSharedSync, QUEUED_MESSAGE } = await import(syncModule);
  const service = await startFakeService();
  const live = fetchCall(service.baseUrl);
  let online = false;
  const call = (method, path, options) => {
    if (!online) throw new Error('The service is not reachable.');
    return live(method, path, options);
  };
  const notices = [];
  const sync = createSharedSync({
    call,
    retryBaseMs: 50,
    retryMaxMs: 100,
    onNotice: (line) => notices.push(line),
  });
  try {
    const queued = await sync.save({ spokenReply: 'on' });
    assert.equal(queued.ok, false);
    assert.equal(queued.queued, true);
    assert.equal(queued.message, QUEUED_MESSAGE);
    assert.equal(QUEUED_MESSAGE, 'Not saved yet. It will be saved when My apps is back.');
    const state = sync.status();
    assert.equal(state.pending.spokenReply, 'on', 'the unsaved change is kept waiting');
    assert.equal(state.status, 'offline');
    assert.ok(notices.includes(QUEUED_MESSAGE), 'the side says plainly that it was not saved yet');

    online = true;
    sync.start();
    const until = Date.now() + 5000;
    while (Date.now() < until && sync.status().pending) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(sync.status().pending, null, 'the waiting change was not sent when the service came back');
    assert.equal(sync.status().values.spokenReply, 'on');
  } finally {
    sync.stop();
    await service.stop();
  }
});
