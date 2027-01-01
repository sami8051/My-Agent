import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  CREATE_KINDS,
  CREATE_MAX_PROMPT,
  DEFAULT_CREATE_CONFIRM_USD,
  createPriceText,
  planCreateRequest,
  type CreateKind,
} from '../src/lib/create-studio.ts';
import {
  TOOLBOX_OLDER_SERVER_MESSAGE,
  TOOLBOX_UNUSED_DAYS,
  formatAllowedDomains,
  formatToolLastUsed,
  isToolboxOlderServer,
  isToolStale,
  parseToolboxPrune,
  parseToolboxSettings,
  parseToolboxView,
  staleToolCount,
  toolboxErrorMessage,
  toolboxKindLabel,
  toolboxSourceLine,
  toolboxStatusBadge,
  toolboxVersionLine,
} from '../src/lib/toolbox-view.ts';
import { ApiClient, ApiError } from '../src/api/client.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

// ---------------------------------------------------------------------------
// 1. Create studio: five types, free items and paid estimates
// ---------------------------------------------------------------------------

test('create studio offers exactly Document, Picture, Music, Video and My app', () => {
  assert.deepEqual(
    CREATE_KINDS.map((entry) => entry.kind),
    ['document', 'picture', 'music', 'video', 'app'],
  );
  assert.deepEqual(
    CREATE_KINDS.map((entry) => entry.label),
    ['Document', 'Picture', 'Music', 'Video', 'My app'],
  );
  assert.equal(CREATE_MAX_PROMPT, 1000);
  assert.equal(DEFAULT_CREATE_CONFIRM_USD, 0.1);
  assert.equal(CREATE_KINDS.filter((entry) => entry.free).map((entry) => entry.kind).join(','), 'document,app');
  for (const kind of ['picture', 'music', 'video'] as const) {
    const info = CREATE_KINDS.find((entry) => entry.kind === kind);
    assert.ok(info);
    assert.equal(info.free, false);
    assert.ok(info.estimatedUsd > 0);
  }
});

test('planCreateRequest validates the prompt and builds clean handoff prompts', () => {
  assert.equal(planCreateRequest(null).ok, false);
  assert.equal(planCreateRequest({ kind: 'picture', prompt: '' }).ok, false);
  assert.equal(planCreateRequest({ kind: 'picture', prompt: '   ' }).ok, false);
  assert.equal(planCreateRequest({ kind: 'picture', prompt: 42 as never }).ok, false);
  assert.equal(planCreateRequest({ kind: 'unknown' as CreateKind, prompt: 'A cat' }).ok, false);
  assert.equal(planCreateRequest({ kind: 'picture', prompt: 'a'.repeat(1001) }).ok, false);
  assert.equal(planCreateRequest({ kind: 'picture', prompt: 'a'.repeat(1000) }).ok, true);

  const doc = planCreateRequest({ kind: 'document', prompt: '  A one-page report  ' });
  assert.equal(doc.ok, true);
  if (!doc.ok) return;
  assert.equal(doc.label, 'Document');
  assert.equal(doc.free, true);
  assert.equal(doc.estimatedUsd, 0);
  assert.equal(doc.priceText, 'Free (included)');
  assert.equal(doc.needsCostConfirm, false);
  assert.equal(doc.canProceed, true);
  assert.equal(doc.handoffPrompt, 'Make a document: A one-page report');

  const app = planCreateRequest({ kind: 'app', prompt: 'A shopping list' });
  assert.equal(app.ok, true);
  if (!app.ok) return;
  assert.equal(app.label, 'My app');
  assert.equal(app.free, true);
  assert.equal(app.priceText, 'Free (included)');
  assert.equal(app.needsCostConfirm, false);
  assert.equal(app.handoffPrompt, 'Make me an app: A shopping list');

  const picture = planCreateRequest({ kind: 'picture', prompt: 'A red fox' });
  assert.equal(picture.ok, true);
  if (!picture.ok) return;
  assert.equal(picture.handoffPrompt, 'Make a picture: A red fox');
  const music = planCreateRequest({ kind: 'music', prompt: 'A calm piano loop' });
  assert.equal(music.ok, true);
  if (!music.ok) return;
  assert.equal(music.handoffPrompt, 'Make music: A calm piano loop');
  const video = planCreateRequest({ kind: 'video', prompt: 'Waves at sunset' });
  assert.equal(video.ok, true);
  if (!video.ok) return;
  assert.equal(video.handoffPrompt, 'Make a video: Waves at sunset');
});

test('paid create items show their estimate and confirm only above the threshold', () => {
  // Under the default $0.10 threshold: no confirmation needed.
  const picture = planCreateRequest({ kind: 'picture', prompt: 'A cat' });
  assert.equal(picture.ok, true);
  if (!picture.ok) return;
  assert.equal(picture.estimatedUsd, 0.04);
  assert.equal(picture.priceText, 'About $0.04 USD');
  assert.equal(picture.confirmThresholdUsd, 0.1);
  assert.equal(picture.needsCostConfirm, false);
  assert.equal(picture.canProceed, true);

  // Above the default threshold: needs confirmation, cannot proceed first.
  for (const kind of ['music', 'video'] as const) {
    const plan = planCreateRequest({ kind, prompt: 'Something nice' });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.free, false);
    assert.ok(plan.estimatedUsd > DEFAULT_CREATE_CONFIRM_USD);
    assert.equal(plan.needsCostConfirm, true);
    assert.equal(plan.canProceed, false);
    assert.match(plan.priceText, /^About \$/);
    const confirmed = planCreateRequest({ kind, prompt: 'Something nice', confirmed: true });
    assert.equal(confirmed.ok, true);
    if (!confirmed.ok) return;
    assert.equal(confirmed.canProceed, true);
  }

  // A lower threshold makes the small picture estimate need confirmation.
  const low = planCreateRequest({ kind: 'picture', prompt: 'A cat', confirmThresholdUsd: 0.02 });
  assert.equal(low.ok, true);
  if (!low.ok) return;
  assert.equal(low.needsCostConfirm, true);
  assert.equal(low.canProceed, false);

  // A higher threshold keeps music under the limit; equal is not above.
  const high = planCreateRequest({ kind: 'music', prompt: 'A tune', confirmThresholdUsd: 0.2 });
  assert.equal(high.ok, true);
  if (!high.ok) return;
  assert.equal(high.needsCostConfirm, false);
  const equal = planCreateRequest({ kind: 'music', prompt: 'A tune', confirmThresholdUsd: 0.15 });
  assert.equal(equal.ok, true);
  if (!equal.ok) return;
  assert.equal(equal.needsCostConfirm, false);
  // A zero threshold makes every paid item ask first.
  const zero = planCreateRequest({ kind: 'picture', prompt: 'A cat', confirmThresholdUsd: 0 });
  assert.equal(zero.ok, true);
  if (!zero.ok) return;
  assert.equal(zero.needsCostConfirm, true);

  // A configured provider/model rate changes the estimate and the price line.
  const rate = planCreateRequest({ kind: 'picture', prompt: 'A cat', rateUsd: 0.5 });
  assert.equal(rate.ok, true);
  if (!rate.ok) return;
  assert.equal(rate.estimatedUsd, 0.5);
  assert.equal(rate.priceText, 'About $0.50 USD');
  assert.equal(rate.needsCostConfirm, true);
  assert.equal(createPriceText('picture', 0.5), 'About $0.50 USD');
  assert.equal(createPriceText('document'), 'Free (included)');
});

// ---------------------------------------------------------------------------
// 2. Toolbox view: safe parsing and formatting
// ---------------------------------------------------------------------------

const NOW = Date.parse('2027-01-01T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

test('parseToolboxView reads tools safely, drops broken entries and keeps safe fields', () => {
  assert.equal(parseToolboxView(null), null);
  assert.equal(parseToolboxView('text'), null);
  assert.equal(parseToolboxView([]), null);

  const parsed = parseToolboxView(
    {
      askBeforeAdding: true,
      staleCount: 2,
      secret: 'ignored',
      tools: [
        {
          id: ' tool-1 ',
          name: ' Weather ',
          kind: 'mcp',
          source: ' engine_catalog ',
          publisher: ' modelcontextprotocol ',
          version: ' 1.2.3 ',
          lastUsedAt: '2026-12-30T12:00:00.000Z',
          addedAt: '2026-01-01T12:00:00.000Z',
          allowedDomains: ['API.Example.com', 'api.example.com', ' weather.org '],
          status: 'active',
          apiKey: 'must not be kept',
        },
        {
          id: 'skill-1',
          name: 'Notes',
          kind: 'skill',
          allowedDomains: [],
          status: 'paused_changed',
          lastUsedAt: null,
          addedAt: null,
        },
        {
          id: 'pending-1',
          name: 'Pending',
          kind: 'mcp',
          status: 'pending_approval',
        },
        // Unknown status is never active.
        { id: 'odd-1', name: 'Odd', kind: 'mcp', status: 'whatever' },
        // Broken entries are dropped.
        { id: '', name: 'No id', kind: 'mcp', status: 'active' },
        { id: 'no-kind', name: 'No kind', kind: 'bot', status: 'active' },
        null,
        'text',
      ],
    },
    NOW,
  );
  assert.ok(parsed);
  assert.equal(parsed.askBeforeAdding, true);
  assert.equal(parsed.staleCount, 2);
  assert.equal(parsed.tools.length, 4);
  const weather = parsed.tools[0];
  assert.ok(weather);
  assert.equal(weather.id, 'tool-1');
  assert.equal(weather.name, 'Weather');
  assert.equal(weather.kind, 'mcp');
  assert.equal(weather.source, 'engine_catalog');
  assert.equal(weather.publisher, 'modelcontextprotocol');
  assert.equal(weather.version, '1.2.3');
  assert.deepEqual(weather.allowedDomains, ['api.example.com', 'weather.org']);
  assert.equal(weather.status, 'active');
  assert.equal('apiKey' in (weather as unknown as Record<string, unknown>), false);
  assert.equal(parsed.tools[1]?.status, 'paused_changed');
  assert.equal(parsed.tools[3]?.status, 'pending_approval');

  const computed = parseToolboxView({ tools: [{ id: 'old', name: 'Old', kind: 'skill', addedAt: '2026-01-01T00:00:00.000Z' }] }, NOW);
  assert.ok(computed);
  assert.equal(computed.askBeforeAdding, false);
  assert.equal(computed.staleCount, 1);
  assert.equal(computed.tools[0]?.status, 'pending_approval');
});

test('parseToolboxSettings and parseToolboxPrune accept only clean answers', () => {
  assert.deepEqual(parseToolboxSettings({ askBeforeAdding: true }), { askBeforeAdding: true });
  assert.deepEqual(parseToolboxSettings({ askBeforeAdding: false }), { askBeforeAdding: false });
  assert.equal(parseToolboxSettings({ askBeforeAdding: 'yes' }), null);
  assert.equal(parseToolboxSettings(null), null);

  assert.deepEqual(parseToolboxPrune({ removed: ['a', ' b ', ''], count: 2, unusedDays: 60 }), {
    removed: ['a', 'b'],
    count: 2,
    unusedDays: 60,
  });
  assert.deepEqual(parseToolboxPrune({}), { removed: [], count: 0, unusedDays: TOOLBOX_UNUSED_DAYS });
  assert.deepEqual(parseToolboxPrune({ removed: ['a'] }), { removed: ['a'], count: 1, unusedDays: 60 });
});

test('toolbox formatting: badges, kind, domains, last use, source, version and stale days', () => {
  assert.equal(toolboxStatusBadge('active'), 'Active');
  assert.equal(toolboxStatusBadge('pending_approval'), 'Needs approval');
  assert.equal(toolboxStatusBadge('paused_changed'), 'Paused — changed');
  assert.equal(toolboxKindLabel('mcp'), 'MCP');
  assert.equal(toolboxKindLabel('skill'), 'Skill');
  assert.equal(formatAllowedDomains([]), 'No domains');
  assert.equal(formatAllowedDomains(['api.example.com', 'weather.org']), 'api.example.com, weather.org');
  assert.equal(formatToolLastUsed(null, NOW), 'Never used');
  assert.equal(formatToolLastUsed('not a date', NOW), 'Never used');
  assert.equal(formatToolLastUsed('2026-12-31T12:00:00.000Z', NOW), 'Yesterday');
  assert.equal(formatToolLastUsed('2027-01-01T11:55:00.000Z', NOW), '5 min ago');
  assert.equal(toolboxSourceLine({ source: 'engine_catalog', publisher: 'modelcontextprotocol' }), 'engine_catalog · modelcontextprotocol');
  assert.equal(toolboxSourceLine({ source: 'local', publisher: '' }), 'local');
  assert.equal(toolboxSourceLine({ source: '', publisher: '' }), 'Unknown source');
  assert.equal(toolboxVersionLine({ version: '1.2.3' }), 'Version 1.2.3');
  assert.equal(toolboxVersionLine({ version: '' }), 'Version unknown');

  assert.equal(TOOLBOX_UNUSED_DAYS, 60);
  assert.equal(isToolStale({ lastUsedAt: '2026-11-02T12:00:00.000Z', addedAt: null }, NOW), true);
  assert.equal(isToolStale({ lastUsedAt: '2026-11-03T11:59:59.999Z', addedAt: null }, NOW), false);
  // No last use falls back to the added time; no valid time at all is stale.
  assert.equal(isToolStale({ lastUsedAt: null, addedAt: '2026-01-01T00:00:00.000Z' }, NOW), true);
  assert.equal(isToolStale({ lastUsedAt: null, addedAt: null }, NOW), true);
  assert.equal(
    staleToolCount(
      [
        { lastUsedAt: '2026-12-31T12:00:00.000Z', addedAt: null },
        { lastUsedAt: '2026-10-01T12:00:00.000Z', addedAt: null },
        { lastUsedAt: null, addedAt: '2026-01-01T12:00:00.000Z' },
      ],
      NOW,
    ),
    2,
  );

  assert.equal(isToolboxOlderServer(new ApiError('http', 'Not found.', 404)), true);
  assert.equal(isToolboxOlderServer({ status: 405 }), true);
  assert.equal(isToolboxOlderServer(new ApiError('http', 'Error.', 500)), false);
  assert.equal(isToolboxOlderServer(new Error('offline')), false);
  assert.equal(toolboxErrorMessage(new ApiError('http', 'Not found.', 404), 'fallback'), TOOLBOX_OLDER_SERVER_MESSAGE);
  assert.equal(toolboxErrorMessage(new Error('Nope'), 'fallback'), 'Nope');
  assert.equal(toolboxErrorMessage(null, 'fallback'), 'fallback');
});

// ---------------------------------------------------------------------------
// 3. Client toolbox endpoints
// ---------------------------------------------------------------------------

test('client calls every toolbox endpoint with the exact method, path and body', async () => {
  const seen: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
  let nextStatus = 200;
  const fetchImpl = async (url: string, init: RequestInit) => {
    seen.push({
      url,
      method: String(init.method ?? 'GET'),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body,
    });
    const payload = nextStatus === 200 ? { ok: true } : { error: 'Not found.' };
    return {
      ok: nextStatus >= 200 && nextStatus < 300,
      status: nextStatus,
      text: async () => JSON.stringify(payload),
    } as unknown as Response;
  };
  const client = new ApiClient(() => ({ baseUrl: 'http://pc:4310', token: 'tok' }), fetchImpl);

  await client.getToolbox();
  assert.equal(seen[seen.length - 1]?.url, 'http://pc:4310/api/toolbox');
  assert.equal(seen[seen.length - 1]?.method, 'GET');
  assert.equal(seen[seen.length - 1]?.headers.Authorization, 'Bearer tok');

  await client.setToolboxAskBeforeAdding(true);
  assert.equal(seen[seen.length - 1]?.url, 'http://pc:4310/api/toolbox/settings');
  assert.equal(seen[seen.length - 1]?.method, 'PATCH');
  assert.equal(seen[seen.length - 1]?.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(String(seen[seen.length - 1]?.body)), { askBeforeAdding: true });

  await client.approveToolboxTool('tool/1');
  assert.equal(seen[seen.length - 1]?.url, 'http://pc:4310/api/toolbox/tool%2F1/approve');
  assert.equal(seen[seen.length - 1]?.method, 'POST');

  await client.removeToolboxTool('tool 1');
  assert.equal(seen[seen.length - 1]?.url, 'http://pc:4310/api/toolbox/tool%201');
  assert.equal(seen[seen.length - 1]?.method, 'DELETE');

  await client.pruneToolbox();
  assert.equal(seen[seen.length - 1]?.url, 'http://pc:4310/api/toolbox/prune');
  assert.equal(seen[seen.length - 1]?.method, 'POST');

  nextStatus = 404;
  await assert.rejects(
    () => client.getToolbox(),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 404);
      assert.equal(isToolboxOlderServer(error), true);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// 4. Screens and wiring
// ---------------------------------------------------------------------------

test('Library has the only + Create button and it opens create.tssx route', () => {
  const library = read('src/app/(tabs)/library.tsx');
  assert.ok(library.includes("router.push('/create')"));
  assert.ok(library.includes('label="Create"'));
  assert.ok(library.includes('<Plus'));
  assert.ok(library.includes('headerRight'));
  assert.ok(library.includes('IconButton'));
  assert.equal(/TODO|FIXME/.test(library), false);
});

test('Chat and Composer still have zero picture or video create buttons', () => {
  for (const file of ['src/components/Composer.tsx', 'src/app/(tabs)/index.tsx']) {
    const source = read(file);
    assert.equal(
      /Make (a|an) (picture|video)|New picture|New video|Create picture|Create video|Create a picture|Create a video|picture_make|video_make/i.test(source),
      false,
      `${file} has no picture or video create button`,
    );
    assert.equal(source.includes("router.push('/create')"), false, `${file} does not open Create`);
    assert.equal(source.includes('label="Create"'), false, `${file} has no Create button`);
  }
});

test('create.tsx shows five types, price first and a confirmation step, and never sends', () => {
  const screen = read('src/app/create.tsx');
  assert.ok(screen.includes('ScreenHeader title="Create"'));
  assert.ok(screen.includes('CREATE_KINDS.map'));
  assert.ok(screen.includes('planCreateRequest'));
  assert.ok(screen.includes('CREATE_MAX_PROMPT'));
  assert.ok(screen.includes('needsCostConfirm'));
  assert.ok(screen.includes('confirmed'));
  assert.ok(screen.includes('Confirm'));
  assert.ok(screen.includes('fillComposer'));
  assert.ok(screen.includes('openChat'));
  assert.ok(screen.includes("router.navigate('/')"));
  assert.ok(screen.includes('Nothing is sent until you tap Send in the chat.'));
  assert.equal(/\bsendText\b|\bsendMainChatMessage\b/.test(screen), false, 'create screen never sends');
  assert.equal(screen.includes('require('), false);
  assert.equal(/TODO|FIXME/.test(screen), false);
});

test('toolbox.tsx shows the switch, tool fields, approve, remove confirmation, prune and older-server fallback', () => {
  const screen = read('src/app/toolbox.tsx');
  assert.ok(screen.includes('ScreenHeader title="Tools it added"'));
  assert.ok(screen.includes('api.getToolbox()'));
  assert.ok(screen.includes('api.setToolboxAskBeforeAdding(value)'));
  assert.ok(screen.includes('api.approveToolboxTool(tool.id)'));
  assert.ok(screen.includes('api.removeToolboxTool(tool.id)'));
  assert.ok(screen.includes('api.pruneToolbox()'));
  assert.ok(screen.includes('Ask me before adding'));
  assert.ok(screen.includes('parseToolboxView'));
  assert.ok(screen.includes('toolboxStatusBadge(tool.status)'));
  assert.ok(screen.includes('toolboxKindLabel(tool.kind)'));
  assert.ok(screen.includes('toolboxSourceLine(tool)'));
  assert.ok(screen.includes('toolboxVersionLine(tool)'));
  assert.ok(screen.includes('formatToolLastUsed(tool.lastUsedAt)'));
  assert.ok(screen.includes('formatAllowedDomains(tool.allowedDomains)'));
  assert.ok(screen.includes('TOOLBOX_OLDER_SERVER_MESSAGE'));
  assert.ok(screen.includes('label="Approve"'));
  assert.ok(screen.includes('label="Remove"'));
  assert.ok(screen.includes('label="Remove unused (60+ days)"'));
  assert.ok(screen.includes('Remove this tool?'));
  assert.ok(screen.includes("tool.status === 'pending_approval'"));
  assert.ok(screen.includes("tool.status === 'paused_changed'"));
  assert.ok(screen.includes('view.staleCount > 0'));
  assert.equal(/TODO|FIXME/.test(screen), false);
});

test('settings links to Tools it added and no new file has unfinished markers', () => {
  const settings = read('src/app/settings.tsx');
  assert.ok(settings.includes("router.push('/toolbox')"));
  assert.ok(settings.includes('Tools it added'));
  for (const file of [
    'src/lib/create-studio.ts',
    'src/lib/toolbox-view.ts',
    'src/app/create.tsx',
    'src/app/toolbox.tsx',
  ]) {
    assert.equal(/TODO|FIXME/.test(read(file)), false, `${file} has no TODO`);
  }
});

// ---------------------------------------------------------------------------
// 5. Version 1.9.9 (versionCode 49)
// ---------------------------------------------------------------------------

test('version is 1.9.9 (versionCode 49) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.9');
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.9');
  assert.equal(appJson.expo.android.versionCode, 49);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 49'));
  assert.ok(gradle.includes('versionName "1.9.9"'));
});
