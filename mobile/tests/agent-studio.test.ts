import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, type FetchLike } from '../src/api/client.ts';
import {
  canRewindCheckpoint,
  formatRelevanceGrade,
  formatTraceDuration,
  groupMemoriesByLayer,
  pendingApprovalRuns,
  summarizeInterruptPayload,
} from '../src/lib/agent-studio.ts';
import { resolveSignInLink } from '../src/lib/signin.ts';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('pendingApprovalRuns keeps only waiting_approval runs in order', () => {
  const runs = [
    { id: 'a', status: 'completed' },
    { id: 'b', status: 'waiting_approval' },
    { id: 'c', status: 'running' },
    { id: 'd', status: 'waiting_approval' },
  ];
  assert.deepEqual(
    pendingApprovalRuns(runs).map((run) => run.id),
    ['b', 'd'],
  );
  assert.deepEqual(pendingApprovalRuns([]), []);
});

test('groupMemoriesByLayer makes all three layers and keeps order', () => {
  const items = [
    { id: 's1', layer: 'semantic' },
    { id: 'e1', layer: 'episodic' },
    { id: 's2', layer: 'semantic' },
    { id: 'p1', layer: 'procedural' },
  ] as never[];
  const groups = groupMemoriesByLayer(items);
  assert.deepEqual(Object.keys(groups).sort(), ['episodic', 'procedural', 'semantic']);
  assert.deepEqual(groups.semantic.map((item) => item.id), ['s1', 's2']);
  assert.deepEqual(groups.episodic.map((item) => item.id), ['e1']);
  assert.deepEqual(groups.procedural.map((item) => item.id), ['p1']);
  assert.deepEqual(groupMemoriesByLayer([]), { semantic: [], episodic: [], procedural: [] });
});

test('formatTraceDuration writes short, second and minute durations', () => {
  assert.equal(formatTraceDuration(0), '0 ms');
  assert.equal(formatTraceDuration(250), '250 ms');
  assert.equal(formatTraceDuration(1500), '1.5 s');
  assert.equal(formatTraceDuration(2000), '2 s');
  assert.equal(formatTraceDuration(65000), '1 min 5 s');
  assert.equal(formatTraceDuration(120000), '2 min');
  assert.equal(formatTraceDuration(3660000), '1 h 1 min');
  assert.equal(formatTraceDuration(null), '—');
  assert.equal(formatTraceDuration(undefined), '—');
  assert.equal(formatTraceDuration(Number.NaN), '—');
  assert.equal(formatTraceDuration(-10), '—');
});

test('formatRelevanceGrade gives plain words for each grade', () => {
  assert.equal(formatRelevanceGrade('high'), 'High relevance');
  assert.equal(formatRelevanceGrade('MEDIUM'), 'Medium relevance');
  assert.equal(formatRelevanceGrade(' low '), 'Low relevance');
  assert.equal(formatRelevanceGrade('other'), 'Relevance unknown');
  assert.equal(formatRelevanceGrade(''), 'Relevance unknown');
  assert.equal(formatRelevanceGrade(null), 'Relevance unknown');
});

test('canRewindCheckpoint is true only for completed checkpoints', () => {
  assert.equal(canRewindCheckpoint({ status: 'completed' }), true);
  assert.equal(canRewindCheckpoint({ status: 'waiting_approval' }), false);
  assert.equal(canRewindCheckpoint({ status: 'failed' }), false);
  assert.equal(canRewindCheckpoint({ status: 'cancelled' }), false);
  assert.equal(canRewindCheckpoint({ status: 'rewound' }), false);
  assert.equal(canRewindCheckpoint({ status: 'error' }), false);
  assert.equal(canRewindCheckpoint(null), false);
  assert.equal(canRewindCheckpoint(undefined), false);
});

test('summarizeInterruptPayload shows the exact tool call and falls back to the message', () => {
  const toolRun = {
    status: 'waiting_approval',
    interruptPayload: {
      nodeId: 'send',
      kind: 'tool',
      requiresApproval: true,
      message: 'Send the email?',
      toolName: 'send_email',
      args: { to: 'owner@example.com', subject: 'Hello' },
    },
  };
  const toolSummary = summarizeInterruptPayload(toolRun);
  assert.match(toolSummary, /send_email/);
  assert.match(toolSummary, /owner@example\.com/);

  assert.equal(
    summarizeInterruptPayload({
      status: 'waiting_approval',
      interruptPayload: { toolName: 'get_weather', args: {} },
    }),
    'Approve the tool "get_weather".',
  );

  assert.equal(
    summarizeInterruptPayload({
      status: 'waiting_approval',
      interruptPayload: { message: 'Approve publishing this draft?' },
    }),
    'Approve publishing this draft?',
  );

  assert.equal(
    summarizeInterruptPayload({
      status: 'waiting_approval',
      interruptPayload: { nodeId: 'approve_draft' },
    }),
    'Approve step "approve_draft" to continue.',
  );

  assert.equal(
    summarizeInterruptPayload({ status: 'waiting_approval', interruptPayload: null }),
    'This run is waiting for approval.',
  );
  assert.equal(
    summarizeInterruptPayload({ status: 'completed', interruptPayload: null }),
    'No approval is needed.',
  );
  assert.equal(summarizeInterruptPayload(null), 'This run is waiting for approval.');
});

// ---------------------------------------------------------------------------
// Sign-in link rewrite
// ---------------------------------------------------------------------------

test('resolveSignInLink rewrites loopback app connect links to the PC gateway', () => {
  const base = 'https://pc.example.com';
  assert.equal(
    resolveSignInLink('http://127.0.0.1:53614/api/apps/connect/abc12345', base),
    'https://pc.example.com/api/apps/connect/abc12345',
  );
  assert.equal(
    resolveSignInLink('127.0.0.1:53614/api/apps/connect/abc12345', base),
    'https://pc.example.com/api/apps/connect/abc12345',
  );
  assert.equal(
    resolveSignInLink('http://localhost:4310/api/apps/connect/abc?state=1&next=%2F', base),
    'https://pc.example.com/api/apps/connect/abc?state=1&next=%2F',
  );
  assert.equal(
    resolveSignInLink('http://127.0.0.1:53614/api/apps/callback?code=xyz', 'https://pc.example.com/'),
    'https://pc.example.com/api/apps/callback?code=xyz',
  );
  assert.equal(
    resolveSignInLink('http://localhost:53614/api/apps/connect/abc', 'http://192.168.1.20:4310'),
    'http://192.168.1.20:4310/api/apps/connect/abc',
  );
});

test('resolveSignInLink leaves other links unchanged', () => {
  const base = 'https://pc.example.com';
  assert.equal(resolveSignInLink('http://127.0.0.1:53614/api/state', base), 'http://127.0.0.1:53614/api/state');
  assert.equal(resolveSignInLink('http://evil.example/x', base), 'http://evil.example/x');
  assert.equal(resolveSignInLink('https://accounts.example.com/oauth', base), 'https://accounts.example.com/oauth');
  assert.equal(resolveSignInLink('http://192.168.1.5:5000/api/apps/connect/abc', base), 'http://192.168.1.5:5000/api/apps/connect/abc');
  assert.equal(resolveSignInLink('http://127.0.0.1:53614/api/apps/connect/abc', null), 'http://127.0.0.1:53614/api/apps/connect/abc');
  assert.equal(resolveSignInLink('http://127.0.0.1:53614/api/apps/connect/abc', 'not a url'), 'http://127.0.0.1:53614/api/apps/connect/abc');
});

// ---------------------------------------------------------------------------
// Client route paths, methods and bodies
// ---------------------------------------------------------------------------

interface Seen {
  url: string;
  path: string;
  method: string;
  body: unknown;
}

interface Route {
  method: string;
  pattern: RegExp;
  answer: () => Response;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const sampleRun = {
  id: 'r1',
  workflowId: 'wf1',
  status: 'completed',
  entryNode: 'start',
  currentNodeId: 'done',
  pendingNodeId: null,
  interruptPayload: null,
  state: {},
  stepCount: 2,
  rewindCount: 0,
  traceId: 't1',
  error: null,
  createdAtMs: 1,
  updatedAtMs: 2,
  finishedAtMs: 2,
  checkpoints: [{ id: 'cp1', runId: 'r1', stepIndex: 0, nodeId: 'start', state: {}, status: 'completed', createdAtMs: 1 }],
};

const sampleMemory = {
  id: 'm1',
  layer: 'semantic',
  namespace: 'default',
  key: 'k1',
  content: 'Keep replies short.',
  tags: [],
  confidence: 0.7,
  sourceRunId: null,
  accessCount: 0,
  createdAtMs: 1,
  updatedAtMs: 1,
  lastAccessedAtMs: null,
};

const sampleDoc = {
  id: 'd1',
  title: 'Notes',
  sourceType: 'note',
  sourceRef: null,
  contentBytes: 12,
  chunkSize: 800,
  chunkOverlap: 100,
  createdAtMs: 1,
  updatedAtMs: 1,
  chunkCount: 1,
};

const sampleRule = {
  id: 'rule1',
  kind: 'cost_cap',
  name: 'Cap',
  priority: 100,
  enabled: false,
  config: {},
  createdAtMs: 1,
  updatedAtMs: 1,
};

const sampleTrace = {
  id: 't1',
  name: 'workflow:demo',
  kind: 'workflow',
  status: 'completed',
  input: null,
  output: null,
  summary: null,
  metadata: {},
  runId: 'r1',
  costUsd: 0,
  durationMs: 1500,
  createdAtMs: 1,
  updatedAtMs: 2,
  finishedAtMs: 2,
  spanCount: 1,
};

const sampleSpan = {
  id: 's1',
  traceId: 't1',
  parentSpanId: null,
  name: 'start',
  kind: 'node',
  status: 'ok',
  input: null,
  output: null,
  metadata: {},
  costUsd: 0,
  durationMs: 12,
  startedAtMs: 1,
  finishedAtMs: 2,
  seq: 0,
};

const sampleEval = {
  id: 'eval1',
  traceId: 't1',
  score: 1,
  passed: true,
  allPassed: true,
  checks: [{ name: 'maxDurationMs', passed: true, expected: 30000, actual: 1500 }],
  createdAtMs: 3,
};

const LC_ROUTES: Route[] = [
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/workflows$/, answer: () => json({ workflow: [], workflows: [], count: 0 }) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/workflows\/[^/]+\/run$/, answer: () => json({ run: sampleRun }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/runs$/, answer: () => json({ runs: [], count: 0 }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/runs\/[^/]+$/, answer: () => json({ run: sampleRun }) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/runs\/[^/]+\/resume$/, answer: () => json({ run: sampleRun }) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/runs\/[^/]+\/rewind$/, answer: () => json({ run: sampleRun }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/memory$/, answer: () => json({ memories: [], count: 0 }) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/memory$/, answer: () => json({ memory: sampleMemory }, 201) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/memory\/recall$/, answer: () => json({ memories: [], count: 0 }) },
  { method: 'DELETE', pattern: /^\/my-apps\/api\/lc\/memory\/[^/]+$/, answer: () => json({ ok: true, id: 'm1' }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/rag\/docs$/, answer: () => json({ documents: [], count: 0 }) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/rag\/docs$/, answer: () => json({ document: sampleDoc }, 201) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/rag\/retrieve$/, answer: () => json({ results: [], count: 0 }) },
  { method: 'DELETE', pattern: /^\/my-apps\/api\/lc\/rag\/docs\/[^/]+$/, answer: () => json({ ok: true, docId: 'd1', deleted: true }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/middleware$/, answer: () => json({ rules: [], count: 0 }) },
  { method: 'PATCH', pattern: /^\/my-apps\/api\/lc\/middleware\/[^/]+$/, answer: () => json({ rule: sampleRule }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/traces$/, answer: () => json({ traces: [], count: 0 }) },
  { method: 'GET', pattern: /^\/my-apps\/api\/lc\/traces\/[^/]+$/, answer: () => json({ trace: sampleTrace, spans: [sampleSpan] }) },
  { method: 'POST', pattern: /^\/my-apps\/api\/lc\/traces\/[^/]+\/eval$/, answer: () => json({ evaluation: sampleEval }, 201) },
];

function makeClient(): { client: ApiClient; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const path = new URL(url).pathname;
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body;
    seen.push({ url, path, method, body });
    for (const route of LC_ROUTES) {
      if (route.method === method && route.pattern.test(path)) return route.answer();
    }
    return json({ error: 'Not found.' }, 404);
  };
  const client = new ApiClient(() => ({ baseUrl: 'https://pc.example.com', token: 'secret-token' }), fetchImpl);
  return { client, seen };
}

function last(seen: Seen[]): Seen {
  const entry = seen[seen.length - 1];
  assert.ok(entry, 'expected one request');
  return entry;
}

test('workflow and run client calls use the exact My apps LC routes', async () => {
  const { client, seen } = makeClient();

  await client.listLcWorkflows();
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/workflows');
  assert.equal(last(seen).method, 'GET');

  await client.runLcWorkflow('wf 1');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/workflows/wf%201/run');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, { initialState: {} });

  await client.runLcWorkflow('wf1', { topic: 'news' });
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/workflows/wf1/run');
  assert.deepEqual(last(seen).body, { initialState: { topic: 'news' } });

  await client.listLcRuns();
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/runs');
  assert.equal(last(seen).method, 'GET');

  await client.getLcRun('r 1');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/runs/r%201');
  assert.equal(last(seen).method, 'GET');

  await client.resumeLcRun('r1', { approved: true, note: 'Looks good' });
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/runs/r1/resume');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, { approved: true, note: 'Looks good' });

  const rewound = await client.rewindLcRun('r1', 'cp 1');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/runs/r1/rewind');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, { checkpointId: 'cp 1' });
  assert.equal(rewound.id, 'r1');
});

test('memory client calls use the exact My apps LC routes', async () => {
  const { client, seen } = makeClient();

  await client.listLcMemories();
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/memory');
  await client.listLcMemories('episodic');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/memory?layer=episodic');

  const input = { layer: 'semantic' as const, key: 'k1', content: 'Keep replies short.' };
  const memory = await client.putLcMemory(input);
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/memory');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, input);
  assert.equal(memory.id, 'm1');

  await client.recallLcMemories('پاسخ کوتاه');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/memory/recall');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, { query: 'پاسخ کوتاه' });

  await client.recallLcMemories('short replies', ['semantic', 'procedural']);
  assert.deepEqual(last(seen).body, { query: 'short replies', layers: ['semantic', 'procedural'] });

  await client.deleteLcMemory('m 1');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/memory/m%201');
  assert.equal(last(seen).method, 'DELETE');
});

test('knowledge, middleware, trace and eval client calls use the exact My apps LC routes', async () => {
  const { client, seen } = makeClient();

  await client.listLcRagDocs();
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/rag/docs');
  assert.equal(last(seen).method, 'GET');

  const docInput = { title: 'Notes', content: 'Some text', sourceType: 'note' };
  const doc = await client.indexLcRagDoc(docInput);
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/rag/docs');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, docInput);
  assert.equal(doc.id, 'd1');

  await client.retrieveLcRag('wifi password');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/rag/retrieve');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, { query: 'wifi password' });

  await client.retrieveLcRag('wifi password', 3);
  assert.deepEqual(last(seen).body, { query: 'wifi password', topK: 3 });

  await client.deleteLcRagDoc('d 1');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/rag/docs/d%201');
  assert.equal(last(seen).method, 'DELETE');

  await client.listLcMiddleware();
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/middleware');
  assert.equal(last(seen).method, 'GET');

  const rule = await client.toggleLcMiddleware('rule 1', false);
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/middleware/rule%201');
  assert.equal(last(seen).method, 'PATCH');
  assert.deepEqual(last(seen).body, { enabled: false });
  assert.equal(rule.enabled, false);

  await client.listLcTraces();
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/traces');
  assert.equal(last(seen).method, 'GET');

  const detail = await client.getLcTrace('t 1');
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/traces/t%201');
  assert.equal(last(seen).method, 'GET');
  assert.equal(detail.spans.length, 1);
  assert.equal(detail.spans[0]?.name, 'start');

  const checks = { maxDurationMs: 30000, maxCostUsd: 1 };
  const evaluation = await client.evalLcTrace('t 1', checks);
  assert.equal(last(seen).url, 'https://pc.example.com/my-apps/api/lc/traces/t%201/eval');
  assert.equal(last(seen).method, 'POST');
  assert.deepEqual(last(seen).body, { checks });
  assert.equal(evaluation.allPassed, true);
});
