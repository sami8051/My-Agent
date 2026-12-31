// Bridge tests: message checks, answers, and callMyAppBridge through
// createPhoneAccess with a small injected fake My apps service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_BRIDGE_MESSAGE_BYTES,
  answerBridgeCall,
  checkFields,
  checkOpenUrl,
  parseBridgeMessage,
  pictureIdFromReference,
} from '../my-apps-bridge.mjs';
import { createPhoneAccess } from '../phone-access.mjs';
import { freePort } from './helpers.mjs';

const APP_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';
const PICTURE_ID = '33333333-3333-4333-8333-333333333333';

function call(id, method, args) {
  return JSON.stringify({ __myApp: true, id, method, args });
}

test('parseBridgeMessage accepts only known methods, plain fields and safe links', () => {
  const items = parseBridgeMessage(call(1, 'items', ['todos']));
  assert.equal(items.ok, true);
  assert.equal(items.call.method, 'items');
  assert.deepEqual(items.call.args, ['todos']);

  const bad = parseBridgeMessage(call(1, 'eval', ['x']));
  assert.equal(bad.ok, false);
  assert.equal(bad.drop, false);
  assert.equal(bad.id, 1);

  assert.equal(parseBridgeMessage('not json').drop, true);
  assert.equal(parseBridgeMessage(JSON.stringify({ __myApp: false, id: 1, method: 'info', args: [] })).drop, true);
  assert.equal(parseBridgeMessage('x'.repeat(MAX_BRIDGE_MESSAGE_BYTES + 1)).drop, true);
  assert.equal(parseBridgeMessage(call(1, 'items', ['../bad'])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'items', [])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'update', ['not-a-uuid', {}])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'add', ['todos', { id: 'x' }])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'add', ['todos', { title: 'ok', deep: [[[[[[[[[[{}]]]]]]]]]] }])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'add', ['todos', { title: 'ok', deep: [[[[1]]]] }])).ok, true);
  assert.equal(parseBridgeMessage(call(1, 'run', ['action', 'x'.repeat(301)])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'picture', ['picture:bad'])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'open', ['javascript:alert(1)'])).ok, false);
  assert.equal(parseBridgeMessage(call(1, 'open', ['https://example.com/a'])).ok, true);
  assert.equal(parseBridgeMessage(call(1, 'add', ['todos', { title: 'x'.repeat(20000) }])).ok, false);

  assert.equal(checkFields(null).ok, false);
  assert.equal(checkFields({ createdAt: 'x' }).ok, false);
  assert.equal(checkFields({ title: 'ok', n: 1, done: true, list: [1, 'a'] }).ok, true);
  assert.equal(checkOpenUrl('file:///C:/x').ok, false);
  assert.equal(checkOpenUrl('tel:+123').ok, true);
  assert.equal(pictureIdFromReference(`picture:${PICTURE_ID}`), PICTURE_ID);
  assert.equal(pictureIdFromReference('picture:no'), null);
});

test('answerBridgeCall keeps the id, returns results and hides internal errors', async () => {
  const handlers = {
    items: async (collection) => [{ id: ITEM_ID, collection }],
    info: async () => {
      throw new Error('internal details');
    },
  };
  const ok = await answerBridgeCall({ id: 7, method: 'items', args: ['todos'] }, handlers);
  assert.deepEqual(ok, {
    __myAppEvent: true,
    type: 'reply',
    id: 7,
    ok: true,
    result: [{ id: ITEM_ID, collection: 'todos' }],
  });
  const failed = await answerBridgeCall({ id: 'eight', method: 'info', args: [] }, handlers);
  assert.equal(failed.id, 'eight');
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'internal details');
});

test('callMyAppBridge reaches My apps with its own header and never leaks the key', async () => {
  const port = await freePort();
  const APP_KEY = 'apps-phone-key-for-bridge-tests-0123456789abcd';
  const seen = [];
  let layout = { tabs: [], hidden: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    seen.push({ method: req.method, path: url.pathname, headers: { ...req.headers } });
    if (req.headers.host !== `127.0.0.1:${port}` || req.headers.authorization !== `Bearer ${APP_KEY}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not allowed.' }));
      return;
    }
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const isJson = String(req.headers['content-type'] || '').startsWith('application/json');
      const body = isJson && raw.length ? JSON.parse(raw.toString('utf8')) : null;
      const send = (status, value, type = 'application/json') => {
        res.writeHead(status, { 'content-type': type });
        res.end(type === 'application/json' ? JSON.stringify(value) : value);
      };
      if (req.method === 'GET' && url.pathname === '/api/apps') {
        send(200, { apps: [{ id: APP_ID, name: 'Chores', description: 'House jobs' }] });
      } else if (req.method === 'GET' && url.pathname === '/api/layout') {
        send(200, { layout, revision: 3 });
      } else if (req.method === 'PUT' && url.pathname === '/api/layout') {
        layout = body.layout;
        send(200, { layout, revision: 4 });
      } else if (req.method === 'GET' && url.pathname === `/api/apps/${APP_ID}`) {
        send(200, {
          app: {
            id: APP_ID,
            name: 'Chores',
            html: '<!doctype html><button>Add</button>',
            actions: [{ id: 'start', label: 'Start', prompt: 'Start the chores' }],
            refreshedAt: '2026-12-30T10:00:00.000Z',
          },
          revision: 2,
        });
      } else if (req.method === 'GET' && url.pathname === `/api/apps/${APP_ID}/items`) {
        send(200, { items: [{ id: ITEM_ID, collection: 'todos', title: 'Dishes' }, { id: ITEM_ID, collection: 'other', title: 'X' }] });
      } else if (req.method === 'POST' && url.pathname === `/api/apps/${APP_ID}/items`) {
        send(200, { item: { id: ITEM_ID, collection: body.collection, ...body.fields } });
      } else if (req.method === 'PATCH' && url.pathname === `/api/apps/${APP_ID}/items/${ITEM_ID}`) {
        send(200, { item: { id: ITEM_ID, ...body.fields } });
      } else if (req.method === 'DELETE' && url.pathname === `/api/apps/${APP_ID}/items/${ITEM_ID}`) {
        send(200, { ok: true });
      } else if (req.method === 'GET' && url.pathname === `/api/apps/${APP_ID}/pictures/${PICTURE_ID}`) {
        send(200, Buffer.from([1, 2, 3]), 'image/png');
      } else if (req.method === 'POST' && url.pathname === `/api/apps/${APP_ID}/pictures`) {
        assert.equal(req.headers['content-type'], 'image/jpeg');
        assert.deepEqual([...raw], [9, 8, 7]);
        send(200, { reference: `picture:${PICTURE_ID}` });
      } else {
        send(404, { error: 'Not found.' });
      }
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-test-'));
  const logs = [];
  const sent = [];
  const opened = [];
  const access = createPhoneAccess({
    dataDir,
    log: (line) => logs.push(line),
    testProfile: true,
    env: {},
    getEngine: () => null,
    sendMessage: async (text) => sent.push(text),
    confirmRun: async ({ action }) => action.id === 'start',
    confirmOpen: async (url) => url === 'https://example.com/ok',
    openExternal: async (url) => opened.push(url),
    pickPicture: async () => ({ bytes: Buffer.from([9, 8, 7]), type: 'image/jpeg' }),
    createPhonesImpl: () =>
      Object.assign(new EventEmitter(), { list: () => [], notices: () => [], close: () => {} }),
    startMyAppsServiceImpl: async () => ({
      port,
      myApps: () => ({ address: `http://127.0.0.1:${port}`, key: APP_KEY, authHeader: 'authorization', authPrefix: 'Bearer ' }),
      status: () => ({ state: 'ready' }),
      stop: async () => {},
    }),
    startGatewayImpl: async () => ({ close: async () => {} }),
    createTailscaleImpl: () => ({
      status: async () => ({ state: 'ready', rootShared: false }),
      connect: async () => ({ state: 'ready', rootShared: true }),
      turnOff: async () => ({ state: 'ready', removed: [] }),
      log: () => {},
    }),
  });
  try {
    await access.start();
    const list = await access.listMyApps();
    assert.equal(list.ok, true);
    assert.equal(list.apps.length, 1);
    assert.equal(list.apps[0].name, 'Chores');

    const detail = await access.fetchMyApp(APP_ID);
    assert.equal(detail.app.name, 'Chores');
    assert.equal(detail.app.html.includes('<button>'), true);
    assert.equal(detail.app.actions[0].id, 'start');

    const items = await access.callMyAppBridge(APP_ID, call(1, 'items', ['todos']));
    assert.equal(items.ok, true);
    assert.deepEqual(items.result.map((item) => item.id), [ITEM_ID]);
    assert.equal(items.result.length, 1, 'only the asked collection is returned');

    const added = await access.callMyAppBridge(APP_ID, call(2, 'add', ['todos', { title: 'Wash up' }]));
    assert.equal(added.ok, true);
    assert.equal(added.result.title, 'Wash up');

    const updated = await access.callMyAppBridge(APP_ID, call(3, 'update', [ITEM_ID, { done: true }]));
    assert.equal(updated.ok, true);
    assert.equal(updated.result.done, true);

    const removed = await access.callMyAppBridge(APP_ID, call(4, 'remove', [ITEM_ID]));
    assert.equal(removed.ok, true);

    const info = await access.callMyAppBridge(APP_ID, call(5, 'info', []));
    assert.equal(info.ok, true);
    assert.deepEqual(info.result, { name: 'Chores', refreshedAt: '2026-12-30T10:00:00.000Z', theme: 'light' });

    const picture = await access.callMyAppBridge(APP_ID, call(6, 'picture', [`picture:${PICTURE_ID}`]));
    assert.equal(picture.ok, true);
    assert.equal(picture.result.type, 'image/png');
    assert.equal(picture.result.base64, Buffer.from([1, 2, 3]).toString('base64'));

    const addedPicture = await access.callMyAppBridge(APP_ID, call(7, 'addPicture', []));
    assert.equal(addedPicture.ok, true);
    assert.equal(addedPicture.result, `picture:${PICTURE_ID}`);

    const ran = await access.callMyAppBridge(APP_ID, call(8, 'run', ['start', 'Please hurry']));
    assert.equal(ran.ok, true);
    assert.deepEqual(ran.result, { sent: true });
    assert.equal(sent.length, 1);
    assert.ok(sent[0].includes('Start the chores'));
    assert.ok(sent[0].includes('Please hurry'));

    const refusedRun = await access.callMyAppBridge(APP_ID, call(9, 'run', ['other']));
    assert.equal(refusedRun.ok, false);
    assert.equal(refusedRun.id, 9);

    const openedOk = await access.callMyAppBridge(APP_ID, call(10, 'open', ['https://example.com/ok']));
    assert.deepEqual(openedOk.result, true);
    const openedNo = await access.callMyAppBridge(APP_ID, call(11, 'open', ['https://example.com/no']));
    assert.deepEqual(openedNo.result, false);
    assert.deepEqual(opened, ['https://example.com/ok']);

    const unknown = await access.callMyAppBridge(APP_ID, call(12, 'eval', ['1 + 1']));
    assert.equal(unknown.ok, false);
    assert.equal(unknown.id, 12);
    assert.equal(await access.callMyAppBridge(APP_ID, 'not a bridge message'), null);
    assert.equal(await access.callMyAppBridge('not-a-uuid', call(13, 'info', [])), null);

    const pinned = await access.pinMyApp(APP_ID, true);
    assert.equal(pinned.ok, true);
    assert.deepEqual(pinned.pinned, [APP_ID]);

    assert.ok(
      seen.every((entry) => entry.headers.authorization === `Bearer ${APP_KEY}`),
      'every My apps request carries the service header',
    );
    assert.ok(!JSON.stringify(access.snapshot()).includes(APP_KEY), 'the app key is not in the snapshot');
    assert.ok(!logs.join('\n').includes(APP_KEY), 'the app key is never logged');
  } finally {
    await access.stop().catch(() => {});
    await new Promise((resolve) => {
      server.close(resolve);
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
