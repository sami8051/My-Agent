import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ALL_CHATS_FILTER,
  MAIN_CHAT_FILTER,
  TASK_KIND_FILTERS,
  addOpenedId,
  applyKindFilter,
  applyTaskFilter,
  badgeCount,
  buildDoneSection,
  buildTaskSections,
  doneTaskRows,
  importantItems,
  removeOpenedId,
  taskDetailActions,
  taskStatusLabel,
  type TaskSection,
} from '../src/lib/tasks.ts';
import type { Bot, Message, Task } from '../src/api/types.ts';
import type { FullReminder } from '../src/lib/reminders-plan.ts';

const NOW = new Date(2026, 11, 31, 12, 0, 0);
const localISO = (day: number, hour: number) => new Date(2026, 11, day, hour, 0, 0).toISOString();
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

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
    createdAt: localISO(31, 8),
    updatedAt: localISO(31, 10),
    closedAt: localISO(31, 10),
    ...partial,
  };
}

const bots = [bot({ id: 'bot-a', name: 'Trip planner' })];

function finishedTasks(): Task[] {
  return [
    task({
      id: 't-opened',
      title: 'Book a table',
      status: 'done',
      botId: 'bot-a',
      finishMessageId: 'f-opened',
      result: 'Booked for 19:30.',
      closedAt: localISO(31, 10),
    }),
    task({
      id: 't-no-finish',
      title: 'Tidy inbox',
      status: 'done',
      botId: null,
      finishMessageId: undefined,
      result: 'Inbox is tidy.',
      closedAt: localISO(31, 9),
    }),
    task({
      id: 't-failed',
      title: 'Send invoice',
      status: 'failed',
      botId: 'bot-a',
      result: '',
      now: 'Retry later.',
      closedAt: localISO(30, 8),
      updatedAt: localISO(30, 8),
    }),
    task({
      id: 't-cancelled',
      title: 'Long report',
      status: 'cancelled',
      botId: 'bot-a',
      cancelReason: 'Stopped by owner.',
      closedAt: localISO(29, 8),
      updatedAt: localISO(29, 8),
    }),
    task({
      id: 't-ready',
      title: 'Unopened work',
      status: 'done',
      botId: 'bot-a',
      finishMessageId: 'f-ready',
      result: 'Ready to read.',
      closedAt: localISO(31, 11),
    }),
    task({
      id: 't-working',
      title: 'Tidy inbox now',
      status: 'working',
      botId: 'bot-a',
      now: 'Reading messages.',
    }),
  ];
}

test('four filters: All, Done, Suggested, Scheduled; applyKindFilter picks each one', () => {
  assert.deepEqual(TASK_KIND_FILTERS.map((filter) => filter.id), ['all', 'done', 'suggested', 'scheduled']);
  assert.deepEqual(TASK_KIND_FILTERS.map((filter) => filter.label), ['All', 'Done', 'Suggested', 'Scheduled']);
  const sections: TaskSection[] = [
    { key: 'important', title: 'Important', items: [] },
    {
      key: 'done',
      title: 'Done today',
      items: [
        {
          kind: 'done-task',
          id: 'done-task-history:t1',
          taskId: 't1',
          chatId: null,
          title: 'Done work',
          line: 'Finished.',
          status: 'done',
          finishMessageId: 'f1',
          at: localISO(31, 10),
        },
      ],
    },
    { key: 'suggested', title: 'Suggested', items: [{ kind: 'suggested', id: 's1', title: 'Plan my week', when: 'Mon' }] },
    { key: 'scheduled', title: 'Scheduled', items: [] },
  ];
  assert.equal(applyKindFilter(sections, 'all').length, 4);
  assert.deepEqual(applyKindFilter(sections, 'done').map((section) => section.key), ['done']);
  assert.deepEqual(applyKindFilter(sections, 'suggested').map((section) => section.key), ['suggested']);
  assert.deepEqual(applyKindFilter(sections, 'scheduled').map((section) => section.key), ['scheduled']);
});

test('finished AI tasks never vanish: done opened, done without finish message, failed and cancelled are done-task rows', () => {
  const tasks = finishedTasks();
  const rows = doneTaskRows({ tasks, bots, openedIds: ['f-opened'] });
  const ids = rows.map((row) => row.id);
  assert.ok(ids.includes('done-task-history:t-opened'));
  assert.ok(ids.includes('done-task-history:t-no-finish'));
  assert.ok(ids.includes('done-task-history:t-failed'));
  assert.ok(ids.includes('done-task-history:t-cancelled'));
  // Ready work not opened stays in Important, never in done rows; working stays working.
  assert.ok(!ids.includes('done-task-history:t-ready'));
  assert.ok(!ids.includes('done-task-history:t-working'));

  const opened = rows.find((row) => row.taskId === 't-opened')!;
  assert.equal(opened.kind, 'done-task');
  assert.equal(opened.id, 'done-task-history:t-opened');
  assert.equal(opened.chatId, 'bot-a');
  assert.equal(opened.title, 'Trip planner');
  assert.equal(opened.line, 'Booked for 19:30.');
  assert.equal(opened.status, 'done');
  assert.equal(opened.finishMessageId, 'f-opened');
  assert.equal(opened.at, localISO(31, 10));

  const noFinish = rows.find((row) => row.taskId === 't-no-finish')!;
  assert.equal(noFinish.chatId, null);
  assert.equal(noFinish.title, 'Tidy inbox');
  assert.equal(noFinish.finishMessageId, null);

  const failed = rows.find((row) => row.taskId === 't-failed')!;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.line, 'Retry later.');

  const cancelled = rows.find((row) => row.taskId === 't-cancelled')!;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.line, 'Stopped by owner.');

  // Rows are newest first.
  const times = rows.map((row) => Date.parse(row.at ?? ''));
  for (let index = 1; index < times.length; index += 1) {
    assert.ok(times[index - 1]! >= times[index]!);
  }
});

test('Done today keeps owner finished items and closed engine tasks from today, newest first', () => {
  const tasks = finishedTasks();
  const todos: FullReminder[] = [
    { id: 'td-today', text: 'Buy milk', kind: 'todo', state: 'done', doneAt: localISO(31, 11) },
    { id: 'td-old', text: 'Call Sam', kind: 'todo', state: 'done', doneAt: localISO(30, 11) },
  ];
  const sections = buildTaskSections({
    messages: [],
    bots,
    tasks,
    ideas: [],
    todos,
    reminders: [],
    openedIds: ['f-opened'],
    now: NOW,
  });
  const doneToday = sections.find((section) => section.key === 'done');
  assert.ok(doneToday);
  const ids = doneToday!.items.map((item) => item.id);
  assert.deepEqual(ids, ['done:td-today', 'done-task-history:t-opened', 'done-task-history:t-no-finish']);
  // Yesterday's finished work stays out of Done today, and ready unopened work stays in Important.
  assert.ok(!ids.includes('done:td-old'));
  assert.ok(!ids.includes('done-task-history:t-failed'));
  assert.ok(!ids.includes('done-task-history:t-ready'));
  const important = sections.find((section) => section.key === 'important');
  assert.ok(important?.items.some((item) => item.id === 'done-task:t-ready'));
});

test('Done filter shows all finished items across dates; buildDoneSection sorts newest first and can be empty', () => {
  const tasks = finishedTasks();
  const todos: FullReminder[] = [
    { id: 'td-today', text: 'Buy milk', kind: 'todo', state: 'done', doneAt: localISO(31, 11) },
    { id: 'td-old', text: 'Call Sam', kind: 'todo', state: 'done', doneAt: localISO(27, 11) },
    { id: 'td-open', text: 'Open item', kind: 'todo', state: 'open', due: '2026-12-31' },
  ];
  const built = buildDoneSection({
    messages: [],
    bots,
    tasks,
    ideas: [],
    todos,
    reminders: [],
    openedIds: ['f-opened'],
    now: NOW,
  });
  assert.equal(built.length, 1);
  assert.equal(built[0]!.key, 'done');
  assert.equal(built[0]!.title, 'Done');
  const ids = built[0]!.items.map((item) => item.id);
  assert.ok(ids.includes('done:td-today'));
  assert.ok(ids.includes('done:td-old'));
  assert.ok(!ids.includes('done:td-open'));
  assert.ok(ids.includes('done-task-history:t-opened'));
  assert.ok(ids.includes('done-task-history:t-no-finish'));
  assert.ok(ids.includes('done-task-history:t-failed'));
  assert.ok(ids.includes('done-task-history:t-cancelled'));
  assert.ok(!ids.includes('done-task-history:t-ready'));
  // Newest first across owner and engine items.
  const times = built[0]!.items.map((item) => Date.parse(item.at ?? ''));
  for (let index = 1; index < times.length; index += 1) {
    assert.ok(times[index - 1]! >= times[index]!);
  }

  const empty = buildDoneSection({
    messages: [],
    bots: [],
    tasks: [],
    ideas: [],
    todos: [{ id: 'td-open', text: 'Open item', kind: 'todo', state: 'open' }],
    reminders: [],
    openedIds: [],
    now: NOW,
  });
  assert.deepEqual(empty, []);
});

test('Done section and done-task rows respect the chat filter and the search query', () => {
  const done = buildDoneSection({
    messages: [],
    bots,
    tasks: finishedTasks(),
    ideas: [],
    todos: [],
    reminders: [],
    openedIds: ['f-opened'],
    now: NOW,
  });
  const trip = applyTaskFilter(done, { chat: 'bot-a', query: '' });
  const tripIds = trip[0]!.items.map((item) => item.id);
  assert.ok(tripIds.includes('done-task-history:t-opened'));
  assert.ok(tripIds.includes('done-task-history:t-failed'));
  assert.ok(!tripIds.includes('done-task-history:t-no-finish'));

  const main = applyTaskFilter(done, { chat: MAIN_CHAT_FILTER, query: '' });
  const mainIds = main[0]!.items.map((item) => item.id);
  assert.ok(mainIds.includes('done-task-history:t-no-finish'));
  assert.ok(!mainIds.includes('done-task-history:t-opened'));

  const allChats = applyTaskFilter(done, { chat: ALL_CHATS_FILTER, query: '' });
  assert.equal(allChats[0]!.items.length, done[0]!.items.length);

  const searched = applyTaskFilter(done, { chat: ALL_CHATS_FILTER, query: 'retry later' });
  assert.deepEqual(searched[0]!.items.map((item) => item.id), ['done-task-history:t-failed']);

  const byTitle = applyTaskFilter(done, { chat: ALL_CHATS_FILTER, query: 'tidy' });
  assert.deepEqual(byTitle[0]!.items.map((item) => item.id), ['done-task-history:t-no-finish']);

  const none = applyTaskFilter(done, { chat: ALL_CHATS_FILTER, query: 'zzz-no-match' });
  assert.deepEqual(none, []);
});

test('markTaskOpened + unmarkTaskOpened round-trip and badge count behavior', () => {
  const tasks = [task({ id: 't-ready', title: 'Finished work', status: 'done', finishMessageId: 'f-ready', result: 'Ready.' })];
  const messages: Message[] = [];
  const base = { messages, bots: [] as Bot[], tasks };
  assert.equal(badgeCount({ ...base, openedIds: [] }), 1);
  assert.equal(importantItems({ ...base, openedIds: [] })[0]?.id, 'done-task:t-ready');

  const opened = addOpenedId([], 'f-ready');
  assert.deepEqual(opened, ['f-ready']);
  assert.equal(badgeCount({ ...base, openedIds: opened }), 0);
  assert.equal(importantItems({ ...base, openedIds: opened }).length, 0);
  // A task seen is now in the done history, never deleted.
  assert.deepEqual(doneTaskRows({ tasks, bots: [], openedIds: opened }).map((row) => row.id), [
    'done-task-history:t-ready',
  ]);

  // Marking the same id again adds nothing; null/undefined are ignored.
  assert.deepEqual(addOpenedId(opened, 'f-ready'), ['f-ready']);
  assert.deepEqual(addOpenedId(opened, null), ['f-ready']);
  assert.deepEqual(addOpenedId(opened, undefined), ['f-ready']);

  // Undo removes the mark: the badge comes back and the task returns to Important.
  const unmarked = removeOpenedId(opened, 'f-ready');
  assert.deepEqual(unmarked, []);
  assert.equal(badgeCount({ ...base, openedIds: unmarked }), 1);
  assert.equal(doneTaskRows({ tasks, bots: [], openedIds: unmarked }).length, 0);
  assert.deepEqual(removeOpenedId([], 'f-ready'), []);
  assert.deepEqual(removeOpenedId(opened, null), ['f-ready']);

  // The list keeps at most 500 entries, newest last.
  const many = Array.from({ length: 500 }, (_, index) => `id-${index}`);
  const added = addOpenedId(many, 'id-new');
  assert.equal(added.length, 500);
  assert.equal(added[0], 'id-1');
  assert.equal(added[499], 'id-new');

  // tasks-store uses the same pure rules and persists and notifies on both calls.
  const store = read('../src/state/tasks-store.ts');
  assert.ok(store.includes('export function markTaskOpened'));
  assert.ok(store.includes('export function unmarkTaskOpened'));
  const unmark = store.slice(store.indexOf('export function unmarkTaskOpened'));
  assert.ok(unmark.includes('removeOpenedId(opened, messageId)'));
  assert.ok(unmark.includes('emit();'));
  assert.ok(unmark.includes('void persist(opened);'));
  const mark = store.slice(store.indexOf('export function markTaskOpened'), store.indexOf('export function unmarkTaskOpened'));
  assert.ok(mark.includes('addOpenedId(opened, messageId)'));
  assert.ok(mark.includes('emit();'));
  assert.ok(mark.includes('void persist(opened);'));
});

test('task detail helper lists explicit actions per row state; status pill labels', () => {
  assert.deepEqual(taskDetailActions({ state: 'needs' }), ['open-chat']);
  assert.deepEqual(taskDetailActions({ state: 'needs', canStop: true }), ['open-chat', 'stop']);
  assert.deepEqual(taskDetailActions({ state: 'ready', hasMessageId: true }), ['open-chat', 'mark-seen']);
  assert.deepEqual(taskDetailActions({ state: 'ready', hasMessageId: false }), ['open-chat']);
  assert.deepEqual(taskDetailActions({ state: 'working' }), ['open-chat']);
  assert.deepEqual(taskDetailActions({ state: 'working', canStop: true }), ['open-chat', 'stop']);
  assert.deepEqual(taskDetailActions({ state: 'done-task', hasFinishMessageId: true, isOpened: true }), [
    'open-chat',
    'keep-important',
  ]);
  assert.deepEqual(taskDetailActions({ state: 'done-task', hasFinishMessageId: true, isOpened: false }), ['open-chat']);
  assert.deepEqual(taskDetailActions({ state: 'done-task' }), ['open-chat']);

  assert.equal(taskStatusLabel('needs'), 'Needs you');
  assert.equal(taskStatusLabel('needs_you'), 'Needs you');
  assert.equal(taskStatusLabel('ready'), 'Ready');
  assert.equal(taskStatusLabel('working'), 'Working');
  assert.equal(taskStatusLabel('queued'), 'Working');
  assert.equal(taskStatusLabel('waiting'), 'Working');
  assert.equal(taskStatusLabel('done'), 'Done');
  assert.equal(taskStatusLabel('failed'), 'Failed');
  assert.equal(taskStatusLabel('cancelled'), 'Stopped');
});

test('todo screen source: no blind swipe, confirmed delete, detail sheet, reopen action, explicit suggestion start', () => {
  const todo = read('../src/app/(tabs)/todo.tsx');

  // 1. No blind swipe-to-finish gesture on any row.
  assert.ok(!todo.includes('PanResponder'));
  assert.ok(!todo.includes('onPanResponderRelease'));

  // 2. Delete asks for confirmation before calling the API.
  assert.ok(todo.includes("Alert.alert('Delete this task?'"));
  assert.ok(todo.includes('confirmDeleteEdit'));

  // 3. Tapping any AI task row opens the Task details sheet; it never navigates directly.
  assert.ok(todo.includes("openTaskDetail({ kind: 'important', row })"));
  assert.ok(todo.includes("openTaskDetail({ kind: 'working', row })"));
  assert.ok(todo.includes("openTaskDetail({ kind: 'done-task', row })"));
  assert.ok(todo.includes('title="Task details"'));
  assert.ok(todo.includes('taskDetailActions('));
  assert.ok(todo.includes('api.getTask('));
  assert.ok(todo.includes('api.stopTask('));
  assert.ok(todo.includes('label="Mark as seen"'));
  assert.ok(todo.includes('unmarkTaskOpened('));
  assert.ok(todo.includes('label="Keep in Important"'));
  assert.ok(todo.includes('Review in chat'));
  assert.ok(todo.includes('Answer in chat'));
  assert.ok(todo.includes('api.stopTask(taskId)'));
  assert.ok(!todo.includes('<ImportantRowView row={row} onOpen={() => void openTaskTarget'));
  assert.ok(!todo.includes('WorkingRowView row={row} onOpen={() => void openTaskTarget'));

  // 4. Checking off an item shows Done today at once, and the done circle reopens it.
  assert.ok(todo.includes('setFolded((current) => ({ ...current, done: false }))'));
  assert.ok(todo.includes('accessibilityLabel={`Reopen ${reminder.text}`}'));
  assert.ok(todo.includes('label="Reopen"'));
  assert.ok(todo.includes('label="Mark done"'));
  assert.ok(todo.includes('api.doneMyAppsTodo(reminder.id, meta, true)'));
  assert.ok(todo.includes('api.doneMyAppReminder(reminder.id, meta, true)'));

  // 5. Done filter empty state.
  assert.ok(todo.includes('No finished tasks yet'));
  assert.ok(todo.includes('Completed to-dos and finished work from My Agent stay here.'));

  // 6. A Sheet never contains KeyboardAvoider in this screen.
  assert.ok(!todo.includes('KeyboardAvoider'));

  // 7. Suggested row body opens the preview sheet; only the Start button calls onStart.
  const suggested = todo.slice(todo.indexOf('function SuggestedRowView'), todo.indexOf('function ScheduledRowView'));
  assert.ok(suggested.includes('onPress={onPreview}'));
  assert.ok(suggested.includes('onPress={onStart}'));
  const bodyStart = suggested.indexOf('accessibilityHint="Opens the suggestion preview. Hold for Hide."');
  const startButton = suggested.indexOf('accessibilityLabel={`Start ');
  assert.ok(bodyStart > 0);
  assert.ok(startButton > bodyStart);
  const rowBody = suggested.slice(bodyStart, startButton);
  assert.ok(!rowBody.includes('onPress={onStart}'));
  assert.ok(suggested.includes('onStart: () => void;'));
  assert.ok(todo.includes('title="Suggestion"'));
  assert.ok(todo.includes('label="Start"'));
  assert.ok(todo.includes('label="Hide"'));
});
