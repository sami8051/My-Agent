import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_DELETED_MESSAGE,
  NOT_SET_UP_MESSAGE,
  WRONG_MY_APPS_KEY_MESSAGE,
  afterLiveSuccess,
  base64ToBytes,
  bytesToBase64,
  classifyMyAppsFailure,
  detailMetadataChanged,
  isHtmlAnswer,
  isNotSetUpFailure,
  parseMyAppDetail,
  parseMyAppItems,
  parseMyAppReminders,
  parseMyAppsChanges,
  parseMyAppsLayout,
  parseMyAppsList,
  pictureIdFromReference,
  sameActions,
  type MyAppDetail,
} from '../src/lib/my-apps-api.ts';

test('reads the list and the page of an app', () => {
  const list = parseMyAppsList({
    revision: 4,
    apps: [
      {
        id: 'a1',
        name: 'Shopping',
        icon: '🛒',
        description: 'My list',
        version: 2,
        createdAt: '2026-01-01T10:00:00Z',
        updatedAt: '2026-01-02T10:00:00Z',
        itemCount: 3,
        appears: { days: [1, 2, 3], from: '08:00', to: '16:00' },
        refreshedAt: null,
      },
    ],
  });
  assert.ok(list);
  assert.equal(list.revision, 4);
  assert.equal(list.apps[0]?.name, 'Shopping');
  assert.equal(list.apps[0]?.itemCount, 3);
  assert.deepEqual(list.apps[0]?.appears, { days: [1, 2, 3], from: '08:00', to: '16:00' });

  const detail = parseMyAppDetail({
    revision: 5,
    id: 'a1',
    name: 'Shopping',
    icon: '🛒',
    description: '',
    version: 2,
    createdAt: '',
    updatedAt: '',
    itemCount: 0,
    html: '<!doctype html><p>Hi</p>',
    actions: [{ id: 'check', label: 'Check now', prompt: 'Check my list' }],
    appears: null,
    refreshedAt: null,
  });
  assert.ok(detail);
  assert.equal(detail.app.html, '<!doctype html><p>Hi</p>');
  assert.equal(detail.app.actions[0]?.prompt, 'Check my list');
  assert.equal(detail.revision, 5);
});

test('malformed answers are refused', () => {
  assert.equal(parseMyAppsList({ revision: 1 }), null);
  assert.equal(parseMyAppsList(null), null);
  assert.equal(parseMyAppDetail({ name: 'No html' }), null);
  assert.equal(parseMyAppItems({ items: 'nope' }), null);
  assert.equal(parseMyAppReminders({ reminders: 3 }), null);
  assert.equal(parseMyAppsChanges({}), null);
  assert.equal(parseMyAppsLayout({ revision: 1, layout: null }), null);
});

test('reads items, reminders, changes and layout', () => {
  const items = parseMyAppItems({
    revision: 9,
    items: [{ id: 'i1', collection: 'shopping', createdAt: 'a', updatedAt: 'b', name: 'Milk', done: false }],
  });
  assert.ok(items);
  assert.equal(items.items[0]?.name, 'Milk');

  const reminders = parseMyAppReminders({
    revision: 2,
    reminders: [
      {
        id: 'r1',
        appId: 'a1',
        text: 'Buy milk',
        date: '2026-12-30',
        time: '09:00',
        repeat: 'weekly',
        days: [1, 3, 9, 0],
        appName: 'Shopping',
        appIcon: '🛒',
      },
    ],
  });
  assert.ok(reminders);
  assert.equal(reminders.reminders[0]?.repeat, 'weekly');
  assert.deepEqual(reminders.reminders[0]?.days, [1, 3]);
  assert.equal(reminders.reminders[0]?.appName, 'Shopping');

  assert.equal(parseMyAppsChanges({ revision: 12 }), 12);
  const layout = parseMyAppsLayout({
    revision: 3,
    layout: { tabs: ['feed', 'app:a1'], hidden: ['a2'] },
  });
  assert.ok(layout);
  assert.deepEqual(layout.layout, { tabs: ['feed', 'app:a1'], hidden: ['a2'] });
});

test('401 is about the key, 404, 502 and HTML mean not set up yet', () => {
  const wrongKey = classifyMyAppsFailure(401, '{"error":"bad key"}', 'application/json');
  assert.equal(wrongKey.kind, 'wrong_key');
  assert.equal(wrongKey.message, WRONG_MY_APPS_KEY_MESSAGE);
  assert.equal(isNotSetUpFailure(wrongKey), true);

  for (const status of [404, 502, 503, 504]) {
    const failure = classifyMyAppsFailure(status, '', 'text/html');
    assert.equal(failure.kind, 'not_set_up');
    assert.equal(failure.message, NOT_SET_UP_MESSAGE);
  }

  const html = classifyMyAppsFailure(200, '<!doctype html><html><body>Nod</body></html>', 'text/html');
  assert.equal(html.kind, 'not_set_up');
  assert.equal(html.message, NOT_SET_UP_MESSAGE);
  assert.equal(isNotSetUpFailure(html), true);

  const serverError = classifyMyAppsFailure(400, '{"error":"A reminder needs text."}', 'application/json');
  assert.equal(serverError.kind, 'http');
  assert.equal(serverError.message, 'A reminder needs text.');
  assert.equal(isNotSetUpFailure(serverError), false);
});

test('isHtmlAnswer spots HTML answers', () => {
  assert.equal(isHtmlAnswer('<html><body>x</body></html>'), true);
  assert.equal(isHtmlAnswer('{"error":"no"}'), false);
  assert.equal(isHtmlAnswer('plain text', 'text/html; charset=utf-8'), true);
});

test('base64 and picture references', () => {
  assert.equal(bytesToBase64(new Uint8Array([])), '');
  assert.equal(bytesToBase64(new Uint8Array([72, 105])), 'SGk=');
  assert.equal(bytesToBase64(new Uint8Array([72, 105, 33])), 'SGkh');
  assert.equal(bytesToBase64(new Uint8Array([255])), '/w==');
  assert.deepEqual([...base64ToBytes('SGkh')], [72, 105, 33]);
  assert.deepEqual([...base64ToBytes(bytesToBase64(new Uint8Array([0, 1, 254, 255])))], [0, 1, 254, 255]);
  assert.deepEqual([...base64ToBytes('')], []);
  assert.equal(
    pictureIdFromReference('picture:11111111-2222-4333-8444-555555555555'),
    '11111111-2222-4333-8444-555555555555',
  );
  assert.equal(pictureIdFromReference('https://example.com/a.jpg'), null);
});

test('live refresh notices action prompt, label and order changes, not only the count', () => {
  const base: MyAppDetail = {
    id: 'a1',
    name: 'Shopping',
    icon: '🛒',
    description: 'List',
    version: 1,
    createdAt: '',
    updatedAt: '',
    itemCount: 0,
    appears: null,
    refreshedAt: null,
    html: '<p>x</p>',
    actions: [
      { id: 'check', label: 'Check now', prompt: 'Check the list.' },
      { id: 'tidy', label: 'Tidy', prompt: 'Tidy the list.' },
    ],
  };
  assert.equal(detailMetadataChanged(base, { ...base, actions: [...base.actions] }), false);
  assert.equal(
    detailMetadataChanged(base, {
      ...base,
      actions: [
        { id: 'check', label: 'Check now', prompt: 'Check the list now.' },
        { id: 'tidy', label: 'Tidy', prompt: 'Tidy the list.' },
      ],
    }),
    true,
  );
  assert.equal(
    detailMetadataChanged(base, {
      ...base,
      actions: [base.actions[1]!, base.actions[0]!],
    }),
    true,
  );
  assert.equal(
    detailMetadataChanged(base, {
      ...base,
      actions: [{ id: 'check', label: 'Check', prompt: 'Check the list.' }, base.actions[1]!],
    }),
    true,
  );
  assert.equal(sameActions(base.actions, [...base.actions]), true);
  assert.equal(sameActions(base.actions, base.actions.slice(0, 1)), false);
  assert.equal(detailMetadataChanged(base, { ...base, refreshedAt: '2026-12-30T10:00:00Z' }), true);
  assert.equal(APP_DELETED_MESSAGE, 'This app was deleted on your PC.');
});

test('a successful live refresh clears the read-only notice and the error', () => {
  assert.deepEqual(afterLiveSuccess({ readOnly: true, error: 'Offline' }), { readOnly: false, error: null });
  const clean = { readOnly: false, error: null };
  assert.equal(afterLiveSuccess(clean), clean);
});
