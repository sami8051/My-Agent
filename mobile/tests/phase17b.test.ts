import test from 'node:test';
import assert from 'node:assert/strict';

import { answerIndicator, statusLineText } from '../src/lib/answer-indicator.ts';
import {
  connectedChannels,
  draggedIndex,
  moveEntry,
  moveLayoutTab,
  moveTabTarget,
  replyAttachment,
  sortChatsNewestFirst,
} from '../src/lib/side-menu.ts';
import { isSwipeToReply } from '../src/lib/swipe-reply.ts';
import { layoutForServer, sanitizeLayout } from '../src/lib/my-apps-layout.ts';
import type { Bot, ChannelsAnswer, Message } from '../src/api/types.ts';

test('answer indicator: text while streaming, dots while working, nothing when waiting, lost or failed', () => {
  const base = { streamingText: false, working: true, waitingForOwner: false, connectionLost: false, failed: false };
  assert.equal(answerIndicator(base), 'dots');
  assert.equal(answerIndicator({ ...base, streamingText: true }), 'text');
  assert.equal(answerIndicator({ ...base, working: false }), 'nothing');
  assert.equal(answerIndicator({ ...base, waitingForOwner: true }), 'nothing');
  assert.equal(answerIndicator({ ...base, connectionLost: true }), 'nothing');
  assert.equal(answerIndicator({ ...base, failed: true }), 'nothing');
  assert.equal(answerIndicator({ ...base, streamingText: true, connectionLost: true }), 'text');
});

test('status line: "is working" or the step when the engine tells it', () => {
  assert.equal(statusLineText({ working: false }), '');
  assert.equal(statusLineText({ working: true }), 'is working');
  assert.equal(statusLineText({ working: true, step: 'searching the web' }), 'Searching the web');
  assert.equal(statusLineText({ working: true, step: '  ' }), 'is working');
});

test('side menu: moving tabs keeps order and clamps bounds', () => {
  assert.deepEqual(moveEntry(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveEntry(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(moveEntry(['a', 'b', 'c'], 1, 1), ['a', 'b', 'c']);
  assert.deepEqual(moveEntry(['a', 'b', 'c'], 5, 0), ['a', 'b', 'c']);
  assert.deepEqual(moveEntry(['a', 'b', 'c'], 0, 99), ['b', 'c', 'a']);
  assert.equal(draggedIndex(1, 60, 60, 4), 2);
  assert.equal(draggedIndex(1, -200, 60, 4), 0);
  assert.equal(draggedIndex(2, 200, 60, 4), 3);
  assert.equal(draggedIndex(2, 10, 0, 4), 2);
  const layout = sanitizeLayout({ tabs: ['todo', 'goals', 'library'], hidden: [] });
  assert.deepEqual(moveLayoutTab(layout, 0, 1).tabs, ['library', 'todo']);
  assert.equal(moveTabTarget(3, 0, -1), null);
  assert.equal(moveTabTarget(3, 0, 1), 1);
  assert.equal(moveTabTarget(3, 2, 1), null);
  assert.equal(moveTabTarget(3, 2, -1), 1);
});

test('side menu: chats are newest first', () => {
  const bot = (id: string, at: string | null): Bot => ({
    id,
    name: id,
    job: '',
    status: 'idle',
    question: null,
    lastMessage: at ? { from: 'bot', text: 'x', at } : null,
    latestReply: null,
  });
  const sorted = sortChatsNewestFirst([
    bot('old', '2026-12-29T10:00:00Z'),
    bot('none', null),
    bot('new', '2026-12-31T10:00:00Z'),
  ]);
  assert.deepEqual(sorted.map((entry) => entry.id), ['new', 'old', 'none']);
});

test('side menu: only configured, available channels count as connected', () => {
  const answer = {
    channels: {
      ready: true,
      channels: [
        { provider: 'telegram', status: 'configured', available: true },
        { provider: 'whatsapp', status: 'disabled' },
        { provider: 'sms', status: 'configured', available: false },
        { provider: 'signal', status: 'configured', error: 'Down' },
      ],
    },
    error: null,
    inbox: [],
    deliveries: [],
  } as unknown as ChannelsAnswer;
  assert.deepEqual(connectedChannels(answer), [{ provider: 'telegram', name: 'Telegram', state: 'Connected' }]);
  assert.deepEqual(connectedChannels(null), []);
});

test('reply box attachment: first image, else first file, else none', () => {
  const message = (attachments: Message['attachments']): Message => ({
    id: 'm1',
    role: 'user',
    text: 'hi',
    turnId: null,
    createdAt: '2026-12-31T10:00:00Z',
    attachments,
  });
  assert.equal(replyAttachment(message([])), null);
  const file = { id: 'a', name: 'notes.txt', mimeType: 'text/plain', size: 10, url: '/a' };
  const image = { id: 'b', name: 'pic.png', mimeType: 'image/png', size: 10, url: '/b' };
  assert.deepEqual(replyAttachment(message([file, image])), { id: 'b', name: 'pic.png', url: '/b', isImage: true });
  assert.deepEqual(replyAttachment(message([file])), { id: 'a', name: 'notes.txt', url: '/a', isImage: false });
});

test('swipe reply does not claim a drag that starts in sideways scrolling content', () => {
  assert.equal(isSwipeToReply({ dx: 40, dy: 2, sideways: true }), false);
  assert.equal(isSwipeToReply({ dx: 40, dy: 2, sideways: false }), true);
});

test('layout for server keeps feed and ideas at the end and stays within 12 tabs', () => {
  const layout = sanitizeLayout({
    tabs: [
      'feed',
      'todo',
      'ideas',
      'goals',
      ...Array.from({ length: 12 }, (_, i) => `app:${'0000000' + i}-2222-4333-8444-555555555555`),
    ],
    hidden: [],
  });
  assert.equal(layout.tabs.includes('feed' as never), false);
  assert.equal(layout.tabs.includes('ideas' as never), false);
  assert.equal(layout.tabs.includes('goals' as never), false);
  const server = layoutForServer(layout);
  // 8 apps plus the 5 builtins the real service demands: 12 entries beside todo.
  assert.equal(server.tabs.length, 13);
  assert.ok(server.tabs.includes('todo'));
  assert.deepEqual(server.tabs.slice(-4), ['feed', 'ideas', 'goals', 'library']);
  assert.equal(server.tabs.filter((entry) => entry !== 'todo').length, 12);
  assert.deepEqual(layoutForServer({ tabs: ['goals', 'library'], hidden: [] }).tabs, ['library', 'todo', 'feed', 'ideas', 'goals']);
});
