import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, MyAppsError, type FetchLike } from '../src/api/client.ts';
import { APP_DELETED_MESSAGE } from '../src/lib/my-apps-api.ts';

interface Seen {
  url: string;
  path: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

interface Route {
  method: string;
  pattern: RegExp;
  answer: () => Response;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// The 16 calls of the table in API.md, checked against ../miniapps/src/routes.mjs:
// health is /my-apps/health; every other call is under /my-apps/api.
const API_TABLE: Route[] = [
  { method: 'GET', pattern: /^\/my-apps\/health$/, answer: () => json({ ok: true }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/apps$/, answer: () => json({ revision: 1, apps: [] }) },
  {
    method: 'GET',
    pattern: /^\/my-apps\/api\/apps\/[^/]+$/,
    answer: () => json({ revision: 1, id: 'app-1', name: 'Shopping', html: '<p>x</p>', actions: [] }),
  },
  { method: 'PATCH', pattern: /^\/my-apps\/api\/apps\/[^/]+$/, answer: () => json({ ok: true, revision: 2 }) },
  { method: 'DELETE', pattern: /^\/my-apps\/api\/apps\/[^/]+$/, answer: () => json({ ok: true, revision: 2 }) },
  {
    method: 'GET',
    pattern: /^\/my-apps\/api\/apps\/[^/]+\/items$/,
    answer: () => json({ revision: 2, items: [] }),
  },
  {
    method: 'POST',
    pattern: /^\/my-apps\/api\/apps\/[^/]+\/items$/,
    answer: () => json({ revision: 3, item: { id: 'i1', collection: 'shopping' } }, 201),
  },
  {
    method: 'PATCH',
    pattern: /^\/my-apps\/api\/apps\/[^/]+\/items\/[^/]+$/,
    answer: () => json({ revision: 4, item: { id: 'i1', collection: 'shopping' } }),
  },
  {
    method: 'DELETE',
    pattern: /^\/my-apps\/api\/apps\/[^/]+\/items\/[^/]+$/,
    answer: () => json({ ok: true, revision: 5 }),
  },
  {
    method: 'POST',
    pattern: /^\/my-apps\/api\/apps\/[^/]+\/pictures$/,
    answer: () => json({ id: 'p1', reference: 'picture:p1' }, 201),
  },
  {
    method: 'GET',
    pattern: /^\/my-apps\/api\/apps\/[^/]+\/pictures\/[^/]+$/,
    answer: () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
  },
  { method: 'GET', pattern: /^\/my-apps\/api\/changes$/, answer: () => json({ revision: 7 }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/reminders$/, answer: () => json({ revision: 8, reminders: [] }) },
  {
    method: 'DELETE',
    pattern: /^\/my-apps\/api\/reminders\/[^/]+$/,
    answer: () => json({ ok: true, revision: 9 }),
  },
  {
    method: 'GET',
    pattern: /^\/my-apps\/api\/layout$/,
    answer: () => json({ revision: 1, layout: { tabs: ['feed'], hidden: [] } }),
  },
  { method: 'PUT', pattern: /^\/my-apps\/api\/layout$/, answer: () => json({ ok: true, revision: 2 }) },
];

/**
 * The fake server follows the table of API.md exactly: any other address or
 * method answers 404, so one wrong path makes the test fail.
 */
function makeClient(extraRoutes: Route[] = []): { client: ApiClient; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const path = new URL(url).pathname;
    seen.push({
      url,
      path,
      method,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body,
    });
    const routes = [...extraRoutes, ...API_TABLE];
    for (const route of routes) {
      if (route.method === method && route.pattern.test(path)) return route.answer();
    }
    return json({ error: 'Not found.' }, 404);
  };
  const client = new ApiClient(() => ({ baseUrl: 'https://pc.example.com', token: 'secret-token' }), fetchImpl);
  return { client, seen };
}

test('every My apps call uses one exact address from the table of API.md', async () => {
  const { client, seen } = makeClient();

  await client.myAppsHealth();
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/health');
  assert.equal(seen[seen.length - 1]?.method, 'GET');

  await client.getMyApps();
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps');
  assert.equal(seen[seen.length - 1]?.method, 'GET');

  await client.getMyApp('app-1');
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1');
  assert.equal(seen[seen.length - 1]?.method, 'GET');

  await client.deleteMyApp('app-1');
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1');
  assert.equal(seen[seen.length - 1]?.method, 'DELETE');

  await client.patchMyApp('app-1', { appears: null });
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1');
  assert.equal(seen[seen.length - 1]?.method, 'PATCH');
  assert.deepEqual(JSON.parse(String(seen[seen.length - 1]?.body)), { appears: null });

  await client.getMyAppItems('app-1');
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1/items');
  assert.equal(seen[seen.length - 1]?.method, 'GET');

  await client.addMyAppItem('app-1', { collection: 'shopping', fields: { name: 'Milk' } });
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1/items');
  assert.equal(seen[seen.length - 1]?.method, 'POST');

  await client.updateMyAppItem('app-1', 'item-1', { done: true });
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1/items/item-1');
  assert.equal(seen[seen.length - 1]?.method, 'PATCH');
  assert.deepEqual(JSON.parse(String(seen[seen.length - 1]?.body)), { fields: { done: true } });

  await client.deleteMyAppItem('app-1', 'item-1');
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1/items/item-1');
  assert.equal(seen[seen.length - 1]?.method, 'DELETE');

  await client.getMyAppsChanges(4);
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/changes?since=4');
  assert.equal(seen[seen.length - 1]?.method, 'GET');

  await client.getMyAppReminders();
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/reminders');
  assert.equal(seen[seen.length - 1]?.method, 'GET');

  await client.deleteMyAppReminder('rem-1');
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/reminders/rem-1');
  assert.equal(seen[seen.length - 1]?.method, 'DELETE');

  await client.getMyAppsLayout();
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/layout?builtins=2');
  assert.equal(seen[seen.length - 1]?.method, 'GET');

  await client.putMyAppsLayout({ tabs: ['feed'], hidden: [] }, 3);
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/layout?builtins=2');
  assert.equal(seen[seen.length - 1]?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(seen[seen.length - 1]?.body)), {
    revision: 3,
    tabs: ['feed'],
    hidden: [],
  });

  const picture = await client.getMyAppPicture('app-1', 'pic-1');
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1/pictures/pic-1');
  assert.equal(seen[seen.length - 1]?.method, 'GET');
  assert.equal(picture.type, 'image/jpeg');
  assert.equal(picture.base64, 'AQID');

  const reference = await client.uploadMyAppPicture('app-1', new Uint8Array([9, 8]), 'image/jpeg');
  assert.equal(seen[seen.length - 1]?.url, 'https://pc.example.com/my-apps/api/apps/app-1/pictures');
  assert.equal(seen[seen.length - 1]?.method, 'POST');
  assert.equal(seen[seen.length - 1]?.headers['Content-Type'], 'image/jpeg');
  assert.equal(reference, 'picture:p1');

  assert.equal(seen.length, 16);
  assert.equal(API_TABLE.length, 16);
  for (const entry of seen) {
    assert.ok(
      entry.path === '/my-apps/health' || entry.path.startsWith('/my-apps/api/'),
      `${entry.method} ${entry.path}`,
    );
    assert.equal(entry.url.includes('/my-apps/my-apps'), false, entry.url);
    assert.equal(entry.headers.Authorization, 'Bearer secret-token');
  }
});

test('a wrong health address fails: only /my-apps/health is in the table', () => {
  const health = API_TABLE.find((route) => route.method === 'GET' && route.pattern.test('/my-apps/health'));
  assert.ok(health);
  const wrong = API_TABLE.find((route) => route.method === 'GET' && route.pattern.test('/my-apps/api/health'));
  assert.equal(wrong, undefined);
});

test('a 404 or HTML answer from /my-apps/api is "not set up", not a sign-out', async () => {
  const { client: htmlClient } = makeClient([
    {
      method: 'GET',
      pattern: /^\/my-apps\/api\/apps$/,
      answer: () =>
        new Response('<!doctype html><html><body>Nod</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    },
  ]);
  await assert.rejects(
    () => htmlClient.getMyApps(),
    (error: unknown) => error instanceof Error && error.name === 'MyAppsError',
  );
  const { client: missing } = makeClient([
    { method: 'GET', pattern: /^\/my-apps\/api\/apps$/, answer: () => json({ error: 'Not found.' }, 404) },
  ]);
  await assert.rejects(
    () => missing.getMyApps(),
    (error: unknown) => error instanceof MyAppsError && error.kind === 'not_set_up',
  );
});

test('a 404 for one app while health still answers says the app was deleted', async () => {
  const { client } = makeClient([
    {
      method: 'GET',
      pattern: /^\/my-apps\/api\/apps\/deleted-app$/,
      answer: () => json({ error: 'App not found.' }, 404),
    },
  ]);
  await assert.rejects(
    () => client.getMyApp('deleted-app'),
    (error: unknown) =>
      error instanceof MyAppsError &&
      error.kind === 'deleted' &&
      error.message === APP_DELETED_MESSAGE &&
      error.status === 404,
  );
});

test('a 404 for one app when health also answers 404 stays "not set up"', async () => {
  const { client } = makeClient([
    { method: 'GET', pattern: /^\/my-apps\/health$/, answer: () => json({ error: 'Not found.' }, 404) },
    { method: 'GET', pattern: /^\/my-apps\/api\/apps\/[^/]+$/, answer: () => json({ error: 'Not found.' }, 404) },
  ]);
  await assert.rejects(
    () => client.getMyApp('any-app'),
    (error: unknown) => error instanceof MyAppsError && error.kind === 'not_set_up',
  );
});
