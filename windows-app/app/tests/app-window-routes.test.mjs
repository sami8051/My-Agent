// TASK-2L item 2: every route the web app can navigate to, and every route
// parser in the source, must be accepted by the desktop appWindowPath. The
// routes come from the source: app-pages.json, the route groups, every
// navigate(...) target in src/web and the route helpers/parsers themselves.
// A hand-made list would have missed /my-apps/<uuid> (TASK-2K bug).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodDir } from './helpers.mjs';

const UUID = '123e4567-e89b-42d3-a456-426614174000';
const nod = nodDir();
const read = (rel) => readFileSync(join(nod, rel), 'utf8');
const { appWindowPath } = await import(pathToFileURL(join(nod, 'desktop', 'main', 'app-links.mjs')).href);
const appPages = JSON.parse(read('src/shared/app-pages.json'));
const groups = JSON.parse(read('src/shared/app-route-groups.json'));

function webFiles(directory = join(nod, 'src', 'web')) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...webFiles(full));
    else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files.sort();
}

/** Every first argument of a navigate(...) call, with balanced parentheses. */
function navigateArguments(text) {
  const found = [];
  const pattern = /\bnavigate\s*\(/g;
  let match;
  while ((match = pattern.exec(text))) {
    const before = text.slice(Math.max(0, match.index - 20), match.index);
    const rest = text.slice(match.index);
    if (/function\s+$/.test(before) || /^(?:export\s+)?(?:async\s+)?function\s+navigate/.test(rest)) continue;
    let index = match.index + match[0].length;
    let depth = 1;
    let quote = null;
    let argument = '';
    for (; index < text.length; index += 1) {
      const char = text[index];
      if (quote) {
        argument += char;
        if (char === '\\') {
          argument += text[index + 1] ?? '';
          index += 1;
          continue;
        }
        if (char === quote) quote = null;
        continue;
      }
      if (char === "'" || char === '"' || char === '`') {
        quote = char;
        argument += char;
        continue;
      }
      if (char === '(' || char === '{' || char === '[') {
        depth += 1;
        argument += char;
        continue;
      }
      if (char === ')' || char === '}' || char === ']') {
        depth -= 1;
        if (depth === 0) break;
        argument += char;
        continue;
      }
      if (char === ',' && depth === 1) break;
      argument += char;
    }
    found.push(argument.trim());
  }
  return found;
}

/** Builds a sample path from a source regex literal body such as ^\/prepared\/([a-f0-9]{8}-...)$. */
function sampleFromRegexBody(body) {
  let text = body.replace(/\^/g, '').replace(/\$$/g, '');
  text = text.replace(/\\\//g, '/');
  text = text.replace(/\\\(/g, '(').replace(/\\\)/g, ')');
  text = text.replace(/\(/g, '').replace(/\)/g, '');
  text = text.replace(/\[[^\]]+\]\{(\d+)\}/g, (_, count) => 'a'.repeat(Number(count)));
  text = text.replace(/\[[^\]]+\]\+/g, 'a');
  text = text.replace(/\[0-9a-f-\]\{36\}/g, UUID);
  return text;
}

function literalPath(raw) {
  const quote = raw[0];
  const inner = raw.slice(1, -1);
  let path = inner.split('?')[0].split('#')[0];
  if (!path.startsWith('/')) return null;
  if (quote === '`') path = path.replace(/\$\{[^}]*\}/g, UUID);
  return path;
}

const botsSource = read('src/web/lib/bots.ts');
const botMatch = /export const botPath = \(id: string\) => `([^`]+)`;/.exec(botsSource);
assert.ok(botMatch, 'botPath helper was not found in src/web/lib/bots.ts');
const botSample = botMatch[1].replace(/\$\{id\}/g, UUID);

const linksSource = read('src/shared/app-links.ts');
const preparedMatch = /preparedWorkId[\s\S]*?\/\^(.+?)\$\/i\.exec\(/.exec(linksSource);
assert.ok(preparedMatch, 'the prepared route parser was not found in src/shared/app-links.ts');
const preparedSample = sampleFromRegexBody(preparedMatch[1]);

// The route helpers and parsers run from the real source (TypeScript stripped by Node).
const probe = spawnSync(
  process.execPath,
  [
    '--no-warnings',
    '--experimental-transform-types',
    '--input-type=module',
    '-e',
    `import { appIdFromPath, appViewPath, appViewRedirect, isAppViewPath } from './src/web/lib/my-app-view.ts';
import { botIdOf, preparedWorkId, appPagePath } from './src/shared/app-links.ts';
const uuid = ${JSON.stringify(UUID)};
const appPath = appViewPath(uuid);
const out = {
  appViewPath: appPath,
  appIdFromPath: appIdFromPath(appPath),
  appIdFromPathRefused: ['/my-apps/open/' + uuid, appPath + '/', appPath + '/extra', '/my-apps', '/my-apps/not-a-uuid'].map((path) => [path, appIdFromPath(path)]),
  redirectInput: '/my-apps/open/' + uuid,
  redirectOutput: appViewRedirect('/my-apps/open/' + uuid),
  isAppViewRoot: isAppViewPath('/my-apps'),
  botIdOf: botIdOf(${JSON.stringify(botSample)}),
  preparedId: preparedWorkId(${JSON.stringify(preparedSample)}),
  trust: appPagePath('/trust'),
  memory: appPagePath('/memory'),
};
process.stdout.write(JSON.stringify(out));`,
  ],
  { cwd: nod, encoding: 'utf8', timeout: 60_000 },
);
assert.equal(probe.status, 0, `the route source probe failed: ${probe.stderr || probe.stdout}`);
const source = JSON.parse(probe.stdout);
assert.equal(source.appViewPath, `/my-apps/${UUID}`, 'the app view route helper');
assert.equal(source.appIdFromPath, UUID, 'appIdFromPath parses the app view route');
assert.equal(source.redirectOutput, source.appViewPath, 'the old open link redirects to the app view route');
assert.equal(source.isAppViewRoot, true);
assert.equal(source.botIdOf, UUID, 'botIdOf parses botPath');
assert.equal(source.preparedId, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'preparedWorkId parses its route');
assert.equal(source.trust, '/usage');
assert.equal(source.memory, '/settings/memory');

function routeSources() {
  const routes = new Map();
  const add = (path, origin) => {
    if (!path || !path.startsWith('/')) return;
    if (!routes.has(path)) routes.set(path, new Set());
    routes.get(path).add(origin);
  };
  for (const path of Object.keys(appPages)) add(path, 'app-pages.json');
  for (const [group, list] of Object.entries(groups)) {
    for (const path of list) add(path, `route group ${group}`);
  }
  add(source.appViewPath, 'appViewPath() helper (src/web/lib/my-view.ts)');
  add(botSample, 'botPath() helper (src/web/lib/bots.ts)');
  add(preparedSample, 'preparedWorkId() parser (src/shared/app-links.ts)');
  add('/apps', 'onSetup url pathname === /apps (use-app-sign-in.ts)');
  add('/usage', 'appPagePath(/trust)');
  add('/settings/memory', 'appPagePath(/memory)');

  // Variable targets of navigate(...) are resolved from the source that feeds them.
  const setupPath = /setup\.pathname === '([^']+)'/.exec(read('src/web/hooks/use-app-sign-in.ts'));
  assert.ok(setupPath, 'the setup pathname check was not found in use-app-sign-in.ts');
  const setupRoutes = [setupPath[1]];

  const files = webFiles();
  let callCount = 0;
  for (const file of files) {
    const rel = relative(nod, file).replaceAll('\\', '/');
    const text = readFileSync(file, 'utf8');
    for (const argument of navigateArguments(text)) {
      if (!argument) continue;
      // A local component function called navigate('back' | 'reload') is not a page route.
      if (/^['"]/.test(argument)) {
        const path = literalPath(argument);
        if (path === null) continue;
        callCount += 1;
        add(path, `${rel}: navigate(${argument.slice(0, 60)})`);
        continue;
      }
      if (/^`/.test(argument)) {
        const path = literalPath(argument);
        if (!path) throw new Error(`${rel}: navigate template without a path: ${argument}`);
        callCount += 1;
        add(path, `${rel}: navigate(${argument.slice(0, 60)})`);
        continue;
      }
      if (/^botPath\s*\(/.test(argument)) {
        callCount += 1;
        add(botSample, `${rel}: navigate(botPath(...))`);
        continue;
      }
      if (/^appViewPath\s*\(/.test(argument)) {
        callCount += 1;
        add(source.appViewPath, `${rel}: navigate(appViewPath(...))`);
        continue;
      }
      if (/^settingsPath\s*\(/.test(argument)) {
        callCount += 1;
        add('/settings', `${rel}: navigate(settingsPath(...))`);
        for (const path of Object.keys(appPages)) if (path.startsWith('/settings')) add(path, `${rel}: settings page`);
        continue;
      }
      if (/^botId\s*\?/.test(argument)) {
        callCount += 1;
        add(botSample, `${rel}: navigate(ternary botPath)`);
        for (const literal of argument.matchAll(/'([^']*)'/g)) add(literal[1], `${rel}: navigate(ternary literal)`);
        continue;
      }
      if (argument === 'home') {
        callCount += 1;
        const home = /const home = botId \? botPath\(botId\) : '([^']+)'/.exec(text);
        assert.ok(home, `${rel}: the home target in openWork was not found`);
        add(botSample, `${rel}: navigate(home) with bot`);
        add(home[1], `${rel}: navigate(home) without bot`);
        continue;
      }
      if (argument === 'historyPath') {
        callCount += 1;
        const history = /const historyPath = ['"`]([^'"`]+)['"`]/.exec(text);
        assert.ok(history, `${rel}: the historyPath target was not found`);
        add(literalPath(`'${history[1]}'`), `${rel}: navigate(historyPath)`);
        continue;
      }
      if (argument === 'destination') {
        callCount += 1;
        assert.match(text, /const destination = appPagePath\(/, `${rel}: destination is not an appPagePath`);
        for (const path of Object.keys(appPages)) add(path, `${rel}: navigate(destination) from appPagePath`);
        continue;
      }
      if (argument === 'page') {
        callCount += 1;
        const compared = [...text.matchAll(/\bpage === '([^']+)'/g)].map((item) => item[1]);
        assert.ok(compared.length > 0, `${rel}: no page literals found for navigate(page)`);
        for (const path of compared) add(path, `${rel}: navigate(page)`);
        continue;
      }
      if (argument === 'url') {
        callCount += 1;
        for (const path of setupRoutes) add(path, `${rel}: navigate(url) from onSetup`);
        continue;
      }
      if (argument === 'url.pathname') {
        callCount += 1;
        for (const literal of text.matchAll(/url\.pathname === '([^']+)'/g)) add(literal[1], `${rel}: navigate(url.pathname)`);
        add(botSample, `${rel}: navigate(url.pathname) of a bot link`);
        for (const path of groups.sidebar) add(path, `${rel}: navigate(url.pathname) of a side menu link`);
        for (const path of Object.keys(appPages)) add(path, `${rel}: navigate(url.pathname) of an app page link`);
        continue;
      }
      if (argument === 'previous.path') {
        callCount += 1;
        for (const path of Object.keys(appPages)) add(path, `${rel}: navigate(previous.path)`);
        continue;
      }
      if (argument === 'item.path') {
        callCount += 1;
        assert.match(text, /sidebarItems/, `${rel}: item.path is not built from sidebarItems`);
        for (const path of groups.sidebar) add(path, `${rel}: navigate(item.path)`);
        continue;
      }
      throw new Error(`${rel}: the test does not know how to take the route of navigate(${argument})`);
    }
  }
  assert.ok(callCount >= 20, `too few navigate() calls were read from src/web (${callCount})`);
  return routes;
}

test('every route the web app navigates to is accepted by appWindowPath', () => {
  const routes = routeSources();
  const refused = [];
  for (const [path, origins] of routes) {
    if (appWindowPath(path, appPages) !== true) refused.push(`${path} (from ${[...origins].slice(0, 3).join('; ')})`);
  }
  assert.deepEqual(refused, [], `these page routes are refused by appWindowPath:\n${refused.join('\n')}`);
  // The route that was refused in the 2K build comes straight from the source helper.
  assert.equal(appWindowPath(source.appViewPath, appPages), true, 'the app view route /my-apps/<uuid>');
  assert.equal(appWindowPath(botSample, appPages), true, 'a bot chat route /bot/<uuid>');
  assert.equal(appWindowPath(preparedSample, appPages), true, 'a prepared work route /prepared/<uuid>');
});

test('the app view route parser and appWindowPath agree, strictly', () => {
  assert.equal(source.appIdFromPath, UUID);
  for (const [path, id] of source.appIdFromPathRefused) {
    assert.equal(id, null, `appIdFromPath must refuse ${path}`);
  }
  const bot = `/bot/${UUID}`;
  const accepted = [
    source.appViewPath,
    `/my-apps/${UUID.toUpperCase()}`,
    bot,
    `/bot/${UUID.toUpperCase()}`,
    `/prepared/${UUID}`,
    '/my-apps',
    '/vault/item-1',
    '/credentials/request-1',
  ];
  for (const path of accepted) assert.equal(appWindowPath(path, appPages), true, `must accept ${path}`);
  const refused = [
    `/my-apps/open/${UUID}`,
    source.redirectInput,
    `${source.appViewPath}/`,
    `${source.appViewPath}/extra`,
    `${source.appViewPath}x`,
    `/my-apps/not-a-uuid`,
    `/my-apps/${UUID.slice(0, 35)}`,
    `/my-apps//${UUID}`,
    `/my-apps/../${UUID}`,
    `/my-apps/openrouter/callback`,
    '/my-apps/',
    `${bot}/`,
    `${bot}/extra`,
    '/bot',
    '/bot/not-an-id',
    `/bot/${UUID}x`,
    `/prepared/${UUID}/extra`,
    `/prepared/not-an-id`,
    '/prepared/',
    '/credentials/a/b',
    '/payments',
    '/api/session',
    '/settings/unknown',
  ];
  for (const path of refused) assert.equal(appWindowPath(path, appPages), false, `must refuse ${path}`);
});
