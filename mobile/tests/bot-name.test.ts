import test from 'node:test';
import assert from 'node:assert/strict';
import { BOT_NAME_LIMIT, checkBotName, normalizeBotName } from '../src/lib/bot-name.ts';

test('a chat name is trimmed and spaces are collapsed', () => {
  assert.equal(normalizeBotName('  Cooking   club \n'), 'Cooking club');
  assert.deepEqual(checkBotName('  Cooking   club  '), { ok: true, name: 'Cooking club' });
});

test('an empty or blank name is refused', () => {
  for (const value of ['', '   ', '\n\t']) {
    const result = checkBotName(value);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, 'empty');
  }
});

test('the name limit is 24 characters after trimming', () => {
  assert.equal(BOT_NAME_LIMIT, 24);
  const exact = 'a'.repeat(BOT_NAME_LIMIT);
  assert.deepEqual(checkBotName(`  ${exact}  `), { ok: true, name: exact });
  const result = checkBotName('a'.repeat(BOT_NAME_LIMIT + 1));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, 'too_long');
});

test('persian names and punctuation are accepted', () => {
  assert.deepEqual(checkBotName('  آشپزی  خانه '), { ok: true, name: 'آشپزی خانه' });
  assert.deepEqual(checkBotName('Trip-plan!'), { ok: true, name: 'Trip-plan!' });
});
