// Pure rules of the Tasks page (TASK-18A 2): which things belong in each
// section, their order, the count of the bar badge, the chat filter and search.
// No React Native imports, so Node tests can check them.

import type { Bot, Message, Schedule, ScheduleIdea, Task } from '../api/types.ts';
import { joinReminderLists, localDateKey, type FullReminder } from './reminders-plan.ts';

export type ImportantState = 'needs' | 'ready';

export interface TaskTarget {
  /** null is the main chat ("My Agent"); a string is a chat id. */
  chatId: string | null;
  messageId: string | null;
}

export interface ImportantRow {
  kind: 'important';
  id: string;
  state: ImportantState;
  title: string;
  line: string;
  at: string | null;
  target: TaskTarget;
}

export interface WorkingRow {
  kind: 'working';
  id: string;
  chatId: string | null;
  title: string;
  line: string;
  at: string | null;
}

export interface SuggestedRow {
  kind: 'suggested';
  id: string;
  title: string;
  when: string;
  app?: string;
}

export interface TodoRow {
  kind: 'todo';
  id: string;
  reminder: FullReminder;
  late: boolean;
  at: string | null;
}

export interface DoneRow {
  kind: 'done';
  id: string;
  reminder: FullReminder;
  at: string | null;
}

export interface ScheduledRow {
  kind: 'scheduled';
  id: string;
  scheduleId: string;
  title: string;
  nextRun: string | null;
  lastResult: string;
  enabled: boolean;
  revision: number;
  at: string | null;
}

export type TaskRow = ImportantRow | WorkingRow | SuggestedRow | TodoRow | DoneRow | ScheduledRow;

export type TaskSectionKey = 'important' | 'working' | 'suggested' | 'todo' | 'done' | 'scheduled';

export interface TaskSection {
  key: TaskSectionKey;
  title: string;
  items: TaskRow[];
}

export const TASK_SECTION_TITLES: Record<TaskSectionKey, string> = {
  important: 'Important',
  working: 'Working',
  suggested: 'Suggested',
  todo: 'To do',
  done: 'Done today',
  scheduled: 'Scheduled',
};

/** Fixed order of the sections. */
export const TASK_SECTION_ORDER: readonly TaskSectionKey[] = [
  'important',
  'working',
  'suggested',
  'todo',
  'done',
];

export function taskBadgeLabel(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const whole = Math.floor(count);
  return whole > 9 ? '9+' : String(whole);
}

/** TalkBack name of the Tasks entry: "Tasks, 2 need you". */
export function tasksTabAccessibility(count: number): string {
  const whole = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (whole === 0) return 'Tasks';
  return `Tasks, ${whole} need you`;
}

export interface MainWorking {
  working: boolean;
  line?: string | null;
  at?: string | null;
}

export interface TaskSources {
  /** Main chat messages. */
  messages: readonly Message[];
  bots: readonly Bot[];
  tasks: readonly Task[];
  ideas: readonly ScheduleIdea[];
  /** Owner items: the joined /todos and reminders lists. */
  todos: readonly FullReminder[];
  reminders?: readonly FullReminder[];
  /** Message ids the owner already opened. */
  openedIds: readonly string[];
  now: Date;
  mainWorking?: MainWorking;
}

function timeOf(value: string | null | undefined): number {
  if (!value) return -Infinity;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

function chatName(botId: string | null | undefined, bots: readonly Bot[]): string {
  if (!botId) return 'My Agent';
  return bots.find((bot) => bot.id === botId)?.name ?? 'Chat';
}

/** What needs the owner in the main chat: open questions and pending approvals. */
function importantFromMessages(messages: readonly Message[]): ImportantRow[] {
  const rows: ImportantRow[] = [];
  for (const message of messages) {
    if (message.approval && message.approval.state === 'pending') {
      rows.push({
        kind: 'important',
        id: `approval:${message.approval.id}`,
        state: 'needs',
        title: 'My Agent',
        line: message.approval.title || message.text || 'An approval is waiting',
        at: message.createdAt,
        target: { chatId: null, messageId: message.id },
      });
      continue;
    }
    if (message.choiceAnswer) continue;
    const openInteraction = message.interaction?.status === 'open';
    const openChoices = Boolean(message.answerChoices) && (openInteraction || Boolean(message.answerChoicesPending));
    if (openChoices || openInteraction) {
      const line = message.text || message.answerChoices?.options?.[0]?.label || 'A question is waiting';
      rows.push({
        kind: 'important',
        id: `question:${message.id}`,
        state: 'needs',
        title: 'My Agent',
        line,
        at: message.createdAt,
        target: { chatId: null, messageId: message.id },
      });
    }
  }
  return rows;
}

/** Everything that needs the owner: questions, approvals, goals and finished work not opened. */
export function importantItems(input: {
  messages: readonly Message[];
  bots: readonly Bot[];
  tasks: readonly Task[];
  openedIds: readonly string[];
  now?: Date;
}): ImportantRow[] {
  const opened = new Set(input.openedIds);
  const rows: ImportantRow[] = [];
  const seenIds = new Set<string>();
  const add = (row: ImportantRow) => {
    if (seenIds.has(row.id)) return;
    seenIds.add(row.id);
    rows.push(row);
  };

  for (const row of importantFromMessages(input.messages)) add(row);

  const botQuestionChats = new Set<string>();
  for (const bot of input.bots) {
    if (bot.status !== 'needs_you' || !bot.question) continue;
    botQuestionChats.add(bot.id);
    const questionTask = input.tasks.find((task) => task.botId === bot.id && task.questionMessageId);
    add({
      kind: 'important',
      id: `bot-question:${bot.id}`,
      state: 'needs',
      title: bot.name,
      line: bot.question,
      at: bot.lastMessage?.at ?? bot.latestReply?.at ?? null,
      target: { chatId: bot.id, messageId: questionTask?.questionMessageId ?? null },
    });
  }

  for (const task of input.tasks) {
    if (task.status === 'needs_you' && task.question) {
      const botId = task.botId ?? null;
      if (botId && botQuestionChats.has(botId)) continue;
      add({
        kind: 'important',
        id: `task-question:${task.id}`,
        state: 'needs',
        title: botId ? chatName(botId, input.bots) : task.title || 'My Agent',
        line: task.question,
        at: task.updatedAt,
        target: { chatId: botId, messageId: task.questionMessageId ?? null },
      });
    }
    if (task.status === 'done' && task.finishMessageId && !opened.has(task.finishMessageId)) {
      const botId = task.botId ?? null;
      add({
        kind: 'important',
        id: `done-task:${task.id}`,
        state: 'ready',
        title: botId ? chatName(botId, input.bots) : task.title || 'My Agent',
        line: task.result || task.now || task.title,
        at: task.closedAt ?? task.updatedAt,
        target: { chatId: botId, messageId: task.finishMessageId },
      });
    }
  }

  rows.sort((a, b) => {
    if (a.state !== b.state) return a.state === 'needs' ? -1 : 1;
    return timeOf(b.at) - timeOf(a.at);
  });
  return rows;
}

/** The number shown on the Tasks entry of the bar: the Important items. */
export function badgeCount(input: {
  messages: readonly Message[];
  bots: readonly Bot[];
  tasks: readonly Task[];
  openedIds: readonly string[];
}): number {
  return importantItems(input).length;
}

/** Chats and goals in which the agent works now, one row per chat. */
export function workingItems(input: {
  bots: readonly Bot[];
  tasks: readonly Task[];
  mainWorking?: MainWorking;
}): WorkingRow[] {
  const rows: WorkingRow[] = [];
  const seen = new Set<string>();
  for (const bot of input.bots) {
    if (bot.status !== 'working') continue;
    seen.add(bot.id);
    const line =
      bot.lastMessage?.from === 'bot' && bot.lastMessage.text.trim() ? bot.lastMessage.text.trim() : 'Working…';
    rows.push({
      kind: 'working',
      id: `bot-working:${bot.id}`,
      chatId: bot.id,
      title: bot.name,
      line,
      at: bot.lastMessage?.at ?? bot.latestReply?.at ?? null,
    });
  }
  const botById = new Map(input.bots.map((bot) => [bot.id, bot]));
  for (const task of input.tasks) {
    if (task.status !== 'working' && task.status !== 'queued') continue;
    const botId = task.botId ?? null;
    const key = botId ?? 'main';
    if (seen.has(key)) continue;
    if (botId && botById.get(botId)?.status === 'working') continue;
    seen.add(key);
    const line = (task.now || task.title || 'Working…').trim();
    rows.push({
      kind: 'working',
      id: `task-working:${task.id}`,
      chatId: botId,
      title: botId ? chatName(botId, input.bots) : 'My Agent',
      line: line || 'Working…',
      at: task.updatedAt,
    });
  }
  if (input.mainWorking?.working && !seen.has('main')) {
    rows.push({
      kind: 'working',
      id: 'main-working',
      chatId: null,
      title: 'My Agent',
      line: (input.mainWorking.line || 'Working…').trim() || 'Working…',
      at: input.mainWorking.at ?? null,
    });
  }
  return rows;
}

export function suggestionId(idea: ScheduleIdea, index: number): string {
  return `idea:${index}:${idea.title}|${idea.when}`;
}

export function suggestedItems(ideas: readonly ScheduleIdea[]): SuggestedRow[] {
  const rows: SuggestedRow[] = [];
  const seen = new Set<string>();
  ideas.forEach((idea, index) => {
    if (!idea || typeof idea.title !== 'string' || !idea.title.trim() || typeof idea.when !== 'string') return;
    const id = suggestionId(idea, index);
    if (seen.has(id)) return;
    seen.add(id);
    rows.push({
      kind: 'suggested',
      id,
      title: idea.title.trim(),
      when: idea.when.trim(),
      ...(idea.app ? { app: idea.app } : {}),
    });
  });
  return rows;
}

export function hideSuggestion(hidden: readonly string[], id: string): string[] {
  return hidden.includes(id) ? [...hidden] : [...hidden, id];
}

export function unhideSuggestion(hidden: readonly string[], id: string): string[] {
  return hidden.filter((entry) => entry !== id);
}

/** True while the Date, Time, Repeat and Keep reminding row of the add field shows (TASK-18B 8). */
export function addChipsVisible(input: { mode: 'todo' | 'agent'; focused: boolean; text: string }): boolean {
  return input.mode === 'todo' && (input.focused || input.text.trim().length > 0);
}

/** Small Start button of a Suggested row: 36 dp high with a 48 dp touch area (TASK-18B 12). */
export const SUGGESTED_START_HEIGHT = 36;
export const SUGGESTED_START_HIT_SLOP = 6;

/** Delays of the scroll to the new To do row after Done (TASK-18C A3). */
export const TODO_SCROLL_RETRIES_MS = [220, 600, 1000, 1500] as const;

/** Owner items for "To do" and "Done today". */
export function ownerTaskRows(
  todos: readonly FullReminder[],
  reminders: readonly FullReminder[],
  now: Date,
): { todo: TodoRow[]; done: DoneRow[] } {
  const all = joinReminderLists([...todos], [...reminders]);
  const todayKey = localDateKey(now);
  const open: Array<{ row: TodoRow; late: boolean; when: string }> = [];
  const done: Array<{ row: DoneRow; at: number }> = [];
  for (const reminder of all) {
    if ((reminder.state ?? 'open') === 'done') {
      const doneAt = reminder.doneAt ?? '';
      if (!doneAt) continue;
      const doneDay = localDateKey(new Date(doneAt));
      if (doneDay !== todayKey) continue;
      const at = timeOf(doneAt);
      done.push({
        row: {
          kind: 'done',
          id: `done:${reminder.id}`,
          reminder,
          at: Number.isFinite(at) ? doneAt : null,
        },
        at: Number.isFinite(at) ? at : 0,
      });
      continue;
    }
    const kind = reminder.kind ?? 'todo';
    const when = (kind === 'todo' ? reminder.due : reminder.date) ?? '';
    const late = kind === 'todo' && Boolean(when) && when < todayKey;
    open.push({
      row: {
        kind: 'todo',
        id: `todo:${reminder.id}`,
        reminder,
        late,
        at: reminder.due ?? reminder.date ?? reminder.createdAt ?? null,
      },
      late,
      when,
    });
  }
  open.sort((a, b) => Number(b.late) - Number(a.late) || a.when.localeCompare(b.when));
  done.sort((a, b) => b.at - a.at);
  return { todo: open.map((entry) => entry.row), done: done.map((entry) => entry.row) };
}

/** Builds the sections in their fixed order; empty sections are left out. */
export function buildTaskSections(input: TaskSources): TaskSection[] {
  const { todo, done } = ownerTaskRows(input.todos, input.reminders ?? [], input.now);
  const important = importantItems(input);
  const working = workingItems({ bots: input.bots, tasks: input.tasks, mainWorking: input.mainWorking });
  const suggested = suggestedItems(input.ideas);
  const byKey: Record<TaskSectionKey, TaskRow[]> = {
    important,
    working,
    suggested,
    todo,
    done,
    scheduled: [],
  };
  const sections: TaskSection[] = [];
  for (const key of TASK_SECTION_ORDER) {
    const items = byKey[key];
    if (!items.length) continue;
    sections.push({ key, title: TASK_SECTION_TITLES[key], items });
  }
  return sections;
}

export interface TaskFilter {
  /** 'all', 'main' for the main chat, or a chat id. */
  chat: string;
  query: string;
  /** The three filters under the Tasks title (TASK-19B 4). */
  kind?: TaskKindFilter;
}

export type TaskKindFilter = 'all' | 'suggested' | 'scheduled';

export const TASK_KIND_FILTERS: ReadonlyArray<{ id: TaskKindFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'suggested', label: 'Suggested' },
  { id: 'scheduled', label: 'Scheduled' },
];

/** Rows of the Scheduled filter: what, next run and last result of each engine schedule. */
export function scheduledTaskRows(schedules: readonly Schedule[] | null | undefined): ScheduledRow[] {
  return (schedules ?? []).map((schedule) => {
    const last = schedule.lastRun;
    const lastResult = last
      ? `${last.status === 'succeeded' ? 'Done' : last.status === 'failed' ? 'Failed' : last.status === 'cancelled' ? 'Stopped' : 'Running'}${last.error ? `: ${last.error}` : ''}`
      : 'Never ran';
    return {
      kind: 'scheduled',
      id: `scheduled:${schedule.id}`,
      scheduleId: schedule.id,
      title: schedule.title,
      nextRun: schedule.nextRun,
      lastResult,
      enabled: schedule.enabled,
      revision: schedule.revision,
      at: schedule.nextRun ?? last?.createdAt ?? null,
    };
  });
}

/** Section for the Scheduled filter (empty when the engine has no schedules). */
export function buildScheduledSection(schedules: readonly Schedule[] | null | undefined): TaskSection[] {
  const items = scheduledTaskRows(schedules);
  if (!items.length) return [];
  return [{ key: 'scheduled', title: 'Scheduled', items }];
}

export const ALL_CHATS_FILTER = 'all';
export const MAIN_CHAT_FILTER = 'main';

function matchesChat(chatId: string | null, wanted: string): boolean {
  if (wanted === ALL_CHATS_FILTER) return true;
  if (wanted === MAIN_CHAT_FILTER) return chatId === null;
  return chatId === wanted;
}

function matchesQuery(text: string, query: string): boolean {
  if (!query) return true;
  return text.toLowerCase().includes(query);
}

/** Applies the "All chats" filter and the search of the Tasks page. */
export function applyTaskFilter(sections: readonly TaskSection[], filter: TaskFilter): TaskSection[] {
  const query = filter.query.trim().toLowerCase();
  const result: TaskSection[] = [];
  for (const section of sections) {
    const items = section.items.filter((item) => {
      if (item.kind === 'important') {
        if (!matchesChat(item.target.chatId, filter.chat)) return false;
        return matchesQuery(`${item.title} ${item.line}`, query);
      }
      if (item.kind === 'working') {
        if (!matchesChat(item.chatId, filter.chat)) return false;
        return matchesQuery(`${item.title} ${item.line}`, query);
      }
      if (item.kind === 'suggested') {
        // Suggestions are not tied to a chat: they show only for "All chats".
        if (filter.chat !== ALL_CHATS_FILTER) return false;
        return matchesQuery(`${item.title} ${item.when} ${item.app ?? ''}`, query);
      }
      if (item.kind === 'todo' || item.kind === 'done') {
        return matchesQuery(`${item.reminder.text} ${item.reminder.note ?? ''}`, query);
      }
      if (item.kind === 'scheduled') {
        return matchesQuery(`${item.title} ${item.lastResult}`, query);
      }
      return true;
    });
    if (items.length) result.push({ ...section, items });
  }
  return result;
}

/** Applies the All / Suggested / Scheduled filter under the Tasks title. */
export function applyKindFilter(sections: readonly TaskSection[], kind: TaskKindFilter): TaskSection[] {
  if (kind === 'all') return [...sections];
  if (kind === 'suggested') {
    return sections.filter((section) => section.key === 'suggested').map((section) => ({ ...section, items: section.items.slice() }));
  }
  return sections.filter((section) => section.key === 'scheduled').map((section) => ({ ...section, items: section.items.slice() }));
}

/** Removes suggestions hidden on the phone, from all sections. */
export function withoutHiddenSuggestions(sections: readonly TaskSection[], hidden: readonly string[]): TaskSection[] {
  if (!hidden.length) return [...sections];
  return sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => item.kind !== 'suggested' || !hidden.includes(item.id)),
    }))
    .filter((section) => section.items.length > 0);
}

/** Options of the "All chats" filter menu. */
export interface ChatFilterOption {
  id: string;
  label: string;
}

export function chatFilterOptions(bots: readonly Bot[]): ChatFilterOption[] {
  return [
    { id: ALL_CHATS_FILTER, label: 'All chats' },
    { id: MAIN_CHAT_FILTER, label: 'My Agent' },
    ...bots.map((bot) => ({ id: bot.id, label: bot.name })),
  ];
}

export function chatFilterLabel(chat: string, bots: readonly Bot[]): string {
  if (chat === ALL_CHATS_FILTER) return 'All chats';
  if (chat === MAIN_CHAT_FILTER) return 'My Agent';
  return bots.find((bot) => bot.id === chat)?.name ?? 'All chats';
}
