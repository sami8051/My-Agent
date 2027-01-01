import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { ApiClient, ApiError } from '../src/api/client.ts';
import type { FetchLike } from '../src/api/client.ts';
import {
  APPS_FALLBACK_MESSAGE,
  APPS_OLDER_SERVER_MESSAGE,
  DISCOVERY_UNAVAILABLE_MESSAGE,
  MCP_ACCESS_NOTE,
  MCP_AUTH_OPTIONS,
  MCP_SECRET_NOTE,
  SETUP_CANCELLED_MESSAGE,
  allowedAuthUrl,
  appIconCandidates,
  appIconPathForCatalog,
  appIconPathForConnection,
  appsErrorMessage,
  discoveryErrorMessage,
  discoveryIdFromUrl,
  discoveryNextStep,
  hostFromEndpoint,
  isCustomMcpSlug,
  isLocalHost,
  isOlderServerError,
  isSameOriginIconUrl,
  parseDiscovery,
  parseSetupStatus,
  setupAppFor,
  setupCompleted,
  setupErrorMessage,
  setupHashForUrl,
  validateMcpName,
  validateMcpServerInput,
} from '../src/lib/apps-mcp.ts';
import { sha256Hex } from '../src/lib/sha256.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

// ---------------------------------------------------------------------------
// 1. Pure unit tests for src/lib/apps-mcp.ts
// ---------------------------------------------------------------------------

test('custom MCP server validation accepts https public and http local addresses', () => {
  assert.deepEqual(
    validateMcpServerInput({
      name: '  My   workspace  ',
      endpoint: 'https://example.com/mcp/',
      auth: 'bearer',
    }),
    {
      ok: true,
      value: { name: 'My workspace', endpoint: 'https://example.com/mcp', auth: 'bearer' },
    },
  );
  assert.deepEqual(
    validateMcpServerInput({
      name: 'Public',
      endpoint: 'mcp.example.com/mcp',
      auth: 'x-api-key',
    }),
    {
      ok: true,
      value: { name: 'Public', endpoint: 'https://mcp.example.com/mcp', auth: 'x-api-key' },
    },
  );
  for (const endpoint of [
    'http://127.0.0.1:3000/mcp',
    'http://localhost:8080/mcp',
    'http://192.168.1.20:3000/mcp',
    'http://10.0.0.5:3000/mcp',
    'http://mcp.local/mcp',
    '127.0.0.1:3000/mcp',
  ]) {
    const result = validateMcpServerInput({ name: 'Local', endpoint, auth: 'bearer' });
    assert.equal(result.ok, true, `${endpoint} is allowed locally`);
  }
  const local = validateMcpServerInput({
    name: 'Local',
    endpoint: '127.0.0.1:3000/mcp',
    auth: 'oauth',
    clientIdRequired: true,
  });
  assert.equal(local.ok, true);
  if (local.ok) {
    assert.equal(local.value.endpoint, 'http://127.0.0.1:3000/mcp');
    assert.equal(local.value.clientIdRequired, true);
  }

  // https is required for non-local hosts.
  const plain = validateMcpServerInput({
    name: 'Remote',
    endpoint: 'http://example.com/mcp',
    auth: 'oauth',
  });
  assert.equal(plain.ok, false);
  if (!plain.ok) assert.ok(plain.error.includes('https://'));

  assert.equal(validateMcpServerInput({ name: '', endpoint: 'https://a.com/mcp', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'x'.repeat(81), endpoint: 'https://a.com/mcp', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'bad\u0007name', endpoint: 'https://a.com/mcp', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'A', endpoint: 'https://a.com/mcp?x=1', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'A', endpoint: 'https://a.com/mcp#frag', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'A', endpoint: 'https://user:pass@a.com/mcp', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'A', endpoint: 'ftp://a.com/mcp', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'A', endpoint: 'not a url', auth: 'oauth' }).ok, false);
  assert.equal(validateMcpServerInput({ name: 'A', endpoint: 'https://a.com/mcp', auth: 'none' }).ok, false);
  assert.equal(
    validateMcpServerInput({ name: 'A', endpoint: 'https://a.com/mcp', auth: 'bearer', clientIdRequired: true }).ok,
    false,
  );
  assert.equal(validateMcpServerInput({ name: 'A', endpoint: 'https://a.com/mcp', auth: 'oauth', clientIdRequired: 'yes' }).ok, false);

  assert.equal(isLocalHost('localhost'), true);
  assert.equal(isLocalHost('127.0.0.1'), true);
  assert.equal(isLocalHost('192.168.4.2'), true);
  assert.equal(isLocalHost('172.20.0.1'), true);
  assert.equal(isLocalHost('example.com'), false);
  assert.equal(validateMcpName('  Server  ').ok, true);
  assert.deepEqual(validateMcpName('  Server  '), { ok: true, value: 'Server' });
  assert.equal(validateMcpName('').ok, false);

  assert.deepEqual(
    MCP_AUTH_OPTIONS.map((option) => option.value),
    ['oauth', 'bearer', 'x-api-key'],
  );
  for (const option of MCP_AUTH_OPTIONS) assert.ok(option.label && option.hint);
  assert.ok(MCP_ACCESS_NOTE.includes('My Agent'));
  assert.ok(MCP_SECRET_NOTE.includes('phone'));
});

test('discovery answers parse safely and pick the next step', () => {
  const mcp = parseDiscovery({
    service: 'mcp-0123456789abcdef01234567',
    name: 'Work tools',
    catalogApp: false,
    oauthStatus: 'completing',
    authorizationUrl: 'https://auth.example.com/oauth',
    attempt: 'a'.repeat(43),
    paths: [{ kind: 'mcp', endpoint: 'https://mcp.example.com/mcp', auth: 'oauth', extra: 'drop' }],
    unknown: true,
  });
  assert.equal(mcp.name, 'Work tools');
  assert.equal(mcp.oauthStatus, 'pending');
  assert.equal(mcp.paths.length, 1);
  assert.equal(mcp.paths[0]?.endpoint, 'https://mcp.example.com/mcp');
  assert.equal(discoveryNextStep(mcp), 'authorize');

  const address = parseDiscovery({
    service: 'n8n',
    name: 'n8n',
    needsAddress: true,
    localAddress: 'http://localhost:5678',
    paths: [],
    oauthStatus: null,
  });
  assert.equal(address.needsAddress, true);
  assert.equal(address.localAddress, 'http://localhost:5678');
  assert.equal(discoveryNextStep(address), 'address');

  const token = parseDiscovery({
    name: 'Token app',
    paths: [{ kind: 'mcp', endpoint: 'https://x.example.com/mcp', auth: 'x-api-key' }],
  });
  assert.equal(discoveryNextStep(token), 'complete');

  assert.equal(discoveryNextStep(parseDiscovery({ name: 'A', oauthStatus: 'connected', paths: [] })), 'connected');
  assert.equal(discoveryNextStep(parseDiscovery({ name: 'A', oauthStatus: 'failed', paths: [] })), 'failed');
  assert.equal(discoveryNextStep(parseDiscovery({ name: 'A', oauthStatus: 'cancelled', paths: [] })), 'cancelled');
  assert.equal(parseDiscovery(null).name, 'App');
  assert.deepEqual(parseDiscovery({ paths: 'nope' }).paths, []);

  const id = randomUUID();
  assert.equal(discoveryIdFromUrl(`/apps?connect=${id}`), id);
  assert.equal(discoveryIdFromUrl(`https://pc.example.com/apps?connect=${id}`, 'https://pc.example.com'), id);
  assert.equal(discoveryIdFromUrl(`https://evil.example.com/apps?connect=${id}`, 'https://pc.example.com'), null);
  assert.equal(discoveryIdFromUrl(`https://pc.example.com/apps?connect=${id}`), null);
  assert.equal(discoveryIdFromUrl('/apps?connect=not-a-uuid'), null);
  assert.equal(discoveryIdFromUrl('//evil.example.com/apps?connect=' + id), null);
  assert.equal(discoveryIdFromUrl(`/other?connect=${id}`), null);
  assert.equal(discoveryIdFromUrl(null), null);
});

test('setup status parsing and hash helpers are safe', () => {
  const hash = setupHashForUrl('  /mock-signin/gmail  ');
  assert.equal(hash, sha256Hex('/mock-signin/gmail'));
  assert.match(hash, /^[a-f0-9]{64}$/);

  const status = parseSetupStatus({
    completed: [hash],
    apps: [
      {
        hash: 'b'.repeat(64),
        slug: 'gmail',
        name: 'Gmail',
        available: true,
        error: 'Nod stopped the sign-in.',
        logoUrl: '/api/apps/catalog/gmail/icon',
      },
    ],
  });
  assert.equal(setupCompleted(status, hash), true);
  assert.equal(setupCompleted(status, 'b'.repeat(64)), false);
  assert.equal(setupAppFor(status, hash), undefined);
  const entry = setupAppFor(status, 'b'.repeat(64));
  assert.equal(entry?.slug, 'gmail');
  assert.equal(entry?.error, 'My Agent stopped the sign-in.');
  assert.equal(parseSetupStatus(null).completed.length, 0);
  assert.equal(parseSetupStatus({ apps: [{ bad: true }] }).apps.length, 0);
});

test('icon and sign-in URL guards stay on safe addresses', () => {
  const candidates = appIconCandidates({
    logoUrl: '/api/apps/catalog/gmail/icon',
    slug: 'gmail',
    connectionId: 'conn/gmail 1',
  });
  assert.deepEqual(candidates, [
    '/api/apps/catalog/gmail/icon',
    '/api/apps/conn%2Fgmail%201/icon',
  ]);
  assert.equal(appIconPathForConnection('conn-1'), '/api/apps/conn-1/icon');
  assert.equal(appIconPathForCatalog('g m'), '/api/apps/catalog/g%20m/icon');
  assert.deepEqual(appIconCandidates({ slug: 'linear' }), ['/api/apps/catalog/linear/icon']);

  assert.equal(isSameOriginIconUrl('https://pc.example.com', '/api/apps/catalog/gmail/icon'), true);
  assert.equal(isSameOriginIconUrl('https://pc.example.com', 'https://pc.example.com/api/apps/a/icon'), true);
  assert.equal(isSameOriginIconUrl('https://pc.example.com', 'https://other.example.com/icon.png'), false);
  assert.equal(isSameOriginIconUrl('https://pc.example.com', '//other.example.com/icon.png'), false);
  assert.equal(isSameOriginIconUrl('https://pc.example.com', 'javascript:alert(1)'), false);

  assert.equal(
    allowedAuthUrl('https://pc.example.com', 'https://accounts.example.com/oauth?state=1'),
    'https://accounts.example.com/oauth?state=1',
  );
  assert.equal(allowedAuthUrl('https://pc.example.com', '/mock-signin/gmail'), 'https://pc.example.com/mock-signin/gmail');
  assert.equal(allowedAuthUrl('http://localhost:4311', 'http://localhost:4311/mock-signin/gmail'), 'http://localhost:4311/mock-signin/gmail');
  assert.equal(allowedAuthUrl('https://pc.example.com', 'http://localhost:4311/mock-signin/gmail'), null);
  assert.equal(allowedAuthUrl('https://pc.example.com', 'http://evil.example.com/oauth'), null);
  assert.equal(allowedAuthUrl('https://pc.example.com', 'https://user:pass@accounts.example.com/oauth'), null);
  assert.equal(allowedAuthUrl('https://pc.example.com', 'javascript:alert(1)'), null);
  assert.equal(allowedAuthUrl('https://pc.example.com', '//accounts.example.com/oauth'), null);
  assert.equal(allowedAuthUrl(null, 'https://accounts.example.com/oauth'), 'https://accounts.example.com/oauth');
  assert.equal(allowedAuthUrl(null, 'http://accounts.example.com/oauth'), null);
});

test('error helpers rename engine text and stay calm on older servers', () => {
  assert.equal(isOlderServerError({ status: 404 }), true);
  assert.equal(isOlderServerError({ status: 405 }), true);
  assert.equal(isOlderServerError({ status: 501 }), true);
  assert.equal(isOlderServerError({ status: 500 }), false);
  assert.equal(isOlderServerError(null), false);

  assert.equal(appsErrorMessage(new ApiError('http', 'Not found.', 404)), APPS_OLDER_SERVER_MESSAGE);
  assert.ok(APPS_OLDER_SERVER_MESSAGE.includes('My Agent'));
  assert.equal(APPS_OLDER_SERVER_MESSAGE.includes('Nod'), false);
  assert.equal(appsErrorMessage(new Error('Nod could not add the server.')), 'My Agent could not add the server.');
  assert.equal(appsErrorMessage(new Error('   ')), APPS_FALLBACK_MESSAGE);
  assert.equal(appsErrorMessage({ nope: true }, 'Fallback'), 'Fallback');

  assert.equal(discoveryErrorMessage(new ApiError('http', 'Not found.', 404)), DISCOVERY_UNAVAILABLE_MESSAGE);
  assert.equal(discoveryErrorMessage(new ApiError('http', 'Gone.', 410)), DISCOVERY_UNAVAILABLE_MESSAGE);
  assert.equal(discoveryErrorMessage(new ApiError('http', 'Old.', 501)), APPS_OLDER_SERVER_MESSAGE);
  assert.equal(discoveryErrorMessage(new Error('Nod stopped the sign-in.')), 'My Agent stopped the sign-in.');
  assert.equal(setupErrorMessage(new ApiError('http', 'Old.', 404)), APPS_OLDER_SERVER_MESSAGE);
  assert.equal(setupErrorMessage(new Error('Nod cancelled setup.')), 'My Agent cancelled setup.');
  assert.equal(SETUP_CANCELLED_MESSAGE.includes('cancelled'), true);

  assert.equal(hostFromEndpoint('https://mcp.example.com:8443/mcp'), 'mcp.example.com:8443');
  assert.equal(hostFromEndpoint('not a url'), 'not a url');
  assert.equal(isCustomMcpSlug('mcp-0123456789abcdef01234567'), true);
  assert.equal(isCustomMcpSlug('gmail'), false);
  assert.equal(isCustomMcpSlug('mcp-short'), false);
});

// ---------------------------------------------------------------------------
// 2. Real HTTP contract tests against dev/mock-server.mjs
// ---------------------------------------------------------------------------

const port = 47000 + Math.floor(Math.random() * 500);
const oldPort = port + 500;
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
const oldBaseUrl = `http://127.0.0.1:${oldPort}`;
let server: ChildProcess | null = null;
let oldServer: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/api/state`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

function makeClient(base = baseUrl, fetchImpl?: FetchLike): ApiClient {
  return new ApiClient(
    () => ({ baseUrl: base, token }),
    fetchImpl ?? ((target, init) => fetch(target, init)),
  );
}

async function statusOf(run: () => Promise<unknown>): Promise<number | 'throw'> {
  try {
    await run();
    return 'throw';
  } catch (caught) {
    return caught instanceof ApiError && caught.status !== null ? caught.status : 'throw';
  }
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  oldServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(oldPort), MOCK_KEEPALIVE_MS: '60000', MOCK_OLD: '1' },
    stdio: 'ignore',
  });
  await Promise.all([waitForPort(port), waitForPort(oldPort)]);
});

after(() => {
  server?.kill();
  oldServer?.kill();
});

async function seedAddressProposal(service = 'n8n', name = 'n8n'): Promise<{ id: string; name: string; url: string }> {
  const response = await fetch(`${baseUrl}/mock/apps/address-proposal`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ service, name }),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as { id: string; name: string; url: string };
}

test('all 11 apps endpoints answer realistic engine shapes through ApiClient', async () => {
  const client = makeClient();

  // 3. POST /api/apps/mcp: validation and add.
  assert.equal(await statusOf(() => client.addMcpServer({ name: '', endpoint: 'https://a.com/mcp', auth: 'oauth' })), 400);
  assert.equal(await statusOf(() => client.addMcpServer({ name: 'A', endpoint: 'http://a.com/mcp', auth: 'oauth' })), 400);
  assert.equal(await statusOf(() => client.addMcpServer({ name: 'A', endpoint: 'https://a.com/mcp', auth: 'nope' as never })), 400);
  assert.equal(
    await statusOf(() =>
      client.request('/api/apps/mcp', {
        method: 'POST',
        body: { name: 'A', endpoint: 'https://a.com/mcp', auth: 'oauth', extra: 1 },
      }),
    ),
    400,
  );
  const added = await client.addMcpServer({
    name: 'Work tools',
    endpoint: 'https://mcp.example.com/mcp',
    auth: 'oauth',
  });
  assert.match(added.id, /^[0-9a-f-]{36}$/i);
  assert.equal(added.name, 'Work tools');

  // 5. GET /api/apps/discovery/:id.
  const first = parseDiscovery(await client.getDiscovery(added.id));
  assert.equal(first.name, 'Work tools');
  assert.equal(first.oauthStatus, null);
  assert.equal(first.paths[0]?.kind, 'mcp');
  assert.equal(first.paths[0]?.endpoint, 'https://mcp.example.com/mcp');
  assert.equal(first.paths[0]?.auth, 'oauth');
  assert.equal(first.catalogApp, false);
  assert.equal(discoveryNextStep(first), 'authorize');

  // 7. POST /api/apps/discovery/:id/authorize: verified https sign-in link.
  const auth = await client.authorizeDiscovery(added.id, { returnTo: 'window' });
  assert.ok(auth.url);
  assert.match(auth.url ?? '', /^https:\/\//);
  assert.equal(allowedAuthUrl(baseUrl, auth.url ?? ''), auth.url);
  assert.match(auth.attempt ?? '', /^[A-Za-z0-9_-]{43}$/);
  const reused = await client.authorizeDiscovery(added.id, { returnTo: 'window' });
  assert.equal(reused.url, auth.url);
  assert.equal(reused.attempt, auth.attempt);
  const pending = parseDiscovery(await client.getDiscovery(added.id));
  assert.equal(pending.oauthStatus, 'pending');
  assert.equal(pending.authorizationUrl, auth.url);
  const connected = parseDiscovery(await client.getDiscovery(added.id));
  assert.equal(connected.oauthStatus, 'connected');
  assert.equal(discoveryNextStep(connected), 'connected');

  const connection = (await client.getApps()).find((item) => item.slug === first.service);
  assert.ok(connection);
  assert.equal(connection?.status, 'connected');
  assert.equal(connection?.name, 'Work tools');

  // 4. PATCH /api/apps/mcp/:service: rename only, with validation.
  assert.equal(await statusOf(() => client.updateMcpServer(first.service ?? '', { name: '' })), 400);
  assert.equal(
    await statusOf(() => client.updateMcpServer(first.service ?? '', { name: 'Renamed', extra: 1 } as never)),
    400,
  );
  assert.equal(await statusOf(() => client.updateMcpServer(`mcp-${'0'.repeat(24)}`, { name: 'Ghost' })), 404);
  assert.equal(await statusOf(() => client.updateMcpServer('not-a-service', { name: 'Ghost' })), 404);
  const renamed = await client.updateMcpServer(first.service ?? '', { name: 'Renamed tools' });
  assert.deepEqual(renamed, { name: 'Renamed tools' });
  const listed = (await client.getApps()).find((item) => item.slug === first.service);
  assert.equal(listed?.name, 'Renamed tools');

  // 8. POST /api/apps/discovery/:id/complete: token auth flow.
  const tokenAdded = await client.addMcpServer({
    name: 'Token tools',
    endpoint: 'http://127.0.0.1:3000/mcp',
    auth: 'bearer',
  });
  const tokenDiscovery = parseDiscovery(await client.getDiscovery(tokenAdded.id));
  assert.equal(tokenDiscovery.paths[0]?.endpoint, 'http://127.0.0.1:3000/mcp');
  assert.equal(tokenDiscovery.paths[0]?.auth, 'bearer');
  assert.equal(discoveryNextStep(tokenDiscovery), 'complete');
  assert.equal(await statusOf(() => client.authorizeDiscovery(tokenAdded.id, {})), 400);
  assert.equal(
    await statusOf(() => client.completeDiscovery(tokenAdded.id, { token: 'bad-token', accountName: 'Work' })),
    409,
  );
  assert.equal(
    await statusOf(() => client.completeDiscovery(tokenAdded.id, { token: '', accountName: 'Work' })),
    400,
  );
  const completed = await client.completeDiscovery(tokenAdded.id, {
    token: 'secret-token-123',
    accountName: 'Work',
  });
  assert.equal(completed.ok, true);
  assert.equal(await statusOf(() => client.getDiscovery(tokenAdded.id)), 404);
  const tokenConnection = (await client.getApps()).find((item) => item.slug === tokenDiscovery.service);
  assert.equal(tokenConnection?.status, 'connected');
  assert.equal(tokenConnection?.accountName, 'Work');

  // Missing and malformed discovery ids.
  assert.equal(await statusOf(() => client.getDiscovery(randomUUID())), 404);
  assert.equal(await statusOf(() => client.getDiscovery('not-a-uuid')), 400);
  assert.equal(await statusOf(() => client.submitDiscoveryInstance(randomUUID(), { instanceUrl: 'https://x.example.com' })), 404);
  assert.equal(await statusOf(() => client.authorizeDiscovery(randomUUID(), {})), 404);
  assert.equal(
    await statusOf(() => client.completeDiscovery(randomUUID(), { token: 'abc', accountName: 'X' })),
    404,
  );

  // OAuth proposals refuse token completion.
  const oauthOnly = await client.addMcpServer({
    name: 'OAuth only',
    endpoint: 'https://oauth.example.com/mcp',
    auth: 'oauth',
    clientIdRequired: true,
  });
  assert.equal(
    await statusOf(() =>
      client.completeDiscovery(oauthOnly.id, { token: 'secret-token-123', accountName: 'Work' }),
    ),
    400,
  );

  // 6. POST /api/apps/discovery/:id/instance: address-first discovery.
  const address = await seedAddressProposal();
  const addressDiscovery = parseDiscovery(await client.getDiscovery(address.id));
  assert.equal(addressDiscovery.needsAddress, true);
  assert.equal(addressDiscovery.paths.length, 0);
  assert.equal(discoveryNextStep(addressDiscovery), 'address');
  assert.equal(
    await statusOf(() => client.submitDiscoveryInstance(address.id, { instanceUrl: 'ftp://bad.example.com' })),
    400,
  );
  assert.equal(
    await statusOf(() => client.submitDiscoveryInstance(address.id, { instanceUrl: 'http://public.example.com' })),
    400,
  );
  assert.equal(
    await statusOf(() => client.submitDiscoveryInstance(tokenAdded.id, { instanceUrl: 'https://x.example.com' })),
    404,
  );
  const authAfterInstance = await client.submitDiscoveryInstance(address.id, {
    instanceUrl: 'https://acme.app.n8n.cloud',
    returnTo: 'window',
  });
  assert.match(authAfterInstance.url ?? '', /^https:\/\//);
  const afterInstance = parseDiscovery(await client.getDiscovery(address.id));
  assert.equal(afterInstance.needsAddress, true);
  assert.equal(afterInstance.paths[0]?.endpoint, 'https://acme.app.n8n.cloud/mcp');
  assert.equal(afterInstance.paths[0]?.auth, 'oauth');
  assert.equal(discoveryNextStep(afterInstance), 'authorize');

  // Instance with a token completes directly.
  const addressToken = await seedAddressProposal('n8n', 'n8n token');
  const tokenInstance = await client.submitDiscoveryInstance(addressToken.id, {
    instanceUrl: 'https://token.app.n8n.cloud',
    token: 'instance-token-12345',
    returnTo: 'window',
  });
  assert.equal(tokenInstance.ok, true);
  assert.equal(await statusOf(() => client.getDiscovery(addressToken.id)), 404);
  const n8nConnection = (await client.getApps()).find((item) => item.slug === 'n8n');
  assert.equal(n8nConnection?.status, 'connected');

  // 1. GET /api/apps/:id/icon and 2. GET /api/apps/catalog/:slug/icon.
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const capturing = makeClient(baseUrl, async (target, init) => {
    seen.push({
      url: String(target),
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    return fetch(target, init);
  });
  const appIcon = await capturing.getAppIcon('conn-gmail-1');
  assert.deepEqual([...appIcon.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.ok(appIcon.base64.length > 10);
  assert.match(appIcon.type, /image\/png/);
  assert.match(appIcon.cacheControl ?? '', /private/);
  assert.match(appIcon.cacheControl ?? '', /max-age=300/);
  assert.equal(seen[0]?.url, `${baseUrl}/api/apps/conn-gmail-1/icon`);
  assert.equal(seen[0]?.url.includes(token), false, 'the access key is never in the URL');
  assert.equal(seen[0]?.headers.Authorization, `Bearer ${token}`);
  assert.equal(await statusOf(() => client.getAppIcon('missing-connection')), 404);

  const catalogIcon = await capturing.getCatalogIcon('gmail');
  assert.deepEqual([...catalogIcon.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.match(catalogIcon.type, /image\/png/);
  assert.match(catalogIcon.cacheControl ?? '', /max-age=300/);
  assert.equal(seen[1]?.url, `${baseUrl}/api/apps/catalog/gmail/icon`);
  assert.equal(seen[1]?.url.includes(token), false);
  assert.equal(seen[1]?.headers.Authorization, `Bearer ${token}`);
  assert.equal(await statusOf(() => client.getCatalogIcon('unknown-app')), 404);

  // 9. POST /api/apps/setup-status, 10. setup-return, 11. setup-cancel.
  const connect = await client.connectApp('gmail');
  assert.equal(connect.url, '/mock-signin/gmail');
  const hash = setupHashForUrl(connect.url);
  const pairingUrl = `${baseUrl}${connect.url}`;
  const pendingStatus = parseSetupStatus(
    await client.getSetupStatus({ hashes: [hash], pairingUrl }),
  );
  assert.equal(setupCompleted(pendingStatus, hash), false);
  const pendingApp = setupAppFor(pendingStatus, hash);
  assert.equal(pendingApp?.slug, 'gmail');
  assert.equal(pendingApp?.available, true);

  const returned = await client.setupReturn({ hash, returnTo: 'desktop' });
  assert.equal(returned.ok, true);
  assert.equal(
    await statusOf(() => client.setupReturn({ hash: 'f'.repeat(64), returnTo: 'desktop' })),
    409,
  );
  assert.equal(
    await statusOf(() => client.request('/api/apps/setup-return', { method: 'POST', body: { hash, returnTo: 'window' } })),
    400,
  );
  assert.equal(
    await statusOf(() => client.setupReturn({ hash: 'not-a-hash', returnTo: 'desktop' })),
    400,
  );
  const cancelled = await client.setupCancel(hash);
  assert.equal(cancelled.ok, true);
  const afterCancel = parseSetupStatus(await client.getSetupStatus({ hashes: [hash], pairingUrl }));
  assert.equal(setupCompleted(afterCancel, hash), false);
  assert.equal(setupAppFor(afterCancel, hash), undefined);

  assert.equal(await statusOf(() => client.getSetupStatus({ hashes: [] })), 400);
  assert.equal(await statusOf(() => client.getSetupStatus({ hashes: ['short'] })), 400);
  assert.equal(
    await statusOf(() => client.request('/api/apps/setup-status', { method: 'POST', body: { hashes: [hash], extra: 1 } })),
    400,
  );
  assert.equal(
    await statusOf(() => client.request('/api/apps/setup-status', { method: 'POST', body: { hashes: [hash], pairingUrl: 'not-a-url' } })),
    400,
  );
  assert.equal(await statusOf(() => client.setupCancel('not-a-hash')), 400);
});

test('setup-status reports completed after the mock sign-in finishes', async () => {
  const client = makeClient();
  const connect = await client.connectApp('slack');
  const hash = setupHashForUrl(connect.url);
  const pairingUrl = `${baseUrl}${connect.url}`;
  await new Promise((resolve) => setTimeout(resolve, 4300));
  await client.getApps();
  const status = parseSetupStatus(await client.getSetupStatus({ hashes: [hash], pairingUrl }));
  assert.equal(setupCompleted(status, hash), true);
  assert.equal(setupAppFor(status, hash), undefined);
});

test('an older server answers 404 for all 11 apps endpoints', async () => {
  const older = makeClient(oldBaseUrl);
  const uuid = randomUUID();
  const hash = 'a'.repeat(64);
  assert.equal(await statusOf(() => older.getAppIcon('conn-gmail-1')), 404);
  assert.equal(await statusOf(() => older.getCatalogIcon('gmail')), 404);
  assert.equal(await statusOf(() => older.addMcpServer({ name: 'A', endpoint: 'https://a.com/mcp', auth: 'oauth' })), 404);
  assert.equal(await statusOf(() => older.updateMcpServer(`mcp-${'0'.repeat(24)}`, { name: 'A' })), 404);
  assert.equal(await statusOf(() => older.getDiscovery(uuid)), 404);
  assert.equal(await statusOf(() => older.submitDiscoveryInstance(uuid, { instanceUrl: 'https://a.com' })), 404);
  assert.equal(await statusOf(() => older.authorizeDiscovery(uuid, {})), 404);
  assert.equal(await statusOf(() => older.completeDiscovery(uuid, { token: 'abc', accountName: 'A' })), 404);
  assert.equal(await statusOf(() => older.getSetupStatus({ hashes: [hash] })), 404);
  assert.equal(await statusOf(() => older.setupReturn({ hash, returnTo: 'desktop' })), 404);
  assert.equal(await statusOf(() => older.setupCancel(hash)), 404);

  assert.equal(appsErrorMessage(new ApiError('http', 'Not found.', 404)), APPS_OLDER_SERVER_MESSAGE);
  assert.equal(discoveryErrorMessage(new ApiError('http', 'Not found.', 404)), DISCOVERY_UNAVAILABLE_MESSAGE);
});

// ---------------------------------------------------------------------------
// 3. Screen and source checks
// ---------------------------------------------------------------------------

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  return from === -1 ? '' : to === -1 ? source.slice(from) : source.slice(from, to);
}

function sheetBlocks(source: string): string[] {
  const blocks: string[] = [];
  let index = 0;
  for (;;) {
    const start = source.indexOf('<Sheet', index);
    if (start === -1) break;
    const end = source.indexOf('</Sheet>', start);
    if (end === -1) break;
    blocks.push(source.slice(start, end));
    index = end + '</Sheet>'.length;
  }
  return blocks;
}

const ENGINE_WORD = /(?<![A-Za-z0-9])Nod(?![A-Za-z0-9])/;

test('Apps screen keeps KeyboardAvoider out of Sheets, masks secrets and wires all app actions', () => {
  const screen = read('src/app/apps.tsx');
  assert.ok(screen.includes('<RequireSession>'));
  assert.ok(screen.includes('<SafeAreaView'));
  assert.ok(screen.includes('<KeyboardAvoider>'));
  assert.ok(screen.includes('renameEngineText('));
  assert.ok(screen.includes('isolateBidi('));
  assert.equal(ENGINE_WORD.test(screen), false, 'the Apps screen names My Agent, never the engine');
  assert.ok(screen.includes('My Agent'));

  assert.ok(screen.includes('<Sheet'), 'the new forms use Sheet');
  for (const block of sheetBlocks(screen)) {
    assert.equal(block.includes('KeyboardAvoider'), false, 'no KeyboardAvoider inside a Sheet');
  }

  // Masked secret inputs and secrets cleared after submit, never logged.
  assert.ok(screen.includes('secureTextEntry'));
  const submitMcp = between(screen, 'const submitMcp', '// --- Discovery flow');
  assert.ok(submitMcp.includes('api.addMcpServer('));
  assert.ok(submitMcp.includes('api.updateMcpServer('));
  assert.ok(submitMcp.includes('api.completeDiscovery('));
  assert.ok(submitMcp.includes("setMcpToken('')"), 'the MCP key is cleared after submission');
  assert.ok(submitMcp.includes('validateMcpServerInput('));
  assert.ok(submitMcp.includes('validateMcpName('));

  const submitToken = between(screen, 'const submitDiscoveryToken', 'const cancelDiscovery');
  assert.ok(submitToken.includes('api.completeDiscovery('));
  assert.ok(submitToken.includes("setDiscoveryToken('')"), 'the discovery token is cleared after submission');
  assert.ok(screen.includes('setMcpToken(\'\')'));
  assert.ok(screen.includes('setDiscoveryToken(\'\')'));
  assert.equal(screen.includes('console.log'), false, 'secrets are never logged');
  assert.equal(screen.includes('console.warn'), false);
  assert.equal(screen.includes('console.error'), false);
  assert.equal(/\?token=|\?key=|access_token=/.test(screen), false, 'no secret in a URL');

  // Discovery, setup status, return and cancel calls.
  assert.ok(screen.includes('api.connectApp('));
  assert.ok(screen.includes('api.getDiscovery('));
  assert.ok(screen.includes('api.submitDiscoveryInstance('));
  assert.ok(screen.includes('api.authorizeDiscovery('));
  assert.ok(screen.includes('api.completeDiscovery('));
  assert.ok(screen.includes('api.getSetupStatus('));
  assert.ok(screen.includes('api.setupReturn('));
  assert.ok(screen.includes('api.setupCancel('));
  assert.ok(screen.includes('label="Cancel setup"'));
  assert.ok(screen.includes('allowedAuthUrl('));
  assert.ok(screen.includes('openServerLink('));
  assert.ok(screen.includes('parseDiscovery('));
  assert.ok(screen.includes('parseSetupStatus('));
  assert.ok(screen.includes('MCP_ACCESS_NOTE'));
  assert.ok(screen.includes('connectionId={connection.connectionId}'));
  assert.ok(screen.includes('onEdit={isCustomMcpConnection(connection)'));
  assert.ok(screen.includes('appErrorMessage') === false);
  assert.ok(screen.includes('appsErrorMessage('));
});

test('client and mock wire all 11 /api/apps endpoints and binary icons, with no key in a URL', () => {
  const client = read('src/api/client.ts');
  const patterns = [
    '/api/apps/${encodeURIComponent(id)}/icon',
    '/api/apps/catalog/${encodeURIComponent(slug)}/icon',
    "'/api/apps/mcp'",
    '/api/apps/mcp/${encodeURIComponent(service)}',
    '/api/apps/discovery/${encodeURIComponent(id)}`',
    '/api/apps/discovery/${encodeURIComponent(id)}/instance',
    '/api/apps/discovery/${encodeURIComponent(id)}/authorize',
    '/api/apps/discovery/${encodeURIComponent(id)}/complete',
    "'/api/apps/setup-status'",
    "'/api/apps/setup-return'",
    "'/api/apps/setup-cancel'",
  ];
  for (const pattern of patterns) {
    assert.ok(client.includes(pattern), `client wires ${pattern}`);
  }
  const iconMethod = between(client, 'private async appIcon', 'getAppIcon(');
  assert.ok(iconMethod.includes('this.authHeaders('), 'icon fetch sends the key in a header');
  assert.ok(iconMethod.includes('serverUrlFor('), 'icon fetch stays on the server origin');
  assert.ok(iconMethod.includes("Accept: 'image/png,image/svg+xml,image/*'"));
  assert.equal(/\?token|\?key|access_token/.test(client), false, 'no access key in a URL');

  const logo = read('src/components/AppLogo.tsx');
  assert.ok(logo.includes('appIconCandidates('));
  assert.ok(logo.includes('makeImageSource('));
  assert.ok(logo.includes('onError={() => setIndex('));
  assert.equal(ENGINE_WORD.test(logo), false);

  const lib = read('src/lib/apps-mcp.ts');
  assert.equal(ENGINE_WORD.test(lib), false);
  assert.ok(lib.includes('renameEngineText('), 'app errors are renamed to My Agent');
  assert.ok(lib.includes('isSameOriginIconUrl('));
  assert.ok(lib.includes('allowedAuthUrl('));

  const mock = read('dev/mock-server.mjs');
  for (const pattern of [
    'api/apps/mcp',
    'api/apps/discovery/',
    'api/apps/setup-status',
    'api/apps/setup-return',
    'api/apps/setup-cancel',
    'catalogIconMatch',
    'connectedIconMatch',
    'appIconPathForConnection',
  ]) {
    if (pattern === 'appIconPathForConnection') continue;
    assert.ok(mock.includes(pattern), `mock server wires ${pattern}`);
  }
  assert.ok(mock.includes('Cache-Control'));
  assert.ok(mock.includes('sendAppIcon'));

  for (const file of ['src/lib/apps-mcp.ts', 'src/app/apps.tsx', 'src/components/AppLogo.tsx', 'src/api/client.ts']) {
    assert.equal(/TODO|FIXME/.test(read(file)), false, `${file} has no TODO`);
  }
});

test('version is 1.9.0 (versionCode 40) in package.json, app.json, build.gradle and the pinned tests', () => {
  const pkg = JSON.parse(read('package.json')) as {
    version: string;
    dependencies: Record<string, string>;
  };
  assert.equal(pkg.version, '1.9.0');
  assert.ok('expo-image' in pkg.dependencies);
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.0');
  assert.equal(appJson.expo.android.versionCode, 40);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 40'));
  assert.ok(gradle.includes('versionName "1.9.0"'));
  for (const file of [
    'tests/phase19t.test.ts',
    'tests/phase19w.test.ts',
    'tests/phase18_trust.test.ts',
    'tests/phase18_account.test.ts',
    'tests/phase18_channels.test.ts',
    'tests/phase18_memory.test.ts',
    'tests/phase18_models.test.ts',
  ]) {
    const source = read(file);
    assert.ok(source.includes('1.9.0'), `${file} pins version 1.9.0`);
    assert.ok(source.includes('40'), `${file} pins versionCode 40`);
  }
});
