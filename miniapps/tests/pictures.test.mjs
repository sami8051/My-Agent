import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '../src/checks.mjs';
import { fetchPublicPicture, isPublicAddress, MAX_PICTURE_BYTES } from '../src/pictures.mjs';
import { Store } from '../src/store.mjs';
import { PHONE_KEY, startServer, VALID_HTML } from './helpers.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

function lookupFor(map) {
  return async (host) => {
    if (!(host in map)) throw new Error('ENOTFOUND');
    return map[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
}

function fakeOpen(responseFor) {
  const calls = [];
  const open = async (target) => {
    calls.push(target);
    return responseFor(target, calls.length);
  };
  return { open, calls };
}

async function* bodyOf(...chunks) {
  for (const chunk of chunks) yield chunk;
}

function expectReject(promise, pattern) {
  return assert.rejects(promise, (err) => {
    assert.ok(err instanceof AppError, `expected an AppError, got ${err}`);
    assert.equal(err.status, 400);
    if (pattern) assert.match(err.message, pattern);
    return true;
  });
}

async function expectBlockedAddresses(addresses) {
  let connected = false;
  const lookup = lookupFor({ 'pics.example': addresses });
  const open = async () => {
    connected = true;
    throw new Error('must not connect');
  };
  await expectReject(fetchPublicPicture('https://pics.example/a.png', { lookup, open }), /public internet address/);
  assert.equal(connected, false, `must not connect for ${addresses.join(', ')}`);
}

test('address checks refuse private, loopback, link-local, shared, multicast, reserved, mapped and ::', async () => {
  for (const address of ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.2']) {
    await expectBlockedAddresses([address]);
  }
  for (const address of ['127.0.0.1', '127.10.20.30', '::1']) {
    await expectBlockedAddresses([address]);
  }
  for (const address of ['169.254.1.2', 'fe80::1', 'febf::2']) {
    await expectBlockedAddresses([address]);
  }
  for (const address of ['100.64.0.1', '100.127.255.254']) {
    await expectBlockedAddresses([address]);
  }
  for (const address of ['224.0.0.1', '239.255.255.255', 'ff02::1']) {
    await expectBlockedAddresses([address]);
  }
  for (const address of ['0.0.0.0', '0.1.2.3', '240.0.0.1', '255.255.255.255', '192.0.2.1', '198.51.100.1', '203.0.113.1', '2001:db8::1']) {
    await expectBlockedAddresses([address]);
  }
  for (const address of ['::ffff:8.8.8.8', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    await expectBlockedAddresses([address]);
  }
  await expectBlockedAddresses(['::']);
});

test('a name with one public and one private address is refused', async () => {
  await expectBlockedAddresses(['93.184.216.34', '10.0.0.5']);
  await expectBlockedAddresses(['2606:4700:4700::1111', '127.0.0.1']);
});

test('public addresses are allowed and the checked address is used with the right name', async () => {
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('93.184.216.34'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  assert.equal(isPublicAddress('::ffff:8.8.8.8'), false);
  assert.equal(isPublicAddress('fe80::1'), false);
  assert.equal(isPublicAddress('10.0.0.1'), false);
  assert.equal(isPublicAddress('not an address'), false);

  let lookups = 0;
  const lookup = async (host) => {
    lookups += 1;
    assert.equal(host, 'pics.example');
    return [{ address: '93.184.216.34', family: 4 }];
  };
  const fake = fakeOpen(() => ({
    statusCode: 200,
    headers: { 'content-type': 'image/png' },
    body: bodyOf(PNG),
  }));
  const result = await fetchPublicPicture('https://pics.example/dir/a.png?x=1', { lookup, open: fake.open });
  assert.equal(lookups, 1);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].address, '93.184.216.34');
  assert.equal(fake.calls[0].hostname, 'pics.example');
  assert.equal(fake.calls[0].path, '/dir/a.png?x=1');
  assert.equal(result.type, 'image/png');
  assert.deepEqual(result.bytes, PNG);
});

test('picture addresses must be https on port 443 without a user name', async () => {
  const fake = fakeOpen(() => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, body: bodyOf(PNG) }));
  const lookup = lookupFor({ 'pics.example': ['93.184.216.34'] });
  await expectReject(fetchPublicPicture('http://pics.example/a.png', { lookup, open: fake.open }), /https:\/\//);
  await expectReject(fetchPublicPicture('https://user:pass@pics.example/a.png', { lookup, open: fake.open }), /user name/);
  await expectReject(fetchPublicPicture('https://pics.example:8443/a.png', { lookup, open: fake.open }), /port 443/);
  await expectReject(fetchPublicPicture('not a url', { lookup, open: fake.open }), /full https link/);
  await expectReject(fetchPublicPicture('https://127.0.0.1/a.png', { lookup, open: fake.open }), /public internet address/);
  assert.equal(fake.calls.length, 0);
});

test('a redirect to a private address or to http is refused', async () => {
  const lookup = lookupFor({ 'pics.example': ['93.184.216.34'], 'private.example': ['10.1.2.3'] });
  const toPrivate = fakeOpen(() => ({
    statusCode: 302,
    headers: { location: 'https://private.example/a.png' },
    body: bodyOf(Buffer.from('')),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/a.png', { lookup, open: toPrivate.open }), /public internet address/);
  assert.equal(toPrivate.calls.length, 1);

  const toHttp = fakeOpen(() => ({
    statusCode: 301,
    headers: { location: 'http://pics.example/b.png' },
    body: bodyOf(Buffer.from('')),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/a.png', { lookup, open: toHttp.open }), /https:\/\//);
  assert.equal(toHttp.calls.length, 1);

  const tooMany = fakeOpen(() => ({
    statusCode: 307,
    headers: { location: 'https://pics.example/again.png' },
    body: bodyOf(Buffer.from('')),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/a.png', { lookup, open: tooMany.open }), /redirects too many/);
  assert.equal(tooMany.calls.length, 4);
});

test('a picture that is too large, too slow, the wrong type or has lying bytes is refused', async () => {
  const lookup = lookupFor({ 'pics.example': ['93.184.216.34'] });

  const huge = Buffer.alloc(MAX_PICTURE_BYTES + 1);
  PNG.copy(huge);
  const tooLarge = fakeOpen(() => ({
    statusCode: 200,
    headers: { 'content-type': 'image/png' },
    body: (async function* () {
      yield huge.subarray(0, 1024 * 1024);
      yield huge.subarray(1024 * 1024);
    })(),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/big.png', { lookup, open: tooLarge.open }), /1\.5 MB/);

  const slowStart = Date.now();
  const tooSlow = fakeOpen((target) => ({
    statusCode: 200,
    headers: { 'content-type': 'image/png' },
    body: (async function* () {
      await new Promise((resolve) => {
        if (target.signal.aborted) resolve();
        else target.signal.addEventListener('abort', resolve, { once: true });
      });
    })(),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/slow.png', { lookup, open: tooSlow.open, timeoutMs: 60 }), /too long/);
  assert.ok(Date.now() - slowStart < 2000, 'too slow must stop at once');

  const wrongType = fakeOpen(() => ({
    statusCode: 200,
    headers: { 'content-type': 'text/html' },
    body: bodyOf(Buffer.from('<html></html>')),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/page', { lookup, open: wrongType.open }), /must be a picture/);

  const lies = fakeOpen(() => ({
    statusCode: 200,
    headers: { 'content-type': 'image/png' },
    body: bodyOf(JPEG),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/lie.png', { lookup, open: lies.open }), /does not match/);

  const notPicture = fakeOpen(() => ({
    statusCode: 200,
    headers: { 'content-type': 'image/jpeg' },
    body: bodyOf(Buffer.from('not a jpeg')),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/fake.jpg', { lookup, open: notPicture.open }), /JPEG, PNG or WebP/);

  const notFound = fakeOpen(() => ({
    statusCode: 404,
    headers: {},
    body: bodyOf(Buffer.from('')),
  }));
  await expectReject(fetchPublicPicture('https://pics.example/missing.png', { lookup, open: notFound.open }), /answered 404/);
});

test('phone pictures: upload raw bytes, download them, wrong type and limits', async () => {
  const srv = await startServer();
  try {
    const created = await srv.tool('app_create', { name: 'Pictures app', icon: '🖼️', html: VALID_HTML });
    assert.equal(created.isError, false, created.text);
    const appId = created.data.app.id;
    const other = await srv.tool('app_create', { name: 'Pictures other', icon: '🖼️', html: VALID_HTML });
    const otherId = other.data.app.id;

    const upload = await fetch(`${srv.base}/api/apps/${appId}/pictures`, {
      method: 'POST',
      headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'image/png' },
      body: PNG,
    });
    const uploadText = await upload.text();
    assert.equal(upload.status, 201, uploadText);
    const uploaded = JSON.parse(uploadText);
    assert.equal(uploaded.picture.type, 'image/png');
    assert.equal(uploaded.picture.size, PNG.length);
    assert.equal(uploaded.reference, `picture:${uploaded.picture.id}`);
    assert.ok(uploaded.revision > 0);

    const download = await fetch(`${srv.base}/api/apps/${appId}/pictures/${uploaded.picture.id}`, {
      headers: { authorization: `Bearer ${PHONE_KEY}` },
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.deepEqual(bytes, PNG);

    const wrongApp = await fetch(`${srv.base}/api/apps/${otherId}/pictures/${uploaded.picture.id}`, {
      headers: { authorization: `Bearer ${PHONE_KEY}` },
    });
    assert.equal(wrongApp.status, 404);
    assert.equal((await fetch(`${srv.base}/api/apps/${appId}/pictures/not-a-uuid`, {
      headers: { authorization: `Bearer ${PHONE_KEY}` },
    })).status, 404);
    assert.equal((await fetch(`${srv.base}/api/apps/${appId}/pictures`, {
      method: 'POST',
      headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'text/plain' },
      body: PNG,
    })).status, 400);
    const lies = await fetch(`${srv.base}/api/apps/${appId}/pictures`, {
      method: 'POST',
      headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'image/png' },
      body: JPEG,
    });
    assert.equal(lies.status, 400);
    const empty = await fetch(`${srv.base}/api/apps/${appId}/pictures`, {
      method: 'POST',
      headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'image/png' },
      body: Buffer.alloc(0),
    });
    assert.equal(empty.status, 400);

    const jpegUpload = await fetch(`${srv.base}/api/apps/${appId}/pictures`, {
      method: 'POST',
      headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'image/jpeg; charset=binary' },
      body: JPEG,
    });
    assert.equal(jpegUpload.status, 201);
    const jpeg = await jpegUpload.json();
    assert.equal(jpeg.picture.type, 'image/jpeg');

    const added = await srv.request(`/api/apps/${appId}/items`, {
      method: 'POST', body: { collection: 'items', fields: { name: 'Milk', picture: uploaded.reference } },
    });
    assert.equal(added.status, 201, added.text);
    assert.equal(added.body.item.picture, uploaded.reference);

    const removed = await srv.request(`/api/apps/${appId}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const afterDelete = await fetch(`${srv.base}/api/apps/${appId}/pictures/${uploaded.picture.id}`, {
      headers: { authorization: `Bearer ${PHONE_KEY}` },
    });
    assert.equal(afterDelete.status, 404);

    const big = Buffer.alloc(MAX_PICTURE_BYTES + 1);
    PNG.copy(big);
    const tooBig = await fetch(`${srv.base}/api/apps/${otherId}/pictures`, {
      method: 'POST',
      headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'image/png' },
      body: big,
    });
    assert.equal(tooBig.status, 413);
  } finally {
    await srv.cleanup();
  }
});

test('unused old pictures are removed at server start and used ones stay', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-pics-start-'));
  let appId;
  let usedId;
  let unusedId;
  const first = await startServer({ dir });
  try {
    const created = await first.tool('app_create', { name: 'Start cleanup', icon: '🖼️', html: VALID_HTML });
    appId = created.data.app.id;
    const upload = async () => {
      const res = await fetch(`${first.base}/api/apps/${appId}/pictures`, {
        method: 'POST',
        headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': 'image/png' },
        body: PNG,
      });
      assert.equal(res.status, 201);
      return res.json();
    };
    const used = await upload();
    usedId = used.picture.id;
    const unused = await upload();
    unusedId = unused.picture.id;
    const added = await first.request(`/api/apps/${appId}/items`, {
      method: 'POST', body: { collection: 'items', fields: { name: 'Milk', picture: used.reference } },
    });
    assert.equal(added.status, 201, added.text);
  } finally {
    await first.stop();
  }
  const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
  db.prepare('UPDATE pictures SET created_at = ?').run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
  db.close();
  const second = await startServer({ dir });
  try {
    const usedRes = await fetch(`${second.base}/api/apps/${appId}/pictures/${usedId}`, {
      headers: { authorization: `Bearer ${PHONE_KEY}` },
    });
    assert.equal(usedRes.status, 200);
    const unusedRes = await fetch(`${second.base}/api/apps/${appId}/pictures/${unusedId}`, {
      headers: { authorization: `Bearer ${PHONE_KEY}` },
    });
    assert.equal(unusedRes.status, 404);
  } finally {
    await second.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pictures: unused cleanup, 300 per app and 500 MB in all', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-pics-'));
  const store = new Store(path.join(dir, 'pic.db'));
  try {
    const app = store.createApp({ name: 'Cleanup', icon: '🖼️', description: '', html: VALID_HTML }).app;
    const used = store.addPicture(app.id, 'image/png', PNG).picture;
    const unused = store.addPicture(app.id, 'image/png', PNG).picture;
    const fresh = store.addPicture(app.id, 'image/png', PNG).picture;
    store.addItem(app.id, { id: null, collection: 'items', fields: { name: 'Milk', picture: `picture:${used.id}` } });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const setOld = store.db.prepare('UPDATE pictures SET created_at = ? WHERE id = ?');
    setOld.run(old, used.id);
    setOld.run(old, unused.id);
    const result = store.cleanupUnusedPictures();
    assert.equal(result.removed, 1);
    assert.ok(store.getPicture(app.id, used.id), 'a used picture stays');
    assert.ok(store.getPicture(app.id, fresh.id), 'a fresh picture stays');
    assert.throws(() => store.getPicture(app.id, unused.id), /Picture not found/);

    const second = store.createApp({ name: 'Limits', icon: '🖼️', description: '', html: VALID_HTML }).app;
    const one = store.addPicture(second.id, 'image/png', PNG).picture;
    store.db.prepare('UPDATE pictures SET size = ? WHERE id = ?').run(500 * 1024 * 1024, one.id);
    assert.throws(() => store.addPicture(second.id, 'image/png', PNG), /500 MB/);
    store.db.prepare('UPDATE pictures SET size = ? WHERE id = ?').run(PNG.length, one.id);

    const third = store.createApp({ name: 'Count', icon: '🖼️', description: '', html: VALID_HTML }).app;
    for (let i = 0; i < 300; i++) store.addPicture(third.id, 'image/png', PNG);
    assert.throws(() => store.addPicture(third.id, 'image/png', PNG), /300 pictures/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('picture_add refuses a private link without contacting it and hides the address', async () => {
  const srv = await startServer();
  try {
    const created = await srv.tool('app_create', { name: 'Pic tool', icon: '🖼️', html: VALID_HTML });
    const appId = created.data.app.id;
    for (const url of ['https://127.0.0.1/a.png', 'https://10.0.0.1/a.png', 'https://[::1]/a.png', 'http://pics.example/a.png', 'https://u:p@pics.example/a.png']) {
      const res = await srv.tool('picture_add', { appId, url });
      assert.equal(res.isError, true, `must refuse ${url}`);
      assert.ok(!res.text.includes('127.0.0.1'), 'must not show the internal address');
      assert.ok(!res.text.includes('10.0.0.1'), 'must not show the internal address');
    }
    assert.equal((await srv.tool('picture_add', { appId, url: '' })).isError, true);
    assert.equal((await srv.tool('picture_add', { appId, url: 5 })).isError, true);
    assert.equal((await srv.tool('picture_add', { appId: 'not-a-uuid', url: 'https://127.0.0.1/a.png' })).isError, true);
    assert.equal((await srv.tool('picture_add', { appId, url: 'https://127.0.0.1/a.png', extra: 1 })).isError, true);
  } finally {
    await srv.cleanup();
  }
});
