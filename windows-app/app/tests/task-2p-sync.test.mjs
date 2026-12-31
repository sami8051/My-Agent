// TASK-2P B1: SYNC.md walks every row and fails when a row has neither "yes"
// in the In step column nor a plain reason in the missing column.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appRoot } from './helpers.mjs';

test('SYNC.md is a table where every row is in step or gives a reason', () => {
  const text = readFileSync(join(appRoot, 'SYNC.md'), 'utf8');
  const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('|'));
  assert.ok(lines.length >= 10, 'SYNC.md needs its table');
  const cells = (line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  const header = cells(lines.find((line, index) => index === 0 && false) ?? lines.find((line) => line.includes('In step')) ?? '');
  assert.ok(header.includes('Setting or state'), 'header must name Setting or state');
  const stepIndex = header.indexOf('In step');
  const missingIndex = header.findIndex((cell) => cell.startsWith('What is missing'));
  assert.ok(stepIndex >= 0, 'header must have an In step column');
  assert.ok(missingIndex >= 0, 'header must have a What is missing column');
  const rows = lines.filter((line) => !/^\|\s*-/.test(line.trim()) && !line.includes('In step'));
  assert.ok(rows.length >= 8, 'SYNC.md needs its rows');
  for (const row of rows) {
    const parts = cells(row);
    assert.equal(parts.length, header.length, `row has ${parts.length} cells, expected ${header.length}: ${row}`);
    const step = parts[stepIndex].toLowerCase();
    const reason = parts[missingIndex];
    assert.ok(
      step === 'yes' || reason.length > 0,
      `row has neither "yes" nor a reason: ${row}`,
    );
  }
  // Known phone-only storage names must all have a row.
  for (const name of ['Message drafts', 'Last opened chat', 'Spoken-reply choice', 'Ticks of the morning brief', 'Order of the library', 'Notification settings']) {
    assert.ok(text.includes(name), `SYNC.md is missing the row: ${name}`);
  }
});

test('SYNC.md keeps the per-device rows on purpose', () => {
  const text = readFileSync(join(appRoot, 'SYNC.md'), 'utf8');
  for (const row of ['Light or dark theme', 'Microphone and speaker', 'Notification permission', 'Screen lock', 'Sign-in keys', 'PC-only permissions']) {
    assert.ok(text.includes(row), `SYNC.md is missing the per-device row: ${row}`);
  }
  assert.match(text, /stays per device on purpose/i);
});
