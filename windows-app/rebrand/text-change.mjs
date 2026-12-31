// Change the visible product name from Nod to My Agent in text that people and
// the model read. Uses the TypeScript parser: only string literals, template
// text and JSX text change, never identifiers, keys, paths, URLs or headers.
//
// Usage: node rebrand/text-change.mjs [work/nod]
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] || join(here, '..', 'work', 'nod'));
const require = createRequire(join(root, 'package.json'));
const ts = require('typescript');

const TARGET_DIRS = [
  'src',
  'desktop/main',
  'desktop/ui',
  'desktop/preload',
  'desktop/runtime',
  'desktop/test',
  'extension/chrome',
];
const EXTENSIONS = new Map([
  ['.ts', ts.ScriptKind.TS],
  ['.tsx', ts.ScriptKind.TSX],
  ['.mjs', ts.ScriptKind.JS],
  ['.js', ts.ScriptKind.JS],
  ['.cjs', ts.ScriptKind.JS],
]);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);

function globToRegExp(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*')
    .replace(/\?/g, '[^/]');
  return new RegExp(`^${escaped}$`);
}

async function readExceptions() {
  const file = join(here, 'exceptions.txt');
  const text = await readFile(file, 'utf8').catch(() => '');
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const [filePattern, textPattern, ...reason] = line.split('\t');
      return {
        file: globToRegExp(filePattern.trim()),
        text: new RegExp(textPattern.trim()),
        reason: reason.join('\t').trim(),
        raw: line,
      };
    });
}

const exceptions = await readExceptions();
const skippedNodes = [];

function lineExempt(path, lineText) {
  return exceptions.some(
    (item) => item.file.test(path) && item.text.test(lineText),
  );
}

// Match Nod only as a whole word. Joining characters keep names such as
// NodStartup, io.n8n.Nod, X-Nod-Bridge and nod-setup unchanged.
const WORD_NOD = /(?<![\w.-])Nod(?![\w.-])/g;
const HAS_WORD_NOD = /(?<![\w.-])Nod(?![\w.-])/;

function replaceNod(text) {
  return text.replace(WORD_NOD, 'My Agent');
}

function shouldSkipLiteral(raw, kind) {
  if (!HAS_WORD_NOD.test(raw)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return true;
  if (/^\w[\w+.-]*:/i.test(raw) && /:\/\//.test(raw)) return true;
  if (/^[A-Z0-9_]+$/.test(raw)) return true;
  if (/[/\\]/.test(raw) && !/\s/.test(raw)) return true;
  if (/\.[a-z0-9]{2,6}$/i.test(raw)) return true;
  if (/^com\.nod\./i.test(raw)) return true;
  // A template chunk that only holds an environment variable or header name.
  if (kind === 'template' && /^[A-Za-z0-9_${}.-]+$/.test(raw.replace(/^`|\$$/g, '')))
    return true;
  return false;
}

function isCodePosition(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (ts.isExternalModuleReference(parent)) return true;
  if (ts.isCallExpression(parent)) {
    if (
      parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(parent.expression) && parent.expression.text === 'require')
    )
      return parent.arguments.includes(node);
  }
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isGetAccessor(parent) || ts.isSetAccessor(parent)) return false;
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return true;
  if (ts.isEnumMember(parent) && parent.name === node) return true;
  if (ts.isLiteralTypeNode(parent)) return true;
  if (ts.isImportTypeNode(parent) || ts.isModuleDeclaration(parent)) return true;
  if (ts.isCaseClause(parent) && parent.expression === node) return true;
  if (ts.isExpressionStatement(parent)) return true; // directives such as 'use strict'
  return false;
}

async function walk(directory, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walk(path, found);
    } else if (entry.isFile() && EXTENSIONS.has(extname(entry.name))) {
      found.push(path);
    }
  }
  return found;
}

function makeReplacement(raw, kind) {
  if (shouldSkipLiteral(raw, kind)) return null;
  const next = replaceNod(raw);
  return next === raw ? null : next;
}

function untaggedOrStringRaw(node) {
  const parent = node.parent;
  if (!ts.isTaggedTemplateExpression(parent) || parent.template !== node) return true;
  return parent.tag.getText() === 'String.raw';
}

function transformFile(path, relativePath, source) {
  const kind = EXTENSIONS.get(extname(path));
  const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const edits = [];
  const lines = source.split(/\r?\n/);

  function lineOf(pos) {
    return ts.getLineAndCharacterOfPosition(sourceFile, pos).line;
  }

  function record(node, start, end, raw, kindLabel) {
    const line = lineOf(start);
    if (lineExempt(relativePath, lines[line] ?? '')) {
      skippedNodes.push(`${relativePath}:${line + 1}: ${raw}`);
      return;
    }
    const next = makeReplacement(raw, kindLabel);
    if (next === null) return;
    edits.push({ start, end, text: next });
  }

  function visit(node) {
    if (ts.isStringLiteral(node)) {
      if (!isCodePosition(node)) {
        const raw = node.getText(sourceFile);
        record(node, node.getStart(sourceFile), node.getEnd(), raw, 'string');
      }
    } else if (ts.isRegularExpressionLiteral(node)) {
      const raw = node.getText(sourceFile);
      if (HAS_WORD_NOD.test(raw) && !lineExempt(relativePath, lines[lineOf(node.getStart(sourceFile))] ?? '')) {
        const next = replaceNod(raw);
        if (next !== raw) edits.push({ start: node.getStart(sourceFile), end: node.getEnd(), text: next });
      }
    } else if (ts.isNoSubstitutionTemplateLiteral(node)) {
      if (untaggedOrStringRaw(node)) {
        record(node, node.getStart(sourceFile), node.getEnd(), node.getText(sourceFile), 'template');
      }
    } else if (ts.isTemplateExpression(node)) {
      const head = node.head;
      if (untaggedOrStringRaw(node)) {
        record(head, head.getStart(sourceFile), head.getEnd(), head.getText(sourceFile), 'template');
        for (const span of node.templateSpans) {
          const literal = span.literal;
          record(
            literal,
            literal.getStart(sourceFile),
            literal.getEnd(),
            literal.getText(sourceFile),
            'template',
          );
        }
      }
    } else if (ts.isJsxText(node)) {
      const raw = node.getText(sourceFile);
      if (HAS_WORD_NOD.test(raw) && !lineExempt(relativePath, lines[lineOf(node.getStart(sourceFile))] ?? '')) {
        const next = replaceNod(raw);
        if (next !== raw) edits.push({ start: node.getStart(sourceFile), end: node.getEnd(), text: next });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  if (!edits.length) return { source, changed: 0 };
  edits.sort((a, b) => b.start - a.start);
  let output = source;
  let lastStart = Infinity;
  for (const edit of edits) {
    if (edit.end > lastStart) continue; // overlapping nodes: keep the outer edit
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    lastStart = edit.start;
  }
  return { source: output, changed: edits.length };
}

const files = [];
for (const directory of TARGET_DIRS) {
  const absolute = join(root, directory);
  try {
    await walk(absolute, files);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
let changedFiles = 0;
let changedNodes = 0;
for (const file of files.sort()) {
  const relativePath = relative(root, file).split(sep).join('/');
  const source = await readFile(file, 'utf8');
  if (!source.includes('Nod')) continue;
  const result = transformFile(file, relativePath, source);
  if (result.changed) {
    await writeFile(file, result.source);
    changedFiles += 1;
    changedNodes += result.changed;
  }
}
console.log(`Text change: ${changedNodes} edits in ${changedFiles} files.`);
if (skippedNodes.length) {
  console.log(`Exception lines left unchanged: ${skippedNodes.length}`);
}
