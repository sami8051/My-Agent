import test from 'node:test';
import assert from 'node:assert/strict';

import { FSI, PDI, fitName, isolateBidi, ownerName, shortenNameEnd } from '../src/lib/bidi.ts';
import { deleteChatQuestion, bulkDeleteSummary } from '../src/lib/chat-delete.ts';
import { composerPlaceholder } from '../src/lib/chat-avatar.ts';
import { deleteFileQuestion } from '../src/lib/files.ts';

const PERSIAN = 'آشپزی خانگی';

test('ownerName wraps a name in bidi isolates and shortens at its own end', () => {
  assert.equal(ownerName(PERSIAN), `${FSI}${PERSIAN}${PDI}`);
  assert.equal(ownerName('  Trip planner  '), `${FSI}Trip planner${PDI}`);
  assert.equal(ownerName(''), '');
  assert.equal(ownerName(null), '');
  assert.equal(ownerName('   '), '');

  // Short at the end, in reading order, with one ellipsis.
  const long = 'خرید هفتگی برای خانه و مهمانی';
  const short = ownerName(long, 10);
  const inner = short.slice(1, -1);
  assert.equal(short[0], '\u2068');
  assert.equal(short[short.length - 1], '\u2069');
  assert.ok(Array.from(inner).length <= 10);
  assert.ok(inner.endsWith('…'));
  // The start is kept, not the end.
  assert.ok(long.startsWith(inner.slice(0, -1)));
  // A name that fits is untouched.
  assert.equal(ownerName('Notes', 20), `${FSI}Notes${PDI}`);
});

test('isolateBidi and shortenNameEnd handle empty and short text', () => {
  assert.equal(isolateBidi('  '), '');
  assert.equal(isolateBidi('abc'), `${FSI}abc${PDI}`);
  assert.equal(shortenNameEnd('abc', 5), 'abc');
  assert.equal(shortenNameEnd('abcdef', 4), 'abc…');
  assert.equal(shortenNameEnd('', 4), '');
});

test('names in English sentences carry isolates: message box, deletion questions', () => {
  assert.equal(composerPlaceholder(PERSIAN), `Message ${FSI}${PERSIAN}${PDI}`);
  assert.equal(composerPlaceholder(''), 'Message My Agent');

  const q = deleteChatQuestion(PERSIAN, false);
  assert.equal(q.title, `Delete “${FSI}${PERSIAN}${PDI}”?`);
  assert.ok(q.body.startsWith('It disappears from My Agent'));

  const fileQ = deleteFileQuestion('گزارش.pdf');
  assert.equal(fileQ.title, `Delete “${FSI}گزارش.pdf${PDI}”?`);

  const failed = bulkDeleteSummary([], [{ name: PERSIAN, reason: 'Try again.' }]);
  assert.ok(failed.includes(`${FSI}${PERSIAN}${PDI}:`));
});

test('a long Persian name is shortened to the width, with its first word whole', () => {
  const name = 'یک کارت تبریک زیبا برای سال نو';
  const narrow = fitName(name, 150, 16 * 1.3);
  assert.ok(narrow.startsWith('یک کارت') && narrow.endsWith('…'));
  assert.ok(narrow.length < fitName(name, 150, 16).length, 'larger letters, shorter name');
  assert.equal(fitName(name, 600, 16), name);
});
