import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildApprovalPayload,
  buildAudioMessagePayload,
  buildChoiceAnswerPayload,
  buildMessagePayload,
  canAnswerApproval,
  canAnswerQuestion,
  choiceAnswerText,
  chosenLabels,
} from '../src/lib/payloads.ts';
import type { Message } from '../src/api/types.ts';

const base: Message = {
  id: 'm1',
  role: 'assistant',
  text: 'Question?',
  turnId: 'turn1',
  createdAt: '2026-01-01T00:00:00.000Z',
  attachments: [],
};

test('message payload leaves out empty optional fields', () => {
  const payload = buildMessagePayload(
    { text: 'Hi', threadId: 't1', attachmentIds: [], replyToMessageId: undefined },
    '66666666-6666-4666-8666-666666666666',
  );
  assert.deepEqual(payload, {
    text: 'Hi',
    clientMessageId: '66666666-6666-4666-8666-666666666666',
    threadId: 't1',
  });
});

test('approval payload approve and decline', () => {
  const message: Message = {
    ...base,
    approval: { id: 'ap1', state: 'pending', title: 'Send it', app: 'Gmail', slug: 'gmail', decline: 'Draft it instead' },
  };
  const approved = buildApprovalPayload({
    message,
    approved: true,
    threadId: 't1',
    clientMessageId: '77777777-7777-4777-8777-777777777777',
  });
  assert.deepEqual(approved, {
    text: 'Yes',
    replyToMessageId: 'm1',
    approvalAnswer: { approvalId: 'ap1', approved: true },
    clientMessageId: '77777777-7777-4777-8777-777777777777',
    threadId: 't1',
  });
  const declined = buildApprovalPayload({
    message,
    approved: false,
    threadId: 't1',
    clientMessageId: '88888888-8888-4888-8888-888888888888',
  });
  assert.equal(declined.text, 'No');
  assert.equal(declined.approvalAnswer?.approved, false);
});

test('approval payload rejects a message without approval', () => {
  assert.throws(() =>
    buildApprovalPayload({
      message: base,
      approved: true,
      threadId: 't1',
      clientMessageId: '99999999-9999-4999-8999-999999999999',
    }),
  );
});

test('choice answer payload uses the chosen labels', () => {
  const message: Message = {
    ...base,
    answerChoices: {
      multiple: true,
      options: [
        { id: 'a', label: 'Today' },
        { id: 'b', label: 'Tomorrow' },
        { id: 'c', label: 'Next week' },
      ],
    },
  };
  assert.deepEqual(chosenLabels(message.answerChoices!.options, ['c', 'a']), ['Today', 'Next week']);
  const payload = buildChoiceAnswerPayload({
    message,
    choiceIds: ['c', 'a'],
    threadId: 't1',
    clientMessageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
  assert.deepEqual(payload, {
    text: 'Today\nNext week',
    replyToMessageId: 'm1',
    questionAnswer: { choiceIds: ['c', 'a'] },
    clientMessageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    threadId: 't1',
  });
});

test('choice answer text uses the label and a different description', () => {
  assert.equal(
    choiceAnswerText([
      { id: 'a', label: 'Today', description: 'Before 6 pm' },
      { id: 'b', label: 'Tomorrow', description: 'tomorrow' },
      { id: 'c', label: 'Next week', description: '  ' },
    ]),
    'Today: Before 6 pm\nTomorrow\nNext week',
  );
  const message: Message = {
    ...base,
    answerChoices: {
      multiple: false,
      options: [
        { id: 'a', label: 'Today', description: 'Before 6 pm' },
        { id: 'b', label: 'Tomorrow' },
      ],
    },
  };
  const payload = buildChoiceAnswerPayload({
    message,
    choiceIds: ['b', 'a'],
    threadId: 't1',
    botId: 'bot1',
    clientMessageId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  });
  assert.equal(payload.text, 'Today: Before 6 pm\nTomorrow');
  assert.equal(payload.botId, 'bot1');
});

test('message payload always includes text so an empty caption is valid', () => {
  const payload = buildMessagePayload(
    { text: '', threadId: 't1', attachmentIds: ['art1'] },
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
  );
  assert.equal(payload.text, '');
  assert.deepEqual(payload.attachmentIds, ['art1']);
});

test('choice answer payload needs at least one choice', () => {
  const message: Message = {
    ...base,
    answerChoices: { multiple: false, options: [{ id: 'a', label: 'Yes' }] },
  };
  assert.throws(() =>
    buildChoiceAnswerPayload({
      message,
      choiceIds: [],
      threadId: 't1',
      clientMessageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    }),
  );
});

test('audio message json allows empty text and keeps thread and reply', () => {
  assert.deepEqual(buildAudioMessagePayload({ threadId: 't1' }, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'), {
    text: '',
    clientMessageId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    threadId: 't1',
  });
  assert.deepEqual(
    buildAudioMessagePayload({ threadId: 't1', replyToMessageId: 'm0' }, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'),
    {
      text: '',
      clientMessageId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      threadId: 't1',
      replyToMessageId: 'm0',
    },
  );
});

test('approval and question availability rules', () => {
  const pending: Message = {
    ...base,
    approval: { id: 'ap1', state: 'pending', title: 'Send', app: 'Gmail', slug: 'gmail' },
  };
  assert.equal(canAnswerApproval(pending), true);
  assert.equal(canAnswerApproval({ ...pending, approval: { ...pending.approval!, state: 'done' } }), false);
  assert.equal(canAnswerApproval(base), false);

  const question: Message = {
    ...base,
    answerChoices: { multiple: false, options: [{ id: 'a', label: 'Yes' }] },
  };
  assert.equal(canAnswerQuestion(question), true);
  assert.equal(canAnswerQuestion({ ...question, choiceAnswer: { choiceIds: ['a'], text: 'Yes' } }), false);
  assert.equal(canAnswerQuestion({ ...question, answerChoicesPending: false }), false);
  assert.equal(canAnswerQuestion({ ...question, interaction: { id: 'i', status: 'expired' } }), false);
  assert.equal(canAnswerQuestion(base), false);
});
