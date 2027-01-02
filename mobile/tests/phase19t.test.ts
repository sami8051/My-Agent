import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  initialMicSession,
  micReducer,
  micShowsDone,
  micShowsSend,
  type MicEffect,
  type MicEvent,
  type MicSessionState,
} from '../src/lib/mic-session.ts';
import {
  NO_SPEECH_MESSAGE,
  SPEECH_LANGUAGE_CANDIDATES,
  SPEECH_LANGUAGE_OPTIONS,
  SPEECH_PRIVACY_LINE,
  appendSpokenText,
  applySpeechEvent,
  applySpeechEventForSession,
  emptySpeechText,
  isSpeechLanguageChoice,
  joinSpeechParts,
  nextSpeechSessionId,
  planSpeechFinish,
  resolveSpeechLanguage,
  speechEventIsCurrent,
  speechFinalText,
  speechModelFor,
  speechParts,
} from '../src/lib/local-speech.ts';
import { CHAT_FADE_GAP, chatBottomFadeHeight } from '../src/lib/bottom-bar.ts';
import { chatListEndPadding } from '../src/lib/chat-scroll.ts';

// ---------------------------------------------------------------------------
// 1. Text events of tinyasr.h: commit, replace, partial (open and tail), eou
// ---------------------------------------------------------------------------

test('speech words: commit appends, partial replaces the open words, replace supersedes committed, eou keeps the text', () => {
  let state = emptySpeechText;

  // partial: open + tail are not final yet and replace the previous partial.
  state = applySpeechEvent(state, { kind: 'partial', open: 'Hello', tail: 'wor' });
  assert.deepEqual(speechParts(state), { settled: '', open: 'Hello wor', full: 'Hello wor' });
  state = applySpeechEvent(state, { kind: 'partial', open: 'Hello world', tail: '' });
  assert.deepEqual(speechParts(state), { settled: '', open: 'Hello world', full: 'Hello world' });

  // commit: final words are appended and close the open part.
  state = applySpeechEvent(state, { kind: 'commit', text: 'Hello world.' });
  assert.deepEqual(speechParts(state), { settled: 'Hello world.', open: '', full: 'Hello world.' });
  state = applySpeechEvent(state, { kind: 'commit', text: 'How are you?' });
  assert.deepEqual(speechParts(state), { settled: 'Hello world. How are you?', open: '', full: 'Hello world. How are you?' });

  // partial again: committed words stay, only the open words change.
  state = applySpeechEvent(state, { kind: 'partial', open: 'Fine', tail: 'thanks' });
  assert.deepEqual(speechParts(state), {
    settled: 'Hello world. How are you?',
    open: 'Fine thanks',
    full: 'Hello world. How are you? Fine thanks',
  });

  // eou: ends the turn, the words stay.
  const beforeEou = speechParts(state);
  state = applySpeechEvent(state, { kind: 'eou', at: 3.1, p: 0.93 });
  assert.equal(state.lastEou, 0.93);
  assert.deepEqual(speechParts(state), beforeEou);
  state = applySpeechEvent(state, { kind: 'eou', at: 4, p: 0.2 });
  assert.equal(state.lastEou, 0.2, 'a cut-off sentence has a low end-of-turn probability');

  // replace at finish: full-context words supersede all committed words and close the open part.
  state = applySpeechEvent(state, { kind: 'replace', text: 'Hello world. How are you? Fine, thanks.' });
  assert.deepEqual(speechParts(state), {
    settled: 'Hello world. How are you? Fine, thanks.',
    open: '',
    full: 'Hello world. How are you? Fine, thanks.',
  });
  assert.equal(speechFinalText(state), 'Hello world. How are you? Fine, thanks.');

  // A later commit continues after the replaced words.
  state = applySpeechEvent(state, { kind: 'commit', text: 'See you.' });
  assert.equal(speechFinalText(state), 'Hello world. How are you? Fine, thanks. See you.');

  // Unknown kinds and empty events change nothing.
  const same = applySpeechEvent(state, { kind: 'language' as never, text: 'fa' } as never);
  assert.equal(same, state);
  assert.equal(applySpeechEvent(state, null), state);
});

test('speech words: joining keeps single spaces, punctuation on its word and the Persian half space U+200C', () => {
  assert.equal(joinSpeechParts('Hello', 'world'), 'Hello world');
  assert.equal(joinSpeechParts('Hello', '', '  ', null, undefined, 'world', '!'), 'Hello world!');
  assert.equal(joinSpeechParts('سلام', 'دنیا'), 'سلام دنیا');
  assert.equal(joinSpeechParts('سلام', '،', 'حال شما؟'), 'سلام، حال شما؟');

  // U+200C must arrive unchanged through every event kind and the final text.
  const zwnj = 'می\u200Cتوانم';
  assert.equal(zwnj.includes('\u200C'), true);
  let state = applySpeechEvent(emptySpeechText, { kind: 'partial', open: 'من', tail: zwnj });
  assert.equal(speechParts(state).open, `من ${zwnj}`);
  state = applySpeechEvent(state, { kind: 'commit', text: `من ${zwnj}` });
  assert.equal(speechParts(state).settled, `من ${zwnj}`);
  assert.equal(speechFinalText(state).includes('\u200C'), true);
  assert.equal(speechFinalText(state), `من ${zwnj}`);
  state = applySpeechEvent(state, { kind: 'replace', text: `ایمیل\u200Cهای من ${zwnj}` });
  assert.equal(speechFinalText(state), `ایمیل\u200Cهای من ${zwnj}`);
  assert.equal(speechFinalText(state).indexOf('\u200C') > 0, true);
});

// ---------------------------------------------------------------------------
// 2. Session ids: every start has an id; late events of an old start are ignored
// ---------------------------------------------------------------------------

test('speech ids: ids only grow and late events of an old start are ignored', () => {
  assert.equal(nextSpeechSessionId(0), 1);
  assert.equal(nextSpeechSessionId(1), 2);
  assert.equal(nextSpeechSessionId(41), 42);
  assert.equal(nextSpeechSessionId(Number.NaN), 1);
  assert.equal(nextSpeechSessionId(-7), 1);

  assert.equal(speechEventIsCurrent(2, 2), true);
  assert.equal(speechEventIsCurrent(1, 2), false, 'late event of an old start');
  assert.equal(speechEventIsCurrent(2, 0), false, 'no running start');
  assert.equal(speechEventIsCurrent('2', 2), false);
  assert.equal(speechEventIsCurrent(undefined, 2), false);

  const live = applySpeechEvent(emptySpeechText, { kind: 'commit', text: 'سلام' });
  // A late event of start 1 (commit "old") must not change the text of start 2.
  const ignored = applySpeechEventForSession(live, 2, { id: 1, kind: 'commit', text: 'old' });
  assert.equal(ignored, live);
  const ignoredFinal = applySpeechEventForSession(live, 2, { id: 1, kind: 'replace', text: 'stale' });
  assert.equal(ignoredFinal, live);
  // An event of the current start applies.
  const applied = applySpeechEventForSession(live, 2, { id: 2, kind: 'partial', open: 'خوب', tail: 'م' });
  assert.equal(speechParts(applied).full, 'سلام خوب م');
});

// ---------------------------------------------------------------------------
// 3. Language choice: Automatic (tinylid), Persian, English
// ---------------------------------------------------------------------------

test('language choice: Automatic, Persian and English with the right model files', () => {
  assert.deepEqual(
    SPEECH_LANGUAGE_OPTIONS.map((option) => option.label),
    ['Automatic', 'Persian', 'English'],
  );
  assert.deepEqual(
    SPEECH_LANGUAGE_OPTIONS.map((option) => option.id),
    ['auto', 'fa', 'en'],
  );
  assert.equal(isSpeechLanguageChoice('auto'), true);
  assert.equal(isSpeechLanguageChoice('fa'), true);
  assert.equal(isSpeechLanguageChoice('en'), true);
  assert.equal(isSpeechLanguageChoice('de'), false);
  assert.equal(isSpeechLanguageChoice(null), false);

  // Persian uses fa.tzf, English en-fa.tzf.
  assert.equal(speechModelFor('fa'), 'fa.tzf');
  assert.equal(speechModelFor('en'), 'en-fa.tzf');
  // tinylid is asked between Persian and English only.
  assert.equal(SPEECH_LANGUAGE_CANDIDATES, 'fa,en');

  // Automatic follows tinylid; without a clear result Persian is used.
  assert.equal(resolveSpeechLanguage('auto', 'fa'), 'fa');
  assert.equal(resolveSpeechLanguage('auto', 'en'), 'en');
  assert.equal(resolveSpeechLanguage('auto', 'EN'), 'en');
  assert.equal(resolveSpeechLanguage('auto', 'fa-IR'), 'fa');
  assert.equal(resolveSpeechLanguage('auto', null), 'fa');
  assert.equal(resolveSpeechLanguage('auto', ''), 'fa');
  assert.equal(resolveSpeechLanguage('auto', 'nospeech'), 'fa');
  // A fixed choice ignores the detector.
  assert.equal(resolveSpeechLanguage('fa', 'en'), 'fa');
  assert.equal(resolveSpeechLanguage('en', 'fa'), 'en');

  assert.equal(SPEECH_PRIVACY_LINE, 'Speech is turned into text on this phone. The sound is not sent or stored.');
  assert.equal(NO_SPEECH_MESSAGE, 'I did not hear any words.');
});

// ---------------------------------------------------------------------------
// 4. What is sent on release, Done and Send; empty result
// ---------------------------------------------------------------------------

test('release, Done and Send: hold release sends, Done puts the text in the field, Send sends at once, text in the field stays first', () => {
  // Release of a hold: the spoken words are sent as a normal text message.
  assert.deepEqual(planSpeechFinish({ finalText: ' سلام ', draft: '' }), {
    kind: 'send',
    text: 'سلام',
    message: null,
  });
  assert.deepEqual(planSpeechFinish({ finalText: 'Hello', draft: 'My note' }), {
    kind: 'send',
    text: 'My note Hello',
    message: null,
  });

  // Hands-free Send: sends at once, text already in the field is added after it.
  assert.deepEqual(planSpeechFinish({ finalText: 'سلام', draft: 'یادداشت', button: 'send' }), {
    kind: 'send',
    text: 'یادداشت سلام',
    message: null,
  });

  // Hands-free Done: puts the text into the field to read and correct; nothing is sent.
  assert.deepEqual(planSpeechFinish({ finalText: 'Hello', draft: 'My note', button: 'done' }), {
    kind: 'draft',
    text: 'My note Hello',
    message: null,
  });
  assert.deepEqual(planSpeechFinish({ finalText: 'Hello', draft: '   ', button: 'done' }), {
    kind: 'draft',
    text: 'Hello',
    message: null,
  });

  // The text in the field is kept exactly, the spoken words come after it.
  assert.equal(appendSpokenText('دستور من', 'برای امروز'), 'دستور من برای امروز');
  assert.equal(appendSpokenText('', 'only spoken'), 'only spoken');
  assert.equal(appendSpokenText('keep me', '   '), 'keep me');
  assert.equal(appendSpokenText('line one\n', 'line two'), 'line one line two');
});

test('nothing recognised: the message "I did not hear any words." and nothing is sent or put in the field', () => {
  for (const finalText of ['', '   ', '\n\t']) {
    for (const button of [undefined, 'done', 'send'] as const) {
      const plan = planSpeechFinish({ finalText, draft: 'keep', button });
      assert.deepEqual(plan, { kind: 'empty', text: null, message: NO_SPEECH_MESSAGE });
    }
  }
});

// ---------------------------------------------------------------------------
// 5. Microphone state machine with Done (19C and 19D tests still pass)
// ---------------------------------------------------------------------------

function replay(events: MicEvent[], start: MicSessionState = initialMicSession) {
  let state = start;
  const effects: MicEffect[] = [];
  for (const event of events) {
    const result = micReducer(state, event);
    state = result.state;
    effects.push(...result.effects);
  }
  return { state, effects };
}

test('microphone: Done puts hands-free words into the field and returns to idle, also from paused', () => {
  const tap = replay([
    { type: 'pressIn', at: 0 },
    { type: 'started' },
    { type: 'release', at: 100 },
  ]);
  assert.equal(tap.state.phase, 'handsfree');
  assert.equal(micShowsDone(tap.state), true);
  assert.equal(micShowsSend(tap.state), true);
  const done = micReducer(tap.state, { type: 'done' });
  assert.equal(done.state.phase, 'idle');
  assert.deepEqual(done.effects, ['done']);

  // Paused after an interruption: Done and Send are both offered.
  const paused = replay([
    { type: 'pressIn', at: 0 },
    { type: 'started' },
    { type: 'interrupt', durationMs: 3200 },
  ]);
  assert.equal(paused.state.phase, 'paused');
  assert.equal(micShowsDone(paused.state), true);
  const donePaused = micReducer(paused.state, { type: 'done' });
  assert.equal(donePaused.state.phase, 'idle');
  assert.deepEqual(donePaused.effects, ['done']);

  // Done does nothing while the finger still holds the microphone.
  const holding = replay([
    { type: 'pressIn', at: 0 },
    { type: 'started' },
  ]);
  assert.equal(micShowsDone(holding.state), false);
  const ignored = micReducer(holding.state, { type: 'done' });
  assert.equal(ignored.state.phase, 'holding');
  assert.deepEqual(ignored.effects, ['none']);
  // Release of a hold still sends.
  const released = micReducer(holding.state, { type: 'release', at: 2400 });
  assert.equal(released.state.phase, 'idle');
  assert.deepEqual(released.effects, ['send']);
});

// ---------------------------------------------------------------------------
// 6. Composer: live words in the row, Done and Send, old way only as fallback
// ---------------------------------------------------------------------------

test('Composer uses on-phone speech: live words up to 10 lines, paler open words, RTL, Stop and Send, PC fallback kept', () => {
  const composer = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'Composer.tsx'), 'utf8');
  assert.ok(composer.includes('localSpeechModule()'));
  assert.ok(composer.includes('isLocalSpeechAvailable()'));
  assert.ok(composer.includes('speechModule.start({ language })'));
  assert.ok(composer.includes('planSpeechFinish({ finalText, draft: chat.draft, button: \'send\' })'));
  assert.ok(composer.includes('planSpeechFinish({ finalText, draft: chat.draft, button: \'done\' })'));
  assert.ok(composer.includes('NO_SPEECH_MESSAGE'));
  assert.ok(composer.includes('setDraft(plan.text ?? \'\')'), 'Done puts the words into the field');
  assert.ok(composer.includes('await sendText({ text: plan.text ?? \'\', replyToId: replyTo })'), 'Send uses the normal text message path');
  // Live words: up to ten lines in a growing ScrollView, RTL by text, open words paler.
  assert.ok(composer.includes('speechRowLayout'));
  assert.ok(composer.includes('<ScrollView'));
  assert.ok(composer.includes('maxHeight: SPEECH_MAX_LINES * SPEECH_LINE_HEIGHT'));
  assert.ok(composer.includes('nestedScrollEnabled'));
  assert.ok(composer.includes('keyboardShouldPersistTaps="handled"'));
  assert.ok(composer.includes('scrollToEnd({ animated: false })'));
  assert.ok(composer.includes('opacity: 0.55'));
  assert.ok(composer.includes('writingDirection: speechDir.writingDirection'));
  assert.ok(composer.includes('isPersianText(speechFullText) ? fonts.persian : fonts.body'));
  // Stop button and Send button.
  assert.ok(composer.includes("'Stop recording'") || composer.includes('accessibilityLabel="Stop recording"'));
  assert.ok(composer.includes("dispatchMic({ type: 'done' })"));
  // The old way (sound to the PC) is still there for devices without the module.
  assert.ok(composer.includes('await sendVoice('));
  assert.ok(composer.includes('Your PC has no speech to text'));
  // The debug WAV feed never appears in the app source.
  assert.ok(!composer.includes('asr-test'));
  // A late event of an old start is ignored.
  assert.ok(composer.includes('speechEventIsCurrent'));
  assert.ok(composer.includes('applySpeechEventForSession'));
});

// ---------------------------------------------------------------------------
// 7. Settings "Voice", licences, version
// ---------------------------------------------------------------------------

test('Settings has a Voice section with Automatic, Persian, English and the privacy line; About and Licences name TinyASR and Silero VAD', () => {
  const settings = fs.readFileSync(path.join(process.cwd(), 'src', 'app', 'settings.tsx'), 'utf8');
  assert.ok(settings.includes('<Heading>Voice</Heading>'));
  assert.ok(settings.includes('SPEECH_LANGUAGE_OPTIONS.map'));
  assert.ok(settings.includes('SPEECH_PRIVACY_LINE'));
  assert.ok(settings.includes("router.push('/licences')"));
  assert.ok(settings.includes('TINYASR_NOTICE'));
  assert.ok(settings.includes('Silero VAD'));

  const licences = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'licences.ts'), 'utf8');
  assert.ok(licences.includes('TinyASR'));
  assert.ok(licences.includes('Apache License 2.0'));
  assert.ok(licences.includes('Version 2.0, January 2004'));
  assert.ok(licences.includes('Silero VAD'));
  assert.ok(licences.includes('MIT License'));
  assert.ok(licences.includes('Permission is hereby granted, free of charge'));
  const screen = fs.readFileSync(path.join(process.cwd(), 'src', 'app', 'licences.tsx'), 'utf8');
  assert.ok(screen.includes('SPEECH_LICENCES.map'));

  const appJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'app.json'), 'utf8')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.9');
  assert.equal(appJson.expo.android.versionCode, 49);
  const gradle = fs.readFileSync(path.join(process.cwd(), 'android', 'app', 'build.gradle'), 'utf8');
  assert.ok(gradle.includes('versionCode 49'));
  assert.ok(gradle.includes('versionName "1.9.9"'));
});

// ---------------------------------------------------------------------------
// 8. Native module sources: JNI, Kotlin, CMake, assets
// ---------------------------------------------------------------------------

const moduleRoot = path.join(process.cwd(), 'modules', 'tiny-asr');
const readModule = (...parts: string[]) => fs.readFileSync(path.join(moduleRoot, ...parts), 'utf8');

test('native module tiny-asr: autolinked Expo module, static library, 16 KB pages, UTF-8 bytes across JNI', () => {
  const config = JSON.parse(readModule('expo-module.config.json')) as { android: { modules: string[] } };
  assert.deepEqual(config.android.modules, ['expo.modules.tinyasr.TinyAsrModule']);
  assert.ok(fs.existsSync(path.join(moduleRoot, 'package.json')));

  const cmake = readModule('android', 'src', 'main', 'cpp', 'CMakeLists.txt');
  assert.ok(cmake.includes('-Wl,-z,max-page-size=16384'));
  assert.ok(cmake.includes('libtinyasr.a'));
  assert.ok(cmake.includes('${ANDROID_ABI}'));

  const jni = readModule('android', 'src', 'main', 'cpp', 'tinyasr_jni.c');
  assert.ok(jni.includes('tinyasr_load_file'));
  assert.ok(jni.includes('tinyasr_set_para_file'));
  assert.ok(jni.includes('tinyasr_set_threads'));
  assert.ok(jni.includes('tinyasr_session_new'));
  assert.ok(jni.includes('tinyasr_session_push'));
  assert.ok(jni.includes('tinyasr_session_finish'));
  assert.ok(jni.includes('tinylid_detect'));
  assert.ok(jni.includes('pin_to_big_cores'));
  assert.ok(jni.includes('sched_setaffinity'));
  // UTF-8 JSON goes across as bytes, never through NewStringUTF (Modified UTF-8).
  assert.ok(!jni.includes('NewStringUTF'));
  assert.ok(jni.includes('NewByteArray'));
  assert.ok(jni.includes('SetByteArrayRegion'));
  assert.ok(jni.includes('GetByteArrayRegion'));

  const native = readModule('android', 'src', 'main', 'java', 'expo', 'modules', 'tinyasr', 'TinyAsrNative.kt');
  assert.ok(native.includes('external fun enginePrepare'));
  assert.ok(native.includes('external fun sessionPush'));
  assert.ok(native.includes('external fun sessionFinish'));

  const kotlin = readModule('android', 'src', 'main', 'java', 'expo', 'modules', 'tinyasr', 'TinyAsrModule.kt');
  assert.ok(kotlin.includes('Name("TinyAsr")'));
  assert.ok(kotlin.includes('Events("level", "text", "error", "interrupted")'));
  assert.ok(kotlin.includes('Function("isAvailable")'));
  assert.ok(kotlin.includes('AsyncFunction("start")'));
  assert.ok(kotlin.includes('AsyncFunction("stop")'));
  assert.ok(kotlin.includes('AsyncFunction("cancel")'));
  assert.ok(kotlin.includes('HandlerThread("TinyAsrWorker")'));
  assert.ok(kotlin.includes('private const val UNLOAD_DELAY_MS = 5 * 60_000L'));
  assert.ok(kotlin.includes('ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW'));
  assert.ok(kotlin.includes('OnActivityEntersBackground'));
  assert.ok(kotlin.includes('OnDestroy'));

  const sources = readModule('android', 'src', 'main', 'java', 'expo', 'modules', 'tinyasr', 'SampleSources.kt');
  assert.ok(sources.includes('AudioRecord('));
  assert.ok(sources.includes('MediaRecorder.AudioSource.VOICE_RECOGNITION'));
  assert.ok(sources.includes('AudioFormat.CHANNEL_IN_MONO'));
  assert.ok(sources.includes('internal const val SAMPLE_RATE = 16000'));
  assert.ok(sources.includes('AudioFormat.ENCODING_PCM_16BIT'));

  const store = readModule('android', 'src', 'main', 'java', 'expo', 'modules', 'tinyasr', 'ModelStore.kt');
  assert.ok(store.includes('.tmp'));
  assert.ok(store.includes('renameTo(target)'));
  assert.ok(store.includes('MODEL_VERSION'));
  assert.ok(store.includes('target.length() == expected'));
  assert.ok(store.includes('"fa.tzf"') && store.includes('"en-fa.tzf"') && store.includes('"silero_vad.onnx"'));
  assert.ok(store.includes('"tinypar.tpar"') && store.includes('"tinylid.bin"'));

  const moduleGradle = readModule('android', 'build.gradle');
  assert.ok(moduleGradle.includes("abiFilters 'arm64-v8a', 'x86_64'"));
  assert.ok(moduleGradle.includes('sourceSets'));
  assert.ok(moduleGradle.includes('models'));
  assert.ok(moduleGradle.includes("buildConfigField 'boolean', 'ASR_TEST'"));

  // The models are app assets and are stored uncompressed.
  const appGradle = fs.readFileSync(path.join(process.cwd(), 'android', 'app', 'build.gradle'), 'utf8');
  assert.ok(appGradle.includes('noCompress += ["tzf", "onnx", "tpar", "bin"]'));
  for (const model of ['fa.tzf', 'en-fa.tzf', 'silero_vad.onnx', 'tinypar.tpar', 'tinylid.bin']) {
    assert.ok(fs.existsSync(path.join(process.cwd(), 'third_party', 'tinyasr', 'models', model)), `${model} is present`);
  }
  const proguard = fs.readFileSync(path.join(process.cwd(), 'android', 'app', 'proguard-rules.pro'), 'utf8');
  assert.ok(proguard.includes('-keep,allowoptimization class expo.modules.tinyasr.TinyAsrModule { *; }'));
  assert.ok(proguard.includes('-keep,allowoptimization class expo.modules.tinyasr.TinyAsrNative { *; }'));
});

// ---------------------------------------------------------------------------
// 9. Debug-only WAV feed: only in a build with EXPO_PUBLIC_ASR_TEST=1
// ---------------------------------------------------------------------------

test('asr test feed: only under EXPO_PUBLIC_ASR_TEST=1, default false, no trace in JS', () => {
  const moduleGradle = readModule('android', 'build.gradle');
  assert.ok(moduleGradle.includes("providers.environmentVariable('EXPO_PUBLIC_ASR_TEST')"));
  assert.ok(moduleGradle.includes("buildConfigField 'boolean', 'ASR_TEST', asrTestBuild ? 'true' : 'false'"));
  const kotlin = readModule('android', 'src', 'main', 'java', 'expo', 'modules', 'tinyasr', 'TinyAsrModule.kt');
  assert.ok(kotlin.includes('if (BuildConfig.ASR_TEST) {'));
  assert.ok(kotlin.includes('AsrTestFeed.open(ctx)'));
  assert.ok(!kotlin.includes('asr-test.wav'));
  const stub = readModule('android', 'src', 'main', 'java', 'expo', 'modules', 'tinyasr', 'AsrTestFeed.kt');
  assert.ok(stub.includes('Class.forName("expo.modules.tinyasr.AsrTestFeedImplKt")'));
  assert.ok(!stub.includes('asr-test') && !stub.includes('WavSource'));
  const impl = readModule('android', 'src', 'asrTest', 'java', 'expo', 'modules', 'tinyasr', 'AsrTestFeedImpl.kt');
  assert.ok(impl.includes('files/asr-test.wav'));
  assert.ok(impl.includes('class WavSource'));
  assert.ok(impl.includes('fun open(ctx: Context): SampleSource = WavSource(openTestWav(ctx))'));
  assert.ok(moduleGradle.includes("srcDirs += ['src/asrTest/java']"));
  // src/asrTest is added only under EXPO_PUBLIC_ASR_TEST=1.
  assert.ok(/if \(asrTestBuild\) \{[^}]*srcDirs \+= \['src\/asrTest\/java'\]/.test(moduleGradle));
  const proguardRules = fs.readFileSync(path.join(process.cwd(), 'android', 'app', 'proguard-rules.pro'), 'utf8');
  assert.ok(proguardRules.includes('-keep class expo.modules.tinyasr.AsrTestFeedImplKt'));
  assert.ok(!/BuildConfig\.ASR_TEST\s*=\s*true|ASR_TEST.*true\s*;/.test(kotlin));

  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(path.join(process.cwd(), 'src'))) {
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(!source.includes('asr-test'), `${file} must not carry the debug WAV feed`);
  }
});

// Minimal ZIP reader so the APK checks read the real built files (method 0 stored, method 8 deflate).
interface ZipEntry {
  name: string;
  method: number;
  data: Buffer;
}

function readZip(file: string): ZipEntry[] {
  const buffer = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) throw new Error('Bad central directory');
    const method = buffer.readUInt16LE(pointer + 10);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.toString('utf8', pointer + 46, pointer + 46 + nameLength);
    pointer += 46 + nameLength + extraLength + commentLength;

    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw);
    entries.push({ name, method, data });
  }
  return entries;
}

function apkBuilt(file: string): boolean {
  return fs.existsSync(file) && fs.statSync(file).size > 1_000_000;
}

const releaseApk = path.join(process.cwd(), 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const testApk = path.join(process.cwd(), 'android', 'app', 'build', 'asr-test.apk');

test('APK: the normal release build has no debug WAV feed, the test build has it, and the module is kept by R8', () => {
  if (!apkBuilt(releaseApk)) return; // The check runs once the release APK exists.
  assert.equal(apkBuilt(testApk), true, 'android/app/build/asr-test.apk is built');
  const release = readZip(releaseApk);
  const testEntries = readZip(testApk);

  const containsString = (entries: ZipEntry[], needle: string): boolean =>
    entries.some((entry) => /classes.*\.dex$/.test(entry.name) && entry.data.includes(Buffer.from(needle, 'utf8')));

  // The debug WAV feed exists only in the test build.
  assert.equal(containsString(release, 'asr-test.wav'), false, 'no asr-test.wav in the normal release build');
  assert.equal(containsString(testEntries, 'asr-test.wav'), true, 'the test build reads files/asr-test.wav');

  // The Expo module class is in the APK and survived R8.
  const moduleClass = Buffer.from('modules/tinyasr/TinyAsrModule;', 'utf8');
  assert.ok(release.some((entry) => /classes.*\.dex$/.test(entry.name) && entry.data.includes(moduleClass)));
  assert.ok(release.some((entry) => /classes.*\.dex$/.test(entry.name) && entry.data.includes(Buffer.from('modules/tinyasr/TinyAsrNative;', 'utf8'))));

  // The native JNI library is in both ABIs with 16 KB page alignment.
  for (const abi of ['arm64-v8a', 'x86_64']) {
    const lib = release.find((entry) => entry.name === `lib/${abi}/libtinyasr_jni.so`);
    assert.ok(lib, `libtinyasr_jni.so for ${abi}`);
  }
  for (const abi of ['arm64-v8a', 'x86_64']) {
    const so = release.find((entry) => entry.name === `lib/${abi}/libtinyasr_jni.so`)!;
    // ELF64 program headers: every PT_LOAD segment has 16 KB alignment (0x4000).
    const phoff = Number(so.data.readBigUInt64LE(32));
    const phentsize = so.data.readUInt16LE(54);
    const phnum = so.data.readUInt16LE(56);
    let minLoadAlign = Number.MAX_SAFE_INTEGER;
    let loads = 0;
    for (let i = 0; i < phnum; i += 1) {
      const off = phoff + i * phentsize;
      if (so.data.readUInt32LE(off) === 1) {
        loads += 1;
        minLoadAlign = Math.min(minLoadAlign, Number(so.data.readBigUInt64LE(off + 48)));
      }
    }
    assert.ok(loads > 0, `${abi} has loadable segments`);
    assert.ok(minLoadAlign >= 0x4000, `${abi} 16 KB page alignment, got ${minLoadAlign}`);
  }

  // Models are app assets, stored uncompressed (method 0).
  for (const model of ['fa.tzf', 'en-fa.tzf', 'silero_vad.onnx', 'tinypar.tpar', 'tinylid.bin']) {
    const entry = release.find((item) => item.name === `assets/${model}`);
    assert.ok(entry, `assets/${model} is in the APK`);
    assert.equal(entry!.method, 0, `assets/${model} is stored uncompressed`);
  }
});

// ---------------------------------------------------------------------------
// 10. Small fix: the last lines of the chat stay readable with the keyboard open and closed
// ---------------------------------------------------------------------------

test('chat fade: ends right above the measured message field, so the last line is never under it (keyboard open or closed)', () => {
  assert.equal(CHAT_FADE_GAP, 8);
  assert.equal(chatBottomFadeHeight(120), 128);
  assert.equal(chatBottomFadeHeight(66), 74, 'keyboard open: field is shorter, the fade is shorter too');
  assert.equal(chatBottomFadeHeight(0), 8);
  assert.equal(chatBottomFadeHeight(-50), 8, 'negative heights never shrink the fade');
  // The list ends exactly where the fade goes to clear: the last line sits above it.
  for (const field of [66, 120, 150]) {
    assert.equal(chatListEndPadding(field), chatBottomFadeHeight(field));
  }
  const fade = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'BottomFade.tsx'), 'utf8');
  assert.ok(fade.includes('height?: number'));
  assert.ok(fade.includes('solidHeight?: number'));
  assert.ok(fade.includes('bottom: 0'));
  const index = fs.readFileSync(path.join(process.cwd(), 'src', 'app', '(tabs)', 'index.tsx'), 'utf8');
  assert.ok(index.includes('<BottomFade height={chatBottomFadeHeight(bottomHeight)} solidHeight={bottomHeight} />'));
  assert.ok(index.includes("import { chatBottomFadeHeight } from '../../lib/bottom-bar'"));
});
