import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { shouldSyncNativeText } from '../src/lib/composer-input.ts';

const read = (relative: string) => fs.readFileSync(path.join(process.cwd(), relative), 'utf8');

// ---------------------------------------------------------------------------
// 1. Composer native text sync decision (TASK-18-POLISH 2)
// ---------------------------------------------------------------------------

test('composer input: chat switch always syncs the native field', () => {
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'same text',
      prevExternalDraft: 'same text',
      lastTypedDraft: 'same text',
      lastSyncedDraft: 'same text',
      chatKey: 'chat-b',
      prevChatKey: 'chat-a',
    }),
    true,
  );
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'draft of chat b',
      prevExternalDraft: 'draft of chat a',
      lastTypedDraft: 'draft of chat a',
      lastSyncedDraft: 'draft of chat a',
      chatKey: 'new',
      prevChatKey: 'chat-a',
    }),
    true,
  );
});

test('composer input: unrelated parent re-render (SSE streaming) never syncs', () => {
  // The draft in app state did not change from the previous render: a stream
  // chunk rendered Composer with the same (possibly stale) external draft.
  assert.equal(
    shouldSyncNativeText({
      externalDraft: '',
      prevExternalDraft: '',
      lastTypedDraft: 'چ',
      lastSyncedDraft: 'چ',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    false,
  );
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'hello',
      prevExternalDraft: 'hello',
      lastTypedDraft: 'hello',
      lastSyncedDraft: 'hello',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    false,
  );
});

test('composer input: normal typing echo never syncs back into the native field', () => {
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'چ',
      prevExternalDraft: '',
      lastTypedDraft: 'چ',
      lastSyncedDraft: 'چ',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    false,
    'echo of our own setDraft after typing',
  );
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'چی',
      prevExternalDraft: 'چ',
      lastTypedDraft: 'چی',
      lastSyncedDraft: 'چی',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    false,
    'second Persian letter typed',
  );
  // Latin typing echo behaves the same way.
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'a',
      prevExternalDraft: '',
      lastTypedDraft: 'a',
      lastSyncedDraft: 'a',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    false,
  );
});

test('composer input: genuine programmatic changes sync (clear, fillComposer, voice insert)', () => {
  // Clear after send.
  assert.equal(
    shouldSyncNativeText({
      externalDraft: '',
      prevExternalDraft: 'سلام',
      lastTypedDraft: 'سلام',
      lastSyncedDraft: 'سلام',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    true,
  );
  // fillComposer / "Change…" quote.
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'About "Send the reply": ',
      prevExternalDraft: '',
      lastTypedDraft: '',
      lastSyncedDraft: '',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    true,
  );
  // Voice transcription inserted at Done.
  assert.equal(
    shouldSyncNativeText({
      externalDraft: 'سلام دنیا',
      prevExternalDraft: 'یادداشت',
      lastTypedDraft: 'یادداشت',
      lastSyncedDraft: 'یادداشت',
      chatKey: 'chat-a',
      prevChatKey: 'chat-a',
    }),
    true,
  );
});

// ---------------------------------------------------------------------------
// 2. Composer source: uncontrolled field, no mid-typing Typeface switch on Android
// ---------------------------------------------------------------------------

test('Composer uses an uncontrolled TextInput and syncs only programmatic drafts', () => {
  const composer = read('src/components/Composer.tsx');
  assert.ok(!composer.includes('value={draft}'), 'TextInput must not be controlled by draft');
  assert.ok(composer.includes('defaultValue={draft}'), 'initial draft comes from defaultValue');
  assert.ok(composer.includes('setNativeProps({ text: draft })'), 'programmatic drafts use setNativeProps');
  assert.ok(composer.includes('shouldSyncNativeText('), 'sync decision uses the pure helper');
  assert.ok(composer.includes('lastTypedDraftRef'), 'typing echo is tracked');
  assert.ok(composer.includes('lastSyncedDraftRef'), 'synced draft is tracked');
  assert.ok(composer.includes('lastInputChatKeyRef'), 'chat key is tracked');
  assert.ok(
    composer.includes("Platform.OS === 'android' ? fonts.persian : localRtl ? fonts.persian : fonts.body"),
    'Android keeps one Typeface (Vazirmatn) mid-typing',
  );
  assert.ok(composer.includes('lastTypedDraftRef.current = value'));
  assert.ok(composer.includes('lastSyncedDraftRef.current = value'));
  assert.ok(composer.includes('setDraft(value)'));
  assert.ok(composer.includes('if (value.trim()) noteTyping()'));
});

// ---------------------------------------------------------------------------
// 3. Approval card source: compact but keeps every safety control (TASK-18-POLISH 1)
// ---------------------------------------------------------------------------

test('MessageView approval card is compact and keeps all safety controls', () => {
  const message = read('src/components/MessageView.tsx');
  const buttonStart = message.indexOf('function ApprovalButton(');
  const cardStart = message.indexOf('function ApprovalCard(');
  const cardEnd = message.indexOf('// Question card with choices');
  assert.ok(buttonStart > 0 && cardStart > buttonStart && cardEnd > cardStart, 'ApprovalCard section is present');
  const card = message.slice(cardStart, cardEnd);
  const approvalSource = message.slice(buttonStart, cardEnd);

  // Safety copy and controls are all still there.
  assert.ok(card.includes('approvalAction(approval)'));
  assert.ok(card.includes('approvalPreview(approval)'));
  assert.ok(card.includes('askReasonText(approval.reason)'));
  assert.ok(card.includes('trustCheckText(approval.trustCheck)'));
  assert.ok(card.includes('approvalQuietLine(approval)'));
  assert.ok(card.includes('approvalChangeQuote(approval)'));
  assert.ok(card.includes("label=\"Don't\""));
  assert.ok(card.includes('label="Change…"'));
  assert.ok(card.includes('approve(message, true)'));
  assert.ok(card.includes('approve(message, false)'));
  assert.ok(card.includes('fillComposer(approvalChangeQuote(approval))'));
  assert.ok(card.includes("feelHaptic('start')"));
  assert.ok(card.includes("feelHaptic('decline')"));
  assert.ok(card.includes('Quotes this card in the message field. It approves nothing.'));
  assert.ok(approvalSource.includes('accessibilityRole="button"'));
  assert.ok(approvalSource.includes('accessibilityLabel={label}'));
  assert.ok(approvalSource.includes('minHeight: 38'));
  assert.ok(approvalSource.includes('borderRadius: 10'));
  assert.ok(approvalSource.includes('fontSize: 13'));

  // Compact container: calm surface with a 3px attention stripe.
  assert.ok(card.includes('backgroundColor: colors.surface'));
  assert.ok(card.includes('borderLeftWidth: 3'));
  assert.ok(card.includes('borderLeftColor: colors.attention'));
  assert.ok(card.includes('padding: 10'));
  assert.ok(card.includes('gap: 6'));

  // App logo only when there is an app name (no giant "?" disc).
  assert.ok(card.includes('{approval.app ? <AppLogo name={approval.app} slug={approval.slug} size={18} /> : null}'));

  // Quiet status pill on the header row.
  assert.ok(card.includes("'Needs you'"));
  assert.ok(card.includes("'Expired'"));
  assert.ok(card.includes("'Not sure it worked'"));
  assert.ok(card.includes('paddingHorizontal: 7'));
  assert.ok(card.includes('paddingVertical: 2'));
  assert.ok(card.includes('fontSize: 11'));

  // Single-row action bar without wrapping.
  const actionsStart = card.indexOf('{answerable ? (');
  const actionsEnd = card.indexOf('{failed ? (', actionsStart);
  assert.ok(actionsStart > 0 && actionsEnd > actionsStart);
  const actions = card.slice(actionsStart, actionsEnd);
  assert.ok(actions.includes("flexDirection: 'row'"));
  assert.ok(actions.includes('alignItems: \'center\''));
  assert.ok(actions.includes('gap: 6'));
  assert.ok(!actions.includes('flexWrap'), 'actions stay on one single row');
  assert.ok(actions.includes("tone={action.warning ? 'warning' : 'primary'}"));
  assert.ok(actions.includes('grow'));
  assert.ok(actions.includes('tone="outline"'));
  assert.ok(actions.includes('tone="ghost"'));

  // Collapsed outcome row stays minimal.
  assert.ok(card.includes('minHeight: 40'));
});

// ---------------------------------------------------------------------------
// 4. Optional release signing in android/app/build.gradle (TASK-18-POLISH 3)
// ---------------------------------------------------------------------------

test('build.gradle uses optional external release signing and falls back to debug', () => {
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('System.getenv("MYAGENT_KEYSTORE_PROPS")'));
  assert.ok(gradle.includes('"MyAgent-Release-Key/keystore.properties"'));
  assert.ok(gradle.includes('new Properties()'));
  assert.ok(gradle.includes('storeFile file(releaseSigningProps.getProperty("storeFile"))'));
  assert.ok(gradle.includes('storePassword releaseSigningProps.getProperty("storePassword")'));
  assert.ok(gradle.includes('keyAlias releaseSigningProps.getProperty("keyAlias")'));
  assert.ok(gradle.includes('keyPassword releaseSigningProps.getProperty("keyPassword")'));
  assert.ok(gradle.includes('if (hasReleaseSigning)'));
  assert.ok(gradle.includes('signingConfig hasReleaseSigning ? signingConfigs.release : signingConfigs.debug'));
  assert.ok(gradle.includes('versionCode 37'));
  assert.ok(gradle.includes('versionName "1.8.7"'));
  // No password or key path is ever printed.
  assert.ok(!/println[^\n]*(storePassword|keyPassword|releaseKeystorePropsPath|keystore\.properties)/.test(gradle));
});
