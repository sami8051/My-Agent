// Text direction helpers.
// Each paragraph is examined on its own: the first strong character decides
// whether the paragraph is left-to-right or right-to-left.

export type Direction = 'ltr' | 'rtl';

// Strong right-to-left letters: Hebrew, Arabic, Syriac, Thaana, NKo,
// Samaritan, Mandaic, Arabic Extended-A, Arabic Presentation Forms.
const STRONG_RTL =
  /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u07C0-\u07FF\u0800-\u083F\u0840-\u085F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

// Strong left-to-right letters: Latin, Greek, Cyrillic, Armenian, Georgian, CJK, Hangul, Indic.
const STRONG_LTR =
  /[A-Za-z\u00C0-\u02B8\u0370-\u03FF\u0400-\u052F\u0531-\u058F\u10A0-\u10FF\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7AF\u0900-\u0DFF]/;

/** True when the text contains Persian or Arabic-script letters. */
export function isPersianText(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text);
}

/** Finds the first strong character of a paragraph and returns its direction. */
export function paragraphDirection(text: string): Direction {
  for (const char of text) {
    if (STRONG_RTL.test(char)) return 'rtl';
    if (STRONG_LTR.test(char)) return 'ltr';
  }
  return 'ltr';
}

export function splitParagraphs(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs.length ? paragraphs : [''];
}

export interface DirectionStyle {
  writingDirection: Direction;
  textAlign: 'left' | 'right';
  rtl: boolean;
}

/** Writing direction and alignment for one paragraph or line. */
export function directionStyle(text: string): DirectionStyle {
  const direction = paragraphDirection(text);
  const rtl = direction === 'rtl';
  return { writingDirection: direction, textAlign: rtl ? 'right' : 'left', rtl };
}

/** Direction for a whole block of text, decided by its first strong character. */
export function blockDirection(text: string): Direction {
  const paragraphs = splitParagraphs(text);
  for (const paragraph of paragraphs) {
    for (const char of paragraph) {
      if (STRONG_RTL.test(char)) return 'rtl';
      if (STRONG_LTR.test(char)) return 'ltr';
    }
  }
  return 'ltr';
}
