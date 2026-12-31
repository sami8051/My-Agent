// Task 7: one-tap OpenRouter connection through the real HTTP server and the local fake OpenRouter.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeOpenRouter, TEST_KEY, WRONG_KEY } from './openrouter-fake.mjs';
import { startServer } from './helpers.mjs';

const PUBLIC = 'https://pc.example.ts.net';
const CALLBACK = '/my-apps/openrouter/callback';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot(fake, env = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-task7-'));
  const srv = await startServer({
    dir,
    env: {
      OPENROUTER_ORIGIN: fake.origin,
      MEDIA_POLL_MS: '25',
      MEDIA_POLL_MAX_MS: '10000',
      PUBLIC_URL: PUBLIC,
      ...env,
    },
  });
  const outputs = [];
  async function request(urlPath, options) {
    const res = await srv.request(urlPath, options);
    outputs.push(res.text);
    outputs.push(JSON.stringify([...res.headers.entries()]));
    return res;
  }
  async function close() {
    await srv.cleanup();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return { srv, dir, request, outputs, close };
}

async function connectTap(request, urlPath = '/api/media/key/connect') {
  const res = await request(urlPath, { method: 'POST' });
  assert.equal(res.status, 200, res.text);
  assert.equal(typeof res.body.url, 'string');
  assert.equal(typeof res.body.expiresAt, 'string');
  assert.deepEqual(Object.keys(res.body).sort(), ['expiresAt', 'url']);
  return { res, url: new URL(res.body.url), state: new URL(res.body.url).searchParams.get('state') };
}

function callbackUrl(query, base = CALLBACK) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) params.set(key, value);
  const text = params.toString();
  return text === '' ? base : `${base}?${text}`;
}

function assertPageHeaders(res) {
  assert.match(res.headers.get('content-type') ?? '', /^text\/html; charset=utf-8/i);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes("default-src 'none'"), csp);
  assert.ok(csp.includes("script-src 'nonce-"), csp);
  assert.ok(csp.includes("style-src 'nonce-"), csp);
  assert.ok(csp.includes("frame-ancestors 'none'"), csp);
}

function assertSuccessPage(res) {
  assert.equal(res.status, 200, res.text);
  assertPageHeaders(res);
  assert.ok(res.text.includes('OpenRouter is connected.'), res.text);
  assert.ok(res.text.includes('Back to My Agent'), res.text);
  assert.ok(res.text.includes('href="myagent:///media-settings?openrouter=connected"'), res.text);
  assert.equal((res.text.match(/location\.href\s*=/g) ?? []).length, 1, 'it tries the app address once');
  assert.ok(res.text.includes('myagent:///media-settings?openrouter=connected'));
  assert.ok(res.text.includes('prefers-color-scheme: dark'), 'light and dark styles');
  assert.ok(!/<script[^>]*\ssrc=|<link\b|\bsrc=/i.test(res.text), 'no outside files');
  assert.ok(!/https?:\/\//.test(res.text), 'no outside address');
}

function assertFailurePage(res, status, sentence) {
  assert.equal(res.status, status, res.text);
  assertPageHeaders(res);
  assert.ok(res.text.includes(sentence), `missing "${sentence}" in ${res.text}`);
  assert.ok(res.text.includes('myagent:///media-settings?openrouter=failed'), res.text);
  assert.ok(res.text.includes('Back to My Agent'), res.text);
  assert.ok(res.text.includes('prefers-color-scheme: dark'), 'light and dark styles');
  assert.ok(!/<script[^>]*\ssrc=|<link\b|\bsrc=/i.test(res.text), 'no outside files');
  assert.ok(!/https?:\/\//.test(res.text), 'no outside address');
  assert.ok(!/location\.href\s*=/.test(res.text), 'the failed page does not try the app address');
}

function nowMinus(iso) {
  return Date.now() - Date.parse(iso);
}

async function getJob(request, id) {
  const res = await request(`/api/media/jobs/${id}`);
  return res.body ? res.body.job : null;
}

async function waitJob(request, id, timeout = 9000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    const job = await getJob(request, id);
    if (job && ['done', 'failed', 'stopped', 'unknown', 'waiting'].includes(job.status)) return job;
    await sleep(15);
  }
  throw new Error(`job ${id} did not settle`);
}

async function confirmJob(request, id) {
  const job = await getJob(request, id);
  return request(`/api/media/jobs/${id}/confirm`, { method: 'POST', body: { estimate: job.estimateUsd } });
}

test('one tap success: connect, callback saves key, paused job continues, changes wake, no secrets', async () => {
  const fake = await startFakeOpenRouter();
  let stage = 0;
  fake.pollHandler = async () => {
    if (stage === 0) {
      stage = 1;
      return { status: 401, body: { error: { code: 'invalid_key', message: 'wrong' } } };
    }
    return undefined;
  };
  const { srv, request, outputs, close } = await boot(fake, { CHANGES_WAIT_MS: '6000' });
  try {
    const saved = await request('/api/media/key', { method: 'PUT', body: { key: TEST_KEY } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.connect, true);

    const made = await request('/api/media/jobs', {
      method: 'POST',
      body: { clientId: randomUUID(), kind: 'video', prompt: 'tap connect', seconds: 4, shape: '16:9' },
    });
    assert.equal(made.status, 201, made.text);
    const jobId = made.body.job.id;
    assert.equal((await confirmJob(request, jobId)).status, 200);
    let paused = false;
    for (let i = 0; i < 200 && !paused; i += 1) {
      const job = await getJob(request, jobId);
      paused = Boolean(job && job.status === 'running' && job.note && job.note.includes('repair the key'));
      if (!paused) await sleep(15);
    }
    assert.equal(paused, true, 'the video job waits for the key');
    const pollsAtPause = fake.counts.polls;

    const connect = await connectTap(request);
    const { url, state } = connect;
    assert.equal(url.origin, fake.origin, 'the auth page is on the validated OpenRouter origin');
    assert.equal(url.pathname, '/auth');
    assert.equal(url.searchParams.get('callback_url'), `${PUBLIC}${CALLBACK}`);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('key_label'), 'My Agent');
    assert.equal(url.searchParams.get('limit'), '10', 'the monthly limit is passed from the settings');
    const challenge = url.searchParams.get('code_challenge');
    assert.match(challenge ?? '', /^[A-Za-z0-9_-]{43}$/);
    assert.ok(state && state.length >= 43, 'state has at least 32 random bytes');
    const expiresIn = Date.parse(connect.res.body.expiresAt) - Date.now();
    assert.ok(expiresIn > 9 * 60 * 1000 && expiresIn <= 10 * 60 * 1000, `expiresAt about 10 minutes: ${expiresIn}`);
    assert.ok(!connect.res.text.includes('verifier'));

    const keyBefore = await request('/api/media/key');
    assert.equal(keyBefore.status, 200, keyBefore.text);
    assert.deepEqual(Object.keys(keyBefore.body).sort(), ['checkedAt', 'connect', 'limit', 'remaining', 'set']);
    assert.equal(keyBefore.body.connect, true);
    const revision = (await request('/api/apps')).body.revision;
    const started = Date.now();
    const changesPromise = request(`/api/changes?since=${revision}`);

    const code = 'auth-code-SECRET-value-12345';
    const callback = await request(callbackUrl({ code, state }), { key: null });
    assertSuccessPage(callback);
    assert.ok(!callback.text.includes(code), 'the code is not in the page');
    assert.ok(!callback.text.includes(state), 'the state is not in the page');
    assert.ok(!callback.text.includes('SECRET'), 'no secret text in the page');

    const changes = await changesPromise;
    assert.equal(changes.status, 200, changes.text);
    assert.ok(changes.body.revision > revision, 'the key change wakes /api/changes');
    assert.ok(Date.now() - started < 4000, 'the waiter woke before the long wait ended');

    const authRequests = fake.findRequests('POST', '/api/v1/auth/keys');
    assert.equal(fake.counts.authKeys, 1);
    assert.equal(authRequests.length, 1);
    const body = authRequests[0].body;
    assert.equal(body.code, code);
    assert.equal(body.code_challenge_method, 'S256');
    assert.equal(typeof body.code_verifier, 'string');
    assert.ok(body.code_verifier.length >= 43, 'verifier has at least 32 random bytes');
    assert.notEqual(body.code_verifier, challenge);
    const computed = createHash('sha256').update(body.code_verifier, 'utf8').digest('base64url');
    assert.equal(computed, challenge, 'the challenge is S256 of the verifier');
    const verifier = body.code_verifier;
    assert.ok(fake.counts.keys >= 1, 'the new key was checked at OpenRouter');
    const keyChecks = fake.findRequests('GET', '/api/v1/key');
    assert.equal(keyChecks[keyChecks.length - 1].headers.authorization, `Bearer ${TEST_KEY}`);

    const after = await request('/api/media/key');
    assert.equal(after.body.set, true);
    assert.equal(after.body.connect, true);
    assert.equal(after.body.limit, 5);
    assert.equal(after.body.remaining, 4.5);
    assert.equal(typeof after.body.checkedAt, 'string');

    const done = await waitJob(request, jobId);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(fake.counts.videos, 1, 'the paused job continued without a new order');
    assert.equal(fake.paidJobs(), 1);
    assert.ok(fake.counts.polls > pollsAtPause, 'polling continued after the key was saved');

    // The same flow also works under the plain /openrouter/callback path (no /my-apps prefix).
    const second = await connectTap(request);
    const plain = await request(callbackUrl({ code: 'second-code-ok', state: second.state }, '/openrouter/callback'), { key: null });
    assertSuccessPage(plain);
    assert.equal(fake.counts.authKeys, 2);

    const all = `${outputs.join('\n')}\n${srv.output()}`;
    for (const secret of [TEST_KEY, code, verifier, 'second-code-ok', 'SECRET']) {
      assert.equal(all.includes(secret), false, `secret must never appear in output or answers: ${secret}`);
    }
  } finally {
    await close();
  }
});

test('state rules: wrong, missing, repeated and denied state; HTML in code and state never appears', async () => {
  const fake = await startFakeOpenRouter();
  const { request, close } = await boot(fake);
  try {
    const first = await connectTap(request);
    const wrong = await request(callbackUrl({ code: 'code-1', state: `${first.state}x` }), { key: null });
    assertFailurePage(wrong, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 0, 'a wrong state never calls the exchange');
    assert.equal((await request('/api/media/key')).body.set, false);

    const htmlCode = '<img src=x onerror="alert(1)">';
    const ok = await request(callbackUrl({ code: htmlCode, state: first.state }), { key: null });
    assertSuccessPage(ok);
    assert.ok(!ok.text.includes(htmlCode), 'the HTML code is not echoed');
    assert.ok(!ok.text.includes('<img'), 'no unescaped input in the page');
    assert.ok(!ok.text.includes('alert(1)'), 'no unescaped input in the page');
    assert.equal(fake.counts.authKeys, 1);
    assert.equal(fake.findRequests('POST', '/api/v1/auth/keys')[0].body.code, htmlCode);
    assert.equal((await request('/api/media/key')).body.set, true);

    const repeated = await request(callbackUrl({ code: 'code-2', state: first.state }), { key: null });
    assertFailurePage(repeated, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 1, 'a state works once only');
    assert.equal((await request('/api/media/key')).body.set, true, 'the saved key stays');

    const missingState = await request(callbackUrl({ code: 'code-3' }), { key: null });
    assertFailurePage(missingState, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 1);

    const second = await connectTap(request);
    const missingCode = await request(callbackUrl({ state: second.state }), { key: null });
    assertFailurePage(missingCode, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 1);
    const afterMissingCode = await request(callbackUrl({ code: 'code-4', state: second.state }), { key: null });
    assertFailurePage(afterMissingCode, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 1);

    const denied = await request(callbackUrl({ error: 'access_denied' }), { key: null });
    assertFailurePage(denied, 400, 'The OpenRouter connection was cancelled.');
    assert.equal(fake.counts.authKeys, 1);

    const third = await connectTap(request);
    const deniedWithState = await request(callbackUrl({ error: 'access_denied', state: third.state }), { key: null });
    assertFailurePage(deniedWithState, 400, 'The OpenRouter connection was cancelled.');
    assert.equal(fake.counts.authKeys, 1);
    const afterDenied = await request(callbackUrl({ code: 'code-5', state: third.state }), { key: null });
    assertFailurePage(afterDenied, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 1);

    const fourth = await connectTap(request);
    const htmlState = '<script>alert(1)</script>';
    const badState = await request(callbackUrl({ code: 'code-6', state: htmlState }), { key: null });
    assertFailurePage(badState, 400, 'This connection link is not valid or has expired.');
    assert.ok(!badState.text.includes('<script>alert'), 'HTML state is not echoed');
    assert.ok(!badState.text.includes('alert(1)'), 'HTML state is not echoed');
    assert.equal(fake.counts.authKeys, 1);
    assert.ok(fourth.state.length >= 43);

    const noQuery = await request(CALLBACK, { key: null });
    assertFailurePage(noQuery, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 1);
  } finally {
    await close();
  }
});

test('expired state: a waiting state is refused after its time', async () => {
  const fake = await startFakeOpenRouter();
  const { request, close } = await boot(fake, { MEDIA_CONNECT_TTL_MS: '120' });
  try {
    const connect = await connectTap(request);
    const ttl = Date.parse(connect.res.body.expiresAt) - Date.now();
    assert.ok(ttl <= 120 && ttl > -50, `expiresAt follows the short test time: ${ttl}`);
    await sleep(250);
    const expired = await request(callbackUrl({ code: 'code-expired', state: connect.state }), { key: null });
    assertFailurePage(expired, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 0);
    assert.equal((await request('/api/media/key')).body.set, false);
  } finally {
    await close();
  }
});

test('sixth waiting request drops the oldest; limit follows the monthly setting', async () => {
  const fake = await startFakeOpenRouter();
  const { request, close } = await boot(fake);
  try {
    assert.equal((await request('/api/media/settings', { method: 'PATCH', body: { monthlyLimitUsd: 12.5 } })).status, 200);
    const limited = await connectTap(request);
    assert.equal(limited.url.searchParams.get('limit'), '12.5');

    assert.equal((await request('/api/media/settings', { method: 'PATCH', body: { monthlyLimitUsd: 0 } })).status, 200);
    const noLimit = await connectTap(request);
    assert.equal(noLimit.url.searchParams.has('limit'), false, 'no limit when the monthly limit is 0');

    assert.equal((await request('/api/media/settings', { method: 'PATCH', body: { monthlyLimitUsd: 3 } })).status, 200);
    const waits = [limited, noLimit];
    for (let i = 0; i < 4; i += 1) waits.push(await connectTap(request));
    const states = waits.map((one) => one.state);
    assert.equal(new Set(states).size, 6, 'every waiting state is different');

    const oldest = await request(callbackUrl({ code: 'code-oldest', state: waits[0].state }), { key: null });
    assertFailurePage(oldest, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 0, 'the oldest waiting state was dropped');

    const newest = await request(callbackUrl({ code: 'code-newest', state: waits[5].state }), { key: null });
    assertSuccessPage(newest);
    assert.equal(fake.counts.authKeys, 1);
    assert.equal(waits[5].url.searchParams.get('limit'), '3');
    assert.equal((await request('/api/media/key')).body.set, true);
  } finally {
    await close();
  }
});

test('exchange failures: 400, 403, 500, timeout, huge, non-JSON, redirect, bad key; old key kept after every failure', async () => {
  const fake = await startFakeOpenRouter();
  const { request, close } = await boot(fake, { MEDIA_CONNECT_TIMEOUT_MS: '150' });
  try {
    const first = await request('/api/media/key', { method: 'PUT', body: { key: TEST_KEY } });
    assert.equal(first.status, 200, first.text);
    const before = (await request('/api/media/key')).body;
    assert.equal(before.checkedAt, first.body.checkedAt);

    async function expectFailure(label, handler, { status = 502, sentence = 'OpenRouter could not be connected. Start again from the app.', code = 'code-fail', expectExchange = true, expectCheck = false, expectStatus = null } = {}) {
      fake.authHandler = handler;
      const authBefore = fake.counts.authKeys;
      const keysBefore = fake.counts.keys;
      const connect = await connectTap(request);
      const res = await request(callbackUrl({ code, state: connect.state }), { key: null });
      assertFailurePage(res, status, sentence);
      assert.ok(!res.text.includes(code), `${label}: code not echoed`);
      assert.ok(!res.text.includes(connect.state), `${label}: state not echoed`);
      assert.ok(!res.text.includes(TEST_KEY), `${label}: key not echoed`);
      assert.equal(fake.counts.authKeys - authBefore, expectExchange ? 1 : 0, `${label}: exchange calls`);
      assert.equal(fake.counts.keys - keysBefore, expectCheck ? 1 : 0, `${label}: key check calls`);
      if (expectStatus !== null) assert.equal(expectStatus(), true, `${label}: expected side condition`);
      const after = await request('/api/media/key');
      assert.equal(after.body.set, true, `${label}: old key is still set`);
      assert.equal(after.body.limit, 5, `${label}: old key info is kept`);
      assert.equal(after.body.remaining, 4.5, `${label}: old key info is kept`);
      assert.equal(after.body.checkedAt, before.checkedAt, `${label}: old key time is kept`);
    }

    await expectFailure('400', async () => ({ status: 400, body: { error: { code: 'invalid_code', message: 'used or expired' } } }));
    await expectFailure('403', async () => ({ status: 403, body: { error: { code: 'forbidden', message: 'no' } } }));
    await expectFailure('500', async () => ({ status: 500, body: { error: { code: 'server_error', message: 'down' } } }));
    await expectFailure('non-JSON', async ({ res }) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('this is not JSON at all');
      return 'handled';
    });
    await expectFailure('huge', async ({ res }) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ key: TEST_KEY, pad: 'a'.repeat(200000) }));
      return 'handled';
    });
    await expectFailure('timeout', async () => 'hang');
    await expectFailure('redirect', async ({ res, fake: local }) => {
      res.writeHead(302, { location: `${local.origin}/api/v1/key` });
      res.end();
      return 'handled';
    }, { code: 'code-redirect' });
    await expectFailure('wrong key at check', async () => ({ status: 200, body: { key: WRONG_KEY, user_id: 'user-1' } }), { expectCheck: true });
    await expectFailure('missing key field', async () => ({ status: 200, body: { user_id: 'user-1' } }));
    await expectFailure('non-string key', async () => ({ status: 200, body: { key: 12345 } }));
    await expectFailure('short key', async () => ({ status: 200, body: { key: 'short' } }));

    const connect = await connectTap(request);
    const tooLong = 'a'.repeat(5000);
    const longRes = await request(callbackUrl({ code: tooLong, state: connect.state }), { key: null });
    assertFailurePage(longRes, 400, 'This connection link is not valid or has expired.');
    assert.ok(!longRes.text.includes(tooLong.slice(0, 100)));
    assert.equal(fake.counts.authKeys, 11);

    const connect2 = await connectTap(request);
    const emptyCode = await request(callbackUrl({ code: '', state: connect2.state }), { key: null });
    assertFailurePage(emptyCode, 400, 'This connection link is not valid or has expired.');
    assert.equal(fake.counts.authKeys, 11);

    // Bind method and exact path.
    const wrongMethod = await request(callbackUrl({ code: 'x', state: 'y' }), { method: 'POST', key: null });
    assert.equal(wrongMethod.status, 405);
    assert.equal(fake.counts.authKeys, 11);
    assert.equal((await request(`${CALLBACK}/`, { key: null })).status, 404);
    assert.equal((await request('/openrouter/callback/extra', { key: null })).status, 404);

    // The old key still works for a picture job.
    const picsBefore = fake.counts.images;
    const made = await request('/api/media/jobs', {
      method: 'POST',
      body: { clientId: randomUUID(), kind: 'picture', prompt: 'old key still works', size: '1K', shape: '1:1' },
    });
    assert.equal(made.status, 201, made.text);
    const done = await waitJob(request, made.body.job.id);
    assert.equal(done.status, 'done', JSON.stringify(done));
    assert.equal(fake.counts.images, picsBefore + 1);
    const imagePosts = fake.findRequests('POST', '/api/v1/images');
    assert.equal(imagePosts[imagePosts.length - 1].headers.authorization, `Bearer ${TEST_KEY}`);
  } finally {
    await close();
  }
});

test('no public address: clear 409, connect:false, server still starts; PUBLIC_URL rules; connect needs a bearer', async () => {
  const fake = await startFakeOpenRouter();
  try {
    // No PUBLIC_URL at all.
    {
      const { request, close } = await boot(fake, { PUBLIC_URL: undefined });
      try {
        const key = await request('/api/media/key');
        assert.equal(key.status, 200, key.text);
        assert.equal(key.body.connect, false);
        assert.deepEqual(Object.keys(key.body).sort(), ['checkedAt', 'connect', 'limit', 'remaining', 'set']);
        const refused = await request('/api/media/key/connect', { method: 'POST' });
        assert.equal(refused.status, 409, refused.text);
        assert.ok(refused.body.error.includes('PUBLIC_URL'), refused.body.error);
        assert.ok(refused.body.error.includes('https://'), refused.body.error);
        assert.equal((await request('/api/media/key')).body.connect, false);
        const callback = await request(callbackUrl({ code: 'c', state: 's' }), { key: null });
        assertFailurePage(callback, 400, 'This connection link is not valid or has expired.');
      } finally {
        await close();
      }
    }

    // Unusable values: the service starts and only the feature is off.
    for (const bad of [
      'myagent://pc',
      'ftp://pc.example.ts.net',
      'http://example.com',
      'https://pc.example.ts.net/path',
      'https://pc.example.ts.net?x=1',
      'https://user:pass@pc.example.ts.net',
      'not a url',
    ]) {
      const { srv, request, close } = await boot(fake, { PUBLIC_URL: bad });
      try {
        const health = await request('/health', { key: null });
        assert.equal(health.status, 200);
        const key = await request('/api/media/key');
        assert.equal(key.body.connect, false, `${bad}: connect false`);
        const refused = await request('/api/media/key/connect', { method: 'POST' });
        assert.equal(refused.status, 409, `${bad}: ${refused.text}`);
        assert.ok(refused.body.error.includes('PUBLIC_URL'), refused.body.error);
        assert.ok(srv.output().includes('listening'));
      } finally {
        await close();
      }
    }

    // Valid origins.
    for (const [good, expected] of [
      ['https://pc.example.ts.net/', 'https://pc.example.ts.net'],
      ['https://pc.example.ts.net', 'https://pc.example.ts.net'],
      ['http://localhost:4320', 'http://localhost:4320'],
      ['http://127.0.0.1:4320', 'http://127.0.0.1:4320'],
    ]) {
      const { request, close } = await boot(fake, { PUBLIC_URL: good });
      try {
        const key = await request('/api/media/key');
        assert.equal(key.body.connect, true, `${good}: connect true`);
        const connect = await connectTap(request);
        assert.equal(connect.url.searchParams.get('callback_url'), `${expected}${CALLBACK}`);
      } finally {
        await close();
      }
    }

    // connect needs the phone bearer token.
    {
      const { request, close } = await boot(fake);
      try {
        const noBearer = await request('/api/media/key/connect', { method: 'POST', key: null });
        assert.equal(noBearer.status, 401, noBearer.text);
        const wrongBearer = await request('/api/media/key/connect', { method: 'POST', key: 'wrong-phone-key-0123456789' });
        assert.equal(wrongBearer.status, 401, wrongBearer.text);
        const good = await request('/api/media/key/connect', { method: 'POST' });
        assert.equal(good.status, 200, good.text);
      } finally {
        await close();
      }
    }
  } finally {
    await fake.close();
  }
});

test('no key, code or verifier appears in any answer or server output', async () => {
  const fake = await startFakeOpenRouter();
  const { srv, request, outputs, close } = await boot(fake);
  try {
    const code = 'CODE-HTML-SECRET-<b>never</b>';
    const connect = await connectTap(request);
    const callback = await request(callbackUrl({ code, state: connect.state }), { key: null });
    assertSuccessPage(callback);
    assert.ok(!callback.text.includes(connect.state), 'state not in the page');
    assert.ok(!callback.text.includes(code), 'code not in the page');
    assert.ok(!callback.text.includes(TEST_KEY), 'key not in the page');
    const exchange = fake.findRequests('POST', '/api/v1/auth/keys')[0].body;
    const verifier = exchange.code_verifier;
    assert.ok(verifier.length >= 43);
    const status = await request('/api/media/key');
    assert.equal(status.body.set, true);
    await request('/api/media/key/connect', { method: 'POST' });
    const failed = await request(callbackUrl({ code, state: 'unknown-state' }), { key: null });
    assertFailurePage(failed, 400, 'This connection link is not valid or has expired.');
    assert.ok(!failed.text.includes(code));
    const all = `${outputs.join('\n')}\n${srv.output()}`;
    for (const secret of [TEST_KEY, code, verifier]) {
      assert.equal(all.includes(secret), false, `secret leaked: ${secret}`);
    }
    assert.equal(all.includes('verifier'), false, 'the word verifier is not in output or answers');
  } finally {
    await close();
  }
});
