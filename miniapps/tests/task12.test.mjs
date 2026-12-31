// Task 12: a picture or video wish waits for the OpenRouter connection instead of failing.
// Every test goes through the real HTTP server, the MCP tools and the local fake OpenRouter.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeOpenRouter, TEST_KEY } from './openrouter-fake.mjs';
import { startServer } from './helpers.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePng(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'latin1');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes[24] = 8;
  bytes[25] = 6;
  return bytes;
}

function makeMp4(width, height) {
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24, 0);
  ftyp.write('ftyp', 4, 'latin1');
  ftyp.write('isom', 8, 'latin1');
  ftyp.write('isom', 16, 'latin1');
  ftyp.write('mp42', 20, 'latin1');
  const tkhd = Buffer.alloc(92);
  tkhd.writeUInt32BE(92, 0);
  tkhd.write('tkhd', 4, 'latin1');
  tkhd[8] = 0;
  tkhd.writeUInt32BE(Math.round(width * 65536), 84);
  tkhd.writeUInt32BE(Math.round(height * 65536), 88);
  const trak = Buffer.alloc(8 + tkhd.length);
  trak.writeUInt32BE(trak.length, 0);
  trak.write('trak', 4, 'latin1');
  tkhd.copy(trak, 8);
  const moov = Buffer.alloc(8 + trak.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'latin1');
  trak.copy(moov, 8);
  return Buffer.concat([ftyp, moov]);
}

function inlinePictureModel(id) {
  return {
    id,
    name: 'Inline Picture',
    created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
    supported_parameters: {
      resolution: { type: 'enum', values: ['1K'] },
      aspect_ratio: { type: 'enum', values: ['1:1'] },
      n: { type: 'range', min: 1, max: 1 },
    },
    endpoints: {
      endpoints: [{ provider_slug: 'inline', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.05 }] }],
    },
  };
}

function tokenPictureModel(id) {
  return {
    id,
    name: 'Token Picture',
    created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
    supported_parameters: {
      aspect_ratio: { type: 'enum', values: ['1:1'] },
      n: { type: 'range', min: 1, max: 1 },
    },
    endpoints: {
      endpoints: [{ provider_slug: 'tok', pricing: [{ billable: 'output_image', unit: 'token', cost_usd: 0.00001 }] }],
    },
  };
}

async function boot(fake, env = {}, dir = undefined) {
  const useDir = dir ?? mkdtempSync(path.join(os.tmpdir(), 'my-apps-task12-'));
  const srv = await startServer({
    dir: useDir,
    env: { OPENROUTER_ORIGIN: fake.origin, MEDIA_POLL_MS: '25', MEDIA_POLL_MAX_MS: '10000', ...env },
  });
  async function request(urlPath, options) {
    return srv.request(urlPath, options);
  }
  async function tool(name, args, options) {
    return srv.tool(name, args, options);
  }
  async function close({ keepDir = false } = {}) {
    await srv.cleanup();
    await fake.close();
    if (!keepDir && dir === undefined) rmSync(useDir, { recursive: true, force: true });
  }
  return { srv, dir: useDir, request, tool, close };
}

async function putKey(request, key = TEST_KEY) {
  return request('/api/media/key', { method: 'PUT', body: { key } });
}

async function getJob(request, id) {
  const res = await request(`/api/media/jobs/${id}`);
  return res.body ? res.body.job : null;
}

async function waitJob(request, id, done = (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), timeout = 6000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    const job = await getJob(request, id);
    if (job && done(job)) return job;
    await sleep(15);
  }
  const last = await getJob(request, id);
  throw new Error(`job ${id} did not settle: ${JSON.stringify(last)}`);
}

function setJobCreatedAt(dir, id, when) {
  const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
  db.prepare('UPDATE media_jobs SET created_at = ? WHERE id = ?').run(when, id);
  db.close();
}

test('without a key: tools and REST store waiting connect jobs with canConfirm false and send nothing', async () => {
  const fake = await startFakeOpenRouter();
  const { request, tool, close } = await boot(fake, { PUBLIC_URL: 'https://pc.example.ts.net' });
  try {
    const pic = await tool('picture_make', { prompt: 'a calm sea at dawn', size: '1K', shape: '1:1' });
    assert.equal(pic.isError, false, pic.text);
    assert.equal(pic.data.status, 'waiting');
    assert.equal(pic.data.waitReason, 'connect');
    assert.equal(pic.data.canConfirm, false);
    for (const needle of ['Connect OpenRouter', 'card', 'in the chat', 'do not draw a substitute', 'do not ask again']) {
      assert.ok(pic.text.includes(needle), `picture_make connect answer names ${needle}: ${pic.text}`);
    }
    const picJob = await getJob(request, pic.data.jobId);
    assert.equal(picJob.status, 'waiting');
    assert.equal(picJob.waitReason, 'connect');
    assert.equal(picJob.canConfirm, false);
    assert.equal(picJob.canStop, true);

    const vid = await tool('video_make', { prompt: 'a red boat on a slow river', seconds: 8, shape: '16:9' });
    assert.equal(vid.isError, false, vid.text);
    assert.equal(vid.data.status, 'waiting');
    assert.equal(vid.data.waitReason, 'connect');
    assert.equal(vid.data.canConfirm, false);
    for (const needle of ['Connect OpenRouter', 'card', 'in the chat', 'do not draw a substitute', 'do not ask again']) {
      assert.ok(vid.text.includes(needle), `video_make connect answer names ${needle}: ${vid.text}`);
    }

    const rest = await request('/api/media/jobs', {
      method: 'POST',
      body: { clientId: randomUUID(), kind: 'picture', prompt: 'a cup on a table', size: '1K', shape: '1:1' },
    });
    assert.equal(rest.status, 201, rest.text);
    assert.equal(rest.body.job.status, 'waiting');
    assert.equal(rest.body.job.waitReason, 'connect');
    assert.equal(rest.body.job.canConfirm, false);

    const listed = await request('/api/media/jobs');
    assert.equal(listed.body.jobs.length, 3);
    assert.equal(listed.body.jobs.every((job) => job.status === 'waiting' && job.waitReason === 'connect' && job.canConfirm === false), true);

    const confirmed = await request(`/api/media/jobs/${pic.data.jobId}/confirm`, { method: 'POST', body: { estimate: null } });
    assert.equal(confirmed.status, 409, confirmed.text);
    assert.equal((await getJob(request, pic.data.jobId)).status, 'waiting');
    assert.equal(fake.counts.images + fake.counts.videos, 0, 'nothing is sent without a key');
  } finally {
    await close();
  }
});

test('saving a key starts a waiting connect picture, which finishes with width and height on REST and tool answers', async () => {
  const fake = await startFakeOpenRouter();
  fake.imageHandler = async ({ res }) => {
    const text = JSON.stringify({ data: [{ b64_json: makePng(640, 480).toString('base64'), media_type: 'image/png' }], usage: { cost: 0.012 } });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
    res.end(text);
    return 'handled';
  };
  const { request, tool, close } = await boot(fake, { CHANGES_WAIT_MS: '3000' });
  try {
    const made = await tool('picture_make', { prompt: 'a lamp in a dark room', size: '1K', shape: '1:1' });
    assert.equal(made.data.status, 'waiting');
    assert.equal(made.data.waitReason, 'connect');
    const id = made.data.jobId;
    const beforeRevision = (await request('/api/media/jobs')).body.revision;
    const saved = await putKey(request);
    assert.equal(saved.status, 200, saved.text);
    const done = await waitJob(request, id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(fake.counts.images, 1);
    assert.equal(done.files.length, 1);
    assert.equal(done.files[0].width, 640);
    assert.equal(done.files[0].height, 480);
    assert.equal((await request('/api/media/settings')).body.spentToday, 0.012);

    // The phone can show the finished picture from the REST data alone, without the assistant.
    const listed = await request('/api/media/jobs');
    assert.ok(listed.body.revision > beforeRevision, 'the finished job wakes the phone');
    const fromList = listed.body.jobs.find((job) => job.id === id);
    assert.equal(fromList.status, 'done');
    assert.equal(fromList.files[0].width, 640);
    assert.equal(fromList.files[0].height, 480);

    const status = await tool('media_status', { id });
    assert.equal(status.isError, false, status.text);
    assert.equal(status.data.job.files[0].width, 640);
    assert.equal(status.data.job.files[0].height, 480);
    const got = await tool('media_get', { id: status.data.fileIds[0] });
    assert.equal(got.isError, false, got.text);
    assert.equal(got.data.width, 640);
    assert.equal(got.data.height, 480);

    // A direct picture_make answer carries width and height too.
    const direct = await tool('picture_make', { prompt: 'a second lamp', size: '1K', shape: '1:1' });
    assert.equal(direct.isError, false, direct.text);
    assert.equal(direct.data.files.length, 1);
    assert.equal(direct.data.files[0].width, 640);
    assert.equal(direct.data.files[0].height, 480);
    assert.equal(direct.data.width, 640);
    assert.equal(direct.data.height, 480);
  } finally {
    await close();
  }
});

test('saving a key turns the rest to price or limit and never pays above the limits', async () => {
  const fake = await startFakeOpenRouter();
  fake.imageModels.push(tokenPictureModel('test/token-picture'));
  const { request, tool, close } = await boot(fake);
  try {
    assert.equal((await request('/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 0.02 } })).status, 200);
    const first = await tool('picture_make', { prompt: 'first within limit', size: '1K', shape: '1:1' });
    const second = await tool('picture_make', { prompt: 'second above limit', size: '1K', shape: '1:1' });
    const unknown = await tool('picture_make', { prompt: 'unknown price', model: 'test/token-picture' });
    const video = await tool('video_make', { prompt: 'a slow cloud', seconds: 4, shape: '16:9' });
    for (const made of [first, second, unknown, video]) {
      assert.equal(made.data.status, 'waiting');
      assert.equal(made.data.waitReason, 'connect');
    }
    assert.equal((await putKey(request)).status, 200);

    const firstDone = await waitJob(request, first.data.jobId);
    assert.equal(firstDone.status, 'done', JSON.stringify(firstDone));
    assert.equal(fake.counts.images, 1, 'only the first picture within the limit starts');

    const secondJob = await getJob(request, second.data.jobId);
    assert.equal(secondJob.status, 'waiting');
    assert.equal(secondJob.waitReason, 'limit');
    assert.equal(secondJob.canConfirm, true);

    const unknownJob = await getJob(request, unknown.data.jobId);
    assert.equal(unknownJob.status, 'waiting');
    assert.equal(unknownJob.waitReason, 'price');
    assert.equal(unknownJob.canConfirm, true);

    const videoJob = await getJob(request, video.data.jobId);
    assert.equal(videoJob.status, 'waiting');
    assert.equal(videoJob.waitReason, 'price');
    assert.equal(videoJob.canConfirm, true);
    assert.equal(fake.counts.videos, 0, 'a video never starts without the owner yes');
    assert.equal((await request('/api/media/settings')).body.spentToday, 0.01);
  } finally {
    await close();
  }
});

test('a connect job whose model is gone fails with a clear free sentence when the key is saved', async () => {
  const fake = await startFakeOpenRouter();
  fake.imageModels.push(inlinePictureModel('test/gone-picture'));
  const { request, tool, close } = await boot(fake);
  try {
    const made = await tool('picture_make', { prompt: 'a gone model', model: 'test/gone-picture' });
    assert.equal(made.isError, false, made.text);
    assert.equal(made.data.status, 'waiting');
    assert.equal(made.data.waitReason, 'connect');
    fake.imageModels = fake.imageModels.filter((one) => one.id !== 'test/gone-picture');
    assert.equal((await putKey(request)).status, 200);
    const failed = await getJob(request, made.data.jobId);
    assert.equal(failed.status, 'failed', JSON.stringify(failed));
    assert.ok(failed.failure.includes('not offered'), failed.failure);
    assert.ok(failed.failure.includes('It costs nothing.'), failed.failure);
    assert.equal(failed.realCostUsd, null);
    assert.equal(failed.mayHaveCost, false);
    assert.equal(fake.counts.images, 0);
  } finally {
    await close();
  }
});

test('at most 5 oldest connect jobs are checked; an older job ends expired with a sentence', async () => {
  const fake = await startFakeOpenRouter();
  const { dir, request, close } = await boot(fake);
  try {
    const ids = [];
    for (let i = 0; i < 7; i += 1) {
      const res = await request('/api/media/jobs', {
        method: 'POST',
        body: { clientId: randomUUID(), kind: 'picture', prompt: `order ${i}`, size: '1K', shape: '1:1' },
      });
      assert.equal(res.status, 201, res.text);
      assert.equal(res.body.job.waitReason, 'connect');
      ids.push(res.body.job.id);
    }
    const now = Date.now();
    setJobCreatedAt(dir, ids[0], new Date(now - 25 * 60 * 60 * 1000).toISOString());
    for (let i = 1; i < ids.length; i += 1) {
      setJobCreatedAt(dir, ids[i], new Date(now - (10 - i) * 60000).toISOString());
    }
    assert.equal((await putKey(request)).status, 200);
    const expired = await getJob(request, ids[0]);
    assert.equal(expired.status, 'stopped', JSON.stringify(expired));
    assert.ok(expired.failure.includes('expired'), expired.failure);
    assert.ok(expired.failure.includes('costs nothing'), expired.failure);
    assert.equal(expired.realCostUsd, null);
    assert.equal(expired.mayHaveCost, false);
    for (let i = 1; i <= 5; i += 1) {
      const job = await waitJob(request, ids[i]);
      assert.equal(job.status, 'done', `old connect job ${i}: ${JSON.stringify(job)}`);
    }
    const last = await getJob(request, ids[6]);
    assert.equal(last.status, 'waiting');
    assert.equal(last.waitReason, 'connect');
    assert.equal(fake.counts.images, 5);
  } finally {
    await close();
  }
});

test('restart in between keeps a waiting connect job; a later key starts it once', async () => {
  const fake = await startFakeOpenRouter();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-task12-restart-'));
  let first = null;
  try {
    first = await boot(fake, {}, dir);
    const made = await first.tool('picture_make', { prompt: 'survives restart', size: '1K', shape: '1:1' });
    assert.equal(made.data.status, 'waiting');
    assert.equal(made.data.waitReason, 'connect');
    const id = made.data.jobId;
    await first.srv.stop();
    const second = await startServer({
      dir,
      env: { OPENROUTER_ORIGIN: fake.origin, MEDIA_POLL_MS: '25', MEDIA_POLL_MAX_MS: '10000' },
    });
    try {
      const waiting = await getJob((...args) => second.request(...args), id);
      assert.equal(waiting.status, 'waiting');
      assert.equal(waiting.waitReason, 'connect');
      assert.equal(waiting.canConfirm, false);
      assert.equal(fake.counts.images, 0);
      assert.equal((await putKey((...args) => second.request(...args))).status, 200);
      const done = await waitJob((...args) => second.request(...args), id);
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(fake.counts.images, 1);
    } finally {
      await second.cleanup();
    }
  } finally {
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('one-tap connection starts waiting connect jobs, and two quick connections pay only once', async () => {
  const fake = await startFakeOpenRouter();
  const { request, tool, close } = await boot(fake, { PUBLIC_URL: 'http://127.0.0.1:12345' });
  try {
    const first = await tool('picture_make', { prompt: 'one tap picture', size: '1K', shape: '1:1' });
    const second = await tool('picture_make', { prompt: 'second one tap picture', size: '1K', shape: '1:1' });
    for (const made of [first, second]) {
      assert.equal(made.data.status, 'waiting');
      assert.equal(made.data.waitReason, 'connect');
    }
    const started = await request('/api/media/key/connect', { method: 'POST' });
    assert.equal(started.status, 200, started.text);
    const state = new URL(started.body.url).searchParams.get('state');
    assert.ok(state);
    const callback = await request(`/openrouter/callback?code=one-tap-code&state=${encodeURIComponent(state)}`, { key: null });
    assert.equal(callback.status, 200, callback.text);
    for (const made of [first, second]) {
      const done = await waitJob(request, made.data.jobId);
      assert.equal(done.status, 'done', JSON.stringify(done));
    }
    assert.equal(fake.counts.images, 2);

    // Two quick saves after another waiting job do not start or pay it twice.
    assert.equal((await request('/api/media/key', { method: 'DELETE' })).status, 200);
    const third = await tool('picture_make', { prompt: 'third quick key picture', size: '1K', shape: '1:1' });
    assert.equal(third.data.waitReason, 'connect');
    const [a, b] = await Promise.all([putKey(request), putKey(request)]);
    assert.ok([200, 409].includes(a.status), a.text);
    assert.ok([200, 409].includes(b.status), b.text);
    assert.equal([a, b].filter((res) => res.status === 200).length >= 1, true);
    const thirdDone = await waitJob(request, third.data.jobId);
    assert.equal(thirdDone.status, 'done', JSON.stringify(thirdDone));
    assert.equal(fake.counts.images, 3, 'each picture is made once');
  } finally {
    await close();
  }
});

test('removed key leaves connect jobs waiting; a key that arrives after the remove starts them', async () => {
  const fake = await startFakeOpenRouter();
  fake.keyHandler = async () => {
    await sleep(150);
    return { status: 200, body: { data: { limit: 5, limit_remaining: 4.5, usage_monthly: 0.5, label: 'x' } } };
  };
  const { request, tool, close } = await boot(fake);
  try {
    const made = await tool('picture_make', { prompt: 'key removed test', size: '1K', shape: '1:1' });
    assert.equal(made.data.waitReason, 'connect');
    const id = made.data.jobId;
    const pending = putKey(request);
    await sleep(40);
    const removed = await request('/api/media/key', { method: 'DELETE' });
    assert.equal(removed.status, 200, removed.text);
    const late = await pending;
    assert.equal(late.status, 409, late.text);
    const still = await getJob(request, id);
    assert.equal(still.status, 'waiting');
    assert.equal(still.waitReason, 'connect');
    assert.equal(fake.counts.images, 0);
    fake.keyHandler = null;
    assert.equal((await putKey(request)).status, 200);
    const done = await waitJob(request, id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(fake.counts.images, 1);
  } finally {
    await close();
  }
});

test('finished video files carry width and height, and older files are filled when first read', async () => {
  const fake = await startFakeOpenRouter();
  fake.videoBytes = makeMp4(1280, 720);
  fake.videoPendingPolls = 0;
  const { dir, request, tool, close } = await boot(fake);
  try {
    assert.equal((await putKey(request)).status, 200);
    fake.imageHandler = async ({ res }) => {
      const text = JSON.stringify({ data: [{ b64_json: makePng(900, 600).toString('base64'), media_type: 'image/png' }], usage: { cost: 0.01 } });
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
      res.end(text);
      return 'handled';
    };
    const pic = await tool('picture_make', { prompt: 'older file picture', size: '1K', shape: '1:1' });
    assert.equal(pic.isError, false, pic.text);
    const picStatus = await tool('media_status', { id: pic.data.jobId });
    const picFileId = picStatus.data.fileIds[0];
    // Make the stored row look like an older file without width and height.
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    db.prepare('UPDATE media_files SET width = NULL, height = NULL WHERE id = ?').run(picFileId);
    db.close();
    const again = await getJob(request, pic.data.jobId);
    assert.equal(again.files[0].width, 900);
    assert.equal(again.files[0].height, 600);
    const check = new DatabaseSync(path.join(dir, 'my-apps.db'));
    const row = check.prepare('SELECT width, height FROM media_files WHERE id = ?').get(picFileId);
    check.close();
    assert.equal(row.width, 900);
    assert.equal(row.height, 600);
    const gotPic = await tool('media_get', { id: picFileId });
    assert.equal(gotPic.data.width, 900);
    assert.equal(gotPic.data.height, 600);

    const videoJob = await request('/api/media/jobs', {
      method: 'POST',
      body: { clientId: randomUUID(), kind: 'video', prompt: 'a short video', seconds: 4, shape: '16:9' },
    });
    assert.equal(videoJob.status, 201, videoJob.text);
    const confirmed = await request(`/api/media/jobs/${videoJob.body.job.id}/confirm`, {
      method: 'POST', body: { estimate: videoJob.body.job.estimateUsd },
    });
    assert.equal(confirmed.status, 200, confirmed.text);
    const done = await waitJob(request, videoJob.body.job.id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.files[0].width, 1280);
    assert.equal(done.files[0].height, 720);
    const gotVideo = await tool('media_get', { id: done.files[0].id });
    assert.equal(gotVideo.isError, false, gotVideo.text);
    assert.equal(gotVideo.data.width, 1280);
    assert.equal(gotVideo.data.height, 720);
  } finally {
    await close();
  }
});
