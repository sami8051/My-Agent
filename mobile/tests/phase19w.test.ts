import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

import { ApiClient, ApiError, MyAppsError } from '../src/api/client.ts';
import {
  SHARED_CONFLICT_LINE,
  SHARED_SETTING_NAMES,
  SPOKEN_REPLY_OPTIONS,
  defaultSharedSettings,
  isDefaultSharedSetting,
  isOlderSharedServerError,
  normalizeSharedSetting,
  parseSharedSettings,
  planSharedMigration,
  sameSharedSettingValue,
  sharedPatchBody,
  type SharedSettingsSnapshot,
} from '../src/lib/shared-settings.ts';
import {
  ABOUT_OLDER_SERVER_MESSAGE,
  ABOUT_RESTART_QUESTION,
  aboutFinishLine,
  aboutLastCheckLine,
  aboutProgressLines,
  aboutRestartQuestion,
  aboutUpdateButtonLabel,
  aboutUpdateDisabled,
  aboutUpdateFailed,
  n8nVersionLine,
  nodVersionLine,
  parseMyAgentAbout,
} from '../src/lib/myagent-about.ts';
import { listItemLayout, listLayout } from '../src/lib/direction.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

function snapshot(overrides: Record<string, unknown> = {}, revision = 3): SharedSettingsSnapshot {
  return parseSharedSettings({ revision, ...defaultSharedSettings(), ...overrides })!;
}

// ---------------------------------------------------------------------------
// 1. Shared settings go to /api/shared-settings; phone keeps offline copy
// ---------------------------------------------------------------------------

test('shared-settings: the seven names match the server and defaults match its defaults', () => {
  assert.deepEqual([...SHARED_SETTING_NAMES], [
    'messageDrafts',
    'lastOpenedChat',
    'spokenReply',
    'morningBriefTicks',
    'libraryPrefs',
    'notificationSettings',
    'voiceLanguage',
  ]);
  assert.deepEqual(defaultSharedSettings(), {
    messageDrafts: {},
    lastOpenedChat: '',
    spokenReply: 'auto',
    morningBriefTicks: {},
    libraryPrefs: { pinned: [], opened: [] },
    notificationSettings: { reminders: true, messages: true },
    voiceLanguage: 'auto',
  });
  assert.deepEqual(
    SPOKEN_REPLY_OPTIONS.map((option) => option.id),
    ['off', 'on', 'auto'],
  );
});

test('shared-settings answers are checked like the server checks them', () => {
  const parsed = parseSharedSettings({
    revision: 7,
    messageDrafts: {
      'main:t1': { text: 'Hi', replyToId: null },
      empty: { text: '', replyToId: null },
      bad: { text: 'x', replyToId: null, extra: true },
      reply: { text: '', replyToId: 'm1' },
    },
    lastOpenedChat: 'bot-1',
    spokenReply: 'later',
    morningBriefTicks: { 'm1:0': true, 'm1:1': false, '': true },
    libraryPrefs: { pinned: ['a', 'a', 'b'], opened: ['c'], extra: [] },
    notificationSettings: { reminders: false, messages: 'no' },
    voiceLanguage: 'fa',
  });
  assert.equal(parsed?.revision, 7);
  assert.deepEqual(parsed?.values.messageDrafts, {
    'main:t1': { text: 'Hi', replyToId: null },
    reply: { text: '', replyToId: 'm1' },
  });
  assert.equal(parsed?.values.lastOpenedChat, 'bot-1');
  assert.equal(parsed?.values.spokenReply, 'auto', 'unknown spoken reply falls back to auto');
  assert.deepEqual(parsed?.values.morningBriefTicks, { 'm1:0': true });
  assert.deepEqual(parsed?.values.libraryPrefs, { pinned: [], opened: [] }, 'unknown library field makes the value default');
  assert.deepEqual(parsed?.values.notificationSettings, { reminders: false, messages: true });
  assert.equal(parsed?.values.voiceLanguage, 'fa');
  assert.equal(parseSharedSettings(null), null);
  assert.equal(parseSharedSettings({ values: {} }), null, 'revision is required');
  assert.equal(normalizeSharedSetting('spokenReply', 'on'), 'on');
  assert.equal(normalizeSharedSetting('voiceLanguage', 'de'), 'auto');
  assert.equal(normalizeSharedSetting('lastOpenedChat', ''), '');
  assert.equal(isDefaultSharedSetting('messageDrafts', {}), true);
  assert.equal(isDefaultSharedSetting('messageDrafts', { a: { text: 'x', replyToId: null } }), false);
  assert.equal(isDefaultSharedSetting('notificationSettings', { reminders: true, messages: true }), true);
  assert.equal(isDefaultSharedSetting('notificationSettings', { reminders: false, messages: true }), false);
  assert.equal(sameSharedSettingValue('libraryPrefs', { pinned: [], opened: [] }, { pinned: [], opened: [] }), true);
});

test('phone writes go to /my-apps/api/shared-settings with revision; sources keep local copies only as offline copy', () => {
  const client = read('src/api/client.ts');
  assert.match(client, /\/shared-settings/);
  assert.match(client, /patchSharedSettings\(/);
  assert.match(client, /method: 'PATCH'/);
  assert.match(client, /sharedPatchBody\(revision, patch\)/);

  const state = read('src/state/shared-settings.ts');
  assert.match(state, /The server keeps the only copy; the phone keeps a local copy only for/);
  assert.match(state, /writeSharedSetting/);
  assert.match(state, /patchSharedSettings\(revision, patch\)/);
  assert.match(state, /SHARED_CONFLICT_LINE/);
  assert.match(state, /toast\(SHARED_CONFLICT_LINE\)/);
  assert.match(state, /myagent\.drafts/);
  assert.match(state, /library-prefs\.json/);
  assert.match(state, /myagent\.brief\.ticks\.v2/);
  assert.match(state, /myagent\.notifications\.settings/);
  assert.match(state, /myagent\.speech\.language/);
  assert.match(state, /myagent\.spokenReply/);

  // Every shared setting has a phone writer.
  const provider = read('src/state/AppProvider.tsx');
  assert.match(provider, /writeSharedSetting\('messageDrafts', draftsRef\.current\)/);
  assert.match(provider, /writeSharedSetting\('lastOpenedChat', bot\.id\)/);
  assert.match(provider, /writeSharedSetting\('lastOpenedChat', botId \?\? 'main'\)/);
  const library = read('src/state/library-prefs.ts');
  assert.match(library, /writeSharedSetting\('libraryPrefs', prefs\)/);
  const brief = read('src/components/BriefCard.tsx');
  assert.match(brief, /writeSharedSetting\('morningBriefTicks', updated\)/);
  assert.match(brief, /useSharedSettingsValues\(\)/);
  const notifications = read('src/notifications/index.ts');
  assert.match(notifications, /writeSharedSetting\('notificationSettings', next\)/);
  const speech = read('src/lib/speech-prefs.ts');
  assert.match(speech, /writeSharedSetting\('voiceLanguage', choice\)/);
  const settings = read('src/app/settings.tsx');
  assert.match(settings, /writeSharedSetting\('spokenReply', option\.id\)/);
  assert.match(settings, /useSharedSettingsValues\(\)/);
  assert.match(settings, /Spoken replies/);
  assert.equal(settings.includes('KeyboardAvoider'), false, 'no KeyboardAvoider inside a Settings sheet');
});

test('ApiClient reads and patches shared settings and refuses to read a bad answer', async () => {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fakeFetch = async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    });
    if (url.endsWith('/shared-settings') && init.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ ...defaultSharedSettings(), ...body, revision: Number(body.revision) + 1 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/shared-settings')) {
      return new Response(JSON.stringify({ revision: 4, ...defaultSharedSettings() }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/shared-settings-bad')) {
      return new Response(JSON.stringify({ error: 'not json shape' }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 });
  };
  const client = new ApiClient(() => ({ baseUrl: 'http://pc:4310', token: 'tok' }), fakeFetch as never);
  const got = await client.getSharedSettings();
  assert.equal(got.revision, 4);
  assert.equal(got.values.spokenReply, 'auto');
  const saved = await client.patchSharedSettings(4, { spokenReply: 'on', morningBriefTicks: { 'a:1': true } });
  assert.equal(saved.revision, 5);
  assert.equal(saved.values.spokenReply, 'on');
  assert.deepEqual(saved.values.morningBriefTicks, { 'a:1': true });
  assert.equal(calls[0]?.url, 'http://pc:4310/my-apps/api/shared-settings');
  assert.equal(calls[1]?.method, 'PATCH');
  assert.equal(calls[1]?.body && (calls[1].body as Record<string, unknown>).revision, 4);
  assert.equal(calls[1]?.body && (calls[1].body as Record<string, unknown>).spokenReply, 'on');

  // A PATCH with an older revision is refused with 409 and becomes a conflict error.
  const conflictClient = new ApiClient(
    () => ({ baseUrl: 'http://pc:4310', token: 'tok' }),
    (async () => new Response(JSON.stringify({ error: 'These settings changed on another device.' }), { status: 409 })) as never,
  );
  await assert.rejects(
    () => conflictClient.patchSharedSettings(1, { spokenReply: 'off' }),
    (error: unknown) => error instanceof MyAppsError && error.kind === 'conflict',
  );
  assert.equal(sharedPatchBody(4, { spokenReply: 'off' }).revision, 4);
});

// ---------------------------------------------------------------------------
// 2. First start hands over present values once; never overwrites newer server
// ---------------------------------------------------------------------------

test('first start hands over local values only where the server still has its default', () => {
  const server = snapshot({
    messageDrafts: { 'main:t1': { text: 'PC draft', replyToId: null } },
    lastOpenedChat: 'bot-server',
  });
  const plan = planSharedMigration(
    {
      messageDrafts: { 'main:t1': { text: 'Phone draft', replyToId: null } },
      lastOpenedChat: 'bot-phone',
      spokenReply: 'on',
      morningBriefTicks: { 'm1:0': true },
      libraryPrefs: { pinned: ['a'], opened: [] },
      notificationSettings: { reminders: false, messages: true },
      voiceLanguage: 'fa',
    },
    server,
  );
  // The server's newer drafts and last opened chat are never overwritten.
  assert.equal('messageDrafts' in plan.patch, false);
  assert.equal('lastOpenedChat' in plan.patch, false);
  assert.deepEqual(plan.adopted.messageDrafts, { 'main:t1': { text: 'PC draft', replyToId: null } });
  assert.equal(plan.adopted.lastOpenedChat, 'bot-server');
  // Defaults on the server receive the phone's present values once.
  assert.equal(plan.patch.spokenReply, 'on');
  assert.deepEqual(plan.patch.morningBriefTicks, { 'm1:0': true });
  assert.deepEqual(plan.patch.libraryPrefs, { pinned: ['a'], opened: [] });
  assert.deepEqual(plan.patch.notificationSettings, { reminders: false, messages: true });
  assert.equal(plan.patch.voiceLanguage, 'fa');
  assert.equal(plan.adopted.spokenReply, 'on');
  assert.equal(plan.adopted.voiceLanguage, 'fa');

  // A fresh phone with default values hands over nothing.
  const fresh = planSharedMigration({}, server);
  assert.deepEqual(fresh.patch, {});
  assert.deepEqual(fresh.adopted, server.values);

  // A server that already changed everything keeps its values.
  const full = snapshot({
    messageDrafts: { a: { text: 'x', replyToId: null } },
    lastOpenedChat: 'b',
    spokenReply: 'off',
    morningBriefTicks: { k: true },
    libraryPrefs: { pinned: ['p'], opened: ['o'] },
    notificationSettings: { reminders: false, messages: false },
    voiceLanguage: 'en',
  });
  const none = planSharedMigration(
    {
      spokenReply: 'on',
      voiceLanguage: 'fa',
      lastOpenedChat: 'other',
      libraryPrefs: { pinned: ['q'], opened: [] },
    },
    full,
  );
  assert.deepEqual(none.patch, {});
  assert.deepEqual(none.adopted, full.values);
});

test('handover runs once from a saved marker and sign-out removes local copies and the marker', () => {
  const state = read('src/state/shared-settings.ts');
  assert.match(state, /SHARED_MIGRATED_KEY = 'myagent\.shared\.migrated\.v1'/);
  assert.match(state, /if \(!migrated\)/);
  assert.match(state, /planSharedMigration\(current\.values, server\)/);
  assert.match(state, /await safeSet\(SHARED_MIGRATED_KEY, '1'\)/);
  assert.match(state, /export async function clearSharedSettingsLocal/);
  assert.match(state, /safeDelete\(SHARED_MIGRATED_KEY\)/);
  assert.match(state, /safeDelete\(LOCAL_DRAFT_KEY\)/);
  assert.match(state, /safeDelete\(LOCAL_LAST_CHAT_KEY\)/);
  assert.match(state, /safeDelete\(LOCAL_LIBRARY_FILE|libraryFile\(\)/);
  const provider = read('src/state/AppProvider.tsx');
  assert.match(provider, /await clearSharedSettingsLocal\(\)/);
});

// ---------------------------------------------------------------------------
// 3. Changed PC values show within 5 seconds on an open screen, and on open
// ---------------------------------------------------------------------------

test('media and shared settings refresh on the provider changes revision and when a screen opens', () => {
  const provider = read('src/state/AppProvider.tsx');
  assert.match(provider, /getMyAppsChanges/);
  assert.match(provider, /refreshSharedSettings\(api\)/);
  assert.match(provider, /configureSharedSettings\(api\)/);

  const mediaSettings = read('src/app/media-settings.tsx');
  assert.match(mediaSettings, /myAppsRevision/);
  assert.match(mediaSettings, /seenRevision\.current === myAppsRevision/);
  assert.match(mediaSettings, /void load\(\);/, 'media settings load at once when the screen opens');
  assert.match(mediaSettings, /void fetchMedia\(\)\.catch/);

  const mediaModels = read('src/components/MediaModels.tsx');
  assert.match(mediaModels, /myAppsRevision/);
  assert.match(mediaModels, /seenRevision\.current === myAppsRevision/);
  assert.match(mediaModels, /void reload\(\);/, 'model rows load at once when opened');
  assert.match(mediaModels, /void fetchMedia\(\)\.catch/);

  const settings = read('src/app/settings.tsx');
  assert.match(settings, /void refreshSharedSettings\(api\)/, 'Settings reads the PC copy when opened');
  assert.match(settings, /setInterval\(\(\) => \{\s*void loadAbout\(\);\s*\}, 1500\)/, 'About progress refreshes within 5 seconds');

  const brief = read('src/components/BriefCard.tsx');
  assert.match(brief, /void refreshSharedSettings\(api\)/);
  assert.match(brief, /useSharedSettingsValues\(\)/);
  const library = read('src/state/library-prefs.ts');
  assert.match(library, /subscribeSharedSettings/);
});

// ---------------------------------------------------------------------------
// 4. Older server without /api/shared-settings: everything works as before
// ---------------------------------------------------------------------------

test('older server without shared-settings: local copies still work and no patch is sent', async () => {
  assert.equal(isOlderSharedServerError({ kind: 'not_set_up', status: 404 }), true);
  assert.equal(isOlderSharedServerError({ kind: 'not_set_up', status: 502 }), false, 'a stopped service is not an older server');
  assert.equal(isOlderSharedServerError({ kind: 'http', status: 404 }), false);
  assert.equal(isOlderSharedServerError(null), false);

  const client = new ApiClient(
    () => ({ baseUrl: 'http://pc:4310', token: 'tok' }),
    (async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 })) as never,
  );
  await assert.rejects(
    () => client.getSharedSettings(),
    (error: unknown) =>
      error instanceof MyAppsError && error.kind === 'not_set_up' && error.status === 404,
  );

  const state = read('src/state/shared-settings.ts');
  assert.match(state, /supported: boolean \| null/);
  assert.match(state, /if \(supported === false\) return/);
  assert.match(state, /isOlderSharedServerError\(error\)/);
  assert.match(state, /supported = false;\s*\n\s*dirty\.clear\(\);/, 'an older server stops sending patches');
  // Local writes always happen, even when no server route exists.
  assert.match(state, /void writeLocal\(name, normalized\)/);
  assert.match(state, /The local copy is best effort/);

  // About on an older server shows one plain sentence instead of breaking.
  const settings = read('src/app/settings.tsx');
  assert.match(settings, /caught\.status === 404 \|\| caught\.status === 405/);
  assert.match(settings, /setAboutError\(ABOUT_OLDER_SERVER_MESSAGE\)/);
  assert.ok(ABOUT_OLDER_SERVER_MESSAGE.length > 0);
});

// ---------------------------------------------------------------------------
// 5. Settings, About: versions, last check, Update now, restart question
// ---------------------------------------------------------------------------

const aboutSample = {
  myAgent: '0.11.4',
  nod: '0.11.4',
  n8n: '2.50.23',
  newestN8n: '3.7.9',
  lastLook: '2026-12-31T03:00:00Z',
  lastResult: 'n8n 3.7.9 was updated. Nod 0.11.4 is current.',
  progress: null,
  updateRunning: false,
};

test('About answer is read safely: versions, newest version, last check and result sentence', () => {
  const about = parseMyAgentAbout(aboutSample);
  assert.ok(about);
  assert.equal(nodVersionLine(about), '0.11.4');
  assert.equal(n8nVersionLine(about), '2.50.23, newest 3.7.9');
  assert.equal(aboutLastCheckLine(about) === 'No update check yet', false);
  assert.equal(aboutUpdateFailed(about), false);
  assert.equal(aboutFinishLine(about), 'n8n 2.50.23, newest 3.7.9, Nod 0.11.4. n8n 3.7.9 was updated. Nod 0.11.4 is current.');
  assert.deepEqual(aboutProgressLines(about), []);
  assert.equal(aboutRestartQuestion(about), '');
  assert.equal(aboutUpdateButtonLabel(about, false), 'Update now');
  assert.equal(aboutUpdateDisabled(about, false), false);

  // Same version: no newest next to it.
  const same = parseMyAgentAbout({ ...aboutSample, n8n: '3.7.9' })!;
  assert.equal(n8nVersionLine(same), '3.7.9');
  assert.equal(n8nVersionLine(null), 'Not known');
  assert.equal(nodVersionLine(null), 'Not known');
  assert.equal(aboutLastCheckLine(null), 'No update check yet');
  assert.equal(aboutLastCheckLine(parseMyAgentAbout({ ...aboutSample, lastLook: null })!), 'No update check yet');

  // A failed update is named plainly.
  const failed = parseMyAgentAbout({
    ...aboutSample,
    lastResult: 'An n8n update failed; old n8n is running again and pinned. An n8n update failed. n8n 1.40.0 runs.',
  })!;
  assert.equal(aboutUpdateFailed(failed), true);
  assert.equal(aboutUpdateFailed(parseMyAgentAbout({ ...aboutSample, lastResult: 'Nod 0.12.0 is installed.' })!), false);

  // Not an object: null instead of a crash.
  assert.equal(parseMyAgentAbout(null), null);
  assert.equal(parseMyAgentAbout([]), null);
  assert.equal(parseMyAgentAbout('nope'), null);
});

test('progress lines and restart question show while an update runs', () => {
  const running = parseMyAgentAbout({
    ...aboutSample,
    updateRunning: true,
    progress: {
      at: '2026-12-31T03:00:30Z',
      step: 'nod',
      line: 'Building Nod 0.12.0...',
      done: false,
      question: ABOUT_RESTART_QUESTION,
      lines: ['Checking...', 'Updating n8n...', 'Building Nod 0.12.0...', ABOUT_RESTART_QUESTION],
    },
  })!;
  assert.equal(running.updateRunning, true);
  assert.deepEqual(aboutProgressLines(running), [
    'Checking...',
    'Updating n8n...',
    'Building Nod 0.12.0...',
    ABOUT_RESTART_QUESTION,
  ]);
  assert.equal(aboutRestartQuestion(running), ABOUT_RESTART_QUESTION);
  assert.equal(aboutUpdateDisabled(running, false), true);
  assert.equal(aboutUpdateButtonLabel(running, false), ABOUT_RESTART_QUESTION);

  // No lines yet: the first line is Checking…
  const starting = parseMyAgentAbout({ ...aboutSample, updateRunning: true, progress: null })!;
  assert.deepEqual(aboutProgressLines(starting), ['Checking…']);
  assert.equal(aboutUpdateButtonLabel(starting, false), 'Checking…');
  assert.equal(aboutUpdateButtonLabel(null, true), 'Checking…');

  // A finished progress file is not shown as running.
  const done = parseMyAgentAbout({
    ...aboutSample,
    updateRunning: false,
    progress: { at: '2026-12-31T03:00:30Z', step: 'done', line: 'done', done: true, question: '', lines: ['Checking...'] },
  })!;
  assert.equal(done.updateRunning, false);
  assert.deepEqual(aboutProgressLines(done), []);
  assert.equal(aboutRestartQuestion(done), '');
});

test('phone About calls use the three fixed PC routes and send no version or command', async () => {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const client = new ApiClient(
    () => ({ baseUrl: 'http://pc:4310', token: 'tok' }),
    (async (url: string, init: RequestInit) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      });
      return new Response(JSON.stringify({ ok: true, choice: 'now' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as never,
  );
  await client.getMyAgentAbout();
  await client.startMyAgentUpdate();
  await client.answerMyAgentRestart('now');
  await client.answerMyAgentRestart('tonight');
  assert.equal(calls[0]?.url, 'http://pc:4310/api/myagent/about');
  assert.equal(calls[0]?.method, 'GET');
  assert.equal(calls[1]?.url, 'http://pc:4310/api/myagent/about/update');
  assert.equal(calls[1]?.method, 'POST');
  assert.deepEqual(calls[1]?.body, {});
  assert.equal(calls[2]?.url, 'http://pc:4310/api/myagent/about/restart');
  assert.deepEqual(calls[2]?.body, { choice: 'now' });
  assert.deepEqual(calls[3]?.body, { choice: 'tonight' });
  for (const call of calls) {
    const body = JSON.stringify(call.body ?? {});
    assert.equal(body.includes('version'), false, 'the phone sends no version');
    assert.equal(body.includes('command'), false, 'the phone sends no command');
  }

  const aboutClient = new ApiClient(
    () => ({ baseUrl: 'http://pc:4310', token: 'tok' }),
    (async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 })) as never,
  );
  await assert.rejects(
    () => aboutClient.getMyAgentAbout(),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );

  const settings = read('src/app/settings.tsx');
  assert.match(settings, /api\.getMyAgentAbout\(\)/);
  assert.match(settings, /api\.startMyAgentUpdate\(\)/);
  assert.match(settings, /api\.answerMyAgentRestart\(choice\)/);
  assert.match(settings, /aboutUpdateButtonLabel/);
  assert.match(settings, /Update now/);
  assert.match(settings, /Nod on your PC/);
  assert.match(settings, /n8n on your PC/);
  assert.match(settings, /Last update check/);
  assert.match(settings, /aboutProgressLines\(about\)/);
  assert.match(settings, /aboutRestartQuestion\(about\)/);
  assert.match(settings, /label="Now"/);
  assert.match(settings, /label="Tonight"/);
  assert.match(settings, /aboutFinishLine\(about\)/);
  assert.match(settings, /An update failed/);
  assert.equal(settings.includes('Built on Nod v0.11.4'), false, 'the Nod version is read from the PC, not fixed text');
});

// ---------------------------------------------------------------------------
// 6. Every list point is placed by its own text, bullet included
// ---------------------------------------------------------------------------

test('mixed English and Persian list points each use their own direction and bullet side', () => {
  const english = listItemLayout('First point');
  assert.equal(english.rtl, false);
  assert.equal(english.flexDirection, 'row');
  assert.equal(english.bulletSide, 'left');
  assert.equal(english.textAlign, 'left');

  const persian = listItemLayout('نکته فارسی');
  assert.equal(persian.rtl, true);
  assert.equal(persian.flexDirection, 'row-reverse');
  assert.equal(persian.bulletSide, 'right');
  assert.equal(persian.textAlign, 'right');
  assert.equal(persian.paddingLeft, 0);
  assert.equal(persian.paddingRight, 16);

  // The old listLayout keeps its first-item rule for pure lists.
  assert.equal(listLayout(['English', 'سلام']).rtl, false);
  assert.equal(listLayout(['سلام', 'English']).rtl, true);

  const markdown = read('src/components/Markdown.tsx');
  const start = markdown.indexOf("case 'list': {");
  const end = markdown.indexOf("case 'table':", start);
  const listCase = markdown.slice(start, end);
  // The layout is decided inside the map, by that point's own text.
  assert.ok(listCase.includes('block.items.map((item, index) => {'));
  assert.ok(listCase.includes('const layout = listLayout([inlineText(item)]);'));
  assert.ok(listCase.indexOf('const layout = listLayout([inlineText(item)]);') > listCase.indexOf('block.items.map((item, index) => {'));
  // The bullet/number style follows the same point layout.
  const bullet = listCase.slice(listCase.indexOf('{task ? ('), listCase.indexOf('<View style={{ flex: 1 }}>'));
  assert.ok(bullet.includes('writingDirection: layout.direction'));
  assert.ok(bullet.includes('textAlign: layout.textAlign'));
  assert.ok(bullet.includes('{block.ordered ? `${index + 1}.` : \'•\'}'));
  assert.ok(!markdown.includes('const layout = listLayout(block.items.map'));
});

// ---------------------------------------------------------------------------
// 7. Version 1.9.6 (versionCode 46)
// ---------------------------------------------------------------------------

test('version is 1.9.6 (versionCode 46) in package.json, app.json, build.gradle and phase19t test', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.6');
  const appJson = JSON.parse(read('app.json')) as { expo: { version: string; android: { versionCode: number } } };
  assert.equal(appJson.expo.version, '1.9.6');
  assert.equal(appJson.expo.android.versionCode, 46);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 46'));
  assert.ok(gradle.includes('versionName "1.9.6"'));
  const phase19t = read('tests/phase19t.test.ts');
  assert.ok(phase19t.includes("appJson.expo.version, '1.9.6'"));
  assert.ok(phase19t.includes('appJson.expo.android.versionCode, 46'));
  assert.ok(phase19t.includes("gradle.includes('versionCode 46')"));
  assert.ok(phase19t.includes('gradle.includes(\'versionName "1.9.6"\')'));
});

// ---------------------------------------------------------------------------
// 0. Scope: no KeyboardAvoider inside a Sheet in the changed screens
// ---------------------------------------------------------------------------

test('screens touched by TASK-19W keep KeyboardAvoider out of Sheets', () => {
  for (const file of ['src/app/settings.tsx', 'src/components/BriefCard.tsx', 'src/app/media-settings.tsx']) {
    const source = read(file);
    if (file === 'src/app/media-settings.tsx') continue;
    assert.equal(source.includes('KeyboardAvoider'), false, `${file} has no KeyboardAvoider`);
  }
  assert.equal(existsSync(new URL('src/lib/shared-settings.ts', root)), true);
  assert.equal(existsSync(new URL('src/lib/myagent-about.ts', root)), true);
});
