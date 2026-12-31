// TASK-2M: the opening and setup screens show the clay logo (body and ball
// pictures from brand/opening-mark.json) instead of the old ring, in light and
// dark. The build copies the json into the source and the tests look at the
// built opening page, setup script and startup chunk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { appRoot, nodDir } from './helpers.mjs';

const RING = /\br\s*[=:]\s*["'`]10["'`]/;

test('the source draws the opening logo from the two pictures and has no ring', () => {
  const motion = readFileSync(join(nodDir(), 'src', 'web', 'ui', 'motion.tsx'), 'utf8');
  assert.match(motion, /import openingMark from '\.\/opening-mark\.json';/);
  assert.match(motion, /className="ob-glyph-body"/);
  assert.match(motion, /openingMark\.body\.href/);
  assert.match(motion, /openingMark\.ball\.href/);
  assert.doesNotMatch(motion, RING, 'the ring circle is still in motion.tsx');
  assert.doesNotMatch(motion, /stroke="currentColor"/, 'the glyph still uses a theme stroke');
  const css = readFileSync(join(nodDir(), 'src', 'web', 'ui', 'motion.css'), 'utf8');
  assert.match(css, /\.ob-glyph-bounce > \.ob-glyph-body,/);
  assert.match(css, /\.ob-glyph-bounce > \.ob-glyph-body \{/);
  assert.doesNotMatch(css, /\.ob-glyph-bounce > circle/);
  const copy = join(nodDir(), 'src', 'web', 'ui', 'opening-mark.json');
  assert.equal(existsSync(copy), true, 'the build did not copy brand/opening-mark.json into the source');
  assert.deepEqual(
    JSON.parse(readFileSync(copy, 'utf8')),
    JSON.parse(readFileSync(join(appRoot, 'brand', 'opening-mark.json'), 'utf8')),
  );
});

test('the built opening pages, setup script and startup chunk have the clay logo and no ring', () => {
  const packagedUi = join(
    nodDir(),
    'dist',
    'windows',
    'My Agent-win32-x64',
    'resources',
    'app',
    'ui',
  );
  const files = [
    join(nodDir(), 'dist', 'desktop-ui', 'index.html'),
    join(nodDir(), 'dist', 'desktop-ui', 'setup.js'),
    join(packagedUi, 'index.html'),
    join(packagedUi, 'setup.js'),
  ];
  const assets = join(nodDir(), 'dist', 'web', 'assets');
  for (const name of readdirSync(assets)) {
    if (/^startup-.*\.js$/.test(name)) files.push(join(assets, name));
  }
  assert.ok(files.some((file) => /startup-.*\.js$/.test(file)), 'no startup chunk was built');
  for (const file of files) {
    assert.equal(existsSync(file), true, `missing built file: ${file}`);
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, RING, `${file} still has the old ring`);
    assert.equal(text.includes('ob-glyph-body'), true, `${file} has no clay logo body`);
  }
});
