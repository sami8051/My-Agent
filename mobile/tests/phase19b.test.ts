import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

import type { Message, MessageApproval, Preferences, Schedule, ScheduleIdea } from '../src/api/types.ts';
import {
  BRIEF_DAY_GROUPS,
  MORNING_BRIEF_COST_LINE,
  MORNING_BRIEF_CRON,
  briefDateLabel,
  briefDayGroupId,
  briefTickKey,
  buildBriefCron,
  createMorningBriefBody,
  findMorningBriefSchedule,
  isMorningBriefMessage,
  parseBriefCron,
  parseBriefPoints,
  toggleBriefTick,
  updateMorningBriefBody,
} from '../src/lib/morning-brief.ts';
import {
  APPROVAL_FOLD_LINES,
  approvalAction,
  approvalChangeQuote,
  approvalKind,
  approvalOutcomeLine,
  approvalPreview,
  approvalQuietLine,
  foldText,
} from '../src/lib/approval-card.ts';
import {
  BACKGROUND_KEEPS_TEXT,
  BACKGROUND_PAUSED_LINE,
  BACKGROUND_STOPS_TEXT,
  pauseBackgroundWork,
  readPause,
  resumeBackgroundWork,
  type PauseApi,
  type PauseStore,
} from '../src/lib/background-work.ts';
import {
  SUGGESTION_HELLO,
  SUGGESTION_PROGRESS_LINE,
  SUGGESTION_UNDO_MS,
  getHiddenSuggestionIds,
  getSuggestionVersion,
  hideSuggestionId,
  nextSuggestionCard,
  resetSuggestionHides,
  suggestionLine,
  suggestionStartText,
  subscribeSuggestions,
  unhideSuggestionId,
} from '../src/lib/suggestion-sync.ts';
import {
  TASK_KIND_FILTERS,
  applyKindFilter,
  buildScheduledSection,
  hideSuggestion,
  importantItems,
  scheduledTaskRows,
  suggestedItems,
  unhideSuggestion,
} from '../src/lib/tasks.ts';
import { listLayout, quoteLayout } from '../src/lib/direction.ts';
import { inlineText, parseMarkdown, taskItem } from '../src/lib/markdown.ts';
import { composerPlaceholder, PLACEHOLDER_NAME_MAX } from '../src/lib/chat-avatar.ts';
import { FSI, PDI, ownerName, splitGraphemes } from '../src/lib/bidi.ts';
import { joinSpeechParts } from '../src/lib/local-speech.ts';
import {
  SPEECH_LINE_HEIGHT,
  SPEECH_MAX_LINES,
  SPEECH_MIN_LINES,
  speechActionRowLabels,
  speechRowLayout,
  speechTextLines,
} from '../src/lib/speech-row.ts';
import {
  bufferEarlyDelta,
  flushEarlyDeltas,
  initialStreamState,
  persistedStreams,
  streamReducer,
} from '../src/lib/streams.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

function schedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: 'schedule-1',
    title: 'Morning brief',
    prompt: 'p',
    kind: 'recurring',
    cron: '0 8 * * *',
    runAt: null,
    timeZone: 'UTC',
    enabled: false,
    revision: 2,
    nextRun: null,
    lastRun: null,
    activeRun: null,
    baselineObservation: null,
    watch: null,
    model: null,
    monthlyUsd: 0,
    runUsd: 0,
    ...overrides,
  } as Schedule;
}

function approval(overrides: Partial<MessageApproval> = {}): MessageApproval {
  return {
    id: 'approval-1',
    state: 'pending',
    title: 'Send the reply to Dana',
    app: 'Gmail',
    slug: 'gmail',
    fields: [
      { label: 'To', value: 'dana@example.com' },
      { label: 'Subject', value: 'Re: Thursday meeting' },
    ],
    body: 'Hi Dana',
    ...overrides,
  };
}

// --- 1. Morning brief -------------------------------------------------------

test('morning brief uses the engine cron and key title, OFF until turned on', () => {
  assert.equal(MORNING_BRIEF_CRON, '0 8 * * *');
  assert.equal(buildBriefCron('08:00', [0, 1, 2, 3, 4, 5, 6]), '0 8 * * *');
  assert.equal(buildBriefCron('07:30', [1, 2, 3, 4, 5]), '30 7 * * 1-5');
  assert.equal(buildBriefCron('18:00', [0, 6]), '0 18 * * 0,6');
  assert.deepEqual(parseBriefCron('30 7 * * 1-5'), { time: '07:30', days: [1, 2, 3, 4, 5], hourCycle: 'server' });
  assert.equal(briefDayGroupId([1, 2, 3, 4, 5]), 'weekdays');
  assert.equal(briefDayGroupId([0, 6]), 'weekends');
  assert.equal(briefDayGroupId([0, 1, 2, 3, 4, 5, 6]), 'every');
  assert.equal(BRIEF_DAY_GROUPS.length, 3);
  const brief = schedule({ enabled: false });
  assert.equal(findMorningBriefSchedule([schedule({ id: 'other', title: 'Other', defaultKey: null }), brief])?.id, brief.id);
  // The engine key wins when present.
  assert.equal(
    findMorningBriefSchedule([schedule({ id: 'plain', title: 'Morning brief' }), schedule({ id: 'keyed', title: 'Different', defaultKey: 'morning-brief' } as Partial<Schedule>)])?.id,
    'keyed',
  );
  const created = createMorningBriefBody({ time: '08:00', days: [0, 1, 2, 3, 4, 5, 6], timeZone: 'Asia/Tehran' });
  assert.equal(created.title, 'Morning brief');
  assert.equal(created.kind, 'recurring');
  assert.equal(created.cron, '0 8 * * *');
  assert.equal(created.defaultKey, undefined); // the engine createSchema does not accept a key
  const updated = updateMorningBriefBody(brief, { enabled: true, time: '09:00', days: [1, 2, 3, 4, 5] });
  assert.equal(updated.enabled, true);
  assert.equal(updated.cron, '0 9 * * 1-5');
  assert.equal(updated.expectedRevision, 2);
  assert.match(MORNING_BRIEF_COST_LINE, /costs what a message costs/);
});

test('brief points keep every sentence, Persian and half spaces, and able-to-wait last', () => {
  assert.equal(parseBriefPoints('Just a normal text answer.').kind, 'text');
  const source =
    'Here is your morning brief.\n\n' +
    '- Dana asked about Friday. Reply by **11:00**.\n' +
    '- پیام پشتیبانی رسید و پاسخ\u200cها را بررسی کنید.\n' +
    '- Your passport renewal is due. This is not urgent and can wait.\n\n' +
    'Everything else is quiet.';
  const parsed = parseBriefPoints(source);
  assert.equal(parsed.kind, 'points');
  if (parsed.kind !== 'points') return;
  // Able to wait goes last and is marked.
  assert.equal(parsed.points[parsed.points.length - 1].canWait, true);
  assert.equal(parsed.points.filter((point) => point.canWait).length, 1);
  assert.equal(parsed.points[0].canWait, false);
  // The wait marker is removed from the shown words.
  assert.ok(!parsed.points[parsed.points.length - 1].title.includes('can wait'));
  // Every sentence of the answer stays in a point.
  for (const sentence of [
    'Here is your morning brief.',
    'Dana asked about Friday.',
    'Reply by 11:00.',
    'پیام پشتیبانی رسید و پاسخ\u200cها را بررسی کنید.',
    'Your passport renewal is due.',
    'Everything else is quiet.',
  ]) {
    assert.ok(
      parsed.points.some((point) => `${point.title} ${point.sub} ${point.raw}`.includes(sentence)),
      `missing sentence: ${sentence}`,
    );
  }
  // Half space U+200C survives.
  assert.ok(parsed.points.some((point) => point.title.includes('پاسخ\u200cها')));
  // Ticks toggle.
  const key = `${'m1'}:${parsed.points[0].title}`;
  assert.deepEqual(toggleBriefTick([], key), [key]);
  assert.deepEqual(toggleBriefTick([key], key), []);
  assert.equal(briefDateLabel('2026-12-31T08:00:00.000Z').length > 0, true);
  const message = { id: 'm', scheduleId: 'schedule-1' } as unknown as Message;
  assert.equal(isMorningBriefMessage(message, [schedule({ id: 'schedule-1' })]), true);
  assert.equal(isMorningBriefMessage(message, [schedule({ id: 'schedule-other' })]), false);
});

// --- 2. Suggestion card -----------------------------------------------------

const ideas: ScheduleIdea[] = [
  { title: 'Plan my week', when: 'Every Monday at 8:00', app: 'Google Calendar' },
  { title: 'Tidy my inbox', when: 'Every weekday at 17:00', app: 'Gmail' },
];

test('at most one suggestion card; never while typing or working; never the same one twice', () => {
  const first = nextSuggestionCard({ ideas, hidden: [], shown: [], typing: false, working: false, mainChat: true });
  assert.equal(first?.title, 'Plan my week');
  assert.equal(nextSuggestionCard({ ideas, hidden: [], shown: [], typing: true, working: false, mainChat: true }), null);
  assert.equal(nextSuggestionCard({ ideas, hidden: [], shown: [], typing: false, working: true, mainChat: true }), null);
  assert.equal(nextSuggestionCard({ ideas, hidden: [], shown: [], typing: false, working: false, mainChat: false }), null);
  const second = nextSuggestionCard({ ideas, hidden: [], shown: [first!.id], typing: false, working: false, mainChat: true });
  assert.equal(second?.title, 'Tidy my inbox');
  assert.equal(nextSuggestionCard({ ideas, hidden: [first!.id, second!.id], shown: [], typing: false, working: false, mainChat: true }), null);
  assert.deepEqual(suggestedItems(ideas).map((row) => row.id).length, 2);
  assert.equal(suggestionStartText(first!), 'Plan my week, Every Monday at 8:00');
  assert.equal(suggestionLine(first!), 'Every Monday at 8:00 · Google Calendar');
  assert.equal(SUGGESTION_HELLO, 'Suggest what you can do here');
  assert.equal(SUGGESTION_UNDO_MS, 6000);
  assert.equal(SUGGESTION_PROGRESS_LINE, 'Started');
});

test('hiding a suggestion is shared (main chat and Tasks) and can be undone', () => {
  resetSuggestionHides();
  let seen = 0;
  const unsubscribe = subscribeSuggestions(() => {
    seen += 1;
  });
  const version = getSuggestionVersion();
  hideSuggestionId('idea-1');
  assert.deepEqual(getHiddenSuggestionIds(), ['idea-1']);
  assert.ok(getSuggestionVersion() > version);
  assert.ok(seen >= 1);
  hideSuggestionId('idea-1');
  assert.deepEqual(getHiddenSuggestionIds(), ['idea-1']);
  unhideSuggestionId('idea-1');
  assert.deepEqual(getHiddenSuggestionIds(), []);
  unsubscribe();
  assert.deepEqual(hideSuggestion([], 'a'), ['a']);
  assert.deepEqual(unhideSuggestion(['a'], 'a'), []);
});

// --- 3. Approval card -------------------------------------------------------

test('approval card names, quiet line and quote', () => {
  const email = approval();
  assert.equal(approvalKind(email), 'email');
  assert.equal(approvalAction(email).label, 'Send');
  assert.equal(approvalAction(email).warning, false);
  assert.equal(approvalQuietLine(email), 'Not sent yet.');
  assert.equal(approvalChangeQuote(email), 'About "Send the reply to Dana": ');
  assert.match(approvalChangeQuote(email), /Send the reply to Dana/);

  const event = approval({
    title: 'Add the dentist visit to your calendar',
    app: 'Google Calendar',
    slug: 'google-calendar',
    fields: [{ label: 'Date', value: '2026-01-08' }],
    body: undefined,
  });
  assert.equal(approvalAction(event).label, 'Add event');
  assert.equal(approvalQuietLine(event), 'Nothing has happened yet.');

  const file = approval({ title: 'Upload the file', app: 'Drive', slug: 'drive', fields: [{ label: 'Name', value: 'a.pdf' }, { label: 'Size', value: '1 MB' }], body: undefined });
  assert.equal(approvalKind(file), 'general');
  assert.equal(approvalAction(file).label, 'Approve');

  const del = approval({ title: 'Delete the old note', app: 'Notes', slug: 'notes', fields: [], body: undefined });
  assert.equal(approvalAction(del).label, 'Delete');
  assert.equal(approvalAction(del).warning, true);

  const pay = approval({ title: 'Pay the invoice', app: 'Bank', slug: 'bank', fields: [{ label: 'Amount', value: '12 USD' }], body: undefined });
  assert.equal(approvalAction(pay).warning, true);

  // The button never says something that the title does not begin with.
  const when = [{ label: 'Time', value: '10:00' }, { label: 'To', value: 'x@example.com' }, { label: 'Subject', value: 's' }];
  for (const title of ['Share the folder', 'Forward the event mail', 'Cancel the meeting', 'Publish the page']) {
    assert.equal(approvalAction(approval({ title, app: 'Google Calendar', slug: 'google-calendar', fields: when })).label, 'Approve', title);
  }
  const late = approvalAction(approval({ title: 'Share, then delete the folder', fields: [] }));
  assert.deepEqual([late.label, late.warning], ['Approve', true]);
  assert.equal(approvalAction(approval({ title: 'Send money to Dana' })).label, 'Approve');
  assert.equal(approvalAction(approval({ title: 'فایل قدیمی را حذف کن', fields: [] })).warning, true);
});

test('approval card shows the item itself, folds long text after 8 lines, never folds recipients or amounts', () => {
  const body = Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`).join('\n');
  const email = approval({ body });
  const preview = approvalPreview(email);
  assert.deepEqual(preview.head, [
    { label: 'To', value: 'dana@example.com' },
    { label: 'Subject', value: 'Re: Thursday meeting' },
  ]);
  assert.equal(preview.body, body);
  const folded = foldText(body);
  assert.equal(APPROVAL_FOLD_LINES, 8);
  assert.equal(folded.canFold, true);
  assert.equal(folded.hidden, 4);
  assert.equal(folded.text.split('\n').length, 8);
  assert.equal(foldText('one\ntwo').canFold, false);
  const pay = approval({ title: 'Pay the invoice', app: 'Bank', slug: 'bank', fields: [{ label: 'Amount', value: '12 USD' }], body });
  const payPreview = approvalPreview(pay);
  assert.deepEqual(payPreview.head, [{ label: 'Amount', value: '12 USD' }]);
  for (const line of preview.head) assert.ok(!preview.body!.includes(line.value));
  // Every field stays visible, whatever its name: a hidden copy must not slip past the owner.
  const fields = ['To', 'Subject', 'Cc', 'Bcc', 'From', 'Account', 'Something new'].map((label) => ({ label, value: `${label} value` }));
  assert.deepEqual(approvalPreview(approval({ body, fields })).head, fields);
  assert.equal(approvalPreview(approval({ body, fields })).body, body);
});

test('approval result line folds to a result with time; failure and uncertain stay open', () => {
  const email = approval();
  assert.equal(approvalOutcomeLine(email, true, new Date(2026, 0, 1, 11, 5)), 'Sent, 11:05');
  assert.equal(approvalOutcomeLine(email, false, new Date(2026, 0, 1, 11, 5)), 'Declined, 11:05');
  const event = approval({ title: 'Add event', app: 'Google Calendar', slug: 'google-calendar', fields: [], body: undefined });
  assert.equal(approvalOutcomeLine(event, true, new Date(2026, 0, 1, 9, 7)), 'Added, 09:07');
  const del = approval({ title: 'Delete file', slug: 'drive', app: 'Drive' });
  assert.equal(approvalOutcomeLine(del, true, new Date(2026, 0, 1, 9, 7)), 'Deleted, 09:07');
  const approvalSource = read('src/components/MessageView.tsx');
  assert.ok(!approvalSource.includes('Both buttons are locked'));
  assert.ok(approvalSource.includes('Show all'));
  assert.ok(approvalSource.includes('approval.bodyCut ?'));
  assert.ok(approvalSource.includes("label=\"Don't\""));
  assert.ok(approvalSource.includes('Change…'));
  assert.ok(approvalSource.includes('Retry'));
});

// --- 4. Tasks ---------------------------------------------------------------

test('tasks have four filters: All, Done, Suggested, Scheduled; schedules show what, next, last result', () => {
  assert.deepEqual(TASK_KIND_FILTERS.map((filter) => filter.label), ['All', 'Done', 'Suggested', 'Scheduled']);
  const sections = [
    { key: 'important' as const, title: 'Important', items: [] as never[] },
    { key: 'done' as const, title: 'Done', items: [{ kind: 'done-task' as const, id: 'done-task-history:t1', taskId: 't1', chatId: null, title: 'Done work', line: 'Finished.', status: 'done' as const, finishMessageId: 'f1', at: '2026-01-01T00:00:00.000Z' }] },
    { key: 'suggested' as const, title: 'Suggested', items: [{ kind: 'suggested' as const, id: 'a', title: 'Plan my week', when: 'Mon' }] },
    { key: 'scheduled' as const, title: 'Scheduled', items: scheduledTaskRows([schedule({ id: 's1', title: 'Morning inbox check', nextRun: '2026-01-01T07:00:00.000Z' })]) },
  ];
  assert.equal(applyKindFilter(sections, 'all').length, 4);
  assert.deepEqual(applyKindFilter(sections, 'done').map((s) => s.key), ['done']);
  assert.deepEqual(applyKindFilter(sections, 'suggested').map((s) => s.key), ['suggested']);
  assert.deepEqual(applyKindFilter(sections, 'scheduled').map((s) => s.key), ['scheduled']);
  const rows = scheduledTaskRows([
    schedule({
      id: 's1',
      title: 'Check inbox',
      nextRun: '2026-01-02T07:00:00.000Z',
      lastRun: { status: 'succeeded', error: null, createdAt: '2026-01-01T07:00:00.000Z' } as Schedule['lastRun'],
    }),
    schedule({ id: 's2', title: 'Never ran', lastRun: null }),
  ]);
  assert.equal(rows[0].title, 'Check inbox');
  assert.equal(rows[0].nextRun, '2026-01-02T07:00:00.000Z');
  assert.equal(rows[0].lastResult, 'Done');
  assert.equal(rows[1].lastResult, 'Never ran');
  assert.equal(buildScheduledSection([]).length, 0);
  assert.equal(buildScheduledSection([schedule()])[0].key, 'scheduled');
  assert.equal(rows[0].enabled, false);
  assert.equal(rows[0].revision, 2);
});

test('tasks that need the owner stand first and have an amber edge in the Tasks page', () => {
  const rows = importantItems({
    messages: [
      {
        id: 'm1',
        role: 'assistant',
        text: 'A question',
        createdAt: '2026-01-01T00:00:00.000Z',
        attachments: [],
        approval: approval({ id: 'a1' }),
      } as Message,
    ],
    bots: [],
    tasks: [
      {
        id: 't1',
        title: 'Done work',
        status: 'done',
        finishMessageId: 'f1',
        updatedAt: '2026-01-01T00:00:00.000Z',
      } as never,
    ],
    openedIds: [],
    now: new Date('2026-01-01T00:00:00.000Z'),
  });
  assert.equal(rows[0].state, 'needs');
  assert.equal(rows[rows.length - 1].state, 'ready');
  const todoSource = read('src/app/(tabs)/todo.tsx');
  assert.ok(todoSource.includes('borderLeftWidth: 3'));
  assert.ok(todoSource.includes('TASK_KIND_FILTERS'));
  assert.ok(todoSource.includes('ScheduledRowView'));
  assert.ok(todoSource.includes('Run now'));
});

// --- 5. Pause background work ----------------------------------------------

test('pause background work brings back only what it switched off, reminders keep ringing', async () => {
  const list = [schedule({ id: 'on', enabled: true }), schedule({ id: 'off', enabled: false })];
  const calls: string[] = [];
  let saved: string | null = null;
  let proactivePaused = true; // the engine's own start value
  const store: PauseStore = { read: async () => saved, write: async (value) => { saved = value; }, remove: async () => { saved = null; } };
  const engine: PauseApi = {
    getPreferences: async () => ({ proactivePaused }),
    patchPreferences: async (patch) => { proactivePaused = patch.proactivePaused; calls.push(`proactive ${!patch.proactivePaused}`); },
    getSchedules: async () => list.map((item) => ({ ...item })),
    updateSchedule: async (id, body) => { list.find((item) => item.id === id)!.enabled = body.enabled; calls.push(`${id} ${body.enabled}`); },
  };
  const states = () => list.map((item) => `${item.id} ${item.enabled}`).join(', ');
  // Never paused by the owner: Resume touches nothing, though the engine says "paused".
  assert.equal(await readPause(store, 'http://pc'), null);
  await resumeBackgroundWork(engine, store, 'http://pc');
  assert.deepEqual(calls, []);
  // Pause and resume bring back exactly what ran; what was off stays off.
  await pauseBackgroundWork(engine, store, 'http://pc');
  assert.equal(states(), 'on false, off false');
  assert.equal(await readPause(store, 'http://other'), null);
  await resumeBackgroundWork(engine, store, 'http://pc');
  assert.equal(states(), 'on true, off false');
  assert.equal(proactivePaused, true);
  assert.equal(saved, null);
  // Proactive work that was on comes back; a schedule that fails can be tried again.
  proactivePaused = false;
  await pauseBackgroundWork(engine, store, 'http://pc');
  assert.equal(proactivePaused, true);
  const broken = { ...engine, updateSchedule: async () => { throw new Error('offline'); } };
  assert.deepEqual((await resumeBackgroundWork(broken, store, 'http://pc')).failed, [list[0].title]);
  assert.equal(proactivePaused, false);
  await resumeBackgroundWork(engine, store, 'http://pc');
  assert.equal(states(), 'on true, off false');
  // The marks of the brief hold no words and go at sign-out, with the pause.
  assert.equal(briefTickKey('m1', 2), 'm1:2');
  assert.ok(read('src/state/AppProvider.tsx').includes('await clearOwnerStorage();'));
  assert.match(BACKGROUND_STOPS_TEXT, /stop/i);
  assert.match(BACKGROUND_KEEPS_TEXT, /Reminders you made keep ringing/);
  assert.equal(BACKGROUND_PAUSED_LINE, 'Background work is paused');
  const settings = read('src/app/settings.tsx');
  assert.ok(settings.includes('It comes to you'));
  assert.ok(settings.includes('Pause background work'));
  assert.ok(settings.includes('Morning brief'));
  // Notifications: one per matter (chat), tap opens the exact message.
  const notifications = read('src/notifications/index.ts');
  assert.ok(notifications.includes('messageNotificationIdentifier'));
  assert.ok(notifications.includes('messageId: announcement.messageId'));
  assert.ok(read('src/app/_layout.tsx').includes('params: { messageId'));
});

// --- 6. Persian -------------------------------------------------------------

test('RTL lists put the marker at the right next to the first word and indent from the right', () => {
  const rtl = listLayout(['پیام اول', 'پیام دوم']);
  assert.equal(rtl.rtl, true);
  assert.equal(rtl.flexDirection, 'row-reverse');
  assert.equal(rtl.bulletSide, 'right');
  assert.equal(rtl.textAlign, 'right');
  assert.equal(rtl.paddingLeft, 0);
  assert.equal(rtl.paddingRight, 16);
  assert.equal(rtl.gap, 8);
  const ltr = listLayout(['First item', 'Second item']);
  assert.equal(ltr.rtl, false);
  assert.equal(ltr.flexDirection, 'row');
  assert.equal(ltr.bulletSide, 'left');
  assert.equal(ltr.paddingLeft, 16);
  assert.equal(ltr.paddingRight, 0);
  // Mixed lists follow their first item.
  assert.equal(listLayout(['Mixed first', 'پیام']).rtl, false);
  assert.equal(listLayout(['پیام', 'Mixed second']).rtl, true);
  const quote = quoteLayout('نقل قول فارسی');
  assert.equal(quote.borderRightWidth, 3);
  assert.equal(quote.borderLeftWidth, 0);
  assert.equal(quote.paddingRight, 12);
  assert.equal(quote.paddingLeft, 0);
  assert.equal(quote.textAlign, 'right');
  const quoteEn = quoteLayout('English quote');
  assert.equal(quoteEn.borderLeftWidth, 3);
  assert.equal(quoteEn.borderRightWidth, 0);
  const markdown = read('src/components/Markdown.tsx');
  assert.ok(markdown.includes('listLayout'));
  assert.ok(markdown.includes('quoteLayout'));
  assert.ok(markdown.includes('taskItem'));
});

test('U+200C survives markdown parse, inline text, plain text and streaming chunks', () => {
  const zwnj = '\u200c';
  const text = `پاسخ${zwnj}ها و یادداشت${zwnj}های من`;
  const blocks = parseMarkdown(text);
  assert.equal(blocks[0].type, 'paragraph');
  if (blocks[0].type !== 'paragraph') return;
  assert.equal(inlineText(blocks[0].lines[0]), text);
  assert.ok(inlineText(blocks[0].lines[0]).includes(zwnj));
  // Task list items keep the half space and read their box.
  const tasks = parseMarkdown(`- [ ] کار${zwnj}ها را انجام بده\n- [x] تمام شد`);
  assert.equal(tasks[0].type, 'list');
  if (tasks[0].type !== 'list') return;
  const first = taskItem(tasks[0].items[0]);
  assert.equal(first?.checked, false);
  assert.ok(inlineText(first!.inlines).includes(zwnj));
  assert.equal(taskItem(tasks[0].items[1])?.checked, true);
  // Streaming chunks: a half space split across chunks is kept in order.
  let state = streamReducer(initialStreamState, { type: 'delta', threadId: 't1', turnId: 'turn-1', botId: null, text: `پاسخ${'‌'}`, streamId: 's1' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn-1', botId: null, text: 'ها', streamId: 's1' });
  assert.equal(state.active.s1.text, `پاسخ${zwnj}ها`);
  // Speech joins keep the half space.
  assert.ok(joinSpeechParts(`پاسخ${zwnj}ها`, 'خوب است').includes(zwnj));
});

test('placeholder ends in a whole letter or an ellipsis', () => {
  const short = composerPlaceholder('نیلوفر');
  assert.equal(short, `Message ${FSI}نیلوفر${PDI}`);
  const body = short.slice('Message '.length);
  const inner = body.slice(FSI.length, body.length - PDI.length);
  assert.ok(splitGraphemes(inner).at(-1) === 'ر');
  const longName = 'نیلوفر'.repeat(12);
  const long = composerPlaceholder(longName);
  const longInner = long.slice('Message '.length + FSI.length, long.length - PDI.length);
  assert.ok(longInner.endsWith('…'));
  assert.ok(splitGraphemes(longInner).length <= PLACEHOLDER_NAME_MAX);
  assert.ok(!/[\u200c\u200d]$/.test(longInner));
  assert.equal(composerPlaceholder(null), 'Message My Agent');
  // A mark stays with its letter when cut.
  const marked = ownerName('می\u200cروم', 2);
  assert.ok(marked.endsWith('…' + PDI));
});

// --- 7. Speech row ----------------------------------------------------------

test('speech row heights for 0, 1, 3, 9 and 10 lines, Persian and English', () => {
  assert.equal(SPEECH_MAX_LINES, 10);
  assert.equal(speechRowLayout({ text: '' }).lines, SPEECH_MIN_LINES);
  assert.equal(speechRowLayout({ text: '' }).height, SPEECH_LINE_HEIGHT);
  const one = 'Hello there';
  const faOne = 'سلام دوست من';
  assert.equal(speechTextLines(one), 1);
  assert.equal(speechTextLines(faOne), 1);
  assert.equal(speechRowLayout({ text: one }).height, SPEECH_LINE_HEIGHT);
  // Three lines in English and Persian at 300 dp.
  const width = 300;
  const enThree = Array.from({ length: 3 }, () => 'word '.repeat(6).trim()).join('\n');
  const faThree = Array.from({ length: 3 }, () => 'کلمه '.repeat(6).trim()).join('\n');
  assert.equal(speechRowLayout({ text: enThree, width }).lines, 3);
  assert.equal(speechRowLayout({ text: faThree, width }).lines, 3);
  assert.equal(speechRowLayout({ text: enThree, width }).height, 3 * SPEECH_LINE_HEIGHT);
  assert.equal(speechRowLayout({ text: faThree, width }).height, 3 * SPEECH_LINE_HEIGHT);
  // Wrapped lines clamp to ten and keep the newest visible (TASK-19 Voice UI).
  const enNine = 'word '.repeat(90);
  const faNine = 'کلمه '.repeat(90);
  assert.ok(speechTextLines(enNine, width) >= 10);
  assert.ok(speechTextLines(faNine, width) >= 10);
  assert.equal(speechRowLayout({ text: enNine, width }).lines, SPEECH_MAX_LINES);
  assert.equal(speechRowLayout({ text: faNine, width }).height, SPEECH_MAX_LINES * SPEECH_LINE_HEIGHT);
  assert.equal(SPEECH_MAX_LINES * SPEECH_LINE_HEIGHT, 250);
  // Holding shows the dot, the hint and Stop; no Cancel or Done.
  const holding = speechActionRowLabels({ phase: 'holding', localSpeechMode: true });
  assert.equal(holding.showLevel, false);
  assert.equal(holding.showStop, true);
  assert.equal(holding.showDone, false);
  assert.equal(holding.showCancel, false);
  assert.equal(holding.showSend, false);
  assert.ok(holding.hint && holding.hint.length > 0);
  const rest = speechActionRowLabels({ phase: 'handsfree', localSpeechMode: true });
  assert.equal(rest.showLevel, true);
  assert.equal(rest.showStop, true);
  assert.equal(rest.showDone, false);
  assert.equal(rest.showCancel, false);
  assert.equal(rest.showSend, true);
  assert.equal(rest.hint, null);
  const composer = read('src/components/Composer.tsx');
  assert.ok(composer.includes('speechRowLayout'));
  assert.ok(composer.includes('speechActionRowLabels'));
});

// --- 8. Layout rules and streaming ----------------------------------------

test('finished picture card has picture first, quiet model/cost line with menu, Sparkles change model', () => {
  const jobCard = read('src/components/JobCard.tsx');
  assert.ok(jobCard.includes('Sparkles'));
  assert.ok(jobCard.includes('Icon: Sparkles'));
  assert.ok(jobCard.includes("job.status !== 'done'"));
  assert.ok(jobCard.includes('jobCostText(job)'));
  assert.ok(!jobCard.includes('Done, but no file came back.'));
  const media = read('src/components/MediaModels.tsx');
  assert.ok(!media.includes('Connect OpenRouter to make pictures and videos'));
  assert.ok(media.includes('Not connected'));
  // The row itself has no Connect button; one button sits below the rows.
  const rowSource = media.slice(media.indexOf('export function MediaModelRow'), media.indexOf('export function MediaModelChooserSheet'));
  assert.ok(!rowSource.includes('ConnectOpenRouterButton'));
  assert.ok(!rowSource.includes('state.connect()'));
  const model = read('src/app/model.tsx');
  assert.ok(model.includes('<ConnectOpenRouterButton'));
  assert.equal((model.match(/<ConnectOpenRouterButton/g) ?? []).length, 1);
  assert.ok(model.includes('scrollToChosenModel'));
  assert.ok(model.includes('chosenCardY'));
  // ChatMedia frames never measure their own wrapper.
  const chatMedia = read('src/components/ChatMedia.tsx');
  const frames = chatMedia.slice(chatMedia.indexOf('function MediaFrame'), chatMedia.indexOf('function MediaFrame') + 4000);
  assert.ok(!frames.includes('onLayout'));
  // Sheets inside the new card use a ScrollView with maxHeight, no KeyboardAvoider/flexible wrapper.
  const brief = read('src/components/BriefCard.tsx');
  assert.ok(brief.includes('maxHeight: 460'));
  assert.ok(!brief.includes('KeyboardAvoider'));
  assert.ok(!brief.includes('<View style={{ flex: 1 }}>'));
});

test('deltas that arrive before the POST answer or a fresh state stay in order', () => {
  // Delta arrives before the thread/turn is known.
  let state = bufferEarlyDelta(initialStreamState, { turnId: 'turn-1', botId: null, text: 'Hel', streamId: 's1' });
  state = bufferEarlyDelta(state, { turnId: 'turn-1', botId: null, text: 'lo!', streamId: 's1' });
  assert.equal(state.pending?.length, 2);
  state = streamReducer(state, { type: 'thread', threadId: 'thread-1' });
  state = flushEarlyDeltas(state);
  assert.equal(state.active.s1?.text, 'Hello!');
  assert.equal(state.pending?.length, 0);
  // Deltas in one batch keep arrival order, including a half space split across chunks.
  const batched = streamReducer(initialStreamState, {
    type: 'deltas',
    items: [
      { threadId: 't1', turnId: 'turn-1', botId: null, text: 'This ', streamId: 's2' },
      { threadId: 't1', turnId: 'turn-1', botId: null, text: 'is ', streamId: 's2' },
      { threadId: 't1', turnId: 'turn-1', botId: null, text: 'a reply', streamId: 's2' },
    ],
  });
  assert.equal(batched.active.s2.text, 'This is a reply');
  // A delta for another turn with the same id is kept in its own stream, not dropped.
  const otherTurn = streamReducer(batched, { type: 'delta', threadId: 't1', turnId: 'turn-2', botId: null, text: 'next', streamId: 's2' });
  assert.equal(otherTurn.active.s2.text, 'This is a reply');
  assert.equal(otherTurn.active['s2#turn-2']?.text, 'next');
  // A fresh state closes streams that are saved, not open ones.
  const fresh = streamReducer(initialStreamState, { type: 'delta', threadId: 't1', turnId: 'turn-3', botId: null, text: 'half', streamId: 's3' });
  const persisted = persistedStreams({
    threadId: 't1',
    messages: [{ streamId: null }],
    turns: [{ id: 'turn-3', status: 'running' }],
  });
  const afterFresh = streamReducer(fresh, persisted);
  assert.equal(afterFresh.active.s3?.text, 'half');
});

test('contracts against reference/nod/contracts.ts and engine morning brief rules', () => {
  const contractsPath = 'reference/nod/contracts.ts';
  if (!existsSync(new URL(contractsPath, root))) return;
  const contracts = read(contractsPath);
  assert.ok(contracts.includes('proactivePaused'));
  assert.ok(contracts.includes('Schedule'));
  assert.ok(contracts.includes('ScheduleRun'));
  const morningPath = '../nod/src/shared/morning-brief.ts';
  if (existsSync(new URL(morningPath, root))) {
    const engine = read(morningPath);
    assert.ok(engine.includes("'0 8 * * *'"));
    assert.ok(engine.includes("scheduleKey: 'morning-brief'") || engine.includes('morning-brief'));
  }
  const schedulesPath = '../nod/src/server/schedules.ts';
  if (existsSync(new URL(schedulesPath, root))) {
    const engine = read(schedulesPath);
    // The engine createSchema does not accept a defaultKey: the app must not send one.
    const createBlock = engine.slice(engine.indexOf('createSchema'), engine.indexOf('updateSchema'));
    assert.ok(!createBlock.includes('defaultKey'));
    assert.ok(!createBlock.includes('default_key'));
  }
});

// --- Mock server data for all of it ----------------------------------------

let server: ChildProcess | null = null;
const port = 4700 + Math.floor(Math.random() * 250);
const base = `http://127.0.0.1:${port}`;
const token = 'mock-token-4311';
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

async function api<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const body = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, body };
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/state`, { headers });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
});

after(() => {
  server?.kill();
});

test('mock server supports preferences, schedules create/patch and morning brief data', async () => {
  const prefs = await api<Preferences>('/api/preferences');
  assert.equal(prefs.status, 200);
  assert.equal(prefs.body.proactivePaused, false);
  const patched = await api<Preferences>('/api/preferences', { method: 'PATCH', body: JSON.stringify({ proactivePaused: true }) });
  assert.equal(patched.body.proactivePaused, true);
  await api('/api/preferences', { method: 'PATCH', body: JSON.stringify({ proactivePaused: false }) });

  const seeded = await api<{ scheduleId: string; messageId: string }>('/mock/morning-brief', { method: 'POST', body: '{}' });
  assert.equal(seeded.status, 200);
  assert.ok(seeded.body.scheduleId);
  const list = await api<Schedule[]>('/api/schedules');
  const brief = findMorningBriefSchedule(list.body);
  assert.ok(brief);
  assert.equal(brief!.enabled, false);
  const enabled = await api<Schedule>(`/api/schedules/${brief!.id}`, {
    method: 'PATCH',
    body: JSON.stringify(updateMorningBriefBody(brief!, { enabled: true, time: '09:30', days: [1, 2, 3, 4, 5] })),
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.enabled, true);
  assert.equal(enabled.body.cron, '30 9 * * 1-5');

  const state = await api<{ messages: Message[] }>('/api/state');
  const briefMessage = state.body.messages.find((message) => message.id === seeded.body.messageId);
  assert.ok(briefMessage);
  assert.equal(isMorningBriefMessage(briefMessage!, list.body), true);
  const parsed = parseBriefPoints(briefMessage!.text);
  assert.equal(parsed.kind, 'points');
  if (parsed.kind === 'points') {
    assert.ok(parsed.points.some((point) => point.title.includes('\u200c')));
    assert.equal(parsed.points.at(-1)?.canWait, true);
  }

  const custom = await api<Schedule>('/api/schedules', {
    method: 'POST',
    body: JSON.stringify(createMorningBriefBody({ time: '07:00', days: [0, 1, 2, 3, 4, 5, 6] })),
  });
  assert.equal(custom.status, 200);
  assert.equal(custom.body.cron, '0 7 * * *');
});

test('mock server has email, event, file and delete approval cards', async () => {
  const seeded = await api<Record<string, string>>('/mock/approvals', { method: 'POST', body: '{}' });
  assert.equal(seeded.status, 200);
  const state = await api<{ messages: Message[] }>('/api/state');
  const byId = new Map(state.body.messages.map((message) => [message.id, message]));
  const email = byId.get(seeded.body.email)?.approval;
  assert.ok(email);
  assert.equal(approvalAction(email!).label, 'Send');
  assert.equal(foldText(email!.body ?? '').hidden, 4);
  const event = byId.get(seeded.body.event)?.approval;
  assert.equal(approvalAction(event!).label, 'Add event');
  const file = byId.get(seeded.body.file)?.approval;
  assert.equal(approvalAction(file!).label, 'Approve');
  const del = byId.get(seeded.body.delete)?.approval;
  assert.equal(approvalAction(del!).label, 'Delete');
  assert.equal(approvalAction(del!).warning, true);
});
