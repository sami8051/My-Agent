// App cards under an answer: links win and only named apps get a card; without
// links, changes between the owner's message and the answer match, as on the
// phone (../mobile/src/lib/app-cards.ts, planAppCardsForAnswers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodDir } from './helpers.mjs';

const { appCardsForAnswer } = await import(
  pathToFileURL(join(nodDir(), 'src', 'web', 'lib', 'app-cards.ts')).href
);

const ORIGIN = 'http://127.0.0.1:4174';
const SHOPPING = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const READING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TRIP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GONE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const apps = [
  {
    id: SHOPPING,
    name: 'Shopping list',
    icon: '🛒',
    description: 'Food and things to buy this week.',
    createdAt: '2026-12-30T18:50:10.000Z',
    updatedAt: '2026-12-30T18:50:10.000Z',
  },
  {
    id: READING,
    name: 'Reading list',
    icon: '📚',
    description: 'Books and articles to read next.',
    createdAt: '2026-12-30T18:50:12.000Z',
    updatedAt: '2026-12-30T18:50:12.000Z',
  },
  {
    id: TRIP,
    name: 'Trip plan',
    icon: '🧭',
    description: 'Days, places and notes for the summer trip.',
    createdAt: '2026-12-30T18:50:14.000Z',
    updatedAt: '2026-12-30T18:50:14.000Z',
  },
];

test('an answer with app links shows cards for its linked apps only', () => {
  const text =
    `I made both apps. Open them here:\n\n` +
    `[Shopping list](${ORIGIN}/my-apps/open/${SHOPPING})\n\n` +
    `[Reading list](${ORIGIN}/my-apps/open/${READING})`;
  const cards = appCardsForAnswer({
    text,
    answerAt: '2026-12-30T18:50:20.000Z',
    ownerAt: '2026-12-30T18:50:00.000Z',
    apps,
    otherChatWorking: false,
    ownAddresses: [ORIGIN],
  });
  assert.deepEqual(
    cards.map((card) => [card.appId, card.name, card.change, card.deleted]),
    [
      [SHOPPING, 'Shopping list', 'created', false],
      [READING, 'Reading list', 'created', false],
    ],
  );
  assert.equal(
    cards.some((card) => card.appId === TRIP),
    false,
    'an app the answer does not name must not take a linked app place',
  );
});

test('a linked app that is gone shows as deleted, and a myagent link works', () => {
  const text = `Old notes: [Old notes](myagent:///my-app/${GONE})`;
  const cards = appCardsForAnswer({
    text,
    answerAt: '2026-12-30T18:52:00.000Z',
    ownerAt: '2026-12-30T18:51:30.000Z',
    apps,
    otherChatWorking: false,
    ownAddresses: [ORIGIN],
  });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].appId, GONE);
  assert.equal(cards[0].name, 'Old notes');
  assert.equal(cards[0].deleted, true);
});

test('without links, only changes inside the answer time window match', () => {
  const linked = appCardsForAnswer({
    text: 'Done, I added a few things.',
    answerAt: '2026-12-30T18:50:20.000Z',
    ownerAt: '2026-12-30T18:50:00.000Z',
    apps,
    otherChatWorking: false,
    ownAddresses: [ORIGIN],
  });
  assert.deepEqual(
    linked.map((card) => card.name),
    ['Shopping list', 'Reading list', 'Trip plan'],
  );
  const quiet = appCardsForAnswer({
    text: 'Done, I added a few things.',
    answerAt: '2026-12-30T18:50:20.000Z',
    ownerAt: '2026-12-30T18:50:00.000Z',
    apps,
    otherChatWorking: true,
    ownAddresses: [ORIGIN],
  });
  assert.deepEqual(quiet, [], 'another working chat means no card without a link');
  const later = appCardsForAnswer({
    text: 'Done.',
    answerAt: '2026-12-30T19:00:00.000Z',
    ownerAt: '2026-12-30T18:58:00.000Z',
    apps,
    otherChatWorking: false,
    ownAddresses: [ORIGIN],
  });
  assert.deepEqual(later, [], 'old app changes do not show under a later answer');
});
