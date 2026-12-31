import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blockDirection,
  directionStyle,
  isPersianText,
  paragraphDirection,
  splitParagraphs,
} from '../src/lib/direction.ts';

test('latin text is left to right', () => {
  assert.equal(paragraphDirection('Hello there'), 'ltr');
  assert.deepEqual(directionStyle('Hello there'), { writingDirection: 'ltr', textAlign: 'left', rtl: false });
});

test('persian text is right to left', () => {
  const text = 'سلام، حال شما چطور است؟';
  assert.equal(paragraphDirection(text), 'rtl');
  assert.deepEqual(directionStyle(text), { writingDirection: 'rtl', textAlign: 'right', rtl: true });
  assert.equal(isPersianText(text), true);
});

test('arabic and hebrew are right to left', () => {
  assert.equal(paragraphDirection('مرحبا'), 'rtl');
  assert.equal(paragraphDirection('שלום'), 'rtl');
  assert.equal(isPersianText('Hello'), false);
});

test('the first strong character decides, numbers and punctuation are skipped', () => {
  assert.equal(paragraphDirection('2026 سلام'), 'rtl');
  assert.equal(paragraphDirection('123 Hello'), 'ltr');
  assert.equal(paragraphDirection('... سلام'), 'rtl');
  assert.equal(paragraphDirection('"Hello"'), 'ltr');
  assert.equal(paragraphDirection('!!! 123 ...'), 'ltr');
});

test('persian followed by latin stays right to left, latin followed by persian stays left to right', () => {
  assert.equal(paragraphDirection('سلام Hello'), 'rtl');
  assert.equal(paragraphDirection('Hello سلام'), 'ltr');
});

test('paragraphs are independent', () => {
  const text = 'Hello\n\nسلام دنیا\n\nGoodbye';
  const paragraphs = splitParagraphs(text);
  assert.equal(paragraphs.length, 3);
  assert.deepEqual(paragraphs.map(paragraphDirection), ['ltr', 'rtl', 'ltr']);
  assert.equal(blockDirection(text), 'ltr');
  assert.equal(blockDirection('سلام\n\nHello'), 'rtl');
});

test('windows and lone CR line breaks split paragraphs', () => {
  assert.deepEqual(splitParagraphs('a\r\n\r\nb\rc'), ['a', 'b\nc']);
});

test('emoji only text defaults to left to right', () => {
  assert.equal(paragraphDirection('😀😀'), 'ltr');
  assert.equal(directionStyle('').textAlign, 'left');
});
