import test from 'node:test';
import assert from 'node:assert/strict';

import {
  appCardsForAnswer,
  appIdFromLink,
  extractAnswerAppLinks,
  linkedAppStatus,
  otherChatWorkingBetween,
} from '../src/lib/app-cards.ts';

const APP_A = '11111111-1111-4111-8111-111111111111';
const APP_B = '22222222-2222-4222-8222-222222222222';
const SERVER = 'https://agent.example.com';

function app(id: string, name: string, createdAt: string, updatedAt: string) {
  return { id, name, icon: '🛒', description: `${name} description`, createdAt, updatedAt };
}

test('links to our own server and myagent links are read, foreign links and wrong ids are not', () => {
  assert.equal(appIdFromLink(`${SERVER}/my-apps/open/${APP_A}`, SERVER), APP_A);
  assert.equal(appIdFromLink(`myagent:///my-app/${APP_A}`, SERVER), APP_A);
  assert.equal(appIdFromLink(`https://evil.example/my-apps/open/${APP_A}`, SERVER), null);
  assert.equal(appIdFromLink(`${SERVER}/my-apps/open/not-a-uuid`, SERVER), null);
  assert.equal(appIdFromLink(`https://agent.example.com/my-apps/open/${APP_A}?x=1`, SERVER), APP_A);
  assert.equal(appIdFromLink(`http://agent.example.com/my-apps/open/${APP_A}`, SERVER), null);
});

test('the link text is removed from the answer and two apps in one answer both come back', () => {
  const text = `Done.\n\n[List](myagent:///my-app/${APP_A})\n[Planner](${SERVER}/my-apps/open/${APP_B})`;
  const result = extractAnswerAppLinks(text, SERVER);
  assert.deepEqual(result.links.map((link) => link.id), [APP_A, APP_B]);
  assert.equal(result.cleanedText.trim(), 'Done.');
  const foreign = extractAnswerAppLinks(`See [List](https://evil.example/my-apps/open/${APP_A})`, SERVER);
  assert.equal(foreign.links.length, 0);
  assert.match(foreign.cleanedText, /evil\.example/);
});

test('without a link only apps changed between owner message and answer end match, once', () => {
  const apps = [
    app(APP_A, 'Shopping', '2026-12-30T10:00:05Z', '2026-12-30T10:00:05Z'),
    app(APP_B, 'Planner', '2026-12-29T09:00:00Z', '2026-12-30T10:00:04Z'),
    app('33333333-3333-4333-8333-333333333333', 'Old', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z'),
  ];
  const cards = appCardsForAnswer({
    text: 'I made the shopping list.',
    answerAt: '2026-12-30T10:00:10Z',
    ownerAt: '2026-12-30T10:00:00Z',
    apps,
    otherChatWorking: false,
    serverUrl: SERVER,
  });
  assert.deepEqual(cards.map((card) => [card.appId, card.change]), [
    [APP_B, 'updated'],
    [APP_A, 'created'],
  ]);
  // A small later change after the answer makes no card.
  const later = appCardsForAnswer({
    text: 'Done.',
    answerAt: '2026-12-30T10:00:10Z',
    ownerAt: '2026-12-30T10:00:00Z',
    apps: [app(APP_A, 'Shopping', '2026-12-30T10:00:05Z', '2026-12-30T10:05:00Z')],
    otherChatWorking: false,
    serverUrl: SERVER,
  });
  assert.equal(later.length, 1);
  assert.equal(later[0]!.change, 'created');
  const onlyLater = appCardsForAnswer({
    text: 'Done.',
    answerAt: '2026-12-30T10:00:10Z',
    ownerAt: '2026-12-30T10:00:00Z',
    apps: [app(APP_A, 'Shopping', '2026-12-01T10:00:00Z', '2026-12-30T10:05:00Z')],
    otherChatWorking: false,
    serverUrl: SERVER,
  });
  assert.equal(onlyLater.length, 0);
});

test('no time match when another chat was working, and links still work when one is given', () => {
  const apps = [app(APP_A, 'Shopping', '2026-12-30T10:00:05Z', '2026-12-30T10:00:05Z')];
  const busy = appCardsForAnswer({
    text: 'Done.',
    answerAt: '2026-12-30T10:00:10Z',
    ownerAt: '2026-12-30T10:00:00Z',
    apps,
    otherChatWorking: true,
    serverUrl: SERVER,
  });
  assert.equal(busy.length, 0);
  const linked = appCardsForAnswer({
    text: `Done.\n[Shop](${SERVER}/my-apps/open/${APP_A})`,
    answerAt: '2026-12-30T10:00:10Z',
    ownerAt: '2026-12-30T10:00:00Z',
    apps,
    otherChatWorking: true,
    serverUrl: SERVER,
  });
  assert.equal(linked.length, 1);
  assert.equal(linked[0]!.change, 'created');
  assert.equal(linked[0]!.linkLabel, 'Shop');

  const working = otherChatWorkingBetween({
    turns: [
      { botId: 'b1', createdAt: '2026-12-30T09:59:50Z', finishedAt: '2026-12-30T10:00:05Z', status: 'succeeded' },
      { botId: 'b2', createdAt: '2026-12-30T10:00:01Z', finishedAt: null, status: 'running' },
    ],
    botId: 'b1',
    from: '2026-12-30T10:00:00Z',
    to: '2026-12-30T10:00:10Z',
  });
  assert.equal(working, true);
  const alone = otherChatWorkingBetween({
    turns: [{ botId: 'b1', createdAt: '2026-12-30T09:59:50Z', finishedAt: '2026-12-30T10:00:05Z', status: 'succeeded' }],
    botId: 'b1',
    from: '2026-12-30T10:00:00Z',
    to: '2026-12-30T10:00:10Z',
  });
  assert.equal(alone, false);
});

import { planAppCardsForAnswers } from '../src/lib/app-cards.ts';

test('the mock three apps: one card per change, link first then time, no second Created under the next answer', () => {
  const base = 1_800_000_000_000;
  const iso = (offset: number) => new Date(base + offset).toISOString();
  const MOCK_DELETED = 'aaaa0000-4444-4111-8111-111111111114';
  const shopping = app(APP_A, 'Shopping list', iso(-900), iso(-900));
  const planner = app(APP_B, 'Week planner', iso(-3_600_000), iso(-850));
  const notes = app('33333333-3333-4333-8333-333333333333', 'Notes', iso(-800), iso(-800));
  const answers = [
    {
      id: 'turn-1-answer',
      text: `I made the shopping list for you.\n\n[Shopping list](${SERVER}/my-apps/open/${APP_A})\n\n[A deleted app](${SERVER}/my-apps/open/${MOCK_DELETED})`,
      ownerAt: iso(-5000),
      answerAt: iso(-2000),
    },
    {
      id: 'turn-2-answer',
      text: 'I updated the week planner and made a small notes app.',
      ownerAt: iso(-1000),
      answerAt: iso(0),
    },
  ];
  const cards = planAppCardsForAnswers({
    answers,
    apps: [shopping, planner, notes],
    otherChatWorking: () => false,
    serverUrl: SERVER,
  });
  const first = cards.get('turn-1-answer') ?? [];
  assert.deepEqual(
    first.map((card) => [card.appId, card.change, card.deleted]),
    [
      [APP_A, 'created', false],
      [MOCK_DELETED, 'updated', false],
    ],
  );
  const second = cards.get('turn-2-answer') ?? [];
  // Shopping list was already claimed by the link in the first answer: no second Created card.
  assert.deepEqual(
    second.map((card) => [card.appId, card.change]),
    [
      [APP_B, 'updated'],
      ['33333333-3333-4333-8333-333333333333', 'created'],
    ],
  );
  const allCards = [...first, ...second];
  assert.equal(allCards.filter((card) => card.appId === APP_A && card.change === 'created').length, 1);
});

test('each update card appears once, and a later link with no new change makes no card', () => {
  const base = 1_800_000_000_000;
  const iso = (offset: number) => new Date(base + offset).toISOString();
  const shopping = app(APP_A, 'Shopping list', iso(-10_000), iso(-1000));
  const answers = [
    { id: 'a1', text: `Updated.\n[Shop](${SERVER}/my-apps/open/${APP_A})`, ownerAt: iso(-2000), answerAt: iso(0) },
    { id: 'a2', text: `Open it again.\n[Shop](${SERVER}/my-apps/open/${APP_A})`, ownerAt: iso(1000), answerAt: iso(2000) },
  ];
  const cards = planAppCardsForAnswers({
    answers,
    apps: [shopping],
    otherChatWorking: () => false,
    serverUrl: SERVER,
  });
  assert.deepEqual((cards.get('a1') ?? []).map((card) => [card.appId, card.change]), [[APP_A, 'updated']]);
  assert.deepEqual(cards.get('a2') ?? [], []);
});

test('a linked app says deleted only after a fresh list loaded twice without it', () => {
  const answerAt = 1_000;
  // A list from before the answer cannot prove anything.
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 900, answerAt, seenMissingAt: null }), 'present');
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: null, answerAt, seenMissingAt: null }), 'present');
  // First fresh list without the app asks for one more load.
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 2_000, answerAt, seenMissingAt: null }), 'check');
  // The same fresh list again is still a check.
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 2_000, answerAt, seenMissingAt: 2_000 }), 'check');
  // A later list that still lacks the app is proof.
  assert.equal(linkedAppStatus({ present: false, listLoadedAt: 3_000, answerAt, seenMissingAt: 2_000 }), 'deleted');
  // The app present always wins.
  assert.equal(linkedAppStatus({ present: true, listLoadedAt: 3_000, answerAt, seenMissingAt: 2_000 }), 'present');
});
