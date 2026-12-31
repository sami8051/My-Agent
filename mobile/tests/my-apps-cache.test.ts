import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheWithDetail,
  cacheWithItems,
  cacheWithLayout,
  cacheWithList,
  cacheWithReminders,
  cacheWithoutApp,
  emptyMyAppsCache,
  parseMyAppsCache,
  serializeMyAppsCache,
} from '../src/lib/my-apps-cache.ts';
import type { MyAppDetail, MyAppSummary } from '../src/lib/my-apps-api.ts';

const baseUrl = 'http://localhost:4311';
const app: MyAppSummary = {
  id: '11111111-2222-4333-8444-555555555555',
  name: 'Shopping',
  icon: '🛒',
  description: 'My list',
  version: 1,
  createdAt: 'a',
  updatedAt: 'b',
  itemCount: 1,
  appears: null,
  refreshedAt: null,
};

test('cache round trip keeps the server address and data', () => {
  let cache = emptyMyAppsCache(baseUrl);
  cache = cacheWithList(cache, { revision: 3, apps: [app] });
  cache = cacheWithReminders(cache, {
    revision: 4,
    reminders: [{ id: 'r1', appId: app.id, text: 'Buy milk', date: '2026-12-30', time: '09:00', repeat: 'none' }],
  });
  cache = cacheWithLayout(cache, { revision: 2, layout: { tabs: ['feed', app.id], hidden: [] } });
  const parsed = parseMyAppsCache(serializeMyAppsCache(cache), baseUrl);
  assert.ok(parsed);
  assert.equal(parsed.revision, 4);
  assert.equal(parsed.apps[0]?.name, 'Shopping');
  assert.equal(parsed.reminders[0]?.id, 'r1');
  assert.deepEqual(parsed.layout, { tabs: ['feed', app.id], hidden: [] });
  assert.equal(parsed.layoutRevision, 2);
  assert.equal(parsed.remindersKnown, true);
});

test('an empty reminder list is known only after it was fetched', () => {
  const fresh = emptyMyAppsCache(baseUrl);
  assert.equal(fresh.remindersKnown, false);
  const parsedEmpty = parseMyAppsCache(serializeMyAppsCache(fresh), baseUrl);
  assert.equal(parsedEmpty?.remindersKnown, false);
  const withEmpty = cacheWithReminders(fresh, { revision: 1, reminders: [] });
  assert.equal(withEmpty.remindersKnown, true);
  const parsedWithEmpty = parseMyAppsCache(serializeMyAppsCache(withEmpty), baseUrl);
  assert.equal(parsedWithEmpty?.remindersKnown, true);
  // Older cache files that hold reminders count as known too.
  const old = { ...fresh, reminders: [{ id: 'r1', appId: null, text: 'Buy milk', date: '2026-12-30', time: '09:00', repeat: 'none' }] };
  delete (old as { remindersKnown?: boolean }).remindersKnown;
  assert.equal(parseMyAppsCache(serializeMyAppsCache(old as typeof fresh), baseUrl)?.remindersKnown, true);
});

test('cache for another server address or bad JSON is refused', () => {
  const cache = emptyMyAppsCache(baseUrl);
  const text = serializeMyAppsCache(cache);
  assert.equal(parseMyAppsCache(text, 'https://other.example.com'), null);
  assert.equal(parseMyAppsCache('not json', baseUrl), null);
  assert.equal(parseMyAppsCache('{}', baseUrl), null);
});

test('pages, items and layout are stored per app, and deleting an app clears them', () => {
  let cache = emptyMyAppsCache(baseUrl);
  cache = cacheWithList(cache, { revision: 1, apps: [app] });
  const detail: MyAppDetail = { ...app, html: '<p>Hi</p>', actions: [] };
  cache = cacheWithDetail(cache, { revision: 2, app: detail });
  cache = cacheWithItems(cache, app.id, { revision: 2, items: [{ id: 'i1', collection: 'shopping', createdAt: '', updatedAt: '', name: 'Milk' }] });
  assert.equal(cache.pages[app.id]?.html, '<p>Hi</p>');
  assert.equal(cache.items[app.id]?.length, 1);
  assert.equal(cache.revision, 2);

  const gone = cacheWithoutApp(cache, app.id);
  assert.equal(gone.apps.length, 0);
  assert.equal(gone.pages[app.id], undefined);
  assert.equal(gone.items[app.id], undefined);
});

test('a list update removes cached pages and items for apps that are gone', () => {
  let cache = emptyMyAppsCache(baseUrl);
  cache = cacheWithDetail(cache, { revision: 1, app: { ...app, html: '<p>x</p>', actions: [] } });
  cache = cacheWithItems(cache, app.id, { revision: 1, items: [] });
  const next = cacheWithList(cache, { revision: 2, apps: [] });
  assert.equal(next.pages[app.id], undefined);
  assert.equal(next.items[app.id], undefined);
  assert.equal(next.revision, 2);
});
