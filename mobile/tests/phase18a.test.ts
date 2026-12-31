import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_CHATS_FILTER,
  MAIN_CHAT_FILTER,
  applyTaskFilter,
  badgeCount,
  buildTaskSections,
  chatFilterLabel,
  chatFilterOptions,
  hideSuggestion,
  importantItems,
  suggestedItems,
  taskBadgeLabel,
  tasksTabAccessibility,
  unhideSuggestion,
  type TaskSection,
} from '../src/lib/tasks.ts';
import {
  changedToday,
  isNewEntry,
  libraryTime,
  previewKind,
  previewLines,
  splitPinned,
  togglePin,
} from '../src/lib/library.ts';
import type { ArtifactEntry, Bot, Message, ScheduleIdea, Task } from '../src/api/types.ts';
import type { FullReminder } from '../src/lib/reminders-plan.ts';

const NOW = new Date(2026, 11, 31, 12, 0, 0);

function bot(partial: Partial<Bot> & { id: string; name: string }): Bot {
  return {
    job: '',
    status: 'idle',
    question: null,
    lastMessage: null,
    latestReply: null,
    ...partial,
  };
}

function task(partial: Partial<Task> & { id: string; title: string }): Task {
  return {
    doneWhen: '',
    now: '',
    result: '',
    status: 'done',
    question: null,
    waitingFor: [],
    nextCheck: null,
    createdAt: '2026-12-31T09:00:00Z',
    updatedAt: '2026-12-31T10:00:00Z',
    closedAt: '2026-12-31T10:00:00Z',
    ...partial,
  };
}

function mainMessage(partial: Partial<Message> & { id: string }): Message {
  return {
    role: 'assistant',
    text: '',
    turnId: null,
    createdAt: '2026-12-31T09:00:00Z',
    attachments: [],
    ...partial,
  };
}

function messages(): Message[] {
  return [
    mainMessage({
      id: 'm-approval',
      text: 'I prepared a reply to Dana.',
      approval: { id: 'ap-1', state: 'pending', title: 'Send the reply to Dana', app: 'Gmail', slug: 'gmail' },
    }),
    mainMessage({
      id: 'm-question',
      text: 'When should I book the table?',
      answerChoices: { multiple: false, options: [{ id: 'o1', label: 'Friday' }] },
      answerChoicesPending: true,
      interaction: { id: 'in-1', status: 'open' },
    }),
    mainMessage({ id: 'm-answered', text: 'Answered', choiceAnswer: { choiceIds: ['o1'] } }),
  ];
}

test('badge: count with label, 9+, none at 0, TalkBack text', () => {
  assert.equal(taskBadgeLabel(0), null);
  assert.equal(taskBadgeLabel(-2), null);
  assert.equal(taskBadgeLabel(2), '2');
  assert.equal(taskBadgeLabel(9), '9');
  assert.equal(taskBadgeLabel(10), '9+');
  assert.equal(taskBadgeLabel(42), '9+');
  assert.equal(tasksTabAccessibility(0), 'Tasks');
  assert.equal(tasksTabAccessibility(2), 'Tasks, 2 need you');
});

test('Important: open questions, pending approvals, goal needing owner and finished work not opened', () => {
  const bots = [
    bot({ id: 'bot-goal', name: 'Run a 5 km race', job: 'Goal: Health', status: 'needs_you', question: 'Which day works?' }),
    bot({ id: 'bot-idle', name: 'Idle chat' }),
  ];
  const tasks = [
    task({ id: 't-done-new', title: 'Book a table', botId: 'bot-idle', status: 'done', finishMessageId: 'finish-1', result: 'Booked for 19:30.' }),
    task({ id: 't-done-opened', title: 'Old work', status: 'done', finishMessageId: 'finish-2', result: 'Done before.' }),
    task({ id: 't-question', title: 'Question', botId: 'bot-goal', status: 'needs_you', question: 'Which day works?', questionMessageId: 'q-msg' }),
    task({ id: 't-working', title: 'Tidy inbox', status: 'working', now: 'Reading unread messages.' }),
  ];
  const openedIds = ['finish-2'];
  const items = importantItems({ messages: messages(), bots, tasks, openedIds, now: NOW });
  // The two main chat items, the goal question (once) and the unopened finished work.
  assert.equal(items.length, 4);
  assert.ok(items.every((item) => item.state === 'needs' || item.state === 'ready'));
  const ids = items.map((item) => item.id);
  assert.ok(ids.includes('approval:ap-1'));
  assert.ok(ids.includes('question:m-question'));
  assert.ok(ids.includes('bot-question:bot-goal'));
  assert.ok(ids.includes('done-task:t-done-new'));
  assert.ok(!ids.includes('done-task:t-done-opened'));
  const goal = items.find((item) => item.id === 'bot-question:bot-goal');
  assert.equal(goal?.target.chatId, 'bot-goal');
  assert.equal(goal?.target.messageId, 'q-msg');
  const done = items.find((item) => item.id === 'done-task:t-done-new');
  assert.equal(done?.state, 'ready');
  assert.equal(done?.line, 'Booked for 19:30.');
  assert.equal(done?.target.messageId, 'finish-1');
  // Needs you rows come before Ready rows.
  const firstReady = items.findIndex((item) => item.state === 'ready');
  assert.ok(items.slice(firstReady).every((item) => item.state === 'ready'));
  // The badge is the number of Important items.
  assert.equal(badgeCount({ messages: messages(), bots, tasks, openedIds }), 4);
});

test('sections and their order; empty sections are left out', () => {
  const bots = [bot({ id: 'bot-work', name: 'Photo helper', status: 'working', lastMessage: { from: 'bot', text: 'Sorting pictures now.', at: '2026-12-31T11:50:00Z' } })];
  const tasks = [
    task({
      id: 't1',
      title: 'Book a table',
      status: 'done',
      finishMessageId: 'f1',
      result: 'Booked.',
      closedAt: new Date(2026, 11, 31, 10, 0, 0).toISOString(),
    }),
  ];
  const ideas: ScheduleIdea[] = [{ title: 'Plan my week', when: 'Every Monday at 8:00', app: 'Google Calendar' }];
  const todos: FullReminder[] = [
    { id: 'td-open', text: 'Buy milk', kind: 'todo', state: 'open', due: '2026-12-31' },
    { id: 'td-done', text: 'Call Sam', kind: 'todo', state: 'done', doneAt: '2026-12-31T10:30:00Z' },
    { id: 'td-old', text: 'Old item', kind: 'todo', state: 'done', doneAt: '2026-12-30T10:30:00Z' },
  ];
  const sections = buildTaskSections({
    messages: messages(),
    bots,
    tasks,
    ideas,
    todos,
    reminders: [],
    openedIds: ['f1'],
    now: NOW,
  });
  assert.deepEqual(sections.map((section) => section.key), ['important', 'working', 'suggested', 'todo', 'done']);
  assert.deepEqual(sections.map((section) => section.title), ['Important', 'Working', 'Suggested', 'To do', 'Done today']);
  assert.equal(sections[0]?.items.length, 2); // approval + question from the main chat
  assert.equal(sections[1]?.items.length, 1);
  assert.equal(sections[2]?.items.length, 1);
  assert.deepEqual((sections[3]?.items[0] as { reminder: FullReminder }).reminder.id, 'td-open');
  assert.deepEqual((sections[4]?.items[0] as { reminder: FullReminder }).reminder.id, 'td-done');
  // Done today also holds seen/closed engine tasks from today (TASK-19X).
  assert.ok(
    sections[4]?.items.some((item) => item.kind === 'done-task' && item.id === 'done-task-history:t1'),
  );

  // Without ideas there is no Suggested section at all: none is invented.
  const noIdeas = buildTaskSections({
    messages: [],
    bots: [],
    tasks: [],
    ideas: [],
    todos: [],
    reminders: [],
    openedIds: [],
    now: NOW,
  });
  assert.deepEqual(noIdeas, []);
});

test('filter "All chats" and search narrow the sections', () => {
  const bots = [bot({ id: 'bot-a', name: 'Trip planner', status: 'needs_you', question: 'Which city?' }), bot({ id: 'bot-work', name: 'Photo helper', status: 'working' })];
  const ideas: ScheduleIdea[] = [{ title: 'Tidy my inbox', when: 'Every weekday at 17:00' }];
  const todos: FullReminder[] = [{ id: 'td1', text: 'Buy milk', kind: 'todo', state: 'open' }];
  const sections = buildTaskSections({
    messages: messages(),
    bots,
    tasks: [],
    ideas,
    todos,
    reminders: [],
    openedIds: [],
    now: NOW,
  });
  const all = applyTaskFilter(sections, { chat: ALL_CHATS_FILTER, query: '' });
  assert.deepEqual(all.map((s) => s.key), ['important', 'working', 'suggested', 'todo']);

  const trip = applyTaskFilter(sections, { chat: 'bot-a', query: '' });
  assert.deepEqual(trip.map((s) => s.key), ['important', 'todo']);
  const tripImportant = trip.find((s) => s.key === 'important') as TaskSection;
  assert.equal(tripImportant.items.length, 1);
  assert.equal((tripImportant.items[0] as { title: string }).title, 'Trip planner');

  const main = applyTaskFilter(sections, { chat: MAIN_CHAT_FILTER, query: '' });
  assert.deepEqual(main.map((s) => s.key), ['important', 'todo']);
  const mainImportant = main.find((s) => s.key === 'important') as TaskSection;
  assert.equal(mainImportant.items.length, 2);

  const searched = applyTaskFilter(sections, { chat: ALL_CHATS_FILTER, query: 'weekday' });
  assert.deepEqual(searched.map((s) => s.key), ['suggested']);
  const none = applyTaskFilter(sections, { chat: ALL_CHATS_FILTER, query: 'zzz' });
  assert.deepEqual(none, []);

  assert.deepEqual(chatFilterOptions(bots).map((o) => o.label), ['All chats', 'My Agent', 'Trip planner', 'Photo helper']);
  assert.equal(chatFilterLabel('bot-work', bots), 'Photo helper');
  assert.equal(chatFilterLabel(ALL_CHATS_FILTER, bots), 'All chats');
});

test('suggestions: stable ids, hide and undo', () => {
  const ideas: ScheduleIdea[] = [
    { title: 'Plan my week', when: 'Every Monday at 8:00' },
    { title: 'Tidy my inbox', when: 'Every weekday at 17:00' },
  ];
  const rows = suggestedItems(ideas);
  assert.equal(rows.length, 2);
  const hidden = hideSuggestion([], rows[0]!.id);
  assert.deepEqual(hidden, [rows[0]!.id]);
  assert.deepEqual(unhideSuggestion(hidden, rows[0]!.id), []);
  // Hiding the same one twice keeps one entry.
  assert.equal(hideSuggestion(hidden, rows[0]!.id).length, 1);
});

test('library: Changed today, New until opened, previews', () => {
  const entry = (id: string, createdAt: string, mime = 'text/plain', name = 'file.txt'): ArtifactEntry => ({
    id,
    title: id,
    type: 'docs',
    version: 1,
    createdAt,
    artifact: { id: `a-${id}`, name, mimeType: mime, size: 10, url: `/api/artifacts/${id}/content` },
  });
  const entries = [
    entry('today-new', '2026-12-31T10:00:00Z', 'image/png', 'pic.png'),
    entry('today-old', '2026-12-31T08:00:00Z'),
    entry('yesterday', '2026-12-30T08:00:00Z'),
  ];
  // Local-time dates: compare with the local day of the entry's own time.
  const localNow = new Date(2026, 11, 31, 12, 0, 0);
  const localToday = (hour: number) => new Date(2026, 11, 31, hour, 0, 0).toISOString();
  const localYesterday = new Date(2026, 11, 30, 8, 0, 0).toISOString();
  const list = [
    entry('latest', localToday(11), 'image/png', 'pic.png'),
    entry('early', localToday(9)),
    entry('old', localYesterday),
  ];
  const changed = changedToday(list, localNow);
  assert.deepEqual(changed.map((item) => item.id), ['latest', 'early']);
  assert.equal(changed.length, 2);
  assert.equal(isNewEntry(changed[0]!, []), true);
  assert.equal(isNewEntry(changed[0]!, ['latest']), false);
  assert.equal(previewKind(changed[0]!), 'image');
  assert.equal(previewKind(changed[1]!), 'doc');
  assert.deepEqual(previewLines('# Title\n\nFirst line\nSecond\nThird\nFourth', 3), ['Title', 'First line', 'Second']);
  assert.equal(libraryTime(new Date().toISOString(), Date.now()), 'Just now');
  assert.equal(entries.length, 3);
});

test('library: pins are kept in order, toggle on and off', () => {
  const entry = (id: string, createdAt: string): ArtifactEntry => ({
    id,
    title: id,
    type: 'files',
    version: 1,
    createdAt,
    artifact: { id: `a-${id}`, name: `${id}.bin`, mimeType: 'application/octet-stream', size: 1, url: `/api/artifacts/${id}/content` },
  });
  const list = [entry('a', '2026-12-31T10:00:00Z'), entry('b', '2026-12-31T09:00:00Z'), entry('c', '2026-12-31T08:00:00Z')];
  const pinned = togglePin(togglePin([], 'c'), 'a');
  assert.deepEqual(pinned, ['c', 'a']);
  const split = splitPinned(list, pinned);
  assert.deepEqual(split.pinned.map((item) => item.id), ['c', 'a']);
  assert.deepEqual(split.rest.map((item) => item.id), ['b']);
  assert.deepEqual(togglePin(pinned, 'c'), ['a']);
  // Pins for entries that are gone are ignored.
  assert.deepEqual(splitPinned(list, ['zzz']).pinned, []);
});
