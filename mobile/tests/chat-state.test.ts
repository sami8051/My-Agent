import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activityForChat,
  allMessages,
  botSeenKey,
  chatReducer,
  hasPendingDecision,
  initialChatState,
  isAgentWorking,
  isBotUnread,
  isCurrentChatTarget,
  turnsForChat,
  visibleOutgoing,
  type ChatState,
} from '../src/lib/chat-state.ts';
import { createApprovalOutgoing, createOutgoingText, deliverOutgoing, retryOutgoing } from '../src/lib/outbox.ts';
import type { Activity, AppState, Bot, Message, SubmitMessageResponse, Turn } from '../src/api/types.ts';

function message(id: string, role: 'user' | 'assistant', text: string): Message {
  return { id, role, text, turnId: 'turn1', createdAt: '2026-01-01T00:00:00.000Z', attachments: [] };
}

function appState(overrides: Partial<AppState> = {}): AppState {
  return {
    threadId: 't1',
    messages: [],
    turns: [],
    tasks: [],
    activity: [],
    configuration: {
      provider: 'openrouter',
      model: 'm',
      llmReady: true,
      modelReconnect: false,
      integrationsReady: true,
      conversationResetEnabled: false,
    },
    ...overrides,
  };
}

test('state action stores messages, tasks and llmReady', () => {
  const state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({
      messages: [message('m1', 'user', 'Hi'), message('m2', 'assistant', 'Hello')],
      tasks: [
        {
          id: 'task1',
          title: 'Tidy inbox',
          doneWhen: 'Inbox is empty',
          now: 'Reading mail',
          result: '',
          status: 'working',
          question: null,
          waitingFor: [],
          nextCheck: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          closedAt: null,
        },
      ],
    }),
  });
  assert.equal(state.threadId, 't1');
  assert.equal(state.stateMessages.length, 2);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.llmReady, true);
  assert.equal(isAgentWorking(state), false);
});

test('a running turn means the agent is working', () => {
  const state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({
      turns: [{ id: 'turn1', status: 'running', source: 'user', createdAt: '2026-01-01T00:00:00.000Z' }],
    }),
  });
  assert.equal(isAgentWorking(state), true);
});

test('activity items mean the agent is working and are replaced', () => {
  let state = chatReducer(initialChatState, {
    type: 'activity',
    items: [
      {
        turnId: 'turn1',
        taskId: null,
        title: null,
        step: 'Reading your calendar',
        site: null,
        since: '2026-01-01T00:00:00.000Z',
        doing: 'tool',
        quietSince: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
  assert.equal(isAgentWorking(state), true);
  state = chatReducer(state, { type: 'activity', items: [] });
  assert.equal(isAgentWorking(state), false);
});

test('older pages are prepended once and deduplicated', () => {
  let state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({ messages: [message('m3', 'assistant', 'Three')], hasEarlierMessages: true }),
  });
  state = chatReducer(state, { type: 'older', messages: [message('m1', 'user', 'One'), message('m2', 'assistant', 'Two')], hasMore: false });
  state = chatReducer(state, { type: 'older', messages: [message('m2', 'assistant', 'Two')], hasMore: false });
  assert.deepEqual(allMessages(state).map((m) => m.id), ['m1', 'm2', 'm3']);
  assert.equal(state.hasEarlierState, false);
});

test('optimistic message is shown until the saved message arrives', async () => {
  let state: ChatState = chatReducer(initialChatState, { type: 'state', state: appState() });
  const item = createOutgoingText({ text: 'Hello', threadId: 't1' }, { id: 'id-1' });
  state = chatReducer(state, { type: 'outgoing/add', item });
  assert.equal(visibleOutgoing(state).length, 1);

  const accepted = await deliverOutgoing(item, async () => ({
    ok: true,
    response: { threadId: 't1', turnId: 'turn1', messageId: 'm1' } as SubmitMessageResponse,
  }));
  state = chatReducer(state, { type: 'outgoing/update', item: accepted });
  assert.deepEqual(state.workingTurnIds, ['turn1']);
  assert.equal(isAgentWorking(state), true);
  // Still visible while the server state has not arrived.
  assert.equal(visibleOutgoing(state).length, 1);

  state = chatReducer(state, {
    type: 'state',
    state: appState({
      messages: [message('m1', 'user', 'Hello')],
      turns: [{ id: 'turn1', status: 'succeeded', source: 'user', createdAt: '2026-01-01T00:00:00.000Z' }],
    }),
  });
  assert.equal(visibleOutgoing(state).length, 0);
  assert.deepEqual(state.workingTurnIds, []);
  assert.equal(isAgentWorking(state), false);
  assert.equal(allMessages(state).length, 1);
});

test('failed message stays visible and can be retried with the same id', async () => {
  let state: ChatState = chatReducer(initialChatState, { type: 'state', state: appState() });
  const item = createOutgoingText({ text: 'Hello', threadId: 't1' }, { id: 'id-2' });
  state = chatReducer(state, { type: 'outgoing/add', item });
  const sent: string[] = [];
  const failed = await deliverOutgoing(item, async (payload) => {
    sent.push(payload.clientMessageId);
    return { ok: false, kind: 'not_reachable', message: 'Offline.' };
  });
  state = chatReducer(state, { type: 'outgoing/update', item: failed });
  assert.equal(visibleOutgoing(state)[0]?.status, 'failed');
  const retried = await retryOutgoing(failed, async (payload) => {
    sent.push(payload.clientMessageId);
    return { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: 'm1' } };
  });
  state = chatReducer(state, { type: 'outgoing/update', item: retried });
  assert.deepEqual(sent, ['id-2', 'id-2']);
  assert.equal(visibleOutgoing(state)[0]?.status, 'accepted');
});

test('queue keeps order and drops removed items', () => {
  let state: ChatState = initialChatState;
  state = chatReducer(state, { type: 'outgoing/enqueue', clientMessageId: 'a' });
  state = chatReducer(state, { type: 'outgoing/enqueue', clientMessageId: 'b' });
  state = chatReducer(state, { type: 'outgoing/enqueue', clientMessageId: 'a' });
  assert.deepEqual(state.queue, ['a', 'b']);
  state = chatReducer(state, { type: 'outgoing/dequeue', clientMessageId: 'a' });
  assert.deepEqual(state.queue, ['b']);
  state = chatReducer(state, { type: 'outgoing/remove', clientMessageId: 'b' });
  assert.deepEqual(state.queue, []);
});

test('accepted outgoing is dropped when the saved message id arrives', () => {
  let state = chatReducer(initialChatState, { type: 'state', state: appState() });
  let item = createOutgoingText({ text: 'Hi', threadId: 't1' }, { id: 'id-3' });
  state = chatReducer(state, { type: 'outgoing/add', item });
  item = { ...item, status: 'accepted', serverMessageId: 'm9', turnId: 'turn9' };
  state = chatReducer(state, { type: 'outgoing/update', item });
  state = chatReducer(state, { type: 'state', state: appState({ messages: [message('m9', 'user', 'Hi')] }) });
  assert.equal(state.outgoing.length, 0);
  assert.equal(state.queue.length, 0);
});

test('pending approvals and questions are detected', () => {
  const approval = { ...message('m1', 'assistant', 'Approve?'), approval: { id: 'a', state: 'pending' as const, title: 'Send', app: 'Gmail', slug: 'gmail' } };
  assert.equal(hasPendingDecision([approval]), true);
  assert.equal(hasPendingDecision([{ ...approval, approval: { ...approval.approval!, state: 'done' } }]), false);
  const question = {
    ...message('m2', 'assistant', 'Pick'),
    answerChoices: { multiple: false, options: [{ id: 'o1', label: 'One' }] },
  };
  assert.equal(hasPendingDecision([question]), true);
  assert.equal(hasPendingDecision([{ ...question, choiceAnswer: { choiceIds: ['o1'] } }]), false);
});

test('draft and reply target are kept in state', () => {
  let state = chatReducer(initialChatState, { type: 'draft', text: 'Half typed' });
  state = chatReducer(state, { type: 'replyTo', messageId: 'm5' });
  assert.equal(state.draft, 'Half typed');
  assert.equal(state.replyToId, 'm5');
  state = chatReducer(state, { type: 'replyTo', messageId: null });
  assert.equal(state.replyToId, null);
});

function bot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id,
    job: 'Job',
    status: 'idle',
    question: null,
    lastMessage: null,
    latestReply: null,
    ...overrides,
  };
}

function activityItem(turnId: string, overrides: Partial<Activity> = {}): Activity {
  return {
    turnId,
    taskId: null,
    title: null,
    step: 'Reading',
    site: null,
    since: '2026-01-01T00:00:00.000Z',
    doing: 'tool',
    quietSince: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('bots keep their own messages, drafts and outgoing queue', () => {
  let state = chatReducer(initialChatState, { type: 'state', state: appState({ messages: [message('m1', 'user', 'Main')] }) });
  state = chatReducer(state, { type: 'draft', text: 'Main draft' });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  assert.equal(state.activeBotId, 'bot1');
  assert.equal(allMessages(state).length, 0);
  state = chatReducer(state, { type: 'botPage', botId: 'bot1', messages: [message('b1', 'assistant', 'Bot reply')], hasMore: false });
  assert.deepEqual(allMessages(state).map((m) => m.id), ['b1']);
  state = chatReducer(state, { type: 'draft', text: 'Bot draft' });
  const item = createOutgoingText({ text: 'To bot', threadId: 't1', botId: 'bot1' }, { id: 'o1' });
  state = chatReducer(state, { type: 'outgoing/add', item });
  assert.equal(visibleOutgoing(state).length, 1);

  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.equal(state.activeBotId, null);
  assert.equal(state.draft, 'Main draft');
  assert.deepEqual(allMessages(state).map((m) => m.id), ['m1']);
  assert.equal(visibleOutgoing(state).length, 0);

  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  assert.equal(state.draft, 'Bot draft');
  assert.deepEqual(allMessages(state).map((m) => m.id), ['b1']);
  assert.equal(visibleOutgoing(state).length, 1);
});

test('turns and activity are filtered per chat and background work stays out of chat', () => {
  const turns: Turn[] = [
    { id: 't1', status: 'running', source: 'user', createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 't2', status: 'running', source: 'user', createdAt: '2026-01-01T00:00:00.000Z', botId: 'bot1' },
    { id: 't3', status: 'running', source: 'schedule', createdAt: '2026-01-01T00:00:00.000Z' },
  ];
  assert.deepEqual(turnsForChat(turns, null).map((turn) => turn.id), ['t1', 't3']);
  assert.deepEqual(turnsForChat(turns, 'bot1').map((turn) => turn.id), ['t2']);
  const items: Activity[] = [
    activityItem('t1'),
    activityItem('t2', { botId: 'bot1' }),
    activityItem('t3', { scheduleId: 's1' }),
    activityItem('t4', { background: true }),
  ];
  assert.deepEqual(activityForChat(items, null).map((item) => item.turnId), ['t1']);
  assert.deepEqual(activityForChat(items, 'bot1').map((item) => item.turnId), ['t2']);

  let state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({
      turns: [{ id: 't2', status: 'running', source: 'user', createdAt: '2026-01-01T00:00:00.000Z', botId: 'bot1' }],
      activity: [activityItem('t2', { botId: 'bot1' })],
    }),
  });
  assert.equal(isAgentWorking(state), false, 'a bot turn does not make the main chat busy');
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  state = chatReducer(state, {
    type: 'state',
    state: appState({
      turns: [{ id: 't2', status: 'running', source: 'user', createdAt: '2026-01-01T00:00:00.000Z', botId: 'bot1' }],
      activity: [activityItem('t2', { botId: 'bot1' })],
    }),
  });
  assert.equal(isAgentWorking(state), true, 'the bot chat shows its own running turn');
});

test('decision status is tracked per card and released when resolved', () => {
  const approval: Message = {
    ...message('m1', 'assistant', 'Approve?'),
    approval: { id: 'a1', state: 'pending', title: 'Send', app: 'Gmail', slug: 'gmail' },
  };
  let state = chatReducer(initialChatState, { type: 'state', state: appState({ messages: [approval] }) });
  const item = createOutgoingText({ text: 'Yes', threadId: 't1' }, { id: 'c1' });
  state = chatReducer(state, { type: 'decision/start', messageId: 'm1', decision: 'approved', item });
  assert.equal(state.decisions.m1?.status, 'sending');
  assert.equal(state.lockedDecisions.m1, 'approved');
  state = chatReducer(state, {
    type: 'outgoing/update',
    item: { ...item, status: 'failed', error: 'No model', errorKind: 'no_model' },
  });
  assert.equal(state.decisions.m1?.status, 'failed');
  assert.equal(state.decisions.m1?.error, 'No model');
  state = chatReducer(state, { type: 'decision/release', messageId: 'm1' });
  assert.equal(state.decisions.m1, undefined);
  assert.equal(state.lockedDecisions.m1, undefined);
  assert.equal(state.outgoing.length, 0);
});

test('bot unread state compares the seen key with the latest reply', () => {
  const idle = bot('b1', { latestReply: { id: 'r1', at: '2026-01-01T00:00:00.000Z' } });
  assert.equal(isBotUnread(idle, undefined), true);
  assert.equal(isBotUnread(idle, 'stale'), true);
  assert.equal(isBotUnread(idle, botSeenKey(idle)), false);
  const fresh = bot('b2', { status: 'needs_you', question: 'Which city?', latestReply: { id: 'r2', at: '2026-01-02T00:00:00.000Z' } });
  assert.equal(isBotUnread(fresh, botSeenKey(idle)), true);
  assert.equal(isBotUnread(bot('b3', { lastMessage: { from: 'owner', text: 'Hi', at: '2026-01-01T00:00:00.000Z' } }), undefined), false);
});

test('a failed decision with a permanent 4xx is released and removed', () => {
  const approval: Message = {
    ...message('m1', 'assistant', 'Approve?'),
    approval: { id: 'a1', state: 'pending', title: 'Send', app: 'Gmail', slug: 'gmail' },
  };
  let state = chatReducer(initialChatState, { type: 'state', state: appState({ messages: [approval] }) });
  const item = createOutgoingText({ text: 'Yes', threadId: 't1' }, { id: 'c2' });
  state = chatReducer(state, { type: 'decision/start', messageId: 'm1', decision: 'approved', item });
  state = chatReducer(state, {
    type: 'outgoing/update',
    item: { ...item, status: 'failed', error: 'Expired', errorKind: 'server', errorStatus: 410 },
  });
  state = chatReducer(state, { type: 'decision/release', messageId: 'm1' });
  assert.equal(state.decisions.m1, undefined);
  assert.equal(state.lockedDecisions.m1, undefined);
  assert.equal(visibleOutgoing(state).length, 0);
});

test('a send started in chat A stays in chat A when it finishes while chat B is open', async () => {
  let state = chatReducer(initialChatState, { type: 'state', state: appState() });
  const item = { ...createOutgoingText({ text: 'Hello', threadId: 't1' }, { id: 'h1' }), chat: 'main' };
  state = chatReducer(state, { type: 'outgoing/add', item, chat: 'main' });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  const accepted = await deliverOutgoing(item, async () => ({
    ok: true,
    response: { threadId: 't1', turnId: 'turnA', messageId: 'm1' } as SubmitMessageResponse,
  }));
  state = chatReducer(state, { type: 'outgoing/update', item: accepted, chat: 'main' });
  assert.equal(state.activeBotId, 'bot1');
  assert.deepEqual(state.workingTurnIds, [], 'the open bot chat is not marked working');
  assert.equal(state.outgoing.length, 0, 'the open bot chat has no outgoing item');
  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.equal(visibleOutgoing(state)[0]?.status, 'accepted');
  assert.deepEqual(state.workingTurnIds, ['turnA']);
  assert.equal(isAgentWorking(state), true);
  state = chatReducer(state, {
    type: 'state',
    state: appState({
      messages: [message('m1', 'user', 'Hello')],
      turns: [{ id: 'turnA', status: 'succeeded', source: 'user', createdAt: '2026-01-01T00:00:00.000Z' }],
    }),
  });
  assert.equal(isAgentWorking(state), false);
  assert.equal(visibleOutgoing(state).length, 0);
});

test('a failed send started in chat A shows failure in chat A while chat B is open', async () => {
  let state = chatReducer(initialChatState, { type: 'state', state: appState() });
  const item = { ...createOutgoingText({ text: 'Hello', threadId: 't1' }, { id: 'h2' }), chat: 'main' };
  state = chatReducer(state, { type: 'outgoing/add', item, chat: 'main' });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  const failed = await deliverOutgoing(item, async () => ({ ok: false, kind: 'not_reachable', message: 'Offline.' }));
  state = chatReducer(state, { type: 'outgoing/update', item: failed, chat: 'main' });
  assert.equal(state.activeBotId, 'bot1');
  assert.equal(state.outgoing.length, 0);
  assert.equal(state.buckets.main?.outgoing[0]?.status, 'failed');
  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.equal(visibleOutgoing(state)[0]?.status, 'failed');
  assert.equal(visibleOutgoing(state)[0]?.error, 'Offline.');
  assert.equal(isAgentWorking(state), false);
});

test('a decision started in chat A updates and releases in chat A while chat B is open', () => {
  const approval: Message = {
    ...message('m1', 'assistant', 'Approve?'),
    approval: { id: 'a1', state: 'pending', title: 'Send', app: 'Gmail', slug: 'gmail' },
  };
  let state = chatReducer(initialChatState, { type: 'state', state: appState({ messages: [approval] }) });
  const item = { ...createApprovalOutgoing(approval, true, 't1', 'd1'), chat: 'main' };
  state = chatReducer(state, { type: 'decision/start', messageId: 'm1', decision: 'approved', item, chat: 'main' });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  state = chatReducer(state, {
    type: 'outgoing/update',
    item: { ...item, status: 'accepted', serverMessageId: 'm1', turnId: 'turnD' },
    chat: 'main',
  });
  assert.equal(state.activeBotId, 'bot1');
  assert.equal(state.decisions.m1, undefined);
  assert.deepEqual(state.workingTurnIds, []);
  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.equal(state.decisions.m1?.status, 'accepted');
  assert.equal(state.lockedDecisions.m1, 'approved');
  assert.deepEqual(state.workingTurnIds, ['turnD']);

  const second = { ...createApprovalOutgoing(approval, false, 't1', 'd2'), chat: 'main' };
  state = chatReducer(state, { type: 'decision/start', messageId: 'm1', decision: 'declined', item: second, chat: 'main' });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  state = chatReducer(state, {
    type: 'outgoing/update',
    item: { ...second, status: 'failed', error: 'Expired', errorKind: 'server', errorStatus: 410 },
    chat: 'main',
  });
  state = chatReducer(state, { type: 'decision/release', messageId: 'm1', chat: 'main' });
  assert.equal(state.decisions.m1, undefined);
  assert.equal(state.lockedDecisions.m1, undefined);
  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.equal(state.decisions.m1, undefined);
  assert.equal(state.lockedDecisions.m1, undefined);
  assert.equal(state.outgoing.some((entry) => entry.clientMessageId === 'd2'), false);
});

test('a queued item started in chat A is flushed in chat A while chat B is open', () => {
  let state = chatReducer(initialChatState, { type: 'state', state: appState() });
  const queued = { ...createOutgoingText({ text: 'Later', threadId: 't1' }, { id: 'q1' }), chat: 'main', status: 'queued' as const };
  state = chatReducer(state, { type: 'outgoing/add', item: queued, chat: 'main' });
  state = chatReducer(state, { type: 'outgoing/enqueue', clientMessageId: 'q1', chat: 'main' });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  state = chatReducer(state, { type: 'outgoing/dequeue', clientMessageId: 'q1', chat: 'main' });
  const sending = { ...queued, status: 'sending' as const };
  state = chatReducer(state, { type: 'outgoing/update', item: sending, chat: 'main' });
  state = chatReducer(state, {
    type: 'outgoing/update',
    item: { ...sending, status: 'accepted', serverMessageId: 'm1', turnId: 'turnQ' },
    chat: 'main',
  });
  assert.equal(state.activeBotId, 'bot1');
  assert.deepEqual(state.queue, []);
  assert.deepEqual(state.workingTurnIds, []);
  assert.equal(state.outgoing.length, 0);
  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.deepEqual(state.queue, []);
  assert.equal(visibleOutgoing(state)[0]?.status, 'accepted');
  assert.deepEqual(state.workingTurnIds, ['turnQ']);
});

test('older messages that arrive after a chat switch stay in the chat that asked', () => {
  let state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({ messages: [message('m3', 'assistant', 'Three')], hasEarlierMessages: true }),
  });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  state = chatReducer(state, { type: 'botPage', botId: 'bot1', messages: [message('b2', 'assistant', 'Bot two')], hasMore: true });
  state = chatReducer(state, {
    type: 'older',
    messages: [message('m1', 'user', 'One')],
    hasMore: false,
    chat: 'main',
    threadId: 't1',
  });
  assert.deepEqual(allMessages(state).map((entry) => entry.id), ['b2'], 'the open bot chat is unchanged');
  assert.deepEqual(state.buckets.main?.earlierMessages.map((entry) => entry.id), ['m1']);
  assert.equal(state.buckets.main?.hasEarlierState, false);
  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.deepEqual(allMessages(state).map((entry) => entry.id), ['m1', 'm3']);
});

test('older messages from the previous session are dropped after sign-out', () => {
  let state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({ messages: [message('old1', 'user', 'Old')] }),
  });
  state = chatReducer(state, { type: 'reset', draft: '' });
  state = chatReducer(state, {
    type: 'state',
    state: appState({ threadId: 't2', messages: [message('n1', 'user', 'New')] }),
  });
  state = chatReducer(state, {
    type: 'older',
    messages: [message('old2', 'user', 'Old page')],
    hasMore: false,
    chat: 'main',
    threadId: 't1',
  });
  assert.deepEqual(allMessages(state).map((entry) => entry.id), ['n1']);
  assert.equal(
    isCurrentChatTarget(
      { chat: 'main', threadId: 't1', epoch: 1 },
      { chat: 'main', threadId: 't2', epoch: 1, hasSession: true },
    ),
    false,
  );
  assert.equal(
    isCurrentChatTarget(
      { chat: 'main', threadId: 't1', epoch: 1 },
      { chat: 'main', threadId: 't1', epoch: 1, hasSession: false },
    ),
    false,
    'a signed-out session is not current',
  );
  assert.equal(
    isCurrentChatTarget(
      { chat: 'main', threadId: 't1', epoch: 1 },
      { chat: 'bot:bot1', threadId: 't1', epoch: 1, hasSession: true },
    ),
    false,
    'a chat switch changes the target',
  );
  assert.equal(
    isCurrentChatTarget(
      { chat: 'main', threadId: 't1', epoch: 1 },
      { chat: 'main', threadId: 't1', epoch: 1, hasSession: true },
    ),
    true,
  );
});

test('a just created bot stays through an older state answer and drops after a newer one without it', () => {
  const existing = bot('bot1', { name: 'One' });
  const fresh = bot('bot2', { name: 'Two' });
  let state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({ bots: [existing] }),
    seq: 1,
  });
  state = chatReducer(state, { type: 'botCreated', bot: fresh, seq: 3 });
  assert.deepEqual(state.bots.map((entry) => entry.id), ['bot1', 'bot2']);

  // An older answer (its request started before the create) does not have the new bot yet.
  state = chatReducer(state, {
    type: 'state',
    state: appState({ bots: [existing, bot('bot3')] }),
    seq: 3,
  });
  assert.deepEqual(state.bots.map((entry) => entry.id), ['bot1', 'bot3', 'bot2']);
  assert.equal(state.createdBots.length, 1);

  // A newer answer that includes the bot confirms it and takes the server copy.
  state = chatReducer(state, {
    type: 'state',
    state: appState({ bots: [existing, { ...fresh, status: 'needs_you' }, bot('bot3')] }),
    seq: 4,
  });
  assert.deepEqual(state.bots.map((entry) => entry.id), ['bot1', 'bot2', 'bot3']);
  assert.equal(state.bots.find((entry) => entry.id === 'bot2')?.status, 'needs_you');
  assert.equal(state.createdBots.length, 0);

  // Another created bot opens its chat and is dropped once a newer state no longer has it.
  const second = bot('bot4', { name: 'Four' });
  state = chatReducer(state, { type: 'botCreated', bot: second, seq: 5 });
  state = chatReducer(state, { type: 'switchChat', botId: 'bot4' });
  state = chatReducer(state, {
    type: 'state',
    state: appState({ bots: [existing] }),
    seq: 5,
  });
  assert.equal(state.activeBotId, 'bot4');
  assert.ok(state.bots.some((entry) => entry.id === 'bot4'));
  state = chatReducer(state, {
    type: 'state',
    state: appState({ bots: [existing] }),
    seq: 6,
  });
  assert.equal(state.bots.some((entry) => entry.id === 'bot4'), false);
  assert.equal(state.createdBots.length, 0);
});

test('the main chat is refreshed while a bot chat is open', () => {
  let state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({ messages: [message('m1', 'user', 'Main')] }),
  });
  const item = { ...createOutgoingText({ text: 'Main', threadId: 't1' }, { id: 'main1' }), chat: 'main' };
  state = chatReducer(state, { type: 'outgoing/add', item, chat: 'main' });
  state = chatReducer(state, {
    type: 'outgoing/update',
    item: { ...item, status: 'accepted', serverMessageId: 'm2', turnId: 'turnMain' },
    chat: 'main',
  });
  assert.deepEqual(state.workingTurnIds, ['turnMain']);
  state = chatReducer(state, { type: 'switchChat', botId: 'bot1' });
  state = chatReducer(state, { type: 'botPage', botId: 'bot1', messages: [message('b1', 'assistant', 'Bot')], hasMore: false });
  state = chatReducer(state, {
    type: 'state',
    state: appState({
      messages: [message('m1', 'user', 'Main'), message('m2', 'assistant', 'Reply')],
      turns: [{ id: 'turnMain', status: 'succeeded', source: 'user', createdAt: '2026-01-01T00:00:00.000Z' }],
    }),
  });
  assert.equal(state.activeBotId, 'bot1');
  assert.deepEqual(allMessages(state).map((entry) => entry.id), ['b1'], 'the open bot chat is unchanged');
  assert.deepEqual(state.buckets.main?.stateMessages.map((entry) => entry.id), ['m1', 'm2']);
  assert.deepEqual(state.buckets.main?.workingTurnIds, []);
  assert.equal(state.buckets.main?.outgoing.length, 0);
  state = chatReducer(state, { type: 'switchChat', botId: null });
  assert.deepEqual(allMessages(state).map((entry) => entry.id), ['m1', 'm2']);
  assert.deepEqual(state.workingTurnIds, []);
  assert.equal(isAgentWorking(state), false);
});

import { visibleChatMessages } from '../src/lib/chat-state.ts';

test('in a chat made by New chat, assistant messages before the owner first message are hidden, without word matching', () => {
  const list: Message[] = [
    message('a1', 'assistant', 'Hi, I am Trip planner. What would you like to do?'),
    message('a2', 'assistant', 'Another leading note'),
    message('u1', 'user', 'Plan my weekend'),
    message('a3', 'assistant', 'Where are you going?'),
  ];
  // Hidden for a chat made this way, even though the greeting says "I am" and not "I'm".
  assert.deepEqual(
    visibleChatMessages(list, { botId: 'bot-new', hiddenGreetingBots: ['bot-new'] }).map((m) => m.id),
    ['u1', 'a3'],
  );
  // Not hidden for any other chat, even when it reads "Hi, I'm ...".
  const im = [message('g', 'assistant', "Hi, I'm Old chat."), message('u', 'user', 'Hello')];
  assert.deepEqual(
    visibleChatMessages(im, { botId: 'bot-old', hiddenGreetingBots: ['bot-new'] }).map((m) => m.id),
    ['g', 'u'],
  );
  // No owner message yet: the leading assistant messages are hidden.
  assert.deepEqual(
    visibleChatMessages([message('a1', 'assistant', 'Hi, I am X.')], { botId: 'bot-new', hiddenGreetingBots: ['bot-new'] }),
    [],
  );
  // The main chat is never treated this way.
  assert.deepEqual(
    visibleChatMessages(list, { botId: null, hiddenGreetingBots: ['bot-new'] }).map((m) => m.id),
    ['a1', 'a2', 'u1', 'a3'],
  );
});

test('a state answer already on its way when a chat was deleted does not bring it back', () => {
  const existing = bot('bot1', { name: 'One' });
  const doomed = bot('bot2', { name: 'Two' });
  let state = chatReducer(initialChatState, {
    type: 'state',
    state: appState({ bots: [existing, doomed] }),
    seq: 4,
  });
  assert.ok(state.bots.some((entry) => entry.id === 'bot2'));

  // State request 5 started before the delete finished.
  state = chatReducer(state, { type: 'botDeleted', botId: 'bot2', seq: 5 });
  assert.equal(state.bots.some((entry) => entry.id === 'bot2'), false);

  // The late answer of request 5 still lists the chat, but it must not show again.
  state = chatReducer(state, {
    type: 'state',
    state: appState({ bots: [existing, doomed] }),
    seq: 5,
  });
  assert.equal(state.bots.some((entry) => entry.id === 'bot2'), false);
  assert.equal(state.deletedBots.length, 1);

  // Request 6 started after the delete and no longer has the chat.
  state = chatReducer(state, {
    type: 'state',
    state: appState({ bots: [existing] }),
    seq: 6,
  });
  assert.equal(state.bots.some((entry) => entry.id === 'bot2'), false);
  assert.equal(state.deletedBots.length, 0);
});
