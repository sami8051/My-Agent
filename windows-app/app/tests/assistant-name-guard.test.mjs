// Guard: a text the assistant or the app says must not call it Nod.
// Scans the prepared Nod source texts (runtime, server, apps, providers, ui)
// and fails on the word "Nod" outside rebrand/exceptions.txt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { appRoot, nodDir } from './helpers.mjs';

const ROOTS = ['src/runtime', 'src/server', 'src/apps', 'src/providers', 'src/web', 'desktop/ui'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.mjs', '.cjs', '.js', '.jsx', '.md', '.json', '.html']);
const SKIP = /(?:^|\/)(?:node_modules|dist|tests?|\.local|licenses)(?:\/|$)/;
const WORD_NOD = /(?<![\w.-])Nod(?![\w.-])/;

function globToRegExp(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

async function loadExceptions() {
  const text = await readFile(join(appRoot, 'rebrand', 'exceptions.txt'), 'utf8');
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [file, pattern, ...reason] = line.split('\t');
      if (!file || !pattern || !reason.join(' ').trim())
        throw new Error(`rebrand/exceptions.txt: exception without file, pattern or reason: ${line}`);
      return { file: globToRegExp(file.trim()), text: new RegExp(pattern.trim()) };
    });
}

// Comments are not texts the assistant or the app says.
function isComment(line) {
  const trimmed = line.trim();
  return /^(?:\/\/|\/\*|\*|\{\/\*)/.test(trimmed);
}

async function collectFiles(root) {
  const files = [];
  async function walk(directory) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = join(directory, entry.name);
      const rel = relative(nodDir(), full).replaceAll('\\', '/');
      if (SKIP.test(rel)) continue;
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && EXTENSIONS.has(extname(entry.name).toLowerCase())) files.push(full);
    }
  }
  await walk(join(nodDir(), root));
  return files;
}

test('no text the assistant or the app says calls it Nod', async () => {
  const exceptions = await loadExceptions();
  const failures = [];
  for (const root of ROOTS) {
    for (const file of (await collectFiles(root)).sort()) {
      const rel = relative(nodDir(), file).replaceAll('\\', '/');
      const text = await readFile(file, 'utf8');
      text.split(/\r?\n/).forEach((line, index) => {
        if (!WORD_NOD.test(line)) return;
        if (isComment(line)) return;
        if (exceptions.some((item) => item.file.test(rel) && item.text.test(line))) return;
        failures.push(`${rel}:${index + 1}: ${line.trim().slice(0, 180)}`);
      });
    }
  }
  assert.equal(failures.length, 0, `texts call the assistant Nod:\n${failures.join('\n')}`);
});
