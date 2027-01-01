import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  startFakeOpenRouter, TEST_KEY, WRONG_KEY, TINY_PNG, TINY_JPEG, TINY_WEBP, TINY_GIF, TINY_MP4, NOT_A_PICTURE, SVG_BYTES,
} from './openrouter-fake.mjs';
import { startServer, PHONE_KEY, PHONE_KEY_SHA256, MCP_KEY, VALID_HTML } from './helpers.mjs';

const outputs = [];
const sessions = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot(fake, env = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-media-'));
  const srv = await startServer({
    dir,
    env: { OPENROUTER_ORIGIN: fake.origin, MEDIA_POLL_MS: '25', MEDIA_POLL_MAX_MS: '10000', ...env },
  });
  sessions.push(srv);
  return { srv, dir };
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

async function waitJob(srv, id, done = (job) => ['done', 'failed', 'stopped', 'unknown', 'waiting'].includes(job.status), timeout = 6000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    const job = await getJob(srv, id);
    if (job && done(job)) return job;
    await sleep(15);
  }
  const last = await getJob(srv, id);
  throw new Error(`job ${id} did not settle: ${JSON.stringify(last)}`);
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

function addPictureModels(fake) {
  fake.imageModels.push(
    {
      id: 'test/megapixel',
      name: 'Megapixel Picture',
      created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
      supported_parameters: {
        resolution: { type: 'enum', values: ['1K', '2K'] },
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 2 },
      },
      endpoints: '/api/v1/images/models/test/megapixel/endpoints',
    },
    {
      id: 'test/input-mp',
      name: 'Input Megapixel',
      created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
      supported_parameters: {
        resolution: { type: 'enum', values: ['1K'] },
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
        input_references: { type: 'range', min: 1, max: 3 },
      },
      endpoints: '/api/v1/images/models/test/input-mp/endpoints',
    },
    {
      id: 'test/token-price',
      name: 'Token Price Picture',
      created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
      supported_parameters: {
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 2 },
      },
      endpoints: '/api/v1/images/models/test/token-price/endpoints',
    },
    {
      id: 'test/weird-unit',
      name: 'Weird Unit Picture',
      created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
      supported_parameters: {
        aspect_ratio: { type: 'enum', values: ['1:1'] },
        n: { type: 'range', min: 1, max: 1 },
      },
      endpoints: '/api/v1/images/models/test/weird-unit/endpoints',
    },
  );
  fake.imageEndpoints['/api/v1/images/models/test/megapixel/endpoints'] = {
    endpoints: [{ provider_slug: 'mp', pricing: [{ billable: 'output_image', unit: 'megapixel', cost_usd: 0.01 }] }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/input-mp/endpoints'] = {
    endpoints: [{
      provider_slug: 'inmp',
      pricing: [
        { billable: 'output_image', unit: 'image', cost_usd: 0.01 },
        { billable: 'input_image', unit: 'megapixel', cost_usd: 0.02 },
      ],
    }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/token-price/endpoints'] = {
    endpoints: [{ provider_slug: 'tok', pricing: [{ billable: 'output_image', unit: 'token', cost_usd: 0.00001 }] }],
  };
  fake.imageEndpoints['/api/v1/images/models/test/weird-unit/endpoints'] = {
    endpoints: [{ provider_slug: 'weird', pricing: [{ billable: 'output_image', unit: 'request', cost_usd: 0.01 }] }],
  };
}

function addVideoModels(fake) {
  fake.videoModels.push(
    {
      id: 'test/prices-video',
      name: 'Prices Video',
      created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
      supported_durations: [4, 10],
      supported_resolutions: ['720p', '1080p'],
      supported_aspect_ratios: ['16:9'],
      supported_frame_images: [],
      supported_tasks: ['text_to_video'],
      generate_audio: true,
      required_input_modalities: [],
      input_modalities: [{ type: 'text' }, { type: 'image' }],
      pricing_skus: {
        '720p': '0.08',
        '1080p': '0.12',
        '720p_audio_cents': '10',
        'image_to_video_720p': '0.20',
      },
    },
    {
      id: 'test/token-video',
      name: 'Token Video',
      created: Math.floor(Date.now() / 1000) - 100 * 24 * 60 * 60,
      supported_durations: [4],
      supported_resolutions: ['720p'],
      supported_aspect_ratios: ['16:9'],
      supported_frame_images: [],
      supported_tasks: ['text_to_video'],
      generate_audio: null,
      required_input_modalities: [],
      input_modalities: [{ type: 'text' }],
      pricing_skus: { '720p_token': '1' },
    },
  );
}

test('settings, key safety, models with every price unit and model cleaning', async () => {
  const fake = await startFakeOpenRouter();
  addPictureModels(fake);
  addVideoModels(fake);
  const { srv, dir } = await boot(fake);
  try {
    // Settings defaults.
    const settings = await request(srv, '/api/media/settings');
    assert.equal(settings.status, 200);
    assert.equal(settings.body.defaultPictureModel, 'meta/muse-image-2');
    assert.equal(settings.body.defaultVideoModel, 'meta/muse-video-2');
    assert.equal(settings.body.dailyLimitUsd, 1);
    assert.equal(settings.body.monthlyLimitUsd, 10);
    assert.equal(settings.body.spentToday, 0);
    assert.equal(settings.body.spentThisMonth, 0);
    assert.equal((await request(srv, '/api/media/settings', { method: 'PATCH', body: { extra: 1 } })).status, 400);
    const badDefault = await request(srv, '/api/media/settings', { method: 'PATCH', body: { defaultPictureModel: 'gone/model' } });
    assert.equal(badDefault.status, 400);
    assert.ok(badDefault.body.error.includes('meta/muse-image-2'));
    const patched = await request(srv, '/api/media/settings', { method: 'PATCH', body: { dailyLimitUsd: 0.02, monthlyLimitUsd: 2 } });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.dailyLimitUsd, 0.02);

    // Key route: only four fields, wrong key refused, never in answers or SQLite.
    const keyBefore = await request(srv, '/api/media/key');
    assert.deepEqual(Object.keys(keyBefore.body).sort(), ['checkedAt', 'connect', 'limit', 'remaining', 'set']);
    assert.equal(keyBefore.body.set, false);
    assert.equal(keyBefore.body.connect, false);
    const wrong = await putKey(srv, WRONG_KEY);
    assert.equal(wrong.status, 401);
    assert.ok(!wrong.text.includes(WRONG_KEY));
    assert.equal((await request(srv, '/api/media/key')).body.set, false);
    assert.equal(existsSync(path.join(dir, 'openrouter.key')), false);

    const saved = await putKey(srv);
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.set, true);
    assert.equal(saved.body.limit, 5);
    assert.equal(saved.body.remaining, 4.5);
    assert.equal(typeof saved.body.checkedAt, 'string');
    assert.deepEqual(Object.keys(saved.body).sort(), ['checkedAt', 'connect', 'limit', 'remaining', 'set']);
    assert.ok(!saved.text.includes(TEST_KEY));
    assert.ok(!saved.text.includes('SECRET-LABEL'));
    const keyFile = path.join(dir, 'openrouter.key');
    assert.ok(existsSync(keyFile));
    if (process.platform !== 'win32') assert.equal(statSync(keyFile).mode & 0o777, 0o600);
    for (const entry of readdirSync(dir)) {
      if (entry === 'openrouter.key' || entry === 'media') continue;
      const full = path.join(dir, entry);
      if (!statSync(full).isFile()) continue;
      const bytes = readFileSync(full);
      assert.equal(bytes.includes(Buffer.from(TEST_KEY)), false, `${entry} must not hold the key`);
    }
    const removed = await request(srv, '/api/media/key', { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.set, false);
    assert.equal(existsSync(keyFile), false);
    await putKey(srv);

    // Picture model list: no key sent, cached, cleaned fields.
    const models = await request(srv, '/api/media/models?kind=picture');
    assert.equal(models.status, 200, models.text);
    assert.equal(models.body.kind, 'picture');
    const meta = models.body.models.find((one) => one.id === 'meta/muse-image-2');
    assert.ok(meta);
    assert.equal(meta.name, 'Muse Image 2');
    assert.equal(meta.takesPictures, true);
    assert.equal(meta.firstFrame, false);
    assert.equal(meta.new, true);
    assert.equal(meta.price.known, true);
    assert.equal(meta.price.perPicture, 0.05);
    assert.ok(meta.priceText.includes('0.05 USD'));
    assert.deepEqual(meta.choices.resolutions, ['1K', '2K', '4K']);
    assert.deepEqual(meta.choices.aspectRatios, ['1:1', '16:9', '9:16']);
    assert.equal(meta.choices.maxCount, 4);
    assert.equal(meta.choices.maxInputPictures, 10);
    const edit = models.body.models.find((one) => one.id === 'test/edit-image');
    assert.equal(edit.new, false);
    assert.equal(edit.price.perPicture, 0.02);
    assert.equal(edit.choices.maxInputPictures, 5);
    const modelGets = fake.findRequests('GET', '/api/v1/images/models');
    assert.ok(modelGets.length >= 1);
    for (const one of modelGets) assert.equal(one.headers.authorization, undefined);
    const endpointGets = fake.findRequests('GET', '/endpoints');
    assert.ok(endpointGets.length >= 5);
    for (const one of endpointGets) assert.equal(one.headers.authorization, undefined);
    const modelsAgain = await request(srv, '/api/media/models?kind=picture');
    assert.equal(modelsAgain.status, 200);
    assert.equal(fake.counts.imagesModels, 1, 'the model list is kept for 6 hours');
    assert.equal((await request(srv, '/api/media/models?kind=other')).status, 400);
    assert.equal((await request(srv, '/api/media/models')).status, 400);

    // Video model list and cleaning.
    const videoModels = await request(srv, '/api/media/models?kind=video');
    assert.equal(videoModels.status, 200, videoModels.text);
    const vmeta = videoModels.body.models.find((one) => one.id === 'meta/muse-video-2');
    assert.equal(vmeta.price.perSecond, 0.08);
    assert.equal(vmeta.price.exampleSeconds, 10);
    assert.equal(vmeta.price.exampleUsd, 0.8);
    assert.equal(vmeta.priceText, '10 seconds: about 0.80 USD');
    assert.equal(vmeta.takesPictures, true);
    assert.equal(vmeta.firstFrame, false);
    assert.equal(vmeta.new, true);
    assert.deepEqual(vmeta.choices.durations, [4, 8, 10]);
    assert.deepEqual(vmeta.choices.resolutions, ['720p']);
    const vframe = videoModels.body.models.find((one) => one.id === 'test/frame-video');
    assert.equal(vframe.takesPictures, true);
    assert.equal(vframe.firstFrame, true);
    assert.equal(vframe.new, false);
    assert.equal(vframe.price.perSecond, 0.12);
    assert.equal(vframe.price.exampleSeconds, 4);
    assert.equal(vframe.price.exampleUsd, 0.48);
    const vprices = videoModels.body.models.find((one) => one.id === 'test/prices-video');
    assert.equal(vprices.price.perSecond, 0.12, 'dearest sku that can apply without inputs');
    assert.equal(vprices.priceText, '10 seconds: about 1.20 USD');

    // Every picture price unit and choice. Use the estimate route.
    async function estimate(body) {
      const res = await request(srv, '/api/media/estimate', { method: 'POST', body });
      assert.equal(res.status, 200, res.text);
      return res.body;
    }
    const oneK = await estimate({ kind: 'picture', prompt: 'a dog', size: '1K' });
    assert.equal(oneK.estimateUsd, 0.012, 'dearest endpoint for the 1K variant');
    assert.equal(oneK.priceText, 'about 0.012 USD a picture');
    const twoK = await estimate({ kind: 'picture', prompt: 'a dog', size: '2K', shape: '16:9' });
    assert.equal(twoK.estimateUsd, 0.03, 'right variant for the size, dearest endpoint');
    const noSize = await estimate({ kind: 'picture', prompt: 'a dog' });
    assert.equal(noSize.estimateUsd, 0.05, 'unclear variant takes the dearest');
    const four = await estimate({ kind: 'picture', prompt: 'a dog', size: '1K', count: 4 });
    assert.equal(four.estimateUsd, 0.048);
    assert.equal(four.priceText, '4 pictures: about 0.048 USD');
    const megapixel = await estimate({ kind: 'picture', prompt: 'a dog', model: 'test/megapixel', size: '2K' });
    assert.equal(megapixel.estimateUsd, 0.04, 'megapixel price for 2K (4 megapixels)');
    const megapixel1k = await estimate({ kind: 'picture', prompt: 'a dog', model: 'test/megapixel', size: '1K' });
    assert.equal(megapixel1k.estimateUsd, 0.01);
    const uploaded = await upload(srv, TINY_PNG);
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    const editWithInput = await estimate({
      kind: 'picture', prompt: 'edit', size: '2K', shape: '16:9', inputs: [uploaded.body.upload.id],
    });
    assert.equal(editWithInput.estimateUsd, 0.036, 'output plus input_reference picture');
    const inputMp = await estimate({
      kind: 'picture', prompt: 'edit', model: 'test/input-mp', size: '1K', inputs: [uploaded.body.upload.id],
    });
    assert.equal(inputMp.estimateUsd, 0.03, 'output image plus input_image megapixel');
    const token = await estimate({ kind: 'picture', prompt: 'a dog', model: 'test/token-price' });
    assert.equal(token.known, false);
    assert.equal(token.estimateUsd, null);
    assert.equal(token.needsConfirm, true);
    assert.equal(token.waitReason, 'unknownPrice');
    const weird = await estimate({ kind: 'picture', prompt: 'a dog', model: 'test/weird-unit' });
    assert.equal(weird.known, false);
    assert.equal(weird.needsConfirm, true);
    const noPriceModel = await estimate({ kind: 'picture', prompt: 'a dog', model: 'test/moved' }).catch(() => null);
    assert.equal(noPriceModel, null);
    const unknownModel = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'picture', prompt: 'x', model: 'test/moved' } });
    assert.equal(unknownModel.status, 400);
    assert.ok(unknownModel.body.error.includes('meta/muse-image-2'));

    // Video prices: seconds, sound, resolution, inputs, cents, unknown token.
    const v10 = await estimate({ kind: 'video', prompt: 'sea', model: 'test/prices-video', seconds: 10, size: '720p', sound: false });
    assert.equal(v10.estimateUsd, 0.8);
    assert.equal(v10.priceText, '10 seconds: about 0.80 USD');
    assert.equal(v10.needsConfirm, true);
    assert.equal(v10.waitReason, 'video');
    const vSound = await estimate({ kind: 'video', prompt: 'sea', model: 'test/prices-video', seconds: 10, size: '720p', sound: true });
    assert.equal(vSound.estimateUsd, 1, 'cents sku is 0.10 USD a second and is the dearest');
    const v1080 = await estimate({ kind: 'video', prompt: 'sea', model: 'test/prices-video', seconds: 4, size: '1080p', sound: false });
    assert.equal(v1080.estimateUsd, 0.48);
    const vInput = await estimate({
      kind: 'video', prompt: 'sea', model: 'test/prices-video', seconds: 4, size: '720p', sound: false, inputs: [uploaded.body.upload.id],
    });
    assert.equal(vInput.estimateUsd, 0.8, 'input sku is dearest when inputs are given');
    const vToken = await estimate({ kind: 'video', prompt: 'sea', model: 'test/token-video', seconds: 4 });
    assert.equal(vToken.known, false);
    assert.equal(vToken.needsConfirm, true);
    // Video choices and bad choices name the offered ones.
    const badSeconds = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'video', prompt: 'x', seconds: 5 } });
    assert.equal(badSeconds.status, 400);
    assert.ok(badSeconds.body.error.includes('4, 8, 10'), badSeconds.text);
    const badSize = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'picture', prompt: 'x', size: '9K' } });
    assert.equal(badSize.status, 400);
    assert.ok(badSize.body.error.includes('1K, 2K, 4K'), badSize.text);
    const badShape = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'picture', prompt: 'x', shape: '99:1' } });
    assert.equal(badShape.status, 400);
    assert.ok(badShape.body.error.includes('1:1'), badShape.text);
    const badCount = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'picture', prompt: 'x', count: 5 } });
    assert.equal(badCount.status, 400);
    assert.ok(badCount.body.error.includes('1 to 4'), badCount.text);
    const badSound = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'video', prompt: 'x', model: 'test/frame-video', seconds: 4, sound: true } });
    assert.equal(badSound.status, 400);
    assert.ok(badSound.body.error.includes('sound'), badSound.text);
    const badFirstFrame = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'video', prompt: 'x', seconds: 4, firstFrame: uploaded.body.upload.id } });
    assert.equal(badFirstFrame.status, 400);
    assert.ok(badFirstFrame.body.error.includes('first frame'), badFirstFrame.text);
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pictures: Persian and long prompt, one, four, one of four failing, edits with upload and our own picture', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    // Persian and long prompt.
    const persian = 'یک گربهٔ نارنجی زیر باران روی پشت‌بام نشسته است و به ماه نگاه می‌کند. ';
    const longPrompt = persian + 'نور گرم و جزئیات دقیق. '.repeat(90);
    assert.ok(Array.from(longPrompt).length > 1000);
    const first = await postJob(srv, { kind: 'picture', prompt: longPrompt, size: '1K', shape: '1:1' });
    assert.equal(first.status, 201, first.text);
    assert.ok(['queued', 'running'].includes(first.body.job.status));
    const done = await waitJob(srv, first.body.job.id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.realCostUsd, 0.01);
    assert.equal(done.files.length, 1);
    assert.equal(done.files[0].type, 'image/png');
    assert.equal(done.files[0].name.endsWith('.png'), true);
    assert.equal(/[<>:"/\\|?*]/.test(done.files[0].name), false);
    const imagePosts = fake.findRequests('POST', '/api/v1/images');
    assert.equal(imagePosts.length, 1);
    assert.equal(imagePosts[0].body.prompt, longPrompt.trim());
    assert.equal(imagePosts[0].body.resolution, '1K');
    assert.equal(imagePosts[0].body.aspect_ratio, '1:1');
    assert.ok(!/[\u0000-\u001f]/.test(done.files[0].name));
    const file = await fetchFile(srv, done.files[0].id);
    assert.equal(file.status, 200);
    assert.deepEqual(file.buffer, TINY_PNG);
    assert.equal(file.headers.get('content-type'), 'image/png');
    assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(file.headers.get('accept-ranges'), 'bytes');
    assert.ok(file.headers.get('etag'));

    // Four pictures are four requests at most two at a time, one of four fails.
    let seen = 0;
    let active = 0;
    let maxActive = 0;
    fake.imageHandler = async (ctx) => {
      seen += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(25);
      active -= 1;
      if (seen === 3) {
        return { status: 400, body: { error: { code: 'bad_request', message: 'cannot make that one' } } };
      }
      void ctx;
      return undefined;
    };
    const beforeImages = fake.counts.images;
    const four = await postJob(srv, { kind: 'picture', prompt: 'four little boats', count: 4, size: '1K' });
    assert.equal(four.status, 201, four.text);
    const fourDone = await waitJob(srv, four.body.job.id);
    assert.equal(fourDone.status, 'done', JSON.stringify(fourDone));
    assert.equal(fourDone.files.length, 3);
    assert.ok(fourDone.note && fourDone.note.includes('1 of 4 pictures failed'), JSON.stringify(fourDone));
    assert.equal(fake.counts.images - beforeImages, 4, 'four pictures are four requests');
    assert.ok(maxActive <= 2, `at most two at a time, saw ${maxActive}`);
    assert.equal(fourDone.realCostUsd, 0.03);
    assert.equal(fourDone.failure, null);
    fake.imageHandler = null;

    // Edit with an upload: type from bytes, never from the header.
    const uploadedJpeg = await upload(srv, TINY_JPEG, 'image/png');
    assert.equal(uploadedJpeg.status, 201, JSON.stringify(uploadedJpeg.body));
    assert.equal(uploadedJpeg.body.upload.type, 'image/jpeg');
    const uploadId = uploadedJpeg.body.upload.id;
    assert.equal((await upload(srv, TINY_PNG, 'image/jpeg')).body.upload.type, 'image/png');
    assert.equal((await upload(srv, TINY_WEBP, 'image/png')).body.upload.type, 'image/webp');
    const gif = await upload(srv, TINY_GIF, 'image/gif');
    assert.equal(gif.status, 400, 'uploads take only JPEG, PNG or WebP');
    const svg = await upload(srv, SVG_BYTES, 'image/png');
    assert.equal(svg.status, 400);
    assert.ok(svg.body.error.includes('SVG'));
    const garbage = await upload(srv, NOT_A_PICTURE, 'image/png');
    assert.equal(garbage.status, 400);
    const editJob = await postJob(srv, {
      kind: 'picture', model: 'test/edit-image', prompt: 'make it bright', inputs: [uploadId],
    });
    assert.equal(editJob.status, 201, editJob.text);
    const editDone = await waitJob(srv, editJob.body.job.id);
    assert.equal(editDone.status, 'done', JSON.stringify(editDone));
    const editRequest = fake.findRequests('POST', '/api/v1/images').at(-1);
    assert.ok(Array.isArray(editRequest.body.input_references));
    assert.equal(editRequest.body.input_references.length, 1);
    assert.equal(editRequest.body.input_references[0].type, 'image_url');
    assert.equal(editRequest.body.input_references[0].image_url.url, `data:image/jpeg;base64,${TINY_JPEG.toString('base64')}`);
    assert.equal(editRequest.body.model, 'test/edit-image');

    // Edit with our own picture file id.
    const ownId = done.files[0].id;
    const ownJob = await postJob(srv, { kind: 'picture', prompt: 'another version', inputs: [ownId], size: '2K' });
    assert.equal(ownJob.status, 201, ownJob.text);
    const ownDone = await waitJob(srv, ownJob.body.job.id);
    assert.equal(ownDone.status, 'done', JSON.stringify(ownDone));
    const ownRequest = fake.findRequests('POST', '/api/v1/images').at(-1);
    assert.equal(ownRequest.body.input_references[0].image_url.url, `data:image/png;base64,${TINY_PNG.toString('base64')}`);

    // An unknown input id is refused; inputs cannot be a video or a path.
    const noInput = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'picture', prompt: 'x', inputs: [randomUUID()] } });
    assert.equal(noInput.status, 404);
    const pathInput = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'picture', prompt: 'x', inputs: ['../secret'] } });
    assert.equal(pathInput.status, 400);
    const tooMany = await request(srv, '/api/media/estimate', { method: 'POST', body: { kind: 'picture', prompt: 'x', model: 'test/input-mp', inputs: [uploadId, uploadId, uploadId, uploadId] } });
    assert.equal(tooMany.status, 400);

    // Idempotency by clientId, and the same clientId with another body is refused.
    const clientId = randomUUID();
    const beforeIdem = fake.counts.images;
    fake.imageHandler = async () => 'hang';
    const idemA = await postJob(srv, { kind: 'picture', prompt: 'same body', size: '1K' }, clientId);
    const idemB = await postJob(srv, { kind: 'picture', prompt: 'same body', size: '1K' }, clientId);
    assert.equal(idemA.status, 201);
    assert.equal(idemB.status, 201);
    assert.equal(idemB.body.job.id, idemA.body.job.id);
    const conflict = await postJob(srv, { kind: 'picture', prompt: 'other body', size: '1K' }, clientId);
    assert.equal(conflict.status, 409);
    await request(srv, `/api/media/jobs/${idemA.body.job.id}/stop`, { method: 'POST' });
    fake.imageHandler = null;
    assert.equal(fake.counts.images - beforeIdem, 1);
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('videos: yes to file, first frame or reference, tools, resources and picture tools', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const uploaded = await upload(srv, TINY_PNG);
    const uploadId = uploaded.body.upload.id;

    // Estimate always asks for a video.
    const est = await request(srv, '/api/media/estimate', {
      method: 'POST', body: { kind: 'video', prompt: 'A red boat', seconds: 10, shape: '16:9' },
    });
    assert.equal(est.status, 200, est.text);
    assert.equal(est.body.estimateUsd, 0.8);
    assert.equal(est.body.priceText, '10 seconds: about 0.80 USD');
    assert.equal(est.body.needsConfirm, true);
    assert.equal(est.body.waitReason, 'video');

    // video_make waits for the owner, it never starts a video.
    const made = await tool(srv, 'video_make', { prompt: 'A red boat on a calm sea', seconds: 8, shape: '16:9' });
    assert.equal(made.isError, false, made.text);
    assert.equal(made.data.status, 'waiting');
    assert.equal(made.data.waiting, true);
    assert.ok(made.data.message.includes('owner to confirm on the phone'));
    assert.ok(made.data.message.includes('Do not ask the owner again and again'));
    assert.equal(fake.counts.videos, 0, 'a video is never sent before the owner says yes');
    const waitJobId = made.data.jobId;
    const waiting = await getJob(srv, waitJobId);
    assert.equal(waiting.status, 'waiting');
    assert.equal(waiting.estimateUsd, 0.64);
    assert.equal(waiting.canConfirm, true);

    // Wrong estimate gets 409, right estimate starts it.
    const wrongConfirm = await request(srv, `/api/media/jobs/${waitJobId}/confirm`, { method: 'POST', body: { estimate: 0.1 } });
    assert.equal(wrongConfirm.status, 409);
    assert.ok(wrongConfirm.body.error.includes('0.64 USD'), wrongConfirm.text);
    assert.equal(fake.counts.videos, 0);
    const confirm = await request(srv, `/api/media/jobs/${waitJobId}/confirm`, { method: 'POST', body: { estimate: 0.64 } });
    assert.equal(confirm.status, 200, confirm.text);
    const videoDone = await waitJob(srv, waitJobId, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 8000);
    assert.equal(videoDone.status, 'done', JSON.stringify(videoDone));
    assert.equal(videoDone.files.length, 1);
    assert.equal(videoDone.files[0].type, 'video/mp4');
    assert.equal(videoDone.files[0].name.endsWith('.mp4'), true);
    assert.equal(videoDone.realCostUsd, 0.16);
    assert.equal(fake.paidJobs(), 1);
    assert.equal(fake.counts.videos, 1);
    const videoPost = fake.findRequests('POST', '/api/v1/videos')[0];
    assert.equal(videoPost.body.duration, 8);
    assert.equal(videoPost.body.aspect_ratio, '16:9');
    assert.equal(videoPost.body.model, 'meta/muse-video-2');
    assert.equal(typeof videoPost.headers['idempotency-key'], 'string');
    assert.ok(videoPost.headers['idempotency-key'].length > 10);
    const settingsAfter = await request(srv, '/api/media/settings');
    assert.equal(settingsAfter.body.spentToday, 0.16);
    assert.equal(settingsAfter.body.spentThisMonth, 0.16);

    // Files come back as MCP resource with a good uri name; media_status and media_get.
    const status = await tool(srv, 'media_status', { id: waitJobId, wait: 5 });
    assert.equal(status.isError, false, status.text);
    assert.equal(status.data.job.status, 'done');
    const fileId = status.data.fileIds[0];
    const got = await tool(srv, 'media_get', { id: fileId });
    assert.equal(got.isError, false, got.text);
    const content = got.body.result.content;
    assert.equal(content[0].type, 'text');
    assert.equal(content[1].type, 'resource');
    assert.equal(content[1].resource.mimeType, 'video/mp4');
    assert.equal(content[1].resource.uri.endsWith(videoDone.files[0].name), true);
    assert.ok(content[1].resource.uri.includes('/A-red-boat'));
    assert.deepEqual(Buffer.from(content[1].resource.blob, 'base64'), TINY_MP4);

    // First frame works on a model that takes one.
    const frameTool = await tool(srv, 'video_make', {
      prompt: 'A paper plane', seconds: 4, shape: '16:9', picture: uploadId, model: 'test/frame-video',
    });
    assert.equal(frameTool.isError, false, frameTool.text);
    const frameJob = await getJob(srv, frameTool.data.jobId);
    assert.equal(frameJob.status, 'waiting');
    assert.equal(frameJob.estimateUsd, 0.6);
    assert.equal((await request(srv, `/api/media/jobs/${frameJob.id}/confirm`, { method: 'POST', body: { estimate: frameJob.estimateUsd } })).status, 200);
    const frameDone = await waitJob(srv, frameJob.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 8000);
    assert.equal(frameDone.status, 'done', JSON.stringify(frameDone));
    const framePost = fake.findRequests('POST', '/api/v1/videos').at(-1);
    assert.equal(framePost.body.frame_images.length, 1);
    assert.equal(framePost.body.frame_images[0].frame_type, 'first_frame');
    assert.equal(framePost.body.frame_images[0].image_url.url, `data:image/png;base64,${TINY_PNG.toString('base64')}`);
    assert.equal(framePost.body.input_references, undefined);

    // Muse Video 2 has no first frame but takes a reference: it follows the picture.
    const refTool = await tool(srv, 'video_make', {
      prompt: 'A blue kite', seconds: 4, shape: '16:9', picture: uploadId, model: 'meta/muse-video-2',
    });
    assert.equal(refTool.isError, false, refTool.text);
    const refJob = await getJob(srv, refTool.data.jobId);
    assert.equal((await request(srv, `/api/media/jobs/${refJob.id}/confirm`, { method: 'POST', body: { estimate: refJob.estimateUsd } })).status, 200);
    const refDone = await waitJob(srv, refJob.id, (job) => ['done', 'failed', 'stopped', 'unknown'].includes(job.status), 8000);
    assert.equal(refDone.status, 'done', JSON.stringify(refDone));
    const refPost = fake.findRequests('POST', '/api/v1/videos').at(-1);
    assert.equal(refPost.body.frame_images, undefined);
    assert.equal(refPost.body.input_references.length, 1);
    assert.equal(refPost.body.input_references[0].image_url.url, `data:image/png;base64,${TINY_PNG.toString('base64')}`);

    // picture_make waits until done and returns text with ids, model, cost and image content.
    const pic = await tool(srv, 'picture_make', { prompt: 'Two blue kettles', count: 2, size: '1K', shape: '1:1' });
    assert.equal(pic.isError, false, pic.text);
    const picContent = pic.body.result.content;
    assert.equal(picContent.length, 3);
    assert.equal(picContent[0].type, 'text');
    const summary = JSON.parse(picContent[0].text);
    assert.equal(summary.model, 'meta/muse-image-2');
    assert.equal(summary.ids.length, 2);
    assert.equal(summary.costUsd, 0.02);
    for (const image of picContent.slice(1)) {
      assert.equal(image.type, 'image');
      assert.equal(image.mimeType, 'image/png');
      assert.deepEqual(Buffer.from(image.data, 'base64'), TINY_PNG);
    }
    const picGet = await tool(srv, 'media_get', { id: summary.ids[0] });
    assert.equal(picGet.isError, false, picGet.text);
    assert.equal(picGet.body.result.content[1].type, 'image');
    assert.equal(picGet.body.result.content[1].mimeType, 'image/png');

    // A picture with an unknown price waits for the phone and never starts by itself.
    const beforeToken = fake.counts.images;
    const tokenTool = await tool(srv, 'picture_make', { prompt: 'Mystery', model: 'test/token-price' });
    // The fake has no token-price model; add it and try again through a separate server below is not needed:
    // the model does not exist, so the tool must fail clearly and offer the default.
    assert.equal(tokenTool.isError, true);
    assert.ok(tokenTool.text.includes('not offered'), tokenTool.text);
    assert.equal(fake.counts.images, beforeToken);
    void MCP_KEY;
    void VALID_HTML;
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown price waits and confirms with null; tools refuse a confirm way and the assistant key is 403 on the phone API', async () => {
  const fake = await startFakeOpenRouter();
  addPictureModels(fake);
  const { srv, dir } = await boot(fake);
  try {
    await putKey(srv);
    const made = await tool(srv, 'picture_make', { prompt: 'A mystery picture', model: 'test/token-price' });
    assert.equal(made.isError, false, made.text);
    assert.equal(made.data.status, 'waiting');
    assert.equal(made.data.waiting, true);
    assert.equal(made.data.estimateUsd, null);
    assert.equal(fake.counts.images, 0);
    const job = await getJob(srv, made.data.jobId);
    assert.equal(job.status, 'waiting');
    assert.equal(job.estimateKnown, false);
    assert.equal(job.waitReason, 'unknownPrice');
    const noConfirm = await request(srv, `/api/media/jobs/${job.id}/confirm`, { method: 'POST', body: { estimate: 0.1 } });
    assert.equal(noConfirm.status, 409);
    const confirmed = await request(srv, `/api/media/jobs/${job.id}/confirm`, { method: 'POST', body: { estimate: null } });
    assert.equal(confirmed.status, 200, confirmed.text);
    const done = await waitJob(srv, job.id, (one) => ['done', 'failed', 'stopped', 'unknown'].includes(one.status));
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(done.realCostUsd, 0.01);

    // No tool can confirm, and the assistant's key is not for the phone API.
    const tools = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = tools.body.result.tools.map((one) => one.name);
    assert.equal(names.some((name) => name.includes('confirm')), false);
    assert.equal(names.includes('media_confirm'), false);
    assert.equal(tools.body.result.tools.length, 51);
    const viaAssistant = await request(srv, '/api/media/jobs', { key: MCP_KEY });
    assert.equal(viaAssistant.status, 403);
    const confirmViaAssistant = await request(srv, `/api/media/jobs/${job.id}/confirm`, { method: 'POST', key: MCP_KEY, body: { estimate: 0.01 } });
    assert.equal(confirmViaAssistant.status, 403);
    const unknownTool = await tool(srv, 'media_confirm', { id: job.id });
    assert.equal(unknownTool.body.error.code, -32602, 'there is no confirm tool');
    const extra = await tool(srv, 'picture_make', { prompt: 'no', confirm: true });
    assert.equal(extra.isError, true);
    // A tool cannot set a limit, the key or a default model.
    const setLimit = await tool(srv, 'media_status', { id: job.id, limit: 1 });
    assert.equal(setLimit.isError, true);
    assert.equal((await request(srv, '/api/media/settings')).body.dailyLimitUsd, 1);
    // No key at all stores a waiting job for the connection card.
    await request(srv, '/api/media/key', { method: 'DELETE' });
    const noKey = await postJob(srv, { kind: 'picture', prompt: 'needs a key' });
    assert.equal(noKey.status, 201, noKey.text);
    assert.equal(noKey.body.job.status, 'waiting');
    assert.equal(noKey.body.job.waitReason, 'connect');
    assert.equal(noKey.body.job.canConfirm, false);
    assert.equal(fake.counts.images, 1, 'nothing was sent without a key');
    void PHONE_KEY_SHA256;
  } finally {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
    // Expose collected texts for the final leak check in phase6b? Keep in this process only.
    assert.equal(outputs.some((text) => text.includes(TEST_KEY) || text.includes(WRONG_KEY) || text.includes('SECRET-LABEL')), false);
    for (const session of sessions) {
      const log = session.output();
      assert.equal(log.includes(TEST_KEY) || log.includes(WRONG_KEY) || log.includes('SECRET-LABEL'), false, 'no key in the server log');
    }
  }
});
