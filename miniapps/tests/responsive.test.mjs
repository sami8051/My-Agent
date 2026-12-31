import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPage } from '../src/checks.mjs';
import { SHORT_EXAMPLE } from '../src/guide.mjs';
import { FIT_STYLE } from '../src/routes.mjs';

const page = (css, body = '') => `<!doctype html><html><head><style>${css}</style></head><body>${body}</body></html>`;
const refused = (html) => checkPage(html).some((text) => text.includes('must be responsive'));

test('a size that cannot fit a phone is refused with what to use instead', () => {
  for (const css of [
    '.a { width: 400px; }',
    'main{min-width:600px}',
    '.a { flex-basis: 480px }',
    '.g { grid-template-columns: 200px 200px; }',
    '.g { grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); }',
    '@media (max-width: 500px) { .a { width: 480px; } }',
    '@media (min-width: 700px) { .a { width: 600px; } } .b { width: 500px; }',
  ]) assert.equal(refused(page(css)), true, css);
  assert.equal(refused(page('', '<div style="width: 500px">x</div>')), true);
});

test('responsive pages pass', () => {
  for (const css of [
    'main { width: 100%; max-width: 520px; }',
    '.a { width: 48px; min-width: 0; border-width: 400px; --width: 900px; }',
    '.g { grid-template-columns: 48px minmax(0, 1fr) 48px; }',
    '.g { grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }',
    '@media (min-width: 700px) { .a { width: 600px; } .g { grid-template-columns: 300px 300px; } }',
    '@media (width >= 700px) { .a { width: 600px; } }',
    '/* width: 900px */ .a { color: red; }',
  ]) assert.equal(refused(page(css)), false, css);
  assert.deepEqual(checkPage(SHORT_EXAMPLE), []);
});

test('the shared fitting rules never outrank a rule of the app', () => {
  assert.match(FIT_STYLE, /^<style>(?::where\([^)]*\)\{[^}]*\})+<\/style>$/);
});
