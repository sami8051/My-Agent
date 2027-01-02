import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  SPEECH_LINE_HEIGHT,
  SPEECH_MAX_LINES,
  SPEECH_MIN_LINES,
  speechActionRowLabels,
  speechRowLayout,
  speechTextLines,
} from '../src/lib/speech-row.ts';

const composer = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'Composer.tsx'), 'utf8');

// --- 1. Expanding live text: 1 to 10 lines in English and Persian ----------

test('live speech text grows from 1 line to 10 lines in English and Persian', () => {
  assert.equal(SPEECH_MAX_LINES, 10);
  assert.equal(SPEECH_MIN_LINES, 1);
  assert.equal(SPEECH_MAX_LINES * SPEECH_LINE_HEIGHT, 250);

  assert.equal(speechRowLayout({ text: '' }).lines, 1);
  assert.equal(speechRowLayout({ text: '' }).height, SPEECH_LINE_HEIGHT);

  for (let lines = 1; lines <= 10; lines += 1) {
    const en = Array.from({ length: lines }, () => 'word').join('\n');
    const fa = Array.from({ length: lines }, () => 'کلمه').join('\n');
    assert.equal(speechTextLines(en), lines);
    assert.equal(speechTextLines(fa), lines);
    assert.equal(speechRowLayout({ text: en }).lines, lines);
    assert.equal(speechRowLayout({ text: fa }).lines, lines);
    assert.equal(speechRowLayout({ text: en }).height, lines * SPEECH_LINE_HEIGHT);
    assert.equal(speechRowLayout({ text: fa }).height, lines * SPEECH_LINE_HEIGHT);
  }

  const longEn = 'word '.repeat(120);
  const longFa = 'کلمه '.repeat(120);
  assert.ok(speechTextLines(longEn) > SPEECH_MAX_LINES);
  assert.ok(speechTextLines(longFa) > SPEECH_MAX_LINES);
  assert.equal(speechRowLayout({ text: longEn }).lines, 10);
  assert.equal(speechRowLayout({ text: longFa }).lines, 10);
  assert.equal(speechRowLayout({ text: longEn }).height, 250);
  assert.equal(speechRowLayout({ text: longFa }).height, 250);
});

// --- 2. Action row labels: Stop + Send, no Cancel or Done ------------------

test('speech action row labels have Stop and Send and never Cancel or Done', () => {
  for (const phase of ['starting', 'holding'] as const) {
    const holding = speechActionRowLabels({ phase, localSpeechMode: true });
    assert.equal(holding.showLevel, false);
    assert.equal(holding.showStop, true);
    assert.equal(holding.showSend, false);
    assert.equal(holding.showCancel, false);
    assert.equal(holding.showDone, false);
    assert.ok(holding.hint && holding.hint.length > 0);
  }
  for (const phase of ['handsfree', 'paused'] as const) {
    for (const localSpeechMode of [true, false]) {
      const rest = speechActionRowLabels({ phase, localSpeechMode });
      assert.equal(rest.showLevel, true);
      assert.equal(rest.showStop, true);
      assert.equal(rest.showSend, true);
      assert.equal(rest.showCancel, false);
      assert.equal(rest.showDone, false);
      assert.equal(rest.hint, null);
    }
  }
});

// --- 3. Composer structure -------------------------------------------------

test('recording row has no Cancel or Done buttons and keeps one touch owner', () => {
  assert.equal(composer.includes('accessibilityLabel="Cancel recording"'), false);
  assert.equal(composer.includes('accessibilityLabel="Done"'), false);
  assert.equal(/>\s*Cancel\s*</.test(composer), false);
  assert.equal(/>\s*Done\s*</.test(composer), false);
  assert.equal(composer.split('micPan.panHandlers').length - 1, 1, 'one touch owner only');
  assert.ok(composer.includes('never unmounts while recording'));
  assert.ok(composer.includes('micRowShown ? ('));
});

test('while micRowShown the right slot renders a Stop button and not <Mic', () => {
  const slotStart = composer.indexOf('{/* This view owns the touch and never unmounts while recording');
  const sendSlot = composer.indexOf('micSendShown ? (', slotStart);
  assert.ok(slotStart >= 0 && sendSlot > slotStart);
  const slot = composer.slice(slotStart, sendSlot);
  assert.ok(slot.includes('micRowShown ? ('));
  const stopIndex = slot.indexOf("'Stop recording'");
  const micIndex = slot.indexOf('<Mic ');
  assert.ok(stopIndex >= 0, 'Stop button is in the touch slot');
  assert.ok(micIndex > stopIndex, '<Mic is only in the idle branch after Stop');
  assert.ok(slot.slice(stopIndex, micIndex).includes('<Square size={16} color={colors.error} fill={colors.error} strokeWidth={2} />'));
  assert.ok(slot.slice(stopIndex, micIndex).includes(') : ('), 'idle microphone is the else branch');
  assert.ok(slot.includes("if (localSpeechRef.current) dispatchMic({ type: 'done' });"));
  assert.ok(slot.includes("else dispatchMic({ type: 'cancel' });"));
  assert.equal((composer.match(/<Mic /g) ?? []).length, 1);
  assert.equal((slot.match(/<Pressable/g) ?? []).length, 1, 'single Pressable never unmounts mid-press');
});

test('live dictated text is a growing ScrollView with RTL and open partial text', () => {
  assert.ok(composer.includes('appendSpokenText(draft, speechShown.settled)'));
  assert.ok(composer.includes('appendSpokenText(draft, speechShown.full)'));
  assert.ok(composer.includes('<ScrollView'));
  assert.ok(composer.includes('ref={speechScrollRef}'));
  assert.ok(composer.includes('nestedScrollEnabled'));
  assert.ok(composer.includes('keyboardShouldPersistTaps="handled"'));
  assert.ok(composer.includes('onContentSizeChange={() => speechScrollRef.current?.scrollToEnd({ animated: false })}'));
  assert.ok(composer.includes('maxHeight: SPEECH_MAX_LINES * SPEECH_LINE_HEIGHT'));
  assert.ok(composer.includes('opacity: 0.55'));
  assert.ok(composer.includes("'Listening…'"));
  assert.ok(composer.includes('Paused · ${formatTimer(rowDurationMs)}'));
  assert.ok(composer.includes('directionStyle(speechFullText)'));
  assert.ok(composer.includes('isPersianText(speechFullText)'));
  assert.ok(composer.includes("Platform.OS === 'android'"));
  assert.ok(composer.includes('writingDirection: speechDir.writingDirection'));
  assert.ok(composer.includes('textAlign: speechDir.textAlign'));
});

test('recording row bottom bar has the two groups with exact styles', () => {
  assert.ok(composer.includes('justifyContent: \'space-between\''));
  assert.ok(composer.includes('paddingHorizontal: spacing.sm'));
  assert.ok(composer.includes('paddingBottom: spacing.xs'));
  assert.ok(composer.includes('gap: spacing.sm'));
  assert.ok(composer.includes('gap: spacing.xs'));
  assert.ok(composer.includes('flexShrink: 0'));
  assert.ok(composer.includes('flexShrink: 1'));
  assert.ok(composer.includes('width: 10'));
  assert.ok(composer.includes('height: 10'));
  assert.ok(composer.includes('backgroundColor: mic.phase === \'paused\' ? colors.attention : colors.error'));
  assert.ok(composer.includes('micLevelBars('));
  assert.ok(composer.includes('formatTimer(rowDurationMs)'));
  assert.ok(composer.includes('backgroundColor: colors.surfaceSage'));
  assert.ok(composer.includes('accessibilityLabel="Send voice message"'));
  assert.ok(composer.includes('backgroundColor: colors.primary'));
  assert.ok(composer.includes('<ArrowUp size={22} color={colors.onPrimary} strokeWidth={1.75} />'));
  assert.ok(composer.includes('disabled={!voiceSendEnabled}'));
  assert.ok(composer.includes('opacity: !voiceSendEnabled ? 0.4'));
  assert.ok(composer.includes('const voiceSendEnabled = !localSpeechMode || Boolean(speechShown.full.trim() || draft.trim());'));
});

test('Stop with no words returns to idle without NO_SPEECH_MESSAGE; Send keeps it', () => {
  const doneStart = composer.indexOf('const doneRecording = useCallback');
  const doneEnd = composer.indexOf('// Effects the state machine asks for', doneStart);
  assert.ok(doneStart >= 0 && doneEnd > doneStart);
  const doneBlock = composer.slice(doneStart, doneEnd);
  assert.ok(!doneBlock.includes('setError(NO_SPEECH_MESSAGE)'));
  assert.ok(doneBlock.includes('setError(null)'));

  const sendStart = composer.indexOf('const sendRecording = useCallback');
  const sendEnd = composer.indexOf('const doneRecording = useCallback', sendStart);
  const sendBlock = composer.slice(sendStart, sendEnd);
  assert.ok(sendBlock.includes('setError(NO_SPEECH_MESSAGE)'));
});
