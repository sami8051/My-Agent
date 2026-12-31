import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  startFakeOpenRouter, TEST_KEY, TINY_PNG,
} from './openrouter-fake.mjs';
import { startServer, PHONE_KEY } from './helpers.mjs';
import { MediaService } from '../src/media.mjs';
import { Store } from '../src/store.mjs';
import { LIMITS } from '../src/openrouter.mjs';
import { detectMediaType, detectMediaTypeFromFile } from '../src/media-files.mjs';

const outputs = [];
const sessions = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot(fake, { dir, env = {} } = {}) {
  const useDir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fixes6-'));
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

function addImageModel(fake, id, pricing, extra = {}) {
  fake.imageModels.push({
    id,
    name: id,
    created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
    supported_parameters: {
      resolution: { type: 'enum', values: ['1K', '2K'] },
      aspect_ratio: { type: 'enum', values: ['1:1'] },
      n: { type: 'range', min: 1, max: 2 },
      input_references: { type: 'range', min: 1, max: 2 },
      ...(extra.supported_parameters ?? {}),
    },
    endpoints: `/api/v1/images/models/${id}/endpoints`,
  });
  fake.imageEndpoints[`/api/v1/images/models/${id}/endpoints`] = {
    endpoints: [{ provider_slug: 'test', pricing }],
  };
}

function addVideoModel(fake, id, extra = {}) {
  fake.videoModels.push({
    id,
    name: id,
    created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
    supported_durations: [4],
    supported_resolutions: ['720p'],
    supported_aspect_ratios: ['16:9'],
    supported_frame_images: [],
    supported_tasks: ['text_to_video'],
    generate_audio: false,
    required_input_modalities: [],
    input_modalities: [{ type: 'text' }],
    pricing_skus: { '720p': '0.08' },
    ...extra,
  });
}

test('C1: deleted input picture on video start fails cleanly and the service stays up', async () => {
  const fake = await startFakeOpenRouter();
  const first = await boot(fake);
  await putKey(first.srv);
  const picture = await makeDonePicture(first.srv);
  const fileId = picture.files[0].id;
  const made = await postJob(first.srv, {
    kind: 'video', prompt: 'use my picture', seconds: 4, shape: '16:9', inputs: [fileId],
  });
  assert.equal(made.status, 201, made.text);
  const videoId = made.body.job.id;
  assert.equal(made.body.job.status, 'waiting');
  const removed = await request(first.srv, `/api/media/${fileId}`, { method: 'DELETE' });
  assert.equal(removed.status, 200, removed.text);
  await first.srv.stop();
  // Confirm the job in the database (no request has been sent yet), then restart with the input gone.
  const db = new DatabaseSync(path.join(first.dir, 'my-apps.db'));
  db.prepare("UPDATE media_jobs SET status = 'queued', confirmed_at = ? WHERE id = ?").run(new Date().toISOString(), videoId);
  db.close();
  const second = await boot(fake, { dir: first.dir });
  try {
    const failed = await waitJob(second.srv, videoId, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(failed.status, 'failed', JSON.stringify(failed));
    assert.ok(failed.failure.includes('An input picture could not be read'), failed.failure);
    assert.ok(failed.failure.includes('It costs nothing'), failed.failure);
    assert.equal(failed.mayHaveCost, false);
    assert.equal(fake.counts.videos, 0);
    const health = await request(second.srv, '/health', { key: null });
    assert.equal(health.status, 200, 'the service is still up after the failed video');
    const after = await request(second.srv, '/api/media/settings');
    assert.equal(after.status, 200);
  } finally {
    await second.srv.cleanup();
    await fake.close();
    fs.rmSync(first.dir, { recursive: true, force: true });
  }
});

test('C2: every text from outside is cleaned: key, key-like tokens, control chars, at most 200 chars', async () => {
  outputs.length = 0;
  sessions.length = 0;
  const fake = await startFakeOpenRouter();
  const meta = fake.imageModels.find((one) => one.id === 'meta/muse-image-2');
  meta.name = `Muse ${TEST_KEY}\u0000\u001f${'x'.repeat(300)}`;
  meta.supported_parameters.resolution.values.push('sk-or-choice-LEAK-12345\u0002');
  fake.imageModels.push({
    id: `test/${TEST_KEY}\u0003id`,
    name: 'Leak model',
    created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
    supported_parameters: { resolution: { type: 'enum', values: ['1K'] } },
  });
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    // Model name, id and choices are copied into an answer.
    const models = await request(srv, '/api/media/models?kind=picture');
    const cleaned = models.body.models.find((one) => one.id === 'meta/muse-image-2');
    assert.ok(cleaned.name.includes('[key]'), cleaned.name);
    assert.ok(!cleaned.name.includes(TEST_KEY));
    assert.ok(!/[\u0000-\u001f\u007f]/.test(cleaned.name));
    assert.ok(Array.from(cleaned.name).length <= 200);
    assert.ok(cleaned.choices.resolutions.includes('[key]'), JSON.stringify(cleaned.choices));
    const modelText = JSON.stringify(models.body);
    assert.equal(modelText.includes(TEST_KEY) || modelText.includes('sk-or-choice-LEAK') || /[\u0000-\u001f\u007f]/.test(modelText), false, modelText);
    const leakedModel = models.body.models.find((one) => one.id.includes('[key]'));
    assert.ok(leakedModel, modelText);
    // A choice error names the offered values and keeps the key-like token cleaned.
    const choiceError = await request(srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'picture', prompt: 'choice leak', size: 'nope' },
    });
    assert.equal(choiceError.status, 400, choiceError.text);
    assert.ok(choiceError.body.error.includes('[key]'), choiceError.body.error);
    assert.equal(choiceError.body.error.includes(TEST_KEY) || choiceError.body.error.includes('sk-or-choice-LEAK') || /[\u0000-\u001f\u007f]/.test(choiceError.body.error), false, choiceError.body.error);

    // Refusal text.
    fake.imageHandler = async () => ({
      status: 400,
      body: { error: { code: 'bad_request', message: `refused ${TEST_KEY}\u0007 and sk-or-other-SECRET-xyz` } },
    });
    const refused = await postJob(srv, { kind: 'picture', prompt: 'refusal leak', size: '1K', shape: '1:1' });
    const refusedJob = await waitJob(srv, refused.body.job.id);
    assert.equal(refusedJob.status, 'failed', JSON.stringify(refusedJob));
    assert.ok(refusedJob.failure.includes('[key]'), refusedJob.failure);
    assert.ok(!refusedJob.failure.includes(TEST_KEY));
    assert.ok(!refusedJob.failure.includes('sk-or-other-SECRET-xyz'));
    assert.ok(!/[\u0000-\u001f\u007f]/.test(refusedJob.failure));
    assert.ok(refusedJob.failure.length < 400);

    // Poll error text.
    fake.imageHandler = null;
    fake.pollHandler = async () => ({
      status: 200,
      body: { status: 'failed', error: { message: `poll ${TEST_KEY}\u0001 ${'y'.repeat(300)}` } },
    });
    const pollJob = await postJob(srv, { kind: 'video', prompt: 'poll leak', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, pollJob.body.job.id)).status, 200);
    const pollFailed = await waitJob(srv, pollJob.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(pollFailed.status, 'failed', JSON.stringify(pollFailed));
    assert.ok(pollFailed.failure.includes('[key]'), pollFailed.failure);
    assert.ok(!pollFailed.failure.includes(TEST_KEY));
    assert.ok(!/[\u0000-\u001f\u007f]/.test(pollFailed.failure));

    // Broken JSON answer.
    fake.pollHandler = null;
    fake.imageHandler = async ({ res }) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(`not json ${TEST_KEY}`);
      return 'handled';
    };
    const broken = await postJob(srv, { kind: 'picture', prompt: 'broken json', size: '1K', shape: '1:1' });
    const brokenJob = await waitJob(srv, broken.body.job.id);
    assert.ok(['failed', 'unknown'].includes(brokenJob.status), JSON.stringify(brokenJob));
    assert.ok(!brokenJob.failure.includes(TEST_KEY));
    assert.ok(!/[\u0000-\u001f\u007f]/.test(brokenJob.failure));

    // A redirect header with the key in its address.
    fake.imageHandler = null;
    fake.fileHandler = async ({ res, fake: f }) => {
      res.writeHead(302, { location: `${f.origin}/api/v1/videos/files/${TEST_KEY}` });
      res.end();
      return 'handled';
    };
    const headerJob = await makeDoneVideo(srv);
    assert.equal(headerJob.status, 'failed', JSON.stringify(headerJob));
    assert.ok(!headerJob.failure.includes(TEST_KEY), headerJob.failure);
    assert.ok(!/[\u0000-\u001f\u007f]/.test(headerJob.failure));
    fake.fileHandler = null;

    assert.equal(outputs.some((text) => text.includes(TEST_KEY) || text.includes('sk-or-other-SECRET-xyz')), false);
    for (const session of sessions) {
      const log = session.output();
      assert.equal(log.includes(TEST_KEY) || log.includes('sk-or-other-SECRET-xyz'), false, 'no key in the server log');
    }
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H1: a running video without a key waits and keeps its cost; a never-sent job waits for a key', async () => {
  // Running video, key removed, restart.
  {
    const fake = await startFakeOpenRouter();
    fake.videoPendingPolls = 100;
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'video', prompt: 'key wait running', seconds: 4, shape: '16:9' });
    const id = made.body.job.id;
    assert.equal((await confirm(first.srv, id)).status, 200);
    const running = await waitFor(async () => {
      const job = await getJob(first.srv, id);
      return job && job.status === 'running' && job.startedAt && fake.counts.polls >= 1;
    }, 3000);
    assert.equal(running, true);
    assert.equal((await request(first.srv, '/api/media/settings')).body.spentToday, 0.32);
    await request(first.srv, '/api/media/key', { method: 'DELETE' });
    await first.srv.stop();
    const second = await boot(fake, { dir: first.dir });
    try {
      await sleep(180);
      const waiting = await getJob(second.srv, id);
      assert.equal(waiting.status, 'running', JSON.stringify(waiting));
      assert.equal(waiting.failure, null);
      assert.ok(waiting.note && waiting.note.includes('repair the key'), waiting.note);
      assert.equal(waiting.mayHaveCost, false);
      assert.equal(waiting.realCostUsd, null);
      assert.equal((await request(second.srv, '/api/media/settings')).body.spentToday, 0.32, 'the estimate stays counted');
      assert.equal(fake.counts.videos, 1);
      fake.videoPendingPolls = 0;
      assert.equal((await putKey(second.srv)).status, 200);
      const done = await waitJob(second.srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(done.realCostUsd, 0.16);
      assert.equal(fake.counts.videos, 1);
    } finally {
      await second.srv.cleanup();
      await fake.close();
      fs.rmSync(first.dir, { recursive: true, force: true });
    }
  }
  // A job that was never sent waits for a key instead of failing.
  {
    const fake = await startFakeOpenRouter();
    const first = await boot(fake);
    await putKey(first.srv);
    const made = await postJob(first.srv, { kind: 'video', prompt: 'key wait never sent', seconds: 4, shape: '16:9' });
    const id = made.body.job.id;
    await first.srv.stop();
    const db = new DatabaseSync(path.join(first.dir, 'my-apps.db'));
    db.prepare("UPDATE media_jobs SET status = 'queued', confirmed_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    db.close();
    fs.rmSync(path.join(first.dir, 'openrouter.key'), { force: true });
    const second = await boot(fake, { dir: first.dir });
    try {
      await sleep(180);
      const waiting = await getJob(second.srv, id);
      assert.equal(waiting.status, 'queued', JSON.stringify(waiting));
      assert.equal(waiting.failure, null);
      assert.ok(waiting.note && waiting.note.includes('waits for a key'), waiting.note);
      assert.equal(fake.counts.videos, 0);
      assert.equal((await putKey(second.srv)).status, 200);
      const done = await waitJob(second.srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(fake.counts.videos, 1);
    } finally {
      await second.srv.cleanup();
      await fake.close();
      fs.rmSync(first.dir, { recursive: true, force: true });
    }
  }
});

test('H3: bytes are reserved in the same write, given back at the end, and a paid file that no longer fits is kept', async () => {
  // Reservation in the job write; second simultaneous job is refused.
  {
    const fake = await startFakeOpenRouter();
    fake.imageHandler = async () => {
      await sleep(80);
      return undefined;
    };
    const { srv, dir } = await boot(fake, {
      env: {
        MEDIA_PICTURE_MAX_BYTES: '30',
        MEDIA_TOTAL_MAX_BYTES: '45',
        MEDIA_UPLOAD_MAX_BYTES: '20',
      },
    });
    try {
      await putKey(srv);
      const tooBigUpload = await upload(srv, Buffer.concat([TINY_PNG, Buffer.alloc(20)]));
      assert.equal(tooBigUpload.status, 413);
      assert.ok(tooBigUpload.body.error.includes('20 bytes'), tooBigUpload.body.error);
      assert.ok(!tooBigUpload.body.error.includes('15 MB'));

      const [a, b] = await Promise.all([
        postJob(srv, { kind: 'picture', prompt: 'reserve one', size: '1K', shape: '1:1' }),
        postJob(srv, { kind: 'picture', prompt: 'reserve two', size: '1K', shape: '1:1' }),
      ]);
      const statuses = [a.status, b.status].sort();
      assert.deepEqual(statuses, [201, 409], `${a.status}/${b.status} ${a.text} ${b.text}`);
      const refused = a.status === 409 ? a : b;
      assert.ok(refused.body.error.includes('45 bytes'), refused.body.error);
      assert.ok(!refused.body.error.includes('..'), refused.body.error);
      const started = a.status === 201 ? a : b;
      const firstDone = await waitJob(srv, started.body.job.id);
      assert.equal(firstDone.status, 'done', JSON.stringify(firstDone));
      assert.equal(fake.counts.images, 1, 'only one request started');
      assert.equal((await request(srv, '/api/media/settings')).body.spentToday, 0.01);
      // The reservation is given back at the end: 12 stored + 30 new fits in 45.
      fake.imageHandler = null;
      const third = await postJob(srv, { kind: 'picture', prompt: 'after release', size: '1K', shape: '1:1' });
      assert.equal(third.status, 201, third.text);
      const thirdDone = await waitJob(srv, third.body.job.id);
      assert.equal(thirdDone.status, 'done', JSON.stringify(thirdDone));
    } finally {
      await srv.cleanup();
      await fake.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  // A paid file that no longer fits is kept and the owner is told.
  {
    const fake = await startFakeOpenRouter();
    fake.imageHandler = async () => {
      await sleep(150);
      return undefined;
    };
    const { srv, dir } = await boot(fake, {
      env: { MEDIA_PICTURE_MAX_BYTES: '30', MEDIA_TOTAL_MAX_BYTES: '40' },
    });
    try {
      await putKey(srv);
      const made = await postJob(srv, { kind: 'picture', prompt: 'paid overrun', size: '1K', shape: '1:1' });
      assert.equal(made.status, 201, made.text);
      const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
      db.prepare('INSERT INTO media_files (id, job_id, kind, type, size, name, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?)')
        .run(randomUUID(), 'picture', 'image/png', 35, 'old.png', new Date().toISOString());
      db.close();
      const done = await waitJob(srv, made.body.job.id);
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(done.realCostUsd, 0.01);
      assert.ok(done.note && done.note.includes('over its limit'), done.note);
      assert.ok(done.note.includes('40 bytes'), done.note);
      const file = await fetchFile(srv, done.files[0].id);
      assert.equal(file.status, 200, 'the paid file is kept');
      assert.deepEqual(file.buffer, TINY_PNG);
      assert.equal((await request(srv, '/api/media/settings')).body.spentToday, 0.01);
    } finally {
      await srv.cleanup();
      await fake.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  // A paid picture whose save fails still books its cost.
  {
    const fake = await startFakeOpenRouter();
    const { srv, dir } = await boot(fake);
    try {
      await putKey(srv);
      const mediaDir = path.join(dir, 'media');
      fs.rmSync(mediaDir, { recursive: true, force: true });
      fs.writeFileSync(mediaDir, 'not a folder');
      const made = await postJob(srv, { kind: 'picture', prompt: 'save fails', size: '1K', shape: '1:1' });
      assert.equal(made.status, 201, made.text);
      const failed = await waitJob(srv, made.body.job.id);
      assert.equal(failed.status, 'failed', JSON.stringify(failed));
      assert.equal(failed.realCostUsd, 0.01, JSON.stringify(failed));
      assert.ok(failed.failure.includes('It cost 0.01 USD'), failed.failure);
      assert.ok(!failed.failure.includes('costs nothing'), failed.failure);
      assert.ok(!failed.failure.includes('..'), failed.failure);
      assert.equal((await request(srv, '/api/media/settings')).body.spentToday, 0.01);
    } finally {
      await srv.cleanup();
      await fake.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('H4: large files are checked by stat and a 64-byte prefix, not read whole', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixes6-h4-'));
  const probe = path.join(dir, 'probe.mp4');
  fs.writeFileSync(probe, Buffer.from([0x00, 0x00, 0x00, 0x20, ...Buffer.from('ftypisom'), 0, 0, 0, 0, 7, 7, 7, 7]));
  const originalReadSync = fs.readSync;
  const originalReadFileSync = fs.readFileSync;
  let readBytes = 0;
  let fullReads = 0;
  fs.readSync = (fd, buffer, offset, length, position) => {
    readBytes += length;
    return originalReadSync(fd, buffer, offset, length, position);
  };
  fs.readFileSync = (...args) => {
    fullReads += 1;
    return originalReadFileSync(...args);
  };
  try {
    assert.equal(detectMediaTypeFromFile(probe), 'video/mp4');
  } finally {
    fs.readSync = originalReadSync;
    fs.readFileSync = originalReadFileSync;
  }
  assert.equal(fullReads, 0, 'no whole-file read for detection');
  assert.ok(readBytes <= 64, `read at most the first 64 bytes, read ${readBytes}`);
  fs.rmSync(dir, { recursive: true, force: true });

  const fake = await startFakeOpenRouter();
  const { srv, dir: srvDir } = await boot(fake);
  try {
    await putKey(srv);
    const picture = await makeDonePicture(srv);
    const fileId = picture.files[0].id;
    const fullPath = path.join(srvDir, 'media', fileId);
    const fd = fs.openSync(fullPath, 'r+');
    fs.ftruncateSync(fd, 41 * 1024 * 1024);
    fs.closeSync(fd);
    const got = await tool(srv, 'media_get', { id: fileId });
    assert.equal(got.isError, false, got.text);
    const content = got.body.result.content;
    assert.equal(content.length, 1, 'only text is sent for a picture above 40 MB');
    const summary = JSON.parse(content[0].text);
    assert.equal(summary.size, 41 * 1024 * 1024);
    assert.ok(summary.message.includes('too large'), summary.message);

    const video = await makeDoneVideo(srv);
    const videoId = video.files[0].id;
    const videoPath = path.join(srvDir, 'media', videoId);
    const vfd = fs.openSync(videoPath, 'r+');
    fs.ftruncateSync(vfd, 61 * 1024 * 1024);
    fs.closeSync(vfd);
    const videoGot = await tool(srv, 'media_get', { id: videoId });
    assert.equal(videoGot.isError, false, videoGot.text);
    const videoContent = videoGot.body.result.content;
    assert.equal(videoContent.length, 1, 'only text is sent for a video above 60 MB');
    const videoSummary = JSON.parse(videoContent[0].text);
    assert.equal(videoSummary.size, 61 * 1024 * 1024);
    assert.ok(videoSummary.message.includes('above 60 MB'), videoSummary.message);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(srvDir, { recursive: true, force: true });
  }
});

test('H4: picture_make skips a real picture above 40 MB and sends only text', async () => {
  const fake = await startFakeOpenRouter();
  const big = Buffer.concat([TINY_PNG, Buffer.alloc(41 * 1024 * 1024 - TINY_PNG.length, 0)]);
  fake.imageHandler = async () => ({
    status: 200,
    body: { data: [{ b64_json: big.toString('base64'), media_type: 'image/png' }], usage: { cost: 0.01 } },
  });
  const { srv, dir } = await boot(fake, { env: { MEDIA_PICTURE_MAX_BYTES: String(45 * 1024 * 1024) } });
  try {
    await putKey(srv);
    const made = await tool(srv, 'picture_make', { prompt: 'a big one', count: 1, size: '1K', shape: '1:1' });
    assert.equal(made.isError, false, made.text);
    const content = made.body.result.content;
    assert.equal(content.length, 1, 'only text for a picture above 40 MB');
    const summary = JSON.parse(content[0].text);
    assert.equal(summary.ids.length, 1);
    assert.ok(summary.omitted.includes(summary.ids[0]), JSON.stringify(summary));
    assert.ok(summary.message.includes('too large'), summary.message);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('H5: the sweep keeps temp files of an in-progress download and removes old ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixes6-h5-'));
  const store = new Store(path.join(dir, 'my-apps.db'));
  try {
    const dataFile = path.join(dir, 'my-apps.db');
    const media = new MediaService({
      store,
      settings: {},
      dataFile,
      signal: new AbortController().signal,
    });
    fs.mkdirSync(media.mediaDir, { recursive: true });
    const fresh = path.join(media.mediaDir, `${randomUUID()}.tmp-fresh`);
    const active = path.join(media.mediaDir, `${randomUUID()}.tmp-active`);
    const old = path.join(media.mediaDir, `${randomUUID()}.tmp-old`);
    fs.writeFileSync(fresh, 'fresh');
    fs.writeFileSync(active, 'active');
    fs.writeFileSync(old, 'old');
    const oldTime = new Date(Date.now() - LIMITS.videoFileMs - 60 * 1000);
    fs.utimesSync(old, oldTime, oldTime);
    media.activeTempPaths.add(active);
    media.cleanupTempFiles();
    assert.equal(fs.existsSync(fresh), true, 'a fresh temp file is kept');
    assert.equal(fs.existsSync(active), true, 'an active download is kept');
    assert.equal(fs.existsSync(old), false, 'an old temp file is removed');
    media.cleanupTempFiles({ force: true });
    assert.equal(fs.existsSync(fresh), false, 'startup cleanup removes fresh leftovers');
    assert.equal(fs.existsSync(active), true, 'an active download is never removed');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: confirm refuses with 409 when the price cannot be checked and starts nothing', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const made = await postJob(srv, { kind: 'video', prompt: 'price check fails', seconds: 4, shape: '16:9' });
    const videoId = made.body.job.id;
    assert.equal(made.body.job.status, 'waiting');
    fake.failModels = true;
    const refused = await confirm(srv, videoId);
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.body.error, 'The price could not be checked now. Try again.');
    assert.equal((await getJob(srv, videoId)).status, 'waiting');
    assert.equal(fake.counts.videos, 0, 'nothing starts when the price cannot be checked');
    fake.failModels = false;
    assert.equal((await confirm(srv, videoId)).status, 200);
    const done = await waitJob(srv, videoId, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(done.status, 'done', JSON.stringify(done));

    // Picture price list failure also refuses.
    await request(srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 0 } });
    const pic = await postJob(srv, { kind: 'picture', prompt: 'picture price check fails', size: '1K', shape: '1:1' });
    assert.equal(pic.body.job.status, 'waiting');
    fake.failEndpoints = true;
    const picRefused = await confirm(srv, pic.body.job.id);
    assert.equal(picRefused.status, 409, picRefused.text);
    assert.equal(picRefused.body.error, 'The price could not be checked now. Try again.');
    assert.equal((await getJob(srv, pic.body.job.id)).status, 'waiting');
    assert.equal(fake.counts.images, 0);
    fake.failEndpoints = false;
    await request(srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 1 } });
    assert.equal((await confirm(srv, pic.body.job.id)).status, 200);
    const picDone = await waitJob(srv, pic.body.job.id);
    assert.equal(picDone.status, 'done', JSON.stringify(picDone));
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M2 and L4: unknown billable entries, input_text and input_font prices, and no input entry uses the output price', async () => {
  const fake = await startFakeOpenRouter();
  addImageModel(fake, 'test/unknown-billable', [
    { billable: 'output_image', unit: 'image', cost_usd: 0.01 },
    { billable: 'output_upscale', unit: 'image', cost_usd: 0.05 },
  ]);
  addImageModel(fake, 'test/text-font', [
    { billable: 'output_image', unit: 'image', cost_usd: 0.01 },
    { billable: 'input_text', unit: 'request', cost_usd: 0.002 },
    { billable: 'input_font', unit: 'image', cost_usd: 0.50 },
  ]);
  addImageModel(fake, 'test/no-input-price', [
    { billable: 'output_image', unit: 'image', cost_usd: 0.02 },
  ]);
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const up = await upload(srv, TINY_PNG);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    async function estimate(body) {
      const res = await request(srv, '/api/media/estimate', { method: 'POST', body });
      assert.equal(res.status, 200, res.text);
      return res.body;
    }
    const unknownBillable = await estimate({ kind: 'picture', prompt: 'x', model: 'test/unknown-billable', size: '1K' });
    assert.equal(unknownBillable.known, false, 'an unknown billable with cost is not free');
    assert.equal(unknownBillable.needsConfirm, true);
    const textFont = await estimate({ kind: 'picture', prompt: 'x', model: 'test/text-font', size: '1K' });
    assert.equal(textFont.known, true, JSON.stringify(textFont));
    assert.equal(textFont.estimateUsd, 0.012, 'input_text is added and input_font is skipped');
    const missingInput = await estimate({
      kind: 'picture', prompt: 'x', model: 'test/no-input-price', size: '1K', inputs: [up.body.upload.id],
    });
    assert.equal(missingInput.known, true, 'Task 8: no input entry means OpenRouter bills only the output price');
    assert.equal(missingInput.estimateUsd, 0.02);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M3: seconds is at most 60 when the model names no lengths', async () => {
  const fake = await startFakeOpenRouter();
  addVideoModel(fake, 'test/no-durations', { supported_durations: null });
  addVideoModel(fake, 'test/empty-durations', { supported_durations: [] });
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    for (const model of ['test/no-durations', 'test/empty-durations']) {
      for (const bad of [61, 120, 301]) {
        const over = await request(srv, '/api/media/estimate', {
          method: 'POST', body: { kind: 'video', prompt: 'x', model, seconds: bad },
        });
        assert.equal(over.status, 400, `${model} ${bad}: ${over.text}`);
        assert.ok(over.body.error.includes('60'), over.body.error);
      }
      const ok = await request(srv, '/api/media/estimate', {
        method: 'POST', body: { kind: 'video', prompt: 'x', model, seconds: 60 },
      });
      assert.equal(ok.status, 200, ok.text);
      assert.equal(ok.body.estimateUsd, 4.8);
    }
    const named = await request(srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'video', prompt: 'x', model: 'meta/muse-video-2', seconds: 5 },
    });
    assert.equal(named.status, 400, named.text);
    assert.ok(named.body.error.includes('one of'), named.body.error);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4: a done picture plus an unknown picture books known cost plus the unknown estimate', async () => {
  const fake = await startFakeOpenRouter();
  let calls = 0;
  fake.imageHandler = async ({ res }) => {
    calls += 1;
    if (calls === 2) {
      res.socket.destroy();
      return 'handled';
    }
    await sleep(30);
    return undefined;
  };
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const made = await postJob(srv, { kind: 'picture', prompt: 'one done one unknown', count: 2, size: '1K', shape: '1:1' });
    assert.equal(made.status, 201, made.text);
    const done = await waitJob(srv, made.body.job.id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.mayHaveCost, true);
    assert.equal(done.realCostUsd, 0.022, 'known 0.01 plus the unknown part estimate 0.012');
    assert.ok(done.note && done.note.includes('may have been made and may have cost'), done.note);
    assert.equal((await request(srv, '/api/media/settings')).body.spentToday, 0.022);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M5: changed price at confirm returns 409 with the new price, then confirms with it', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    await request(srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 0 } });
    const made = await postJob(srv, { kind: 'picture', prompt: 'price changed', size: '1K', shape: '1:1' });
    assert.equal(made.status, 201, made.text);
    const id = made.body.job.id;
    assert.equal(made.body.job.status, 'waiting');
    assert.equal(made.body.job.estimateUsd, 0.012);
    fake.setEndpointPrice('/api/v1/images/models/meta/muse-image-2/endpoints', [
      { billable: 'output_image', unit: 'image', cost_usd: 0.05, variant: '1k' },
      { billable: 'output_image', unit: 'image', cost_usd: 0.06, variant: '2k' },
      { billable: 'output_image', unit: 'image', cost_usd: 0.07, variant: '4k' },
      { billable: 'input_reference', unit: 'image', cost_usd: 0.005 },
    ]);
    const changed = await request(srv, `/api/media/jobs/${id}/confirm`, { method: 'POST', body: { estimate: 0.012 } });
    assert.equal(changed.status, 409, changed.text);
    assert.ok(changed.body.error.includes('0.05 USD'), changed.body.error);
    assert.equal((await getJob(srv, id)).status, 'waiting');
    assert.equal((await getJob(srv, id)).estimateUsd, 0.05);
    assert.equal(fake.counts.images, 0);
    const confirmed = await request(srv, `/api/media/jobs/${id}/confirm`, { method: 'POST', body: { estimate: 0.05 } });
    assert.equal(confirmed.status, 200, confirmed.text);
    const done = await waitJob(srv, id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.realCostUsd, 0.01);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L1: failure sentences do not double stops and use the configured limits', async () => {
  const fake = await startFakeOpenRouter();
  fake.imageHandler = async () => ({
    status: 200,
    body: {
      data: [{ b64_json: Buffer.concat([TINY_PNG, Buffer.alloc(14)]).toString('base64'), media_type: 'image/png' }],
      usage: { cost: 0.01 },
    },
  });
  const { srv, dir } = await boot(fake, {
    env: { MEDIA_PICTURE_MAX_BYTES: '20', MEDIA_UPLOAD_MAX_BYTES: '20' },
  });
  try {
    await putKey(srv);
    const tooBigUpload = await upload(srv, Buffer.concat([TINY_PNG, Buffer.alloc(20)]));
    assert.equal(tooBigUpload.status, 413);
    assert.ok(tooBigUpload.body.error.includes('20 bytes'), tooBigUpload.body.error);
    assert.ok(!tooBigUpload.body.error.includes('15 MB'));
    const made = await postJob(srv, { kind: 'picture', prompt: 'too big configured', size: '1K', shape: '1:1' });
    assert.equal(made.status, 201, made.text);
    const failed = await waitJob(srv, made.body.job.id);
    assert.equal(failed.status, 'failed', JSON.stringify(failed));
    assert.ok(failed.failure.includes('at most 20 bytes'), failed.failure);
    assert.ok(!failed.failure.includes('30 MB'), failed.failure);
    assert.ok(!failed.failure.includes('..'), failed.failure);
    assert.ok(failed.failure.includes('It cost 0.01 USD'), failed.failure);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L2: ftyp brands are limited to MP4 video and EBML must name WebM', () => {
  const ftyp = (brand) => Buffer.from(`\u0000\u0000\u0000\u0018ftyp${brand}\u0000\u0000\u0000\u0000`);
  assert.equal(detectMediaType(ftyp('isom')), 'video/mp4');
  assert.equal(detectMediaType(ftyp('mp42')), 'video/mp4');
  assert.equal(detectMediaType(ftyp('heic')), null);
  assert.equal(detectMediaType(ftyp('avif')), null);
  assert.equal(detectMediaType(ftyp('mif1')), null);
  assert.equal(detectMediaType(ftyp('M4A ')), null);
  const ebmlHead = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x84]);
  assert.equal(detectMediaType(Buffer.concat([ebmlHead, Buffer.from('matroska'), Buffer.alloc(40)])), null);
  assert.equal(detectMediaType(Buffer.concat([ebmlHead, Buffer.from('webm'), Buffer.alloc(40)])), 'video/webm');
});

test('L3: huge Range end and suffix values are clamped, not 416', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const picture = await makeDonePicture(srv);
    const fileId = picture.files[0].id;
    const size = TINY_PNG.length;
    const endHuge = await fetchFile(srv, fileId, { range: 'bytes=0-99999999999999999999' });
    assert.equal(endHuge.status, 206, String(endHuge.status));
    assert.equal(endHuge.headers.get('content-range'), `bytes 0-${size - 1}/${size}`);
    assert.deepEqual(endHuge.buffer, TINY_PNG);
    const suffixHuge = await fetchFile(srv, fileId, { range: 'bytes=-99999999999999999999' });
    assert.equal(suffixHuge.status, 206, String(suffixHuge.status));
    assert.equal(suffixHuge.headers.get('content-range'), `bytes 0-${size - 1}/${size}`);
    assert.deepEqual(suffixHuge.buffer, TINY_PNG);
    const zeroSuffix = await fetchFile(srv, fileId, { range: 'bytes=-0' });
    assert.equal(zeroSuffix.status, 416);
    const hugeStart = await fetchFile(srv, fileId, { range: 'bytes=99999999999999999999-' });
    assert.equal(hugeStart.status, 416);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L5: a failed price-list fetch keeps the last price, marks it stale, and the owner is asked', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake, { env: { MEDIA_LIST_TTL_MS: '50' } });
  try {
    await putKey(srv);
    const first = await request(srv, '/api/media/models?kind=picture');
    assert.equal(first.status, 200);
    assert.equal(first.body.stale, false);
    fake.endpointFail = (urlPath) => urlPath.includes('muse-image-2');
    await sleep(90);
    const stale = await request(srv, '/api/media/models?kind=picture');
    assert.equal(stale.status, 200, stale.text);
    assert.equal(stale.body.stale, true);
    const meta = stale.body.models.find((one) => one.id === 'meta/muse-image-2');
    assert.equal(meta.price.known, true, 'the last known price is kept');
    assert.equal(meta.price.perPicture, 0.05);
    const estimate = await request(srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'picture', prompt: 'stale price', size: '1K', shape: '1:1' },
    });
    assert.equal(estimate.status, 200, estimate.text);
    assert.equal(estimate.body.known, true);
    assert.equal(estimate.body.estimateUsd, 0.012);
    assert.equal(estimate.body.needsConfirm, true);
    assert.equal(estimate.body.waitReason, 'stalePrice');
    const made = await postJob(srv, { kind: 'picture', prompt: 'stale price job', size: '1K', shape: '1:1' });
    assert.equal(made.status, 201, made.text);
    const job = made.body.job;
    assert.equal(job.status, 'waiting');
    assert.equal(job.waitReason, 'stalePrice');
    assert.equal(job.estimateUsd, 0.012);
    fake.endpointFail = null;
    const confirmed = await confirm(srv, job.id);
    assert.equal(confirmed.status, 200, confirmed.text);
    const done = await waitJob(srv, job.id);
    assert.equal(done.status, 'done', JSON.stringify(done));
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
