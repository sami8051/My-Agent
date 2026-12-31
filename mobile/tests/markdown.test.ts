import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineText, isSafeLink, markdownPlainText, parseInline, parseMarkdown } from '../src/lib/markdown.ts';

test('parses a paragraph with soft line breaks', () => {
  const blocks = parseMarkdown('Hello **world**\nsecond line');
  assert.equal(blocks.length, 1);
  const block = blocks[0];
  assert.equal(block?.type, 'paragraph');
  if (block?.type === 'paragraph') {
    assert.equal(block.lines.length, 2);
    assert.deepEqual(block.lines[0], [
      { type: 'text', text: 'Hello ' },
      { type: 'bold', text: 'world' },
    ]);
  }
});

test('parses fenced code and keeps it verbatim', () => {
  const blocks = parseMarkdown('Before\n\n```ts\nconst a = 1;\n**not bold**\n```\n\nAfter');
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks[1], { type: 'code', language: 'ts', code: 'const a = 1;\n**not bold**' });
});

test('parses headings, lists, quotes and rules', () => {
  const blocks = parseMarkdown('# Title\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted\n\n---');
  assert.deepEqual(blocks.map((block) => block.type), ['heading', 'list', 'list', 'quote', 'hr']);
  const heading = blocks[0];
  if (heading?.type === 'heading') assert.equal(heading.level, 1);
  const list = blocks[1];
  if (list?.type === 'list') {
    assert.equal(list.ordered, false);
    assert.equal(list.items.length, 2);
  }
  const ordered = blocks[2];
  if (ordered?.type === 'list') assert.equal(ordered.ordered, true);
});

test('parses a table with alignments', () => {
  const blocks = parseMarkdown('| Name | Price |\n| :--- | ---: |\n| Tea | $3 |\n| Cake | $5 |');
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0], {
    type: 'table',
    header: ['Name', 'Price'],
    aligns: ['left', 'right'],
    rows: [
      ['Tea', '$3'],
      ['Cake', '$5'],
    ],
  });
});

test('inline links, code and italics', () => {
  const tokens = parseInline('See [the site](https://example.com) and `code` *now*');
  assert.deepEqual(tokens, [
    { type: 'text', text: 'See ' },
    { type: 'link', text: 'the site', href: 'https://example.com' },
    { type: 'text', text: ' and ' },
    { type: 'code', text: 'code' },
    { type: 'text', text: ' ' },
    { type: 'italic', text: 'now' },
  ]);
  assert.equal(inlineText(tokens), 'See the site and code now');
});

test('unsafe links are not links', () => {
  assert.equal(isSafeLink('https://example.com'), true);
  assert.equal(isSafeLink('http://example.com/a'), true);
  assert.equal(isSafeLink('javascript:alert(1)'), false);
  assert.equal(isSafeLink('data:text/html,x'), false);
  assert.deepEqual(parseInline('[click](javascript:alert(1))'), [{ type: 'text', text: 'click' }]);
});

test('bare urls become links without trailing punctuation', () => {
  const tokens = parseInline('Open https://example.com/docs, then read.');
  assert.deepEqual(tokens, [
    { type: 'text', text: 'Open ' },
    { type: 'link', text: 'https://example.com/docs', href: 'https://example.com/docs' },
    { type: 'text', text: ', then read.' },
  ]);
});

test('markdown links with an angle-bracket target are links', () => {
  const tokens = parseInline('Sign in: [Sign in to Gmail](<http://localhost:4311/mock-signin/gmail>)');
  assert.deepEqual(tokens, [
    { type: 'text', text: 'Sign in: ' },
    { type: 'link', text: 'Sign in to Gmail', href: 'http://localhost:4311/mock-signin/gmail' },
  ]);
});

test('markdown pictures become image tokens with their alt text', () => {
  const tokens = parseInline('Look ![A cat](https://pc.example.com/a.png) here');
  assert.deepEqual(tokens, [
    { type: 'text', text: 'Look ' },
    { type: 'image', text: 'A cat', href: 'https://pc.example.com/a.png' },
    { type: 'text', text: ' here' },
  ]);
  assert.equal(inlineText(tokens), 'Look A cat here');
  assert.deepEqual(parseInline('![x](javascript:alert(1))'), [{ type: 'text', text: 'x' }]);
});

test('TalkBack text of a message reads picture alt text, not Markdown syntax', () => {
  assert.equal(markdownPlainText('![A blue grid](/api/artifacts/x/content)'), 'A blue grid');
  assert.equal(
    markdownPlainText('Here is the grid:\n\n![A blue grid](/api/artifacts/x/content)\n\nAnd **more**.'),
    'Here is the grid: A blue grid And more.',
  );
  assert.equal(markdownPlainText('- ![One](/a) and [link](https://example.com)'), 'One and link');
});

test('persian text stays intact', () => {
  const blocks = parseMarkdown('سلام **دنیا**');
  assert.equal(blocks.length, 1);
  const block = blocks[0];
  if (block?.type === 'paragraph') {
    assert.equal(inlineText(block.lines[0] ?? []), 'سلام دنیا');
  }
});
