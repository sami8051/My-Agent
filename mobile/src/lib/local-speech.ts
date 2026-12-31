// On-phone speech to text with TinyASR (TASK-19T).
// Pure rules, so Node tests can check every event kind of tinyasr.h
// (commit, replace, partial with open and tail, eou), session ids, the
// language choice, and what is sent on release, Done and Send.

export type SpeechLanguageChoice = 'auto' | 'fa' | 'en';
export type SpeechLanguage = 'fa' | 'en';

export const SPEECH_LANGUAGE_OPTIONS: ReadonlyArray<{ id: SpeechLanguageChoice; label: string }> = [
  { id: 'auto', label: 'Automatic' },
  { id: 'fa', label: 'Persian' },
  { id: 'en', label: 'English' },
];

export const SPEECH_PRIVACY_LINE = 'Speech is turned into text on this phone. The sound is not sent or stored.';
export const NO_SPEECH_MESSAGE = 'I did not hear any words.';

/** The candidates handed to tinylid_detect for Automatic. */
export const SPEECH_LANGUAGE_CANDIDATES = 'fa,en';

/** Persian uses fa.tzf, English en-fa.tzf. */
export function speechModelFor(language: SpeechLanguage): 'fa.tzf' | 'en-fa.tzf' {
  return language === 'en' ? 'en-fa.tzf' : 'fa.tzf';
}

export function isSpeechLanguageChoice(value: unknown): value is SpeechLanguageChoice {
  return value === 'auto' || value === 'fa' || value === 'en';
}

/**
 * The language a recognition uses. Automatic takes the tinylid result from
 * the first two seconds of speech; without a clear result Persian is used.
 */
export function resolveSpeechLanguage(choice: SpeechLanguageChoice, detected?: string | null): SpeechLanguage {
  if (choice === 'fa' || choice === 'en') return choice;
  const code = typeof detected === 'string' ? detected.trim().toLowerCase() : '';
  if (code === 'en' || code.startsWith('en-')) return 'en';
  if (code === 'fa' || code.startsWith('fa-')) return 'fa';
  return 'fa';
}

/** Every start has an id; ids only grow. */
export function nextSpeechSessionId(previous: number): number {
  const base = typeof previous === 'number' && Number.isFinite(previous) && previous > 0 ? Math.floor(previous) : 0;
  return base + 1;
}

/** True only for an event of the current start; a late event of an old start is ignored. */
export function speechEventIsCurrent(eventId: unknown, currentId: number): boolean {
  return (
    typeof eventId === 'number' &&
    Number.isFinite(eventId) &&
    typeof currentId === 'number' &&
    Number.isFinite(currentId) &&
    currentId > 0 &&
    eventId === currentId
  );
}

/** The text event kinds of tinyasr.h. */
export type SpeechTextEventKind = 'commit' | 'replace' | 'partial' | 'eou';

export interface SpeechTextEvent {
  /** The start this event belongs to. */
  id?: number;
  kind: SpeechTextEventKind;
  /** commit and replace: the words as one text. */
  text?: string;
  /** partial: the open words and the speculative tail. */
  open?: string;
  tail?: string;
  /** eou: the pause time in seconds and the end-of-turn probability. */
  at?: number;
  p?: number;
}

export interface SpeechTextState {
  /** Words of commit events, appended. */
  committed: string;
  /** Full-context replacement of a replace event; it supersedes committed. */
  replaced: string;
  /** Words of the last partial that are not final yet. */
  open: string;
  /** End-of-turn probability of the last eou event. */
  lastEou: number | null;
}

export const emptySpeechText: SpeechTextState = { committed: '', replaced: '', open: '', lastEou: null };

// Persian and common closing marks stay on the word before them.
const NO_SPACE_BEFORE = /^[،؛؟!.,:;)\]»…]/u;

/**
 * Joins speech parts with one space; closing punctuation stays on its word.
 * U+200C (the Persian half space) is kept unchanged.
 */
export function joinSpeechParts(...parts: Array<string | null | undefined>): string {
  let out = '';
  for (const raw of parts) {
    if (typeof raw !== 'string') continue;
    const part = raw.trim();
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    out = NO_SPACE_BEFORE.test(part) ? `${out}${part}` : `${out} ${part}`;
  }
  return out;
}

/** Settled words (committed, or replaced by full-context words) and the open words. */
export function speechParts(state: SpeechTextState): { settled: string; open: string; full: string } {
  const settled = joinSpeechParts(state.replaced || state.committed);
  const open = joinSpeechParts(state.open);
  return { settled, open, full: joinSpeechParts(settled, open) };
}

/** Applies one text event of tinyasr.h. Other kinds change nothing. */
export function applySpeechEvent(state: SpeechTextState, event: SpeechTextEvent | null | undefined): SpeechTextState {
  if (!event || typeof event !== 'object') return state;
  switch (event.kind) {
    case 'commit':
      return {
        ...state,
        committed: joinSpeechParts(state.replaced || state.committed, event.text),
        replaced: '',
        open: '',
      };
    case 'replace':
      return { ...state, replaced: typeof event.text === 'string' ? event.text.trim() : '', open: '' };
    case 'partial':
      return { ...state, open: joinSpeechParts(event.open, event.tail) };
    case 'eou': {
      const p = typeof event.p === 'number' && Number.isFinite(event.p) ? event.p : null;
      return { ...state, lastEou: p };
    }
    default:
      return state;
  }
}

/** Applies an event only when it belongs to the current start; late events of an old start are ignored. */
export function applySpeechEventForSession(
  state: SpeechTextState,
  currentId: number,
  event: SpeechTextEvent | null | undefined,
): SpeechTextState {
  if (event && event.id !== undefined && !speechEventIsCurrent(event.id, currentId)) return state;
  return applySpeechEvent(state, event);
}

/** The final words of an utterance: settled plus open. */
export function speechFinalText(state: SpeechTextState): string {
  return speechParts(state).full.trim();
}

/** Keeps the text already in the field and adds the spoken words after it. */
export function appendSpokenText(draft: string, spoken: string): string {
  const before = typeof draft === 'string' ? draft : '';
  const words = typeof spoken === 'string' ? spoken.trim() : '';
  if (!words) return before;
  if (!before.trim()) return words;
  return `${before.replace(/\s+$/u, '')} ${words}`;
}

export type SpeechFinishResult =
  | { kind: 'send'; text: string; message: null }
  | { kind: 'draft'; text: string; message: null }
  | { kind: 'empty'; text: null; message: string };

/**
 * What a finished recording does:
 * - release of a hold or hands-free Send: send the words as a normal text message;
 * - hands-free Done: put the text into the message field to read and correct;
 * - nothing recognised: the message "I did not hear any words." and nothing is sent.
 * Text already in the field stays in front of the spoken text.
 */
export function planSpeechFinish(input: {
  finalText: string;
  draft?: string;
  button?: 'done' | 'send';
}): SpeechFinishResult {
  const spoken = typeof input.finalText === 'string' ? input.finalText.trim() : '';
  if (!spoken) return { kind: 'empty', text: null, message: NO_SPEECH_MESSAGE };
  const combined = appendSpokenText(input.draft ?? '', spoken);
  if (input.button === 'done') return { kind: 'draft', text: combined, message: null };
  return { kind: 'send', text: combined, message: null };
}
