import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedServerLink,
  isLoopbackAddress,
  normalizeServerAddress,
  resolveAllowedLink,
  resolveDownloadRedirect,
  resolveServerUrl,
  serverUrlFor,
} from '../src/lib/address.ts';

test('https addresses are accepted and normalized', () => {
  assert.deepEqual(normalizeServerAddress('https://My-PC.example.com/'), {
    ok: true,
    url: 'https://my-pc.example.com',
  });
  assert.deepEqual(normalizeServerAddress('  https://example.com/nod/  '), {
    ok: true,
    url: 'https://example.com/nod',
  });
});

test('local addresses may use http', () => {
  assert.deepEqual(normalizeServerAddress('http://localhost:4311'), { ok: true, url: 'http://localhost:4311' });
  assert.deepEqual(normalizeServerAddress('http://127.0.0.1:4311/'), { ok: true, url: 'http://127.0.0.1:4311' });
  assert.deepEqual(normalizeServerAddress('localhost:4311'), { ok: true, url: 'http://localhost:4311' });
  assert.deepEqual(normalizeServerAddress('127.0.0.1:4311'), { ok: true, url: 'http://127.0.0.1:4311' });
});

test('plain http is refused for other hosts', () => {
  const result = normalizeServerAddress('http://my-pc.example.com:4311');
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /https/i);
  assert.equal(normalizeServerAddress('http://8.8.8.8:4311').ok, false);
  assert.equal(normalizeServerAddress('http://192.169.1.1:4311').ok, false);
});

test('home network private addresses may use http', () => {
  assert.deepEqual(normalizeServerAddress('http://192.168.1.20:4311'), {
    ok: true,
    url: 'http://192.168.1.20:4311',
  });
  assert.deepEqual(normalizeServerAddress('192.168.1.20:4311'), {
    ok: true,
    url: 'http://192.168.1.20:4311',
  });
});

test('a typed host without a scheme becomes https', () => {
  assert.deepEqual(normalizeServerAddress('my-pc.example.com'), {
    ok: true,
    url: 'https://my-pc.example.com',
  });
});

test('empty, spaces, credentials, bad schemes and query strings are refused', () => {
  for (const input of ['', '   ', 'https://my pc.example.com', 'https://user:pass@example.com', 'ftp://example.com', 'https://example.com/?a=1', 'https://example.com/#x']) {
    const result = normalizeServerAddress(input);
    assert.equal(result.ok, false, `expected ${JSON.stringify(input)} to be refused`);
    if (!result.ok) assert.ok(result.error.length > 8);
  }
  assert.match(normalizeServerAddress('').error, /Enter the server address/);
});

test('server-relative paths resolve against the server address', () => {
  assert.equal(resolveServerUrl('https://pc.example.com', '/api/state'), 'https://pc.example.com/api/state');
  assert.equal(resolveServerUrl('https://pc.example.com/nod/', '/api/state'), 'https://pc.example.com/nod/api/state');
  assert.equal(resolveServerUrl('https://pc.example.com', 'https://other.example.com/x'), 'https://other.example.com/x');
});

test('sign-in links must be https or the server origin', () => {
  const base = 'http://localhost:4311';
  assert.equal(isAllowedServerLink(base, 'https://accounts.example.com/auth'), true);
  assert.equal(isAllowedServerLink(base, '/oauth/start?x=1'), true);
  assert.equal(isAllowedServerLink(base, 'http://localhost:4311/apps/callback'), true);
  assert.equal(isAllowedServerLink(base, 'http://evil.example.com/auth'), false);
  assert.equal(isAllowedServerLink(base, 'javascript:alert(1)'), false);
  assert.equal(isAllowedServerLink('https://pc.example.com', 'http://pc.example.com/x'), false);
});

test('loopback detection', () => {
  assert.equal(isLoopbackAddress('http://localhost:4311'), true);
  assert.equal(isLoopbackAddress('http://127.0.0.1:4311'), true);
  assert.equal(isLoopbackAddress('https://pc.example.com'), false);
});

test('serverUrlFor keeps the token on the server origin only', () => {
  const base = 'https://pc.example.com/nod';
  assert.equal(serverUrlFor(base, '/api/artifacts/a/content'), 'https://pc.example.com/nod/api/artifacts/a/content');
  assert.equal(serverUrlFor(base, 'https://pc.example.com/nod/x.png'), 'https://pc.example.com/nod/x.png');
  assert.equal(serverUrlFor(base, 'https://other.example.com/x.png'), null);
  assert.equal(serverUrlFor(base, 'http://pc.example.com/nod/x.png'), null);
  assert.equal(serverUrlFor('http://localhost:4311', 'http://127.0.0.1:4311/x.png'), null);
  assert.equal(serverUrlFor(base, '//other.example.com/x.png'), null);
  assert.equal(serverUrlFor(base, 'javascript:alert(1)'), null);
  assert.equal(serverUrlFor(base, 'api/apps/logo'), 'https://pc.example.com/nod/api/apps/logo');
});

test('download redirects keep the token on the server origin', () => {
  const base = 'https://pc.example.com';
  assert.deepEqual(resolveDownloadRedirect(base, `${base}/api/artifacts/a/content`, '/api/artifacts/b/content'), {
    url: `${base}/api/artifacts/b/content`,
    sendToken: true,
  });
  assert.deepEqual(
    resolveDownloadRedirect(base, `${base}/api/artifacts/a/content`, 'https://storage.example.com/signed/file'),
    { url: 'https://storage.example.com/signed/file', sendToken: false },
  );
  assert.equal(resolveDownloadRedirect(base, `${base}/api/artifacts/a/content`, 'http://storage.example.com/file'), null);
  assert.equal(resolveDownloadRedirect(base, `${base}/api/artifacts/a/content`, 'javascript:alert(1)'), null);
  assert.equal(resolveDownloadRedirect(base, `${base}/api/artifacts/a/content`, 'http://localhost:4311/x'), null);
});

test('resolveAllowedLink maps loopback links to the server address', () => {
  const base = 'http://localhost:4311';
  assert.equal(resolveAllowedLink(base, 'http://127.0.0.1:4311/apps/connect/abc'), 'http://localhost:4311/apps/connect/abc');
  assert.equal(resolveAllowedLink(base, 'http://localhost:4311/apps/connect/abc?x=1'), 'http://localhost:4311/apps/connect/abc?x=1');
  assert.equal(resolveAllowedLink(base, 'https://accounts.example.com/auth'), 'https://accounts.example.com/auth');
  assert.equal(resolveAllowedLink(base, '/apps/connect/abc'), 'http://localhost:4311/apps/connect/abc');
  assert.equal(resolveAllowedLink(base, 'http://localhost:9999/x'), null);
  assert.equal(resolveAllowedLink(base, 'http://evil.example.com/x'), null);
  assert.equal(resolveAllowedLink(base, 'javascript:alert(1)'), null);
  assert.equal(resolveAllowedLink('https://pc.example.com', 'http://localhost:4311/x'), null);
  assert.equal(resolveAllowedLink('https://pc.example.com', 'https://localhost:443/x'), 'https://pc.example.com/x');
});
