// TASK-3H: LangChain/LangGraph Agent Studio in the Windows app.
// Covers the exact member gateway allowlist for /my-apps/api/lc/...,
// the loopback-only desktop bridge with the fixed owner profile, the
// browser OAuth connect/callback proxy paths, and patch 54 (Agent Studio
// page, sidebar entry, lazy load, preload and owner-only IPC guards).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, freePort, nodDir } from './helpers.mjs';
import { startGateway } from '../gateway.mjs';
import { createPhones } from '../phones.mjs';
import {
  LANGCHAIN_ACTIONS,
  LANGCHAIN_PROFILE,
  createLangchainBridge,
  planLangchainAction,
  readLangchainTarget,
} from '../langchain-bridge.mjs';

const memberPath = path.join(appRoot, 'app', 'member-isolation.mjs');
const bridgePath = path.join(appRoot, 'app', 'langchain-bridge.mjs');
const patchFile = path.join(appRoot, 'rebrand', 'patches', '54-task-3h-langchain-ui.patch');
const readPrepared = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');
const OWNER_ONLY = 'This section is available only to the owner.';
const ENGINE_KEY = 'engine-key-secret-0123456789-abcdefghijkl';
const APPS_KEY = 'apps-key-secret-0123456789-abcdefghijkl';
const OWNER_KEY = 'owner-key-secret-0123456789-abcdefghijkl';
const TS_HOST = 'pc.tail1234.ts.net';
const PATCH_FILES = [
  'desktop/main/main.mjs',
  'desktop/preload/engine.cjs',
  'src/shared/app-pages.json',
  'src/shared/app-route-groups.json',
  'src/web/components/bots.tsx',
  'src/web/components/page-title.tsx',
  'src/web/lib/myagent-desktop.ts',
  'src/web/lib/navigation.ts',
  'src/web/pages/agent-studio.css',
  'src/web/pages/agent-studio.tsx',
  'src/web/workspace.tsx',
];

async function tempDir(prefix) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
  return {
    dir,
    async cleanup() {
      await fs.promises.rm(dir, { recursive: true, force: true });
    },
  };
}

function startFake(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const record = { method: req.method, url: req.url, headers: { ...req.headers }, bodyText: '' };
    requests.push(record);
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      record.bodyText = Buffer.concat(chunks).toString('utf8');
      Promise.resolve(handler(req, res, record)).catch(() => {
        try {
          res.destroy();
        } catch {
          // The client is already gone.
        }
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        requests,
        origin: `http://127.0.0.1:${port}`,
        address: `127.0.0.1:${port}`,
        close() {
          return new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          });
        },
      });
    });
  });
}

function request(
  port,
  { method = 'GET', path: urlPath = '/', headers = {}, body, timeoutMs = 5000 } = {},
) {
  return new Promise((resolve, reject) => {
    const finalHeaders = { ...headers };
    const text =
      body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    if (text !== null && finalHeaders['content-type'] === undefined) {
      finalHeaders['content-type'] = 'application/json';
      finalHeaders['content-length'] = Buffer.byteLength(text);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text: raw, json });
        });
        res.on('error', reject);
      },
    );
    if (timeoutMs > 0) req.setTimeout(timeoutMs, () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (text !== null) req.end(text);
    else req.end();
  });
}

test('member allowlist accepts every exact /my-apps/api/lc route and fails closed on the rest', async () => {
  const { classifyMemberRoute } = await import(pathToFileURL(memberPath).href);
  const allowed = [
    ['GET', '/my-apps/api/lc/workflows'],
    ['POST', '/my-apps/api/lc/workflows'],
    ['GET', '/my-apps/api/lc/workflows/wf-1'],
    ['DELETE', '/my-apps/api/lc/workflows/wf-1'],
    ['POST', '/my-apps/api/lc/workflows/wf-1/run'],
    ['GET', '/my-apps/api/lc/runs'],
    ['GET', '/my-apps/api/lc/runs/run-1'],
    ['POST', '/my-apps/api/lc/runs/run-1/resume'],
    ['POST', '/my-apps/api/lc/runs/run-1/rewind'],
    ['GET', '/my-apps/api/lc/memory'],
    ['POST', '/my-apps/api/lc/memory'],
    ['POST', '/my-apps/api/lc/memory/recall'],
    ['PATCH', '/my-apps/api/lc/memory/mem-1'],
    ['DELETE', '/my-apps/api/lc/memory/mem-1'],
    ['GET', '/my-apps/api/lc/rag/docs'],
    ['POST', '/my-apps/api/lc/rag/docs'],
    ['DELETE', '/my-apps/api/lc/rag/docs/doc-1'],
    ['POST', '/my-apps/api/lc/rag/retrieve'],
    ['GET', '/my-apps/api/lc/middleware'],
    ['POST', '/my-apps/api/lc/middleware'],
    ['PATCH', '/my-apps/api/lc/middleware/rule-1'],
    ['DELETE', '/my-apps/api/lc/middleware/rule-1'],
    ['POST', '/my-apps/api/lc/middleware/check'],
    ['GET', '/my-apps/api/lc/traces'],
    ['GET', '/my-apps/api/lc/traces/trace-1'],
    ['DELETE', '/my-apps/api/lc/traces/trace-1'],
    ['POST', '/my-apps/api/lc/traces/trace-1/eval'],
    ['GET', '/my-apps/api/lc/evals'],
  ];
  for (const [method, route] of allowed) {
    assert.deepEqual(
      classifyMemberRoute(method, route, new Set()),
      { allow: true, mode: 'member_my_apps' },
      `${method} ${route} must be allowed for members`,
    );
  }

  const denied = [
    ['GET', '/my-apps/api/lc'],
    ['GET', '/my-apps/api/lc/'],
    ['GET', '/my-apps/api/lc/unknown'],
    ['GET', '/my-apps/api/lc/workflows/'],
    ['GET', '/my-apps/api/lc/workflows/wf-1/run'],
    ['GET', '/my-apps/api/lc/workflows/wf-1/extra'],
    ['PUT', '/my-apps/api/lc/workflows'],
    ['PATCH', '/my-apps/api/lc/workflows/wf-1'],
    ['DELETE', '/my-apps/api/lc/workflows'],
    ['GET', '/my-apps/api/lc/runs/run-1/resume'],
    ['DELETE', '/my-apps/api/lc/runs/run-1'],
    ['GET', '/my-apps/api/lc/runs/run-1/rewind'],
    ['PUT', '/my-apps/api/lc/memory/mem-1'],
    ['GET', '/my-apps/api/lc/memory/recall'],
    ['DELETE', '/my-apps/api/lc/memory/recall'],
    ['PATCH', '/my-apps/api/lc/memory/recall'],
    ['POST', '/my-apps/api/lc/memory/mem-1'],
    ['GET', '/my-apps/api/lc/rag/retrieve'],
    ['PATCH', '/my-apps/api/lc/rag/docs/doc-1'],
    ['GET', '/my-apps/api/lc/rag/docs/doc-1'],
    ['POST', '/my-apps/api/lc/rag/docs/doc-1'],
    ['GET', '/my-apps/api/lc/middleware/check'],
    ['DELETE', '/my-apps/api/lc/middleware/check'],
    ['PATCH', '/my-apps/api/lc/middleware/check'],
    ['GET', '/my-apps/api/lc/middleware/rule-1'],
    ['GET', '/my-apps/api/lc/traces/trace-1/eval'],
    ['PUT', '/my-apps/api/lc/traces/trace-1'],
    ['POST', '/my-apps/api/lc/traces'],
    ['POST', '/my-apps/api/lc/evals'],
    ['DELETE', '/my-apps/api/lc/evals'],
    ['GET', '/my-apps/api/lc/../api/apps'],
    ['GET', '/my-apps/api/lc/workflows/..'],
    ['GET', '/my-apps/api/lc/workflows/../runs'],
    ['GET', '/my-apps/api/lc//workflows'],
    ['GET', '/my-apps/api/lc/workflows/wf%2F1'],
    ['GET', '/my-apps/api/lc/workflows/wf 1'],
    ['GET', '/my-apps/api/lc/workflows/.'],
    ['GET', '/my-apps/api/lc/workflows/-bad'],
  ];
  for (const [method, route] of denied) {
    assert.deepEqual(
      classifyMemberRoute(method, route, new Set()),
      { allow: false, status: 403, error: OWNER_ONLY },
      `${method} ${route} must fail closed with 403`,
    );
  }

  const source = fs.readFileSync(memberPath, 'utf8');
  assert.ok(
    source.includes("const LC_ID = '[A-Za-z0-9][A-Za-z0-9._~-]{0,119}';"),
    'the lc id segment must stay a bounded safe ASCII key',
  );
  assert.ok(
    /\(?!recall\$\)/.test(source) && /\(?!check\$\)/.test(source),
    'reserved memory/middleware subpaths must not match the :id routes',
  );
});

test('langchain bridge sends the owner profile header and maps every action to fixed loopback routes', async () => {
  const fake = await startFake((req, res, record) => {
    let body = null;
    if (record.bodyText !== '') body = JSON.parse(record.bodyText);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url: req.url, method: req.method, body }));
  });
  try {
    const bridge = createLangchainBridge({
      getTarget: () => ({
        address: fake.origin,
        key: OWNER_KEY,
        authHeader: 'authorization',
        authPrefix: 'Bearer ',
      }),
      timeoutMs: 3000,
    });

    const cases = [
      ['workflows.list', () => bridge.workflows.list(), 'GET', '/api/lc/workflows', undefined],
      [
        'workflows.run',
        () => bridge.workflows.run('wf-1', { topic: 'سلام' }),
        'POST',
        '/api/lc/workflows/wf-1/run',
        { initialState: { topic: 'سلام' } },
      ],
      [
        'workflows.runs',
        () => bridge.workflows.runs({ limit: 10, offset: 0 }),
        'GET',
        '/api/lc/runs?limit=10&offset=0',
        undefined,
      ],
      ['workflows.getRun', () => bridge.workflows.getRun('run-1'), 'GET', '/api/lc/runs/run-1', undefined],
      [
        'workflows.resume',
        () => bridge.workflows.resume('run-1', { approved: true }),
        'POST',
        '/api/lc/runs/run-1/resume',
        { approved: true },
      ],
      [
        'workflows.rewind',
        () => bridge.workflows.rewind('run-1', 'cp-1'),
        'POST',
        '/api/lc/runs/run-1/rewind',
        { checkpointId: 'cp-1' },
      ],
      [
        'memory.list',
        () => bridge.memory.list({ layer: 'semantic' }),
        'GET',
        '/api/lc/memory?layer=semantic',
        undefined,
      ],
      [
        'memory.put',
        () => bridge.memory.put({ layer: 'episodic', key: 'greeting', content: 'سلام دنیا', tags: ['fa'] }),
        'POST',
        '/api/lc/memory',
        { layer: 'episodic', key: 'greeting', content: 'سلام دنیا', tags: ['fa'] },
      ],
      [
        'memory.recall',
        () => bridge.memory.recall({ query: 'سلام' }),
        'POST',
        '/api/lc/memory/recall',
        { query: 'سلام' },
      ],
      ['memory.delete', () => bridge.memory.delete('mem-1'), 'DELETE', '/api/lc/memory/mem-1', undefined],
      ['rag.list', () => bridge.rag.list(), 'GET', '/api/lc/rag/docs', undefined],
      [
        'rag.index',
        () => bridge.rag.index({ title: 'یادداشت', content: '# Title\nSome text' }),
        'POST',
        '/api/lc/rag/docs',
        { title: 'یادداشت', content: '# Title\nSome text' },
      ],
      [
        'rag.retrieve',
        () => bridge.rag.retrieve({ query: 'یادداشت', topK: 5 }),
        'POST',
        '/api/lc/rag/retrieve',
        { query: 'یادداشت', topK: 5 },
      ],
      ['rag.delete', () => bridge.rag.delete('doc-1'), 'DELETE', '/api/lc/rag/docs/doc-1', undefined],
      ['middleware.list', () => bridge.middleware.list(), 'GET', '/api/lc/middleware', undefined],
      [
        'middleware.create',
        () => bridge.middleware.create({ kind: 'cost_cap', name: 'Cap', config: { maxCostUsd: 1 } }),
        'POST',
        '/api/lc/middleware',
        { kind: 'cost_cap', name: 'Cap', config: { maxCostUsd: 1 } },
      ],
      [
        'middleware.update',
        () => bridge.middleware.update('rule-1', { enabled: false }),
        'PATCH',
        '/api/lc/middleware/rule-1',
        { enabled: false },
      ],
      ['middleware.delete', () => bridge.middleware.delete('rule-1'), 'DELETE', '/api/lc/middleware/rule-1', undefined],
      [
        'middleware.check',
        () => bridge.middleware.check({ toolName: 'send_email', args: { to: 'a@b.c' } }),
        'POST',
        '/api/lc/middleware/check',
        { toolName: 'send_email', args: { to: 'a@b.c' } },
      ],
      ['traces.list', () => bridge.traces.list({ limit: 20 }), 'GET', '/api/lc/traces?limit=20', undefined],
      ['traces.get', () => bridge.traces.get('trace-1'), 'GET', '/api/lc/traces/trace-1', undefined],
      [
        'traces.evaluate',
        () => bridge.traces.evaluate('trace-1', { maxDurationMs: 60000 }),
        'POST',
        '/api/lc/traces/trace-1/eval',
        { checks: { maxDurationMs: 60000 } },
      ],
      ['traces.delete', () => bridge.traces.delete('trace-1'), 'DELETE', '/api/lc/traces/trace-1', undefined],
      [
        'traces.evals',
        () => bridge.traces.evals({ traceId: 'trace-1', limit: 5 }),
        'GET',
        '/api/lc/evals?traceId=trace-1&limit=5',
        undefined,
      ],
    ];
    assert.deepEqual(
      cases.map(([name]) => name).sort(),
      [...LANGCHAIN_ACTIONS].sort(),
      'the bridge tests must cover every declared action',
    );

    for (const [name, invoke, method, url, body] of cases) {
      const answer = await invoke();
      assert.equal(answer.ok, true, `${name} must succeed: ${JSON.stringify(answer)}`);
      assert.equal(answer.status, 200);
      assert.equal(answer.data.method, method, `${name} method`);
      assert.equal(answer.data.url, url, `${name} path`);
      if (body === undefined) assert.equal(answer.data.body, null, `${name} must not send a body`);
      else assert.deepEqual(answer.data.body, body, `${name} body`);

      const sent = fake.requests.at(-1);
      assert.equal(sent.method, method);
      assert.equal(sent.url, url);
      assert.equal(sent.headers['x-myagent-profile'], 'owner', `${name} must use the fixed owner profile`);
      assert.equal(sent.headers.authorization, `Bearer ${OWNER_KEY}`, `${name} must use the owner key`);
      assert.equal(sent.headers.host, `127.0.0.1:${fake.port}`);
      assert.equal(sent.headers.cookie, undefined);
      assert.equal(
        JSON.stringify(answer).includes(OWNER_KEY),
        false,
        `${name} must not echo the owner key back`,
      );
    }

    assert.equal(planLangchainAction('workflows.list').ok, true);
    assert.equal(planLangchainAction('workflows.list', { profileId: 'owner' }).ok, false);
    assert.equal(LANGCHAIN_PROFILE, 'owner');
    assert.equal(readLangchainTarget({ address: '127.0.0.1', key: 'owner' }).port, 4320);
    assert.equal(
      readLangchainTarget({ address: 'http://localhost:4320/', key: 'owner' }).hostname,
      '127.0.0.1',
    );
    for (const bad of [
      null,
      {},
      { address: 'http://192.168.1.5:4320', key: 'k' },
      { address: 'https://127.0.0.1:4320', key: 'k' },
      { address: 'http://user:pass@127.0.0.1:4320', key: 'k' },
      { address: 'http://127.0.0.1:4320/some/path', key: 'k' },
      { address: 'http://127.0.0.1:4320', key: '' },
      { address: 'http://127.0.0.1:4320', key: 'bad\r\nkey' },
    ]) {
      assert.equal(readLangchainTarget(bad), null, `bad target must be rejected: ${JSON.stringify(bad)}`);
    }
  } finally {
    await fake.close();
  }
});

test('langchain bridge returns clean errors, rejects bad input and never calls a non-loopback address', async () => {
  const fake = await startFake((req, res) => {
    if (req.url === '/api/lc/workflows') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('not json at all');
      return;
    }
    if (req.url === '/api/lc/runs/refused') {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Checkpoint not completed.' }));
      return;
    }
    if (req.url === '/api/lc/runs/broken') {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('internal detail that must not be shown');
      return;
    }
    if (req.url === '/api/lc/runs/slow') {
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ run: { id: 'slow' } }));
      }, 600);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found.' }));
  });
  try {
    const target = () => ({ address: fake.origin, key: OWNER_KEY, authHeader: 'authorization', authPrefix: 'Bearer ' });
    const bridge = createLangchainBridge({ getTarget: target, timeoutMs: 1500 });
    const before = fake.requests.length;

    const invalidJson = await bridge.workflows.list();
    assert.deepEqual(invalidJson, {
      ok: false,
      status: 200,
      message: 'Agent Studio sent an answer that could not be read.',
    });

    const refused = await bridge.workflows.getRun('refused');
    assert.deepEqual(refused, { ok: false, status: 400, message: 'Checkpoint not completed.' });

    const broken = await bridge.workflows.getRun('broken');
    assert.deepEqual(broken, {
      ok: false,
      status: 500,
      message: 'Agent Studio did not answer (HTTP 500).',
    });
    assert.equal(broken.message.includes('internal detail'), false, 'upstream error text must not leak');

    const slowBridge = createLangchainBridge({ getTarget: target, timeoutMs: 150 });
    const slow = await slowBridge.workflows.getRun('slow');
    assert.deepEqual(slow, { ok: false, message: 'Agent Studio did not answer in time. Try again.' });

    const countBeforeValidation = fake.requests.length;
    const unknown = await bridge.request('workflows.evil', {});
    assert.equal(unknown.ok, false);
    assert.match(unknown.message, /not available/i);
    const injectedField = await bridge.memory.recall({ query: 'hello', profileId: 'owner' });
    assert.equal(injectedField.ok, false);
    assert.match(injectedField.message, /profileId/);
    const injectedTarget = await bridge.rag.retrieve({ query: 'hello', address: 'http://evil.test' });
    assert.equal(injectedTarget.ok, false);
    const emptyQuery = await bridge.memory.recall({ query: '   ' });
    assert.equal(emptyQuery.ok, false);
    const badApproved = await bridge.workflows.resume('run-1', { approved: 'yes' });
    assert.equal(badApproved.ok, false);
    const badId = await bridge.rag.delete('../escape');
    assert.equal(badId.ok, false);
    const emptyChecks = await bridge.traces.evaluate('trace-1', {});
    assert.equal(emptyChecks.ok, false);
    assert.equal(fake.requests.length, countBeforeValidation, 'invalid input must not reach the network');

    const off = createLangchainBridge({ getTarget: () => null });
    const offAnswer = await off.workflows.list();
    assert.deepEqual(offAnswer, { ok: false, message: 'Agent Studio is not ready. Start My Agent again.' });

    const throwing = createLangchainBridge({
      getTarget: () => {
        throw new Error('boom');
      },
    });
    assert.equal((await throwing.workflows.list()).ok, false);

    const countBeforeBlocked = fake.requests.length;
    for (const badTarget of [
      { address: 'http://192.168.1.50:4320', key: OWNER_KEY },
      { address: 'https://example.test', key: OWNER_KEY },
      { address: fake.origin, key: '' },
      { address: fake.origin, key: 'line\nbreak' },
    ]) {
      const blocked = createLangchainBridge({ getTarget: () => badTarget });
      const answer = await blocked.workflows.list();
      assert.deepEqual(
        answer,
        { ok: false, message: 'Agent Studio is not ready. Start My Agent again.' },
        `target must be refused: ${JSON.stringify(badTarget)}`,
      );
    }
    assert.equal(fake.requests.length, countBeforeBlocked, 'blocked targets must not reach any server');
    assert.ok(before >= 0 && bridgePath.endsWith('langchain-bridge.mjs'));
  } finally {
    await fake.close();
  }
});

test('gateway member phones use only the exact lc allowlist with their own profile', async () => {
  const { dir, cleanup } = await tempDir('task-3h-member-');
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {} });
  const myApps = await startFake((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        url: req.url,
        profile: req.headers['x-myagent-profile'] ?? null,
      }),
    );
  });
  const engine = await startFake((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url: req.url }));
  });
  const port = await freePort();
  const gateway = await startGateway({
    port,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => ({ address: myApps.origin, key: APPS_KEY }),
    phones,
    log: () => {},
  });
  function phone(name, options) {
    const added = phones.add(name, options);
    const auth = phones.authenticate(added.token, 'setup-sender');
    assert.equal(auth.ok, true);
    return { token: added.token, profileId: auth.phone.profileId, auth: { authorization: `Bearer ${added.token}` } };
  }
  const owner = phone('Owner phone', { audience: 'owner' });
  const kid = phone('Member phone', { audience: 'member' });
  try {
    const routes = [
      ['GET', '/my-apps/api/lc/workflows', undefined],
      ['GET', '/my-apps/api/lc/workflows/wf-1', undefined],
      ['POST', '/my-apps/api/lc/workflows/wf-1/run', { initialState: {} }],
      ['GET', '/my-apps/api/lc/runs', undefined],
      ['GET', '/my-apps/api/lc/runs/run-1', undefined],
      ['POST', '/my-apps/api/lc/runs/run-1/resume', { approved: true }],
      ['POST', '/my-apps/api/lc/runs/run-1/rewind', { checkpointId: 'cp-1' }],
      ['GET', '/my-apps/api/lc/memory', undefined],
      ['POST', '/my-apps/api/lc/memory', { layer: 'semantic', key: 'k', content: 'v' }],
      ['POST', '/my-apps/api/lc/memory/recall', { query: 'v' }],
      ['PATCH', '/my-apps/api/lc/memory/mem-1', { content: 'new' }],
      ['DELETE', '/my-apps/api/lc/memory/mem-1', undefined],
      ['GET', '/my-apps/api/lc/rag/docs', undefined],
      ['POST', '/my-apps/api/lc/rag/docs', { title: 'Note', content: 'Text' }],
      ['POST', '/my-apps/api/lc/rag/retrieve', { query: 'Text' }],
      ['DELETE', '/my-apps/api/lc/rag/docs/doc-1', undefined],
      ['GET', '/my-apps/api/lc/middleware', undefined],
      ['POST', '/my-apps/api/lc/middleware', { kind: 'rate_limit', config: { maxCallsPerMinute: 5 } }],
      ['PATCH', '/my-apps/api/lc/middleware/rule-1', { enabled: false }],
      ['DELETE', '/my-apps/api/lc/middleware/rule-1', undefined],
      ['POST', '/my-apps/api/lc/middleware/check', { toolName: 'read_file' }],
      ['GET', '/my-apps/api/lc/traces', undefined],
      ['GET', '/my-apps/api/lc/traces/trace-1', undefined],
      ['DELETE', '/my-apps/api/lc/traces/trace-1', undefined],
      ['POST', '/my-apps/api/lc/traces/trace-1/eval', { checks: { maxDurationMs: 1000 } }],
      ['GET', '/my-apps/api/lc/evals', undefined],
    ];
    for (const [method, route, body] of routes) {
      const answer = await request(port, {
        method,
        path: route,
        headers: { ...kid.auth, 'x-myagent-profile': 'owner' },
        body,
      });
      assert.equal(answer.status, 200, `${method} ${route}: ${answer.text}`);
      assert.equal(answer.json.profile, kid.profileId, `${method} ${route} must inject the member profile`);
      const forwarded = myApps.requests.at(-1);
      assert.equal(forwarded.headers['x-myagent-profile'], kid.profileId);
      assert.equal(forwarded.headers.authorization, `Bearer ${APPS_KEY}`);
      assert.equal(JSON.stringify(forwarded.headers).includes(kid.token), false);
    }
    const countBefore = myApps.requests.length;
    for (const [method, route] of [
      ['GET', '/my-apps/api/lc/unknown'],
      ['PUT', '/my-apps/api/lc/workflows'],
      ['GET', '/my-apps/api/lc/workflows/wf-1/run'],
      ['DELETE', '/my-apps/api/lc/memory/recall'],
      ['GET', '/my-apps/api/lc/memory/recall'],
      ['DELETE', '/my-apps/api/lc/middleware/check'],
      ['GET', '/my-apps/api/lc/rag/retrieve'],
      ['POST', '/my-apps/api/lc/traces'],
      ['POST', '/my-apps/api/lc/evals'],
      ['GET', '/my-apps/api/lc/workflows/wf-1/extra'],
    ]) {
      const answer = await request(port, { method, path: route, headers: kid.auth, body: method === 'GET' ? undefined : {} });
      assert.equal(answer.status, 403, `${method} ${route} must be 403 for members: ${answer.text}`);
      assert.deepEqual(answer.json, { error: OWNER_ONLY });
    }
    assert.equal(myApps.requests.length, countBefore, 'rejected member routes must not reach My apps');
    const ownerAnswer = await request(port, {
      path: '/my-apps/api/lc/workflows',
      headers: { ...owner.auth, 'x-myagent-profile': kid.profileId },
    });
    assert.equal(ownerAnswer.status, 200, ownerAnswer.text);
    assert.equal(ownerAnswer.json.profile, 'owner');
  } finally {
    await gateway.close();
    await myApps.close();
    await engine.close();
    phones.close();
    await cleanup();
  }
});

test('browser OAuth connect and callback paths proxy without a phone key while traversal and non-GET stay blocked', async () => {
  const { dir, cleanup } = await tempDir('task-3h-oauth-');
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {} });
  const engine = await startFake((req, res) => {
    if (req.url.startsWith('/api/apps/connect/')) {
      res.writeHead(302, {
        location: 'https://accounts.example.test/authorize?state=xyz',
        'x-nod-desktop-token': ENGINE_KEY,
        authorization: `Bearer ${ENGINE_KEY}`,
      });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, method: req.method, url: req.url }));
  });
  const myApps = await startFake((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url: req.url }));
  });
  const port = await freePort();
  const gateway = await startGateway({
    port,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => ({ address: myApps.origin, key: APPS_KEY }),
    phones,
    log: () => {},
    publicHost: () => TS_HOST,
  });
  try {
    const before = engine.requests.length;
    const connect = await request(port, {
      path: '/api/apps/connect/agenty-mcp-1234',
      headers: { host: TS_HOST },
    });
    assert.equal(connect.status, 302, connect.text);
    assert.equal(connect.headers.location, 'https://accounts.example.test/authorize?state=xyz');
    assert.equal(connect.headers['x-nod-desktop-token'], undefined, 'engine key must not leak to the browser');
    assert.equal(connect.headers.authorization, undefined, 'authorization must not leak to the browser');
    const connectSeen = engine.requests.at(-1);
    assert.equal(connectSeen.method, 'GET');
    assert.equal(connectSeen.url, '/api/apps/connect/agenty-mcp-1234');
    assert.equal(connectSeen.headers['x-nod-desktop-token'], ENGINE_KEY, 'gateway adds the engine key');
    assert.equal(connectSeen.headers['x-myagent-profile'], undefined);

    const callback = await request(port, {
      path: '/api/apps/callback?code=abc123&state=xyz',
      headers: { host: TS_HOST },
    });
    assert.equal(callback.status, 200, callback.text);
    assert.deepEqual(callback.json, {
      ok: true,
      method: 'GET',
      url: '/api/apps/callback?code=abc123&state=xyz',
    });
    assert.equal(callback.headers['x-nod-desktop-token'], undefined);
    assert.equal(callback.headers.authorization, undefined);
    const callbackSeen = engine.requests.at(-1);
    assert.equal(callbackSeen.url, '/api/apps/callback?code=abc123&state=xyz');
    assert.equal(callbackSeen.headers['x-nod-desktop-token'], ENGINE_KEY);
    assert.equal(engine.requests.length, before + 2);

    const blockedTraversal = [
      '/api/apps/connect/../../etc',
      '/api/apps/connect/%2e%2e%2fetc',
      '/api/apps/connect/abc%2Fdef',
      '/api/apps/callback/../etc',
    ];
    for (const route of blockedTraversal) {
      const answer = await request(port, { path: route, headers: { host: TS_HOST } });
      assert.ok(
        [400, 401, 403].includes(answer.status),
        `traversal path ${route} must be blocked, got ${answer.status}`,
      );
    }
    const blockedOthers = [
      ['GET', '/api/apps/connect/short'],
      ['GET', '/api/apps/connect/abc'],
      ['GET', '/api/apps/connect/bad$name'],
      ['GET', '/api/apps/connect/agenty-mcp-1234/extra'],
      ['GET', '/api/apps/callback/extra'],
      ['GET', '/api/apps/callbackish'],
      ['POST', '/api/apps/connect/agenty-mcp-1234'],
      ['PUT', '/api/apps/connect/agenty-mcp-1234'],
      ['POST', '/api/apps/callback?code=abc123'],
      ['DELETE', '/api/apps/callback'],
    ];
    for (const [method, route] of blockedOthers) {
      const answer = await request(port, {
        method,
        path: route,
        headers: { host: TS_HOST },
        body: method === 'GET' ? undefined : '{}',
      });
      assert.ok(
        [400, 401, 403].includes(answer.status),
        `${method} ${route} must stay blocked, got ${answer.status}`,
      );
    }
    assert.equal(engine.requests.length, before + 2, 'blocked browser requests must not reach the engine');
    assert.equal(myApps.requests.length, 0);
  } finally {
    await gateway.close();
    await engine.close();
    await myApps.close();
    phones.close();
    await cleanup();
  }
});

test('patch 54 adds lazy Agent Studio with five tabs and owner-only bridge wiring', async () => {
  assert.equal(fs.existsSync(patchFile), true, 'patch 54 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 54 must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(patchText), false, 'patch 54 must not carry old names');
  const changedFiles = [...patchText.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual(changedFiles, PATCH_FILES, 'patch 54 must change only the Agent Studio files');

  for (const rel of PATCH_FILES) {
    assert.equal(fs.existsSync(path.join(nodDir(), rel)), true, `prepared ${rel} must exist`);
  }

  const page = readPrepared('src/web/pages/agent-studio.tsx');
  const css = readPrepared('src/web/pages/agent-studio.css');
  const workspace = readPrepared('src/web/workspace.tsx');
  const desktop = readPrepared('src/web/lib/myagent-desktop.ts');
  const preload = readPrepared('desktop/preload/engine.cjs');
  const main = readPrepared('desktop/main/main.mjs');
  const pages = JSON.parse(readPrepared('src/shared/app-pages.json'));
  const groups = JSON.parse(readPrepared('src/shared/app-route-groups.json'));
  const navigation = readPrepared('src/web/lib/navigation.ts');
  const bots = readPrepared('src/web/components/bots.tsx');
  const pageTitle = readPrepared('src/web/components/page-title.tsx');
  const checkSource = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');

  assert.equal(pages['/agent-studio'], 'Agent Studio');
  const sidebar = groups.sidebar;
  const phonesAt = sidebar.indexOf('/phones');
  const studioAt = sidebar.indexOf('/agent-studio');
  assert.ok(phonesAt >= 0 && studioAt >= 0, 'Agent Studio must be in the sidebar');
  assert.ok(Math.abs(studioAt - phonesAt) <= 2, 'Agent Studio must sit right next to Phones');
  assert.ok(groups.workspace.includes('/agent-studio'), 'Agent Studio must be in the workspace routes');
  assert.match(navigation, /'\/agent-studio':/);
  assert.match(bots, /'\/agent-studio':\s*Workflow/);
  assert.match(bots, /import[\s\S]*\bWorkflow\b[\s\S]*from '\.\.\/ui\/common-icons'/);
  assert.match(pageTitle, /'\/agent-studio':/);

  assert.match(
    workspace,
    /const AgentStudio = lazyNamed\(\(\) => import\('\.\/pages\/agent-studio'\), 'AgentStudio'\);/,
    'Agent Studio must stay lazy-loaded',
  );
  assert.match(workspace, /\{path === '\/agent-studio' && <AgentStudio \/>\}/);
  assert.equal(
    /^import .*agent-studio/m.test(workspace),
    false,
    'Agent Studio must not be a static import in workspace',
  );

  assert.match(page, /export function AgentStudio\(/);
  for (const tab of ['Workflows', 'Memory', 'Knowledge (RAG)', 'Guardrails', 'Traces']) {
    assert.ok(page.includes(`label: '${tab}'`), `Agent Studio must have the ${tab} tab`);
  }
  for (const needed of [
    'Start run',
    'waiting_approval',
    'Approve',
    'Deny',
    'Rewind',
    'interruptPayload',
    'toolName',
    'Semantic',
    'Episodic',
    'Procedural',
    'Search in English or Persian',
    'Add memory',
    'Delete',
    'Index note',
    'Search notes',
    'Indexed notes',
    'as-grade-${result.grade}',
    'Add rule',
    'approval_gate',
    'rate_limit',
    'cost_cap',
    'Hard PII redaction is always active',
    'Run quick eval',
    'Span tree',
    'spanCount',
    'durationMs',
    'status',
    'Agent Studio is not available in this window.',
  ]) {
    assert.ok(page.includes(needed), `Agent Studio page must include: ${needed}`);
  }
  assert.ok(page.includes('type="submit"') && page.includes('aria-label="Agent Studio"'));
  assert.equal(/\bTODO\b|\bFIXME\b/.test(page), false, 'Agent Studio page must have no TODO');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(css), false, 'Agent Studio CSS must have no TODO');
  for (const needed of [
    '.as-grade-high',
    '.as-grade-medium',
    '.as-status-waiting_approval',
    '@media (max-width: 640px)',
    '@media (prefers-reduced-motion: reduce)',
  ]) {
    assert.ok(css.includes(needed), `Agent Studio CSS must include: ${needed}`);
  }

  assert.match(
    main,
    /import \{ createLangchainBridge \} from '\.\/myagent\/langchain-bridge\.mjs';/,
    'main must import the bridge module',
  );
  assert.match(
    main,
    /const langchainBridge = createLangchainBridge\(\{\s+getTarget: \(\) => phoneAccess\?\.myAppsTarget\?\.\(\) \?\? null,\s+\}\);/,
    'main must give the bridge the local My apps target only',
  );
  assert.match(
    main,
    /ipcMain\.handle\('myagent:langchain:request', async \(event, action, payload\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);\n\s+return langchainBridge\.request\(action, payload\);\n\s+\}\);/,
    'the Agent Studio IPC handler must sit behind isEngine(event)',
  );
  assert.equal(
    [...main.matchAll(/ipcMain\.handle\('myagent:langchain:/g)].length,
    1,
    'there must be one guarded Agent Studio IPC channel',
  );
  assert.match(preload, /langchain:\s*\{/);
  assert.match(preload, /invoke\('myagent:langchain:request', 'workflows\.list'\)/);
  for (const action of LANGCHAIN_ACTIONS) {
    assert.ok(
      preload.includes(`'${action}'`),
      `preload must expose the ${action} action`,
    );
  }
  assert.equal(
    [...preload.matchAll(/invoke\('myagent:langchain:request'/g)].length >= LANGCHAIN_ACTIONS.length,
    true,
  );

  assert.match(desktop, /langchain\?: \{/);
  assert.match(desktop, /export async function myAgentLangchainCall/);
  assert.match(desktop, /export type MyAgentLangchainBridge/);
  assert.equal(
    desktop.includes('myagent:langchain'),
    false,
    'the renderer library must not name the IPC channel',
  );
  assert.equal(page.includes('myagent:langchain'), false, 'the page must not name the IPC channel');
  assert.equal(page.includes('ipcRenderer'), false, 'the page must not use ipcRenderer directly');

  assert.match(
    checkSource,
    /const myagentParts = \[[\s\S]*?'langchain-bridge\.mjs',[\s\S]*?\];/,
    'check.mjs myagentParts must include langchain-bridge.mjs',
  );
  const appBridge = fs.readFileSync(bridgePath, 'utf8');
  const preparedBridge = readPrepared('desktop/main/myagent/langchain-bridge.mjs');
  const normalize = (text) => text.replace(/\r\n/g, '\n');
  assert.equal(
    normalize(preparedBridge),
    normalize(appBridge),
    'the prepared langchain-bridge.mjs must match app/langchain-bridge.mjs',
  );
  assert.equal(/\bTODO\b|\bFIXME\b/.test(appBridge), false, 'app/langchain-bridge.mjs must have no TODO');
});

test('patch 54 applies cleanly to the prepared tree in both directions', async () => {
  const { dir, cleanup } = await tempDir('task-3h-patch-');
  try {
    for (const rel of PATCH_FILES) {
      const target = path.join(dir, rel);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.copyFile(path.join(nodDir(), rel), target);
    }
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) };
    const reverse = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '--reverse', patchFile],
      { cwd: dir, encoding: 'utf8', env },
    );
    assert.equal(reverse.status, 0, `patch 54 must reverse-apply cleanly: ${reverse.stderr}`);
    assert.equal(
      fs.existsSync(path.join(dir, 'src/web/pages/agent-studio.tsx')),
      false,
      'reversing patch 54 must remove the new Agent Studio page',
    );
    assert.equal(
      fs.existsSync(path.join(dir, 'src/web/pages/agent-studio.css')),
      false,
      'reversing patch 54 must remove the new Agent Studio CSS',
    );
    const baseWorkspace = await fs.promises.readFile(
      path.join(dir, 'src', 'web', 'workspace.tsx'),
      'utf8',
    );
    assert.equal(
      baseWorkspace.includes('AgentStudio'),
      false,
      'the base workspace must not have Agent Studio before the patch',
    );
    const basePages = JSON.parse(
      await fs.promises.readFile(path.join(dir, 'src', 'shared', 'app-pages.json'), 'utf8'),
    );
    assert.equal('/agent-studio' in basePages, false, 'the base app pages must not list Agent Studio');

    const check = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--check', '--whitespace=nowarn', patchFile],
      { cwd: dir, encoding: 'utf8', env },
    );
    assert.equal(check.status, 0, `patch 54 must apply cleanly to the base: ${check.stderr}`);
    const apply = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', patchFile],
      { cwd: dir, encoding: 'utf8', env },
    );
    assert.equal(apply.status, 0, `patch 54 must apply cleanly: ${apply.stderr}`);
    for (const rel of PATCH_FILES) {
      assert.equal(
        await fs.promises.readFile(path.join(dir, rel), 'utf8'),
        await fs.promises.readFile(path.join(nodDir(), rel), 'utf8'),
        `the prepared ${rel} must match patch 54 applied to the base`,
      );
    }
  } finally {
    await cleanup();
  }
});
