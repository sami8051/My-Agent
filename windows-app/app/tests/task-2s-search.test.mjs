// TASK-2S: Search everything on Windows.
// Tests the pure search module (validation, sources, filters, ranking, warnings)
// against fake local engine and fake My apps HTTP servers, and checks the
// sender-checked IPC, preload, bridge and /search page wiring in the prepared app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const searchModule = pathToFileURL(path.join(appRoot, 'app', 'search.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

function sendJson(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function startFakeEngine() {
  const requests = [];
  const bots = [
    { id: 'bot-1', name: 'Researcher' },
    { id: 'bot-2', name: 'Planner' },
  ];
  const mainMessages = [
    {
      id: 'm-main-1',
      role: 'user',
      text: 'Please plan the Tehran trip',
      snippet: 'Please plan the Tehran trip',
      createdAt: '2026-12-20T09:00:00.000Z',
      botId: null,
    },
    {
      id: 'm-fa-1',
      role: 'user',
      text: 'یادداشت سفر تهران',
      snippet: 'یادداشت سفر تهران',
      createdAt: '2026-12-23T08:00:00.000Z',
      botId: null,
    },
  ];
  const botMessages = {
    'bot-1': [
      {
        id: 'm-bot-1',
        role: 'assistant',
        text: 'Tehran trip: سفر تهران',
        snippet: 'Tehran trip: سفر تهران',
        createdAt: '2026-12-22T10:00:00.000Z',
        botId: 'bot-1',
      },
    ],
    'bot-2': [],
  };
  const artifacts = [
    {
      id: 'art-1',
      title: 'Tehran trip plan',
      type: 'docs',
      createdAt: '2026-12-24T12:00:00.000Z',
      version: {
        createdAt: '2026-12-24T12:00:00.000Z',
        artifact: { name: 'tehran-trip-plan.pdf', mimeType: 'application/pdf' },
      },
    },
    {
      id: 'art-2',
      title: 'Budget sheet',
      type: 'sheets',
      createdAt: '2026-12-10T12:00:00.000Z',
      version: {
        createdAt: '2026-12-10T12:00:00.000Z',
        artifact: { name: 'budget.csv', mimeType: 'text/csv' },
      },
    },
    {
      id: 'art-3',
      title: 'گزارش تهران',
      type: 'docs',
      createdAt: '2026-12-25T12:00:00.000Z',
      version: {
        createdAt: '2026-12-25T12:00:00.000Z',
        artifact: { name: 'گزارش-تهران.pdf', mimeType: 'application/pdf' },
      },
    },
    {
      id: 'art-exact',
      title: 'Tehran',
      type: 'docs',
      createdAt: '2020-01-01T00:00:00.000Z',
      version: {
        createdAt: '2020-01-01T00:00:00.000Z',
        artifact: { name: 'tehran.pdf', mimeType: 'application/pdf' },
      },
    },
  ];
  const schedules = [
    {
      id: 'sch-1',
      title: 'Tehran weather check',
      prompt: 'Check the weather in Tehran every morning',
      kind: 'recurring',
      nextRun: '2026-12-26T06:00:00.000Z',
    },
    {
      id: 'sch-2',
      title: 'Weekly review',
      prompt: 'Review notes',
      kind: 'recurring',
      nextRun: '2026-12-27T06:00:00.000Z',
    },
    {
      id: 'sch-fa',
      title: 'یادآوری تهران',
      prompt: 'وضعیت تهران را بررسی کن',
      nextRun: '2026-12-28T06:00:00.000Z',
    },
  ];
  const memory = {
    saving: true,
    sensitive: false,
    notes: [
      {
        path: 'people/ahmad.md',
        area: 'people',
        text: 'Ahmad lives in Tehran.',
        updated: '2026-12-19T10:00:00.000Z',
      },
      {
        path: 'places/تهران.md',
        area: 'places',
        text: 'یادداشت درباره تهران',
        updated: '2026-12-29T10:00:00.000Z',
      },
    ],
    skills: [
      {
        name: 'tehran-guide',
        description: 'Plan Tehran trips',
        body: 'Help with Tehran travel',
        updated: '2026-12-18T10:00:00.000Z',
      },
    ],
  };
  const server = await startServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    requests.push(`${request.method} ${url.pathname}${url.search}`);
    if (url.pathname === '/api/state') return sendJson(response, { bots, messages: [] });
    if (url.pathname === '/api/messages/search') {
      const q = (url.searchParams.get('q') || '').toLocaleLowerCase();
      const botId = url.searchParams.get('botId');
      const source = botId ? botMessages[botId] || [] : mainMessages;
      const found = source.filter(
        (message) =>
          message.text.toLocaleLowerCase().includes(q) ||
          message.snippet.toLocaleLowerCase().includes(q),
      );
      // A repeated row must not show up twice after deduplication.
      return sendJson(response, [...found, ...found.slice(0, 1)]);
    }
    if (url.pathname === '/api/artifacts') return sendJson(response, { artifacts });
    if (url.pathname === '/api/schedules') return sendJson(response, schedules);
    if (url.pathname === '/api/memory') return sendJson(response, memory);
    return sendJson(response, { error: 'Not found.' }, 404);
  });
  return { ...server, requests };
}

async function startFakeService() {
  const requests = [];
  const apps = [
    {
      id: 'app-1',
      name: 'Trip planner',
      description: 'Plan Tehran trips',
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    },
    {
      id: 'app-2',
      name: 'Recipes',
      description: 'Cooking notes',
      createdAt: '2026-12-12T10:00:00.000Z',
      updatedAt: '2026-12-12T10:00:00.000Z',
    },
  ];
  const items = {
    'app-1': [
      {
        id: 'item-1',
        collection: 'places',
        name: 'Tehran hotel',
        note: 'Book near the Tehran bazaar',
        updatedAt: '2026-12-23T11:00:00.000Z',
      },
      {
        id: 'item-2',
        collection: 'food',
        name: 'Kebab',
        createdAt: '2026-12-11T11:00:00.000Z',
      },
    ],
    'app-2': [],
  };
  const reminders = [
    {
      id: 'rem-1',
      text: 'Buy Tehran map',
      kind: 'todo',
      due: '2026-12-28',
      note: 'for the trip',
      updatedAt: '2026-12-20T10:00:00.000Z',
    },
    {
      id: 'rem-2',
      text: 'Call Ali',
      kind: 'timed',
      date: '2026-12-27',
      time: '09:30',
      repeat: 'none',
      note: '',
    },
  ];
  const server = await startServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    requests.push(`${request.method} ${url.pathname}${url.search}`);
    if (url.pathname === '/api/apps') return sendJson(response, { revision: 1, apps });
    if (/^\/api\/apps\/[^/]+\/items$/.test(url.pathname)) {
      const appId = decodeURIComponent(url.pathname.split('/')[3]);
      if (!Object.hasOwn(items, appId)) {
        return sendJson(response, { error: 'App not found.' }, 404);
      }
      return sendJson(response, { revision: 1, items: items[appId] });
    }
    if (url.pathname === '/api/reminders') {
      return sendJson(response, { revision: 1, reminders });
    }
    return sendJson(response, { error: 'Not found.' }, 404);
  });
  return { ...server, requests };
}

function fetchEngine(origin) {
  return (apiPath, options = {}) => fetch(`${origin}${apiPath}`, options);
}

function fetchService(origin) {
  return async (method, apiPath, options = {}) => {
    const response = await fetch(`${origin}${apiPath}`, {
      method,
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
    });
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
  };
}

test('validateSearchQuery accepts valid queries, dates and Persian text and refuses bad input', async () => {
  const { validateSearchQuery, SEARCH_KINDS } = await import(searchModule);
  assert.deepEqual(SEARCH_KINDS, ['all', 'chats', 'files', 'apps', 'tasks', 'memory']);

  const minimal = validateSearchQuery({ query: '  hello  ' });
  assert.equal(minimal.ok, true, JSON.stringify(minimal));
  assert.equal(minimal.query, 'hello');
  assert.equal(minimal.kind, 'all');
  assert.equal(minimal.from, null);
  assert.equal(minimal.to, null);
  assert.equal(minimal.limit, 40);

  const persian = validateSearchQuery({
    query: '  سفر تهران ',
    kind: 'memory',
    from: '2024-02-29',
    to: '2026-12-31',
    limit: 5,
  });
  assert.equal(persian.ok, true, JSON.stringify(persian));
  assert.equal(persian.query, 'سفر تهران');
  assert.equal(persian.kind, 'memory');
  assert.equal(persian.from, '2024-02-29');
  assert.equal(persian.to, '2026-12-31');
  assert.equal(persian.limit, 5);

  assert.equal(validateSearchQuery({ query: 'a', limit: 0 }).limit, 1);
  assert.equal(validateSearchQuery({ query: 'a', limit: 1000 }).limit, 100);
  assert.equal(validateSearchQuery({ query: 'a', limit: null }).limit, 40);

  for (const bad of [
    null,
    undefined,
    [],
    'hello',
    {},
    { query: '' },
    { query: '   ' },
    { query: 42 },
    { query: 'x'.repeat(201) },
    { query: 'ok', extra: true },
    { query: 'ok', kind: 'photos' },
    { query: 'ok', kind: 7 },
    { query: 'ok', from: '2026-02-30' },
    { query: 'ok', from: '2025-02-29' },
    { query: 'ok', to: '2026-13-01' },
    { query: 'ok', from: '2026-1-1' },
    { query: 'ok', from: 20260101 },
    { query: 'ok', to: 'yesterday' },
    { query: 'ok', from: '2026-05-02', to: '2026-05-01' },
    { query: 'ok', limit: 1.5 },
    { query: 'ok', limit: 'ten' },
    { query: 'ok', limit: Number.NaN },
  ]) {
    const answer = validateSearchQuery(bad);
    assert.equal(answer.ok, false, `expected refusal for ${JSON.stringify(bad)}`);
    assert.equal(typeof answer.message, 'string');
    assert.ok(answer.message.length > 0);
  }
});

test('runUnifiedSearch finds matches across all five sources, including Persian text', async () => {
  const { runUnifiedSearch } = await import(searchModule);
  const engine = await startFakeEngine();
  const service = await startFakeService();
  try {
    const engineCall = fetchEngine(engine.origin);
    const serviceCall = fetchService(service.origin);
    const answer = await runUnifiedSearch({ engineCall, serviceCall, query: 'Tehran' });
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.deepEqual(answer.warnings, []);
    const kinds = new Set(answer.results.map((result) => result.kind));
    for (const kind of ['chats', 'files', 'apps', 'tasks', 'memory']) {
      assert.ok(kinds.has(kind), `missing ${kind} result`);
    }
    const ids = new Set(answer.results.map((result) => `${result.kind}:${result.id}`));
    for (const key of [
      'chats:m-main-1',
      'chats:m-bot-1',
      'files:art-1',
      'apps:app-1',
      'apps:app-1:item-1',
      'tasks:sch-1',
      'tasks:rem-1',
      'memory:note:people/ahmad.md',
      'memory:skill:tehran-guide',
      'files:art-exact',
    ]) {
      assert.ok(ids.has(key), `missing result ${key}`);
    }
    // The chat message from a bot chat carries its route and ids.
    const botMatch = answer.results.find((result) => result.id === 'm-bot-1');
    assert.equal(botMatch.route, '/bot/bot-1');
    assert.equal(botMatch.messageId, 'm-bot-1');
    assert.equal(botMatch.botId, 'bot-1');
    // Duplicate engine rows are shown once.
    assert.equal(
      answer.results.filter((result) => result.kind === 'chats' && result.id === 'm-main-1').length,
      1,
    );
    assert.equal(typeof answer.counts.all, 'number');
    assert.equal(
      answer.counts.all,
      answer.counts.chats + answer.counts.files + answer.counts.apps + answer.counts.tasks + answer.counts.memory,
    );

    const persian = await runUnifiedSearch({ engineCall, serviceCall, query: 'تهران' });
    assert.equal(persian.ok, true, JSON.stringify(persian));
    const persianKeys = new Set(persian.results.map((result) => `${result.kind}:${result.id}`));
    for (const key of [
      'chats:m-fa-1',
      'files:art-3',
      'tasks:sch-fa',
      'memory:note:places/تهران.md',
    ]) {
      assert.ok(persianKeys.has(key), `missing Persian result ${key}`);
    }
    for (const result of persian.results) {
      assert.equal(typeof result.title, 'string');
      assert.equal(typeof result.snippet, 'string');
    }
  } finally {
    await engine.close();
    await service.close();
  }
});

test('runUnifiedSearch applies kind filters, date range, ranking, dedupe and limit', async () => {
  const { runUnifiedSearch } = await import(searchModule);
  const engine = await startFakeEngine();
  const service = await startFakeService();
  try {
    const engineCall = fetchEngine(engine.origin);
    const serviceCall = fetchService(service.origin);

    const filesOnly = await runUnifiedSearch({
      engineCall,
      serviceCall,
      query: 'Tehran',
      kind: 'files',
    });
    assert.equal(filesOnly.ok, true);
    assert.ok(filesOnly.results.length > 0);
    assert.equal(filesOnly.results.every((result) => result.kind === 'files'), true);
    assert.equal(filesOnly.counts.chats, 0);
    assert.equal(filesOnly.counts.files, filesOnly.results.length);
    assert.equal(filesOnly.counts.apps, 0);

    const chatsOnly = await runUnifiedSearch({
      engineCall,
      serviceCall,
      query: 'Tehran',
      kind: 'chats',
    });
    assert.ok(chatsOnly.results.length > 0);
    assert.equal(chatsOnly.results.every((result) => result.kind === 'chats'), true);
    assert.equal(
      chatsOnly.results.every((result) => result.route === '/' || result.route.startsWith('/bot/')),
      true,
    );

    const tasksOnly = await runUnifiedSearch({
      engineCall,
      serviceCall,
      query: 'Tehran',
      kind: 'tasks',
    });
    assert.equal(tasksOnly.results.every((result) => result.kind === 'tasks'), true);
    assert.ok(tasksOnly.results.some((result) => result.route === '/tasks'));
    assert.ok(tasksOnly.results.some((result) => result.route === '/reminders'));

    const appsOnly = await runUnifiedSearch({
      engineCall,
      serviceCall,
      query: 'Tehran',
      kind: 'apps',
    });
    assert.equal(appsOnly.results.every((result) => result.kind === 'apps'), true);
    assert.equal(appsOnly.results.every((result) => result.route.startsWith('/my-apps/')), true);

    const memoryOnly = await runUnifiedSearch({
      engineCall,
      serviceCall,
      query: 'Tehran',
      kind: 'memory',
    });
    assert.equal(memoryOnly.results.every((result) => result.kind === 'memory'), true);
    assert.equal(memoryOnly.results.every((result) => result.route === '/memory'), true);

    const ranged = await runUnifiedSearch({
      engineCall,
      serviceCall,
      query: 'Tehran',
      from: '2026-12-24',
      to: '2026-12-28',
    });
    assert.equal(ranged.ok, true);
    assert.ok(ranged.results.length > 0);
    for (const result of ranged.results) {
      const day = String(result.at).slice(0, 10);
      assert.ok(day >= '2026-12-24' && day <= '2026-12-28', `${result.id} has day ${day}`);
    }
    const rangedKeys = new Set(ranged.results.map((result) => `${result.kind}:${result.id}`));
    assert.ok(rangedKeys.has('files:art-1'));
    assert.ok(rangedKeys.has('tasks:rem-1'));
    assert.ok(!rangedKeys.has('files:art-exact'));
    assert.ok(!rangedKeys.has('files:art-2'));

    const oneDay = await runUnifiedSearch({
      engineCall,
      serviceCall,
      query: 'Tehran',
      from: '2026-12-28',
      to: '2026-12-28',
    });
    assert.ok(oneDay.results.some((result) => result.id === 'rem-1'));
    assert.equal(oneDay.results.every((result) => String(result.at).slice(0, 10) === '2026-12-28'), true);

    const ranked = await runUnifiedSearch({ engineCall, serviceCall, query: 'Tehran' });
    assert.equal(ranked.results[0].id, 'art-exact', 'exact title match must rank first');
    const exactIndex = ranked.results.findIndex((result) => result.id === 'art-exact');
    const prefixIndex = ranked.results.findIndex((result) => result.id === 'art-1');
    const snippetIndex = ranked.results.findIndex((result) => result.id === 'm-main-1');
    assert.ok(exactIndex >= 0 && prefixIndex > exactIndex, 'prefix title after exact title');
    assert.ok(snippetIndex > prefixIndex, 'snippet match after title matches');

    const limited = await runUnifiedSearch({ engineCall, serviceCall, query: 'Tehran', limit: 2 });
    assert.equal(limited.results.length, 2);
    assert.ok(limited.counts.all > 2);

    const keys = ranked.results.map((result) => `${result.kind}:${result.id}`);
    assert.equal(new Set(keys).size, keys.length, 'results must be unique by kind and id');
  } finally {
    await engine.close();
    await service.close();
  }
});

test('runUnifiedSearch keeps engine results when My apps is off and warns in plain English', async () => {
  const { runUnifiedSearch, APPS_OFF_WARNING } = await import(searchModule);
  const engine = await startFakeEngine();
  try {
    const engineCall = fetchEngine(engine.origin);
    const off = await runUnifiedSearch({ engineCall, serviceCall: null, query: 'Tehran' });
    assert.equal(off.ok, true, JSON.stringify(off));
    assert.equal(off.warnings.includes(APPS_OFF_WARNING), true);
    assert.equal(typeof APPS_OFF_WARNING, 'string');
    assert.ok(APPS_OFF_WARNING.length > 10);
    assert.equal(off.results.some((result) => result.kind === 'apps'), false);
    assert.ok(off.results.some((result) => result.kind === 'chats'));
    assert.ok(off.results.some((result) => result.kind === 'files'));
    assert.ok(off.results.some((result) => result.kind === 'tasks' && result.route === '/tasks'));
    assert.ok(off.results.some((result) => result.kind === 'memory'));

    const throwing = await runUnifiedSearch({
      engineCall,
      serviceCall: async () => {
        throw new Error('My apps is not reachable.');
      },
      query: 'Tehran',
      kind: 'apps',
    });
    assert.equal(throwing.ok, true);
    assert.deepEqual(throwing.results, []);
    assert.equal(throwing.warnings.includes(APPS_OFF_WARNING), true);

    // One slow source never blocks the rest.
    const slowCall = (apiPath, options = {}) => {
      if (apiPath.startsWith('/api/artifacts')) return new Promise(() => {});
      return engineCall(apiPath, options);
    };
    const started = Date.now();
    const slow = await runUnifiedSearch({
      engineCall: slowCall,
      serviceCall: null,
      query: 'Tehran',
    });
    const elapsed = Date.now() - started;
    assert.equal(slow.ok, true);
    assert.ok(elapsed < 6000, `slow source took ${elapsed} ms`);
    assert.ok(slow.results.some((result) => result.kind === 'chats'));
    assert.ok(slow.results.some((result) => result.kind === 'memory'));
    assert.ok(slow.warnings.includes('Files could not be searched right now.'));
  } finally {
    await engine.close();
  }
});

test('search IPC, preload, bridge and the /search page are wired with safe checks', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(main, /import \{ runUnifiedSearch, validateSearchQuery \} from '\.\/myagent\/search\.mjs';/);
  assert.match(
    main,
    /ipcMain\.handle\('myagent:search:query', async \(event, payload\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);/,
  );
  const start = main.indexOf("ipcMain.handle('myagent:search:query'");
  const end = main.indexOf("ipcMain.handle('myagent:backup:status'");
  assert.ok(start > 0 && end > start, 'search handler must exist');
  const handler = main.slice(start, end);
  assert.match(handler, /validateSearchQuery\(safePayload\)/);
  assert.match(handler, /runUnifiedSearch\(\{/);
  assert.match(handler, /engineRequest\(apiPath, options\)/);
  assert.match(handler, /phoneAccess\.serviceCall\(method, apiPath, options\)/);
  assert.match(handler, /kind: checked\.kind/);
  assert.match(handler, /from: checked\.from/);
  assert.match(handler, /to: checked\.to/);
  assert.match(handler, /limit: checked\.limit/);
  assert.equal(/authToken|engineOrigin|Bearer/.test(handler), false, 'tokens stay in main only');

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /search: \{\n    query: \(payload\) => invoke\('myagent:search:query', payload\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'search?: {',
    'export async function myAgentSearchQuery',
    'export type MyAgentSearchKind',
    'export type MyAgentSearchResult',
    'export type MyAgentSearchResponse',
    'myagent:search:query', // never in the bridge; see below
  ]) {
    if (needed === 'myagent:search:query') {
      assert.equal(bridge.includes(needed), false, 'the renderer bridge must not name the IPC channel');
      continue;
    }
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.match(bridge, /query\(payload: \{/);

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/search'], 'Search');
  assert.ok(groups.sidebar.includes('/search'), 'sidebar group must include /search');
  assert.ok(groups.workspace.includes('/search'), 'workspace routes must include /search');
  assert.match(read('src/web/components/page-title.tsx'), /'\/search':/);
  assert.match(read('src/web/lib/navigation.ts'), /'\/search':/);
  const bots = read('src/web/components/bots.tsx');
  assert.match(bots, /Search,/);
  assert.match(bots, /'\/search': Search/);
  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /import\('\.\/pages\/search'\)/);
  assert.match(workspace, /path === '\/search' && <SearchPage \/>/);
  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'pages', 'search.tsx')), true);
  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'pages', 'search.css')), true);

  const page = read('src/web/pages/search.tsx');
  for (const needed of [
    'Search everything',
    'All',
    'Chats',
    'Files',
    'My apps',
    'Tasks & schedules',
    'Memory',
    'From',
    'To',
    'type="date"',
    'dir="auto"',
    'aria-pressed',
    'myAgentSearchQuery',
    'focusMessage',
    'navigate',
  ]) {
    assert.ok(page.includes(needed), `search page is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(page), false, 'the search page must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(page), false, 'the search page must not say old names');
  assert.equal(page.includes('authToken') || page.includes('engineOrigin') || page.includes('127.0.0.1'), false);
  const css = read('src/web/pages/search.css');
  assert.match(css, /\.se-page/);
  assert.match(css, /--color-bg-raised/);
  assert.match(css, /--color-text-secondary/);
  assert.match(css, /prefers-color-scheme|\[aria-pressed='true'\]/);
  assert.match(css, /:focus-visible/);

  const searchModuleText = fs.readFileSync(path.join(appRoot, 'app', 'search.mjs'), 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(searchModuleText), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(searchModuleText), false, 'the module must not carry old names');
  assert.equal(searchModuleText.includes('authToken') || searchModuleText.includes('engineOrigin'), false);

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'search\.mjs'/, 'check.mjs must require search.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'search.mjs');
  assert.equal(fs.existsSync(prepared), true, 'search.mjs must be copied into the prepared main process');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(fs.readFileSync(prepared, 'utf8')), false);
});
