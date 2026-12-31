import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chatSeenTarget,
  chooseAnnouncements,
  mergeSeenInApp,
  startOfText,
} from '../src/lib/messages-announce.ts';

const chats = [
  {
    chat: 'main',
    name: 'My Agent',
    messages: [
      { id: 'm1', role: 'user' as const, text: 'Hi' },
      { id: 'm2', role: 'assistant' as const, text: 'Hello there' },
      { id: 'm3', role: 'assistant' as const, text: 'Your order arrived.' },
    ],
  },
  {
    chat: 'bot:bot-1',
    name: 'Inbox helper',
    messages: [
      { id: 'b1', role: 'assistant' as const, text: 'Two messages need a reply.' },
    ],
  },
];

test('the first look after signing in announces nothing and records the last ids', () => {
  const result = chooseAnnouncements({ chats, lastSeenIds: null });
  assert.deepEqual(result.announcements, []);
  assert.equal(result.nextSeenIds.main, 'm3');
  assert.equal(result.nextSeenIds['bot:bot-1'], 'b1');
});

test('one announcement per chat for new assistant messages, with the start of the text', () => {
  const result = chooseAnnouncements({
    chats,
    lastSeenIds: { main: 'm1', 'bot:bot-1': 'b1' },
  });
  assert.equal(result.announcements.length, 1);
  const main = result.announcements[0];
  assert.equal(main?.chat, 'main');
  assert.equal(main?.messageId, 'm3');
  assert.equal(main?.title, 'My Agent');
  assert.equal(main?.body, 'Your order arrived.');
  assert.equal(main?.botId, null);
  assert.equal(result.nextSeenIds.main, 'm3');
});

test('assistant messages seen in the app are not announced', () => {
  const result = chooseAnnouncements({
    chats,
    lastSeenIds: { main: 'm1', 'bot:bot-1': 'b1' },
    seenInApp: { main: 'm3' },
  });
  assert.deepEqual(result.announcements, []);
});

test('seen in the app only up to a message: the ones after it are still announced', () => {
  const result = chooseAnnouncements({
    chats,
    lastSeenIds: { main: 'm1', 'bot:bot-1': 'b1' },
    seenInApp: { main: 'm2' },
  });
  assert.equal(result.announcements.length, 1);
  assert.equal(result.announcements[0]?.messageId, 'm3');
});

test('user messages and empty assistant messages are skipped', () => {
  const result = chooseAnnouncements({
    chats: [
      {
        chat: 'main',
        name: 'My Agent',
        messages: [
          { id: '1', role: 'assistant', text: 'Old' },
          { id: '2', role: 'user', text: 'A question' },
          { id: '3', role: 'assistant', text: '   ' },
        ],
      },
    ],
    lastSeenIds: { main: '1' },
  });
  assert.deepEqual(result.announcements, []);
  assert.equal(result.nextSeenIds.main, '3');
});

test('two chats each get their own announcement', () => {
  const result = chooseAnnouncements({
    chats,
    lastSeenIds: { main: 'm2', 'bot:bot-1': 'b0' },
  });
  assert.equal(result.announcements.length, 2);
  const bot = result.announcements.find((entry) => entry.chat === 'bot:bot-1');
  assert.equal(bot?.botId, 'bot-1');
  assert.equal(bot?.messageId, 'b1');
});

test('startOfText keeps short text and trims long text', () => {
  assert.equal(startOfText('  Hello   world '), 'Hello world');
  const long = startOfText('a'.repeat(200), 20);
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));
});

test('seen only while that chat is on the screen and the app is in front', () => {
  assert.equal(chatSeenTarget({ chatOnScreen: true, appInFront: true, activeBotId: null }), 'main');
  assert.equal(chatSeenTarget({ chatOnScreen: true, appInFront: true, activeBotId: 'bot-1' }), 'bot:bot-1');
  // Settings, My apps, a My app page or the background: nothing is marked seen.
  assert.equal(chatSeenTarget({ chatOnScreen: false, appInFront: true, activeBotId: null }), null);
  assert.equal(chatSeenTarget({ chatOnScreen: true, appInFront: false, activeBotId: 'bot-1' }), null);
  assert.equal(chatSeenTarget({ chatOnScreen: false, appInFront: false, activeBotId: null }), null);
});

test('merging one chat seen id keeps the other chats', () => {
  const current = { main: 'm1', 'bot:bot-1': 'b1' };
  const next = mergeSeenInApp(current, 'main', 'm2');
  assert.deepEqual(next, { main: 'm2', 'bot:bot-1': 'b1' });
  assert.equal(mergeSeenInApp(next, 'main', 'm2'), next);
  assert.deepEqual(mergeSeenInApp({}, 'bot:bot-2', 'b2'), { 'bot:bot-2': 'b2' });
});
