import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  startFakeOpenRouter, TEST_KEY, WRONG_KEY, TINY_PNG, TINY_JPEG, TINY_WEBP, TINY_MP4, NOT_A_PICTURE, SVG_BYTES,
} from './openrouter-fake.mjs';
import {
  ROOT, startServer, baseEnv, freePort, PHONE_KEY, PHONE_KEY_SHA256, MCP_KEY, VALID_HTML,
} from './helpers.mjs';
import { zonedDayMonth } from '../src/media.mjs';

const outputs = [];
const sessions = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot(fake, { dir, env = {} } = {}) {
  const useDir = dir ?? mkdtempSync(path.join(os.tmpdir(), 'my-apps-media-'));
  const srv = await startServer({
    dir: useDir,
    env: { OPENROUTER_ORIGIN: fake.origin, MEDIA_POLL_MS: '25', MEDIA_POLL_MAX_MS: '10000', ...env },
  });
  sessions.push(srv);
  return { srv, dir: useDir, ownDir: !dir };
}

async function request(srv, urlPath, options) {
  const res = await srv.request(urlPath, options);
  outputs.push(res.text);
  return res;
}

async function tool(srv, name, args, options) {
  const res = await srv.tool(name, args, options);
  outputs.push(res.text);
  return res;
}

async function putKey(srv, key = TEST_KEY) {
  return request(srv, '/api/media/key', { method: 'PUT', body: { key } });
}

async function postJob(srv, body, clientId = randomUUID()) {
  return request(srv, '/api/media/jobs', { method: 'POST', body: { clientId, ...body } });
}

async function getJob(srv, id) {
  const res = await request(srv, `/api/media/jobs/${id}`);
  return res.body ? res.body.job : null;
}

async function waitJob(srv, id, done = (job) => ['done', 'failed', 'stopped', 'unknown', 'waiting'].includes(job.status), timeout = 9000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    const job = await getJob(srv, id);
    if (job && done(job)) return job;
    await sleep(15);
  }
  const last = await getJob(srv, id);
  throw new Error(`job ${id} did not settle: ${JSON.stringify(last)}`);
}

async function waitFor(check, timeout = 4000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    if (await check()) return true;
    await sleep(10);
  }
  return false;
}

async function upload(srv, bytes, contentType = 'image/png') {
  const res = await fetch(`${srv.base}/api/media/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': contentType },
    body: bytes,
  });
  const text = await res.text();
  outputs.push(text);
  return { status: res.status, body: text === '' ? null : JSON.parse(text) };
}

async function fetchFile(srv, id, headers = {}) {
  const res = await fetch(`${srv.base}/api/media/${id}/file`, {
    headers: { authorization: `Bearer ${PHONE_KEY}`, ...headers },
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buffer };
}

async function confirm(srv, jobId) {
  const job = await getJob(srv, jobId);
  const res = await request(srv, `/api/media/jobs/${jobId}/confirm`, { method: 'POST', body: { estimate: job.estimateUsd } });
  return res;
}

async function makeDonePicture(srv, body = {}) {
  const made = await postJob(srv, { kind: 'picture', prompt: 'a picture for tests', size: '1K', shape: '1:1', ...body });
  assert.equal(made.status, 201, made.text);
  return waitJob(srv, made.body.job.id);
}

async function makeDoneVideo(srv, body = {}) {
  const made = await postJob(srv, { kind: 'video', prompt: 'a video for tests', seconds: 4, shape: '16:9', ...body });
  assert.equal(made.status, 201, made.text);
  const confirmed = await confirm(srv, made.body.job.id);
  assert.equal(confirmed.status, 200, confirmed.text);
  return waitJob(srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 9000);
}

test('limits: two starts at once at the edge, monthly limit, 24h waiting, TZ day and month, changes wake on job changes', async () => {
  const fake = await startFakeOpenRouter();
  fake.imageHandler = async () => {
    await sleep(90);
    return undefined;
  };
  const { srv, dir } = await boot(fake, { env: { CHANGES_WAIT_MS: '3000' } });
  try {
    await putKey(srv);
    const set = await request(srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 0.02 } });
    assert.equal(set.status, 200, set.text);
    const [a, b] = await Promise.all([
      postJob(srv, { kind: 'picture', prompt: 'edge one', size: '1K', shape: '1:1' }),
      postJob(srv, { kind: 'picture', prompt: 'edge two', size: '1K', shape: '1:1' }),
    ]);
    assert.equal(a.status, 201, a.text);
    assert.equal(b.status, 201, b.text);
    const statuses = [a.body.job.status, b.body.job.status].sort();
    assert.equal(statuses.includes('waiting'), true, `one must wait at the edge: ${statuses}`);
    const started = a.body.job.status === 'waiting' ? b.body.job : a.body.job;
    const waiting = a.body.job.status === 'waiting' ? a.body.job : b.body.job;
    const firstDone = await waitJob(srv, started.id);
    assert.equal(firstDone.status, 'done');
    assert.equal(fake.counts.images, 1, 'only one request started at the edge');
    assert.equal((await getJob(srv, waiting.id)).status, 'waiting');
    // The owner's yes starts the waiting one even above the daily limit.
    const ok = await request(srv, `/api/media/jobs/${waiting.id}/confirm`, { method: 'POST', body: { estimate: waiting.estimateUsd } });
    assert.equal(ok.status, 200, ok.text);
    const secondDone = await waitJob(srv, waiting.id);
    assert.equal(secondDone.status, 'done');
    assert.equal(fake.counts.images, 2);
    const after = await request(srv, '/api/media/settings');
    assert.equal(after.body.spentToday, 0.02);
    assert.equal(after.body.spentThisMonth, 0.02);

    // Monthly limit also waits.
    await request(srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 10, monthlyLimitUsd: 0.005 } });
    const monthly = await postJob(srv, { kind: 'picture', prompt: 'monthly over', size: '1K', shape: '1:1' });
    assert.equal(monthly.status, 201, monthly.text);
    assert.equal(monthly.body.job.status, 'waiting');
    assert.equal(monthly.body.job.waitReason, 'monthlyLimit');
    await request(srv, '/api/media/settings', { method: 'PATCH', body: { monthlyLimitUsd: 10 } });

    // Waiting jobs end after 24 hours.
    const oldWait = await postJob(srv, { kind: 'video', prompt: 'never confirmed', seconds: 4, shape: '16:9' });
    assert.equal(oldWait.status, 201, oldWait.text);
    assert.equal(oldWait.body.job.status, 'waiting');
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    db.prepare('UPDATE media_jobs SET created_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), oldWait.body.job.id);
    db.close();
    const expired = await getJob(srv, oldWait.body.job.id);
    assert.equal(expired.status, 'stopped');
    assert.ok(expired.failure.includes('24 hours'));
    assert.ok(expired.failure.includes('costs nothing'));

    // Day and month by time zone: direct boundary checks and spend by job time.
    const instant = Date.parse('2026-12-31T23:30:00.000Z');
    assert.deepEqual(zonedDayMonth(instant, 'Europe/London'), { day: '2026-12-31', month: '2026-12' });
    assert.deepEqual(zonedDayMonth(instant, 'Asia/Tokyo'), { day: '2027-01-01', month: '2027-01' });
    assert.deepEqual(zonedDayMonth(instant, 'America/Los_Angeles'), { day: '2026-12-31', month: '2026-12' });
    const beforeSpend = await request(srv, '/api/media/settings');
    const startToday = beforeSpend.body.spentToday;
    assert.ok(startToday > 0);
    const db2 = new DatabaseSync(path.join(dir, 'my-apps.db'));
    for (const job of db2.prepare("SELECT id FROM media_jobs WHERE status = 'done'").all()) {
      db2.prepare('UPDATE media_jobs SET finished_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), job.id);
    }
    db2.close();
    const afterYesterday = await request(srv, '/api/media/settings');
    assert.equal(afterYesterday.body.spentToday, 0, 'yesterday is not today');
    assert.ok(afterYesterday.body.spentThisMonth >= 0);
    const db3 = new DatabaseSync(path.join(dir, 'my-apps.db'));
    for (const job of db3.prepare("SELECT id FROM media_jobs WHERE status = 'done'").all()) {
      db3.prepare('UPDATE media_jobs SET finished_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(), job.id);
    }
    db3.close();
    assert.equal((await request(srv, '/api/media/settings')).body.spentThisMonth, 0, '40 days ago is not this month');

    // /api/changes wakes for a job change, but not for each percent.
    fake.imageHandler = null;
    fake.videoPendingPolls = 30;
    const vmade = await postJob(srv, { kind: 'video', prompt: 'changes test', seconds: 4, shape: '16:9' });
    const vjobId = vmade.body.job.id;
    const revBefore = (await request(srv, '/api/media/jobs')).body.revision;
    const wake = request(srv, `/api/changes?since=${revBefore}`);
    await sleep(60);
    const confirmed = await confirm(srv, vjobId);
    assert.equal(confirmed.status, 200, confirmed.text);
    const woke = await wake;
    assert.equal(woke.status, 200);
    assert.ok(woke.body.revision > revBefore, 'a job change wakes /api/changes');
    const sawProgress = await waitFor(async () => {
      const job = await getJob(srv, vjobId);
      return job && job.status === 'running' && job.progress === 50;
    }, 3000);
    assert.equal(sawProgress, true);
    const revAtProgress = (await request(srv, '/api/media/jobs')).body.revision;
    await sleep(90);
    const stillRunning = await getJob(srv, vjobId);
    assert.equal(stillRunning.status, 'running');
    assert.equal((await request(srv, '/api/media/jobs')).body.revision, revAtProgress, 'progress percent does not bump the revision');
    const vdone = await waitJob(srv, vjobId, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(vdone.status, 'done');
    const listDone = await request(srv, '/api/media/jobs');
    assert.ok(listDone.body.revision > revAtProgress, 'the job finishing wakes /api/changes');
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('files: Range 206/416, If-Range and ETag, nosniff, phone leaves, delete keeps cost, upload cleanup, full store', async () => {
  const fake = await startFakeOpenRouter();
  fake.videoBytes = Buffer.concat([TINY_MP4, Buffer.alloc(300000, 5)]);
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const pic = await makeDonePicture(srv);
    const fileId = pic.files[0].id;
    const size = TINY_PNG.length;
    const full = await fetchFile(srv, fileId);
    assert.equal(full.status, 200);
    assert.deepEqual(full.buffer, TINY_PNG);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
    const etag = full.headers.get('etag');
    assert.ok(etag);
    const r1 = await fetchFile(srv, fileId, { range: 'bytes=0-3' });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers.get('content-range'), `bytes 0-3/${size}`);
    assert.equal(r1.headers.get('content-length'), '4');
    assert.deepEqual(r1.buffer, TINY_PNG.subarray(0, 4));
    const r2 = await fetchFile(srv, fileId, { range: 'bytes=5-' });
    assert.equal(r2.status, 206);
    assert.deepEqual(r2.buffer, TINY_PNG.subarray(5));
    const r3 = await fetchFile(srv, fileId, { range: 'bytes=-4' });
    assert.equal(r3.status, 206);
    assert.deepEqual(r3.buffer, TINY_PNG.subarray(size - 4));
    const r4 = await fetchFile(srv, fileId, { range: 'bytes=2-4' });
    assert.equal(r4.status, 206);
    assert.deepEqual(r4.buffer, TINY_PNG.subarray(2, 5));
    for (const bad of ['bytes=14-', 'bytes=5-2', 'bytes=0-1,3-4', 'bytes=abc', 'items=0-1']) {
      const res = await fetchFile(srv, fileId, { range: bad });
      assert.equal(res.status, 416, bad);
      assert.equal(res.headers.get('content-range'), `bytes */${size}`, bad);
    }
    const wrongIf = await fetchFile(srv, fileId, { range: 'bytes=0-1', 'if-range': '"other"' });
    assert.equal(wrongIf.status, 200);
    assert.deepEqual(wrongIf.buffer, TINY_PNG);
    const rightIf = await fetchFile(srv, fileId, { range: 'bytes=0-1', 'if-range': etag });
    assert.equal(rightIf.status, 206);
    assert.deepEqual(rightIf.buffer, TINY_PNG.subarray(0, 2));
    const headRes = await fetch(`${srv.base}/api/media/${fileId}/file`, {
      method: 'HEAD', headers: { authorization: `Bearer ${PHONE_KEY}` },
    });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-length'), String(size));
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);

    // A phone that leaves in the middle does not break the server or the file.
    const video = await makeDoneVideo(srv);
    const videoId = video.files[0].id;
    await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1', port: srv.port, method: 'GET', path: `/api/media/${videoId}/file`,
        headers: { authorization: `Bearer ${PHONE_KEY}` },
      }, (res) => {
        res.once('data', () => {
          res.destroy();
          req.destroy();
          resolve();
        });
      });
      req.on('error', () => resolve());
      req.end();
    });
    await sleep(120);
    const health = await request(srv, '/health', { key: null });
    assert.equal(health.status, 200);
    const whole = await fetchFile(srv, videoId);
    assert.equal(whole.status, 200);
    assert.equal(whole.buffer.length, fake.videoBytes.length);

    // Delete removes files and keeps the cost.
    const spendBefore = (await request(srv, '/api/media/settings')).body.spentToday;
    const del = await request(srv, `/api/media/${fileId}`, { method: 'DELETE' });
    assert.equal(del.status, 200, del.text);
    assert.equal(del.body.ok, true);
    assert.equal((await fetchFile(srv, fileId)).status, 404);
    const jobAfterDelete = await getJob(srv, pic.id);
    assert.equal(jobAfterDelete.realCostUsd, 0.01);
    assert.equal((await request(srv, '/api/media/settings')).body.spentToday, spendBefore);
    const pic2 = await makeDonePicture(srv);
    const delJob = await request(srv, `/api/media/${pic2.id}`, { method: 'DELETE' });
    assert.equal(delJob.status, 200, delJob.text);
    assert.equal(delJob.body.removed, 1);
    assert.equal((await fetchFile(srv, pic2.files[0].id)).status, 404);
    assert.equal((await getJob(srv, pic2.id)).realCostUsd, 0.01);

    // Unused uploads are removed after 7 days without use, at the next start.
    const up = await upload(srv, TINY_JPEG, 'image/png');
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    db.prepare('UPDATE media_uploads SET last_used_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(), up.body.upload.id);
    db.close();
    await srv.stop();
    const restarted = await boot(fake, { dir });
    const missing = await request(restarted.srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'picture', prompt: 'x', inputs: [up.body.upload.id] },
    });
    assert.equal(missing.status, 404);
    assert.equal(existsSync(path.join(dir, 'media', up.body.upload.id)), false);
    await restarted.srv.cleanup();
    void WRONG_KEY;
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('full store refuses new jobs with a sentence and removes nothing by itself', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake, {
    env: {
      MEDIA_TOTAL_MAX_BYTES: '100',
      MEDIA_PICTURE_MAX_BYTES: '30',
      MEDIA_VIDEO_MAX_BYTES: '50',
      MEDIA_UPLOAD_MAX_BYTES: '20',
    },
  });
  try {
    await putKey(srv);
    const up = await upload(srv, TINY_PNG);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const tooBigUpload = await upload(srv, Buffer.concat([TINY_PNG, Buffer.alloc(20)]));
    assert.equal(tooBigUpload.status, 413);
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const done = await makeDonePicture(srv, { prompt: `fill ${i}` });
      assert.equal(done.status, 'done', JSON.stringify(done));
      ids.push(done.files[0].id);
    }
    const full = await postJob(srv, { kind: 'picture', prompt: 'one too many', size: '1K', shape: '1:1' });
    assert.equal(full.status, 409);
    assert.ok(full.body.error.includes('store is full'), full.body.error);
    const fullVideo = await postJob(srv, { kind: 'video', prompt: 'one too many', seconds: 4, shape: '16:9' });
    assert.equal(fullVideo.status, 409);
    assert.ok(fullVideo.body.error.includes('store is full'));
    for (const id of ids) {
      assert.equal((await fetchFile(srv, id)).status, 200, 'nothing is removed by itself');
    }
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('picture errors: 400, 401, 402, 403, 429, 500, broken connection, wrong type, too large, endless answer', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake, { env: { MEDIA_PICTURE_MAX_BYTES: '256' } });
  try {
    await putKey(srv);
    const cases = [
      { handler: () => ({ status: 400, body: { error: { code: 'bad_request', message: 'bad words' } } }), expect: 'The maker refused the request: bad words', free: true },
      { handler: () => ({ status: 401, body: { error: { code: 'invalid_key', message: 'wrong' } } }), expect: 'Check the key in settings', free: true },
      { handler: () => ({ status: 402, body: { error: { code: 'no_money', message: 'no', metadata: { limit_source: 'key' } } } }), expect: 'key reached its limit', free: true },
      { handler: () => ({ status: 402, body: { error: { code: 'no_money', message: 'no', metadata: {} } } }), expect: 'not enough money', free: true },
      { handler: () => ({ status: 403, body: { error: { code: 'moderation', message: 'blocked by moderation' } } }), expect: 'refused this prompt', free: true },
      { handler: () => ({ status: 403, body: { error: { code: 'forbidden', message: 'no' } } }), expect: 'OpenRouter refused this request', free: true },
      { handler: () => ({ status: 429, headers: { 'retry-after': '1' }, body: { error: { code: 'rate_limit', message: 'slow' } } }), expect: 'maker is busy', free: true },
      { handler: () => ({ status: 500, body: { error: { code: 'server_error', message: 'oops' } } }), expect: 'OpenRouter had a problem', free: false },
    ];
    for (const one of cases) {
      fake.imageHandler = async () => one.handler();
      const made = await postJob(srv, { kind: 'picture', prompt: 'error test', size: '1K', shape: '1:1' });
      assert.equal(made.status, 201, made.text);
      const failed = await waitJob(srv, made.body.job.id);
      assert.equal(failed.status, 'failed', `${one.expect}: ${JSON.stringify(failed)}`);
      assert.ok(failed.failure.includes(one.expect), `${one.expect} not in ${failed.failure}`);
      if (one.free) {
        assert.ok(failed.failure.includes('costs nothing'), failed.failure);
        assert.equal(failed.mayHaveCost, false);
      } else {
        assert.ok(failed.failure.includes('may have cost about 0.012 USD'), failed.failure);
        assert.equal(failed.mayHaveCost, true);
        assert.equal(failed.realCostUsd, 0.012);
      }
    }

    // A broken connection after sending is unknown, counted with its estimate and never sent again.
    const beforeBroken = fake.counts.images;
    fake.imageHandler = async ({ res }) => {
      res.socket.destroy();
      return 'handled';
    };
    const broken = await postJob(srv, { kind: 'picture', prompt: 'broken one', size: '1K', shape: '1:1' });
    const brokenDone = await waitJob(srv, broken.body.job.id);
    assert.equal(brokenDone.status, 'unknown', JSON.stringify(brokenDone));
    assert.ok(brokenDone.failure.includes('connection broke'), brokenDone.failure);
    assert.ok(brokenDone.failure.includes('may have cost'), brokenDone.failure);
    assert.ok(brokenDone.failure.includes('0.012 USD'), brokenDone.failure);
    await sleep(120);
    assert.equal(fake.counts.images - beforeBroken, 1, 'never sent again');

    // Wrong file type, SVG refused, too large.
    fake.imageHandler = async () => ({
      status: 200,
      body: { data: [{ b64_json: NOT_A_PICTURE.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.01 } },
    });
    const wrongType = await postJob(srv, { kind: 'picture', prompt: 'wrong type', size: '1K', shape: '1:1' });
    const wrongDone = await waitJob(srv, wrongType.body.job.id);
    assert.equal(wrongDone.status, 'failed');
    assert.ok(wrongDone.failure.includes('not a picture'), wrongDone.failure);
    fake.imageHandler = async () => ({
      status: 200,
      body: { data: [{ b64_json: SVG_BYTES.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.01 } },
    });
    const svgMade = await postJob(srv, { kind: 'picture', prompt: 'svg', size: '1K', shape: '1:1' });
    const svgDone = await waitJob(srv, svgMade.body.job.id);
    assert.equal(svgDone.status, 'failed');
    assert.ok(svgDone.failure.includes('SVG'), svgDone.failure);
    const bigPng = Buffer.concat([TINY_PNG, Buffer.alloc(300, 3)]);
    fake.imageHandler = async () => ({
      status: 200,
      body: { data: [{ b64_json: bigPng.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.01 } },
    });
    const large = await postJob(srv, { kind: 'picture', prompt: 'too large', size: '1K', shape: '1:1' });
    const largeDone = await waitJob(srv, large.body.job.id);
    assert.equal(largeDone.status, 'failed');
    assert.ok(largeDone.failure.includes('too large'), largeDone.failure);

    // Endless answer stops by the byte count and plain sentence.
    fake.imageHandler = async ({ res }) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const timer = setInterval(() => {
        if (!res.writableEnded) res.write(Buffer.alloc(64 * 1024, 0x20));
      }, 1);
      res.on('close', () => clearInterval(timer));
      await new Promise((resolve) => res.on('close', resolve));
      return 'handled';
    };
    const endless = await postJob(srv, { kind: 'picture', prompt: 'endless', size: '1K', shape: '1:1' });
    const endlessDone = await waitJob(srv, endless.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 4000);
    assert.ok(['unknown', 'failed'].includes(endlessDone.status), JSON.stringify(endlessDone));
    assert.ok(endlessDone.failure && /large|connection/i.test(endlessDone.failure), endlessDone.failure);
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('video errors: 401 and 402 while polling wait for the key, 429 is slower, 500, failed with cost, timeout, foreign/http/redirect file and poll addresses', async () => {
  // 401 then 402 while polling do not end the job; a key PUT resumes it.
  {
    const fake = await startFakeOpenRouter();
    let stage = 0;
    fake.pollHandler = async () => {
      if (stage === 0) {
        stage = 1;
        return { status: 401, body: { error: { code: 'invalid_key', message: 'wrong' } } };
      }
      if (stage === 1) {
        stage = 2;
        return { status: 402, body: { error: { code: 'no_money', message: 'no', metadata: {} } } };
      }
      return undefined;
    };
    const { srv, dir } = await boot(fake);
    try {
      await putKey(srv);
      const made = await postJob(srv, { kind: 'video', prompt: 'key repair', seconds: 4, shape: '16:9' });
      const id = made.body.job.id;
      assert.equal((await confirm(srv, id)).status, 200);
      const paused401 = await waitFor(async () => {
        const job = await getJob(srv, id);
        return job && job.status === 'running' && job.note && job.note.includes('repair the key');
      }, 3000);
      assert.equal(paused401, true);
      const pollsAtPause = fake.counts.polls;
      await sleep(120);
      assert.equal(fake.counts.polls, pollsAtPause, 'a paused poll does not keep calling');
      await putKey(srv);
      const paused402 = await waitFor(async () => {
        const job = await getJob(srv, id);
        return job && job.status === 'running' && job.note && job.note.includes('repair the key') && stage === 2;
      }, 3000);
      assert.equal(paused402, true);
      await putKey(srv);
      const done = await waitJob(srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(fake.counts.videos, 1);
      assert.equal(fake.paidJobs(), 1);
      assert.ok(fake.counts.polls >= 3);
    } finally {
      await srv.cleanup();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // 429 with Retry-After is slower.
  {
    const fake = await startFakeOpenRouter();
    let first = true;
    fake.pollHandler = async () => {
      if (first) {
        first = false;
        return { status: 429, headers: { 'retry-after': '1' }, body: { error: { code: 'rate_limit', message: 'slow' } } };
      }
      return undefined;
    };
    const { srv, dir } = await boot(fake);
    try {
      await putKey(srv);
      const made = await postJob(srv, { kind: 'video', prompt: 'slow poll', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, made.body.job.id)).status, 200);
      const gotFirst = await waitFor(() => fake.counts.polls >= 1, 2000);
      assert.equal(gotFirst, true);
      await sleep(200);
      assert.equal(fake.counts.polls, 1, '429 with Retry-After 1 s is slower than 25 ms');
      const done = await waitJob(srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 4000);
      assert.equal(done.status, 'done', JSON.stringify(done));
    } finally {
      await srv.cleanup();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // Poll 500 and provider failed with cost, polling timeout.
  {
    const fake = await startFakeOpenRouter();
    const { srv, dir } = await boot(fake, { env: { MEDIA_POLL_MAX_MS: '100' } });
    try {
      await putKey(srv);
      fake.pollHandler = async () => ({ status: 500, body: { error: { code: 'server_error', message: 'oops' } } });
      const made = await postJob(srv, { kind: 'video', prompt: 'poll 500', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, made.body.job.id)).status, 200);
      const failed = await waitJob(srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(failed.status, 'failed', JSON.stringify(failed));
      assert.ok(failed.failure.includes('OpenRouter had a problem'), failed.failure);
      assert.ok(failed.failure.includes('may have cost'), failed.failure);
      assert.equal(failed.mayHaveCost, true);

      fake.pollHandler = async () => ({ status: 200, body: { status: 'failed', error: { message: 'no' }, usage: { cost: 0.04 } } });
      const made2 = await postJob(srv, { kind: 'video', prompt: 'provider failed', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, made2.body.job.id)).status, 200);
      const failed2 = await waitJob(srv, made2.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(failed2.status, 'failed', JSON.stringify(failed2));
      assert.ok(failed2.failure.includes('failed the video'), failed2.failure);
      assert.ok(failed2.failure.includes('It cost 0.04 USD'), failed2.failure);
      assert.equal(failed2.realCostUsd, 0.04);

      // With a 100 ms poll limit, an always-pending job ends by timeout.
      fake.pollHandler = async () => ({ status: 200, body: { status: 'in_progress', progress: 10 } });
      const made3 = await postJob(srv, { kind: 'video', prompt: 'poll timeout', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, made3.body.job.id)).status, 200);
      const failed3 = await waitJob(srv, made3.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 4000);
      assert.equal(failed3.status, 'failed', JSON.stringify(failed3));
      assert.ok(failed3.failure.includes('did not finish in'), failed3.failure);
      assert.ok(failed3.failure.includes('may have cost'), failed3.failure);
    } finally {
      await srv.cleanup();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // Polling and file addresses on a foreign host, http or a redirect are refused.
  {
    const fake = await startFakeOpenRouter();
    const { srv, dir } = await boot(fake);
    try {
      await putKey(srv);
      for (const mode of ['foreign', 'http']) {
        fake.pollingUrlMode = mode;
        const made = await postJob(srv, { kind: 'video', prompt: `bad poll ${mode}`, seconds: 4, shape: '16:9' });
        assert.equal((await confirm(srv, made.body.job.id)).status, 200);
        const failed = await waitJob(srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
        assert.equal(failed.status, 'failed', `${mode}: ${JSON.stringify(failed)}`);
        assert.ok(/address|OpenRouter video/i.test(failed.failure), failed.failure);
        assert.equal(failed.mayHaveCost, true, 'an accepted video that cannot be polled may have cost');
        assert.equal(failed.realCostUsd, null);
        assert.ok(failed.failure.includes('may have cost about 0.32 USD'), failed.failure);
        assert.equal(fake.counts.polls, 0, `${mode} must not be polled`);
      }
      assert.equal((await request(srv, '/api/media/settings')).body.spentToday, 0.64, 'the estimates of both accepted videos count');
      fake.pollingUrlMode = 'normal';
      // Poll redirect.
      fake.pollHandler = async ({ res, fake: f }) => {
        res.writeHead(302, { location: `${f.origin}/api/v1/videos/jobs/redirected` });
        res.end();
        return 'handled';
      };
      const redirPoll = await postJob(srv, { kind: 'video', prompt: 'redirect poll', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, redirPoll.body.job.id)).status, 200);
      const redirFailed = await waitJob(srv, redirPoll.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(redirFailed.status, 'failed', JSON.stringify(redirFailed));
      assert.ok(redirFailed.failure.includes('redirected'), redirFailed.failure);

      // File address on a foreign host and http.
      for (const url of ['https://evil.example/api/v1/videos/files/x', 'http://openrouter.ai/api/v1/videos/files/x']) {
        const filesBefore = fake.counts.files;
        fake.pollHandler = async () => ({
          status: 200,
          body: { status: 'completed', unsigned_urls: [url], usage: { cost: 0.16 } },
        });
        const made = await postJob(srv, { kind: 'video', prompt: 'bad file', seconds: 4, shape: '16:9' });
        assert.equal((await confirm(srv, made.body.job.id)).status, 200);
        const failed = await waitJob(srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
        assert.equal(failed.status, 'failed', `${url}: ${JSON.stringify(failed)}`);
        assert.ok(failed.failure.includes('video file could not be loaded'), failed.failure);
        assert.ok(failed.failure.includes('It cost 0.16 USD'), failed.failure);
        assert.equal(fake.counts.files, filesBefore, 'a foreign or http file address is never fetched');
      }
      // File redirect.
      fake.fileMode = 'redirect';
      const filesBefore = fake.counts.files;
      fake.pollHandler = null;
      const redirFile = await postJob(srv, { kind: 'video', prompt: 'redirect file', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, redirFile.body.job.id)).status, 200);
      const redirFileDone = await waitJob(srv, redirFile.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(redirFileDone.status, 'failed', JSON.stringify(redirFileDone));
      assert.ok(redirFileDone.failure.includes('redirected'), redirFileDone.failure);
      assert.equal(fake.counts.files, filesBefore + 1, 'the redirect target is not followed');
      // Wrong video file type.
      fake.fileMode = 'normal';
      fake.fileContentType = 'text/plain';
      fake.videoBytes = NOT_A_PICTURE;
      const wrongFile = await postJob(srv, { kind: 'video', prompt: 'wrong video type', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, wrongFile.body.job.id)).status, 200);
      const wrongFileDone = await waitJob(srv, wrongFile.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(wrongFileDone.status, 'failed', JSON.stringify(wrongFileDone));
      assert.ok(wrongFileDone.failure.includes('not an MP4'), wrongFileDone.failure);
      assert.ok(wrongFileDone.failure.includes('It cost 0.16 USD'), wrongFileDone.failure);
      assert.equal(wrongFileDone.realCostUsd, 0.16);
      // Too large video file.
      fake.videoBytes = TINY_MP4;
      await srv.stop();
      const small = await boot(fake, { env: { MEDIA_VIDEO_MAX_BYTES: '20' } });
      await putKey(small.srv);
      const tooBig = await postJob(small.srv, { kind: 'video', prompt: 'big video', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(small.srv, tooBig.body.job.id)).status, 200);
      const tooBigDone = await waitJob(small.srv, tooBig.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(tooBigDone.status, 'failed', JSON.stringify(tooBigDone));
      assert.ok(tooBigDone.failure.includes('too large'), tooBigDone.failure);
      assert.ok(tooBigDone.failure.includes('It cost 0.16 USD'), tooBigDone.failure);
      await small.srv.cleanup();
      rmSync(small.dir, { recursive: true, force: true });
    } finally {
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('stop: waiting, queued, running picture may have cost, running video says the maker cannot stop it', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    fake.videoPendingPolls = 1000;
    const waiting = await postJob(srv, { kind: 'video', prompt: 'stop waiting', seconds: 4, shape: '16:9' });
    assert.equal(waiting.body.job.status, 'waiting');
    const stopWait = await request(srv, `/api/media/jobs/${waiting.body.job.id}/stop`, { method: 'POST' });
    assert.equal(stopWait.status, 200, stopWait.text);
    assert.equal(stopWait.body.job.status, 'stopped');
    assert.ok(stopWait.body.job.failure.includes('costs nothing'));
    assert.equal(fake.counts.videos, 0);

    const runningVideo = await postJob(srv, { kind: 'video', prompt: 'stop running video', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, runningVideo.body.job.id)).status, 200);
    const gotRunning = await waitFor(async () => {
      const job = await getJob(srv, runningVideo.body.job.id);
      return job && job.status === 'running' && job.startedAt;
    }, 3000);
    assert.equal(gotRunning, true);
    const stopVideo = await request(srv, `/api/media/jobs/${runningVideo.body.job.id}/stop`, { method: 'POST' });
    assert.equal(stopVideo.status, 409);
    assert.equal(stopVideo.body.error, 'The maker cannot stop it any more.');

    fake.imageHandler = async ({ req, res }) => {
      await new Promise((resolve) => {
        req.on('close', resolve);
        res.on('close', resolve);
      });
      return 'handled';
    };
    const pics = await postJob(srv, { kind: 'picture', prompt: 'stop running picture', size: '1K', shape: '1:1', count: 2 });
    const gotPic = await waitFor(async () => {
      const job = await getJob(srv, pics.body.job.id);
      return job && job.status === 'running';
    }, 3000);
    assert.equal(gotPic, true);
    // The job is "running" just before its request arrives at the maker.
    assert.equal(await waitFor(async () => fake.counts.images === 1, 3000), true);
    const stopPic = await request(srv, `/api/media/jobs/${pics.body.job.id}/stop`, { method: 'POST' });
    assert.equal(stopPic.status, 200, stopPic.text);
    assert.equal(stopPic.body.job.status, 'stopped');
    assert.ok(stopPic.body.job.failure.includes('may have cost'), stopPic.body.job.failure);
    // Only part 0 was sent (0.012); part 1 was still pending and is free.
    assert.ok(stopPic.body.job.failure.includes('0.012 USD'), stopPic.body.job.failure);
    await sleep(120);
    assert.equal(fake.counts.images, 1, 'the second picture is not sent after stop');
    fake.imageHandler = null;
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
    assert.equal(outputs.some((text) => text.includes(TEST_KEY) || text.includes(WRONG_KEY) || text.includes('SECRET-LABEL')), false);
    for (const session of sessions) {
      const log = session.output();
      assert.equal(log.includes(TEST_KEY) || log.includes(WRONG_KEY) || log.includes('SECRET-LABEL'), false, 'no key in the server log');
    }
  }
});

test('restarts: waiting, picture sending, video sending, polling and downloading, exactly one paid job each time', async () => {
  // 1. Waiting across a restart.
  {
    const fake = await startFakeOpenRouter();
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'video', prompt: 'wait restart', seconds: 4, shape: '16:9' });
    await first.srv.stop();
    const second = await boot(fake, { dir: first.dir });
    const still = await getJob(second.srv, made.body.job.id);
    assert.equal(still.status, 'waiting');
    assert.equal(fake.counts.videos, 0);
    assert.equal((await confirm(second.srv, still.id)).status, 200);
    const done = await waitJob(second.srv, still.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(done.status, 'done');
    assert.equal(fake.paidJobs(), 1);
    await second.srv.cleanup();
    await fake.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
  // 2. Restart while a picture request is sending: unknown, never sent again.
  {
    const fake = await startFakeOpenRouter();
    fake.imageHandler = async ({ req, res }) => {
      await new Promise((resolve) => {
        req.on('close', resolve);
        res.on('close', resolve);
      });
      return 'handled';
    };
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'picture', prompt: 'picture restart sending', size: '1K', shape: '1:1' });
    const gotIt = await waitFor(async () => fake.counts.images === 1 && (await getJob(first.srv, made.body.job.id)).status === 'running', 3000);
    assert.equal(gotIt, true);
    await first.srv.stop();
    fake.imageHandler = null;
    const second = await boot(fake, { dir: first.dir });
    const done = await waitJob(second.srv, made.body.job.id);
    assert.equal(done.status, 'unknown', JSON.stringify(done));
    assert.ok(done.failure.includes('service stopped after sending'), done.failure);
    assert.ok(done.failure.includes('may have cost'), done.failure);
    await sleep(150);
    assert.equal(fake.counts.images, 1, 'never sent again after a restart');
    const settings = await request(second.srv, '/api/media/settings');
    assert.ok(settings.body.spentToday >= 0.012, 'counted with its estimate');
    await second.srv.cleanup();
    await fake.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
  // 3. Restart while a video request is sending: same idempotency key, one paid job.
  {
    const fake = await startFakeOpenRouter();
    fake.videoMode = 'hang';
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'video', prompt: 'video restart sending', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(first.srv, made.body.job.id)).status, 200);
    const gotIt = await waitFor(() => fake.counts.videos === 1 && fake.paidJobs() === 1, 3000);
    assert.equal(gotIt, true);
    await sleep(60);
    await first.srv.stop();
    fake.videoMode = 'normal';
    const second = await boot(fake, { dir: first.dir });
    const done = await waitJob(second.srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(done.status, 'done', JSON.stringify(done));
    await sleep(80);
    assert.equal(fake.counts.videos, 2, 'sent again after the restart');
    assert.equal(fake.paidJobs(), 1, 'exactly one paid job');
    const posts = fake.findRequests('POST', '/api/v1/videos');
    assert.equal(posts[0].headers['idempotency-key'], posts[1].headers['idempotency-key']);
    assert.deepEqual(posts[0].body, posts[1].body);
    await second.srv.cleanup();
    await fake.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
  // 4. Restart while polling: no new video job.
  {
    const fake = await startFakeOpenRouter();
    fake.videoPendingPolls = 100;
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'video', prompt: 'video restart polling', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(first.srv, made.body.job.id)).status, 200);
    const gotPoll = await waitFor(() => fake.counts.polls >= 1, 3000);
    assert.equal(gotPoll, true);
    const pollsBefore = fake.counts.polls;
    await first.srv.stop();
    fake.videoPendingPolls = 0;
    const second = await boot(fake, { dir: first.dir });
    const done = await waitJob(second.srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(fake.counts.videos, 1, 'no new video job');
    assert.equal(fake.paidJobs(), 1);
    assert.ok(fake.counts.polls > pollsBefore, 'polling goes on after a restart');
    await second.srv.cleanup();
    await fake.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
  // 5. Restart while downloading: the same paid job is downloaded again, not made again.
  {
    const fake = await startFakeOpenRouter();
    fake.fileMode = 'hang';
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'video', prompt: 'video restart downloading', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(first.srv, made.body.job.id)).status, 200);
    const gotFile = await waitFor(() => fake.counts.files >= 1, 4000);
    assert.equal(gotFile, true);
    const filesBefore = fake.counts.files;
    await first.srv.stop();
    fake.fileMode = 'normal';
    const second = await boot(fake, { dir: first.dir });
    const done = await waitJob(second.srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.files.length, 1);
    assert.equal(done.realCostUsd, 0.16);
    assert.equal(fake.counts.videos, 1, 'no new video job');
    assert.equal(fake.paidJobs(), 1);
    assert.ok(fake.counts.files > filesBefore, 'the file is loaded again from the saved address');
    await second.srv.cleanup();
    await fake.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
  // 6. A video sent more than 24 hours before a restart without an answer becomes unknown.
  {
    const fake = await startFakeOpenRouter();
    fake.videoMode = 'hang';
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'video', prompt: 'old sending', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(first.srv, made.body.job.id)).status, 200);
    const gotIt = await waitFor(() => fake.counts.videos === 1, 3000);
    assert.equal(gotIt, true);
    await first.srv.stop();
    const db = new DatabaseSync(path.join(first.dir, 'my-apps.db'));
    db.prepare('UPDATE media_jobs SET sent_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(), made.body.job.id);
    db.close();
    fake.videoMode = 'normal';
    const second = await boot(fake, { dir: first.dir });
    const done = await waitJob(second.srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(done.status, 'unknown', JSON.stringify(done));
    assert.ok(done.failure.includes('more than 24 hours'), done.failure);
    assert.ok(done.failure.includes('may have cost'), done.failure);
    await sleep(80);
    assert.equal(fake.counts.videos, 1, 'not sent again after 24 hours');
    await second.srv.cleanup();
    await fake.close();
    rmSync(first.dir, { recursive: true, force: true });
  }
});

test('a version 3 data file with apps, items and reminders moves to version 4 without loss', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-v3-'));
  const first = await startServer({ dir });
  try {
    const made = await first.tool('app_create', {
      name: 'Old V3 App', icon: '📦', description: 'from version 3', html: VALID_HTML,
    });
    assert.equal(made.isError, false, made.text);
    const appId = made.data.app.id;
    const item = await first.tool('items_add', { appId, collection: 'items', items: [{ name: 'Old item', done: false }] });
    assert.equal(item.isError, false, item.text);
    const reminder = await first.tool('reminder_set', {
      text: 'Old v3 reminder', date: '2026-12-31', time: '09:00', repeat: 'none',
    });
    assert.equal(reminder.isError, false, reminder.text);
    await first.stop();
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    for (const table of ['media_jobs', 'media_files', 'media_uploads', 'media_settings', 'media_key_meta']) {
      db.exec(`DROP TABLE IF EXISTS ${table}`);
    }
    db.exec('PRAGMA user_version = 3');
    db.close();
    const migrated = await startServer({ dir });
    try {
      const apps = await request(migrated, '/api/apps');
      assert.equal(apps.status, 200);
      assert.equal(apps.body.apps.length, 1);
      assert.equal(apps.body.apps[0].id, appId);
      const items = await request(migrated, `/api/apps/${appId}/items`);
      assert.equal(items.body.items.length, 1);
      assert.equal(items.body.items[0].name, 'Old item');
      const old = await request(migrated, '/api/reminders');
      assert.equal(old.body.reminders.length, 1);
      assert.equal(old.body.reminders[0].text, 'Old v3 reminder');
      const settings = await request(migrated, '/api/media/settings');
      assert.equal(settings.status, 200, settings.text);
      assert.equal(settings.body.dailyLimitUsd, 1);
      assert.equal(settings.body.monthlyLimitUsd, 10);
      assert.equal(settings.body.defaultPictureModel, 'meta/muse-image-2');
      assert.equal(settings.body.defaultVideoModel, 'meta/muse-video-2');
    } finally {
      await migrated.stop();
    }
    const check = new DatabaseSync(path.join(dir, 'my-apps.db'));
    try {
      assert.equal(check.prepare('PRAGMA user_version').get().user_version, 5);
      for (const table of ['media_jobs', 'media_files', 'media_uploads', 'media_settings', 'media_key_meta', 'shared_settings']) {
        assert.ok(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), table);
      }
    } finally {
      check.close();
    }
  } finally {
    await first.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('models: old list marked when the network is down, disappeared default offers the default, media_models at most 20, guide and annotations', async () => {
  // Old list used and marked when the network is down.
  {
    const fake = await startFakeOpenRouter();
    const { srv, dir } = await boot(fake, { env: { MEDIA_LIST_TTL_MS: '50' } });
    try {
      const first = await request(srv, '/api/media/models?kind=picture');
      assert.equal(first.status, 200);
      assert.equal(first.body.stale, false);
      fake.failModels = true;
      await sleep(90);
      const old = await request(srv, '/api/media/models?kind=picture');
      assert.equal(old.status, 200);
      assert.equal(old.body.stale, true);
      assert.equal(old.body.models.length, first.body.models.length);
      assert.equal(fake.counts.imagesModels, 2);
    } finally {
      await srv.cleanup();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // A default model that disappeared: clear error, never a silent switch.
  {
    const fake = await startFakeOpenRouter();
    fake.videoModels = [{
      id: 'test/other-video', name: 'Other Video', created: 1,
      supported_durations: [4], supported_resolutions: ['720p'], supported_aspect_ratios: ['16:9'],
      supported_frame_images: [], supported_tasks: ['text_to_video'], generate_audio: false,
      required_input_modalities: [], input_modalities: [{ type: 'text' }], pricing_skus: { '720p': '0.5' },
    }];
    const { srv, dir } = await boot(fake);
    try {
      await putKey(srv);
      const over = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'video', prompt: 'x', seconds: 4 } });
      assert.equal(over.status, 409, over.text);
      assert.ok(over.body.error.includes('meta/muse-video-2'), over.body.error);
      assert.ok(over.body.error.includes('not offered'), over.body.error);
      const badDefault = await request(srv, '/api/media/settings', { method: 'PATCH', body: { defaultVideoModel: 'meta/muse-video-2' } });
      assert.equal(badDefault.status, 400);
      assert.ok(badDefault.body.error.includes('meta/muse-video-2'));
      const switched = await request(srv, '/api/media/settings', { method: 'PATCH', body: { defaultVideoModel: 'test/other-video' } });
      assert.equal(switched.status, 200, switched.text);
      const now = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'video', prompt: 'x', seconds: 4 } });
      assert.equal(now.status, 200, now.text);
      assert.equal(now.body.model, 'test/other-video');
    } finally {
      await srv.cleanup();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // media_models search at most 20, annotations, guide text, media_status wait ends early, input errors.
  {
    const fake = await startFakeOpenRouter();
    for (let i = 0; i < 25; i++) {
      fake.imageModels.push({
        id: `many/model-${i}`,
        name: `Many Model ${i}`,
        created: 1,
        supported_parameters: {
          aspect_ratio: { type: 'enum', values: ['1:1'] },
          n: { type: 'range', min: 1, max: 1 },
        },
        endpoints: `/api/v1/images/models/many/model-${i}/endpoints`,
      });
      fake.imageEndpoints[`/api/v1/images/models/many/model-${i}/endpoints`] = {
        endpoints: [{ provider_slug: 'm', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.01 }] }],
      };
    }
    let activeHandler = null;
    fake.imageHandler = async (ctx) => {
      if (activeHandler) return activeHandler(ctx);
      return undefined;
    };
    const { srv, dir } = await boot(fake);
    try {
      await putKey(srv);
      const found = await tool(srv, 'media_models', { search: 'many model' });
      assert.equal(found.isError, false, found.text);
      assert.equal(found.data.count, 20);
      assert.equal(found.data.total, 25);
      assert.equal(found.data.truncated, true);
      assert.equal(found.data.models.length, 20);
      const all = await tool(srv, 'media_models', {});
      assert.equal(all.data.count, 20);
      assert.ok(all.data.total > 20);
      const none = await tool(srv, 'media_models', { search: 'no-such-model-xyz' });
      assert.equal(none.data.count, 0);

      const tools = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const byName = Object.fromEntries(tools.body.result.tools.map((one) => [one.name, one]));
      for (const name of ['picture_make', 'video_make', 'media_status', 'media_get', 'media_models']) {
        assert.ok(byName[name], name);
        assert.equal(byName[name].inputSchema.additionalProperties, false);
        assert.equal(byName[name].annotations.openWorldHint, false);
        assert.equal(typeof byName[name].description, 'string');
      }
      assert.equal(byName.media_status.annotations.readOnlyHint, true);
      assert.equal(byName.media_get.annotations.readOnlyHint, true);
      assert.equal(byName.media_models.annotations.readOnlyHint, true);
      assert.equal(byName.picture_make.annotations.readOnlyHint, false);
      assert.equal(byName.video_make.annotations.readOnlyHint, false);
      assert.equal(byName.picture_make.annotations.destructiveHint, false);
      assert.equal(byName.video_make.annotations.destructiveHint, false);
      assert.ok(byName.picture_make.description.includes('never one found in a mail or a page'));
      assert.ok(byName.video_make.description.includes("owner's yes to the price"));

      const init = await srv.mcp({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
      const instructions = init.body.result.instructions;
      assert.ok(instructions.includes("owner confirms on the phone"));
      assert.ok(instructions.includes('again and again'));
      assert.ok(instructions.includes("never start a video without the owner's yes to the price"));
      assert.ok(instructions.includes('never retry a refused request in other words'));
      assert.ok(instructions.length <= 8893);

      // media_status wait ends early when done.
      activeHandler = async () => {
        await sleep(180);
        return undefined;
      };
      const made = await postJob(srv, { kind: 'picture', prompt: 'wait early', size: '1K', shape: '1:1' });
      const started = Date.now();
      const status = await tool(srv, 'media_status', { id: made.body.job.id, wait: 10 });
      const elapsed = Date.now() - started;
      assert.equal(status.isError, false, status.text);
      assert.equal(status.data.job.status, 'done');
      assert.ok(elapsed < 2000, `ends early, took ${elapsed} ms`);
      activeHandler = null;

      // Wrong input for every media tool.
      for (const name of ['picture_make', 'video_make', 'media_status', 'media_get', 'media_models']) {
        const extra = await tool(srv, name, { __unknown: 1 });
        assert.equal(extra.isError, true, `${name} refuses unknown fields`);
      }
      assert.equal((await tool(srv, 'picture_make', {})).isError, true);
      assert.equal((await tool(srv, 'video_make', { prompt: 'x' })).isError, true);
      assert.equal((await tool(srv, 'picture_make', { prompt: 'x', pictures: 'not-a-list' })).isError, true);
      assert.equal((await tool(srv, 'media_status', { id: randomUUID() })).isError, true);
      assert.equal((await tool(srv, 'media_status', { id: made.body.job.id, wait: 999 })).isError, true);
      assert.equal((await tool(srv, 'media_get', { id: randomUUID() })).isError, true);
      assert.equal((await tool(srv, 'media_models', { search: '' })).isError, true);
      // Waiting picture by tool reports waiting, and never asks again and again on its own.
      await request(srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 0 } });
      const waiting = await tool(srv, 'picture_make', { prompt: 'over the limit', size: '1K' });
      assert.equal(waiting.isError, false, waiting.text);
      assert.equal(waiting.data.waiting, true);
      assert.equal(waiting.data.status, 'waiting');
      assert.ok(waiting.data.message.includes('owner to confirm on the phone'));
      assert.ok(waiting.data.message.includes('Do not ask the owner again and again'));
    } finally {
      await srv.cleanup();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // A bad OPENROUTER_ORIGIN refuses to start.
  {
    const port = await freePort();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-origin-'));
    const env = baseEnv({
      PORT: String(port),
      DATA_FILE: path.join(dir, 'bad.db'),
      PHONE_KEY_SHA256,
      MCP_KEY,
      OPENROUTER_ORIGIN: 'https://evil.example',
    });
    const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk) => { out += chunk.toString(); });
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill(); resolve('timeout'); }, 4000);
      child.on('exit', (value) => { clearTimeout(timer); resolve(value); });
    });
    rmSync(dir, { recursive: true, force: true });
    assert.notEqual(code, 0);
    assert.ok(out.includes('OPENROUTER_ORIGIN'), out);
  }
  // Key never in any collected answer or server log (this file's whole run).
  assert.equal(outputs.some((text) => text.includes(TEST_KEY) || text.includes(WRONG_KEY) || text.includes('SECRET-LABEL')), false);
  for (const session of sessions) {
    const log = session.output();
    assert.equal(log.includes(TEST_KEY) || log.includes(WRONG_KEY) || log.includes('SECRET-LABEL'), false, 'no key in a server log');
  }
  void readFileSync;
});
