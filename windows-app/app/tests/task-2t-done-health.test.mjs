// TASK-2T: Done means done. Proof badges, connection health and low-credit forecast.
// Unit tests for the pure trust-health module, an integration test against fake
// local engine and service HTTP servers, and source checks for the IPC, preload,
// bridge and UI wiring in the prepared app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'trust-health.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

function sendJson(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

test('evaluateCompletionProof accepts a safe https link as Done', async () => {
  const { evaluateCompletionProof } = await import(moduleUrl);
  const fromSummary = evaluateCompletionProof({
    summary: 'Booked your table. Receipt: https://example.com/orders/42',
    status: 'done',
  });
  assert.equal(fromSummary.status, 'confirmed');
  assert.equal(fromSummary.badge, 'Done');
  assert.ok(fromSummary.proofs.some((proof) => proof.kind === 'link'));
  assert.ok(fromSummary.proofs.some((proof) => proof.value.startsWith('https://example.com/')));
  assert.ok(fromSummary.proofs.length <= 6);

  const fromLinks = evaluateCompletionProof({
    summary: 'Sent the message',
    links: [{ label: 'Open message', url: 'http://localhost.example.test/item/7' }],
  });
  assert.equal(fromLinks.status, 'confirmed');
  assert.equal(fromLinks.badge, 'Done');
  assert.ok(fromLinks.proofs.some((proof) => proof.kind === 'link' && proof.value.includes('/item/7')));

  const fromReceiptUrl = evaluateCompletionProof({ receiptUrl: 'https://pay.example.test/r/1' });
  assert.equal(fromReceiptUrl.status, 'confirmed');
  assert.ok(fromReceiptUrl.proofs.some((proof) => proof.kind === 'link'));
});

test('evaluateCompletionProof rejects unsafe javascript: and file: links', async () => {
  const { evaluateCompletionProof } = await import(moduleUrl);
  const unsafe = evaluateCompletionProof({
    summary: 'Clicked javascript:alert(1) and opened file:///C:/Windows/secret.txt',
    links: ['javascript:alert(1)', 'file:///C:/Users/Ada/secret.txt', { url: 'data:text/html,<h1>x</h1>' }],
    receiptUrl: 'javascript:alert(2)',
    output: 'file:///C:/private/keys.json',
  });
  assert.equal(unsafe.status, 'unconfirmed');
  assert.equal(unsafe.badge, 'Not confirmed');
  assert.deepEqual(unsafe.proofs, []);
  for (const proof of unsafe.proofs) {
    assert.equal(/javascript:|file:|data:/i.test(proof.value), false);
  }
});

test('evaluateCompletionProof accepts reference IDs as Done', async () => {
  const { evaluateCompletionProof } = await import(moduleUrl);
  const explicit = evaluateCompletionProof({
    summary: 'Order placed',
    confirmationId: 'CONF-778899',
    status: 'completed',
  });
  assert.equal(explicit.status, 'confirmed');
  assert.equal(explicit.badge, 'Done');
  assert.ok(explicit.proofs.some((proof) => proof.kind === 'reference' && proof.value === 'CONF-778899'));

  const inText = evaluateCompletionProof({
    summary: 'Your order is confirmed. Order ID: A-12345 and #98765',
  });
  assert.equal(inText.status, 'confirmed');
  const values = inText.proofs.filter((proof) => proof.kind === 'reference').map((proof) => proof.value);
  assert.ok(values.some((value) => value.includes('A-12345')), JSON.stringify(values));
  assert.ok(values.includes('#98765'), JSON.stringify(values));

  const message = evaluateCompletionProof({ messageId: 'msg-55' });
  assert.equal(message.status, 'confirmed');
  assert.ok(message.proofs.some((proof) => proof.kind === 'reference'));

  const refToken = evaluateCompletionProof({ output: 'Done. Ref: 55-7788' });
  assert.equal(refToken.status, 'confirmed');
  assert.ok(refToken.proofs.some((proof) => proof.kind === 'reference'));
});

test('evaluateCompletionProof accepts file and picture artifacts as Done', async () => {
  const { evaluateCompletionProof } = await import(moduleUrl);
  const doc = evaluateCompletionProof({
    summary: 'Wrote the report',
    artifacts: [{ id: 'art-1', name: 'report.pdf', mimeType: 'application/pdf' }],
  });
  assert.equal(doc.status, 'confirmed');
  assert.equal(doc.badge, 'Done');
  assert.ok(doc.proofs.some((proof) => proof.kind === 'artifact' && proof.value === 'report.pdf'));

  const picture = evaluateCompletionProof({
    summary: 'Saved the picture',
    attachments: [{ id: 'att-2', name: 'cover.png', mimeType: 'image/png', url: 'https://files.example.test/cover.png' }],
  });
  assert.equal(picture.status, 'confirmed');
  assert.ok(picture.proofs.some((proof) => proof.kind === 'artifact' && proof.label === 'Picture'));

  const byId = evaluateCompletionProof({ files: [{ id: 'file-77' }], status: 'done' });
  assert.equal(byId.status, 'confirmed');
  assert.ok(byId.proofs.some((proof) => proof.kind === 'artifact' && proof.value === 'file-77'));

  // Deduplication and the cap of six proofs.
  const many = evaluateCompletionProof({
    summary: 'Many files',
    artifacts: Array.from({ length: 10 }, (_, index) => ({ id: `f-${index}`, name: `file-${index}.txt` })),
  });
  assert.equal(many.status, 'confirmed');
  assert.equal(many.proofs.length, 6);
  const values = many.proofs.map((proof) => proof.value);
  assert.equal(new Set(values).size, values.length, 'proofs must be unique');

  const duplicate = evaluateCompletionProof({
    summary: 'Same file twice',
    artifacts: [{ id: 'a', name: 'same.txt' }, { id: 'b', name: 'same.txt' }],
  });
  assert.equal(duplicate.proofs.filter((proof) => proof.value === 'same.txt').length, 1);
});

test('evaluateCompletionProof says Not confirmed without concrete proof', async () => {
  const { evaluateCompletionProof } = await import(moduleUrl);
  for (const run of [
    null,
    undefined,
    {},
    { summary: 'Called the bank', status: 'done' },
    { output: 'All finished.', result: 'Looks good.' },
    { summary: 'No proof here. The reference is unknown.', status: 'completed' },
  ]) {
    const answer = evaluateCompletionProof(run);
    assert.equal(answer.status, 'unconfirmed', JSON.stringify(run));
    assert.equal(answer.badge, 'Not confirmed');
    assert.deepEqual(answer.proofs, []);
    assert.equal(typeof answer.reason, 'string');
    assert.ok(answer.reason.length > 5);
  }
});

test('checkConnectionsHealth passes when everything is connected and ignores never-connected apps', async () => {
  const { checkConnectionsHealth } = await import(moduleUrl);
  const healthy = checkConnectionsHealth(
    [
      { slug: 'gmail', name: 'Gmail', status: 'connected', connectionId: 'c-1' },
      { slug: 'calendar', name: 'Calendar', status: 'connected', connectionId: 'c-2' },
    ],
    [{ id: 'telegram', name: 'Telegram', status: 'configured' }],
  );
  assert.equal(healthy.healthy, true);
  assert.deepEqual(healthy.issues, []);
  assert.equal(healthy.totalChecked, 3);

  const never = checkConnectionsHealth(
    [
      { slug: 'gmail', name: 'Gmail', status: 'not_connected' },
      { slug: 'calendar', name: 'Calendar', status: 'available' },
      { slug: 'notion', name: 'Notion', status: 'not_configured' },
    ],
    [{ id: 'telegram', name: 'Telegram', status: 'disabled' }],
  );
  assert.equal(never.healthy, true);
  assert.deepEqual(never.issues, []);
  assert.equal(never.totalChecked, 0);
});

test('checkConnectionsHealth reports expired, errored and disconnected apps with Reconnect route', async () => {
  const { checkConnectionsHealth } = await import(moduleUrl);
  const apps = [
    { slug: 'gmail', name: 'Gmail', status: 'expired', connectionId: 'c-1' },
    { slug: 'slack', name: 'Slack', status: 'error', connectionId: 'c-2', lastError: 'Token failed' },
    { slug: 'drive', name: 'Drive', status: 'disconnected', connectionId: 'c-3' },
    { slug: 'notion', name: 'Notion', status: 'connected', connectionId: 'c-4', needsReauth: true },
    { slug: 'unused', name: 'Unused', status: 'not_connected' },
  ];
  const channels = [
    { id: 'telegram', name: 'Telegram', status: 'configured' },
    { id: 'whatsapp', name: 'WhatsApp', status: 'error', error: 'Session closed' },
  ];
  const answer = checkConnectionsHealth(apps, channels);
  assert.equal(answer.healthy, false);
  assert.equal(answer.issues.length, 5);
  for (const issue of answer.issues) {
    assert.equal(typeof issue.id, 'string');
    assert.ok(issue.id.length > 0);
    assert.equal(typeof issue.reason, 'string');
    assert.ok(issue.reason.includes('reconnect') || issue.reason.includes('Reconnect') || issue.reason.includes('sign in') || issue.reason.includes('revoked'));
    if (issue.kind === 'app') assert.equal(issue.reconnectRoute, '/apps');
    else assert.equal(issue.reconnectRoute, '/channels');
  }
  const gmail = answer.issues.find((issue) => issue.id === 'gmail');
  assert.equal(gmail.kind, 'app');
  assert.equal(gmail.status, 'expired');
  assert.equal(gmail.reconnectRoute, '/apps');
  const whatsapp = answer.issues.find((issue) => issue.id === 'whatsapp');
  assert.equal(whatsapp.kind, 'channel');
  assert.equal(whatsapp.reconnectRoute, '/channels');
  assert.equal(answer.issues.some((issue) => issue.id === 'unused'), false);
  assert.equal(answer.issues.some((issue) => issue.id === 'telegram'), false);
  // Five unhealthy connections plus the one healthy configured channel.
  assert.equal(answer.totalChecked, 6);

  // Object forms (as the local service returns them) and disabled/never-connected apps.
  const wrapped = checkConnectionsHealth(
    { apps: [{ slug: 'gmail', name: 'Gmail', status: 'revoked', connectionId: 'c-1' }] },
    { channels: [{ provider: 'telegram', name: 'Telegram', status: 'needs_reconnect' }] },
  );
  assert.equal(wrapped.healthy, false);
  assert.equal(wrapped.issues.some((issue) => issue.kind === 'channel' && issue.reconnectRoute === '/channels'), true);
});

test('evaluateCreditForecast is ok for comfortable usage and no limit', async () => {
  const { evaluateCreditForecast } = await import(moduleUrl);
  const fine = evaluateCreditForecast({
    usedUsd: 10,
    limitUsd: 100,
    periodDaysElapsed: 10,
    periodDaysTotal: 30,
    recent24hUsd: 1,
    label: 'My Agent credit',
  });
  assert.equal(fine.level, 'ok');
  assert.equal(fine.warning, false);
  assert.equal(fine.remainingUsd, 90);
  assert.equal(fine.usedPercent, 10);
  assert.equal(fine.estimatedHoursLeft, 2160);
  assert.equal(fine.label, 'My Agent credit');

  for (const bucket of [
    { usedUsd: 10, limitUsd: 0 },
    { usedUsd: 10, limitUsd: null },
    { usedUsd: 10 },
    { usedUsd: 50, limitUsd: -5 },
  ]) {
    const answer = evaluateCreditForecast(bucket);
    assert.equal(answer.level, 'ok', JSON.stringify(bucket));
    assert.equal(answer.warning, false);
  }
});

test('evaluateCreditForecast warns a day ahead when burn rate runs out in 24h', async () => {
  const { evaluateCreditForecast } = await import(moduleUrl);
  const fast = evaluateCreditForecast({
    usedUsd: 80,
    limitUsd: 100,
    periodDaysElapsed: 10,
    periodDaysTotal: 30,
    recent24hUsd: 25,
    label: 'My Agent credit',
  });
  assert.equal(fast.level, 'low');
  assert.equal(fast.warning, true);
  assert.equal(fast.headline, 'Credit running low');
  assert.equal(fast.remainingUsd, 20);
  assert.ok(fast.estimatedHoursLeft !== null && fast.estimatedHoursLeft <= 24);
  assert.match(fast.detail, /\$20\.00/);
  assert.match(fast.detail, /hours/);

  // Average daily rate when there is no recent 24h figure.
  const average = evaluateCreditForecast({
    usedUsd: 90,
    limitUsd: 100,
    periodDaysElapsed: 9,
    periodDaysTotal: 30,
  });
  assert.equal(average.level, 'low');
  assert.equal(average.warning, true);
  assert.ok(average.estimatedHoursLeft !== null && average.estimatedHoursLeft <= 24);
});

test('evaluateCreditForecast warns at 85% used and when the limit is reached', async () => {
  const { evaluateCreditForecast } = await import(moduleUrl);
  const near = evaluateCreditForecast({
    usedUsd: 86,
    limitUsd: 100,
    periodDaysElapsed: 20,
    periodDaysTotal: 30,
    recent24hUsd: 0.5,
  });
  assert.equal(near.level, 'low');
  assert.equal(near.warning, true);
  assert.equal(near.headline, 'Credit running low');
  assert.ok(near.usedPercent >= 85);

  const done = evaluateCreditForecast({
    usedUsd: 100,
    limitUsd: 100,
    periodDaysElapsed: 20,
    periodDaysTotal: 30,
    recent24hUsd: 5,
  });
  assert.equal(done.level, 'exhausted');
  assert.equal(done.warning, true);
  assert.equal(done.headline, 'Credit limit reached');
  assert.equal(done.remainingUsd, 0);

  const over = evaluateCreditForecast({ usedUsd: 120, limitUsd: 100 });
  assert.equal(over.level, 'exhausted');
  assert.equal(over.warning, true);
  assert.equal(over.remainingUsd, 0);
});

test('evaluateCreditForecast handles an array of budget buckets and takes the worst', async () => {
  const { evaluateCreditForecast } = await import(moduleUrl);
  const answer = evaluateCreditForecast([
    { label: 'My Agent credit', usedUsd: 10, limitUsd: 100, recent24hUsd: 1, periodDaysElapsed: 10 },
    { label: 'Media budget', usedUsd: 19, limitUsd: 20, recent24hUsd: 2, periodDaysElapsed: 10 },
  ]);
  assert.equal(answer.level, 'low');
  assert.equal(answer.warning, true);
  assert.equal(answer.headline, 'Credit running low');
  assert.equal(answer.label, 'Media budget');
  assert.equal(answer.buckets.length, 2);
  assert.equal(answer.buckets[0].level, 'ok');
  assert.equal(answer.buckets[1].level, 'low');

  const exhausted = evaluateCreditForecast([
    { label: 'My Agent credit', usedUsd: 10, limitUsd: 100 },
    { label: 'Media budget', usedUsd: 20, limitUsd: 20 },
  ]);
  assert.equal(exhausted.level, 'exhausted');
  assert.equal(exhausted.headline, 'Credit limit reached');

  const empty = evaluateCreditForecast([]);
  assert.equal(empty.level, 'ok');
  assert.equal(empty.warning, false);
});

async function startFakeEngine() {
  const requests = [];
  const server = await startServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    requests.push({ path: url.pathname, headers: request.headers });
    if (url.pathname === '/api/apps') {
      return sendJson(response, [
        { slug: 'gmail', name: 'Gmail', status: 'connected', connectionId: 'c-1' },
        { slug: 'calendar', name: 'Calendar', status: 'expired', connectionId: 'c-2' },
        { slug: 'notion', name: 'Notion', status: 'not_connected' },
      ]);
    }
    if (url.pathname === '/api/channels') {
      return sendJson(response, {
        channels: [{ id: 'telegram', name: 'Telegram', status: 'configured' }],
        error: null,
      });
    }
    if (url.pathname === '/api/trust') {
      return sendJson(response, {
        week: { things: 1, actions: 2, spentUsd: 4, planUsd: 0 },
        month: {
          start: '2026-12-01T00:00:00.000Z',
          days: 31,
          elapsedDays: 25,
          spentUsd: 45,
          forecastUsd: 55.8,
          planUsd: 0,
          daily: [1, 2, 2.5, 2.5],
          unpriced: false,
          planUsage: false,
          proactiveUsd: 0,
        },
        limit: { monthlyUsd: 50, reached: false },
        taskUsd: null,
        entries: [],
        next: null,
      });
    }
    if (url.pathname === '/api/schedules') return sendJson(response, []);
    if (url.pathname === '/api/tasks') {
      return sendJson(response, [
        {
          id: 'task-1',
          title: 'Order the printer ink',
          result: 'Ordered. Confirmation: https://shop.example.test/order/123',
          state: 'done',
          closedAt: '2026-12-31T09:00:00.000Z',
          updatedAt: '2026-12-31T09:00:00.000Z',
          createdAt: '2026-12-31T08:00:00.000Z',
        },
        {
          id: 'task-2',
          title: 'Check the mailbox',
          result: 'Nothing new.',
          state: 'done',
          closedAt: '2026-12-30T09:00:00.000Z',
          updatedAt: '2026-12-30T09:00:00.000Z',
          createdAt: '2026-12-30T08:00:00.000Z',
        },
        {
          id: 'task-open',
          title: 'Still running',
          result: '',
          state: 'open',
          closedAt: null,
        },
      ]);
    }
    return sendJson(response, { error: 'Not found.' }, 404);
  });
  return { ...server, requests };
}

async function startFakeService() {
  const requests = [];
  const server = await startServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    requests.push(`${request.method} ${url.pathname}`);
    if (url.pathname === '/api/shared-settings') {
      return sendJson(response, { revision: 3, values: {} });
    }
    if (url.pathname === '/api/media/settings') {
      return sendJson(response, {
        defaultPictureModel: null,
        defaultVideoModel: null,
        dailyLimitUsd: 10,
        monthlyLimitUsd: 20,
        spentToday: 2,
        spentThisMonth: 12,
      });
    }
    return sendJson(response, { error: 'Not found.' }, 404);
  });
  return { ...server, requests };
}

function fetchEngine(origin, token = 'secret-token-should-never-leak') {
  return (apiPath, options = {}) =>
    fetch(`${origin}${apiPath}`, {
      ...options,
      headers: { ...(options.headers || {}), authorization: `Bearer ${token}` },
    });
}

function fetchService(origin) {
  return async (method, apiPath, options = {}) => {
    const response = await fetch(`${origin}${apiPath}`, {
      method,
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
    });
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
  };
}

test('getDoneHealthSnapshot reads engine and service, tolerates offline service and leaks no token', async () => {
  const { getDoneHealthSnapshot } = await import(moduleUrl);
  const engine = await startFakeEngine();
  const service = await startFakeService();
  try {
    const secret = 'secret-token-should-never-leak';
    const snapshot = await getDoneHealthSnapshot({
      engineCall: fetchEngine(engine.origin, secret),
      serviceCall: fetchService(service.origin),
      now: new Date('2027-01-01T12:00:00.000Z'),
    });
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.checkedAt, '2027-01-01T12:00:00.000Z');
    assert.equal(snapshot.connections.healthy, false);
    const issue = snapshot.connections.issues.find((item) => item.id === 'calendar');
    assert.ok(issue);
    assert.equal(issue.reconnectRoute, '/apps');
    assert.equal(snapshot.connections.issues.some((item) => item.id === 'notion'), false);

    assert.equal(snapshot.credit.warning, true);
    assert.equal(snapshot.credit.level, 'low');
    assert.equal(snapshot.credit.headline, 'Credit running low');
    assert.equal(snapshot.credit.buckets.length, 2);
    assert.ok(snapshot.credit.buckets.some((bucket) => bucket.label === 'Media budget'));

    assert.equal(snapshot.recentRuns.length, 2);
    const confirmed = snapshot.recentRuns.find((run) => run.id === 'task-1');
    const unconfirmed = snapshot.recentRuns.find((run) => run.id === 'task-2');
    assert.equal(confirmed.proof.status, 'confirmed');
    assert.equal(confirmed.proof.badge, 'Done');
    assert.equal(unconfirmed.proof.status, 'unconfirmed');
    assert.equal(unconfirmed.proof.badge, 'Not confirmed');
    assert.equal(snapshot.recentRuns.some((run) => run.id === 'task-open'), false);

    const text = JSON.stringify(snapshot);
    assert.equal(text.includes(secret), false, 'the snapshot must not leak a token');
    assert.equal(text.includes('Bearer'), false);
    assert.equal(text.includes('authorization'), false);

    // Service off: engine health and credit still work, with a plain-English warning.
    const offline = await getDoneHealthSnapshot({
      engineCall: fetchEngine(engine.origin, secret),
      serviceCall: async () => {
        throw new Error('My apps is not reachable.');
      },
      now: new Date('2027-01-01T12:00:00.000Z'),
    });
    assert.equal(offline.ok, true);
    assert.equal(offline.connections.healthy, false);
    assert.equal(offline.credit.warning, true);
    assert.ok(offline.credit.buckets.length >= 1);
    assert.ok(offline.warnings.length >= 1);
    assert.ok(offline.warnings.some((warning) => /My apps/i.test(warning)));
    assert.equal(JSON.stringify(offline).includes(secret), false);
  } finally {
    await engine.close();
    await service.close();
  }
});

test('getDoneHealthSnapshot tolerates missing optional endpoints and a missing engine', async () => {
  const { getDoneHealthSnapshot } = await import(moduleUrl);
  const engine = await startFakeEngine();
  try {
    // An engine that answers only the required apps route and 404s the rest.
    const minimalCall = (apiPath, options = {}) => {
      if (apiPath === '/api/apps') return fetchEngine(engine.origin)(apiPath, options);
      return Promise.resolve({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found.' }),
      });
    };
    const minimal = await getDoneHealthSnapshot({
      engineCall: minimalCall,
      serviceCall: null,
      now: new Date('2027-01-01T12:00:00.000Z'),
    });
    assert.equal(minimal.ok, true);
    assert.equal(minimal.connections.healthy, false);
    assert.equal(minimal.connections.issues.length, 1);
    assert.equal(minimal.credit.warning, false);
    assert.equal(minimal.credit.level, 'ok');
    assert.deepEqual(minimal.recentRuns, []);
    assert.ok(minimal.warnings.some((warning) => /credit/i.test(warning)));
    assert.ok(minimal.warnings.some((warning) => /My apps/i.test(warning)));

    const down = await getDoneHealthSnapshot({
      engineCall: async () => {
        throw new Error('My Agent is not ready.');
      },
      serviceCall: null,
    });
    assert.equal(down.ok, true);
    assert.equal(down.connections.healthy, true);
    assert.deepEqual(down.connections.issues, []);
    assert.equal(down.credit.warning, false);
    assert.deepEqual(down.recentRuns, []);
    assert.ok(down.warnings.length >= 2);
  } finally {
    await engine.close();
  }
});

test('health IPC, preload, bridge and Windows UI are wired with safe checks', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(main, /import \{ getDoneHealthSnapshot \} from '\.\/myagent\/trust-health\.mjs';/);
  assert.match(
    main,
    /ipcMain\.handle\('myagent:health:snapshot', async \(event\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);/,
  );
  const start = main.indexOf("ipcMain.handle('myagent:health:snapshot'");
  const end = main.indexOf("ipcMain.handle('myagent:backup:status'");
  assert.ok(start > 0 && end > start, 'health handler must exist');
  const handler = main.slice(start, end);
  assert.match(handler, /getDoneHealthSnapshot\(\{/);
  assert.match(handler, /engineRequest\(apiPath, options\)/);
  assert.match(handler, /phoneAccess\.serviceCall\(method, apiPath, options\)/);
  assert.equal(/authToken|engineOrigin|Bearer/.test(handler), false, 'tokens stay in main only');

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /health: \{\n    snapshot: \(\) => invoke\('myagent:health:snapshot'\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'health?: {',
    'export async function myAgentHealthSnapshot',
    'export type MyAgentHealthSnapshot',
    'export type MyAgentProof',
    'export type MyAgentCreditForecast',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.equal(bridge.includes('myagent:health:snapshot'), false, 'the renderer bridge must not name the IPC channel');
  assert.match(bridge, /snapshot\(\): Promise<MyAgentHealthSnapshot>/);

  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /import \{ HealthBanner \} from '\.\/components\/health-banner';/);
  assert.match(workspace, /<HealthBanner \/>/);

  const reminders = read('src/web/pages/tasks-reminders.tsx');
  assert.match(reminders, /import \{ ProofHealthPanel \} from '\.\.\/components\/health-banner';/);
  assert.match(reminders, /<ProofHealthPanel \/>/);

  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'components', 'health-banner.tsx')), true);
  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'components', 'health-banner.css')), true);

  const ui = read('src/web/components/health-banner.tsx');
  for (const needed of [
    'Not confirmed',
    'Reconnect',
    'Credit running low',
    'Review limits',
    'Check now',
    'No link, number, or file proof was attached.',
    'Proof &amp; health',
    'dir="auto"',
    'aria-live="polite"',
    'role="status"',
    'myAgentHealthSnapshot',
    'navigate',
    'target="_blank"',
    'rel="noopener noreferrer"',
    'POLL_MS',
    "addEventListener('focus'",
  ]) {
    assert.ok(ui.includes(needed), `health banner UI is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(ui), false, 'the UI must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(ui), false, 'the UI must not say old names');
  assert.equal(ui.includes('authToken') || ui.includes('engineOrigin') || ui.includes('127.0.0.1'), false);
  assert.equal(ui.includes('myagent:health:snapshot'), false, 'the UI must not name the IPC channel');

  const css = read('src/web/components/health-banner.css');
  assert.match(css, /\.hb-banner/);
  assert.match(css, /\.hb-panel/);
  assert.match(css, /--color-bg-raised|--color-bg-page/);
  assert.match(css, /--color-text-secondary/);
  assert.match(css, /--warning-soft/);
  assert.match(css, /--success-soft/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(max-width: 640px\)/);

  const moduleText = fs.readFileSync(path.join(appRoot, 'app', 'trust-health.mjs'), 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'the module must not carry old names');
  assert.equal(
    moduleText.includes('authToken') || moduleText.includes('engineOrigin') || moduleText.includes('Bearer'),
    false,
    'the module must not handle tokens',
  );

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'trust-health\.mjs'/, 'check.mjs must require trust-health.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'trust-health.mjs');
  assert.equal(fs.existsSync(prepared), true, 'trust-health.mjs must be copied into the prepared main process');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(fs.readFileSync(prepared, 'utf8')), false);
});
