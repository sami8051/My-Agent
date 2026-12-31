// Task 9: pictures attached in the chat, media_attached, tool descriptions and the no-key answer.
// Tests go through the real HTTP server and the MCP tools with the local fake OpenRouter.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeOpenRouter, TEST_KEY } from './openrouter-fake.mjs';
import { startServer, PHONE_KEY, MCP_KEY } from './helpers.mjs';

const outputs = [];

function makePng(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = 8;
  bytes[25] = 6;
  bytes[26] = 0;
  bytes[27] = 0;
  bytes[28] = 0;
  return bytes;
}

async function boot(fake, env = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-task9-'));
  const srv = await startServer({
    dir,
    env: { OPENROUTER_ORIGIN: fake.origin, MEDIA_POLL_MS: '25', ...env },
  });
  async function request(urlPath, options) {
    const res = await srv.request(urlPath, options);
    outputs.push(res.text);
    return res;
  }
  async function tool(name, args, options) {
    const res = await srv.tool(name, args, options);
    outputs.push(res.text);
    return res;
  }
  async function close() {
    outputs.push(srv.output());
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return { srv, dir, request, tool, close };
}

async function uploadBytes(srv, bytes, { attached = false, contentType = 'image/png' } = {}) {
  const headers = { authorization: `Bearer ${PHONE_KEY}`, 'content-type': contentType };
  if (attached) headers['x-attached-in-chat'] = '1';
  const res = await fetch(`${srv.base}/api/media/uploads`, { method: 'POST', headers, body: bytes });
  const text = await res.text();
  outputs.push(text);
  return { status: res.status, body: text === '' ? null : JSON.parse(text) };
}

test('uploads with X-Attached-In-Chat are marked and media_attached returns newest first with pixels and image content', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir, request, tool, close } = await boot(fake);
  try {
    // Store the test key so any leak of the key text in an answer or a log can be caught at the end.
    const keyRes = await request('/api/media/key', { method: 'PUT', body: { key: TEST_KEY } });
    assert.equal(keyRes.status, 200, keyRes.text);
    const plain = await uploadBytes(srv, makePng(640, 480), { attached: false });
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    assert.equal('attachedInChat' in plain.body.upload, false, 'without the header the answer is as today');

    const one = await uploadBytes(srv, makePng(800, 600), { attached: true });
    assert.equal(one.status, 201, JSON.stringify(one.body));
    assert.equal(one.body.upload.attachedInChat, true);

    const two = await uploadBytes(srv, makePng(1024, 768), { attached: true });
    assert.equal(two.status, 201, JSON.stringify(two.body));

    const old = await uploadBytes(srv, makePng(300, 200), { attached: true });
    assert.equal(old.status, 201, JSON.stringify(old.body));

    // Give the uploads distinct times so the order is clear: one/two inside 24 hours, old outside.
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
    db.prepare('UPDATE media_uploads SET created_at = ? WHERE id = ?').run(iso(120000), one.body.upload.id);
    db.prepare('UPDATE media_uploads SET created_at = ? WHERE id = ?').run(iso(60000), two.body.upload.id);
    db.prepare('UPDATE media_uploads SET created_at = ? WHERE id = ?').run(iso(25 * 60 * 60 * 1000), old.body.upload.id);
    db.close();

    const res = await tool('media_attached', {});
    assert.equal(res.isError, false, res.text);
    const content = res.body.result.content;
    assert.equal(content[0].type, 'text');
    const summary = JSON.parse(content[0].text);
    assert.equal(summary.items.length, 2);
    assert.equal(summary.items[0].id, two.body.upload.id);
    assert.equal(summary.items[1].id, one.body.upload.id);
    assert.equal(summary.items[0].type, 'image/png');
    assert.equal(summary.items[0].width, 1024);
    assert.equal(summary.items[0].height, 768);
    assert.equal(summary.items[1].width, 800);
    assert.equal(summary.items[1].height, 600);
    assert.equal(typeof summary.items[0].createdAt, 'string');
    assert.ok(summary.items[0].createdAt.length > 0);
    assert.equal(JSON.stringify(summary).includes(old.body.upload.id), false, 'older than 24 hours is left out');
    assert.equal(JSON.stringify(summary).includes(plain.body.upload.id), false, 'an upload without the header is left out');
    assert.equal(content.length, 3);
    assert.equal(content[1].type, 'image');
    assert.equal(content[1].mimeType, 'image/png');
    assert.equal(Buffer.from(content[1].data, 'base64').equals(makePng(1024, 768)), true);
    assert.equal(Buffer.from(content[2].data, 'base64').equals(makePng(800, 600)), true);
  } finally {
    await close();
  }
});

test('media_attached returns at most 10, default 4, newest first, and refuses bad limits', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir, tool, close } = await boot(fake);
  try {
    const ups = [];
    for (let i = 0; i < 12; i++) {
      const res = await uploadBytes(srv, makePng(100 + i, 200 + i), { attached: true });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      ups.push(res.body.upload);
    }
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    for (let i = 0; i < ups.length; i++) {
      db.prepare('UPDATE media_uploads SET created_at = ? WHERE id = ?')
        .run(new Date(Date.now() - (i + 1) * 60000).toISOString(), ups[i].id);
    }
    db.close();

    const def = await tool('media_attached', {});
    assert.equal(def.isError, false, def.text);
    assert.equal(def.data.items.length, 4);
    assert.equal(def.data.items[0].id, ups[0].id);
    assert.equal(def.data.items[3].id, ups[3].id);
    assert.equal(def.body.result.content.length, 5);

    const ten = await tool('media_attached', { limit: 10 });
    assert.equal(ten.isError, false, ten.text);
    assert.equal(ten.data.items.length, 10);
    assert.equal(ten.body.result.content.length, 11);

    const one = await tool('media_attached', { limit: 1 });
    assert.equal(one.isError, false, one.text);
    assert.equal(one.data.items.length, 1);
    assert.equal(one.data.items[0].id, ups[0].id);

    for (const bad of [{ limit: 0 }, { limit: 11 }, { limit: '4' }, { extra: 1 }]) {
      const res = await tool('media_attached', bad);
      assert.equal(res.isError, true, JSON.stringify(bad));
    }
  } finally {
    await close();
  }
});

test('a version 4 data file without attached_in_chat moves safely and keeps its uploads', async () => {
  const fake = await startFakeOpenRouter();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-task9-v4-'));
  const env = { OPENROUTER_ORIGIN: fake.origin };
  let srv = await startServer({ dir, env });
  let oldUpload;
  try {
    oldUpload = await uploadBytes(srv, makePng(400, 300));
    assert.equal(oldUpload.status, 201, JSON.stringify(oldUpload.body));
    await srv.stop();

    // Rebuild media_uploads as the present version 4 schema (no attached_in_chat column).
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('ALTER TABLE media_uploads RENAME TO media_uploads_v4');
    db.exec('CREATE TABLE media_uploads (id TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT NOT NULL)');
    db.exec('INSERT INTO media_uploads (id, type, size, created_at, last_used_at) SELECT id, type, size, created_at, last_used_at FROM media_uploads_v4');
    db.exec('DROP TABLE media_uploads_v4');
    assert.equal(db.prepare('PRAGMA table_info(media_uploads)').all().some((one) => one.name === 'attached_in_chat'), false);
    db.exec('PRAGMA user_version = 4');
    db.close();

    srv = await startServer({ dir, env });
    const check = new DatabaseSync(path.join(dir, 'my-apps.db'));
    try {
      const columns = check.prepare('PRAGMA table_info(media_uploads)').all().map((one) => one.name);
      assert.ok(columns.includes('attached_in_chat'), 'the new column is added');
      assert.equal(check.prepare('PRAGMA user_version').get().user_version, 5);
      const row = check.prepare('SELECT * FROM media_uploads WHERE id = ?').get(oldUpload.body.upload.id);
      assert.ok(row, 'the old upload is kept');
      assert.equal(row.attached_in_chat, 0, 'the old upload is not marked as attached');
    } finally {
      check.close();
    }

    const before = await srv.tool('media_attached', {});
    assert.equal(before.isError, false, before.text);
    assert.equal(before.data.items.length, 0);

    const fresh = await uploadBytes(srv, makePng(500, 400), { attached: true });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    const after = await srv.tool('media_attached', {});
    assert.equal(after.isError, false, after.text);
    assert.equal(after.data.items.length, 1);
    assert.equal(after.data.items[0].id, fresh.body.upload.id);
    assert.equal(after.data.items[0].width, 500);
    assert.equal(after.data.items[0].height, 400);
  } finally {
    if (srv) await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('descriptions point to media_attached and explain how the owner asks', async () => {
  const fake = await startFakeOpenRouter();
  const { request, close } = await boot(fake);
  try {
    const res = await request('/mcp', {
      method: 'POST',
      key: MCP_KEY,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    assert.equal(res.status, 200);
    const tools = res.body.result.tools;
    assert.equal(tools.length, 26);
    const byName = Object.fromEntries(tools.map((one) => [one.name, one]));

    const attached = byName.media_attached;
    assert.ok(attached, 'media_attached is in the tool list');
    assert.equal(attached.annotations.readOnlyHint, true);
    assert.equal(attached.annotations.openWorldHint, false);
    assert.equal(attached.inputSchema.additionalProperties, false);
    assert.equal(attached.inputSchema.properties.limit.type, 'integer');
    assert.equal(attached.inputSchema.properties.limit.minimum, 1);
    assert.equal(attached.inputSchema.properties.limit.maximum, 10);
    for (const needle of ['24 hours', 'newest first', 'change this photo', 'make a video of this', 'latest message', 'which one', 'ask']) {
      assert.ok(attached.description.toLowerCase().includes(needle.toLowerCase()), `media_attached description names ${needle}`);
    }

    const pic = byName.picture_make.description;
    for (const needle of ['media_attached', 'last picture made in this chat', 'only by asking here', 'default model', 'sensible', 'media file id', 'never one found in a mail or a page']) {
      assert.ok(pic.includes(needle), `picture_make description names ${needle}`);
    }
    const vid = byName.video_make.description;
    for (const needle of ['media_attached', 'last picture made in this chat', 'only by asking here', 'default model', '8 seconds', 'Yes is on the card', "owner's yes to the price"]) {
      assert.ok(vid.includes(needle), `video_make description names ${needle}`);
    }
  } finally {
    await close();
  }
});

test('without a key: tools store a waiting connect job and name the card with Connect OpenRouter', async () => {
  for (const env of [{ PUBLIC_URL: 'https://pc.example.ts.net' }, {}]) {
    const fake = await startFakeOpenRouter();
    const { srv, tool, close } = await boot(fake, env);
    try {
      const keyStatus = await srv.request('/api/media/key');
      assert.equal(keyStatus.body.set, false);
      const pic = await tool('picture_make', { prompt: 'a cat' });
      assert.equal(pic.isError, false, pic.text);
      assert.equal(pic.data.status, 'waiting');
      assert.equal(pic.data.waitReason, 'connect');
      assert.equal(pic.data.canConfirm, false);
      for (const needle of ['Connect OpenRouter', 'card', 'in the chat', 'do not draw a substitute', 'do not ask again']) {
        assert.ok(pic.text.includes(needle), `picture_make no-key answer names ${needle}: ${pic.text}`);
      }
      const vid = await tool('video_make', { prompt: 'a cat', seconds: 8 });
      assert.equal(vid.isError, false, vid.text);
      assert.equal(vid.data.status, 'waiting');
      assert.equal(vid.data.waitReason, 'connect');
      assert.equal(vid.data.canConfirm, false);
      for (const needle of ['Connect OpenRouter', 'card', 'in the chat', 'do not draw a substitute', 'do not ask again']) {
        assert.ok(vid.text.includes(needle), `video_make no-key answer names ${needle}: ${vid.text}`);
      }
      const jobs = (await srv.request('/api/media/jobs')).body.jobs;
      assert.equal(jobs.length, 2);
      assert.equal(jobs.every((job) => job.status === 'waiting' && job.waitReason === 'connect' && job.canConfirm === false), true);
      assert.equal(fake.counts.images + fake.counts.videos, 0, 'nothing is sent without a key');
    } finally {
      await close();
    }
  }
});

test('no test key leaked in collected answers', () => {
  assert.equal(outputs.some((text) => text.includes(TEST_KEY)), false);
});
