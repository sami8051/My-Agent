import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { checkPage } from '../src/checks.mjs';
import { INSTRUCTIONS, PAGE_CONTRACT, SHORT_EXAMPLE } from '../src/guide.mjs';
import { ROOT, startServer } from './helpers.mjs';

const DOC_HEAD = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>';
const DOC_TAIL = '</body></html>';
const page = (body) => `${DOC_HEAD}${body}${DOC_TAIL}`;
const handlerText = (name) => `The page uses ${name}="..." in a tag, which does not run. Give the element an id and use addEventListener in the script.`;
const jsText = (attr) => `The page uses javascript: in the ${attr} of a tag, which does not run. Give the element an id and use addEventListener in the script.`;

test('checkPage refuses inline event handler attributes in tags', () => {
  const cases = [
    ['<button onclick="add()">Add</button>', 'onclick'],
    ['<form onsubmit="save()"><button>Go</button></form>', 'onsubmit'],
    ['<body onload="start()"></body>', 'onload'],
    ['<button ONCLICK="add()">Add</button>', 'ONCLICK'],
    ['<img OnError="fail()">', 'OnError'],
    ['<button onclick=add()>Add</button>', 'onclick'],
    ["<button onclick='add()'>Add</button>", 'onclick'],
    ['<button onclick = "add()">Add</button>', 'onclick'],
    ['<button onclick\n=\n"add()">Add</button>', 'onclick'],
    ['<button onclick>Add</button>', 'onclick'],
    ['<input oninput="run()">', 'oninput'],
    ['<video onplay="go()"></video>', 'onplay'],
    ['<svg onload="x()"></svg>', 'onload'],
  ];
  for (const [fragment, name] of cases) {
    const problems = checkPage(page(fragment));
    assert.ok(problems.includes(handlerText(name)), `${fragment} must be refused with the handler text, got ${JSON.stringify(problems)}`);
  }
});

test('checkPage refuses javascript: in href, src, action and formaction', () => {
  const cases = [
    ['<a href="javascript:alert(1)">x</a>', 'href'],
    ['<img src="javascript:alert(1)">', 'src'],
    ['<form action="javascript:alert(1)"></form>', 'action'],
    ['<button formaction="javascript:alert(1)"></button>', 'formaction'],
  ];
  for (const [fragment, attr] of cases) {
    const problems = checkPage(page(fragment));
    assert.ok(problems.includes(jsText(attr)), `${fragment} must be refused, got ${JSON.stringify(problems)}`);
  }
  for (const fragment of [
    '<a href="JaVaScRiPt:alert(1)">x</a>',
    '<a href=" javascript:alert(1)">x</a>',
    '<a href="java&#115;cript:alert(1)">x</a>',
    '<a href="java\tScript:alert(1)">x</a>',
    "<a href='javascript:alert(1)'>x</a>",
    '<a href=javascript:alert(1)>x</a>',
  ]) {
    const problems = checkPage(page(fragment));
    assert.ok(problems.some((text) => text.startsWith('The page uses javascript: in the href')), `${fragment} must be refused, got ${JSON.stringify(problems)}`);
  }
});

test('checkPage refuses more than 40 script tags', () => {
  const forty = page(Array.from({ length: 40 }, () => '<script></script>').join(''));
  assert.deepEqual(checkPage(forty), []);
  const fortyOne = page(Array.from({ length: 41 }, () => '<script></script>').join(''));
  const problems = checkPage(fortyOne);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /more than 40 <script> tags/);
});

test('checkPage accepts text, script code, comments, style, data attributes and non-on attributes', () => {
  const accepted = [
    '<p>on = 1</p>',
    '<p>Use onclick="x" in the guide.</p>',
    '<script>el.onclick = fn; var s = \'<b onclick="x">\'; var t = "<img onerror=alert(1)>";</script>',
    '<!-- <button onclick="x">no</button> -->',
    '<style>[onclick] { color: red; } .x { background: url("javascript:alert(1)"); }</style><p>ok</p>',
    '<div data-onclick="x" data-onload="y" one="1" once="1">ok</div>',
    '<p title="onclick=\'x\'">ok</p>',
    '<button id="add" type="button">Add</button>',
    '<a href="https://example.com/javascript:guide">x</a>',
    '<a href="mailto:me@example.com">x</a>',
    '<form id="f"><button type="submit">Go</button></form><script>document.getElementById("f").addEventListener("submit", function (event) { event.preventDefault(); });</script>',
    '<textarea><b onclick="x"></b></textarea>',
    '<div on="1">ok</div>',
  ];
  for (const fragment of accepted) {
    assert.deepEqual(checkPage(page(fragment)), [], `${fragment} must be accepted`);
  }
});

test('example page and the guide page follow the rules', () => {
  const example = readFileSync(path.join(ROOT, 'example', 'shopping-list.html'), 'utf8');
  assert.deepEqual(checkPage(example), []);
  assert.deepEqual(checkPage(SHORT_EXAMPLE), []);
});

test('the guide says inline handlers do not run and forms work with submit and preventDefault, inside its size limit', () => {
  assert.match(PAGE_CONTRACT, /inline handlers/i);
  assert.match(PAGE_CONTRACT, /javascript:/i);
  assert.match(PAGE_CONTRACT, /addEventListener/);
  assert.match(PAGE_CONTRACT, /<form> with a submit listener that calls preventDefault\(\)/);
  assert.ok(INSTRUCTIONS.length <= 8893, `the guide grew to ${INSTRUCTIONS.length} characters`);
});

let srv;

before(async () => {
  srv = await startServer();
});

after(async () => {
  await srv.cleanup();
});

test('app_create and app_update refuse inline handlers and javascript: addresses with actionable text', async () => {
  const badHandler = await srv.tool('app_create', {
    name: 'Inline handler app', icon: '🧪', html: page('<button onclick="add()">Add</button>'),
  });
  assert.equal(badHandler.isError, true, badHandler.text);
  assert.ok(badHandler.text.includes(handlerText('onclick')), badHandler.text);

  const badUrl = await srv.tool('app_create', {
    name: 'Javascript url app', icon: '🧪', html: page('<a href="javascript:alert(1)">x</a>'),
  });
  assert.equal(badUrl.isError, true, badUrl.text);
  assert.ok(badUrl.text.includes(jsText('href')), badUrl.text);

  const good = await srv.tool('app_create', {
    name: 'Form listener app', icon: '🧪',
    html: page('<form id="f"><button type="submit">Add</button></form><script>document.getElementById("f").addEventListener("submit", function (event) { event.preventDefault(); });</script>'),
  });
  assert.equal(good.isError, false, good.text);

  const badUpdate = await srv.tool('app_update', {
    appId: good.data.app.id, html: page('<button onsubmit="x()">x</button>'),
  });
  assert.equal(badUpdate.isError, true, badUpdate.text);
  assert.ok(badUpdate.text.includes(handlerText('onsubmit')), badUpdate.text);
});
