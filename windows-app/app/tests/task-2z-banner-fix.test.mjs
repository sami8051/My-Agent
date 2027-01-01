// TASK-2Z: no false reconnect banner from bare catalog apps, and the top banner
// keeps its buttons clear of the Windows titlebar overlay controls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'trust-health.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

test('catalog apps with bare disconnected status are not flagged', async () => {
  const { checkConnectionsHealth } = await import(moduleUrl);
  const answer = checkConnectionsHealth(
    [
      { slug: 'drive', name: 'Google Drive', status: 'disconnected' },
      { slug: 'gmail', name: 'Gmail', status: 'connected', connectionId: 'c-1' },
      { slug: 'calendar', name: 'Google Calendar', status: 'connected', connectionId: 'c-2' },
      { slug: 'n8n', name: 'n8n', status: 'connected', connectionId: 'c-3' },
      { slug: 'slack', name: 'Slack', status: 'disconnected', connectionId: '  ', accountEmail: '' },
      { slug: 'notion', name: 'Notion', status: 'not_connected' },
      { slug: 'sheets', name: 'Sheets', status: 'available' },
    ],
    [{ id: 'telegram', name: 'Telegram', status: 'disconnected' }],
  );
  assert.equal(answer.healthy, true);
  assert.deepEqual(answer.issues, []);
  assert.equal(answer.totalChecked, 3);
  assert.equal(answer.issues.some((issue) => issue.name === 'Google Drive'), false);
});

test('a genuinely dropped or expired connection is still flagged', async () => {
  const { checkConnectionsHealth } = await import(moduleUrl);
  const dropped = [
    { slug: 'drive', name: 'Google Drive', status: 'disconnected', connectionId: 'conn-1' },
    { slug: 'gmail', name: 'Gmail', status: 'disconnected', accountEmail: 'me@example.com' },
    { slug: 'slack', name: 'Slack', status: 'disconnected', needsReconnect: true },
    { slug: 'calendar', name: 'Google Calendar', status: 'expired' },
    { slug: 'notion', name: 'Notion', status: 'token_expired' },
    { slug: 'x', name: 'X', status: 'revoked' },
    { slug: 'a', name: 'A', status: 'auth_error' },
    { slug: 'b', name: 'B', status: 'unauthorized' },
    { slug: 'c', name: 'C', status: 'needs_reauth' },
    { slug: 'd', name: 'D', status: 'needs_reconnect' },
    { slug: 'e', name: 'E', status: 'error' },
    { slug: 'f', name: 'F', status: 'failed' },
    { slug: 'g', name: 'G', status: 'offline' },
  ];
  const answer = checkConnectionsHealth(dropped, []);
  assert.equal(answer.healthy, false);
  assert.equal(answer.issues.length, dropped.length);
  for (const entry of dropped) {
    assert.ok(
      answer.issues.some((issue) => issue.id === entry.slug),
      `${entry.slug} must be flagged`,
    );
  }
  for (const issue of answer.issues) {
    assert.equal(issue.reconnectRoute, '/apps');
    assert.equal(typeof issue.reason, 'string');
    assert.ok(issue.reason.length > 5);
  }

  // Evidence of a prior connection on a disconnected entry.
  const evidence = checkConnectionsHealth(
    [
      { slug: 'e1', name: 'E1', status: 'disconnected', accountId: 'acc-1' },
      { slug: 'e2', name: 'E2', status: 'disconnected', accountName: 'Work' },
      { slug: 'e3', name: 'E3', status: 'disconnected', connectedAt: '2026-12-01T00:00:00.000Z' },
      { slug: 'e4', name: 'E4', status: 'disconnected', lastConnectedAt: '2026-12-01T00:00:00.000Z' },
      { slug: 'e5', name: 'E5', status: 'disconnected', wasConnected: true },
      { slug: 'e6', name: 'E6', status: 'disconnected', previouslyConnected: true },
    ],
    [],
  );
  assert.equal(evidence.healthy, false);
  assert.equal(evidence.issues.length, 6);

  // An explicit problem still flags a healthy-looking entry.
  const explicit = checkConnectionsHealth(
    [
      { slug: 'p1', name: 'P1', status: 'connected', lastError: 'Token failed' },
      { slug: 'p2', name: 'P2', status: 'connected', needsReauth: true },
      { slug: 'p3', name: 'P3', status: 'connected', needsReconnect: true },
      { slug: 'p4', name: 'P4', status: 'connected', reconnectRequired: true },
      { slug: 'p5', name: 'P5', status: 'connected', error: 'Broken' },
    ],
    [],
  );
  assert.equal(explicit.healthy, false);
  assert.equal(explicit.issues.length, 5);
});

test('connection lists on an app item are checked instead of flagging the catalog entry', async () => {
  const { checkConnectionsHealth } = await import(moduleUrl);
  const healthyAccounts = checkConnectionsHealth(
    [
      {
        slug: 'drive',
        name: 'Google Drive',
        status: 'disconnected',
        accounts: [
          { id: 'acc-1', accountEmail: 'me@example.com', status: 'connected', connectionId: 'c-1' },
        ],
      },
    ],
    [],
  );
  assert.equal(healthyAccounts.healthy, true);
  assert.deepEqual(healthyAccounts.issues, []);
  assert.equal(healthyAccounts.totalChecked, 1);

  const droppedAccount = checkConnectionsHealth(
    [
      {
        slug: 'drive',
        name: 'Google Drive',
        status: 'disconnected',
        accounts: [
          { id: 'acc-1', accountEmail: 'me@example.com', status: 'disconnected', connectionId: 'c-1' },
        ],
      },
    ],
    [],
  );
  assert.equal(droppedAccount.healthy, false);
  assert.equal(droppedAccount.issues.length, 1);
  assert.equal(droppedAccount.issues[0].name, 'me@example.com');
  assert.equal(droppedAccount.issues[0].reconnectRoute, '/apps');

  const bareAccount = checkConnectionsHealth(
    [
      {
        slug: 'drive',
        name: 'Google Drive',
        status: 'disconnected',
        connections: [{ id: 'bare', status: 'disconnected' }],
      },
    ],
    [],
  );
  assert.equal(bareAccount.healthy, true);
  assert.deepEqual(bareAccount.issues, []);
});

test('getDoneHealthSnapshot does not raise a false reconnect warning for catalog apps', async () => {
  const { getDoneHealthSnapshot } = await import(moduleUrl);
  const responses = {
    '/api/apps': [
      { slug: 'gmail', name: 'Gmail', status: 'connected', connectionId: 'c-1' },
      { slug: 'calendar', name: 'Google Calendar', status: 'connected', connectionId: 'c-2' },
      { slug: 'n8n', name: 'n8n', status: 'connected', connectionId: 'c-3' },
      { slug: 'drive', name: 'Google Drive', status: 'disconnected' },
      { slug: 'sheets', name: 'Google Sheets', status: 'disconnected' },
      { slug: 'docs', name: 'Google Docs', status: 'disconnected' },
    ],
    '/api/channels': { channels: [{ id: 'telegram', name: 'Telegram', status: 'configured' }] },
    '/api/trust': {
      limit: { monthlyUsd: 50 },
      month: { spentUsd: 5, elapsedDays: 5, days: 31, daily: [1] },
    },
    '/api/usage': { limitUsd: 50, usedUsd: 5, periodDaysElapsed: 5 },
    '/api/schedules': [],
    '/api/tasks': [],
  };
  const engineCall = async (apiPath) => ({
    ok: true,
    status: 200,
    json: async () => responses[apiPath] ?? {},
  });
  const snapshot = await getDoneHealthSnapshot({
    engineCall,
    serviceCall: null,
    now: new Date('2027-01-01T12:00:00.000Z'),
  });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.connections.healthy, true);
  assert.deepEqual(snapshot.connections.issues, []);
  assert.equal(snapshot.connections.totalChecked, 4);
  assert.equal(JSON.stringify(snapshot.connections).includes('Google Drive'), false);
});

test('patch 46 adds Windows titlebar clearance and no-drag to the banner buttons', () => {
  const patchFile = path.join(appRoot, 'rebrand', 'patches', '46-task-2z-banner-fix.patch');
  assert.equal(fs.existsSync(patchFile), true, 'patch 46 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  for (const needed of [
    'src/web/components/health-banner.css',
    '164px',
    'titlebar-area-width',
    '-webkit-app-region: no-drag',
    '.hb-banner-actions',
    '.hb-banner button',
  ]) {
    assert.ok(patchText.includes(needed), `patch 46 is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 46 must have no TODO');
  assert.equal(patchText.includes('health-banner.tsx'), false, 'patch 46 is an incremental CSS fix');
  assert.equal(patchText.startsWith('diff --git a/src/web/components/health-banner.css'), true);

  const css = read('src/web/components/health-banner.css');
  assert.match(css, /padding-right:\s*max\(164px,\s*calc\(100vw - env\(titlebar-area-width, 100vw\) \+ 16px\)\)/);
  assert.match(css, /\.hb-banner-actions[\s\S]*?-webkit-app-region:\s*no-drag/);
  assert.match(css, /\.hb-banner button[\s\S]*?-webkit-app-region:\s*no-drag/);
  assert.equal(/TODO|FIXME/.test(css), false);
  // The narrow-width media query must not drop the right-side clearance.
  const mobileBlock = css.slice(css.indexOf('@media (max-width: 640px)'));
  assert.ok(mobileBlock.includes('titlebar-area-width'), 'the narrow layout must keep titlebar clearance');

  const ui = read('src/web/components/health-banner.tsx');
  assert.ok(ui.includes('Reconnect'));
  assert.ok(ui.includes('Dismiss'));
  assert.ok(ui.includes('className="hb-banner-actions"'));
});
