// TASK-2P B4: GET/PATCH /api/shared-settings with a fixed list of names,
// checked values and a revision. An old phone that never calls it still works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.mjs';

test('shared settings: defaults, save, revision, and a stale revision is refused', { timeout: 30000 }, async () => {
  const server = await startServer();
  try {
    const first = await server.request('/api/shared-settings');
    assert.equal(first.status, 200);
    assert.equal(first.body.spokenReply, 'auto');
    assert.deepEqual(first.body.messageDrafts, {});
    assert.deepEqual(first.body.libraryPrefs, { pinned: [], opened: [] });
    assert.deepEqual(first.body.notificationSettings, { reminders: true, messages: true });
    assert.ok(Number.isSafeInteger(first.body.revision));
    const start = first.body.revision;

    const saved = await server.request('/api/shared-settings', {
      method: 'PATCH',
      body: {
        revision: start,
        messageDrafts: { 'main:thread-1': { text: 'Buy milk', replyToId: null } },
        spokenReply: 'on',
        lastOpenedChat: 'bot-7',
        libraryPrefs: { pinned: ['library:1'], opened: ['library:2', 'library:1'] },
        notificationSettings: { reminders: false, messages: true },
        morningBriefTicks: { 'm1:0': true, 'm1:1': false },
        voiceLanguage: 'fa',
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.revision, start + 1);
    assert.equal(saved.body.spokenReply, 'on');
    assert.deepEqual(saved.body.morningBriefTicks, { 'm1:0': true });
    assert.deepEqual(saved.body.libraryPrefs, { pinned: ['library:1'], opened: ['library:2', 'library:1'] });

    const read = await server.request('/api/shared-settings');
    assert.equal(read.body.revision, start + 1);
    assert.equal(read.body.lastOpenedChat, 'bot-7');
    assert.equal(read.body.messageDrafts['main:thread-1'].text, 'Buy milk');

    // Same revision twice: the older side reloads and is told in one line.
    const again = await server.request('/api/shared-settings', {
      method: 'PATCH',
      body: { revision: start, voiceLanguage: 'en' },
    });
    assert.equal(again.status, 409);
    assert.match(again.body.error, /changed on another device/);
    const unchanged = await server.request('/api/shared-settings');
    assert.equal(unchanged.body.voiceLanguage, 'fa', 'the newer change was kept');

    // A partial change keeps the other values.
    const second = await server.request('/api/shared-settings', {
      method: 'PATCH',
      body: { revision: start + 1, voiceLanguage: 'en' },
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.voiceLanguage, 'en');
    assert.equal(second.body.spokenReply, 'on');
    assert.equal(second.body.revision, start + 2);

    // The change wakes /api/changes.
    const changed = await server.request(`/api/changes?since=${start + 1}`);
    assert.equal(changed.status, 200);
    assert.equal(changed.body.revision, start + 2);
  } finally {
    await server.cleanup();
  }
});

test('shared settings: wrong field and wrong value are refused; an old phone still works', { timeout: 30000 }, async () => {
  const server = await startServer();
  try {
    const current = await server.request('/api/shared-settings');
    const revision = current.body.revision;
    for (const bad of [
      { revision, hiddenSetting: 1 },
      { revision, spokenReply: 'shout' },
      { revision, voiceLanguage: 'de' },
      { revision, notificationSettings: { reminders: 'yes' } },
      { revision, notificationSettings: { emails: true } },
      { revision, libraryPrefs: { pinned: 'one' } },
      { revision, messageDrafts: { main: 'text' } },
      { revision, messageDrafts: { main: { text: 'x', extra: 'y' } } },
      { revision, morningBriefTicks: { 'm1:0': 'yes' } },
      { revision, lastOpenedChat: '' },
      {},
    ]) {
      const answer = await server.request('/api/shared-settings', { method: 'PATCH', body: bad });
      assert.equal(answer.status, 400, `should refuse ${JSON.stringify(bad)}: ${JSON.stringify(answer.body)}`);
    }
    const wrongRevision = await server.request('/api/shared-settings', {
      method: 'PATCH',
      body: { revision: '1', voiceLanguage: 'en' },
    });
    assert.equal(wrongRevision.status, 400);
    const method = await server.request('/api/shared-settings', { method: 'POST', body: {} });
    assert.equal(method.status, 405);
    const noKey = await server.request('/api/shared-settings', { key: null });
    assert.equal(noKey.status, 401);
    // The old phone API, with no shared settings call, still works as before.
    const layout = await server.request('/api/layout');
    assert.equal(layout.status, 200);
    assert.ok(Array.isArray(layout.body.tabs));
    const reminders = await server.request('/api/reminders?full=1');
    assert.equal(reminders.status, 200);
  } finally {
    await server.cleanup();
  }
});
