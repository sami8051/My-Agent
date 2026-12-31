import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';

import type { Activity, AppState, Bot, Message, Task, Turn } from '../src/api/types.ts';
import {
  createOrderedOutbox,
  createOutgoingText,
  deliverOutgoing,
  LEGACY_QUEUE_KEYS,
  mergeSavedOutbox,
  restoreSavedOutgoing,
  savedOutgoingEntries,
  savedOutgoing,
  showsSendingLabel,
  withoutSavedOutgoing,
  type OutgoingText,
} from '../src/lib/outbox.ts';
import {
  activityForChat,
  chatReducer,
  initialChatState,
  isAgentWorking,
  pruneWorkingTurnIds,
  turnsForChat,
  visibleOutgoing,
  type ChatState,
} from '../src/lib/chat-state.ts';
import { appRingState, chatEntryRingState } from '../src/lib/status.ts';
import {
  MEDIA_MAX_HEIGHT,
  MEDIA_RADIUS,
  mediaFrameSize,
  mediaRatio,
} from '../src/lib/image-viewer.ts';
import { visibleMenuChats } from '../src/lib/side-menu.ts';
import { cacheWithDetail, type MyAppsCache } from '../src/lib/my-apps-cache.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

function msg(id: string, role: 'user' | 'assistant', text: string): Message {
  return { id, role, text, createdAt: '2026-01-01T00:00:00.000Z', attachments: [] } as unknown as Message;
}

function bot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id,
    job: 'Job',
    status: 'idle',
    question: null,
    lastMessage: null,
    latestReply: null,
    ...overrides,
  } as Bot;
}

function appState(overrides: Partial<AppState> = {}): AppState {
  return {
    threadId: 't1',
    messages: [],
    turns: [],
    tasks: [],
    bots: [],
    activity: [],
    ...overrides,
  } as unknown as AppState;
}

function activityItem(turnId: string, overrides: Partial<Activity> = {}): Activity {
  return {
    turnId,
    taskId: null,
    title: null,
    step: 'Working',
    site: null,
    since: '2026-01-01T00:00:00.000Z',
    doing: 'tool',
    quietSince: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Activity;
}

// ---------------------------------------------------------------------------
// 1-6: immediate sending, ordering, migration
// ---------------------------------------------------------------------------

test('messages typed quickly post one after another in typed order', async () => {
  const outbox = createOrderedOutbox();
  const posted: string[] = [];
  const items = ['one', 'two', 'three'].map(
    (text, index) => ({ ...createOutgoingText({ text, threadId: 't1' }, { id: `id-${index}`, now: index }), chat: 'main' }),
  );
  const work = items.map((item) =>
    outbox.enqueue('main', async () => {
      await new Promise((resolve) => setTimeout(resolve, (3 - posted.length) * 5));
      const result = await deliverOutgoing(item, async (payload) => {
        posted.push(payload.text ?? '');
        return { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: `m-${payload.text}` } };
      });
      assert.equal(result.status, 'accepted');
    }),
  );
  await Promise.all(work);
  assert.deepEqual(posted, ['one', 'two', 'three']);
});

test('a failure in the middle does not block the messages after it', async () => {
  const outbox = createOrderedOutbox();
  const attempts: string[] = [];
  const results: string[] = [];
  const items = ['a', 'b', 'c'].map((text) => ({ ...createOutgoingText({ text, threadId: 't1' }, { id: text }), chat: 'main' }));
  for (const item of items) {
    void outbox.enqueue('main', async () => {
      attempts.push(item.clientMessageId);
      const result = await deliverOutgoing(item, async () => {
        if (item.clientMessageId === 'b') return { ok: false, kind: 'not_reachable', message: 'Offline.' };
        return { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: `m-${item.clientMessageId}` } };
      });
      results.push(`${item.clientMessageId}:${result.status}`);
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(attempts, ['a', 'b', 'c']);
  assert.deepEqual(results, ['a:accepted', 'b:failed', 'c:accepted']);
  // A retry keeps the same clientMessageId, so the server handles it once.
  const retriedIds: string[] = [];
  const failed = { ...items[1]!, status: 'failed' as const };
  await deliverOutgoing(failed, async (payload) => {
    retriedIds.push(payload.clientMessageId);
    return { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: 'm-b' } };
  });
  assert.deepEqual(retriedIds, ['b']);
});

test('old queued messages saved on the phone migrate in order and are never sent twice', async () => {
  assert.ok(LEGACY_QUEUE_KEYS.includes('myagent.chatQueue'));
  const legacy = JSON.stringify([
    {
      clientMessageId: 'old-1',
      kind: 'text',
      status: 'queued',
      payload: { text: 'First old', threadId: 't1', clientMessageId: 'old-1' },
      displayText: 'First old',
      createdAt: 10,
    },
    {
      clientMessageId: 'old-2',
      kind: 'text',
      status: 'queued',
      payload: { text: 'Second old', threadId: 't1', clientMessageId: 'old-2' },
      displayText: 'Second old',
      createdAt: 20,
    },
    {
      clientMessageId: 'old-done',
      kind: 'text',
      status: 'accepted',
      payload: { text: 'Already sent', threadId: 't1', clientMessageId: 'old-done' },
      displayText: 'Already sent',
      createdAt: 5,
    },
  ]);
  const merged = mergeSavedOutbox(null, [legacy, legacy]);
  assert.deepEqual(merged.map((entry) => entry.clientMessageId), ['old-1', 'old-2']);
  const sent: string[] = [];
  let saved = merged;
  for (const entry of merged) {
    const item = restoreSavedOutgoing(entry, 'main');
    assert.equal(item.status, 'sending');
    const result = await deliverOutgoing(item, async (payload) => {
      sent.push(payload.clientMessageId);
      return { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: `m-${payload.clientMessageId}` } };
    });
    assert.equal(result.status, 'accepted');
    saved = withoutSavedOutgoing(saved, item.clientMessageId);
  }
  // A restart reads the saved list again (legacy keys were removed after the
  // migration): nothing is left to send twice.
  assert.deepEqual(mergeSavedOutbox(JSON.stringify(saved), []).map((entry) => entry.clientMessageId), []);
  assert.deepEqual(sent, ['old-1', 'old-2']);
  assert.deepEqual(savedOutgoingEntries([]), []);
});

test('saved outbox keeps the clientMessageId and drops accepted entries', () => {
  const item: OutgoingText = {
    ...createOutgoingText({ text: 'Now', threadId: 't1' }, { id: 'c-1' }),
    chat: 'main',
  };
  const saved = savedOutgoing(item);
  assert.equal(saved.clientMessageId, 'c-1');
  assert.equal(saved.payload.clientMessageId, 'c-1');
  assert.equal(saved.chat, 'main');
  const restored = restoreSavedOutgoing(saved);
  assert.equal(restored.payload.clientMessageId, 'c-1');
  assert.equal(restored.chat, 'main');
});

test('the phone queue is gone from chat state and callers', () => {
  let state: ChatState = chatReducer(initialChatState, { type: 'state', state: appState() });
  const item = createOutgoingText({ text: 'Hi', threadId: 't1' }, { id: 'n1' });
  state = chatReducer(state, { type: 'outgoing/add', item });
  assert.equal(visibleOutgoing(state).length, 1);
  assert.equal('queue' in state, false);
  assert.equal('queue' in (state as unknown as Record<string, unknown>), false);
  const provider = read('src/state/AppProvider.tsx');
  assert.doesNotMatch(provider, /agentBusyNow|sendQueuedNow|outgoing\/enqueue|outgoing\/dequeue/);
  assert.match(provider, /createOrderedOutbox/);
  const composer = read('src/components/Composer.tsx');
  assert.doesNotMatch(composer, /Waiting for My Agent to finish|sendQueuedNow|Queued/);
  assert.match(composer, /Not sent/);
  assert.match(composer, /Try again/);
  assert.match(composer, /Remove/);
  const index = read('src/app/(tabs)/index.tsx');
  assert.doesNotMatch(index, /Queued · waiting for My Agent to finish/);
  assert.match(index, /showsSendingLabel/);
  // Stop stays while work runs; with text in the field Send takes its place.
  const sendPos = composer.indexOf('accessibilityLabel="Send message"');
  const stopPos = composer.indexOf('accessibilityLabel="Stop"');
  assert.ok(sendPos > 0 && stopPos > sendPos);
  assert.match(composer, /\) : canSend \? \(/);
});

test('the Sending… label waits one second and the bubble looks normal at once', () => {
  const item = { status: 'sending' as const, createdAt: 1000 };
  assert.equal(showsSendingLabel(item, 1500), false);
  assert.equal(showsSendingLabel(item, 2000), true);
  assert.equal(showsSendingLabel({ status: 'accepted' as const, createdAt: 0 }, 99999), false);
  const index = read('src/app/(tabs)/index.tsx');
  assert.doesNotMatch(index, /opacity: item\.status === 'sending'/);
});

// ---------------------------------------------------------------------------
// 7-8: side menu
// ---------------------------------------------------------------------------

test('side menu shows newest six chats, keeps the chosen chat and opens the full list in place', () => {
  const bots = Array.from({ length: 9 }, (_, index) => bot(`b${index}`, { name: `Chat ${index}` }));
  const first = visibleMenuChats(bots, null, 6);
  assert.equal(first.visible.length, 6);
  assert.equal(first.total, 9);
  assert.equal(first.all, true);
  const chosen = visibleMenuChats(bots, 'b8', 6);
  assert.equal(chosen.visible.length, 6);
  assert.ok(chosen.visible.some((entry) => entry.id === 'b8'));
  assert.deepEqual(visibleMenuChats(bots.slice(0, 3), 'b1', 6).visible.map((entry) => entry.id), ['b0', 'b1', 'b2']);
  assert.equal(visibleMenuChats([], null, 6).all, false);
  const source = read('src/components/SideMenu.tsx');
  assert.match(source, /visibleMenuChats/);
  assert.match(source, /All chats \(/);
  assert.match(source, /Show fewer chats/);
  assert.match(source, /menuScrollRef/);
  assert.match(source, /My Agent/);
  assert.match(source, /LivingMark/);
  assert.doesNotMatch(source, /Puzzle/);
  assert.match(source, /textAlign: 'left'/);
  assert.match(source, /label: 'Models'/);
  // Order in the menu: main chat, chats, tabs, more, channels.
  const mainPos = source.indexOf('accessibilityLabel="My Agent. Main chat"');
  const chatsPos = source.indexOf('<SectionHeading>Chats</SectionHeading>');
  const tabsPos = source.indexOf('<SectionHeading>Tabs</SectionHeading>');
  const morePos = source.indexOf('<SectionHeading>More</SectionHeading>');
  const channelsPos = source.indexOf('<SectionHeading>Channels</SectionHeading>');
  assert.ok(mainPos > 0 && chatsPos > mainPos && tabsPos > chatsPos && morePos > tabsPos && channelsPos > morePos);
  assert.match(source, /sortedBots\.length > 0 \? \(/);
});

// ---------------------------------------------------------------------------
// 9: MyAppPage width and cache
// ---------------------------------------------------------------------------

test('My app page gets the real width at every text and display size and new page html replaces the cache', () => {
  const page = read('src/components/MyAppPage.tsx');
  assert.match(page, /textZoom=\{100\}/);
  const host = read('src/lib/my-apps-host.ts');
  assert.match(host, /width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no/);
  assert.match(host, /iframe\{display:block;width:100%;max-width:100%;height:100%/);
  const base = {
    baseUrl: 'http://pc',
    revision: 1,
    apps: [],
    pages: {},
    items: {},
    reminders: [],
    remindersKnown: false,
  } as unknown as MyAppsCache;
  const detail = (html: string) =>
    ({
      revision: 1,
      app: { id: 'app1', version: 2, html },
    }) as unknown as Parameters<typeof cacheWithDetail>[1];
  const cached = cacheWithDetail(base, detail('<p>new version 2</p>'));
  assert.equal(cached.pages.app1?.html, '<p>new version 2</p>');
  // Same version, new html: the cache writes the new html; next opening shows it.
  const updated = cacheWithDetail(cached, detail('<p>same version, fixed width</p>'));
  assert.equal(updated.pages.app1?.html, '<p>same version, fixed width</p>');
});

// ---------------------------------------------------------------------------
// 10-12: Models, change model, prompt, OpenRouter connect
// ---------------------------------------------------------------------------

test('the Models page and media settings share one model row and chooser', () => {
  const shared = read('src/components/MediaModels.tsx');
  assert.match(shared, /export function MediaModelRow/);
  assert.match(shared, /export function MediaModelChooserSheet/);
  assert.match(shared, /Needs a picture to start/);
  assert.match(shared, /Default/);
  assert.match(shared, /New/);
  assert.match(shared, /SearchField/);
  assert.match(shared, /Connect OpenRouter to make pictures and videos/);
  assert.match(shared, /connectOpenRouterNow/);
  const model = read('src/app/model.tsx');
  assert.match(model, /title="Models"/);
  assert.match(model, /MediaModelRow/);
  assert.match(model, /MediaModelChooserSheet/);
  assert.match(model, />Chat</);
  assert.match(model, /kind="picture"/);
  assert.match(model, /kind="video"/);
  const settings = read('src/app/media-settings.tsx');
  assert.match(settings, /MediaModelRow/);
  assert.match(settings, /MediaModelChooserSheet/);
  assert.doesNotMatch(settings, /function filteredModels|filteredModels\.map/);
  const menu = read('src/components/SideMenu.tsx');
  assert.match(menu, /label: 'Models'/);
});

test('picture and video cards have Change model and a closed Prompt sheet with Copy', () => {
  const card = read('src/components/JobCard.tsx');
  assert.match(card, /label: 'Change model'/);
  assert.match(card, /label: 'Prompt'/);
  assert.match(card, /useState\(false\)/);
  assert.match(card, /selectable/);
  assert.match(card, /Clipboard\.setStringAsync/);
  assert.match(card, /MediaModelChooserSheet/);
  assert.match(card, /connectOpenRouterNow/);
  assert.match(card, /keyBlocked/);
  assert.match(card, /retryMediaJob/);
  assert.doesNotMatch(card, /Make (a|an) (picture|video)|New picture|New video/);
  const composer = read('src/components/Composer.tsx');
  assert.match(composer, /connectOpenRouterNow/);
  assert.match(composer, /retryMessage\(failed\.clientMessageId\)/);
});

// ---------------------------------------------------------------------------
// 13-14: unified picture and video preview and making placeholder
// ---------------------------------------------------------------------------

test('one picture frame: portrait 62%, square 72%, landscape 100%, height max 55% and 1:3 cut', () => {
  const base = { chatWidth: 300, windowHeight: 800 };
  const portrait = mediaFrameSize({ ...base, ratio: 2 / 3 });
  assert.equal(portrait.width, 186);
  assert.equal(portrait.height, 279);
  const square = mediaFrameSize({ ...base, ratio: 1 });
  assert.equal(square.width, 216);
  assert.equal(square.height, 216);
  const landscape = mediaFrameSize({ ...base, ratio: 16 / 9 });
  assert.equal(landscape.width, 300);
  assert.equal(landscape.height, 169);
  // Height is at most 55% of the window; then the width shrinks with it.
  const tall = mediaFrameSize({ chatWidth: 300, windowHeight: 400, ratio: 1 / 2 });
  assert.equal(tall.height, Math.round(400 * MEDIA_MAX_HEIGHT));
  assert.ok(tall.width <= 186);
  assert.equal(Math.round(tall.width / tall.height * 2), 1);
  // Wider or taller than 1:3 is cut to 1:3.
  const wide = mediaFrameSize({ ...base, ratio: 5 });
  assert.equal(wide.clamped, true);
  assert.equal(wide.ratio, 3);
  const veryTall = mediaFrameSize({ ...base, ratio: 1 / 5 });
  assert.equal(veryTall.clamped, true);
  assert.equal(veryTall.ratio, 1 / 3);
  assert.equal(MEDIA_RADIUS, 20);
  assert.equal(mediaRatio('16:9'), 16 / 9);
  assert.equal(mediaRatio({ width: 4, height: 3 }), 4 / 3);
});

test('unified chat media component replaces the old picture and video components', () => {
  const media = read('src/components/ChatMedia.tsx');
  assert.match(media, /Open to see all/);
  assert.match(media, /radius|MEDIA_RADIUS/);
  assert.match(media, /contentFit="cover"/);
  assert.match(media, /ChatMediaGrid/);
  assert.match(media, /MEDIA_GRID_GAP/);
  assert.match(media, /Making your picture/);
  assert.match(media, /LivingMark/);
  assert.equal(existsSync(new URL('src/components/PictureImage.tsx', root)), false);
  assert.equal(existsSync(new URL('src/components/VideoTile.tsx', root)), false);
  for (const file of ['src/components/MessageView.tsx', 'src/components/Markdown.tsx', 'src/components/JobCard.tsx', 'src/components/PresentationCard.tsx']) {
    const text = read(file);
    assert.doesNotMatch(text, /PictureImage|VideoTile/);
  }
  const message = read('src/components/MessageView.tsx');
  assert.match(message, /marginTop: text \? spacing\.sm : 0/);
  assert.match(message, /ChatMediaGrid/);
  const job = read('src/components/JobCard.tsx');
  assert.match(job, /fadeIn/);
  assert.match(job, /MakingPicture/);
});

// ---------------------------------------------------------------------------
// 15: busy rules, background job, working turn ids
// ---------------------------------------------------------------------------

test('background turns, background activity and bot.status never make a chat busy', () => {
  const turns: Turn[] = [
    { id: 'u1', status: 'running', source: 'user', createdAt: '' },
    { id: 'b1', status: 'running', source: 'task', createdAt: '' },
    { id: 'b2', status: 'running', source: 'task', createdAt: '', botId: 'bot1' },
    { id: 's1', status: 'running', source: 'schedule', createdAt: '' },
  ];
  assert.deepEqual(turnsForChat(turns, null).map((turn) => turn.id), ['u1']);
  assert.deepEqual(turnsForChat(turns, 'bot1').map((turn) => turn.id), []);
  const items = [
    activityItem('u1'),
    activityItem('b1', { background: true, taskId: 'task1' }),
    activityItem('b2', { botId: 'bot1', background: true }),
  ];
  assert.deepEqual(activityForChat(items, null).map((item) => item.turnId), ['u1']);
  assert.deepEqual(activityForChat(items, 'bot1'), []);

  const workingBot = bot('bot1', { status: 'working' });
  const state = appState({ bots: [workingBot], turns, activity: items, tasks: [{ id: 'task1', status: 'working', work: 'background', title: 'Job' } as Task] });
  const chat = chatReducer(initialChatState, { type: 'state', state });
  assert.equal(isAgentWorking(chat), true, 'the main chat own turn still makes it busy');
  assert.equal(appRingState({ appState: state, chat, busy: false }), 'working');
  assert.equal(chatEntryRingState({ bot: workingBot, appState: state, chat, busy: false }), 'done');

  const backgroundOnly = appState({
    bots: [workingBot],
    turns: turns.filter((turn) => turn.source !== 'user'),
    activity: items.filter((item) => item.turnId !== 'u1'),
    tasks: state.tasks,
  });
  const idleChat = chatReducer(initialChatState, { type: 'state', state: backgroundOnly });
  assert.equal(isAgentWorking(idleChat), false);
  assert.equal(appRingState({ appState: backgroundOnly, chat: idleChat, busy: false }), 'done');
  assert.equal(chatEntryRingState({ bot: workingBot, appState: backgroundOnly, chat: idleChat, busy: false }), 'done');
  let botChat = chatReducer(idleChat, { type: 'switchChat', botId: 'bot1' });
  botChat = chatReducer(botChat, { type: 'state', state: backgroundOnly });
  assert.equal(isAgentWorking(botChat), false);
  assert.equal(chatEntryRingState({ bot: workingBot, appState: backgroundOnly, chat: botChat, busy: false }), 'done');
});

test('workingTurnIds are cleared by server state, stop/failure, lost connection and after 10 seconds', () => {
  const unknown = pruneWorkingTurnIds(['gone'], [], {}, 1000);
  assert.deepEqual(unknown.ids, ['gone']);
  assert.deepEqual(unknown.missingSince, { gone: 1000 });
  assert.deepEqual(pruneWorkingTurnIds(unknown.ids, [], unknown.missingSince, 10_999).ids, ['gone']);
  const expired = pruneWorkingTurnIds(unknown.ids, [], unknown.missingSince, 11_000);
  assert.deepEqual(expired.ids, []);
  assert.deepEqual(expired.missingSince, {});
  const turns: Turn[] = [
    { id: 'live', status: 'running', source: 'user', createdAt: '' },
    { id: 'done', status: 'succeeded', source: 'user', createdAt: '' },
    { id: 'stopped', status: 'cancelled', source: 'user', createdAt: '' },
    { id: 'failed', status: 'failed', source: 'user', createdAt: '' },
    { id: 'bg', status: 'running', source: 'task', createdAt: '' },
  ];
  assert.deepEqual(pruneWorkingTurnIds(['live', 'done', 'stopped', 'failed', 'bg'], turns, {}, 5000).ids, ['live']);
  let state = chatReducer(initialChatState, { type: 'state', state: appState({ turns: [{ id: 'live', status: 'running', source: 'user', createdAt: '' }] }) });
  const item = { ...createOutgoingText({ text: 'Hi', threadId: 't1' }, { id: 'w1' }), chat: 'main' };
  state = chatReducer(state, { type: 'outgoing/add', item });
  state = chatReducer(state, { type: 'outgoing/update', item: { ...item, status: 'accepted', turnId: 'live', serverMessageId: 'm1' } });
  assert.deepEqual(state.workingTurnIds, ['live']);
  state = chatReducer(state, { type: 'working/lost' });
  assert.deepEqual(state.workingTurnIds, []);
  assert.equal(isAgentWorking(state), false);
  // A fresh server state wins: a finished turn ends at once.
  state = chatReducer(state, { type: 'outgoing/update', item: { ...item, status: 'accepted', turnId: 'live', serverMessageId: 'm1' } });
  state = chatReducer(state, { type: 'state', state: appState({ turns: [{ id: 'live', status: 'failed', source: 'user', createdAt: '' }] }) });
  assert.deepEqual(state.workingTurnIds, []);
});

test('mock server adds messages to a running turn and runs a 60-second-style background job', async () => {
  const port = 4900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const headers = { Authorization: 'Bearer mock-token-4311', 'Content-Type': 'application/json' };
  const server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_BACKGROUND_JOB_MS: '2500' },
    stdio: 'ignore',
  });
  const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
    return (await response.json()) as T;
  };
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async <T>(check: () => Promise<T | null>, timeout = 8000): Promise<T> => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const value = await check();
      if (value) return value;
      await sleep(60);
    }
    throw new Error('The mock state did not reach the expected shape.');
  };
  try {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      try {
        await fetch(`${base}/api/state`, { headers });
        break;
      } catch {
        await sleep(80);
      }
    }
    const state = await request<AppState>('/api/state');
    const threadId = state.threadId;
    const post = (text: string, extra: Record<string, unknown> = {}) =>
      request<{ turnId: string; messageId: string }>('/api/messages', {
        method: 'POST',
        body: JSON.stringify({ text, threadId, clientMessageId: randomUUID(), ...extra }),
      });

    // 6: messages sent while a turn runs are added to that running turn, in order.
    const slow = await post('slow mail');
    await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      return now.turns.some((turn) => turn.id === slow.turnId && turn.status === 'running') ? true : null;
    });
    const second = await post('first new message');
    const third = await post('second new message');
    const fourth = await post('third new message');
    assert.equal(second.turnId, slow.turnId);
    assert.equal(third.turnId, slow.turnId);
    assert.equal(fourth.turnId, slow.turnId);
    const during = await request<AppState>('/api/state');
    const texts = during.messages.filter((message) => message.role === 'user').map((message) => message.text);
    assert.deepEqual(texts.slice(-4), ['slow mail', 'first new message', 'second new message', 'third new message']);
    for (const id of [second.messageId, third.messageId, fourth.messageId]) {
      assert.equal(during.messages.find((message) => message.id === id)?.turnId, slow.turnId);
    }
    const finished = await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      if (!now.turns.some((turn) => turn.id === slow.turnId && turn.status === 'succeeded')) return null;
      return now.messages.filter((message) => message.role === 'assistant' && message.text.includes('I got your new message too')).length >= 3 ? now : null;
    }, 10_000);
    assert.ok(finished.messages.some((message) => message.text.includes('I got your new message too: third new message')));

    // 15: a background job in the main chat keeps both chats free.
    const bgStart = await post('start a background job');
    const bg = await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      const task = (now.tasks ?? []).find((entry) => entry.work === 'background' && !entry.botId && entry.status === 'working');
      return task || null;
    });
    assert.equal(bg.work, 'background');
    assert.match(bg.now, /work|Starting|Finishing/i);
    // The chat's own answer finishes quickly; the background job goes on.
    await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      return now.turns.some((turn) => turn.id === bgStart.turnId && turn.status === 'succeeded') ? true : null;
    });
    const bgState = await request<AppState>('/api/state');
    assert.equal((bgState.tasks ?? []).find((entry) => entry.id === bg.id)?.status, 'working');
    assert.ok(bgState.turns.some((turn) => turn.source === 'task' && turn.status === 'running'));
    assert.ok(bgState.activity.some((item) => item.background === true && item.taskId === bg.id));
    const chat = chatReducer(initialChatState, { type: 'state', state: bgState });
    assert.equal(isAgentWorking(chat), false);
    assert.notEqual(appRingState({ appState: bgState, chat, busy: false }), 'working');
    // A message sent during the background job is answered at once.
    const answered = await post('hello while background');
    assert.ok(answered.turnId);
    const reply = await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      return now.messages.some((message) => message.role === 'assistant' && message.turnId === answered.turnId) ? now : null;
    });
    const bgStill = (reply.tasks ?? []).some((entry) => entry.id === bg.id);
    assert.equal(bgStill, true);

    // The job card turns into its result when the job finishes.
    const done = await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      const task = (now.tasks ?? []).find((entry) => entry.id === bg.id);
      return task?.status === 'done' ? task : null;
    }, 6000);
    assert.match(done.result, /Finished/);

    // A background job in a bot chat also leaves that chat free.
    const botState = await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      const target = (now.bots ?? []).find((entry) => entry.id === 'bot-inbox-1');
      return target ? now : null;
    });
    const targetBot = (botState.bots ?? []).find((entry) => entry.id === 'bot-inbox-1')!;
    const botStart = await post('start a background job', { botId: targetBot.id });
    const botTask = await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      return (now.tasks ?? []).find((entry) => entry.work === 'background' && entry.botId === targetBot.id && entry.status === 'working') || null;
    });
    assert.equal(botTask.botId, targetBot.id);
    await waitFor(async () => {
      const now = await request<AppState>('/api/state');
      return now.turns.some((turn) => turn.id === botStart.turnId && turn.status === 'succeeded') ? true : null;
    });
    const withBotJob = await request<AppState>('/api/state');
    assert.equal((withBotJob.tasks ?? []).find((entry) => entry.id === botTask.id)?.status, 'working');
    let botChat = chatReducer(initialChatState, { type: 'state', state: withBotJob });
    botChat = chatReducer(botChat, { type: 'switchChat', botId: targetBot.id });
    botChat = chatReducer(botChat, { type: 'state', state: withBotJob });
    assert.equal(isAgentWorking(botChat), false);
    const bot = withBotJob.bots.find((entry) => entry.id === targetBot.id)!;
    assert.equal(chatEntryRingState({ bot, appState: withBotJob, chat: botChat, busy: false }) === 'working', false);
    await request(`/api/tasks/${botTask.id}/stop`, { method: 'POST', body: '{}' });
  } finally {
    server.kill();
  }
});

test('the app shows a background job card with Open task and Stop task, and the mock has a background scenario', () => {
  const card = read('src/components/BackgroundJobCard.tsx');
  assert.match(card, /label: 'Open task'/);
  assert.match(card, /label: stopping \? 'Stopping…' : 'Stop task'/);
  assert.match(card, /api\.stopTask\(task\.id\)/);
  assert.match(card, /task\.result/);
  const index = read('src/app/(tabs)/index.tsx');
  assert.match(index, /task\.work !== 'background'/);
  assert.match(index, /BackgroundJobCard/);
  const mock = read('dev/mock-server.mjs');
  assert.match(mock, /MOCK_BACKGROUND_JOB_MS/);
  assert.match(mock, /60_000/);
  assert.match(mock, /background job\|background task\|long job/);
  assert.match(mock, /work: 'background'/);
  assert.match(mock, /background: true/);
});

test('A picture frame never measures its own wrapper, which would leave it at one pixel', () => {
  const source = readFileSync(new URL('../src/components/ChatMedia.tsx', import.meta.url), 'utf8');
  const frames = source.slice(0, source.indexOf('export function ChatMediaGrid')) + source.slice(source.indexOf('export function MakingPicture'));
  assert.ok(!frames.includes('onLayout'));
  assert.equal(frames.match(/aspectRatio: size\.ratio/g)?.length, 2);
  assert.ok(mediaFrameSize({ ratio: 0.75, chatWidth: 306, windowHeight: 700 }).width > 100);
});

test('Sheets hold no second keyboard wrapper and long lists scroll', () => {
  const models = readFileSync(new URL('../src/components/MediaModels.tsx', import.meta.url), 'utf8');
  assert.ok(!models.includes('KeyboardAvoider'));
  assert.match(models, /<ScrollView style=\{\{ maxHeight: 460 \}\}/);
  const card = readFileSync(new URL('../src/components/JobCard.tsx', import.meta.url), 'utf8');
  assert.match(card, /<ScrollView style=\{\{ maxHeight: 460 \}\}>\s*<Text selectable/);
});
