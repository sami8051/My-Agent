import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  startFakeOpenRouter, TEST_KEY, TINY_PNG, TINY_MP4, SVG_BYTES,
} from './openrouter-fake.mjs';
import { startServer, PHONE_KEY, VALID_HTML } from './helpers.mjs';

const sessions = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot(fake, { dir, env = {} } = {}) {
  const useDir = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fixes6c-'));
  const srv = await startServer({
    dir: useDir,
    env: { OPENROUTER_ORIGIN: fake.origin, MEDIA_POLL_MS: '25', MEDIA_POLL_MAX_MS: '10000', ...env },
  });
  sessions.push(srv);
  return { srv, dir: useDir, ownDir: !dir };
}

async function request(srv, urlPath, options) {
  return srv.request(urlPath, options);
}

async function tool(srv, name, args, options) {
  return srv.tool(name, args, options);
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

async function waitFor(check, timeout = 5000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    if (await check()) return true;
    await sleep(10);
  }
  return false;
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

test('HIGH-1: a sent picture request without numeric usage.cost counts with its estimate and says may have cost', async () => {
  const fake = await startFakeOpenRouter();
  const first = await boot(fake);
  try {
    await putKey(first.srv);
    const spent = async () => (await request(first.srv, '/api/media/settings')).body.spentToday;

    // 200 SVG with no cost.
    fake.imageHandler = async () => ({
      status: 200,
      body: { data: [{ b64_json: SVG_BYTES.toString('base64'), media_type: 'image/png' }], usage: {} },
    });
    const svg = await postJob(first.srv, { kind: 'picture', prompt: 'svg no cost', size: '1K', shape: '1:1' });
    const svgDone = await waitJob(first.srv, svg.body.job.id);
    assert.equal(svgDone.status, 'failed', JSON.stringify(svgDone));
    assert.equal(svgDone.mayHaveCost, true, JSON.stringify(svgDone));
    assert.equal(svgDone.realCostUsd, 0.012, JSON.stringify(svgDone));
    assert.ok(svgDone.failure.includes('may have cost about 0.012 USD'), svgDone.failure);
    assert.equal(svgDone.failure.includes('costs nothing'), false, svgDone.failure);
    assert.equal(await spent(), 0.012, 'the estimate is counted');

    // 200 with data [] and no cost (bad_answer after sending).
    fake.imageHandler = async () => ({ status: 200, body: { data: [], usage: {} } });
    const empty = await postJob(first.srv, { kind: 'picture', prompt: 'empty no cost', size: '1K', shape: '1:1' });
    const emptyDone = await waitJob(first.srv, empty.body.job.id);
    assert.ok(['unknown', 'failed'].includes(emptyDone.status), JSON.stringify(emptyDone));
    assert.equal(emptyDone.mayHaveCost, true, JSON.stringify(emptyDone));
    assert.equal(emptyDone.realCostUsd, 0.012, JSON.stringify(emptyDone));
    assert.ok(emptyDone.failure.includes('may have cost about 0.012 USD'), emptyDone.failure);
    assert.equal(emptyDone.failure.includes('costs nothing'), false, emptyDone.failure);
    assert.equal(await spent(), 0.024, 'the estimate is counted');

    // 200 good PNG with no cost and a saved file: still says may have cost.
    fake.imageHandler = async () => ({ status: 200, body: { data: [{ b64_json: TINY_PNG.toString('base64'), media_type: 'image/png' }], usage: {} } });
    const done = await postJob(first.srv, { kind: 'picture', prompt: 'done no cost', size: '1K', shape: '1:1' });
    const doneJob = await waitJob(first.srv, done.body.job.id);
    assert.equal(doneJob.status, 'done', JSON.stringify(doneJob));
    assert.equal(doneJob.mayHaveCost, true, JSON.stringify(doneJob));
    assert.equal(doneJob.realCostUsd, 0.012, JSON.stringify(doneJob));
    assert.ok(doneJob.note && doneJob.note.includes('may have cost about 0.012 USD'), doneJob.note);
    assert.equal(await spent(), 0.036);

    // Explicit 0 is free.
    fake.imageHandler = async () => ({ status: 200, body: { data: [{ b64_json: TINY_PNG.toString('base64'), media_type: 'image/png' }], usage: { cost: 0 } } });
    const zero = await postJob(first.srv, { kind: 'picture', prompt: 'done zero cost', size: '1K', shape: '1:1' });
    const zeroDone = await waitJob(first.srv, zero.body.job.id);
    assert.equal(zeroDone.status, 'done', JSON.stringify(zeroDone));
    assert.equal(zeroDone.mayHaveCost, false, JSON.stringify(zeroDone));
    assert.equal(zeroDone.realCostUsd, 0, JSON.stringify(zeroDone));
    assert.equal(await spent(), 0.036, 'explicit 0 adds nothing');

    // A clear 4xx refusal without cost is free.
    fake.imageHandler = async () => ({ status: 400, body: { error: { code: 'bad_request', message: 'no' } } });
    const refused = await postJob(first.srv, { kind: 'picture', prompt: 'refused free', size: '1K', shape: '1:1' });
    const refusedJob = await waitJob(first.srv, refused.body.job.id);
    assert.equal(refusedJob.status, 'failed', JSON.stringify(refusedJob));
    assert.equal(refusedJob.mayHaveCost, false, JSON.stringify(refusedJob));
    assert.ok(refusedJob.failure.includes('costs nothing'), refusedJob.failure);
    assert.equal(await spent(), 0.036);
  } finally {
    await first.srv.cleanup();
    await fake.close();
    fs.rmSync(first.dir, { recursive: true, force: true });
  }

  // Save failure with a 200 and no usage.cost still counts the estimate.
  {
    const fake2 = await startFakeOpenRouter();
    fake2.imageHandler = async () => ({
      status: 200,
      body: { data: [{ b64_json: TINY_PNG.toString('base64'), media_type: 'image/png' }], usage: {} },
    });
    const second = await boot(fake2);
    try {
      await putKey(second.srv);
      const mediaDir = path.join(second.dir, 'media');
      fs.rmSync(mediaDir, { recursive: true, force: true });
      fs.writeFileSync(mediaDir, 'not a folder');
      const made = await postJob(second.srv, { kind: 'picture', prompt: 'save fails no cost', size: '1K', shape: '1:1' });
      const failed = await waitJob(second.srv, made.body.job.id);
      assert.equal(failed.status, 'failed', JSON.stringify(failed));
      assert.equal(failed.mayHaveCost, true, JSON.stringify(failed));
      assert.equal(failed.realCostUsd, 0.012, JSON.stringify(failed));
      assert.ok(failed.failure.includes('may have cost about 0.012 USD'), failed.failure);
      assert.equal(failed.failure.includes('costs nothing'), false, failed.failure);
      assert.equal((await request(second.srv, '/api/media/settings')).body.spentToday, 0.012);
    } finally {
      await second.srv.cleanup();
      await fake2.close();
      fs.rmSync(second.dir, { recursive: true, force: true });
    }
  }
});

test('HIGH-2 and LOW-2: a failed, cancelled or expired video poll without usage.cost counts its estimate, says may have cost, and never has a double stop', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const spent = async () => (await request(srv, '/api/media/settings')).body.spentToday;
    const cases = [
      { status: 'failed', message: 'bad prompt.', expect: 'The maker failed the video: bad prompt.' },
      { status: 'cancelled', message: 'by owner', expect: 'The maker cancelled the video.' },
      { status: 'expired', message: 'too old', expect: 'The video expired at the maker.' },
    ];
    let total = 0;
    for (const one of cases) {
      fake.pollHandler = async () => ({
        status: 200,
        body: { status: one.status, error: { message: one.message } },
      });
      const made = await postJob(srv, { kind: 'video', prompt: `poll ${one.status} no usage`, seconds: 4, shape: '16:9' });
      assert.equal((await confirm(srv, made.body.job.id)).status, 200);
      const failed = await waitJob(srv, made.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(failed.status, 'failed', JSON.stringify(failed));
      assert.equal(failed.mayHaveCost, true, JSON.stringify(failed));
      assert.equal(failed.realCostUsd, null, JSON.stringify(failed));
      assert.ok(failed.failure.includes(one.expect), failed.failure);
      assert.ok(failed.failure.includes('may have cost about 0.32 USD'), failed.failure);
      assert.equal(failed.failure.includes('costs nothing'), false, failed.failure);
      assert.equal(failed.failure.includes('..'), false, failed.failure);
      total += 0.32;
      assert.equal(await spent(), total, 'the estimate is counted');
    }
    // Explicit 0 is free.
    fake.pollHandler = async () => ({
      status: 200,
      body: { status: 'failed', error: { message: 'no charge' }, usage: { cost: 0 } },
    });
    const zeroMade = await postJob(srv, { kind: 'video', prompt: 'poll failed explicit zero', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, zeroMade.body.job.id)).status, 200);
    const zeroFailed = await waitJob(srv, zeroMade.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(zeroFailed.status, 'failed', JSON.stringify(zeroFailed));
    assert.equal(zeroFailed.realCostUsd, 0, JSON.stringify(zeroFailed));
    assert.equal(zeroFailed.mayHaveCost, false, JSON.stringify(zeroFailed));
    assert.ok(zeroFailed.failure.includes('It costs nothing.'), zeroFailed.failure);
    assert.equal(await spent(), total, 'explicit 0 adds nothing');

    // A numeric cost is booked exactly.
    fake.pollHandler = async () => ({
      status: 200,
      body: { status: 'failed', error: { message: 'paid' }, usage: { cost: 0.04 } },
    });
    const paidMade = await postJob(srv, { kind: 'video', prompt: 'poll failed paid', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, paidMade.body.job.id)).status, 200);
    const paidFailed = await waitJob(srv, paidMade.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(paidFailed.realCostUsd, 0.04, JSON.stringify(paidFailed));
    assert.equal(paidFailed.mayHaveCost, false, JSON.stringify(paidFailed));
    assert.ok(paidFailed.failure.includes('It cost 0.04 USD.'), paidFailed.failure);
    assert.equal(await spent(), Math.ceil((total + 0.04) * 1e6) / 1e6);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MEDIUM-1: video seconds is at most 60 when the model names no lengths', async () => {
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
      const job = await postJob(srv, { kind: 'video', model, prompt: 'x', seconds: 120 });
      assert.equal(job.status, 400, job.text);
    }
    const listed = await request(srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'video', prompt: 'x', model: 'meta/muse-video-2', seconds: 60 },
    });
    assert.equal(listed.status, 400, listed.text);
    assert.ok(listed.body.error.includes('one of'), listed.body.error);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MEDIUM-2: a deleted input or a gone model at confirm fails the waiting job with the real sentence and costs nothing', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const picture = await makeDonePicture(srv);
    const fileId = picture.files[0].id;
    const made = await postJob(srv, {
      kind: 'video', prompt: 'deleted input at confirm', seconds: 4, shape: '16:9', inputs: [fileId],
    });
    assert.equal(made.status, 201, made.text);
    const videoId = made.body.job.id;
    assert.equal(made.body.job.status, 'waiting');
    const removed = await request(srv, `/api/media/${fileId}`, { method: 'DELETE' });
    assert.equal(removed.status, 200, removed.text);
    const refused = await confirm(srv, videoId);
    assert.equal(refused.status, 404, refused.text);
    const failed = await getJob(srv, videoId);
    assert.equal(failed.status, 'failed', JSON.stringify(failed));
    assert.ok(failed.failure.includes('An input picture was not found'), failed.failure);
    assert.ok(failed.failure.includes('It costs nothing'), failed.failure);
    assert.equal(refused.body.error, failed.failure, 'the answer has the same sentence');
    assert.equal(failed.realCostUsd, null);
    assert.equal(failed.mayHaveCost, false);
    assert.equal(fake.counts.videos, 0, 'nothing was sent');
    assert.equal((await request(srv, '/health', { key: null })).status, 200);

    // Model gone at confirm: the fresh video model list no longer has it.
    const gone = await postJob(srv, { kind: 'video', prompt: 'model gone at confirm', seconds: 4, shape: '16:9' });
    assert.equal(gone.status, 201, gone.text);
    const goneId = gone.body.job.id;
    assert.equal(gone.body.job.status, 'waiting');
    fake.videoModels = fake.videoModels.filter((one) => one.id !== 'meta/muse-video-2');
    const goneRefused = await confirm(srv, goneId);
    assert.equal(goneRefused.status, 400, goneRefused.text);
    const goneFailed = await getJob(srv, goneId);
    assert.equal(goneFailed.status, 'failed', JSON.stringify(goneFailed));
    assert.ok(goneFailed.failure.includes('The video model "meta/muse-video-2" is not offered'), goneFailed.failure);
    assert.ok(goneFailed.failure.includes('It costs nothing'), goneFailed.failure);
    assert.equal(goneRefused.body.error, goneFailed.failure, 'the answer has the same sentence');
    assert.equal(goneFailed.mayHaveCost, false);
    assert.equal(fake.counts.videos, 0, 'nothing was sent');
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MEDIUM-3: a paid video file waits for the key on 401/402/403 and is loaded without a new order', async () => {
  const fake = await startFakeOpenRouter();
  fake.videoPendingPolls = 0;
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    for (const statusCode of [401, 402, 403]) {
      let failedOnce = false;
      fake.fileHandler = async () => {
        if (!failedOnce) {
          failedOnce = true;
          return { status: statusCode, body: { error: { code: 'file_error', message: 'no file yet' } } };
        }
        return undefined;
      };
      const beforeVideos = fake.counts.videos;
      const made = await postJob(srv, { kind: 'video', prompt: `file ${statusCode} waits`, seconds: 4, shape: '16:9' });
      const id = made.body.job.id;
      assert.equal((await confirm(srv, id)).status, 200);
      const paused = await waitFor(async () => {
        const job = await getJob(srv, id);
        return job && job.status === 'running' && job.note && job.note.includes('repair the key');
      }, 4000);
      assert.equal(paused, true, `job did not pause for the key on file ${statusCode}`);
      const job = await getJob(srv, id);
      assert.equal(job.status, 'running', JSON.stringify(job));
      assert.equal(job.failure, null, JSON.stringify(job));
      assert.equal(fake.counts.videos, beforeVideos + 1);
      assert.equal((await putKey(srv)).status, 200);
      const done = await waitJob(srv, id, (one) => ['done', 'failed', 'stopped', 'unknown'].includes(one.status));
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(done.files.length, 1);
      assert.equal(done.realCostUsd, 0.16);
      assert.equal(fake.counts.videos, beforeVideos + 1, 'no new video order after the key is repaired');
    }

    // A missing usage.cost at completion with a good file still says may have cost and counts the estimate.
    fake.fileHandler = null;
    fake.pollHandler = async () => ({
      status: 200,
      body: {
        status: 'completed',
        unsigned_urls: [`${fake.origin}/api/v1/videos/files/missing-cost`],
        usage: {},
      },
    });
    const missing = await postJob(srv, { kind: 'video', prompt: 'completed no cost', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, missing.body.job.id)).status, 200);
    const missingDone = await waitJob(srv, missing.body.job.id, (one) => ['done', 'failed', 'stopped', 'unknown'].includes(one.status));
    assert.equal(missingDone.status, 'done', JSON.stringify(missingDone));
    assert.equal(missingDone.mayHaveCost, true, JSON.stringify(missingDone));
    assert.equal(missingDone.realCostUsd, null, JSON.stringify(missingDone));
    assert.ok(missingDone.note && missingDone.note.includes('may have cost about 0.32 USD'), missingDone.note);
    assert.equal((await request(srv, '/api/media/settings')).body.spentToday >= 0.32, true);

    // Completed with no address and no cost counts the estimate.
    fake.pollHandler = async () => ({ status: 200, body: { status: 'completed', unsigned_urls: [], usage: {} } });
    const noUrl = await postJob(srv, { kind: 'video', prompt: 'completed no address', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, noUrl.body.job.id)).status, 200);
    const noUrlDone = await waitJob(srv, noUrl.body.job.id, (one) => ['done', 'failed', 'stopped', 'unknown'].includes(one.status));
    assert.equal(noUrlDone.status, 'failed', JSON.stringify(noUrlDone));
    assert.equal(noUrlDone.mayHaveCost, true, JSON.stringify(noUrlDone));
    assert.ok(noUrlDone.failure.includes('may have cost about 0.32 USD'), noUrlDone.failure);
    fake.pollHandler = null;
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MEDIUM-3: 500, 429 and a broken file connection retry with growing pauses, survive restart, then fail paid and Try again loads it', async () => {
  // Growing pauses and retries without ending the job.
  {
    const fake = await startFakeOpenRouter();
    fake.videoPendingPolls = 0;
    let calls = 0;
    fake.fileHandler = async ({ res }) => {
      calls += 1;
      if (calls === 1) return { status: 500, body: { error: { code: 'server_error', message: 'down' } } };
      if (calls === 2) return { status: 429, body: { error: { code: 'rate_limit', message: 'slow' } } };
      if (calls === 3) {
        res.socket.destroy();
        return 'handled';
      }
      return undefined;
    };
    const { srv, dir } = await boot(fake);
    try {
      await putKey(srv);
      const made = await postJob(srv, { kind: 'video', prompt: 'transient file retries', seconds: 4, shape: '16:9' });
      const id = made.body.job.id;
      assert.equal((await confirm(srv, id)).status, 200);
      const done = await waitJob(srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 9000);
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(done.files.length, 1);
      assert.equal(done.realCostUsd, 0.16);
      assert.equal(fake.counts.videos, 1, 'no new video order');
      const fileRequests = fake.requests.filter((one) => one.method === 'GET' && one.path.includes('/api/v1/videos/files/'));
      assert.ok(fileRequests.length >= 4, `expected retries, saw ${fileRequests.length}`);
      const gaps = [];
      for (let i = 1; i < fileRequests.length; i += 1) gaps.push(fileRequests[i].at - fileRequests[i - 1].at);
      assert.ok(gaps[0] >= 140, `first pause should grow, saw ${gaps.join(', ')}`);
      assert.ok(gaps[1] > gaps[0], `second pause should be longer, saw ${gaps.join(', ')}`);
      assert.ok(gaps[2] > gaps[1], `third pause should be longer, saw ${gaps.join(', ')}`);
    } finally {
      await srv.cleanup();
      await fake.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  // A restart while waiting for a retry still loads the same paid file.
  {
    const fake = await startFakeOpenRouter();
    fake.videoPendingPolls = 0;
    let once = true;
    fake.fileHandler = async () => {
      if (once) {
        once = false;
        return { status: 500, body: { error: { code: 'server_error', message: 'down' } } };
      }
      return undefined;
    };
    const first = await boot(fake);
    try {
      await putKey(first.srv);
      const made = await postJob(first.srv, { kind: 'video', prompt: 'restart during file retry', seconds: 4, shape: '16:9' });
      const id = made.body.job.id;
      assert.equal((await confirm(first.srv, id)).status, 200);
      const gotFirst = await waitFor(async () => fake.counts.files >= 1 && (await getJob(first.srv, id)).status === 'running', 4000);
      assert.equal(gotFirst, true);
      await sleep(60);
      await first.srv.stop();
      const second = await boot(fake, { dir: first.dir });
      try {
        const done = await waitJob(second.srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 9000);
        assert.equal(done.status, 'done', JSON.stringify(done));
        assert.equal(done.files.length, 1);
        assert.equal(done.realCostUsd, 0.16);
        assert.equal(fake.counts.videos, 1, 'no new order after restart');
        assert.equal(fake.paidJobs(), 1);
        assert.ok(fake.counts.files >= 2, 'the file is tried again after restart');
      } finally {
        await second.srv.cleanup();
      }
    } finally {
      await fake.close();
      fs.rmSync(first.dir, { recursive: true, force: true });
    }
  }
  // After the retry window it says the video was paid but could not be loaded; POST retry loads it without a new order.
  {
    const fake = await startFakeOpenRouter();
    fake.videoPendingPolls = 0;
    fake.fileHandler = async () => ({ status: 500, body: { error: { code: 'server_error', message: 'still down' } } });
    const { srv, dir } = await boot(fake, { env: { MEDIA_DOWNLOAD_RETRY_MS: '250' } });
    try {
      await putKey(srv);
      const made = await postJob(srv, { kind: 'video', prompt: 'file retry deadline', seconds: 4, shape: '16:9' });
      const id = made.body.job.id;
      assert.equal((await confirm(srv, id)).status, 200);
      const failed = await waitJob(srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 9000);
      assert.equal(failed.status, 'failed', JSON.stringify(failed));
      assert.ok(failed.failure.includes('paid'), failed.failure);
      assert.ok(failed.failure.includes('could not be loaded'), failed.failure);
      assert.ok(failed.failure.includes('It cost 0.16 USD'), failed.failure);
      assert.equal(failed.realCostUsd, 0.16);
      assert.equal(fake.counts.videos, 1, 'one paid order');
      const filesBeforeRetry = fake.counts.files;
      fake.fileHandler = null;
      const retry = await request(srv, `/api/media/jobs/${id}/retry`, { method: 'POST' });
      assert.equal(retry.status, 200, retry.text);
      const done = await waitJob(srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 9000);
      assert.equal(done.status, 'done', JSON.stringify(done));
      assert.equal(done.files.length, 1);
      assert.equal(done.realCostUsd, 0.16);
      assert.equal(fake.counts.videos, 1, 'Try again does not make a new order');
      assert.equal(fake.paidJobs(), 1);
      assert.ok(fake.counts.files > filesBeforeRetry, 'Try again loads the file');
    } finally {
      await srv.cleanup();
      await fake.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('MEDIUM-4: model id, model choices and choice-error text are sanitized', async () => {
  const fake = await startFakeOpenRouter();
  const imageModel = fake.imageModels.find((one) => one.id === 'meta/muse-image-2');
  imageModel.supported_parameters.resolution.values.push('sk-or-LEAK-12345\u0001');
  imageModel.supported_parameters.aspect_ratio.values.push(TEST_KEY);
  fake.imageModels.push({
    id: `test/${TEST_KEY}\u0001id`,
    name: `Leak ${TEST_KEY}`,
    created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
    supported_parameters: {
      resolution: { type: 'enum', values: ['1K', 'sk-or-LEAK-12345\u0001'] },
      aspect_ratio: { type: 'enum', values: [TEST_KEY] },
      output_format: { type: 'enum', values: ['png'] },
      quality: { type: 'enum', values: ['low'] },
      background: { type: 'enum', values: ['opaque'] },
      n: { type: 'range', min: 1, max: 1 },
    },
  });
  const videoModel = fake.videoModels.find((one) => one.id === 'meta/muse-video-2');
  videoModel.supported_resolutions.push('sk-or-LEAK-12345\u0001');
  videoModel.supported_aspect_ratios.push(TEST_KEY);
  videoModel.supported_tasks.push(TEST_KEY);
  videoModel.supported_frame_images = [TEST_KEY, 'first_frame'];
  videoModel.default_resolution = TEST_KEY;
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const images = await request(srv, '/api/media/models?kind=picture');
    assert.equal(images.status, 200, images.text);
    const imageText = JSON.stringify(images.body);
    assert.equal(imageText.includes(TEST_KEY) || imageText.includes('sk-or-LEAK') || /[\u0000-\u001f\u007f]/.test(imageText), false, imageText);
    const extra = images.body.models.find((one) => one.id.includes('[key]'));
    assert.ok(extra, imageText);
    const meta = images.body.models.find((one) => one.id === 'meta/muse-image-2');
    assert.ok(meta.choices.resolutions.includes('[key]'), JSON.stringify(meta.choices));
    assert.ok(meta.choices.aspectRatios.includes('[key]'), JSON.stringify(meta.choices));

    const videos = await request(srv, '/api/media/models?kind=video');
    assert.equal(videos.status, 200, videos.text);
    const videoText = JSON.stringify(videos.body);
    assert.equal(videoText.includes(TEST_KEY) || videoText.includes('sk-or-LEAK') || /[\u0000-\u001f\u007f]/.test(videoText), false, videoText);
    const vmeta = videos.body.models.find((one) => one.id === 'meta/muse-video-2');
    assert.ok(vmeta.choices.resolutions.includes('[key]'), JSON.stringify(vmeta.choices));
    assert.ok(vmeta.choices.aspectRatios.includes('[key]'), JSON.stringify(vmeta.choices));
    assert.ok(vmeta.choices.tasks.includes('[key]'), JSON.stringify(vmeta.choices));
    assert.ok(vmeta.choices.frameImages.includes('[key]'), JSON.stringify(vmeta.choices));
    assert.equal(vmeta.choices.defaultResolution, '[key]');

    const badSize = await request(srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'picture', prompt: 'x', size: 'nope' },
    });
    assert.equal(badSize.status, 400, badSize.text);
    assert.ok(badSize.body.error.includes('[key]'), badSize.body.error);
    assert.equal(badSize.body.error.includes(TEST_KEY) || badSize.body.error.includes('sk-or-LEAK') || /[\u0000-\u001f\u007f]/.test(badSize.body.error), false, badSize.body.error);
    const badShape = await request(srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'video', prompt: 'x', seconds: 4, shape: 'nope' },
    });
    assert.equal(badShape.status, 400, badShape.text);
    assert.ok(badShape.body.error.includes('[key]'), badShape.body.error);
    assert.equal(badShape.body.error.includes(TEST_KEY) || badShape.body.error.includes('sk-or-LEAK') || /[\u0000-\u001f\u007f]/.test(badShape.body.error), false, badShape.body.error);

    const listed = await tool(srv, 'media_models', {});
    assert.equal(listed.isError, false, listed.text);
    assert.equal(listed.text.includes(TEST_KEY) || listed.text.includes('sk-or-LEAK') || /[\u0000-\u001f\u007f]/.test(listed.text), false, listed.text);
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LOW-1: stored layout has at most 12 entries besides todo; old and new phone can save what they read and keep every entry', async () => {
  const srv = await startServer();
  try {
    const apps = [];
    for (let i = 0; i < 8; i += 1) {
      const made = await srv.tool('app_create', {
        name: `Layout Entry ${i}`, icon: '📦', html: VALID_HTML,
      });
      assert.equal(made.isError, false, made.text);
      apps.push(made.data.app);
    }
    const tabs = ['feed', 'ideas', 'goals', 'library', ...apps.map((one) => `app:${one.id}`)];
    assert.equal(tabs.length, 12);
    const oldRead = await request(srv, '/api/layout');
    assert.equal(oldRead.status, 200, oldRead.text);
    const oldPut = await request(srv, '/api/layout', {
      method: 'PUT',
      body: { revision: oldRead.body.revision, tabs, hidden: [] },
    });
    assert.equal(oldPut.status, 200, oldPut.text);
    assert.deepEqual(oldPut.body.tabs, tabs, 'the old phone saves what it read');

    const newRead = await request(srv, '/api/layout?builtins=2');
    assert.equal(newRead.status, 200, newRead.text);
    assert.equal(newRead.body.tabs.length, 13, JSON.stringify(newRead.body.tabs));
    assert.ok(newRead.body.tabs.includes('todo'));
    for (const entry of tabs) assert.ok(newRead.body.tabs.includes(entry), `missing ${entry}`);
    const newPut = await request(srv, '/api/layout?builtins=2', {
      method: 'PUT',
      body: { revision: newRead.body.revision, tabs: newRead.body.tabs, hidden: [] },
    });
    assert.equal(newPut.status, 200, newPut.text);
    assert.deepEqual(newPut.body.tabs, newRead.body.tabs, 'the new phone saves all 13 entries it read');

    const oldRead2 = await request(srv, '/api/layout');
    assert.deepEqual(oldRead2.body.tabs, tabs);
    const oldPut2 = await request(srv, '/api/layout', {
      method: 'PUT',
      body: { revision: oldRead2.body.revision, tabs: oldRead2.body.tabs, hidden: [] },
    });
    assert.equal(oldPut2.status, 200, oldPut2.text);
    const finalRead = await request(srv, '/api/layout?builtins=2');
    assert.equal(finalRead.body.tabs.length, 13);
    for (const entry of tabs) assert.ok(finalRead.body.tabs.includes(entry), `missing ${entry}`);
    const tooMany = await request(srv, '/api/layout', {
      method: 'PUT',
      body: { revision: finalRead.body.revision, tabs: ['feed', 'todo', 'ideas', 'goals', 'library', ...apps.map((one) => `app:${one.id}`)], hidden: [], },
    });
    assert.equal(tooMany.status, 400, 'an old phone cannot send todo');
  } finally {
    await srv.cleanup();
  }
});

test('LOW-3: a crash after saving the video file and before marking done does not download and store it twice', async () => {
  const fake = await startFakeOpenRouter();
  const first = await boot(fake);
  try {
    await putKey(first.srv);
    const done = await makeDoneVideo(first.srv);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.files.length, 1);
    const filesAtDone = fake.counts.files;
    await first.srv.stop();
    const db = new DatabaseSync(path.join(first.dir, 'my-apps.db'));
    const row = db.prepare('SELECT remote_id FROM media_jobs WHERE id = ?').get(done.id);
    db.prepare("UPDATE media_jobs SET status = 'running', download_url = ?, finished_at = NULL, failure = NULL, note = NULL WHERE id = ?")
      .run(`${fake.origin}/api/v1/videos/files/${row.remote_id}`, done.id);
    db.close();
    const second = await boot(fake, { dir: first.dir });
    try {
      const again = await waitJob(second.srv, done.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 9000);
      assert.equal(again.status, 'done', JSON.stringify(again));
      assert.equal(again.files.length, 1, 'the same paid file is listed once');
      assert.equal(fake.counts.files, filesAtDone, 'the file is not downloaded a second time');
      assert.equal(fake.counts.videos, 1);
      assert.equal(fake.paidJobs(), 1);
      assert.equal(again.realCostUsd, 0.16);
    } finally {
      await second.srv.cleanup();
    }
  } finally {
    await fake.close();
    fs.rmSync(first.dir, { recursive: true, force: true });
  }
});

test('LOW-4: left-over key temp files are deleted at start before anything else', async () => {
  const fake = await startFakeOpenRouter();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixes6c-keytmp-'));
  const leftover = path.join(dir, `openrouter.key.tmp-${randomUUID()}`);
  fs.writeFileSync(leftover, TEST_KEY, { mode: 0o600 });
  const { srv } = await boot(fake, { dir });
  try {
    const key = await request(srv, '/api/media/key');
    assert.equal(key.status, 200, key.text);
    assert.equal(fs.existsSync(leftover), false, 'the left-over key temp file is removed at start');
  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('money: every remaining free and paid place follows the one rule', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const spent = async () => (await request(srv, '/api/media/settings')).body.spentToday;

    // A clear 4xx refusal at video start is free.
    fake.videoHandler = async () => ({ status: 400, body: { error: { code: 'bad_request', message: 'no video' } } });
    const refused = await postJob(srv, { kind: 'video', prompt: 'video start refused', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, refused.body.job.id)).status, 200);
    const refusedDone = await waitJob(srv, refused.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(refusedDone.status, 'failed', JSON.stringify(refusedDone));
    assert.ok(refusedDone.failure.includes('It costs nothing.'), refusedDone.failure);
    assert.equal(refusedDone.mayHaveCost, false);
    assert.equal(await spent(), 0, 'a 4xx refusal is free');

    // A 500 at video start counts the estimate and says may have cost.
    fake.videoHandler = async () => ({ status: 500, body: { error: { code: 'server_error', message: 'down' } } });
    const broke = await postJob(srv, { kind: 'video', prompt: 'video start 500', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, broke.body.job.id)).status, 200);
    const brokeDone = await waitJob(srv, broke.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(brokeDone.status, 'failed', JSON.stringify(brokeDone));
    assert.equal(brokeDone.mayHaveCost, true, JSON.stringify(brokeDone));
    assert.equal(brokeDone.realCostUsd, null);
    assert.ok(brokeDone.failure.includes('may have cost about 0.32 USD'), brokeDone.failure);
    assert.equal(await spent(), 0.32);
    fake.videoHandler = null;

    // A paid video whose file cannot be loaded after a non-retry failure still shows its paid cost.
    fake.pollHandler = async () => ({
      status: 200,
      body: {
        status: 'completed',
        unsigned_urls: [`${fake.origin}/api/v1/videos/files/not-a-video`],
        usage: { cost: 0.16 },
      },
    });
    fake.videoBytes = Buffer.from('this is not a video');
    const badFile = await postJob(srv, { kind: 'video', prompt: 'bad video file', seconds: 4, shape: '16:9' });
    assert.equal((await confirm(srv, badFile.body.job.id)).status, 200);
    const badFileDone = await waitJob(srv, badFile.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
    assert.equal(badFileDone.status, 'failed', JSON.stringify(badFileDone));
    assert.equal(badFileDone.realCostUsd, 0.16);
    assert.ok(badFileDone.failure.includes('It cost 0.16 USD'), badFileDone.failure);
    assert.equal(await spent(), 0.48);
    fake.pollHandler = null;
    fake.videoBytes = TINY_MP4;

  } finally {
    await srv.cleanup();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('money: a sent-before video body failure and an unknown poll status follow the one rule', async () => {
  const fake = await startFakeOpenRouter();
  fake.videoMode = 'hang';
  const first = await boot(fake);
  try {
    await putKey(first.srv);
    const picture = await makeDonePicture(first.srv);
    const fileId = picture.files[0].id;
    const made = await postJob(first.srv, {
      kind: 'video', prompt: 'sent before input deleted', seconds: 4, shape: '16:9', inputs: [fileId],
    });
    assert.equal(made.status, 201, made.text);
    const id = made.body.job.id;
    assert.equal((await confirm(first.srv, id)).status, 200);
    const sent = await waitFor(() => fake.counts.videos === 1, 3000);
    assert.equal(sent, true);
    assert.equal((await request(first.srv, `/api/media/${fileId}`, { method: 'DELETE' })).status, 200);
    await first.srv.stop();
    fake.videoMode = 'normal';
    const second = await boot(fake, { dir: first.dir });
    try {
      const failed = await waitJob(second.srv, id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(failed.status, 'failed', JSON.stringify(failed));
      assert.ok(failed.failure.includes('An input picture could not be read'), failed.failure);
      assert.ok(failed.failure.includes('may have cost about 0.32 USD'), failed.failure);
      assert.equal(failed.realCostUsd, null);
      assert.equal(failed.mayHaveCost, true);
      assert.equal(fake.counts.videos, 1, 'a sent-before job is not sent again after its input is gone');
      assert.equal((await request(second.srv, '/api/media/settings')).body.spentToday, 0.33);

      fake.pollHandler = async () => ({ status: 200, body: { status: 'mystery', usage: {} } });
      const unknown = await postJob(second.srv, { kind: 'video', prompt: 'unknown poll status', seconds: 4, shape: '16:9' });
      assert.equal((await confirm(second.srv, unknown.body.job.id)).status, 200);
      const unknownDone = await waitJob(second.srv, unknown.body.job.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status));
      assert.equal(unknownDone.status, 'failed', JSON.stringify(unknownDone));
      assert.ok(unknownDone.failure.includes('unknown status'), unknownDone.failure);
      assert.ok(unknownDone.failure.includes('may have cost about 0.32 USD'), unknownDone.failure);
      assert.equal(unknownDone.realCostUsd, null);
      assert.equal(unknownDone.mayHaveCost, true);
      assert.equal((await request(second.srv, '/api/media/settings')).body.spentToday, 0.65);
    } finally {
      await second.srv.cleanup();
    }
  } finally {
    await fake.close();
    fs.rmSync(first.dir, { recursive: true, force: true });
  }
});

test('money: a picture request that cannot be prepared before sending costs nothing', async () => {
  const fake = await startFakeOpenRouter();
  const first = await boot(fake);
  try {
    await putKey(first.srv);
    await request(first.srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 0 } });
    const made = await postJob(first.srv, { kind: 'picture', prompt: 'cannot prepare', size: '1K', shape: '1:1' });
    assert.equal(made.status, 201, made.text);
    const id = made.body.job.id;
    assert.equal(made.body.job.status, 'waiting');
    assert.equal((await request(first.srv, '/api/media/key', { method: 'DELETE' })).status, 200);
    await first.srv.stop();
    const db = new DatabaseSync(path.join(first.dir, 'my-apps.db'));
    db.prepare("UPDATE media_jobs SET status = 'queued', confirmed_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
    db.close();
    const second = await boot(fake, { dir: first.dir });
    try {
      const failed = await waitJob(second.srv, id);
      assert.equal(failed.status, 'failed', JSON.stringify(failed));
      assert.ok(failed.failure.includes('No OpenRouter key'), failed.failure);
      assert.ok(failed.failure.includes('It costs nothing'), failed.failure);
      assert.equal(failed.mayHaveCost, false);
      assert.equal(failed.realCostUsd, null);
      assert.equal(fake.counts.images, 0, 'nothing was sent');
    } finally {
      await second.srv.cleanup();
    }
  } finally {
    await fake.close();
    fs.rmSync(first.dir, { recursive: true, force: true });
  }
});
