// Speech row layout rules (TASK-19B 7). Pure numbers, so Node tests can check
// the height for 0, 1, 3 and 9 lines in Persian and English.

export const SPEECH_FONT_SIZE = 16;
export const SPEECH_LINE_HEIGHT = 25;
export const SPEECH_MAX_LINES = 10;
export const SPEECH_MIN_LINES = 1;
/** Width used by the tests: a common phone column minus field padding. */
export const SPEECH_DEFAULT_WIDTH = 300;

/** Average glyph width for the message font; Persian and English use the same box. */
export const SPEECH_CHAR_WIDTH = 8.8;

export interface SpeechRowLayout {
  /** Wrapped lines before the clamp (0 for empty text). */
  rawLines: number;
  /** Lines reserved on screen: 1 to 10. */
  lines: number;
  height: number;
  /** True when only the dot, the hint and Cancel show (finger still down). */
  holdingOnly: boolean;
}

function glyphWidth(char: string): number {
  if (char === '\u200C') return SPEECH_CHAR_WIDTH * 0.35; // half space
  if (char === ' ') return SPEECH_CHAR_WIDTH * 0.5;
  return SPEECH_CHAR_WIDTH;
}

/** Counts wrapped lines of text in the given width. Empty text counts 0 lines. */
export function speechTextLines(text: string, width = SPEECH_DEFAULT_WIDTH): number {
  const safeWidth = Math.max(1, width);
  if (!text) return 0;
  let lines = 1;
  let used = 0;
  for (const logical of text.split('\n')) {
    if (used > 0) {
      lines += 1;
      used = 0;
    }
    let segment = 0;
    for (const char of logical) {
      const w = glyphWidth(char);
      if (segment > 0 && segment + w > safeWidth) {
        lines += 1;
        segment = 0;
      }
      segment += w;
    }
    used = segment;
  }
  return lines;
}

/**
 * Layout of the words area and the action line. The words area starts one
 * line high and grows to ten lines, newest words visible at the bottom.
 */
export function speechRowLayout(input: {
  text: string;
  width?: number;
  phase?: 'starting' | 'holding' | 'handsfree' | 'paused';
}): SpeechRowLayout {
  const rawLines = speechTextLines(input.text ?? '', input.width ?? SPEECH_DEFAULT_WIDTH);
  const lines = Math.min(SPEECH_MAX_LINES, Math.max(SPEECH_MIN_LINES, rawLines));
  const holdingOnly = input.phase === 'starting' || input.phase === 'holding';
  return { rawLines, lines, height: lines * SPEECH_LINE_HEIGHT, holdingOnly };
}

/** The single bar below the words: dot and level left, Stop and Send right. */
export function speechActionRowLabels(input: {
  phase: 'starting' | 'holding' | 'handsfree' | 'paused';
  localSpeechMode: boolean;
}): {
  showLevel: boolean;
  showStop: boolean;
  showSend: boolean;
  showCancel: false;
  showDone: false;
  hint: string | null;
} {
  const holding = input.phase === 'starting' || input.phase === 'holding';
  if (holding) {
    return {
      showLevel: false,
      showStop: true,
      showSend: false,
      showCancel: false,
      showDone: false,
      hint: 'Release to send. Slide up for hands-free. Slide left to cancel.',
    };
  }
  const rest = input.phase === 'handsfree' || input.phase === 'paused';
  return {
    showLevel: true,
    showStop: true,
    showSend: rest,
    showCancel: false,
    showDone: false,
    hint: null,
  };
}
