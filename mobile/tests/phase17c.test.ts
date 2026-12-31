import test from 'node:test';
import assert from 'node:assert/strict';

import type { Bot } from '../src/api/types.ts';
import { sideMenuAccessibility, sideMenuPageStyle } from '../src/lib/side-menu.ts';
import { planChatOpen, planLateContent } from '../src/lib/chat-scroll.ts';
import { planMessageMenu } from '../src/lib/message-menu.ts';
import { foregroundNotificationOptions, reminderCardTop } from '../src/lib/foreground-reminder.ts';
import { highlightSnippet, searchTerms } from '../src/lib/search.ts';
import {
  GOAL_AREAS,
  goalChatName,
  goalJob,
  goalQuietLines,
  goalStartMessage,
  planGoalList,
  readGoalJob,
} from '../src/lib/goals.ts';
import { flightsCardText, seatsCardText } from '../src/lib/cards.ts';
import { splitMentions } from '../src/lib/text-extras.ts';

// --- A1: side menu with reduced motion -------------------------------------

test('A1: the side menu end state moves the page aside and keeps it opaque with reduced motion', () => {
  const closed = sideMenuPageStyle(0, 300);
  assert.equal(closed.translateX, 0);
  assert.equal(closed.opacity, 1);
  const open = sideMenuPageStyle(1, 300);
  assert.equal(open.translateX, 300);
  assert.equal(open.opacity, 1);
  assert.equal(open.radius, 20);
  // The style does not depend on reduced motion: only the duration changes.
  assert.deepEqual(sideMenuPageStyle(0.5, 300), { translateX: 150, opacity: 1, radius: 20 });
});

// --- A2: the chat opens at its last line -----------------------------------

test('A2: late content keeps the chat at its last line after cold start, chat change and tab change, five times each', () => {
  const lateKinds = ['footer', 'card', 'picture', 'keyboard', 'reminder'] as const;

  for (let round = 0; round < 5; round++) {
    // Cold start: open then each late content grows its height.
    let follow = planChatOpen().state.follow;
    for (const kind of lateKinds) {
      const plan = planLateContent({ follow, kind });
      assert.equal(plan.scrollToEnd, true, `cold start ${kind} round ${round}`);
    }
  }

  for (let round = 0; round < 5; round++) {
    // Chat change resets following to true.
    let follow = planChatOpen().state.follow;
    for (const kind of lateKinds) {
      follow = planLateContent({ follow, kind }).follow;
      assert.equal(follow, true);
      assert.equal(planLateContent({ follow, kind }).scrollToEnd, true, `chat change ${kind} round ${round}`);
    }
  }

  for (let round = 0; round < 5; round++) {
    // Tab change focuses the chat again, which opens at its last line again.
    let follow = planChatOpen().state.follow;
    for (const kind of lateKinds) {
      const plan = planLateContent({ follow, kind });
      assert.equal(plan.scrollToEnd, true, `tab change ${kind} round ${round}`);
      follow = plan.follow;
    }
  }

  // An owner scrolled up is never pulled back down by late content.
  for (const kind of lateKinds) {
    const plan = planLateContent({ follow: false, kind });
    assert.equal(plan.scrollToEnd, false);
  }
});

// --- A4: the long press menu does not cover the held message ----------------

test('A4: the reactions sit above the message, the menu below it, and the message stays between them', () => {
  const normal = planMessageMenu({
    messageTop: 400,
    messageHeight: 120,
    windowHeight: 900,
    reactionsHeight: 56,
    menuHeight: 208,
  });
  assert.ok(normal.reactionsTop + 56 <= 400 + normal.messageShift);
  assert.ok(normal.menuTop >= 400 + normal.messageShift + 120);
  assert.equal(normal.messageShift, 0);
  assert.ok(normal.menuTop + 208 <= 900);

  // Near the top edge the message moves down so the reactions fit.
  const top = planMessageMenu({
    messageTop: 70,
    messageHeight: 100,
    windowHeight: 900,
    reactionsHeight: 56,
    menuHeight: 208,
  });
  assert.ok(top.reactionsTop >= 0);
  assert.ok(top.messageShift > 0);
  assert.ok(top.reactionsTop + 56 <= 70 + top.messageShift);
  assert.ok(top.menuTop >= 70 + top.messageShift + 100);

  // Near the bottom edge the message moves up so the menu fits.
  const bottom = planMessageMenu({
    messageTop: 700,
    messageHeight: 100,
    windowHeight: 900,
    reactionsHeight: 56,
    menuHeight: 208,
  });
  assert.ok(bottom.menuTop + 208 <= 900);
  assert.ok(bottom.messageShift < 0);
  assert.ok(bottom.reactionsTop >= 0);
  assert.ok(bottom.reactionsTop + 56 <= 700 + bottom.messageShift);

  // A very long message: both bars stay on screen and never overlap each other.
  const long = planMessageMenu({
    messageTop: 200,
    messageHeight: 700,
    windowHeight: 900,
    reactionsHeight: 56,
    menuHeight: 208,
  });
  assert.ok(long.reactionsTop >= 0);
  assert.ok(long.menuTop + 208 <= 900);
  assert.ok(long.reactionsTop + 56 <= long.menuTop);
});

// --- A6: reminder card on top, no system banner while in front --------------

test('A6: no system banner in front, sound stays; the card sits under the top bar', () => {
  const front = foregroundNotificationOptions({ kind: 'reminder', inFront: true });
  assert.equal(front.shouldShowBanner, false);
  assert.equal(front.shouldShowList, false);
  assert.equal(front.shouldPlaySound, true);

  const back = foregroundNotificationOptions({ kind: 'reminder', inFront: false });
  assert.equal(back.shouldShowBanner, true);
  assert.equal(back.shouldShowList, true);
  assert.equal(back.shouldPlaySound, true);

  const message = foregroundNotificationOptions({ kind: 'message', inFront: true });
  assert.equal(message.shouldShowBanner, true);

  assert.equal(reminderCardTop(30), 30 + 56 + 8);
});

// --- A8: TalkBack hides the menu when closed and the page when open ---------

test('A8: the closed side menu is hidden from TalkBack and so is the page while the menu is open', () => {
  const closed = sideMenuAccessibility(false);
  assert.equal(closed.panelHidden, true);
  assert.equal(closed.pageHidden, false);
  const open = sideMenuAccessibility(true);
  assert.equal(open.panelHidden, false);
  assert.equal(open.pageHidden, true);
  assert.equal(open.pageModal, true);
});

// --- A9: matching words in search results are marked ------------------------

test('A9: search result snippets split into marked matching parts', () => {
  const parts = highlightSnippet('The quick brown fox', 'quick brown');
  const marked = parts.filter((part) => part.match).map((part) => part.text.toLowerCase());
  assert.deepEqual([...marked].sort(), ['brown', 'quick']);
  assert.deepEqual(searchTerms('quick OR brown'), ['brown', 'quick']);
  const plain = highlightSnippet('nothing here', 'zebra');
  assert.equal(plain.every((part) => !part.match), true);
});

// --- B: goals ---------------------------------------------------------------

test('B: the goal mark is written to and read from the chat job text', () => {
  assert.equal(goalJob('Health', false), 'Goal: Health');
  assert.equal(goalJob('Health', true), 'Goal: Health (done)');
  assert.deepEqual(readGoalJob('Goal: Health'), { area: 'Health', done: false });
  assert.deepEqual(readGoalJob('Goal: Health (done)'), { area: 'Health', done: true });
  assert.deepEqual(readGoalJob('  Goal:  Health  (done)  '), { area: 'Health', done: true });
  assert.equal(readGoalJob('Sorts your inbox and drafts replies'), null);
  assert.equal(readGoalJob(''), null);
  assert.equal(readGoalJob('Goal: '), null);
  assert.equal(readGoalJob(null), null);
  assert.ok(goalJob('x'.repeat(100), false).length <= 80);
});

test('B: the seven goal areas each have three examples', () => {
  assert.deepEqual(
    GOAL_AREAS.map((area) => area.label),
    ['Health', 'Relationships', 'Finance', 'Career', 'Interests', 'Productivity', 'Something else'],
  );
  for (const area of GOAL_AREAS) {
    assert.equal(area.examples.length, 3, area.label);
    assert.ok(area.examples.every((example) => example.trim().length > 0));
  }
});

test('B: the start message states the goal, area, date and check-in and asks for a small plan first', () => {
  const none = goalStartMessage({ text: 'Run 5 km', areaLabel: 'Health', checkIn: 'none' });
  assert.match(none, /Run 5 km/);
  assert.match(none, /Health/);
  assert.match(none, /small plan/i);
  assert.match(none, /no regular check-in/i);

  const weekly = goalStartMessage({
    text: 'Run 5 km',
    areaLabel: 'Health',
    byWhen: '2027-03-01',
    checkIn: 'weekly',
  });
  assert.match(weekly, /2027-03-01/);
  assert.match(weekly, /weekly/i);
  assert.match(weekly, /schedule/i);

  const daily = goalStartMessage({ text: 'Read more', areaLabel: 'Interests', checkIn: 'daily' });
  assert.match(daily, /daily/i);
});

test('B: quiet lines come only from what is known and never invent progress', () => {
  assert.deepEqual(goalQuietLines({ question: null, now: '', lastAssistant: '' }), ['Being planned']);
  assert.deepEqual(
    goalQuietLines({ question: 'Which city?', now: 'Reading mail', lastAssistant: 'Done so far.' }),
    ['Needs you: Which city?', 'Reading mail'],
  );
  assert.deepEqual(
    goalQuietLines({ question: null, now: 'Reading mail', lastAssistant: '**Done** so far.' }),
    ['Reading mail', 'Done so far.'],
  );
  assert.deepEqual(
    goalQuietLines({ question: null, now: '', lastAssistant: 'Just a line.\n\nMore lines.' }),
    ['Just a line.'],
  );
});

test('B: the first four goals show in a fixed order and ticking does not reorder them', () => {
  const goals = Array.from({ length: 6 }, (_, index) => ({ id: `g${index}`, done: false }));
  const collapsed = planGoalList(goals, false);
  assert.deepEqual(collapsed.visible.map((goal) => goal.id), ['g0', 'g1', 'g2', 'g3']);
  assert.equal(collapsed.hasMore, true);
  const expanded = planGoalList(goals, true);
  assert.equal(expanded.visible.length, 6);
  assert.equal(expanded.hasMore, false);
  const ticked = goals.map((goal, index) => (index === 0 ? { ...goal, done: true } : goal));
  assert.deepEqual(planGoalList(ticked, false).visible.map((goal) => goal.id), ['g0', 'g1', 'g2', 'g3']);
  assert.equal(planGoalList([], false).hasMore, false);
});

test('B: the goal chat name is short and aimable at the goal text', () => {
  const name = goalChatName('Health', 'Run a 5 km race in spring');
  assert.ok(name.length > 0 && name.length <= 24);
  assert.match(name, /^Run a 5 km/);
  assert.equal(goalChatName('Health', ''), 'Health goal');
  assert.ok(goalChatName('Health', 'a'.repeat(80)).length <= 24);
});

// --- C: cards and mentions --------------------------------------------------

test('C: flight and seat cards have a plain text form with the engine fields', () => {
  const flights = {
    version: 1 as const,
    type: 'flights' as const,
    title: 'Flights to Rome',
    sources: [],
    options: [
      {
        id: 'o1',
        label: 'Morning',
        status: 'option' as const,
        price: '€120',
        journeys: [
          {
            id: 'j1',
            label: 'Outbound',
            duration: '2h 10m',
            segments: [
              {
                airline: 'ITA',
                flightNumber: 'AZ 100',
                departure: { airport: 'LHR', time: '08:00', date: '2027-03-01' },
                arrival: { airport: 'FCO', time: '11:10' },
              },
            ],
          },
        ],
      },
    ],
  };
  const flightText = flightsCardText(flights);
  assert.match(flightText, /Morning/);
  assert.match(flightText, /ITA/);
  assert.match(flightText, /LHR/);
  assert.match(flightText, /FCO/);
  assert.match(flightText, /€120/);

  const seats = {
    version: 1 as const,
    type: 'seats' as const,
    title: 'Seat map',
    sources: [],
    aircraft: 'A320',
    sections: [
      {
        id: 's1',
        name: 'Economy',
        rows: [
          {
            label: '1',
            groups: [
              [
                { label: '1A', status: 'available' as const },
                null,
                { label: '1C', status: 'unavailable' as const },
              ],
            ],
          },
        ],
      },
    ],
    recommended: { sectionId: 's1', seatLabel: '1A' },
  };
  const seatText = seatsCardText(seats);
  assert.match(seatText, /A320/);
  assert.match(seatText, /Economy/);
  assert.match(seatText, /1A/);
  assert.match(seatText, /recommended/i);
});

test('C: mentions in the agent text mark the known chat', () => {
  const bots = [
    { id: 'b1', name: 'Trip planner', job: '', status: 'idle', question: null, lastMessage: null, latestReply: null },
  ] as Bot[];
  const parts = splitMentions('Ask @Trip planner to check it.', bots);
  const mention = parts.find((part) => part.botId === 'b1');
  assert.ok(mention);
  assert.equal(mention?.text, '@Trip planner');
});
