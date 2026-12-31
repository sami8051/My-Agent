// Fake OpenRouter for tests: counts calls, records what it got, and never leaves 127.0.0.1.

import http from 'node:http';

export const TEST_KEY = 'sk-or-test-key-SECRET-0123456789abcdef';
export const WRONG_KEY = 'sk-or-wrong-key-SECRET-9999999999';

export const TINY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 2, 3, 4]);
export const TINY_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);
export const TINY_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.from([1, 2, 3, 4])]);
export const TINY_GIF = Buffer.from('GIF89a012345');
export const TINY_MP4 = (() => {
  const b = Buffer.alloc(32);
  b.write('ftyp', 4, 'latin1');
  b.write('isom', 8, 'latin1');
  b.fill(7, 12);
  return b;
})();
export const TINY_WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
export const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
export const NOT_A_PICTURE = Buffer.from('this is only text');

function defaultImageModel() {
  return {
    id: 'meta/muse-image-2',
    name: 'Muse Image 2',
    created: Math.floor(Date.now() / 1000) - 5 * 24 * 60 * 60,
    supported_parameters: {
      resolution: { type: 'enum', values: ['1K', '2K', '4K'] },
      aspect_ratio: { type: 'enum', values: ['1:1', '16:9', '9:16'] },
      output_format: { type: 'enum', values: ['png', 'jpeg', 'webp'] },
      quality: { type: 'enum', values: ['low', 'high'] },
      background: { type: 'enum', values: ['transparent', 'opaque'] },
      n: { type: 'range', min: 1, max: 4 },
      input_references: { type: 'range', min: 1, max: 10 },
      seed: { type: 'boolean' },
      size: { type: 'boolean' },
    },
    endpoints: '/api/v1/images/models/meta/muse-image-2/endpoints',
  };
}

function defaultEditModel() {
  return {
    id: 'test/edit-image',
    name: 'Edit Image',
    created: Math.floor(Date.now() / 1000) - 90 * 24 * 60 * 60,
    supported_parameters: {
      resolution: { type: 'enum', values: ['1K', '2K'] },
      aspect_ratio: { type: 'enum', values: ['1:1'] },
      output_format: { type: 'enum', values: ['png'] },
      n: { type: 'range', min: 1, max: 1 },
      input_references: { type: 'range', min: 1, max: 5 },
    },
    endpoints: '/api/v1/images/models/test/edit-image/endpoints',
  };
}

function defaultVideoModel() {
  return {
    id: 'meta/muse-video-2',
    name: 'Muse Video 2',
    created: Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60,
    supported_durations: [4, 8, 10],
    supported_resolutions: ['720p'],
    default_resolution: '720p',
    supported_aspect_ratios: ['16:9', '9:16'],
    supported_frame_images: [],
    supported_tasks: ['text_to_video', 'edit'],
    generate_audio: true,
    required_input_modalities: [],
    input_modalities: [{ type: 'text' }, { type: 'image' }],
    pricing_skus: {
      '720p': '0.08',
    },
  };
}

function defaultFrameModel() {
  return {
    id: 'test/frame-video',
    name: 'Frame Video',
    created: Math.floor(Date.now() / 1000) - 60 * 24 * 60 * 60,
    supported_durations: [4, 8],
    supported_resolutions: ['720p', '1080p'],
    default_resolution: '720p',
    supported_aspect_ratios: ['16:9'],
    supported_frame_images: ['first_frame'],
    supported_tasks: ['text_to_video', 'image_to_video'],
    generate_audio: false,
    required_input_modalities: [],
    input_modalities: [{ type: 'text' }, { type: 'image' }],
    pricing_skus: {
      '720p': '0.06',
      '1080p': '0.12',
      'image_to_video_1080p_cents': '15',
    },
  };
}

export async function startFakeOpenRouter(options = {}) {
  const fake = {
    key: options.key ?? TEST_KEY,
    origin: '',
    requests: [],
    counts: { imagesModels: 0, videosModels: 0, endpoints: 0, images: 0, videos: 0, polls: 0, files: 0, keys: 0, authKeys: 0 },
    imageModels: options.imageModels ?? [defaultImageModel(), defaultEditModel()],
    videoModels: options.videoModels ?? [defaultVideoModel(), defaultFrameModel()],
    imageEndpoints: options.imageEndpoints ?? {
      '/api/v1/images/models/meta/muse-image-2/endpoints': {
        endpoints: [
          { provider_slug: 'one', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.01, variant: '1k' }, { billable: 'output_image', unit: 'image', cost_usd: 0.02, variant: '2k' }, { billable: 'output_image', unit: 'image', cost_usd: 0.04, variant: '4k' }, { billable: 'input_reference', unit: 'image', cost_usd: 0.005 }] },
          { provider_slug: 'two', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.012, variant: '1k' }, { billable: 'output_image', unit: 'image', cost_usd: 0.03, variant: '2k' }, { billable: 'output_image', unit: 'image', cost_usd: 0.05, variant: '4k' }, { billable: 'input_reference', unit: 'image', cost_usd: 0.006 }] },
        ],
      },
      '/api/v1/images/models/test/edit-image/endpoints': {
        endpoints: [
          { provider_slug: 'edit', pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.02 }, { billable: 'input_image', unit: 'image', cost_usd: 0.01 }] },
        ],
      },
    },
    earlierImageModels: null,
    earlierVideoModels: null,
    failModels: false,
    failEndpoints: false,
    endpointFail: null,
    imageHandler: null,
    videoHandler: null,
    pollHandler: null,
    fileHandler: null,
    keyHandler: null,
    authHandler: null,
    videoPendingPolls: 1,
    videoCost: 0.16,
    videoBytes: TINY_MP4,
    fileContentType: 'video/mp4',
    pollingUrlMode: 'normal',
    videoMode: 'normal',
    fileMode: 'normal',
    jobs: new Map(),
    jobByKey: new Map(),
    sockets: new Set(),
    nextJob: 1,
    server: null,
    port: 0,
    setEndpointPrice(path, pricing) {
      fake.imageEndpoints[path] = { endpoints: [{ provider_slug: 'one', pricing }] };
    },
    findRequests(method, pathPart) {
      return fake.requests.filter((one) => one.method === method && one.path.includes(pathPart));
    },
  };

  function sendJson(res, status, body, headers = {}) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(text),
      ...headers,
    });
    res.end(text);
  }

  async function readBody(req, maxBytes = 64 * 1024 * 1024) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        throw new Error('too large');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  function authorized(req) {
    return req.headers.authorization === `Bearer ${fake.key}`;
  }

  function createVideoJob(idempotencyKey, body, request) {
    const existing = fake.jobByKey.get(idempotencyKey);
    if (existing) {
      const job = fake.jobs.get(existing);
      if (JSON.stringify(job.body) !== JSON.stringify(body)) {
        return { error: 'same key, different body', job: null };
      }
      return { error: null, job, existing: true };
    }
    const id = `vid-${fake.nextJob}`;
    fake.nextJob += 1;
    const job = { id, idempotencyKey, body, polls: 0, paid: true, request };
    fake.jobs.set(id, job);
    fake.jobByKey.set(idempotencyKey, id);
    return { error: null, job, existing: false };
  }

  function pollingUrlFor(job) {
    if (fake.pollingUrlMode === 'foreign') return 'https://evil.example/api/v1/videos/jobs/x';
    if (fake.pollingUrlMode === 'http') return `http://127.0.0.1:1/api/v1/videos/jobs/x`;
    if (fake.pollingUrlMode === 'wrongPath') return `${fake.origin}/other/path`;
    if (fake.pollingUrlMode === 'eu') return `https://eu.openrouter.ai/api/v1/videos/jobs/${job.id}`;
    return `${fake.origin}/api/v1/videos/jobs/${job.id}`;
  }

  const server = http.createServer(async (req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    const path = new URL(req.url ?? '/', 'http://fake.invalid').pathname;
    const method = req.method ?? 'GET';
    let rawBody = Buffer.alloc(0);
    try {
      if (method === 'POST') rawBody = await readBody(req);
    } catch {
      return;
    }
    let body = null;
    if (rawBody.length > 0) {
      try { body = JSON.parse(rawBody.toString('utf8')); } catch { body = null; }
    }
    const record = { method, path, headers: req.headers, body, raw: rawBody, at: Date.now() };
    fake.requests.push(record);

    try {
      if (method === 'GET' && path === '/api/v1/images/models') {
        fake.counts.imagesModels += 1;
        if (fake.earlierImageModels) {
          const old = fake.earlierImageModels;
          fake.earlierImageModels = null;
          return sendJson(res, 200, { data: old });
        }
        if (fake.failModels) return sendJson(res, 500, { error: { code: 'server_error', message: 'down' } });
        return sendJson(res, 200, { data: fake.imageModels });
      }
      if (method === 'GET' && path.startsWith('/api/v1/images/models/') && path.endsWith('/endpoints')) {
        fake.counts.endpoints += 1;
        if (fake.failEndpoints || (typeof fake.endpointFail === 'function' && fake.endpointFail(path))) {
          return sendJson(res, 500, { error: { code: 'server_error', message: 'down' } });
        }
        const list = fake.imageEndpoints[path];
        if (!list) return sendJson(res, 404, { error: { code: 'not_found', message: 'no price list' } });
        return sendJson(res, 200, list);
      }
      if (method === 'GET' && path === '/api/v1/videos/models') {
        fake.counts.videosModels += 1;
        if (fake.earlierVideoModels) {
          const old = fake.earlierVideoModels;
          fake.earlierVideoModels = null;
          return sendJson(res, 200, { data: old });
        }
        if (fake.failModels) return sendJson(res, 500, { error: { code: 'server_error', message: 'down' } });
        return sendJson(res, 200, { data: fake.videoModels });
      }
      if (method === 'POST' && path === '/api/v1/auth/keys') {
        fake.counts.authKeys += 1;
        const ctx = { body, fake, res, req, record };
        if (fake.authHandler) {
          const handled = await fake.authHandler(ctx);
          if (handled === 'handled' || res.writableEnded) return;
          if (handled === 'hang') {
            await new Promise((resolve) => {
              req.on('close', resolve);
              res.on('close', resolve);
            });
            return;
          }
          if (handled) return sendJson(res, handled.status ?? 200, handled.body ?? {}, handled.headers ?? {});
        }
        return sendJson(res, 200, { key: fake.key, user_id: 'user-1' });
      }
      if (method === 'GET' && path === '/api/v1/key') {
        fake.counts.keys += 1;
        if (fake.keyHandler) {
          const handled = await fake.keyHandler({ req, res, fake });
          if (handled !== undefined) return sendJson(res, handled.status ?? 200, handled.body ?? {});
          return;
        }
        if (!authorized(req)) return sendJson(res, 401, { error: { code: 'invalid_key', message: 'wrong key' } });
        return sendJson(res, 200, { data: { limit: 5, limit_remaining: 4.5, usage_monthly: 0.5, label: 'sk-or-v1-SECRET-LABEL-never-pass' } });
      }
      if (method === 'POST' && path === '/api/v1/images') {
        fake.counts.images += 1;
        if (!authorized(req)) return sendJson(res, 401, { error: { code: 'invalid_key', message: 'wrong key' } });
        const ctx = { index: fake.counts.images, body, fake, res, req, record };
        if (fake.imageHandler) {
          const handled = await fake.imageHandler(ctx);
          if (handled === 'handled' || res.writableEnded) return;
          if (handled) return sendJson(res, handled.status ?? 200, handled.body ?? {}, handled.headers ?? {});
        }
        return sendJson(res, 200, {
          data: [{ b64_json: TINY_PNG.toString('base64'), media_type: 'image/png' }],
          usage: { cost: 0.01 },
        });
      }
      if (method === 'POST' && path === '/api/v1/videos') {
        fake.counts.videos += 1;
        if (!authorized(req)) return sendJson(res, 401, { error: { code: 'invalid_key', message: 'wrong key' } });
        const idempotencyKey = req.headers['idempotency-key'];
        if (typeof idempotencyKey !== 'string' || idempotencyKey === '') {
          return sendJson(res, 400, { error: { code: 'bad_request', message: 'Idempotency-Key is required' } });
        }
        const created = createVideoJob(idempotencyKey, body, record);
        if (created.error) return sendJson(res, 409, { error: { code: 'idempotency_conflict', message: created.error } });
        const job = created.job;
        const ctx = { index: fake.counts.videos, body, idempotencyKey, job, fake, res, req, record, existing: created.existing };
        if (fake.videoHandler) {
          const handled = await fake.videoHandler(ctx);
          if (handled === 'handled' || res.writableEnded) return;
          if (handled === 'hang') {
            await new Promise((resolve) => {
              req.on('close', resolve);
              res.on('close', resolve);
            });
            return;
          }
          if (handled) return sendJson(res, handled.status ?? 202, handled.body ?? {}, handled.headers ?? {});
        }
        if (fake.videoMode === 'hang') {
          await new Promise((resolve) => {
            req.on('close', resolve);
            res.on('close', resolve);
          });
          return;
        }
        return sendJson(res, 202, { id: job.id, polling_url: pollingUrlFor(job), status: 'pending' });
      }
      if (method === 'GET' && path.startsWith('/api/v1/videos/jobs/')) {
        fake.counts.polls += 1;
        if (!authorized(req)) return sendJson(res, 401, { error: { code: 'invalid_key', message: 'wrong key' } });
        const id = path.slice('/api/v1/videos/jobs/'.length);
        const job = fake.jobs.get(id);
        if (!job) return sendJson(res, 404, { error: { code: 'not_found', message: 'no job' } });
        job.polls += 1;
        const ctx = { job, poll: job.polls, body: job.body, fake, res, req, record };
        if (fake.pollHandler) {
          const handled = await fake.pollHandler(ctx);
          if (handled === 'handled' || res.writableEnded) return;
          if (handled === 'hang') {
            await new Promise((resolve) => {
              req.on('close', resolve);
              res.on('close', resolve);
            });
            return;
          }
          if (handled) return sendJson(res, handled.status ?? 200, handled.body ?? {}, handled.headers ?? {});
        }
        if (job.polls <= fake.videoPendingPolls) {
          return sendJson(res, 200, { status: 'in_progress', progress: 50 });
        }
        return sendJson(res, 200, {
          status: 'completed',
          unsigned_urls: [`${fake.origin}/api/v1/videos/files/${job.id}`],
          usage: { cost: fake.videoCost },
        });
      }
      if (method === 'GET' && path.startsWith('/api/v1/videos/files/')) {
        fake.counts.files += 1;
        if (!authorized(req)) return sendJson(res, 401, { error: { code: 'invalid_key', message: 'wrong key' } });
        const ctx = { path, fake, res, req, record };
        if (fake.fileHandler) {
          const handled = await fake.fileHandler(ctx);
          if (handled === 'handled' || res.writableEnded) return;
          if (handled === 'hang') {
            await new Promise((resolve) => {
              req.on('close', resolve);
              res.on('close', resolve);
            });
            return;
          }
          if (handled) return sendJson(res, handled.status ?? 200, handled.body ?? {}, handled.headers ?? {});
        }
        if (fake.fileMode === 'redirect') {
          res.writeHead(302, { location: `${fake.origin}/api/v1/videos/files/other` });
          res.end();
          return;
        }
        if (fake.fileMode === 'hang') {
          res.writeHead(200, { 'content-type': fake.fileContentType, 'content-length': fake.videoBytes.length });
          res.write(fake.videoBytes.subarray(0, 4));
          await new Promise((resolve) => {
            req.on('close', resolve);
            res.on('close', resolve);
          });
          return;
        }
        if (fake.fileMode === 'endless') {
          res.writeHead(200, { 'content-type': fake.fileContentType });
          const timer = setInterval(() => {
            if (!res.writableEnded) res.write(Buffer.alloc(64 * 1024, 1));
          }, 1);
          req.on('close', () => clearInterval(timer));
          res.on('close', () => clearInterval(timer));
          await new Promise((resolve) => res.on('close', resolve));
          return;
        }
        res.writeHead(200, { 'content-type': fake.fileContentType, 'content-length': fake.videoBytes.length });
        res.end(fake.videoBytes);
        return;
      }
      sendJson(res, 404, { error: { code: 'not_found', message: 'not found' } });
    } catch (err) {
      if (!res.writableEnded) {
        try { sendJson(res, 500, { error: { code: 'fake_error', message: String(err && err.message ? err.message : err) } }); } catch { /* gone */ }
      }
    }
  });

  server.on('connection', (socket) => {
    fake.sockets.add(socket);
    socket.on('close', () => fake.sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  fake.port = server.address().port;
  fake.origin = `http://127.0.0.1:${fake.port}`;
  fake.server = server;
  fake.paidJobs = () => fake.jobs.size;
  fake.close = async () => {
    for (const socket of [...fake.sockets]) {
      try { socket.destroy(); } catch { /* gone */ }
    }
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return fake;
}
