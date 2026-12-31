import test from 'node:test';
import assert from 'node:assert/strict';

import { planMessageMenu, softCutOpacities } from '../src/lib/message-menu.ts';
import { goalQuietLines, UNDO_BAR_MS, undoBarTimeout } from '../src/lib/goals.ts';

// --- 1: long press menu layout ----------------------------------------------

function assertOnScreenAndSeparate(plan: ReturnType<typeof planMessageMenu>, input: {
  reactionsHeight: number;
  menuHeight: number;
  windowHeight: number;
  keyboardHeight?: number;
  margin: number;
}) {
  const minTop = input.margin;
  const maxBottom = input.windowHeight - (input.keyboardHeight ?? 0) - input.margin;
  assert.ok(plan.reactionsTop >= minTop, 'reactions start on screen');
  assert.ok(plan.menuTop >= plan.reactionsTop + input.reactionsHeight, 'menu below reactions');
  assert.ok(plan.menuTop + input.menuHeight <= maxBottom, 'menu ends on screen');
  assert.ok(plan.visibleHeight >= 0);
  assert.ok(plan.menuWidth >= 220 || plan.menuWidth <= 220, 'width is a real number');
}

test('17E 1: the message "I updated the week planner" (720 to 995 dp of 1200) keeps reactions above and menu below', () => {
  const input = {
    messageTop: 720,
    messageHeight: 275,
    windowHeight: 1200,
    reactionsHeight: 56,
    menuHeight: 200,
    margin: 12,
  };
  const plan = planMessageMenu(input);
  assert.equal(plan.clipped, false);
  assert.equal(plan.visibleHeight, 275);
  assert.ok(plan.reactionsTop + 56 <= 720 + plan.messageShift);
  assert.ok(plan.menuTop >= 720 + plan.messageShift + 275);
  assertOnScreenAndSeparate(plan, input);
});

test('17E 1: the same message in pixels (1440 to 1990 px of 2400) gives the doubled plan', () => {
  const dp = planMessageMenu({
    messageTop: 720,
    messageHeight: 275,
    windowHeight: 1200,
    reactionsHeight: 56,
    menuHeight: 200,
    margin: 12,
  });
  const px = planMessageMenu({
    messageTop: 1440,
    messageHeight: 550,
    windowHeight: 2400,
    reactionsHeight: 112,
    menuHeight: 400,
    gap: 16,
    margin: 24,
  });
  assert.equal(Math.round(px.messageShift), dp.messageShift * 2);
  assert.equal(Math.round(px.reactionsTop), dp.reactionsTop * 2);
  assert.equal(Math.round(px.menuTop), dp.menuTop * 2);
  assert.ok(px.menuTop + 400 <= 2400 - 24);
});

test('17E 1: the first message moves down, the last message moves up; both bars stay on screen', () => {
  const base = { windowHeight: 914, reactionsHeight: 56, menuHeight: 200, margin: 12 };

  const first = planMessageMenu({ ...base, messageTop: 56, messageHeight: 80 });
  assert.ok(first.messageShift > 0);
  assert.ok(first.reactionsTop >= 12);
  assert.ok(first.reactionsTop + 56 <= 56 + first.messageShift);
  assert.ok(first.menuTop >= 56 + first.messageShift + 80);
  assertOnScreenAndSeparate(first, base);

  const last = planMessageMenu({ ...base, messageTop: 800, messageHeight: 90 });
  assert.ok(last.messageShift < 0);
  assert.ok(last.menuTop + 200 <= 914 - 12);
  assert.ok(last.reactionsTop >= 12);
  assert.ok(last.reactionsTop + 56 <= 800 + last.messageShift);
  assertOnScreenAndSeparate(last, base);
});

test('17E 1: a very long message is not moved; its upper part is clipped and both bars are on screen', () => {
  const input = {
    messageTop: 200,
    messageHeight: 700,
    windowHeight: 914,
    reactionsHeight: 56,
    menuHeight: 200,
    margin: 12,
  };
  const plan = planMessageMenu(input);
  assert.equal(plan.clipped, true);
  assert.equal(plan.messageShift, 0);
  assert.ok(plan.visibleHeight > 0 && plan.visibleHeight <= Math.floor((914 - 24) * 0.4));
  assert.ok(plan.visibleHeight < 700);
  assert.ok(plan.reactionsTop + 56 <= input.messageTop);
  assert.ok(plan.menuTop >= input.messageTop + plan.visibleHeight);
  assertOnScreenAndSeparate(plan, input);

  // With the keyboard open both bars stay above the keyboard.
  const withKeyboard = { ...input, windowHeight: 914, keyboardHeight: 350 };
  const kplan = planMessageMenu(withKeyboard);
  assert.equal(kplan.clipped, true);
  assert.equal(kplan.messageShift, 0);
  assert.ok(kplan.visibleHeight > 0);
  assert.ok(kplan.menuTop + 200 <= 914 - 350 - 12, 'menu above the keyboard');
  assert.ok(kplan.reactionsTop >= 12, 'reactions below the top edge');
  assertOnScreenAndSeparate(kplan, withKeyboard);
});

test('17E 1: menu width is real (about 220 dp) and the owner message aligns the menu to the right side', () => {
  const common = {
    messageTop: 500,
    messageHeight: 48,
    windowHeight: 914,
    reactionsHeight: 56,
    menuHeight: 200,
    margin: 12,
  };

  const agent = planMessageMenu({ ...common, windowWidth: 411, align: 'left' });
  assert.ok(agent.menuWidth >= 220 && agent.menuWidth <= 280);
  assert.equal(agent.menuLeft, 12);

  const owner = planMessageMenu({ ...common, windowWidth: 411, align: 'right' });
  assert.equal(owner.menuWidth, agent.menuWidth);
  assert.equal(owner.menuLeft + owner.menuWidth, 411 - 12);
  assert.ok(owner.menuLeft > agent.menuLeft);

  // Narrow screen still keeps the 220 dp minimum when it fits.
  const narrow = planMessageMenu({ ...common, windowWidth: 320, windowHeight: 914 });
  assert.ok(narrow.menuWidth >= 220);
  assert.ok(narrow.menuLeft + narrow.menuWidth <= 320);
});

test('17E 1: the soft cut strips fade from clear to the page colour', () => {
  const steps = softCutOpacities();
  assert.equal(steps.length, 8);
  assert.ok(steps[0] > 0 && steps[0] < 1);
  assert.equal(steps[steps.length - 1], 1);
  for (let i = 1; i < steps.length; i++) assert.ok((steps[i] ?? 0) > (steps[i - 1] ?? 0));
});

// --- 2: Goals quiet lines are never said twice -------------------------------

test('17E 2: a line that is the same as, or part of, an earlier line is never shown again', () => {
  // The mock server's "Comparing last month's spending." in both now and the last message.
  assert.deepEqual(
    goalQuietLines({
      question: null,
      now: 'Comparing last month’s spending.',
      lastAssistant: 'Comparing last month’s spending.',
    }),
    ['Comparing last month’s spending.'],
  );

  // "Needs you: Which evening works for our call?" followed by the same question.
  assert.deepEqual(
    goalQuietLines({
      question: 'Which evening works for our call?',
      now: '',
      lastAssistant: 'Which evening works for our call?',
    }),
    ['Needs you: Which evening works for our call?'],
  );

  // The last message only repeats the question with more words.
  assert.deepEqual(
    goalQuietLines({
      question: 'Which evening works for our call?',
      now: '',
      lastAssistant: 'Which evening works for our call? Tuesday or Friday both work for me.',
    }),
    ['Needs you: Which evening works for our call?'],
  );

  // The earlier line is part of the next one ("Needs you: " prefix and Markdown).
  assert.deepEqual(
    goalQuietLines({
      question: null,
      now: 'Reading mail',
      lastAssistant: '**Reading mail** now, one moment.',
    }),
    ['Reading mail'],
  );

  // Two different lines still show.
  assert.deepEqual(
    goalQuietLines({
      question: 'Which evening works for our call?',
      now: '',
      lastAssistant: 'I checked your calendar for next week.',
    }),
    ['Needs you: Which evening works for our call?', 'I checked your calendar for next week.'],
  );
});

// --- 5: Undo bar time --------------------------------------------------------

test('17E 5: the Goals Undo bar stays 7 s, and longer when the system recommends more', () => {
  assert.equal(UNDO_BAR_MS, 7000);
  assert.equal(undoBarTimeout(), 7000);
  assert.equal(undoBarTimeout(null), 7000);
  assert.equal(undoBarTimeout(4000), 7000);
  assert.equal(undoBarTimeout(15000), 15000);
  assert.equal(undoBarTimeout(Number.NaN), 7000);
});
