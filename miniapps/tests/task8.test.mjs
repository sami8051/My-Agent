// Task 8: models that need a picture, and the price of editing a picture.
// Tests go through the real HTTP server and the MCP tools with the local fake OpenRouter.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeOpenRouter, TEST_KEY, TINY_PNG } from './openrouter-fake.mjs';
import { startServer, PHONE_KEY, MCP_KEY } from './helpers.mjs';

const outputs = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot(fake, env = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-task8-'));
  const srv = await startServer({
    dir,
    env: { OPENROUTER_ORIGIN: fake.origin, MEDIA_POLL_MS: '25', MEDIA_POLL_MAX_MS: '10000', ...env },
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
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return { srv, dir, request, tool, close };
}

async function putKey(request, key = TEST_KEY) {
  return request('/api/media/key', { method: 'PUT', body: { key } });
}

async function upload(srv, bytes = TINY_PNG, contentType = 'image/png') {
  const res = await fetch(`${srv.base}/api/media/uploads`, {
    method: 'POST',
    headers: { authorization: `Bearer ${PHONE_KEY}`, 'content-type': contentType },
    body: bytes,
  });
  const text = await res.text();
  outputs.push(text);
  return { status: res.status, body: text === '' ? null : JSON.parse(text) };
}

async function getJob(request, id) {
  const res = await request(`/api/media/jobs/${id}`);
  return res.body ? res.body.job : null;
}

async function waitJob(request, id, done = (job) => ['done', 'failed', 'stopped', 'unknown', 'waiting'].includes(job.status), timeout = 8000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    const job = await getJob(request, id);
    if (job && done(job)) return job;
    await sleep(15);
  }
  const last = await getJob(request, id);
  throw new Error(`job ${id} did not settle: ${JSON.stringify(last)}`);
}

function createdMs() {
  return Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60;
}

function addModalityModels(fake) {
  fake.videoModels.push(
    {
      id: 'tbc/mischief-1',
      name: 'Mischief 1',
      created: createdMs(),
      supported_durations: [4, 8],
      supported_resolutions: ['720p'],
      default_resolution: '720p',
      supported_aspect_ratios: ['16:9'],
      supported_frame_images: [],
      supported_tasks: ['image_to_video'],
      generate_audio: false,
      required_input_modalities: ['text', 'image'],
      input_modalities: [{ type: 'text' }, { type: 'image' }],
      pricing_skus: { '720p': '0.10' },
    },
    {
      id: 'test/needs-audio',
      name: 'Needs Audio',
      created: createdMs(),
      supported_durations: [4],
      supported_resolutions: ['720p'],
      supported_aspect_ratios: ['16:9'],
      supported_frame_images: [],
      supported_tasks: ['text_to_video'],
      generate_audio: false,
      required_input_modalities: ['text', 'audio'],
      input_modalities: [{ type: 'text' }, { type: 'audio' }],
      pricing_skus: { '720p': '0.10' },
    },
    {
      id: 'test/needs-video-video',
      name: 'Needs Video Input',
      created: createdMs(),
      supported_durations: [4],
      supported_resolutions: ['720p'],
      supported_aspect_ratios: ['16:9'],
      supported_frame_images: [],
      supported_tasks: ['text_to_video'],
      generate_audio: false,
      required_input_modalities: ['video'],
      input_modalities: [{ type: 'text' }, { type: 'video' }],
      pricing_skus: { '720p': '0.10' },
    },
    {
      id: 'test/no-modalities-video',
      name: 'No Modalities Video',
      created: createdMs(),
      supported_durations: [4],
      supported_resolutions: ['720p'],
      supported_aspect_ratios: ['16:9'],
      supported_frame_images: [],
      supported_tasks: ['text_to_video'],
      generate_audio: false,
      input_modalities: [{ type: 'text' }],
      pricing_skus: { '720p': '0.10' },
    },
  );
  fake.imageModels.push(
    {
      id: 'test/needs-input-picture',
      name: 'Needs Input Picture',
      created: createdMs(),
      required_input_modalities: ['text', 'image'],
      supported_parameters: {
        resolution: { type: 'enum', values: ['1K'] },
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
        input_references: { type: 'range', min: 1, max: 3 },
      },
      endpoints: '/api/v1/images/models/test/needs-input-picture/endpoints',
    },
    {
      id: 'test/no-field-picture',
      name: 'No Field Picture',
      created: createdMs(),
      supported_parameters: {
        resolution: { type: 'enum', values: ['1K'] },
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
      },
      endpoints: '/api/v1/images/models/test/no-field-picture/endpoints',
    },
    {
      id: 'test/needs-video-picture',
      name: 'Needs Video Picture',
      created: createdMs(),
      required_input_modalities: ['text', 'video'],
      supported_parameters: {
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
      },
      endpoints: '/api/v1/images/models/test/needs-video-picture/endpoints',
    },
  );
  fake.imageEndpoints['/api/v1/images/models/test/needs-input-picture/endpoints'] = {
    endpoints: [{ provider_slug: 'in', pricing: [
      { billable: 'output_image', unit: 'image', cost_usd: 0.01 },
      { billable: 'input_image', unit: 'image', cost_usd: 0.01 },
    ] }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/no-field-picture/endpoints'] = {
    endpoints: [{ provider_slug: 'nf', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.01 }] }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/needs-video-picture/endpoints'] = {
    endpoints: [{ provider_slug: 'nv', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.01 }] }],
  };
}

test('models that need a picture: flag, unusable left out, estimate/create/confirm refuse free, MCP list, default note', async () => {
  const fake = await startFakeOpenRouter();
  addModalityModels(fake);
  const { srv, request, tool, close } = await boot(fake);
  try {
    assert.equal((await putKey(request)).status, 200);

    // Clean video list: needsPicture flag, unusable kinds left out, missing field as today.
    const videos = await request('/api/media/models?kind=video');
    assert.equal(videos.status, 200, videos.text);
    const vIds = videos.body.models.map((one) => one.id);
    assert.ok(vIds.includes('tbc/mischief-1'));
    assert.equal(vIds.includes('test/needs-audio'), false, 'audio input is not usable and left out');
    assert.equal(vIds.includes('test/needs-video-video'), false, 'video input is not usable and left out');
    assert.ok(vIds.includes('test/no-modalities-video'), 'missing field works as today');
    const mischief = videos.body.models.find((one) => one.id === 'tbc/mischief-1');
    assert.equal(mischief.needsPicture, true);
    const plainVideo = videos.body.models.find((one) => one.id === 'meta/muse-video-2');
    assert.equal(plainVideo.needsPicture, false);
    const noFieldVideo = videos.body.models.find((one) => one.id === 'test/no-modalities-video');
    assert.equal(noFieldVideo.needsPicture, false);

    // Clean picture list too.
    const pictures = await request('/api/media/models?kind=picture');
    assert.equal(pictures.status, 200, pictures.text);
    const pIds = pictures.body.models.map((one) => one.id);
    assert.ok(pIds.includes('test/needs-input-picture'));
    assert.ok(pIds.includes('test/no-field-picture'));
    assert.equal(pIds.includes('test/needs-video-picture'), false, 'video input is not usable and left out');
    assert.equal(pictures.body.models.find((one) => one.id === 'test/needs-input-picture').needsPicture, true);
    assert.equal(pictures.body.models.find((one) => one.id === 'test/no-field-picture').needsPicture, false);
    assert.equal(pictures.body.models.find((one) => one.id === 'meta/muse-image-2').needsPicture, false);

    // The assistant's model list says it, and leaves unusable models out.
    const found = await tool('media_models', { search: 'mischief' });
    assert.equal(found.isError, false, found.text);
    assert.equal(found.data.models[0].id, 'tbc/mischief-1');
    assert.equal(found.data.models[0].needsPicture, true);
    const noAudio = await tool('media_models', { search: 'needs-audio' });
    assert.equal(noAudio.data.total, 0);
    const noVideoInput = await tool('media_models', { search: 'needs-video' });
    assert.equal(noVideoInput.data.total, 0);
    const tools = await request('/mcp', {
      method: 'POST', key: MCP_KEY,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    const modelsTool = tools.body.result.tools.find((one) => one.name === 'media_models');
    assert.ok(modelsTool.description.includes('needsPicture'), 'media_models description says needsPicture');

    const uploaded = await upload(srv);
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    const uploadId = uploaded.body.upload.id;

    // Estimate refuses a model that needs a picture without one: plain 400, costs nothing.
    const beforeCounts = JSON.stringify(fake.counts);
    const estRefused = await request('/api/media/estimate', {
      method: 'POST', body: { kind: 'video', model: 'tbc/mischief-1', prompt: 'a cat', seconds: 4 },
    });
    assert.equal(estRefused.status, 400, estRefused.text);
    assert.ok(estRefused.body.error.includes('picture'), estRefused.text);
    const picEstRefused = await request('/api/media/estimate', {
      method: 'POST', body: { kind: 'picture', model: 'test/needs-input-picture', prompt: 'a cat' },
    });
    assert.equal(picEstRefused.status, 400, picEstRefused.text);
    assert.ok(picEstRefused.body.error.includes('picture'), picEstRefused.text);
    assert.equal(JSON.stringify(fake.counts), beforeCounts, 'a refused estimate calls OpenRouter for nothing new');

    // With a picture the same model is accepted.
    const estOk = await request('/api/media/estimate', {
      method: 'POST', body: { kind: 'video', model: 'tbc/mischief-1', prompt: 'a cat', seconds: 4, inputs: [uploadId] },
    });
    assert.equal(estOk.status, 200, estOk.text);
    assert.equal(estOk.body.estimateUsd, 0.4);
    const picEstOk = await request('/api/media/estimate', {
      method: 'POST', body: { kind: 'picture', model: 'test/needs-input-picture', prompt: 'a cat', inputs: [uploadId] },
    });
    assert.equal(picEstOk.status, 200, picEstOk.text);
    assert.equal(picEstOk.body.estimateUsd, 0.02);

    // Create refuses without a picture, makes no job and costs nothing.
    const jobsBefore = (await request('/api/media/jobs')).body.jobs.length;
    const createdRefused = await request('/api/media/jobs', {
      method: 'POST', body: { clientId: randomUUID(), kind: 'video', model: 'tbc/mischief-1', prompt: 'a cat', seconds: 4 },
    });
    assert.equal(createdRefused.status, 400, createdRefused.text);
    assert.ok(createdRefused.body.error.includes('picture'), createdRefused.text);
    const picCreatedRefused = await request('/api/media/jobs', {
      method: 'POST', body: { clientId: randomUUID(), kind: 'picture', model: 'test/needs-input-picture', prompt: 'a cat' },
    });
    assert.equal(picCreatedRefused.status, 400, picCreatedRefused.text);
    assert.ok(picCreatedRefused.body.error.includes('picture'), picCreatedRefused.text);
    assert.equal((await request('/api/media/jobs')).body.jobs.length, jobsBefore);
    assert.equal(fake.counts.images, 0, 'no picture request was sent');
    assert.equal(fake.counts.videos, 0, 'no video request was sent');

    // MCP picture_make refuses the same model without a picture, and works with one.
    const mcpRefused = await tool('picture_make', { prompt: 'a cat', model: 'test/needs-input-picture' });
    assert.equal(mcpRefused.isError, true, mcpRefused.text);
    assert.ok(mcpRefused.text.includes('picture'), mcpRefused.text);
    assert.equal(fake.counts.images, 0);
    const mcpOk = await tool('picture_make', { prompt: 'a cat', model: 'test/needs-input-picture', pictures: [uploadId] });
    assert.equal(mcpOk.isError, false, mcpOk.text);
    assert.equal(mcpOk.data.costUsd, 0.01);
    assert.equal(fake.counts.images, 1);

    // Missing field = as today: accepted text-only.
    const noFieldEst = await request('/api/media/estimate', {
      method: 'POST', body: { kind: 'video', model: 'test/no-modalities-video', prompt: 'a cat', seconds: 4 },
    });
    assert.equal(noFieldEst.status, 200, noFieldEst.text);
    const noFieldJob = await request('/api/media/jobs', {
      method: 'POST', body: { clientId: randomUUID(), kind: 'video', model: 'test/no-modalities-video', prompt: 'a cat', seconds: 4 },
    });
    assert.equal(noFieldJob.status, 201, noFieldJob.text);
    assert.equal(noFieldJob.body.job.status, 'waiting');
    await request(`/api/media/jobs/${noFieldJob.body.job.id}/stop`, { method: 'POST' });

    // A default model that needs a picture is allowed only with a clear note.
    const patched = await request('/api/media/settings', { method: 'PATCH', body: { defaultVideoModel: 'tbc/mischief-1' } });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.body.defaultVideoModel, 'tbc/mischief-1');
    assert.equal(typeof patched.body.note, 'string', patched.text);
    assert.ok(patched.body.note.includes('tbc/mischief-1'), patched.body.note);
    assert.ok(patched.body.note.includes('picture'), patched.body.note);
    const settingsView = await request('/api/media/settings');
    assert.equal(settingsView.status, 200);
    assert.equal(settingsView.body.defaultVideoModel, 'tbc/mischief-1');
    assert.ok(typeof settingsView.body.note === 'string' && settingsView.body.note.includes('picture'));
    // Text-only video with that default is refused.
    const defaultRefused = await tool('video_make', { prompt: 'a cat in a hat', seconds: 4 });
    assert.equal(defaultRefused.isError, true, defaultRefused.text);
    assert.ok(defaultRefused.text.includes('picture'), defaultRefused.text);
    // With a picture it waits for the owner as usual.
    const defaultOk = await tool('video_make', { prompt: 'a cat in a hat', seconds: 4, picture: uploadId });
    assert.equal(defaultOk.isError, false, defaultOk.text);
    assert.equal(defaultOk.data.status, 'waiting');
    assert.equal(defaultOk.data.model, 'tbc/mischief-1');
    await request(`/api/media/jobs/${defaultOk.data.jobId}/stop`, { method: 'POST' });
    // An unusable model cannot become the default.
    const badDefault = await request('/api/media/settings', { method: 'PATCH', body: { defaultVideoModel: 'test/needs-audio' } });
    assert.equal(badDefault.status, 400, badDefault.text);
    assert.ok(badDefault.body.error.includes('not offered'), badDefault.text);
    // Back to a plain default has no note.
    const back = await request('/api/media/settings', { method: 'PATCH', body: { defaultVideoModel: 'meta/muse-video-2' } });
    assert.equal(back.status, 200, back.text);
    assert.equal(back.body.note, null);

    // Confirm refuses when the model needs a picture at confirm time: plain 400, job failed, costs nothing.
    const waiting = await tool('video_make', { prompt: 'a calm sea', seconds: 8 });
    assert.equal(waiting.isError, false, waiting.text);
    assert.equal(waiting.data.status, 'waiting');
    const waitingJob = await getJob(request, waiting.data.jobId);
    assert.equal(waitingJob.estimateUsd, 0.64);
    const metaModel = fake.videoModels.find((one) => one.id === 'meta/muse-video-2');
    metaModel.required_input_modalities = ['text', 'image'];
    const spendBefore = await request('/api/media/settings');
    assert.equal(spendBefore.body.spentToday, 0.01, 'only the one earlier picture was billed');
    const confirmRefused = await request(`/api/media/jobs/${waiting.data.jobId}/confirm`, {
      method: 'POST', body: { estimate: 0.64 },
    });
    assert.equal(confirmRefused.status, 400, confirmRefused.text);
    assert.ok(confirmRefused.body.error.includes('picture'), confirmRefused.text);
    assert.ok(confirmRefused.body.error.includes('costs nothing'), confirmRefused.text);
    assert.equal(fake.counts.videos, 0, 'no video request was sent');
    const failedJob = await getJob(request, waiting.data.jobId);
    assert.equal(failedJob.status, 'failed', JSON.stringify(failedJob));
    assert.ok(failedJob.failure.includes('picture'), failedJob.failure);
    assert.ok(failedJob.failure.includes('costs nothing'), failedJob.failure);
    const spendAfter = await request('/api/media/settings');
    assert.equal(spendAfter.body.spentToday, 0.01, 'the refused confirm costs nothing');
    assert.equal(spendAfter.body.spentThisMonth, 0.01);
  } finally {
    await close();
  }
});

function addEditPriceModels(fake) {
  fake.imageModels.push(
    {
      id: 'test/edit-flat',
      name: 'Flat Edit',
      created: createdMs(),
      supported_parameters: {
        resolution: { type: 'enum', values: ['1K'] },
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
        input_references: { type: 'range', min: 1, max: 5 },
      },
      endpoints: '/api/v1/images/models/test/edit-flat/endpoints',
    },
    {
      id: 'test/edit-unreadable-token',
      name: 'Unreadable Token Input',
      created: createdMs(),
      supported_parameters: {
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
        input_references: { type: 'range', min: 1, max: 5 },
      },
      endpoints: '/api/v1/images/models/test/edit-unreadable-token/endpoints',
    },
    {
      id: 'test/edit-unreadable-cost',
      name: 'Unreadable Cost Input',
      created: createdMs(),
      supported_parameters: {
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
        input_references: { type: 'range', min: 1, max: 5 },
      },
      endpoints: '/api/v1/images/models/test/edit-unreadable-cost/endpoints',
    },
    {
      id: 'test/edit-mixed',
      name: 'Mixed Endpoints',
      created: createdMs(),
      supported_parameters: {
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
        input_references: { type: 'range', min: 1, max: 5 },
      },
      endpoints: '/api/v1/images/models/test/edit-mixed/endpoints',
    },
  );
  fake.imageEndpoints['/api/v1/images/models/test/edit-flat/endpoints'] = {
    endpoints: [{ provider_slug: 'flat', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.01 }] }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/edit-unreadable-token/endpoints'] = {
    endpoints: [{ provider_slug: 'tok', pricing: [
      { billable: 'output_image', unit: 'image', cost_usd: 0.01 },
      { billable: 'input_image', unit: 'token', cost_usd: 0.00001 },
    ] }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/edit-unreadable-cost/endpoints'] = {
    endpoints: [{ provider_slug: 'noc', pricing: [
      { billable: 'output_image', unit: 'image', cost_usd: 0.01 },
      { billable: 'input_image', unit: 'image' },
    ] }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/edit-mixed/endpoints'] = {
    endpoints: [
      { provider_slug: 'a', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.05 }] },
      { provider_slug: 'b', pricing: [
        { billable: 'output_image', unit: 'image', cost_usd: 0.02 },
        { billable: 'input_image', unit: 'image', cost_usd: 0.01 },
      ] },
    ],
  };
}

test('price of editing a picture: output price when no input entry, unknown when an input entry cannot be read, dearest endpoint kept', async () => {
  const fake = await startFakeOpenRouter();
  addEditPriceModels(fake);
  const { srv, request, tool, close } = await boot(fake);
  try {
    assert.equal((await putKey(request)).status, 200);
    const uploaded = await upload(srv);
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    const uploadId = uploaded.body.upload.id;
    const fourInputs = [uploadId, uploadId, uploadId, uploadId];

    async function estimate(body) {
      const res = await request('/api/media/estimate', { method: 'POST', body });
      assert.equal(res.status, 200, res.text);
      return res.body;
    }

    // No input entry: the price is known and equals the output price.
    const flatEdit = await estimate({ kind: 'picture', model: 'test/edit-flat', prompt: 'make it bright', inputs: [uploadId] });
    assert.equal(flatEdit.known, true);
    assert.equal(flatEdit.estimateUsd, 0.01);
    assert.equal(flatEdit.priceText, 'about 0.01 USD a picture');
    assert.equal(flatEdit.needsConfirm, false);
    assert.equal(flatEdit.waitReason, null);
    const flatPlain = await estimate({ kind: 'picture', model: 'test/edit-flat', prompt: 'a dog' });
    assert.equal(flatPlain.estimateUsd, 0.01);

    // A real edit starts at once and is billed at 0.01, exactly as reported.
    const created = await request('/api/media/jobs', {
      method: 'POST', body: {
        clientId: randomUUID(), kind: 'picture', model: 'test/edit-flat', prompt: 'make it bright', inputs: [uploadId],
      },
    });
    assert.equal(created.status, 201, created.text);
    assert.ok(['queued', 'running', 'done'].includes(created.body.job.status), JSON.stringify(created.body.job));
    assert.equal(created.body.job.status === 'waiting', false, 'a known price within the limit starts at once');
    const done = await waitJob(request, created.body.job.id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.realCostUsd, 0.01);
    assert.equal(done.files.length, 1);
    const posted = fake.findRequests('POST', '/api/v1/images').at(-1);
    assert.equal(posted.body.input_references.length, 1);

    // Through the MCP tool too: the same edit is known and finishes at 0.01.
    const mcpEdit = await tool('picture_make', { prompt: 'make it warm', model: 'test/edit-flat', pictures: [uploadId] });
    assert.equal(mcpEdit.isError, false, mcpEdit.text);
    assert.equal(mcpEdit.data.costUsd, 0.01);
    assert.equal(mcpEdit.data.estimateUsd, 0.01);

    // An input entry that exists but cannot be read stays unknown.
    const tokenInput = await estimate({ kind: 'picture', model: 'test/edit-unreadable-token', prompt: 'edit', inputs: [uploadId] });
    assert.equal(tokenInput.known, false);
    assert.equal(tokenInput.estimateUsd, null);
    assert.equal(tokenInput.needsConfirm, true);
    assert.equal(tokenInput.waitReason, 'unknownPrice');
    const noCostInput = await estimate({ kind: 'picture', model: 'test/edit-unreadable-cost', prompt: 'edit', inputs: [uploadId] });
    assert.equal(noCostInput.known, false);
    assert.equal(noCostInput.estimateUsd, null);
    assert.equal(noCostInput.needsConfirm, true);
    assert.equal(noCostInput.waitReason, 'unknownPrice');
    // Without an input picture the unreadable input entry does not apply.
    const tokenPlain = await estimate({ kind: 'picture', model: 'test/edit-unreadable-token', prompt: 'plain' });
    assert.equal(tokenPlain.known, true);
    assert.equal(tokenPlain.estimateUsd, 0.01);

    // Dearest endpoint rule across an output-only endpoint and an endpoint with input price.
    const mixedPlain = await estimate({ kind: 'picture', model: 'test/edit-mixed', prompt: 'plain' });
    assert.equal(mixedPlain.estimateUsd, 0.05, 'dearest output');
    const mixedOne = await estimate({ kind: 'picture', model: 'test/edit-mixed', prompt: 'edit', inputs: [uploadId] });
    assert.equal(mixedOne.estimateUsd, 0.05, 'a 0.05 against b 0.03');
    const mixedFour = await estimate({ kind: 'picture', model: 'test/edit-mixed', prompt: 'edit', inputs: fourInputs });
    assert.equal(mixedFour.estimateUsd, 0.06, 'a 0.05 against b 0.02 + 4 * 0.01');

    // A model with an input entry still adds the input price (unchanged rule).
    const withReference = await estimate({
      kind: 'picture', model: 'meta/muse-image-2', prompt: 'edit', size: '2K', shape: '16:9', inputs: [uploadId],
    });
    assert.equal(withReference.estimateUsd, 0.036, 'output plus input_reference picture');

    // Unknown price for an edit still waits for the owner and sends nothing by itself.
    const unknownJob = await request('/api/media/jobs', {
      method: 'POST', body: {
        clientId: randomUUID(), kind: 'picture', model: 'test/edit-unreadable-token', prompt: 'edit', inputs: [uploadId],
      },
    });
    assert.equal(unknownJob.status, 201, unknownJob.text);
    assert.equal(unknownJob.body.job.status, 'waiting');
    assert.equal(unknownJob.body.job.waitReason, 'unknownPrice');
    await request(`/api/media/jobs/${unknownJob.body.job.id}/stop`, { method: 'POST' });
  } finally {
    await close();
  }
});

test('no test key leaked in collected answers', () => {
  assert.equal(outputs.some((text) => text.includes(TEST_KEY)), false);
});
