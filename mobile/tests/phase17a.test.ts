import test from 'node:test';
import assert from 'node:assert/strict';

import type { AppState, Bot, Message } from '../src/api/types.ts';
import {
  CHOICE_STATUS_TEXT,
  buildQuestionAnswer,
  isQuestionGoneError,
  questionDismissPath,
  questionState,
  usesInteractionSelect,
} from '../src/lib/interactions.ts';
import {
  SEARCH_EMPTY_TEXT,
  SEARCH_PLACEHOLDER,
  makeSnippet,
  searchEverywhere,
  searchTerms,
  splitHighlight,
} from '../src/lib/search.ts';
import {
  REACTIONS,
  isPassCard,
  nextReaction,
  passTargetName,
  reactionName,
} from '../src/lib/message-actions.ts';
import {
  CLEAR_CONTEXT_ACTION,
  CLEAR_CONTEXT_TITLE,
  RESET_CHAT_ACTION,
  RESET_CHAT_TITLE,
  canResetConversation,
  clearContextTurnId,
  isResetNotAllowed,
} from '../src/lib/fresh.ts';
import {
  CARD_KINDS,
  chartTextForm,
  fallbackCardText,
  isKnownCardKind,
} from '../src/lib/cards.ts';
import {
  linkOpenedBody,
  parseMentions,
  splitMentions,
} from '../src/lib/text-extras.ts';
import {
  VERSION_CONFLICT_MESSAGE,
  canSaveEdit,
  deleteFileQuestion,
  filePreviewKind,
  fileVersionLabel,
  parseDelimited,
  previewSupport,
} from '../src/lib/files.ts';

function message(over: Partial<Message>): Message {
  return {
    id: 'm1',
    role: 'assistant',
    text: 'hello',
    turnId: null,
    createdAt: '2026-12-31T10:00:00.000Z',
    attachments: [],
    ...over,
  } as Message;
}

function options() {
  return [
    { id: 'a', label: 'Thursday evening', description: 'After 18:00' },
    { id: 'b', label: 'Friday evening' },
  ];
}

// --- Item 1: answer choices and forms -------------------------------------

test('item 1: question state shows open, sending, answered, answered elsewhere, expired and dismissed', () => {
  const base = message({ answerChoicesPending: true, answerChoices: { multiple: true, options: options() } });
  assert.equal(questionState({ message: base, now: 0 }), 'open');
  assert.equal(questionState({ message: base, decision: { status: 'sending' }, now: 0 }), 'sending');
  assert.equal(questionState({ message: base, decision: { status: 'accepted' }, now: 0 }), 'answered');
  assert.equal(questionState({ message: base, legacyLocked: 'answered', now: 0 }), 'answered');
  assert.equal(questionState({ message: base, dismissed: true, now: 0 }), 'dismissed');
  // Answered elsewhere: server state already carries the answer.
  assert.equal(
    questionState({
      message: message({ answerChoices: { multiple: false, options: options() }, choiceAnswer: { choiceIds: ['a'] } }),
      now: 0,
    }),
    'answered',
  );
  assert.equal(
    questionState({
      message: message({
        answerChoices: { multiple: false, options: options() },
        answerChoicesPending: true,
        interaction: { id: 'i1', status: 'selected', selectedOptionIds: ['a'] },
      }),
      now: 0,
    }),
    'answered_elsewhere',
  );
  assert.equal(
    questionState({
      message: message({
        answerChoices: { multiple: false, options: options() },
        answerChoicesPending: true,
        interaction: { id: 'i1', status: 'expired' },
      }),
      now: 0,
    }),
    'expired',
  );
  // An open interaction whose validUntil has passed is expired without a state refresh.
  assert.equal(
    questionState({
      message: message({
        answerChoices: { multiple: false, options: options() },
        answerChoicesPending: true,
        interaction: { id: 'i1', status: 'open', validUntil: '2026-12-31T09:00:00.000Z' },
      }),
      now: Date.parse('2026-12-31T10:00:00.000Z'),
    }),
    'expired',
  );
  assert.equal(questionState({ message: base, decision: { status: 'failed' }, now: 0 }), 'open');
  assert.ok(CHOICE_STATUS_TEXT.answered.length > 0);
  assert.ok(CHOICE_STATUS_TEXT.answered_elsewhere.length > 0);
  assert.ok(CHOICE_STATUS_TEXT.expired.length > 0);
  assert.ok(CHOICE_STATUS_TEXT.dismissed.length > 0);
});

test('item 1: picking one, several and a typed answer makes the right questionAnswer body', () => {
  const single = buildQuestionAnswer({ options: options(), choiceIds: ['a'] });
  assert.deepEqual(single, {
    answer: { choiceIds: ['a'] },
    text: 'Thursday evening: After 18:00',
  });
  const multi = buildQuestionAnswer({ options: options(), choiceIds: ['b', 'a'] });
  // Option order is kept, not tap order.
  assert.deepEqual(multi?.answer, { choiceIds: ['a', 'b'] });
  assert.equal(multi?.text, 'Thursday evening: After 18:00\nFriday evening');
  const typed = buildQuestionAnswer({ options: options(), choiceIds: [], customText: '  Sunday brunch ' });
  assert.deepEqual(typed, { answer: { custom: true }, text: 'Sunday brunch' });
  const both = buildQuestionAnswer({ options: options(), choiceIds: ['b'], customText: 'or Monday' });
  assert.deepEqual(both, {
    answer: { choiceIds: ['b'], custom: true },
    text: 'Friday evening\nor Monday',
  });
  assert.equal(buildQuestionAnswer({ options: options(), choiceIds: [], customText: '   ' }), null);
});

test('item 1: a plain pick goes to the interaction select call; a typed answer goes to a message; dismiss chooses the path', () => {
  const open = message({
    answerChoicesPending: true,
    answerChoices: { multiple: true, options: options() },
    interaction: { id: 'i1', status: 'open' },
  });
  assert.equal(usesInteractionSelect(open, false), true);
  assert.equal(usesInteractionSelect(open, true), false);
  assert.equal(usesInteractionSelect(message({ answerChoices: { multiple: true, options: options() } }), false), false);
  const noInteraction = message({ answerChoicesPending: true, answerChoices: { multiple: true, options: options() } });
  assert.equal(questionDismissPath(open), '/api/interactions/i1/dismiss');
  assert.equal(questionDismissPath(noInteraction), '/api/messages/m1/dismiss');
  assert.equal(
    questionDismissPath(message({ interaction: { id: 'i1', status: 'open' } })),
    '/api/interactions/i1/dismiss',
  );
  assert.equal(questionDismissPath(message({ interaction: { id: 'i1', status: 'selected' } })), null);
  assert.equal(isQuestionGoneError({ status: 409, code: 'interaction_closed' }), true);
  assert.equal(isQuestionGoneError({ status: 404, code: 'question_not_found' }), true);
  assert.equal(isQuestionGoneError({ status: 500, code: 'boom' }), false);
});

// --- Item 2: search in all chats ------------------------------------------

test('item 2: search marks the matching words and makes a short snippet around the match', () => {
  assert.deepEqual(searchTerms('dinner OR Friday dinner'), ['Friday', 'dinner']);
  const parts = splitHighlight('Book the table for Friday evening', searchTerms('table friday'));
  assert.ok(parts.some((part) => part.match && part.text === 'table'));
  assert.ok(parts.some((part) => part.match && part.text === 'Friday'));
  assert.equal(parts.map((part) => part.text).join(''), 'Book the table for Friday evening');
  const long = `start ${'word '.repeat(60)}Friday dinner with Sam and the others ${'tail '.repeat(80)}`;
  const snippet = makeSnippet(long, 'Friday');
  assert.ok(snippet.includes('Friday'));
  assert.ok(snippet.length <= 230);
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
  assert.equal(makeSnippet('', 'x'), '');
  assert.ok(SEARCH_PLACEHOLDER.length > 0);
  assert.ok(SEARCH_EMPTY_TEXT.length > 0);
});

test('item 2: search runs in the main chat and every chat, merged newest first with chat names', async () => {
  const bots = [
    { id: 'b1', name: 'Trip planner' },
    { id: 'b2', name: 'Garden' },
  ] as unknown as Bot[];
  const calls: Array<{ q: string; botId?: string }> = [];
  const search = async (q: string, botId?: string) => {
    calls.push({ q, ...(botId ? { botId } : {}) });
    if (q !== 'Friday') return [];
    if (!botId) {
      return [
        message({ id: 'main1', text: 'Main Friday', createdAt: '2026-12-31T10:00:00.000Z', snippet: 'Main Friday' }),
      ];
    }
    if (botId === 'b1') {
      return [
        message({ id: 'trip1', text: 'Trip Friday', createdAt: '2026-12-31T11:00:00.000Z', snippet: 'Trip Friday' }),
      ];
    }
    return [];
  };
  const hits = await searchEverywhere(search, 'Friday', bots);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].botId, undefined);
  assert.deepEqual(hits.map((hit) => hit.chatName), ['Trip planner', 'My Agent']);
  assert.deepEqual(hits.map((hit) => hit.message.id), ['trip1', 'main1']);
  assert.deepEqual(hits.map((hit) => hit.chatId), ['b1', null]);
  assert.ok(hits[0].snippet.includes('Friday'));
  assert.deepEqual(await searchEverywhere(search, '   ', bots), []);
});

// --- Item 3: reactions and Send to -----------------------------------------

test('item 3: reactions toggle off when the same emoji is picked again', () => {
  assert.ok(REACTIONS.length >= 6);
  assert.equal(reactionName('👍'), 'thumbs up');
  assert.equal(nextReaction(null, '👍'), '👍');
  assert.equal(nextReaction('👍', '👍'), null);
  assert.equal(nextReaction('👍', '❤️'), '❤️');
  // Variation selector differences are the same reaction.
  assert.equal(nextReaction('❤️', '\u2764'), null);
  assert.equal(reactionName('unknown'), 'unknown');
});

test('item 3: Send to is offered only on a pass card and names the target chat', () => {
  const pass = message({
    presentation: {
      version: 1,
      type: 'pass',
      title: 'For the trip planner',
      sources: [],
      botId: 'b1',
      body: 'Find a hotel near the station.',
    },
  });
  const plain = message({ presentation: { version: 1, type: 'facts', title: 'Facts', sources: [] } });
  assert.equal(isPassCard(pass), true);
  assert.equal(isPassCard(plain), false);
  assert.equal(passTargetName(pass, [{ id: 'b1', name: 'Trip planner' } as unknown as Bot]), 'Trip planner');
  assert.equal(passTargetName(pass, []), 'the chat');
});

// --- Item 4: start fresh ---------------------------------------------------

test('item 4: both questions exist and reset is only offered when the engine allows it', () => {
  assert.ok(CLEAR_CONTEXT_TITLE.length > 0 && CLEAR_CONTEXT_ACTION.length > 0);
  assert.ok(RESET_CHAT_TITLE.length > 0 && RESET_CHAT_ACTION.length > 0);
  const state = {
    threadId: 't1',
    messages: [],
    turns: [
      { id: 'turn-1', status: 'succeeded', source: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
    configuration: { conversationResetEnabled: false },
  } as unknown as AppState;
  assert.equal(clearContextTurnId(state), 'turn-1');
  assert.equal(
    clearContextTurnId({ ...state, chatRecovery: { turnId: 'turn-recover' } } as unknown as AppState),
    'turn-recover',
  );
  assert.equal(canResetConversation(state), false);
  assert.equal(
    canResetConversation({
      ...state,
      configuration: { ...state.configuration, conversationResetEnabled: true },
    } as unknown as AppState),
    true,
  );
  assert.equal(isResetNotAllowed({ status: 404 }), true);
  assert.equal(isResetNotAllowed({ status: 500 }), false);
});

// --- Item 5: cards ---------------------------------------------------------

test('item 5: every engine card kind is known, an unknown kind still has text, and charts have a TalkBack form', () => {
  for (const kind of [
    'facts', 'items', 'compare', 'schedule', 'draft', 'chart', 'booking', 'map',
    'diagram', 'schedule-run', 'apps', 'image', 'pass', 'bug-report', 'flights', 'seats',
  ]) {
    assert.ok((CARD_KINDS as readonly string[]).includes(kind), kind);
    assert.equal(isKnownCardKind(kind), true, kind);
  }
  assert.equal(isKnownCardKind('mystery'), false);
  const unknown = {
    version: 1,
    type: 'mystery',
    title: 'Something new',
    sources: [],
    rows: [{ name: 'Alpha', count: 3 }],
    note: 'More text',
  };
  const text = fallbackCardText(unknown);
  assert.ok(text.includes('Something new'));
  assert.ok(text.includes('Alpha'));
  assert.ok(text.includes('3'));
  assert.ok(text.includes('More text'));
  assert.ok(fallbackCardText({ version: 1, type: 'empty', title: 'Only title', sources: [] }).includes('Only title'));
  const chart = {
    version: 1,
    type: 'chart',
    title: 'Spending',
    sources: [],
    chart: 'bar',
    unit: 'EUR',
    series: [{ id: 's1', label: 'This month', points: [{ label: 'Food', value: 120 }, { label: 'Rent', value: 900 }] }],
  };
  const spoken = chartTextForm(chart as never);
  assert.ok(spoken.includes('Spending'));
  assert.ok(spoken.includes('This month'));
  assert.ok(spoken.includes('Food') && spoken.includes('120') && spoken.includes('EUR'));
  assert.ok(spoken.includes('Rent') && spoken.includes('900'));
});

// --- Item 6: text ----------------------------------------------------------

test('item 6: mentions of chats are found and highlighted only for known chats', () => {
  const bots = [
    { id: 'b1', name: 'Trip planner' },
    { id: 'b2', name: 'Garden' },
  ] as unknown as Bot[];
  const text = 'Ask @Trip planner and @Unknown about @Garden.';
  const mentions = parseMentions(text, bots);
  assert.equal(mentions.length, 2);
  assert.equal(mentions[0].botId, 'b1');
  assert.equal(mentions[0].name, 'Trip planner');
  assert.equal(mentions[1].botId, 'b2');
  const parts = splitMentions(text, bots);
  assert.equal(parts.map((part) => part.text).join(''), text);
  assert.ok(parts.some((part) => part.botId === 'b1'));
  assert.ok(parts.some((part) => part.text === '@Unknown' && !part.botId));
});

test('item 6: link opened body follows the engine shape and refuses too long addresses', () => {
  assert.deepEqual(linkOpenedBody('https://example.com/page', 'text'), {
    url: 'https://example.com/page',
    source: 'text',
  });
  assert.equal(linkOpenedBody('https://example.com/' + 'a'.repeat(2100), 'text'), null);
  assert.equal(linkOpenedBody('', 'text'), null);
});

// --- Item 7: files ---------------------------------------------------------

test('item 7: file kinds, preview support and missing packages are named', () => {
  assert.equal(filePreviewKind('application/pdf', 'report.pdf'), 'pdf');
  assert.equal(filePreviewKind('application/vnd.ms-powerpoint', 'deck.pptx'), 'slides');
  assert.equal(filePreviewKind('text/csv', 'table.csv'), 'table');
  assert.equal(filePreviewKind('application/json', 'data.json'), 'code');
  assert.equal(filePreviewKind('text/plain', 'notes.txt'), 'text');
  assert.equal(filePreviewKind('text/x-python', 'main.py'), 'code');
  assert.equal(filePreviewKind('image/png', 'pic.png'), 'image');
  const pdf = previewSupport('pdf');
  assert.equal(pdf.available, false);
  assert.ok(pdf.missing);
  assert.equal(previewSupport('table').available, true);
  assert.equal(previewSupport('code').available, true);
  assert.equal(previewSupport('slides').available, false);
});

test('item 7: delimited tables are parsed with quotes and a file edit guards against a newer version', () => {
  assert.deepEqual(parseDelimited('name,note\nSam,"hello, world"\nAda,"line ""one"""'), [
    ['name', 'note'],
    ['Sam', 'hello, world'],
    ['Ada', 'line "one"'],
  ]);
  assert.deepEqual(parseDelimited('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
  assert.equal(canSaveEdit({ loadedVersion: 2, latestVersion: 2 }), true);
  assert.equal(canSaveEdit({ loadedVersion: 2, latestVersion: 3 }), false);
  assert.ok(VERSION_CONFLICT_MESSAGE.length > 0);
  assert.ok(fileVersionLabel(1).includes('1'));
  const q = deleteFileQuestion('report.pdf');
  assert.ok(q.title.includes('report.pdf'));
  assert.ok(q.body.length > 0);
  assert.ok(q.cancelLabel.length > 0 && q.deleteLabel.length > 0);
});
