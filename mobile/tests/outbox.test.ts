import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createApprovalOutgoing,
  createChoiceOutgoing,
  createOutgoingText,
  deliverOutgoing,
  retryOutgoing,
  type Outgoing,
  type PostMessage,
  type PostOutcome,
} from '../src/lib/outbox.ts';
import { isUuid } from '../src/lib/ids.ts';
import type { Message, SubmitMessageRequest } from '../src/api/types.ts';

function recorder(responses: PostOutcome[]) {
  const calls: SubmitMessageRequest[] = [];
  const post: PostMessage = async (payload) => {
    calls.push(payload);
    const next = responses.shift();
    if (!next) throw new Error('no more scripted responses');
    return next;
  };
  return { calls, post };
}

test('send uses one clientMessageId and marks the message accepted', async () => {
  const { calls, post } = recorder([
    { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: 'm1' } },
  ]);
  const item = createOutgoingText({ text: 'Hello', threadId: 't1' }, { id: '3f1c2c53-8a7e-4a9e-9a3e-1b2c3d4e5f60' });
  const result = await deliverOutgoing(item, post);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.clientMessageId, '3f1c2c53-8a7e-4a9e-9a3e-1b2c3d4e5f60');
  assert.equal(result.status, 'accepted');
  assert.equal(result.serverMessageId, 'm1');
  assert.equal(result.turnId, 'turn1');
});

test('a retry sends the same clientMessageId after a failure', async () => {
  const { calls, post } = recorder([
    { ok: false, kind: 'not_reachable', message: 'Your PC is not reachable.' },
    { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: 'm1' } },
  ]);
  const item = createOutgoingText({ text: 'Book a table', threadId: 't1' });
  assert.ok(isUuid(item.clientMessageId));
  const failed = await deliverOutgoing(item, post);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorKind, 'not_reachable');
  assert.equal(failed.error, 'Your PC is not reachable.');
  const retried = await retryOutgoing(failed, post);
  assert.equal(retried.status, 'accepted');
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.clientMessageId, calls[1]?.clientMessageId);
  assert.deepEqual(calls[0], calls[1]);
});

test('retry keeps the same id after several failures', async () => {
  const { calls, post } = recorder([
    { ok: false, kind: 'server', message: 'Overloaded. Try again.' },
    { ok: false, kind: 'not_reachable', message: 'Offline.' },
    { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: 'm1' } },
  ]);
  const item = createOutgoingText({ text: 'Remind me', threadId: 't1' }, { id: '11111111-1111-4111-8111-111111111111' });
  let current: Outgoing = await deliverOutgoing(item, post);
  current = await retryOutgoing(current, post);
  current = await retryOutgoing(current, post);
  assert.equal(current.status, 'accepted');
  assert.deepEqual(
    calls.map((call) => call.clientMessageId),
    ['11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111'],
  );
});

test('two new messages get different clientMessageIds', () => {
  const a = createOutgoingText({ text: 'One', threadId: 't1' });
  const b = createOutgoingText({ text: 'One', threadId: 't1' });
  assert.notEqual(a.clientMessageId, b.clientMessageId);
  assert.ok(isUuid(a.clientMessageId));
  assert.ok(isUuid(b.clientMessageId));
});

test('503 is reported as no_model so the app can open Model', async () => {
  const { post } = recorder([
    { ok: false, kind: 'no_model', message: 'No model is connected.', status: 503 },
  ]);
  const item = createOutgoingText({ text: 'Hello', threadId: 't1' });
  const failed = await deliverOutgoing(item, post);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorKind, 'no_model');
  assert.equal(failed.error, 'No model is connected.');
});

test('a text message keeps attachments, reply and chatClearedAt in the payload', () => {
  const item = createOutgoingText(
    {
      text: 'See file',
      threadId: 't1',
      attachmentIds: ['a1', 'a2'],
      replyToMessageId: 'm0',
      chatClearedAt: '2026-01-01T00:00:00.000Z',
    },
    { id: '22222222-2222-4222-8222-222222222222' },
  );
  assert.deepEqual(item.payload, {
    text: 'See file',
    clientMessageId: '22222222-2222-4222-8222-222222222222',
    threadId: 't1',
    attachmentIds: ['a1', 'a2'],
    replyToMessageId: 'm0',
    chatClearedAt: '2026-01-01T00:00:00.000Z',
  });
});

test('an approval outgoing builds the exact approval payload', () => {
  const message: Message = {
    id: 'm-approval',
    role: 'assistant',
    text: 'Send this email?',
    turnId: 'turn1',
    createdAt: '2026-01-01T00:00:00.000Z',
    attachments: [],
    approval: {
      id: 'approval-1',
      state: 'pending',
      title: 'Send email',
      app: 'Gmail',
      slug: 'gmail',
    },
  };
  const item = createApprovalOutgoing(message, true, 't1', '33333333-3333-4333-8333-333333333333');
  assert.equal(item.kind, 'approval');
  assert.equal(item.displayText, 'Yes');
  assert.deepEqual(item.payload, {
    text: 'Yes',
    replyToMessageId: 'm-approval',
    approvalAnswer: { approvalId: 'approval-1', approved: true },
    clientMessageId: '33333333-3333-4333-8333-333333333333',
    threadId: 't1',
  });
  const decline = createApprovalOutgoing(message, false, 't1', '44444444-4444-4444-8444-444444444444');
  assert.equal(decline.payload.text, 'No');
  assert.deepEqual(decline.payload.approvalAnswer, { approvalId: 'approval-1', approved: false });
});

test('a question answer outgoing lists the chosen labels', () => {
  const message: Message = {
    id: 'm-question',
    role: 'assistant',
    text: 'Which one?',
    turnId: 'turn1',
    createdAt: '2026-01-01T00:00:00.000Z',
    attachments: [],
    answerChoices: {
      multiple: false,
      options: [
        { id: 'opt-a', label: 'Monday' },
        { id: 'opt-b', label: 'Tuesday' },
      ],
    },
  };
  const item = createChoiceOutgoing(message, ['opt-b'], 't1', '55555555-5555-4555-8555-555555555555');
  assert.equal(item.kind, 'question');
  assert.equal(item.displayText, 'Tuesday');
  assert.deepEqual(item.payload, {
    text: 'Tuesday',
    replyToMessageId: 'm-question',
    questionAnswer: { choiceIds: ['opt-b'] },
    clientMessageId: '55555555-5555-4555-8555-555555555555',
    threadId: 't1',
  });
});
