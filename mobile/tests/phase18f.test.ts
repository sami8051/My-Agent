import test from 'node:test';
import assert from 'node:assert/strict';

import { parseMyAppsLayout, revisionChanged } from '../src/lib/my-apps-api.ts';
import { layoutForServer, sanitizeLayout } from '../src/lib/my-apps-layout.ts';
import { linkedAppStatus } from '../src/lib/app-cards.ts';

test('parseMyAppsLayout reads the flat form and the old nested form', () => {
  const flat = parseMyAppsLayout({ revision: 4, tabs: ['todo', 'library'], hidden: ['abcd'] });
  assert.deepEqual(flat, { revision: 4, layout: { tabs: ['todo', 'library'], hidden: ['abcd'] } });
  const nested = parseMyAppsLayout({ revision: 2, layout: { tabs: ['library'], hidden: [] } });
  assert.deepEqual(nested, { revision: 2, layout: { tabs: ['library'], hidden: [] } });
  assert.equal(parseMyAppsLayout({ revision: 2 }), null);
  assert.equal(parseMyAppsLayout(null), null);
});

test('revisionChanged tells a new PC (lower number) from an old answer (same number)', () => {
  assert.equal(revisionChanged(5, 5), false);
  assert.equal(revisionChanged(6, 5), true);
  assert.equal(revisionChanged(2, 5), true);
  assert.equal(revisionChanged(0, 5), true);
  assert.equal(revisionChanged(null, 5), false);
});

test('layoutForServer sends every builtin the real service demands, at most 12 beside todo', () => {
  const server = layoutForServer(sanitizeLayout({ tabs: ['library'], hidden: [] }));
  for (const builtin of ['feed', 'todo', 'ideas', 'goals', 'library']) {
    assert.ok(server.tabs.includes(builtin));
  }
  assert.ok(server.tabs.filter((entry) => entry === 'todo').length === 1);
  assert.ok(server.tabs.filter((entry) => entry !== 'todo').length <= 12);
});

test('linkedAppStatus keeps a missing linked app normal until two fresh list loads miss it', () => {
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 50, answerAt: 100, seenMissingAt: null }), 'present');
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 200, answerAt: 100, seenMissingAt: null }), 'check');
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 200, answerAt: 100, seenMissingAt: 200 }), 'check');
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 300, answerAt: 100, seenMissingAt: 200 }), 'deleted');
  assert.equal(linkedAppStatus({ present: true, listLoadedAt: 300, answerAt: 100, seenMissingAt: 200 }), 'present');
});
