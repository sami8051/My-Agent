import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { myAppsConnectionsToRemove } from '../my-apps-service.mjs';
import { nodDir } from './helpers.mjs';

const endpoint = 'http://127.0.0.1:47821/mcp';
const row = (connectionId, slug, port, status = 'connected') => ({
  name: 'My apps',
  slug,
  connectionId,
  status,
  accessPaths: [{ id: 'a', kind: 'mcp', endpoint: `http://127.0.0.1:${port}/mcp` }],
});

test('an old My apps connection from an earlier port is removed before a new one is made', () => {
  const apps = [row('old', 'mcp-old', 40000), row('cur', 'mcp-current', 47821)];
  assert.deepEqual(myAppsConnectionsToRemove(apps, endpoint), [{ slug: 'mcp-old', connectionId: 'old' }]);
  assert.deepEqual(myAppsConnectionsToRemove([row('old', 'mcp-old', 40000)], endpoint), [{ slug: 'mcp-old', connectionId: 'old' }]);
  assert.deepEqual(myAppsConnectionsToRemove([row('cur', 'mcp-current', 47821)], endpoint), []);
});

test('a second My apps connection with the same endpoint is removed so Connections shows it once', () => {
  const apps = [row('one', 'mcp-one', 47821), row('two', 'mcp-two', 47821)];
  assert.deepEqual(myAppsConnectionsToRemove(apps, endpoint), [{ slug: 'mcp-two', connectionId: 'two' }]);
});

test('other connections are never touched', () => {
  const other = { name: 'Notion', slug: 'notion', connectionId: 'x', status: 'connected' };
  const apps = [other, row('cur', 'mcp-current', 47821)];
  assert.deepEqual(myAppsConnectionsToRemove(apps, endpoint), []);
  assert.deepEqual(myAppsConnectionsToRemove(null, endpoint), []);
});

test('registration disconnects stale rows and the Connections page also hides duplicates', () => {
  const service = readFileSync(new URL('../my-apps-service.mjs', import.meta.url), 'utf8');
  assert.match(service, /myAppsConnectionsToRemove\(apps, assistantEndpoint\)/);
  assert.match(service, /\/accounts\/\$\{encodeURIComponent\(extra\.connectionId\)\}\/disconnect/);
  const pages = readFileSync(join(nodDir(), 'src/web/lib/secondary-pages.ts'), 'utf8');
  assert.match(pages, /export function dedupeMyAppsConnections/);
  assert.match(pages, /connections = dedupeMyAppsConnections\(connections\)/);
});
