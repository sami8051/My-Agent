import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  ACTION_APPROVE,
  ACTION_DENY,
  ACTION_OPEN,
  ACTION_REPLY,
  APPROVAL_ACTION_CATEGORY,
  APPROVAL_CHANGED_REFUSAL,
  APPROVAL_OPEN_ONLY_CATEGORY,
  MAX_INLINE_REPLY_CHARS,
  MAX_NOTIF_APPROVAL_CHARS,
  MESSAGE_REPLY_CATEGORY,
  classifyApprovalForNotification,
  validateApprovalStillCurrent,
  validateInlineReply,
  type ApprovalNotificationInput,
  type LiveApproval,
} from '../src/lib/notif-reply.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

function safeApproval(overrides: Partial<ApprovalNotificationInput> = {}): ApprovalNotificationInput {
  return {
    id: 'ap-1',
    title: 'Send email to Sam',
    summary: 'Subject: Dinner on Friday',
    revision: 3,
    ...overrides,
  };
}

function liveApproval(overrides: Partial<LiveApproval> = {}): LiveApproval {
  return {
    ...safeApproval(),
    state: 'pending',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Constants
// ---------------------------------------------------------------------------

test('notification reply constants match the task exactly', () => {
  assert.equal(MESSAGE_REPLY_CATEGORY, 'myagent-message-reply');
  assert.equal(APPROVAL_ACTION_CATEGORY, 'myagent-approval-action');
  assert.equal(APPROVAL_OPEN_ONLY_CATEGORY, 'myagent-approval-open');
  assert.equal(ACTION_REPLY, 'reply');
  assert.equal(ACTION_APPROVE, 'approve');
  assert.equal(ACTION_DENY, 'deny');
  assert.equal(ACTION_OPEN, 'open');
  assert.equal(MAX_NOTIF_APPROVAL_CHARS, 240);
  assert.equal(MAX_INLINE_REPLY_CHARS, 4000);
  assert.equal(APPROVAL_CHANGED_REFUSAL, 'This approval changed or already ended. Open My Agent to check.');
});

// ---------------------------------------------------------------------------
// 2. classifyApprovalForNotification
// ---------------------------------------------------------------------------

test('safe short non-payment, non-delete approval gets inline Approve and Don\'t with exact text', () => {
  const classified = classifyApprovalForNotification(safeApproval());
  assert.equal(classified.mode, 'inline_approve');
  assert.equal(classified.category, APPROVAL_ACTION_CATEGORY);
  assert.ok(classified.body.includes('Send email to Sam'));
  assert.ok(classified.body.includes('Subject: Dinner on Friday'));
  assert.equal(classified.fingerprint, `ap-1|3|${classified.body}`);

  const questionOnly = classifyApprovalForNotification({
    id: 'ap-2',
    title: 'Add event',
    question: 'Add "Dentist" on Monday at 09:00?',
  });
  assert.equal(questionOnly.mode, 'inline_approve');
  assert.ok(questionOnly.body.includes('Add event'));
  assert.ok(questionOnly.body.includes('Add "Dentist" on Monday at 09:00?'));
});

test('payment approvals get ONLY Open with no inline Approve or Don\'t', () => {
  const cases: Array<Partial<ApprovalNotificationInput>> = [
    { title: 'Buy book', summary: 'Total $15' },
    { title: 'Pay invoice' },
    { actionLabel: 'Pay now' },
    { summary: 'A charge of 20 EUR' },
    { summary: 'Card payment to the shop' },
    { title: 'Checkout' },
    { title: 'Transfer money' },
    { title: 'Subscribe to plan' },
    { title: 'Purchase tickets' },
    { summary: '£30 total' },
    { summary: 'Invoice 5531' },
    { summary: 'Buy domain' },
    { title: 'Confirm', isPayment: true },
  ];
  for (const overrides of cases) {
    const classified = classifyApprovalForNotification(safeApproval(overrides));
    assert.equal(classified.mode, 'open_only', JSON.stringify(overrides));
    if (classified.mode === 'open_only') {
      assert.equal(classified.category, APPROVAL_OPEN_ONLY_CATEGORY);
      assert.equal(classified.reason, 'payment');
      assert.equal('fingerprint' in classified, false);
    }
  }
});

test('delete and destructive approvals get ONLY Open', () => {
  const cases: Array<Partial<ApprovalNotificationInput>> = [
    { title: 'Delete file', summary: 'Remove report.pdf' },
    { title: 'Remove account' },
    { title: 'Erase folder' },
    { title: 'Wipe device backup' },
    { title: 'Destroy old notes' },
    { title: 'Uninstall app' },
    { title: 'Drop table' },
    { title: 'Revoke access' },
    { title: 'Purge cache' },
    { title: 'Send email', warning: true },
    { title: 'Send email', isDestructive: true },
  ];
  for (const overrides of cases) {
    const classified = classifyApprovalForNotification(safeApproval(overrides));
    assert.equal(classified.mode, 'open_only', JSON.stringify(overrides));
    if (classified.mode === 'open_only') {
      assert.equal(classified.category, APPROVAL_OPEN_ONLY_CATEGORY);
      assert.equal(classified.reason, 'destructive');
    }
  }
});

test('long, cut or incomplete approvals get ONLY Open', () => {
  const long = classifyApprovalForNotification(
    safeApproval({ title: 'Send email', summary: 'x'.repeat(MAX_NOTIF_APPROVAL_CHARS) }),
  );
  assert.equal(long.mode, 'open_only');
  if (long.mode === 'open_only') {
    assert.equal(long.category, APPROVAL_OPEN_ONLY_CATEGORY);
    assert.equal(long.reason, 'too_long');
  }

  // Exactly 240 characters is still short enough for inline buttons.
  const title = 'Send email';
  const remaining = MAX_NOTIF_APPROVAL_CHARS - title.length - 1;
  const boundary = classifyApprovalForNotification(safeApproval({ title, summary: 'a'.repeat(remaining) }));
  assert.equal(boundary.mode, 'inline_approve');

  const cut = classifyApprovalForNotification(safeApproval({ bodyCut: true }));
  assert.equal(cut.mode, 'open_only');
  if (cut.mode === 'open_only') assert.equal(cut.reason, 'too_long');

  const emptyId = classifyApprovalForNotification(safeApproval({ id: '' }));
  assert.equal(emptyId.mode, 'open_only');
  if (emptyId.mode === 'open_only') {
    assert.equal(emptyId.category, APPROVAL_OPEN_ONLY_CATEGORY);
    assert.equal(emptyId.reason, 'incomplete');
  }

  const emptyText = classifyApprovalForNotification({ id: 'ap-empty' });
  assert.equal(emptyText.mode, 'open_only');
  if (emptyText.mode === 'open_only') assert.equal(emptyText.reason, 'incomplete');
});

// ---------------------------------------------------------------------------
// 3. validateApprovalStillCurrent
// ---------------------------------------------------------------------------

test('validateApprovalStillCurrent accepts a matching pending approval', () => {
  const classified = classifyApprovalForNotification(safeApproval());
  assert.equal(classified.mode, 'inline_approve');
  if (classified.mode !== 'inline_approve') return;
  const result = validateApprovalStillCurrent({
    expectedId: 'ap-1',
    expectedFingerprint: classified.fingerprint,
    liveApprovals: [liveApproval()],
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.approval.id, 'ap-1');
});

test('validateApprovalStillCurrent refuses missing, ended, expired, changed or now-payment approvals', () => {
  const classified = classifyApprovalForNotification(safeApproval());
  assert.equal(classified.mode, 'inline_approve');
  if (classified.mode !== 'inline_approve') return;
  const expectedFingerprint = classified.fingerprint;

  const stale: Array<{ name: string; live: LiveApproval[] }> = [
    { name: 'missing', live: [] },
    { name: 'already approved (done)', live: [liveApproval({ state: 'done' })] },
    { name: 'already declined', live: [liveApproval({ state: 'declined' })] },
    { name: 'answered flag', live: [liveApproval({ answered: true })] },
    { name: 'expired state', live: [liveApproval({ state: 'expired' })] },
    { name: 'expired flag', live: [liveApproval({ expired: true })] },
    { name: 'working', live: [liveApproval({ state: 'working' })] },
    { name: 'uncertain', live: [liveApproval({ state: 'uncertain' })] },
    { name: 'changed text', live: [liveApproval({ summary: 'Subject: Something else' })] },
    { name: 'changed revision', live: [liveApproval({ revision: 4 })] },
    { name: 'became payment', live: [liveApproval({ summary: 'Pay $15' })] },
    { name: 'became destructive', live: [liveApproval({ title: 'Delete file' })] },
    { name: 'different id only', live: [liveApproval({ id: 'ap-other' })] },
  ];

  for (const entry of stale) {
    const result = validateApprovalStillCurrent({
      expectedId: 'ap-1',
      expectedFingerprint,
      liveApprovals: entry.live,
    });
    assert.equal(result.ok, false, entry.name);
    if (!result.ok) assert.equal(result.refusalText, APPROVAL_CHANGED_REFUSAL, entry.name);
  }

  const missingFingerprint = validateApprovalStillCurrent({
    expectedId: 'ap-1',
    expectedFingerprint: '',
    liveApprovals: [liveApproval()],
  });
  assert.equal(missingFingerprint.ok, false);
});

// ---------------------------------------------------------------------------
// 4. validateInlineReply
// ---------------------------------------------------------------------------

test('validateInlineReply trims valid text, rejects empty and caps at 4000 characters', () => {
  assert.deepEqual(validateInlineReply('  Hello there  '), { ok: true, text: 'Hello there' });
  assert.deepEqual(validateInlineReply('Line one\nLine two'), { ok: true, text: 'Line one\nLine two' });

  assert.deepEqual(validateInlineReply(''), { ok: false });
  assert.deepEqual(validateInlineReply('   \n\t  '), { ok: false });
  assert.deepEqual(validateInlineReply(undefined), { ok: false });
  assert.deepEqual(validateInlineReply(null), { ok: false });
  assert.deepEqual(validateInlineReply(42), { ok: false });

  const long = 'a'.repeat(MAX_INLINE_REPLY_CHARS + 500);
  const capped = validateInlineReply(`  ${long}  `);
  assert.equal(capped.ok, true);
  if (capped.ok) {
    assert.equal(capped.text.length, MAX_INLINE_REPLY_CHARS);
    assert.equal(capped.text, 'a'.repeat(MAX_INLINE_REPLY_CHARS));
  }
});

// ---------------------------------------------------------------------------
// 5. Notification wiring source guards
// ---------------------------------------------------------------------------

test('configureNotifications registers all three categories and protects Approve', () => {
  const source = read('src/notifications/index.ts');
  assert.ok(source.includes('Notifications.setNotificationCategoryAsync(MESSAGE_REPLY_CATEGORY'));
  assert.ok(source.includes('Notifications.setNotificationCategoryAsync(APPROVAL_ACTION_CATEGORY'));
  assert.ok(source.includes('Notifications.setNotificationCategoryAsync(APPROVAL_OPEN_ONLY_CATEGORY'));

  assert.ok(source.includes("identifier: ACTION_REPLY"));
  assert.ok(source.includes("buttonTitle: 'Reply'"));
  assert.ok(source.includes("textInput: { submitButtonTitle: 'Send', placeholder: 'Reply…' }"));
  assert.ok(source.includes("identifier: ACTION_APPROVE"));
  assert.ok(source.includes("buttonTitle: 'Approve'"));
  assert.ok(source.includes('isAuthenticationRequired: true'));
  assert.ok(source.includes("identifier: ACTION_DENY"));
  assert.ok(source.includes("buttonTitle: \"Don't\""));
  assert.ok(source.includes('isDestructive: true'));
  assert.ok(source.includes("identifier: 'open'"));
  assert.ok(source.includes("buttonTitle: 'Open'"));
  assert.ok(source.includes('opensAppToForeground: true'));

  // Approve carries both isAuthenticationRequired and no foreground open.
  const approveBlock = source.slice(
    source.indexOf('identifier: ACTION_APPROVE'),
    source.indexOf('identifier: ACTION_DENY'),
  );
  assert.ok(approveBlock.includes('opensAppToForeground: false'));
  assert.ok(approveBlock.includes('isAuthenticationRequired: true'));
});

test('syncMessages attaches reply category, classifies approvals and sends exact data', () => {
  const source = read('src/notifications/index.ts');
  assert.ok(source.includes('categoryIdentifier: MESSAGE_REPLY_CATEGORY'));
  assert.ok(source.includes('categoryIdentifier: notice.classified.category'));
  assert.ok(source.includes('classifyApprovalForNotification(approvalToNotificationInput(approval))'));
  assert.ok(source.includes('body: notice.classified.body'));
  assert.ok(source.includes('approvalId: notice.approvalId'));
  assert.ok(source.includes('approvalFingerprint: fingerprint'));
  assert.ok(source.includes('chat: notice.chat'));
  assert.ok(source.includes('botId: notice.botId'));

  // The stale guard runs before the approval payload is built or posted.
  const guardIndex = source.indexOf('validateApprovalStillCurrent({');
  const buildIndex = source.indexOf('buildApprovalPayload({');
  const postIndex = source.indexOf('await api.postMessage(payload);', buildIndex);
  assert.ok(guardIndex > 0, 'validateApprovalStillCurrent is called');
  assert.ok(buildIndex > guardIndex, 'the decision payload is built after the guard');
  assert.ok(postIndex > buildIndex, 'the decision is posted after the guard');
  assert.ok(source.includes('if (!valid.ok)'));
  assert.ok(source.includes('await refuse();'));
  assert.ok(source.includes('APPROVAL_CHANGED_REFUSAL'));
});

test('notification response handler dedupes, sends replies and refuses stale approvals', () => {
  const source = read('src/notifications/index.ts');
  const handler = source.slice(source.indexOf('export async function handleMessageOrApprovalNotificationResponse'));
  assert.ok(handler.length > 0);
  assert.ok(handler.includes('claimNotificationResponseToken(token)'));
  assert.ok(handler.includes('validateInlineReply(response.userText)'));
  assert.ok(handler.includes('buildMessagePayload('));
  assert.ok(handler.includes('await api.postMessage(payload);'));
  assert.ok(handler.includes('Could not send reply. Open My Agent to try again.'));
  assert.ok(handler.includes('await Notifications.dismissNotificationAsync(identifier)'));
  assert.ok(handler.includes('markChatSeenInApp(chat, messageId)'));
  assert.ok(handler.includes('await api.getState()'));
  assert.ok(handler.includes('await api.getBotMessages(botId)'));

  const background = read('src/notifications/background.ts');
  assert.ok(background.includes('handleMessageOrApprovalNotificationResponse'));
  assert.ok(background.includes('handleMessageOrApprovalNotificationResponse(response)'));
  assert.ok(background.includes('if (!handled) await handleReminderNotificationResponse(response)'));

  const layout = read('src/app/_layout.tsx');
  assert.ok(layout.includes('handleMessageOrApprovalNotificationResponse(response)'));
  assert.ok(layout.includes('ACTION_REPLY'));
  assert.ok(layout.includes('ACTION_APPROVE'));
  assert.ok(layout.includes('ACTION_DENY'));
  assert.ok(layout.includes('ACTION_OPEN'));
});

test('KeepAliveService keeps tap-to-open only and adds no inline Approve for payments or deletes', () => {
  const service = read('android/app/src/main/java/app/myagent/mobile/KeepAliveService.kt');
  assert.ok(service.includes('.setContentIntent(mainActivityIntent(entry.chat))'));
  assert.equal(service.includes('addAction'), false, 'no inline action button in the native service');
  assert.equal(service.includes('ACTION_APPROVE'), false);
  assert.equal(service.includes('isAuthenticationRequired'), false);
});

test('new and changed notification sources have no TODO or FIXME', () => {
  for (const file of [
    'src/lib/notif-reply.ts',
    'src/notifications/index.ts',
    'src/notifications/background.ts',
    'src/app/_layout.tsx',
  ]) {
    const source = read(file);
    assert.equal(/TODO|FIXME/.test(source), false, `${file} has no TODO`);
  }
});

// ---------------------------------------------------------------------------
// 6. Version 1.9.5 (versionCode 45)
// ---------------------------------------------------------------------------

test('version is 1.9.5 (versionCode 45) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string; dependencies: Record<string, string> };
  assert.equal(pkg.version, '1.9.5');
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.5');
  assert.equal(appJson.expo.android.versionCode, 45);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 45'));
  assert.ok(gradle.includes('versionName "1.9.5"'));
});
