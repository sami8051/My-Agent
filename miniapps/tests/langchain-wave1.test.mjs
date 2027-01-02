// TASK-LANGCHAIN-WAVE1: local LangChain v1.0 / LangGraph modules, HTTP /api/lc routes and MCP tools.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { createWorkflowsService, evaluatePredicate, selectNextNode } from '../src/workflows.mjs';
import { createMemoryLayersService, tokenize, normalizeText } from '../src/memory-layers.mjs';
import { createAgenticRagService, rewriteQuery, chunkDocumentContent } from '../src/agentic-rag.mjs';
import {
  createMiddlewareService, redactSensitiveText, redactSensitiveValue, trimContext,
} from '../src/middleware.mjs';
import { createTracesService, MAX_TRACES_PER_PROFILE, MAX_SPANS_PER_TRACE } from '../src/traces.mjs';
import { createMcp } from '../src/mcp.mjs';
import { startServer } from './helpers.mjs';

let srv;
let directDir;
let store;
let traces;
let middleware;
let rag;
let memory;
let workflows;

const LC_TABLES = [
  'lc_workflows', 'lc_workflow_runs', 'lc_workflow_checkpoints', 'lc_memories',
  'lc_rag_docs', 'lc_rag_chunks', 'lc_middleware_rules', 'lc_traces', 'lc_trace_spans', 'lc_eval_runs',
];

before(async () => {
  srv = await startServer();
  directDir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-lc-'));
  store = new Store(path.join(directDir, 'lc-direct.db'));
  traces = createTracesService({ store });
  middleware = createMiddlewareService({ store });
  rag = createAgenticRagService({ store });
  memory = createMemoryLayersService({ store });
  workflows = createWorkflowsService({ store, traces, middleware, rag });
});

after(async () => {
  await srv.cleanup();
  store.close();
  rmSync(directDir, { recursive: true, force: true });
});

async function expectError(fn, status, pattern) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, 'expected an error');
  if (status !== undefined) assert.equal(caught.status, status, caught.message);
  if (pattern !== undefined) assert.match(caught.message, pattern);
  return caught;
}

// ---------------------------------------------------------------------------
// Store schema
// ---------------------------------------------------------------------------

test('store initializes every LangChain table and index idempotently', () => {
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'lc_%'").all()
    .map((row) => row.name);
  for (const name of LC_TABLES) assert.ok(tables.includes(name), `missing table ${name}`);
  const indexes = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'lc_%'").all();
  assert.ok(indexes.length >= 10, 'indexes exist');
  // Opening the same data file again must be safe.
  const reopened = new Store(path.join(directDir, 'lc-direct.db'));
  const again = reopened.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name LIKE 'lc_%'").get();
  assert.equal(again.n, LC_TABLES.length);
  reopened.close();
});

// ---------------------------------------------------------------------------
// 1. Workflows
// ---------------------------------------------------------------------------

test('StateGraph: execution, checkpoints, conditional branching and trace spans', async () => {
  const workflow = workflows.createWorkflow('owner', {
    name: 'branching-wave1',
    description: 'Branch on age',
    entryNode: 'start',
    nodes: [
      { id: 'start', kind: 'prompt', config: { template: 'Hello {{name}}', outputKey: 'greeting' } },
      { id: 'decide', kind: 'condition', config: { key: 'age', op: 'gt', value: 18 } },
      { id: 'adult', kind: 'prompt', config: { template: 'adult path', outputKey: 'route' } },
      { id: 'minor', kind: 'prompt', config: { template: 'minor path', outputKey: 'route' } },
    ],
    edges: [
      { from: 'start', to: 'decide' },
      { from: 'decide', to: 'adult', when: { key: 'age', op: 'gt', value: 18 } },
      { from: 'decide', to: 'minor', when: { key: 'age', op: 'lt', value: 18 } },
    ],
  });
  assert.equal(workflow.entryNode, 'start');
  assert.equal(workflow.nodes.length, 4);

  const run = await workflows.startRun('owner', workflow.id, { name: 'Ali', age: 30 });
  assert.equal(run.status, 'completed');
  assert.equal(run.error, null);
  assert.equal(run.state.greeting, 'Hello Ali');
  assert.equal(run.state.route, 'adult path');
  assert.equal(run.stepCount, 3);
  assert.equal(run.checkpoints.length, 3);
  assert.deepEqual(run.checkpoints.map((entry) => entry.nodeId), ['start', 'decide', 'adult']);
  assert.deepEqual(run.checkpoints.map((entry) => entry.stepIndex), [0, 1, 2]);
  assert.ok(run.checkpoints.every((entry) => entry.status === 'completed'));
  assert.ok(run.traceId);

  const trace = traces.getTrace('owner', run.traceId);
  assert.equal(trace.trace.status, 'completed');
  assert.equal(trace.trace.name, 'workflow:branching-wave1');
  assert.equal(trace.spans.length, 3);
  assert.deepEqual(trace.spans.map((span) => span.name), ['start', 'decide', 'adult']);
  assert.equal(trace.spanTree.length, 3);

  const minorRun = await workflows.startRun('owner', workflow.id, { name: 'Sara', age: 12 });
  assert.equal(minorRun.status, 'completed');
  assert.equal(minorRun.state.route, 'minor path');
  assert.equal(minorRun.checkpoints.length, 3);

  const listed = workflows.listWorkflows('owner');
  assert.ok(listed.some((entry) => entry.id === workflow.id));
  assert.equal(workflows.getWorkflow('owner', workflow.id).name, 'branching-wave1');

  // Predicates are safe structured checks, never code.
  assert.equal(evaluatePredicate({ key: 'age', op: 'gt', value: 18 }, { age: 20 }), true);
  assert.equal(evaluatePredicate({ key: 'age', op: 'lt', value: 18 }, { age: 20 }), false);
  assert.equal(evaluatePredicate({ key: 'tags', op: 'contains', value: 'vip' }, { tags: ['a', 'vip'] }), true);
  assert.equal(evaluatePredicate({ key: 'name', op: 'exists' }, { name: 'x' }), true);
  assert.equal(evaluatePredicate({ key: 'nested.value', op: 'eq', value: 'ok' }, { nested: { value: 'ok' } }), true);
  assert.equal(selectNextNode(workflow, 'minor', minorRun.state), null);
  await expectError(
    () => workflows.createWorkflow('owner', {
      name: 'bad-predicate',
      entryNode: 'a',
      nodes: [{ id: 'a', kind: 'prompt' }],
      edges: [{ from: 'a', to: 'a', when: { key: 'x', op: 'eval', value: '1+1' } }],
    }),
    400,
    /edge\.when\.op/,
  );
});

test('StateGraph: cycle cap, maxSteps cap, state bytes cap and validation', async () => {
  const loop = workflows.createWorkflow('owner', {
    name: 'cycle-wave1',
    entryNode: 'loop',
    nodes: [{ id: 'loop', kind: 'tool', config: { toolName: 'inc', args: {} }, maxVisits: 3 }],
    edges: [{ from: 'loop', to: 'loop', when: { key: 'count', op: 'lt', value: 100 } }],
  });
  const loopRun = await workflows.startRun('owner', loop.id, { count: 0 }, (node, { state }) => ({ count: state.count + 1 }));
  assert.equal(loopRun.status, 'failed');
  assert.match(loopRun.error, /maxVisits \(3\)/);
  assert.equal(loopRun.stepCount, 3);
  assert.equal(loopRun.checkpoints[loopRun.checkpoints.length - 1].status, 'failed');

  const stepCap = workflows.createWorkflow('owner', {
    name: 'step-cap-wave1',
    entryNode: 'loop',
    maxSteps: 2,
    nodes: [{ id: 'loop', kind: 'tool', config: { toolName: 'inc', args: {} }, maxVisits: 50 }],
    edges: [{ from: 'loop', to: 'loop', when: { key: 'count', op: 'lt', value: 100 } }],
  });
  const stepRun = await workflows.startRun('owner', stepCap.id, { count: 0 }, (node, { state }) => ({ count: state.count + 1 }));
  assert.equal(stepRun.status, 'failed');
  assert.match(stepRun.error, /maxSteps \(2\)/);
  assert.equal(stepRun.stepCount, 2);

  const bigState = workflows.createWorkflow('owner', {
    name: 'big-state-wave1',
    entryNode: 'grow',
    nodes: [{ id: 'grow', kind: 'tool', config: { toolName: 'grow', args: {} } }],
  });
  const bigRun = await workflows.startRun('owner', bigState.id, {}, () => ({ big: 'x'.repeat(262145) }));
  assert.equal(bigRun.status, 'failed');
  assert.match(bigRun.error, /262144/);
  await expectError(() => workflows.startRun('owner', bigState.id, { big: 'x'.repeat(262145) }), 413, /262144/);

  await expectError(() => workflows.createWorkflow('owner', {
    name: 'too-many-steps',
    entryNode: 'a',
    maxSteps: 51,
    nodes: [{ id: 'a', kind: 'prompt' }],
  }), 400, /maxSteps/);
  await expectError(() => workflows.createWorkflow('owner', {
    name: 'branching-wave1',
    entryNode: 'a',
    nodes: [{ id: 'a', kind: 'prompt' }],
  }), 409, /already exists/);
  await expectError(() => workflows.createWorkflow('owner', {
    name: 'bad-node',
    entryNode: 'a',
    nodes: [{ id: 'a', kind: 'magic' }],
  }), 400, /kind/);
  assert.ok(workflows.listWorkflows('owner').length >= 3);
});

test('Human-in-the-loop: approval interrupt persists across restarts, resume approve and deny', async () => {
  const workflow = workflows.createWorkflow('owner', {
    name: 'hitl-wave1',
    entryNode: 'prep',
    nodes: [
      { id: 'prep', kind: 'prompt', config: { template: 'ready {{x}}', outputKey: 'prep' } },
      { id: 'gate', kind: 'approval', config: { message: 'Approve this step?' } },
      { id: 'finish', kind: 'prompt', config: { template: 'finished {{approvalNote}}', outputKey: 'finish' } },
    ],
    edges: [
      { from: 'prep', to: 'gate' },
      { from: 'gate', to: 'finish' },
    ],
  });
  const waiting = await workflows.startRun('owner', workflow.id, { x: 7 });
  assert.equal(waiting.status, 'waiting_approval');
  assert.equal(waiting.pendingNodeId, 'gate');
  assert.equal(waiting.interruptPayload.nodeId, 'gate');
  assert.equal(waiting.interruptPayload.message, 'Approve this step?');
  assert.equal(waiting.checkpoints[waiting.checkpoints.length - 1].status, 'waiting_approval');
  assert.equal(traces.getTrace('owner', waiting.traceId).trace.status, 'running');

  // A fresh service instance on the same database resumes the exact checkpoint.
  const restarted = createWorkflowsService({ store });
  const approved = await restarted.resumeRun('owner', waiting.id, { approved: true, note: 'looks good' });
  assert.equal(approved.status, 'completed');
  assert.equal(approved.state.approvalApproved, true);
  assert.equal(approved.state.approvalNote, 'looks good');
  assert.equal(approved.state.finish, 'finished looks good');
  assert.equal(approved.pendingNodeId, null);
  assert.equal(approved.interruptPayload, null);
  assert.equal(traces.getTrace('owner', waiting.traceId).trace.status, 'completed');

  // Deny cancels the run cleanly.
  const waiting2 = await workflows.startRun('owner', workflow.id, { x: 8 });
  assert.equal(waiting2.status, 'waiting_approval');
  const denied = await workflows.resumeRun('owner', waiting2.id, { approved: false });
  assert.equal(denied.status, 'cancelled');
  assert.equal(denied.checkpoints[denied.checkpoints.length - 1].status, 'cancelled');
  assert.equal(traces.getTrace('owner', waiting2.traceId).trace.status, 'cancelled');
  await expectError(() => workflows.resumeRun('owner', denied.id, { approved: true }), 409, /not waiting/);
  await expectError(() => workflows.resumeRun('owner', waiting.id, { approved: 'yes' }), 400, /approved/);
});

test('Time-travel rewind restores a prior checkpoint and branches cleanly', async () => {
  const workflow = workflows.createWorkflow('owner', {
    name: 'rewind-wave1',
    entryNode: 'a',
    nodes: [
      { id: 'a', kind: 'prompt', config: { template: 'A', outputKey: 'a' } },
      { id: 'b', kind: 'transform', config: { mapping: { b: 'B' } } },
      { id: 'c', kind: 'transform', config: { mapping: { c: 'C' } } },
    ],
    edges: [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ],
  });
  const run = await workflows.startRun('owner', workflow.id, {});
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.state, { a: 'A', b: 'B', c: 'C' });
  const checkpointA = run.checkpoints[0];
  assert.equal(checkpointA.nodeId, 'a');

  const rewound = workflows.rewindRun('owner', run.id, checkpointA.id, { statePatch: { a: 'A2', extra: 'patched' } });
  assert.equal(rewound.status, 'rewound');
  assert.equal(rewound.currentNodeId, 'a');
  assert.equal(rewound.state.a, 'A2');
  assert.equal(rewound.state.extra, 'patched');
  assert.equal('b' in rewound.state, false);
  assert.equal(rewound.checkpoints[rewound.checkpoints.length - 1].status, 'rewound');

  const continued = await workflows.resumeRun('owner', run.id, { approved: true });
  assert.equal(continued.status, 'completed');
  assert.equal(continued.state.a, 'A2');
  assert.equal(continued.state.extra, 'patched');
  assert.equal(continued.state.b, 'B');
  assert.equal(continued.state.c, 'C');
  const completedAfterRewind = continued.checkpoints.filter((entry) => entry.status === 'completed').length;
  assert.ok(completedAfterRewind >= 4, 'b and c ran again after rewind');

  // A checkpoint belongs to one profile and run only.
  const otherProfile = await expectError(
    () => workflows.rewindRun('member-other-wf', run.id, checkpointA.id),
    404,
  );
  assert.match(otherProfile.message, /run not found/i);
  await expectError(() => workflows.rewindRun('owner', '   ', checkpointA.id), 400, /runId/);
});

test('Workflow middleware integration: approval gate, PII scrubbing, cost cap and trace eval', async () => {
  const gateRule = middleware.createRule('owner', {
    kind: 'approval_gate',
    name: 'email gate',
    priority: 10,
    config: { tools: ['send_email'], reason: 'Outgoing email needs approval.' },
  });
  const costRule = middleware.createRule('owner', {
    kind: 'cost_cap',
    name: 'call cap',
    priority: 20,
    config: { maxCostUsd: 0.05 },
  });

  const captured = [];
  const workflow = workflows.createWorkflow('owner', {
    name: 'tool-wave1',
    entryNode: 'send',
    nodes: [
      { id: 'send', kind: 'tool', config: { toolName: 'send_email', args: { to: 'a@example.com', password: 'hunter2', card: '4111 1111 1111 1111' } } },
      { id: 'after', kind: 'prompt', config: { template: 'sent={{sent}}', outputKey: 'after' } },
    ],
    edges: [{ from: 'send', to: 'after' }],
  });
  const start = await workflows.startRun('owner', workflow.id, {}, (node, context) => {
    captured.push({ nodeId: node.id, toolName: context.toolName, args: context.args });
    return { sent: true };
  });
  assert.equal(start.status, 'waiting_approval');
  assert.equal(start.interruptPayload.toolName, 'send_email');
  assert.match(start.interruptPayload.reason, /approval/i);
  assert.equal(captured.length, 0, 'executor does not run before approval');
  assert.ok(start.interruptPayload.matchedRules.some((rule) => rule.id === gateRule.id));

  const resumed = await workflows.resumeRun('owner', start.id, { approved: true }, (node, context) => {
    captured.push({ nodeId: node.id, toolName: context.toolName, args: context.args });
    return { sent: true };
  });
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.state.sent, true);
  assert.equal(resumed.state.after, 'sent=true');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].toolName, 'send_email');
  assert.equal(captured[0].args.password, '[REDACTED_SECRET]');
  assert.equal(captured[0].args.card, '[REDACTED_PAN]');
  assert.equal(captured[0].args.to, 'a@example.com');

  const trace = traces.getTrace('owner', resumed.traceId);
  const toolSpans = trace.spans.filter((span) => span.metadata.toolName === 'send_email');
  assert.ok(toolSpans.length >= 1);
  const evaluation = traces.evaluateTrace('owner', resumed.traceId, {
    mustCallTools: ['send_email'],
    forbidTools: ['danger'],
    outputContains: ['sent'],
  });
  assert.equal(evaluation.passed, true);
  assert.equal(evaluation.score, 1);
  assert.ok(trace.spans.some((span) => JSON.stringify(span).includes('[REDACTED_PAN]')));
  assert.ok(trace.spans.every((span) => !JSON.stringify(span).includes('4111 1111')));

  const expensive = workflows.createWorkflow('owner', {
    name: 'expensive-wave1',
    entryNode: 'call',
    nodes: [{ id: 'call', kind: 'tool', config: { toolName: 'expensive_tool', args: {}, estimatedCostUsd: 0.5 } }],
  });
  const denied = await workflows.startRun('owner', expensive.id, {});
  assert.equal(denied.status, 'failed');
  assert.match(denied.error, /cost cap/);

  middleware.deleteRule('owner', gateRule.id);
  middleware.deleteRule('owner', costRule.id);
});

// ---------------------------------------------------------------------------
// 2. Memory layers
// ---------------------------------------------------------------------------

test('3-layer memory: upsert, edit, delete, English + Persian recall ranking and caps', () => {
  const profile = 'member-mem-a';
  const other = 'member-mem-b';

  const first = memory.put(profile, {
    layer: 'semantic', namespace: 'work', key: 'editor',
    content: 'My favorite editor is Neovim and I use it every day', tags: ['tools'], confidence: 0.9,
  });
  assert.equal(first.layer, 'semantic');
  assert.equal(first.profileId, profile);
  const updated = memory.put(profile, {
    layer: 'semantic', namespace: 'work', key: 'editor',
    content: 'My favorite editor is Neovim with LazyVim', tags: ['tools', 'vim'], confidence: 0.95,
  });
  assert.equal(updated.id, first.id, 'upsert keeps the row id');
  assert.equal(updated.content, 'My favorite editor is Neovim with LazyVim');
  assert.equal(memory.list(profile, { layer: 'semantic', namespace: 'work' }).length, 1);

  memory.put(profile, { layer: 'procedural', key: 'deploy', content: 'To deploy run npm test then npm start', confidence: 0.8 });
  memory.put(profile, { layer: 'episodic', key: 'trip', content: 'Yesterday I walked through Tehran bazaar; دیروز در تهران قدم زدم', confidence: 0.7 });

  const recalled = memory.recall(profile, { query: 'nim neovim editor' });
  assert.ok(recalled.length >= 1);
  assert.equal(recalled[0].key, 'editor');
  assert.equal(recalled[0].accessCount, 1);
  assert.ok(Number.isInteger(recalled[0].lastAccessedAtMs));
  assert.ok(recalled[0].score > 0);

  const second = memory.recall(profile, { query: 'neovim' });
  assert.equal(second[0].accessCount, 2, 'access count increments on recall');

  // Confidence breaks ties and influences ranking.
  const high = memory.put(profile, { layer: 'semantic', key: 'py-high', content: 'python notes', confidence: 0.95 });
  const low = memory.put(profile, { layer: 'semantic', key: 'py-low', content: 'python notes', confidence: 0.1 });
  const ranked = memory.recall(profile, { query: 'python' });
  const ids = ranked.map((entry) => entry.id);
  assert.ok(ids.indexOf(high.id) < ids.indexOf(low.id), 'higher confidence ranks first');

  // Persian normalization: ZWNJ, Arabic yeh/kaf, diacritics and Persian digits.
  assert.deepEqual(tokenize('می\u200cرود كتاب ۱۲۳ Hello!'), ['میرود', 'کتاب', '123', 'hello']);
  assert.equal(normalizeText('كتاب'), normalizeText('کتاب'));
  memory.put(profile, {
    layer: 'semantic', key: 'fa-1',
    content: 'کاربر هر روز می\u200cرود به کتابخانه در ساعت ۱۲۳۴',
  });
  const persianRecall = memory.recall(profile, { query: 'میرود كتابخانه 1234' });
  assert.equal(persianRecall[0].key, 'fa-1');
  const persianAnswer = memory.recall(profile, { query: 'تهران' });
  assert.equal(persianAnswer[0].key, 'trip');

  // Layer and namespace filters.
  assert.equal(memory.recall(profile, { query: 'deploy', layers: ['procedural'] })[0].key, 'deploy');
  assert.equal(memory.recall(profile, { query: 'neovim', layers: ['episodic'] }).length, 0);
  assert.equal(memory.recall(profile, { query: 'neovim', namespace: 'work' })[0].key, 'editor');
  assert.equal(memory.list(profile, { layers: ['episodic', 'procedural'] }).length, 2);

  // Update and delete.
  const edited = memory.update(profile, high.id, { content: 'python advanced notes', tags: ['py'], confidence: 0.5 });
  assert.equal(edited.content, 'python advanced notes');
  assert.deepEqual(edited.tags, ['py']);
  assert.equal(edited.confidence, 0.5);
  assert.equal(memory.get(profile, high.id).key, 'py-high');
  memory.delete(profile, high.id);
  assert.equal(memory.get(profile, high.id), null);
  assert.equal(memory.recall(profile, { query: 'advanced' }).length, 0);
  assert.throws(() => memory.delete(profile, high.id), /Memory not found/);

  // Caps and validation.
  assert.throws(() => memory.put(profile, { layer: 'semantic', key: 'big', content: 'x'.repeat(4001) }), /4000/);
  assert.throws(() => memory.put(profile, { layer: 'wrong', key: 'k', content: 'c' }), /layer/);

  // Strict cross-profile isolation.
  const otherMemory = memory.put(other, { layer: 'semantic', key: 'secret', content: 'zanzibar secret plan' });
  memory.put(profile, { layer: 'semantic', key: 'secret', content: 'owner own zanzibar' });
  assert.equal(memory.list(other).length, 1);
  assert.equal(memory.get(profile, otherMemory.id), null);
  const ownerRecall = memory.recall(profile, { query: 'zanzibar' });
  assert.equal(ownerRecall.length, 1);
  assert.equal(ownerRecall[0].content, 'owner own zanzibar');
  assert.throws(() => memory.delete(profile, otherMemory.id), /Memory not found/);
  assert.throws(() => memory.update(profile, otherMemory.id, { content: 'hack' }), /Memory not found/);
});

// ---------------------------------------------------------------------------
// 3. Agentic RAG
// ---------------------------------------------------------------------------

test('Agentic RAG: Markdown + Persian indexing, query rewrite, BM25, citations and isolation', () => {
  const profile = 'member-rag-a';
  const other = 'member-rag-b';

  const docEn = rag.indexDocument(profile, {
    title: 'Agent Guide',
    sourceType: 'markdown',
    sourceRef: 'docs/agent-guide.md',
    content: '# Installation\nRun npm install my-agent to install the package. Then start the server.\n\n# Deployment\nUse docker compose up for deployment. Check the logs after startup.',
  });
  assert.equal(docEn.title, 'Agent Guide');
  assert.ok(docEn.chunkCount >= 2, 'Markdown headings produce separate chunks');
  assert.equal(docEn.sourceRef, 'docs/agent-guide.md');

  const chunks = chunkDocumentContent('# One\nFirst paragraph.\n\n# Two\nSecond paragraph.', { chunkSize: 1000, chunkOverlap: 0 });
  assert.deepEqual(chunks.map((chunk) => chunk.heading), ['One', 'Two']);

  const docFa = rag.indexDocument(profile, {
    title: 'راهنمای فارسی',
    sourceType: 'note',
    sourceRef: 'fa/guide',
    content: '# نصب\nبرای نصب برنامه دستور npm install را اجرا کنید.\n\n# پشتیبان\u200cگیری\nبرای پشتیبان گیری از داده ها استفاده کنید.',
  });
  assert.ok(docFa.chunkCount >= 2);

  const english = rag.retrieve(profile, { query: 'npm install', topK: 5 });
  assert.ok(english.length >= 1);
  const top = english[0];
  assert.equal(top.docId, docEn.id);
  assert.equal(top.title, 'Agent Guide');
  assert.equal(top.sourceType, 'markdown');
  assert.equal(top.sourceRef, 'docs/agent-guide.md');
  assert.equal(top.heading, 'Installation');
  assert.ok(Number.isInteger(top.chunkIndex));
  assert.ok(top.score > 0);
  assert.ok(['high', 'medium', 'low'].includes(top.grade));
  assert.equal(top.grade, 'high');
  assert.ok(top.excerpt.includes('npm install'));
  assert.deepEqual(
    Object.keys(top).sort(),
    ['chunkIndex', 'docId', 'excerpt', 'grade', 'heading', 'score', 'sourceRef', 'sourceType', 'title'].sort(),
  );

  const persian = rag.retrieve(profile, { query: 'دستور نصب برنامه', topK: 5 });
  assert.ok(persian.length >= 1);
  assert.equal(persian[0].docId, docFa.id);
  assert.equal(persian[0].title, 'راهنمای فارسی');
  assert.equal(persian[0].grade, 'high');

  const backup = rag.retrieve(profile, { query: 'پشتیبان گیری', topK: 5 });
  assert.ok(backup.length >= 1);
  assert.equal(backup[0].heading, 'پشتیبان\u200cگیری');
  const backupJoined = rag.retrieve(profile, { query: 'پشتیبانگیری', topK: 5 });
  assert.ok(backupJoined.length >= 1);

  const noRewrite = rag.retrieve(profile, { query: 'npm install', rewriteQueries: false });
  assert.deepEqual(noRewrite.map((entry) => entry.docId), english.map((entry) => entry.docId));

  const variants = rewriteQuery('How to install the packages?');
  assert.ok(variants.length >= 2);
  assert.equal(variants[0], 'how to install the packages?');
  assert.ok(variants.includes('install packages'));
  assert.ok(variants.includes('install package'));
  assert.deepEqual(rewriteQuery('How to install the packages?'), variants);
  const faVariants = rewriteQuery('نصب برنامه\u200cها');
  assert.ok(faVariants.some((entry) => entry.includes('برنامه')));

  // BM25 ranking: higher term frequency ranks higher.
  const tfHigh = rag.indexDocument(profile, { title: 'TF High', sourceType: 'note', content: 'quantum quantum quantum notes' });
  const tfLow = rag.indexDocument(profile, { title: 'TF Low', sourceType: 'note', content: 'a short note about quantum' });
  const quantum = rag.retrieve(profile, { query: 'quantum', topK: 5 });
  assert.equal(quantum[0].title, 'TF High');
  const highIndex = quantum.findIndex((entry) => entry.docId === tfHigh.id);
  const lowIndex = quantum.findIndex((entry) => entry.docId === tfLow.id);
  assert.ok(highIndex !== -1 && lowIndex !== -1 && highIndex < lowIndex);

  // Source type filter.
  const onlyNotes = rag.retrieve(profile, { query: 'npm install deployment', sourceTypes: ['note'] });
  assert.ok(onlyNotes.every((entry) => entry.sourceType === 'note'));

  // Replacement by sourceRef keeps one document.
  const before = rag.listDocuments(profile).length;
  const replaced = rag.indexDocument(profile, {
    title: 'Agent Guide v2', sourceType: 'markdown', sourceRef: 'docs/agent-guide.md',
    content: '# Install\nBrand new hyperdrive instructions.',
  });
  assert.equal(replaced.id, docEn.id);
  assert.equal(rag.listDocuments(profile).length, before);
  assert.equal(rag.retrieve(profile, { query: 'oldkeyword' }).length, 0);
  assert.equal(rag.retrieve(profile, { query: 'npm' }).some((entry) => entry.docId === docEn.id), false);
  const hyper = rag.retrieve(profile, { query: 'hyperdrive' });
  assert.equal(hyper[0].title, 'Agent Guide v2');

  // Replace by explicit docId.
  const explicit = rag.indexDocument(profile, {
    docId: 'custom-doc-1', title: 'Custom', content: 'first custom content about bassoon',
  });
  assert.equal(explicit.id, 'custom-doc-1');
  rag.indexDocument(profile, { docId: 'custom-doc-1', title: 'Custom', content: 'second custom content about oboe' });
  assert.equal(rag.retrieve(profile, { query: 'bassoon' }).length, 0);
  assert.equal(rag.retrieve(profile, { query: 'oboe' })[0].docId, 'custom-doc-1');

  // Delete.
  const deleted = rag.deleteDocument(profile, tfHigh.id);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.deleted, true);
  assert.equal(rag.retrieve(profile, { query: 'quantum' }).some((entry) => entry.docId === tfHigh.id), false);
  assert.throws(() => rag.deleteDocument(profile, tfHigh.id), /Document not found/);

  // Validation and caps.
  assert.throws(() => rag.indexDocument(profile, { title: 'x', content: 'y'.repeat(2 * 1024 * 1024 + 1) }), /2 MiB/);
  assert.throws(() => rag.indexDocument(profile, { title: 'x', content: 'text', chunkSize: 50, chunkOverlap: 10 }), /chunkSize/);
  assert.throws(() => rag.indexDocument(profile, { title: 'x', content: 'text', chunkSize: 200, chunkOverlap: 200 }), /chunkOverlap/);
  assert.throws(() => rag.retrieve(profile, { query: 'x', topK: 51 }), /topK/);

  // Strict cross-profile isolation.
  const ownerDoc = rag.indexDocument(profile, { title: 'Owner Zanzibar', content: 'zanzibar private owner data' });
  const memberDoc = rag.indexDocument(other, { title: 'Member Zanzibar', content: 'zanzibar private member data' });
  const ownerHits = rag.retrieve(profile, { query: 'zanzibar' });
  assert.ok(ownerHits.length >= 1);
  assert.ok(ownerHits.every((entry) => entry.docId !== memberDoc.id));
  const memberHits = rag.retrieve(other, { query: 'zanzibar' });
  assert.equal(memberHits.length, 1);
  assert.equal(memberHits[0].docId, memberDoc.id);
  assert.equal(rag.listDocuments(other).length, 1);
  assert.throws(() => rag.deleteDocument(other, ownerDoc.id), /Document not found/);
});

// ---------------------------------------------------------------------------
// 4. Middleware
// ---------------------------------------------------------------------------

test('Middleware: PII redaction of PANs, API keys, Bearer tokens, English and Persian OTPs and fields', () => {
  const pan = 'My card is 4111 1111 1111 1111 please charge it';
  assert.match(redactSensitiveText(pan), /\[REDACTED_PAN\]/);
  assert.equal(redactSensitiveText(pan).includes('4111'), false);

  for (const secret of ['sk-abcdef1234567890', 'ghp_abcdefghijklmnopqrst', 'AIzaSyA1234567890abcdef', 'Bearer abcdefghijkl.mnop']) {
    const out = redactSensitiveText(`token ${secret} end`);
    assert.equal(out.includes(secret), false, secret);
    assert.match(out, /\[REDACTED_(?:API_KEY|TOKEN)\]/);
  }

  const otpEn = redactSensitiveText('Your verification code is 483920 and OTP: 998877');
  assert.equal(otpEn.includes('483920'), false);
  assert.equal(otpEn.includes('998877'), false);
  assert.ok(otpEn.includes('[REDACTED_OTP]'));

  const otpFa = redactSensitiveText('کد تأیید: ۱۲۳۴۵۶ و رمز یکبار مصرف ۹۸۷۶');
  assert.equal(/[۰-۹0-9]{4,}/.test(otpFa), false, otpFa);
  assert.ok(otpFa.includes('[REDACTED_OTP]'));

  const passwordText = redactSensitiveText('password is hunter2 and token=abc12345');
  assert.equal(passwordText.includes('hunter2'), false);
  assert.equal(passwordText.includes('abc12345'), false);
  assert.ok(passwordText.includes('[REDACTED_SECRET]'));

  const original = {
    user: 'ali',
    password: 'p@ss',
    nested: { token: 'tok', card: 'card 4111 1111 1111 1111', otp: 'OTP 123456', note: 'hello sk-abcdef1234567890' },
  };
  const redacted = redactSensitiveValue(original);
  assert.equal(redacted.user, 'ali');
  assert.equal(redacted.password, '[REDACTED_SECRET]');
  assert.equal(redacted.nested.token, '[REDACTED_SECRET]');
  assert.equal(redacted.nested.card.includes('4111'), false);
  assert.equal(redacted.nested.otp.includes('123456'), false);
  assert.equal(redacted.nested.note.includes('sk-abcdef1234567890'), false);
  assert.equal(original.password, 'p@ss', 'input is not mutated');
  assert.equal(original.nested.token, 'tok');
});

test('Middleware: rules CRUD, approval gate, cost cap, rate limit, retry policy and context trim', () => {
  const profile = 'member-mw-a';
  const other = 'member-mw-b';

  const gate = middleware.createRule(profile, {
    kind: 'approval_gate', name: 'money gate', priority: 20, config: { tools: ['wire_transfer'], reason: 'Money move needs approval.' },
  });
  const cap = middleware.createRule(profile, {
    kind: 'cost_cap', name: 'cap 0.5', priority: 10, config: { maxCostUsd: 0.5 },
  });
  const retry = middleware.createRule(profile, {
    kind: 'retry', name: 'retry net', priority: 30,
    config: { maxRetries: 2, baseDelayMs: 50, maxDelayMs: 1000, retryOnErrors: ['ETIMEDOUT'] },
  });
  const rate = middleware.createRule(profile, {
    kind: 'rate_limit', name: 'rate 2', priority: 40, config: { maxCallsPerMinute: 2, windowMs: 60000 },
  });
  const pii = middleware.createRule(profile, { kind: 'pii_redact', name: 'pii hard', priority: 5, config: {} });
  assert.equal(pii.enabled, true);

  const listed = middleware.listRules(profile);
  assert.equal(listed.length, 5);
  assert.deepEqual(listed.map((rule) => rule.priority), [5, 10, 20, 30, 40]);
  assert.equal(middleware.listRules(other).length, 0, 'rules are profile isolated');

  // Hard PII redaction cannot be disabled.
  assert.throws(() => middleware.createRule(profile, { kind: 'pii_redact', name: 'off', enabled: false }), /cannot be disabled/);
  assert.throws(() => middleware.updateRule(profile, pii.id, { enabled: false }), /cannot be disabled/);

  // Approval gate + PII scrubbing.
  const check = middleware.evaluateBeforeTool(profile, {
    toolName: 'wire_transfer',
    args: { password: 'hunter2', pan: '4111 1111 1111 1111', amount: 500 },
    estimatedCostUsd: 0.1,
  });
  assert.equal(check.decision, 'require_approval');
  assert.equal(check.reason, 'Money move needs approval.');
  assert.equal(check.sanitizedArgs.password, '[REDACTED_SECRET]');
  assert.equal(check.sanitizedArgs.pan, '[REDACTED_SECRET]');
  assert.equal(check.sanitizedArgs.amount, 500);
  assert.ok(check.matchedRules.some((rule) => rule.id === gate.id));
  assert.ok(check.matchedRules.some((rule) => rule.id === pii.id));

  // Cost cap denies and overrides a lower-priority approval gate.
  const denied = middleware.evaluateBeforeTool(profile, {
    toolName: 'wire_transfer', args: {}, estimatedCostUsd: 2,
  });
  assert.equal(denied.decision, 'deny');
  assert.match(denied.reason, /cost cap/);
  assert.ok(denied.matchedRules.some((rule) => rule.id === cap.id));

  // A cheap allowed tool.
  const allowed = middleware.evaluateBeforeTool(profile, {
    toolName: 'read_file', args: { path: 'notes.md', token: 'secret' }, estimatedCostUsd: 0.01,
  });
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.sanitizedArgs.token, '[REDACTED_SECRET]');

  // Retry policy: idempotent retries with backoff, caps, errors and non-idempotent guard.
  const retry1 = middleware.evaluateRetry(profile, { toolName: 'fetch', attempt: 1, errorCode: 'ETIMEDOUT', idempotent: true });
  assert.deepEqual(retry1, { retry: true, delayMs: 50, reason: 'retry_scheduled' });
  const retry2 = middleware.evaluateRetry(profile, { toolName: 'fetch', attempt: 2, errorCode: 'ETIMEDOUT', idempotent: true });
  assert.equal(retry2.retry, true);
  assert.equal(retry2.delayMs, 100);
  const retry3 = middleware.evaluateRetry(profile, { toolName: 'fetch', attempt: 3, errorCode: 'ETIMEDOUT', idempotent: true });
  assert.equal(retry3.retry, false);
  assert.equal(retry3.reason, 'max_retries_exceeded');
  const nonIdempotent = middleware.evaluateRetry(profile, { toolName: 'charge', attempt: 1, errorCode: 'ETIMEDOUT', idempotent: false });
  assert.equal(nonIdempotent.retry, false);
  assert.equal(nonIdempotent.reason, 'non_idempotent');
  const otherError = middleware.evaluateRetry(profile, { toolName: 'fetch', attempt: 1, errorCode: 'EFAIL', idempotent: true });
  assert.equal(otherError.retry, false);
  assert.equal(otherError.reason, 'error_not_retryable');
  assert.equal(middleware.evaluateRetry(other, { toolName: 'fetch', attempt: 1, errorCode: 'ETIMEDOUT', idempotent: true }).reason, 'no_retry_rule');

  const updatedRetry = middleware.updateRule(profile, retry.id, { config: { maxRetries: 1, baseDelayMs: 10, retryOnErrors: ['ETIMEDOUT'], retryNonIdempotent: true } });
  assert.equal(updatedRetry.config.retryNonIdempotent, true);
  assert.equal(middleware.evaluateRetry(profile, { toolName: 'charge', attempt: 1, errorCode: 'ETIMEDOUT', idempotent: false }).retry, true);

  // Rate limit denies the third call in the window.
  const r1 = middleware.evaluateBeforeTool(profile, { toolName: 'rate_probe', args: {} });
  const r2 = middleware.evaluateBeforeTool(profile, { toolName: 'rate_probe', args: {} });
  const r3 = middleware.evaluateBeforeTool(profile, { toolName: 'rate_probe', args: {} });
  assert.equal(r1.decision, 'allow');
  assert.equal(r2.decision, 'allow');
  assert.equal(r3.decision, 'deny');
  assert.match(r3.reason, /Rate limit/);

  // Delete rules.
  middleware.deleteRule(profile, rate.id);
  middleware.deleteRule(profile, gate.id);
  middleware.deleteRule(profile, cap.id);
  middleware.deleteRule(profile, retry.id);
  middleware.deleteRule(profile, pii.id);
  assert.equal(middleware.listRules(profile).length, 0);
  assert.equal(middleware.evaluateBeforeTool(profile, { toolName: 'anything', args: {} }).decision, 'allow');

  // Context trim keeps the system prompt and recent turns in order within maxChars.
  const messages = [
    { role: 'system', content: 'SYSTEM RULES' },
    { role: 'user', content: 'old question 1' },
    { role: 'assistant', content: 'old answer 1' },
    { role: 'user', content: 'recent question' },
    { role: 'assistant', content: 'recent answer' },
  ];
  const trimmed = trimContext(messages, { maxChars: 60, keepRecent: 2 });
  assert.equal(trimmed[0].role, 'system');
  assert.equal(trimmed[0].content, 'SYSTEM RULES');
  assert.ok(trimmed.length <= 3);
  assert.equal(trimmed[trimmed.length - 1].content, 'recent answer');
  const totalChars = trimmed.reduce((sum, entry) => sum + entry.content.length, 0);
  assert.ok(totalChars <= 60, `trimmed length ${totalChars}`);
  const stringTrim = trimContext(['a'.repeat(50), 'b'.repeat(50), 'tail'], { maxChars: 20, keepRecent: 2 });
  assert.equal(stringTrim[stringTrim.length - 1], 'tail');
  const huge = trimContext([{ role: 'user', content: 'z'.repeat(100) }], { maxChars: 10, keepRecent: 1 });
  assert.equal(huge.length, 1);
  assert.ok(huge[0].content.length <= 10);
  assert.ok(huge[0].content.endsWith('…'));
  assert.throws(() => trimContext('not array'), /messages/);
});

// ---------------------------------------------------------------------------
// 5. Traces and offline evals
// ---------------------------------------------------------------------------

test('Traces: span tree, automatic secret scrubbing, offline eval scoring and profile isolation', () => {
  const profile = 'member-trace-a';
  const other = 'member-trace-b';
  const trace = traces.startTrace(profile, {
    name: 'eval-trace',
    kind: 'workflow',
    input: { password: 'hunter2', note: 'card 4111 1111 1111 1111 key sk-abcdef1234567890' },
    summary: { note: 'Bearer abcdefghijkl.mnop', secret: 'top-secret' },
    metadata: { token: 'ghp_abcdefghijklmnopqrst' },
  });
  assert.equal(trace.input.password, '[REDACTED_SECRET]');
  assert.equal(trace.input.note.includes('4111'), false);
  assert.equal(trace.input.note.includes('sk-abcdef1234567890'), false);
  assert.equal(trace.summary.note.includes('abcdefghijkl'), false);
  assert.equal(trace.summary.secret, '[REDACTED_SECRET]');
  assert.equal(trace.metadata.token, '[REDACTED_SECRET]');

  const root = traces.addSpan(profile, trace.id, { name: 'workflow', kind: 'workflow', input: { ok: true } });
  const search = traces.addSpan(profile, trace.id, {
    name: 'search', kind: 'tool', parentSpanId: root.id,
    input: { query: 'BAN 4111111111111111' },
    output: { result: 'found', token: 'sk-abcdef1234567890' },
    metadata: { toolName: 'search', apiKey: 'AIzaSyA1234567890abcdef' },
    costUsd: 0.1,
  });
  const ragSpan = traces.addSpan(profile, trace.id, {
    name: 'rag', kind: 'rag', parentSpanId: root.id,
    output: { results: [{ docId: 'd1' }, { docId: 'd2' }] },
    metadata: { citationCount: 2 },
    costUsd: 0.2,
  });
  assert.equal(search.input.query.includes('4111'), false);
  assert.equal(search.output.token, '[REDACTED_SECRET]');
  assert.equal(search.metadata.apiKey, '[REDACTED_SECRET]');

  const finished = traces.finishTrace(profile, trace.id, {
    status: 'completed',
    output: { answer: 'The answer is 42', leaked: 'password: hunter2' },
    summary: { note: 'token sk-abcdef1234567890' },
  });
  assert.equal(finished.status, 'completed');
  assert.equal(finished.costUsd, 0.3);
  assert.ok(finished.durationMs >= 0);
  assert.equal(finished.output.leaked, 'password: [REDACTED_SECRET]');
  assert.equal(finished.summary.note.includes('sk-abcdef1234567890'), false);

  const detail = traces.getTrace(profile, trace.id);
  assert.equal(detail.trace.id, trace.id);
  assert.deepEqual(detail.spans.map((span) => span.id), [root.id, search.id, ragSpan.id]);
  assert.equal(detail.spanTree.length, 1);
  assert.equal(detail.spanTree[0].id, root.id);
  assert.deepEqual(detail.spanTree[0].children.map((child) => child.id), [search.id, ragSpan.id]);

  // Bad parent and cross-profile access are refused.
  assert.throws(() => traces.addSpan(profile, trace.id, { name: 'orphan', parentSpanId: 'missing-parent' }), /Parent span/);
  assert.throws(() => traces.addSpan(other, trace.id, { name: 'hack' }), /Trace not found/);
  assert.throws(() => traces.getTrace(other, trace.id), /Trace not found/);
  assert.equal(traces.listTraces(other).length, 0);

  const evaluation = traces.evaluateTrace(profile, trace.id, {
    maxDurationMs: 100000,
    maxCostUsd: 0.25,
    mustCallTools: ['search'],
    forbidTools: ['danger'],
    outputContains: ['42'],
    minRagCitations: 2,
  });
  assert.equal(evaluation.score, 0.8333);
  assert.equal(evaluation.passed, false);
  assert.equal(evaluation.checks.length, 6);
  const byName = Object.fromEntries(evaluation.checks.map((entry) => [entry.name, entry]));
  assert.equal(byName.maxDurationMs.passed, true);
  assert.equal(byName.maxCostUsd.passed, false);
  assert.equal(byName.mustCallTools.passed, true);
  assert.equal(byName.forbidTools.passed, true);
  assert.equal(byName.outputContains.passed, true);
  assert.equal(byName.minRagCitations.passed, true);

  const perfect = traces.evaluateTrace(profile, trace.id, {
    maxCostUsd: 1,
    mustCallTools: ['search'],
    forbidTools: ['danger'],
    outputContains: ['answer'],
    minRagCitations: 1,
  });
  assert.equal(perfect.score, 1);
  assert.equal(perfect.passed, true);
  const evals = traces.listEvals(profile, { traceId: trace.id });
  assert.equal(evals.length, 2);
  assert.equal(evals[0].passed, true);

  assert.throws(() => traces.evaluateTrace(profile, trace.id, {}), /at least one check/);
  assert.throws(() => traces.evaluateTrace(profile, trace.id, { unknownCheck: 1 }), /Unknown check/);
  assert.throws(() => traces.evaluateTrace(other, trace.id, { maxCostUsd: 1 }), /Trace not found/);

  // Listing and deletion.
  assert.ok(traces.listTraces(profile).some((entry) => entry.id === trace.id && entry.spanCount === 3));
  const deleted = traces.deleteTrace(profile, trace.id);
  assert.deepEqual(deleted, { ok: true, id: trace.id });
  assert.throws(() => traces.getTrace(profile, trace.id), /Trace not found/);
  assert.equal(traces.listEvals(profile, { traceId: trace.id }).length, 0);
});

test('Traces auto-prune beyond 500 per profile', () => {
  const profile = 'member-trace-prune';
  const ids = [];
  for (let index = 0; index < 505; index += 1) {
    const trace = traces.startTrace(profile, { name: `prune-${index}` });
    ids.push(trace.id);
  }
  const row = store.db.prepare('SELECT COUNT(*) AS n FROM lc_traces WHERE profile_id = ?').get(profile);
  assert.equal(row.n, MAX_TRACES_PER_PROFILE);
  assert.throws(() => traces.getTrace(profile, ids[0]), /Trace not found/);
  assert.equal(traces.getTrace(profile, ids[504]).trace.name, 'prune-504');
});

// ---------------------------------------------------------------------------
// HTTP /api/lc routes
// ---------------------------------------------------------------------------

test('HTTP /api/lc routes: workflows, runs, resume, rewind and delete', async () => {
  const listed = await srv.request('/api/lc/workflows');
  assert.equal(listed.status, 200, listed.text);
  assert.ok(Array.isArray(listed.body.workflows));

  const created = await srv.request('/api/lc/workflows', {
    method: 'POST',
    body: {
      name: `http-workflow-${Date.now()}`,
      description: 'HTTP route workflow',
      entryNode: 'hello',
      nodes: [{ id: 'hello', kind: 'prompt', config: { template: 'Hi {{who}}', outputKey: 'message' } }],
      edges: [],
    },
  });
  assert.equal(created.status, 201, created.text);
  const workflow = created.body.workflow;
  assert.ok(workflow.id);

  const fetched = await srv.request(`/api/lc/workflows/${workflow.id}`);
  assert.equal(fetched.status, 200, fetched.text);
  assert.equal(fetched.body.workflow.id, workflow.id);

  const started = await srv.request(`/api/lc/workflows/${workflow.id}/run`, {
    method: 'POST',
    body: { initialState: { who: 'HTTP' } },
  });
  assert.equal(started.status, 201, started.text);
  const run = started.body.run;
  assert.equal(run.status, 'completed');
  assert.equal(run.state.message, 'Hi HTTP');
  assert.equal(run.checkpoints.length, 1);
  assert.ok(run.traceId);

  const runs = await srv.request(`/api/lc/runs?workflowId=${workflow.id}`);
  assert.equal(runs.status, 200, runs.text);
  assert.ok(runs.body.runs.some((entry) => entry.id === run.id));
  const runDetail = await srv.request(`/api/lc/runs/${run.id}`);
  assert.equal(runDetail.status, 200, runDetail.text);
  assert.equal(runDetail.body.run.id, run.id);
  assert.equal(runDetail.body.run.checkpoints.length, 1);

  // Approval workflow via HTTP: approve and deny.
  const approval = await srv.request('/api/lc/workflows', {
    method: 'POST',
    body: {
      name: `http-approval-${Date.now()}`,
      entryNode: 'gate',
      nodes: [{ id: 'gate', kind: 'approval', config: { message: 'Proceed over HTTP?' } }],
    },
  });
  assert.equal(approval.status, 201, approval.text);
  const approvalId = approval.body.workflow.id;
  const wait = await srv.request(`/api/lc/workflows/${approvalId}/run`, { method: 'POST', body: {} });
  assert.equal(wait.status, 201, wait.text);
  assert.equal(wait.body.run.status, 'waiting_approval');
  const approved = await srv.request(`/api/lc/runs/${wait.body.run.id}/resume`, {
    method: 'POST',
    body: { approved: true, note: 'http ok' },
  });
  assert.equal(approved.status, 200, approved.text);
  assert.equal(approved.body.run.status, 'completed');
  assert.equal(approved.body.run.state.approvalNote, 'http ok');

  const waitDeny = await srv.request(`/api/lc/workflows/${approvalId}/run`, { method: 'POST', body: {} });
  const denied = await srv.request(`/api/lc/runs/${waitDeny.body.run.id}/resume`, {
    method: 'POST',
    body: { approved: false },
  });
  assert.equal(denied.status, 200, denied.text);
  assert.equal(denied.body.run.status, 'cancelled');

  // Rewind over HTTP.
  const chain = await srv.request('/api/lc/workflows', {
    method: 'POST',
    body: {
      name: `http-chain-${Date.now()}`,
      entryNode: 'a',
      nodes: [
        { id: 'a', kind: 'prompt', config: { template: 'A', outputKey: 'a' } },
        { id: 'b', kind: 'transform', config: { mapping: { b: 'B' } } },
      ],
      edges: [{ from: 'a', to: 'b' }],
    },
  });
  assert.equal(chain.status, 201, chain.text);
  const chainRun = await srv.request(`/api/lc/workflows/${chain.body.workflow.id}/run`, { method: 'POST', body: {} });
  assert.equal(chainRun.status, 201, chainRun.text);
  assert.equal(chainRun.body.run.status, 'completed');
  const checkpoint = chainRun.body.run.checkpoints[0];
  const rewound = await srv.request(`/api/lc/runs/${chainRun.body.run.id}/rewind`, {
    method: 'POST',
    body: { checkpointId: checkpoint.id, statePatch: { a: 'patched' } },
  });
  assert.equal(rewound.status, 200, rewound.text);
  assert.equal(rewound.body.run.status, 'rewound');
  assert.equal(rewound.body.run.state.a, 'patched');
  const continued = await srv.request(`/api/lc/runs/${chainRun.body.run.id}/resume`, {
    method: 'POST',
    body: { approved: true },
  });
  assert.equal(continued.status, 200, continued.text);
  assert.equal(continued.body.run.status, 'completed');
  assert.equal(continued.body.run.state.a, 'patched');
  assert.equal(continued.body.run.state.b, 'B');

  const removed = await srv.request(`/api/lc/workflows/${workflow.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200, removed.text);
  assert.equal(removed.body.ok, true);
  assert.equal((await srv.request(`/api/lc/workflows/${workflow.id}`)).status, 404);

  // Save a trace id from the first run for the traces route test later.
  globalThis.__lcHttpTraceId = run.traceId;
});

test('HTTP /api/lc routes: memory, RAG, middleware, traces and evals with profile header', async () => {
  const profileCreated = await srv.request('/api/spaces/profiles', {
    method: 'POST', body: { displayName: 'HTTP Member', profileId: 'member-http' },
  });
  assert.ok(profileCreated.status === 201 || profileCreated.status === 409, profileCreated.text);
  // Memory.
  const created = await srv.request('/api/lc/memory', {
    method: 'POST',
    body: { layer: 'semantic', key: 'http-key', content: 'Owner HTTP memory about apples', namespace: 'http' },
  });
  assert.equal(created.status, 201, created.text);
  const memoryId = created.body.memory.id;
  assert.equal(created.body.memory.profileId, 'owner');

  const listed = await srv.request('/api/lc/memory?layer=semantic&namespace=http');
  assert.equal(listed.status, 200, listed.text);
  assert.ok(listed.body.memories.some((entry) => entry.id === memoryId));

  const recalled = await srv.request('/api/lc/memory/recall', {
    method: 'POST', body: { query: 'apples' },
  });
  assert.equal(recalled.status, 200, recalled.text);
  assert.ok(recalled.body.memories.some((entry) => entry.id === memoryId));
  assert.ok(recalled.body.memories[0].score > 0);

  const patched = await srv.request(`/api/lc/memory/${memoryId}`, {
    method: 'PATCH', body: { content: 'Owner HTTP memory about oranges', confidence: 0.9 },
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.body.memory.content, 'Owner HTTP memory about oranges');

  // Profile header isolation.
  const memberCreated = await srv.request('/api/lc/memory', {
    method: 'POST',
    headers: { 'x-myagent-profile': 'member-http' },
    body: { layer: 'semantic', key: 'http-key', content: 'Member HTTP memory about zebras' },
  });
  assert.equal(memberCreated.status, 201, memberCreated.text);
  assert.equal(memberCreated.body.memory.profileId, 'member-http');
  const memberId = memberCreated.body.memory.id;

  const ownerZebra = await srv.request('/api/lc/memory/recall', { method: 'POST', body: { query: 'zebras' } });
  assert.equal(ownerZebra.status, 200, ownerZebra.text);
  assert.equal(ownerZebra.body.memories.some((entry) => entry.id === memberId), false);
  const memberZebra = await srv.request('/api/lc/memory/recall', {
    method: 'POST', headers: { 'x-myagent-profile': 'member-http' }, body: { query: 'zebras' },
  });
  assert.ok(memberZebra.body.memories.some((entry) => entry.id === memberId));
  const mismatch = await srv.request('/api/lc/memory', {
    method: 'POST',
    headers: { 'x-myagent-profile': 'member-http' },
    body: { profileId: 'owner', layer: 'semantic', key: 'k2', content: 'x' },
  });
  assert.equal(mismatch.status, 403);
  const memberDeleteOwner = await srv.request(`/api/lc/memory/${memoryId}`, {
    method: 'DELETE', headers: { 'x-myagent-profile': 'member-http' },
  });
  assert.equal(memberDeleteOwner.status, 404);
  const deletedMemory = await srv.request(`/api/lc/memory/${memoryId}`, { method: 'DELETE' });
  assert.equal(deletedMemory.status, 200, deletedMemory.text);
  assert.equal(deletedMemory.body.ok, true);

  // RAG.
  const doc = await srv.request('/api/lc/rag/docs', {
    method: 'POST',
    body: {
      title: 'HTTP Doc', sourceType: 'note', sourceRef: 'http://doc',
      content: '# Guide\nUse hyperdrive for fast travel between systems.',
    },
  });
  assert.equal(doc.status, 201, doc.text);
  const docId = doc.body.document.id;
  assert.ok(doc.body.document.chunkCount >= 1);
  const docs = await srv.request('/api/lc/rag/docs');
  assert.ok(docs.body.documents.some((entry) => entry.id === docId));
  const retrieved = await srv.request('/api/lc/rag/retrieve', {
    method: 'POST', body: { query: 'hyperdrive travel', topK: 3 },
  });
  assert.equal(retrieved.status, 200, retrieved.text);
  assert.ok(retrieved.body.rewrittenQueries.length >= 1);
  assert.ok(retrieved.body.results.length >= 1);
  assert.equal(retrieved.body.results[0].title, 'HTTP Doc');
  assert.equal(retrieved.body.results[0].docId, docId);
  const deletedDoc = await srv.request(`/api/lc/rag/docs/${docId}`, { method: 'DELETE' });
  assert.equal(deletedDoc.status, 200, deletedDoc.text);
  assert.equal(deletedDoc.body.deleted, true);
  assert.equal((await srv.request(`/api/lc/rag/docs/${docId}`, { method: 'DELETE' })).status, 404);

  // Middleware.
  const rule = await srv.request('/api/lc/middleware', {
    method: 'POST',
    body: { kind: 'approval_gate', name: 'http gate', config: { tools: ['wire_transfer'] } },
  });
  assert.equal(rule.status, 201, rule.text);
  const ruleId = rule.body.rule.id;
  const rules = await srv.request('/api/lc/middleware');
  assert.ok(rules.body.rules.some((entry) => entry.id === ruleId));
  const checked = await srv.request('/api/lc/middleware/check', {
    method: 'POST',
    body: {
      toolName: 'wire_transfer',
      args: { password: 'hunter2', card: '4111 1111 1111 1111' },
      estimatedCostUsd: 0.1,
    },
  });
  assert.equal(checked.status, 200, checked.text);
  assert.equal(checked.body.decision, 'require_approval');
  assert.equal(checked.body.sanitizedArgs.password, '[REDACTED_SECRET]');
  assert.match(checked.body.sanitizedArgs.card, /\[REDACTED_PAN\]/);
  const patchedRule = await srv.request(`/api/lc/middleware/${ruleId}`, {
    method: 'PATCH', body: { priority: 5, enabled: true },
  });
  assert.equal(patchedRule.status, 200, patchedRule.text);
  assert.equal(patchedRule.body.rule.priority, 5);
  assert.equal((await srv.request(`/api/lc/middleware/${ruleId}`, { method: 'DELETE' })).status, 200);

  // Traces and evals.
  const traceId = globalThis.__lcHttpTraceId;
  const traceList = await srv.request('/api/lc/traces');
  assert.equal(traceList.status, 200, traceList.text);
  assert.ok(traceList.body.traces.some((entry) => entry.id === traceId));
  const traceDetail = await srv.request(`/api/lc/traces/${traceId}`);
  assert.equal(traceDetail.status, 200, traceDetail.text);
  assert.equal(traceDetail.body.trace.id, traceId);
  assert.ok(Array.isArray(traceDetail.body.spans));
  assert.ok(Array.isArray(traceDetail.body.spanTree));
  const evaluated = await srv.request(`/api/lc/traces/${traceId}/eval`, {
    method: 'POST', body: { checks: { maxCostUsd: 1, outputContains: ['HTTP'] } },
  });
  assert.equal(evaluated.status, 201, evaluated.text);
  assert.equal(evaluated.body.evaluation.passed, true);
  assert.equal(evaluated.body.evaluation.score, 1);
  const evaluList = await srv.request(`/api/lc/evals?traceId=${traceId}`);
  assert.equal(evaluList.status, 200, evaluList.text);
  assert.ok(evaluList.body.evaluations.some((entry) => entry.traceId === traceId));
  const deletedTrace = await srv.request(`/api/lc/traces/${traceId}`, { method: 'DELETE' });
  assert.equal(deletedTrace.status, 200, deletedTrace.text);
  assert.equal((await srv.request(`/api/lc/traces/${traceId}`)).status, 404);
});

// ---------------------------------------------------------------------------
// MCP tools
// ---------------------------------------------------------------------------

test('MCP exposes all 19 lc_ tools and they work with profile isolation', async () => {
  const list = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(list.status, 200);
  const names = list.body.result.tools.map((tool) => tool.name);
  const expected = [
    'lc_workflow_create', 'lc_workflow_list', 'lc_workflow_run', 'lc_workflow_resume', 'lc_workflow_rewind',
    'lc_memory_put', 'lc_memory_recall', 'lc_memory_list', 'lc_memory_delete',
    'lc_rag_index', 'lc_rag_retrieve', 'lc_rag_list', 'lc_rag_delete',
    'lc_middleware_list', 'lc_middleware_set', 'lc_middleware_check',
    'lc_trace_list', 'lc_trace_get', 'lc_trace_eval',
  ];
  for (const name of expected) assert.ok(names.includes(name), `missing MCP tool ${name}`);
  assert.equal(list.body.result.tools.length, 80);

  const suffix = Date.now();
  const created = await srv.tool('lc_workflow_create', {
    name: `mcp-workflow-${suffix}`,
    entryNode: 'a',
    nodes: [
      { id: 'a', kind: 'prompt', config: { template: 'MCP {{value}}', outputKey: 'message' } },
      { id: 'b', kind: 'transform', config: { mapping: { done: 'yes' } } },
    ],
    edges: [{ from: 'a', to: 'b' }],
  });
  assert.equal(created.isError, false, created.text);
  const workflow = created.data.workflow;

  const listedWorkflows = await srv.tool('lc_workflow_list', {});
  assert.ok(listedWorkflows.data.workflows.some((entry) => entry.id === workflow.id));

  const started = await srv.tool('lc_workflow_run', { workflowId: workflow.id, initialState: { value: 'run' } });
  assert.equal(started.isError, false, started.text);
  const run = started.data.run;
  assert.equal(run.status, 'completed');
  assert.equal(run.state.message, 'MCP run');
  assert.equal(run.state.done, 'yes');

  const rewound = await srv.tool('lc_workflow_rewind', {
    runId: run.id,
    checkpointId: run.checkpoints[0].id,
    statePatch: { value: 'rewound' },
  });
  assert.equal(rewound.isError, false, rewound.text);
  assert.equal(rewound.data.run.status, 'rewound');
  assert.equal(rewound.data.run.state.value, 'rewound');

  const approvalWorkflow = await srv.tool('lc_workflow_create', {
    name: `mcp-approval-${suffix}`,
    entryNode: 'gate',
    nodes: [{ id: 'gate', kind: 'approval', config: { message: 'MCP approve?' } }],
  });
  assert.equal(approvalWorkflow.isError, false, approvalWorkflow.text);
  const waiting = await srv.tool('lc_workflow_run', { workflowId: approvalWorkflow.data.workflow.id });
  assert.equal(waiting.data.run.status, 'waiting_approval');
  const resumed = await srv.tool('lc_workflow_resume', { runId: waiting.data.run.id, approved: true, note: 'mcp ok' });
  assert.equal(resumed.isError, false, resumed.text);
  assert.equal(resumed.data.run.status, 'completed');

  // Memory tools.
  const put = await srv.tool('lc_memory_put', { layer: 'semantic', key: `mcp-${suffix}`, content: 'MCP penguin fact' });
  assert.equal(put.isError, false, put.text);
  const memoryId = put.data.memory.id;
  const listMem = await srv.tool('lc_memory_list', {});
  assert.ok(listMem.data.memories.some((entry) => entry.id === memoryId));
  const recall = await srv.tool('lc_memory_recall', { query: 'penguin' });
  assert.ok(recall.data.memories.some((entry) => entry.id === memoryId));
  const listOther = await srv.tool('lc_memory_list', { profileId: 'member-mcp-empty' });
  assert.equal(listOther.isError, true);
  assert.match(listOther.text, /bound profile/);
  const deletedMemory = await srv.tool('lc_memory_delete', { id: memoryId });
  assert.equal(deletedMemory.data.ok, true);

  // RAG tools.
  const indexed = await srv.tool('lc_rag_index', {
    title: 'MCP Doc', sourceType: 'markdown', sourceRef: `mcp/${suffix}`,
    content: '# Topic\nMarmalade recipe with oranges.',
  });
  assert.equal(indexed.isError, false, indexed.text);
  const docId = indexed.data.document.id;
  const ragList = await srv.tool('lc_rag_list', {});
  assert.ok(ragList.data.documents.some((entry) => entry.id === docId));
  const ragRetrieve = await srv.tool('lc_rag_retrieve', { query: 'marmalade oranges' });
  assert.equal(ragRetrieve.isError, false, ragRetrieve.text);
  assert.ok(ragRetrieve.data.results.some((entry) => entry.docId === docId));
  assert.ok(ragRetrieve.data.rewrittenQueries.length >= 1);
  const ragDelete = await srv.tool('lc_rag_delete', { docId });
  assert.equal(ragDelete.data.ok, true);

  // Middleware tools.
  const rule = await srv.tool('lc_middleware_set', {
    kind: 'approval_gate', name: `mcp gate ${suffix}`, config: { tools: ['shell_exec'] },
  });
  assert.equal(rule.isError, false, rule.text);
  const ruleId = rule.data.rule.id;
  const rules = await srv.tool('lc_middleware_list', {});
  assert.ok(rules.data.rules.some((entry) => entry.id === ruleId));
  const updateRule = await srv.tool('lc_middleware_set', { id: ruleId, priority: 7 });
  assert.equal(updateRule.data.rule.priority, 7);
  const check = await srv.tool('lc_middleware_check', {
    toolName: 'shell_exec', args: { password: 'pw', note: 'OTP: 123456' },
  });
  assert.equal(check.data.decision, 'require_approval');
  assert.equal(check.data.sanitizedArgs.password, '[REDACTED_SECRET]');
  assert.equal(check.data.sanitizedArgs.note.includes('123456'), false);
  const otherCheck = await srv.tool('lc_middleware_check', {
    toolName: 'shell_exec', args: {}, profileId: 'member-mcp-empty',
  });
  assert.equal(otherCheck.isError, true);
  assert.match(otherCheck.text, /bound profile/);

  // Trace tools.
  const traceList = await srv.tool('lc_trace_list', {});
  assert.ok(traceList.data.traces.some((entry) => entry.id === run.traceId));
  const traceGet = await srv.tool('lc_trace_get', { traceId: run.traceId });
  assert.equal(traceGet.isError, false, traceGet.text);
  assert.equal(traceGet.data.trace.id, run.traceId);
  assert.ok(traceGet.data.spans.length >= 2);
  const evalResult = await srv.tool('lc_trace_eval', {
    traceId: run.traceId, checks: { maxCostUsd: 1, outputContains: ['completed'] },
  });
  assert.equal(evalResult.isError, false, evalResult.text);
  assert.equal(evalResult.data.evaluation.score, 1);
  const hiddenTrace = await srv.tool('lc_trace_get', { traceId: run.traceId, profileId: 'member-mcp-empty' });
  assert.equal(hiddenTrace.isError, true);
  assert.match(hiddenTrace.text, /bound profile/);

  // Unknown fields are refused.
  const unknown = await srv.tool('lc_memory_put', { layer: 'semantic', key: 'k', content: 'c', surprise: true });
  assert.equal(unknown.isError, true);
});
// ---------------------------------------------------------------------------
// Regression tests for review findings C1-C2, H1-H6, M1-M8, L1-L6
// ---------------------------------------------------------------------------

test('C1 HTTP profile identity: query/body spoofing refused and loopback default is owner', async () => {
  const created = await srv.request('/api/spaces/profiles', {
    method: 'POST', body: { displayName: 'C1 Member', profileId: 'member-c1' },
  });
  assert.equal(created.status, 201, created.text);

  const queryOwner = await srv.request('/api/lc/traces?profileId=owner');
  assert.equal(queryOwner.status, 403);
  const queryActor = await srv.request('/api/lc/memory?actorProfileId=owner');
  assert.equal(queryActor.status, 403);

  const bodyOwner = await srv.request('/api/lc/memory', {
    method: 'POST', body: { layer: 'semantic', key: 'spoof', content: 'x', profileId: 'owner' },
  });
  assert.equal(bodyOwner.status, 403);
  const bodyMatching = await srv.request('/api/lc/memory', {
    method: 'POST',
    headers: { 'x-myagent-profile': 'member-c1' },
    body: { layer: 'semantic', key: 'spoof', content: 'x', profileId: 'member-c1' },
  });
  assert.equal(bodyMatching.status, 403);
  const unknownHeader = await srv.request('/api/lc/memory', {
    headers: { 'x-myagent-profile': 'member-does-not-exist' },
  });
  assert.equal(unknownHeader.status, 403);

  // Loopback without a header defaults to owner only.
  const ownerDefault = await srv.request('/api/lc/memory?namespace=c1-default');
  assert.equal(ownerDefault.status, 200, ownerDefault.text);
  assert.equal(ownerDefault.body.profileId, 'owner');

  // A member header reads and writes only that member profile.
  const memberWrite = await srv.request('/api/lc/memory', {
    method: 'POST',
    headers: { 'x-myagent-profile': 'member-c1' },
    body: { layer: 'semantic', namespace: 'c1', key: 'k', content: 'member only data' },
  });
  assert.equal(memberWrite.status, 201, memberWrite.text);
  assert.equal(memberWrite.body.memory.profileId, 'member-c1');
  const memberList = await srv.request('/api/lc/memory?namespace=c1', {
    headers: { 'x-myagent-profile': 'member-c1' },
  });
  assert.equal(memberList.body.memories.length, 1);
  const ownerList = await srv.request('/api/lc/memory?namespace=c1');
  assert.equal(ownerList.body.memories.length, 0);
  const spoofPatch = await srv.request(`/api/lc/memory/${memberWrite.body.memory.id}`, {
    method: 'PATCH',
    headers: { 'x-myagent-profile': 'member-c1' },
    body: { content: 'changed', profileId: 'owner' },
  });
  assert.equal(spoofPatch.status, 403);
});

test('C2 MCP LC tools are bound to one profile and refuse another profileId', async () => {
  const put = await srv.tool('lc_memory_put', { layer: 'semantic', key: 'bound-test', content: 'bound profile data' });
  assert.equal(put.isError, false, put.text);
  const memoryId = put.data.memory.id;
  const calls = [
    ['lc_memory_list', { profileId: 'member-victim' }],
    ['lc_memory_delete', { id: memoryId, profileId: 'member-victim' }],
    ['lc_workflow_list', { profileId: 'member-victim' }],
    ['lc_trace_list', { profileId: 'member-victim' }],
  ];
  for (const [name, args] of calls) {
    const result = await srv.tool(name, args);
    assert.equal(result.isError, true, name);
    assert.match(result.text, /bound profile/);
  }
  const equalBound = await srv.tool('lc_memory_list', { profileId: 'owner' });
  assert.equal(equalBound.isError, false, equalBound.text);

  const boundMcp = createMcp({ store, boundProfile: 'member-bound-c2' });
  const created = await boundMcp.handleRpc({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'lc_memory_put', arguments: { layer: 'semantic', key: 'b2', content: 'bound member data' } },
  });
  const createdData = JSON.parse(created.result.content[0].text);
  assert.equal(createdData.memory.profileId, 'member-bound-c2');
  const denied = await boundMcp.handleRpc({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'lc_memory_list', arguments: { profileId: 'owner' } },
  });
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /bound profile/);
  await srv.tool('lc_memory_delete', { id: memoryId });
});

test('H1 rewind only accepts completed checkpoints and cannot skip approval, failed or cancelled', async () => {
  const wf = workflows.createWorkflow('owner', {
    name: 'h1-gate',
    entryNode: 'gate',
    nodes: [
      { id: 'gate', kind: 'approval', config: { message: 'Gate' } },
      { id: 'pay', kind: 'transform', config: { mapping: { paid: true } } },
    ],
    edges: [{ from: 'gate', to: 'pay' }],
  });
  const waiting = await workflows.startRun('owner', wf.id, {});
  assert.equal(waiting.status, 'waiting_approval');
  const waitingCp = waiting.checkpoints[waiting.checkpoints.length - 1];
  assert.equal(waitingCp.status, 'waiting_approval');
  await expectError(() => workflows.rewindRun('owner', waiting.id, waitingCp.id), 409, /completed checkpoint/);

  const failWf = workflows.createWorkflow('owner', {
    name: 'h1-fail',
    entryNode: 'boom',
    nodes: [{ id: 'boom', kind: 'tool', config: { toolName: 'boom' } }],
  });
  const failed = await workflows.startRun('owner', failWf.id, {}, () => { throw new Error('boom'); });
  assert.equal(failed.status, 'failed');
  await expectError(
    () => workflows.rewindRun('owner', failed.id, failed.checkpoints[failed.checkpoints.length - 1].id),
    409,
    /completed checkpoint/,
  );

  const cancelled = await workflows.resumeRun('owner', waiting.id, { approved: false });
  assert.equal(cancelled.status, 'cancelled');
  await expectError(
    () => workflows.rewindRun('owner', cancelled.id, cancelled.checkpoints[cancelled.checkpoints.length - 1].id),
    409,
    /completed checkpoint/,
  );

  const okWf = workflows.createWorkflow('owner', {
    name: 'h1-ok',
    entryNode: 'a',
    nodes: [
      { id: 'a', kind: 'transform', config: { mapping: { a: 1 } } },
      { id: 'b', kind: 'transform', config: { mapping: { b: 2 } } },
    ],
    edges: [{ from: 'a', to: 'b' }],
  });
  const run = await workflows.startRun('owner', okWf.id, {});
  const rewound = workflows.rewindRun('owner', run.id, run.checkpoints[0].id);
  assert.equal(rewound.status, 'rewound');
});

test('H2 approval binds tool name and arguments; statePatch mutation re-interrupts', async () => {
  const rule = middleware.createRule('owner', {
    kind: 'approval_gate',
    name: 'h2-gate',
    priority: 1,
    config: { tools: ['wire_h2'] },
  });
  const wf = workflows.createWorkflow('owner', {
    name: 'h2-wf',
    entryNode: 'send',
    nodes: [{
      id: 'send', kind: 'tool',
      config: { toolName: 'wire_h2', args: { to: '{{to}}', amount: '{{amount}}' } },
    }],
  });
  const calls = [];
  const executor = (node, context) => {
    calls.push({ toolName: context.toolName, args: context.args });
    return { ok: true };
  };
  const waiting = await workflows.startRun('owner', wf.id, { to: 'alice', amount: 10 }, executor);
  assert.equal(waiting.status, 'waiting_approval');
  assert.equal(waiting.interruptPayload.toolName, 'wire_h2');
  assert.equal(waiting.interruptPayload.args.to, 'alice');
  assert.equal(typeof waiting.interruptPayload.toolCallHash, 'string');

  const mutated = await workflows.resumeRun(
    'owner', waiting.id, { approved: true, statePatch: { to: 'mallory', amount: 9999 } }, executor,
  );
  assert.equal(mutated.status, 'waiting_approval');
  assert.equal(mutated.interruptPayload.args.to, 'mallory');
  assert.equal(mutated.interruptPayload.args.amount, '9999');
  assert.notEqual(mutated.interruptPayload.toolCallHash, waiting.interruptPayload.toolCallHash);
  assert.equal(calls.length, 0, 'mutated call did not execute');

  const approved = await workflows.resumeRun('owner', mutated.id, { approved: true }, executor);
  assert.equal(approved.status, 'completed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.to, 'mallory');
  assert.equal(Number(calls[0].args.amount), 9999);

  // Node-level requiresApproval on a tool node also snapshots and protects the call.
  const nodeWf = workflows.createWorkflow('owner', {
    name: 'h2-node-wf',
    entryNode: 'send',
    nodes: [{
      id: 'send', kind: 'tool', requiresApproval: true,
      config: { toolName: 'node_tool_h2', args: { url: '{{url}}' } },
    }],
  });
  const nodeCalls = [];
  const nodeExec = (node, context) => { nodeCalls.push(context.args); return { ok: true }; };
  const nodeWait = await workflows.startRun('owner', nodeWf.id, { url: 'https://safe.example' }, nodeExec);
  assert.equal(nodeWait.status, 'waiting_approval');
  assert.equal(nodeWait.interruptPayload.toolName, 'node_tool_h2');
  assert.equal(nodeWait.interruptPayload.args.url, 'https://safe.example');
  assert.equal(typeof nodeWait.interruptPayload.toolCallHash, 'string');
  const nodeMutated = await workflows.resumeRun(
    'owner', nodeWait.id, { approved: true, statePatch: { url: 'https://evil.example' } }, nodeExec,
  );
  assert.equal(nodeMutated.status, 'waiting_approval');
  assert.equal(nodeCalls.length, 0);
  const nodeDone = await workflows.resumeRun('owner', nodeMutated.id, { approved: true }, nodeExec);
  assert.equal(nodeDone.status, 'completed');
  assert.equal(nodeCalls.length, 1);
  assert.equal(nodeCalls[0].url, 'https://evil.example');
  middleware.deleteRule('owner', rule.id);
});

test('H3 redaction covers numeric PANs, new keys, JSON/camelCase secrets, separators, Bearer and spaced OTPs', () => {
  assert.equal(redactSensitiveValue({ card: 4111111111111111 }).card, '[REDACTED_PAN]');
  assert.equal(redactSensitiveValue({ cc: 4111111111111111 }).cc, '[REDACTED_PAN]');
  assert.equal(redactSensitiveValue({ number: 4111111111111111 }).number, '[REDACTED_PAN]');
  assert.equal(redactSensitiveValue({ nested: { x: 4111111111111111 } }).nested.x, '[REDACTED_PAN]');
  const keyed = redactSensitiveValue({
    verificationCode: '123456', otpCode: '123456', secretKey: 'abc', xApiKey: 'def',
    sessionToken: 'ghi', passphrase: 'jkl', apiSecret: 'mno', privateKey: 'pqr',
  });
  for (const key of Object.keys(keyed)) assert.equal(keyed[key], '[REDACTED_SECRET]', key);
  assert.ok(!redactSensitiveText('{"password":"hunter2"}').includes('hunter2'));
  assert.match(redactSensitiveText('{"otpCode":"123456"}'), /\[REDACTED_SECRET\]/);
  assert.ok(!redactSensitiveText('accessToken=abc12345').includes('abc12345'));
  assert.ok(!redactSensitiveText('secretKey=abc12345').includes('abc12345'));

  for (const pan of [
    '4111  1111  1111  1111', '4111\t1111\t1111\t1111', '4111.1111.1111.1111',
    '4111\u00A01111\u00A01111\u00A01111', '4111-1111-1111-1111', '4111111111111111',
  ]) {
    const out = redactSensitiveText(`card ${pan}`);
    assert.match(out, /\[REDACTED_PAN\]/, pan);
    assert.equal(/\d{4}/.test(out), false, out);
  }
  assert.equal(redactSensitiveText('Bearer abcdefgh%secret'), 'Bearer [REDACTED_TOKEN]');
  assert.equal(redactSensitiveText('Bearer abcd'), 'Bearer [REDACTED_TOKEN]');
  assert.ok(!redactSensitiveText('code 123 456').includes('123'));
  assert.ok(!redactSensitiveText('verification code 123-456').includes('456'));
  assert.match(redactSensitiveText('OTP: 1234567890'), /\[REDACTED_OTP\]/);
  assert.match(redactSensitiveText('کد تَأیید ۱۲۳۴۵'), /\[REDACTED_OTP\]/);

  const t = traces.startTrace('member-h3', {
    name: 'leak password: hunter2',
    input: { card: 4111111111111111, json: '{"password":"hunter2"}', note: 'code 123 456' },
    metadata: { verificationCode: '654321' },
  });
  assert.ok(!t.name.includes('hunter2'));
  assert.equal(t.input.card, '[REDACTED_PAN]');
  assert.ok(!JSON.stringify(t).includes('hunter2'));
  assert.ok(!JSON.stringify(t).includes('654321'));
  assert.ok(!JSON.stringify(t).includes('123 456'));
  const s = traces.addSpan('member-h3', t.id, {
    name: 'token sk-abcdef1234567890',
    status: 'Bearer abcdefgh%secret',
    input: { sessionToken: 'ghi' },
  });
  assert.ok(!JSON.stringify(s).includes('sk-abcdef1234567890'));
  assert.ok(!JSON.stringify(s).includes('abcdefgh'));
  assert.equal(s.input.sessionToken, '[REDACTED_SECRET]');
});

test('H4 RAG enforces chunkSize floor, chunk caps, sourceTypes cap and precomputed tokens', () => {
  const profile = 'member-h4';
  assert.throws(() => rag.indexDocument(profile, { title: 'x', content: 'hello', chunkSize: 99 }), /chunkSize/);
  const big = Array.from({ length: 2100 }, (_, i) => `para${i} ${'x'.repeat(110)}`).join('\n\n');
  assert.throws(
    () => rag.indexDocument(profile, { title: 'Big', content: big, chunkSize: 100, chunkOverlap: 0 }),
    /at most 2000 chunks/,
  );
  assert.equal(rag.listDocuments(profile).length, 0, 'failed index rolls back');

  const doc = rag.indexDocument(profile, { title: 'Common', content: 'common term appears here again common' });
  const tooMany = Array.from({ length: 21 }, (_, i) => `type${i}`);
  assert.throws(() => rag.retrieve(profile, { query: 'common', sourceTypes: tooMany }), /at most 20/);
  assert.throws(() => rag.retrieve(profile, { query: 'common', sourceTypes: ['BAD TYPE'] }), /sourceType/);
  const deduped = rag.retrieve(profile, { query: 'common', sourceTypes: ['note', 'note'] });
  assert.equal(deduped.length, 1);

  const row = store.db.prepare(
    'SELECT tokens_json, normalized_content, heading_tokens_json FROM lc_rag_chunks WHERE profile_id = ? AND doc_id = ?'
  ).get(profile, doc.id);
  assert.ok(row.normalized_content.startsWith('common term'));
  assert.ok(Array.isArray(JSON.parse(row.heading_tokens_json)));

  // Per-profile chunk and corpus byte quotas roll back before insert.
  const limited = createAgenticRagService({ store, maxChunksPerProfile: 3, maxCorpusBytesPerProfile: 2000 });
  const quotaProfile = 'member-h4-quota';
  limited.indexDocument(quotaProfile, { title: 'One', content: 'alpha beta', chunkSize: 100, chunkOverlap: 0 });
  limited.indexDocument(quotaProfile, { title: 'Two', content: 'gamma delta', chunkSize: 100, chunkOverlap: 0 });
  limited.indexDocument(quotaProfile, { title: 'Three', content: 'epsilon zeta', chunkSize: 100, chunkOverlap: 0 });
  assert.throws(
    () => limited.indexDocument(quotaProfile, { title: 'Four', content: 'eta theta', chunkSize: 100, chunkOverlap: 0 }),
    /at most 3 RAG chunks/,
  );
  assert.equal(limited.listDocuments(quotaProfile).length, 3);
  assert.throws(
    () => limited.indexDocument(quotaProfile, { title: 'Big', content: 'y'.repeat(2100), chunkSize: 100, chunkOverlap: 0 }),
    /bytes of RAG documents/,
  );
});

test('H5 lifetime step cap, rewind cap and run cap keep storage bounded', async () => {
  const wf = workflows.createWorkflow('owner', {
    name: 'h5-rewind-wf',
    entryNode: 'a',
    nodes: [
      { id: 'a', kind: 'transform', config: { mapping: { a: 1 } } },
      { id: 'b', kind: 'transform', config: { mapping: { b: 2 } } },
    ],
    edges: [{ from: 'a', to: 'b' }],
  });
  const run = await workflows.startRun('owner', wf.id, {});
  assert.equal(run.status, 'completed');
  let rewindCapHit = false;
  for (let i = 0; i < 15; i += 1) {
    try {
      workflows.rewindRun('owner', run.id, run.checkpoints[0].id);
      await workflows.resumeRun('owner', run.id, { approved: true });
    } catch (err) {
      assert.equal(err.status, 409);
      assert.match(err.message, /rewind cap/);
      rewindCapHit = true;
      break;
    }
  }
  assert.equal(rewindCapHit, true, 'rewind cap reached');

  const nodes = [];
  const edges = [];
  for (let i = 0; i < 20; i += 1) {
    nodes.push({ id: `n${i}`, kind: 'transform', config: { mapping: { [`k${i}`]: i } } });
  }
  for (let i = 0; i < 19; i += 1) edges.push({ from: `n${i}`, to: `n${i + 1}` });
  const longWf = workflows.createWorkflow('owner', { name: 'h5-steps-wf', entryNode: 'n0', nodes, edges });
  const longRun = await workflows.startRun('owner', longWf.id, {});
  assert.equal(longRun.status, 'completed');
  assert.equal(longRun.stepCount, 20);
  let stepFailure = null;
  for (let i = 0; i < 6; i += 1) {
    workflows.rewindRun('owner', longRun.id, longRun.checkpoints[0].id);
    const resumed = await workflows.resumeRun('owner', longRun.id, { approved: true });
    if (resumed.status === 'failed') {
      stepFailure = resumed;
      break;
    }
  }
  assert.ok(stepFailure, 'lifetime step cap failed the run');
  assert.match(stepFailure.error, /lifetime step cap/);
  assert.ok(stepFailure.stepCount <= 100);

  const capWf = workflows.createWorkflow('member-h5runs', {
    name: 'h5-runs-wf',
    entryNode: 'a',
    nodes: [{ id: 'a', kind: 'transform', config: { mapping: { a: 1 } } }],
  });
  for (let i = 0; i < 105; i += 1) {
    const capped = await workflows.startRun('member-h5runs', capWf.id, {});
    assert.equal(capped.status, 'completed');
  }
  const runCount = store.db.prepare(
    'SELECT COUNT(*) AS n FROM lc_workflow_runs WHERE profile_id = ?'
  ).get('member-h5runs').n;
  assert.equal(runCount, 100);
});

test('H6 HTTP and MCP share rate limits; buckets are bounded and swept', async () => {
  const rule = await srv.request('/api/lc/middleware', {
    method: 'POST',
    body: {
      kind: 'rate_limit', name: 'h6-shared', priority: 1,
      config: { maxCallsPerMinute: 1, windowMs: 60000 },
    },
  });
  assert.equal(rule.status, 201, rule.text);
  const ruleId = rule.body.rule.id;
  const toolName = `h6_tool_${Date.now()}`;
  const httpFirst = await srv.request('/api/lc/middleware/check', {
    method: 'POST', body: { toolName, args: {} },
  });
  assert.equal(httpFirst.status, 200);
  assert.equal(httpFirst.body.decision, 'allow');
  const mcpSecond = await srv.tool('lc_middleware_check', { toolName, args: {} });
  assert.equal(mcpSecond.isError, false, mcpSecond.text);
  assert.equal(mcpSecond.data.decision, 'deny');
  assert.match(mcpSecond.data.reason, /Rate limit/);
  await srv.request(`/api/lc/middleware/${ruleId}`, { method: 'DELETE' });

  const local = createMiddlewareService({ store, maxRateBuckets: 5, rateSweepIntervalMs: 1 });
  const profile = 'member-h6-local';
  const localRule = local.createRule(profile, {
    kind: 'rate_limit', name: 'short', config: { maxCallsPerMinute: 1, windowMs: 100 },
  });
  for (let i = 0; i < 20; i += 1) local.evaluateBeforeTool(profile, { toolName: `tool_${i}`, args: {} });
  assert.ok(local.rateBucketCount() <= 5, 'bucket map stays bounded');
  await new Promise((resolve) => setTimeout(resolve, 120));
  local.evaluateBeforeTool(profile, { toolName: 'fresh', args: {} });
  assert.ok(local.rateBucketCount() <= 1, `expired buckets swept, got ${local.rateBucketCount()}`);
  local.deleteRule(profile, localRule.id);
});

test('M1 eval tool-call checks ignore waiting and denied (not executed) tool spans', async () => {
  const rule = middleware.createRule('owner', {
    kind: 'approval_gate', name: 'm1-gate', priority: 1, config: { tools: ['m1_tool'] },
  });
  const wf = workflows.createWorkflow('owner', {
    name: 'm1-wf',
    entryNode: 'call',
    nodes: [{ id: 'call', kind: 'tool', config: { toolName: 'm1_tool', args: {} } }],
  });
  const waiting = await workflows.startRun('owner', wf.id, {});
  assert.equal(waiting.status, 'waiting_approval');
  const waitingEval = traces.evaluateTrace('owner', waiting.traceId, {
    mustCallTools: ['m1_tool'], forbidTools: ['m1_tool'],
  });
  let byName = Object.fromEntries(waitingEval.checks.map((entry) => [entry.name, entry]));
  assert.equal(byName.mustCallTools.passed, false);
  assert.equal(byName.forbidTools.passed, true);

  const done = await workflows.resumeRun('owner', waiting.id, { approved: true });
  assert.equal(done.status, 'completed');
  const doneEval = traces.evaluateTrace('owner', waiting.traceId, {
    mustCallTools: ['m1_tool'], forbidTools: ['m1_tool'],
  });
  byName = Object.fromEntries(doneEval.checks.map((entry) => [entry.name, entry]));
  assert.equal(byName.mustCallTools.passed, true);
  assert.equal(byName.forbidTools.passed, false);

  const waiting2 = await workflows.startRun('owner', wf.id, {});
  const cancelled = await workflows.resumeRun('owner', waiting2.id, { approved: false });
  assert.equal(cancelled.status, 'cancelled');
  const cancelledEval = traces.evaluateTrace('owner', waiting2.traceId, { mustCallTools: ['m1_tool'] });
  assert.equal(cancelledEval.checks[0].passed, false);
  middleware.deleteRule('owner', rule.id);
});

test('M2 RAG handles constructor token and high-DF common terms without NaN or noise drop', () => {
  const profile = 'member-m2';
  const ctorDoc = rag.indexDocument(profile, {
    title: 'Ctor', content: 'The constructor pattern and another constructor call',
  });
  const row = store.db.prepare(
    'SELECT tokens_json FROM lc_rag_chunks WHERE profile_id = ? AND doc_id = ?'
  ).get(profile, ctorDoc.id);
  const frequencies = JSON.parse(row.tokens_json);
  assert.equal(typeof frequencies.constructor, 'number');
  assert.equal(frequencies.constructor, 2);
  const constructorResult = rag.retrieve(profile, { query: 'constructor' });
  assert.ok(constructorResult.length >= 1);
  assert.equal(constructorResult[0].docId, ctorDoc.id);
  assert.ok(Number.isFinite(constructorResult[0].score));

  const commonProfile = 'member-m2-common';
  for (let i = 0; i < 5; i += 1) {
    rag.indexDocument(commonProfile, {
      title: `Common ${i}`, content: `ubiquitous sharedterm document ${i}`,
      chunkSize: 100, chunkOverlap: 0,
    });
  }
  const common = rag.retrieve(commonProfile, { query: 'ubiquitous' });
  assert.equal(common.length, 5, 'common term present in every chunk is not dropped');
  assert.ok(common.every((entry) => Number.isFinite(entry.score) && entry.score > 0));
});

test('M3 retry loop stops at the total deadline and checkpoints the failure', async () => {
  const profile = 'member-m3';
  const rule = middleware.createRule(profile, {
    kind: 'retry', name: 'slow retry',
    config: {
      maxRetries: 10, baseDelayMs: 200, maxDelayMs: 200,
      retryOnErrors: ['EFAIL'], retryNonIdempotent: true,
    },
  });
  const wf = workflows.createWorkflow(profile, {
    name: 'm3-wf',
    entryNode: 'call',
    nodes: [{ id: 'call', kind: 'tool', config: { toolName: 'flaky', idempotent: true } }],
  });
  const fast = createWorkflowsService({ store, traces, middleware, rag, maxRetryTotalMs: 60 });
  let attempts = 0;
  const started = Date.now();
  const run = await fast.startRun(profile, wf.id, {}, () => {
    attempts += 1;
    const error = new Error('boom');
    error.code = 'EFAIL';
    throw error;
  });
  const elapsed = Date.now() - started;
  assert.equal(run.status, 'failed');
  assert.match(run.error, /retry deadline/);
  assert.equal(attempts, 1);
  assert.ok(elapsed < 1000, `deadline enforced quickly: ${elapsed}`);
  assert.equal(run.checkpoints[run.checkpoints.length - 1].status, 'failed');
  middleware.deleteRule(profile, rule.id);
});

test('M4 rewind and delete are refused while a run awaits its executor', async () => {
  const profile = 'member-m4';
  const wf = workflows.createWorkflow(profile, {
    name: 'm4-wf',
    entryNode: 'slow',
    nodes: [{ id: 'slow', kind: 'tool', config: { toolName: 'slow_tool' } }],
  });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const pending = workflows.startRun(profile, wf.id, {}, async () => {
    await gate;
    return { done: true };
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const row = store.db.prepare('SELECT id, status FROM lc_workflow_runs WHERE profile_id = ?').get(profile);
  assert.equal(row.status, 'running');
  assert.throws(
    () => workflows.rewindRun(profile, row.id, '00000000-0000-4000-8000-000000000000'),
    (err) => err.status === 409 && /running/.test(err.message),
  );
  assert.throws(
    () => workflows.deleteWorkflow(profile, wf.id),
    (err) => err.status === 409 && /running/.test(err.message),
  );
  release();
  const run = await pending;
  assert.equal(run.status, 'completed');
  assert.equal(run.state.done, true);
});

test('M5 ids are per profile and memory ids must be UUIDs without cross-profile oracle', () => {
  const a = 'member-m5-a';
  const b = 'member-m5-b';
  const docA = rag.indexDocument(a, { docId: 'shared-doc-id', title: 'A', content: 'alpha unique word' });
  const docB = rag.indexDocument(b, { docId: 'shared-doc-id', title: 'B', content: 'beta unique word' });
  assert.equal(docA.id, 'shared-doc-id');
  assert.equal(docB.id, 'shared-doc-id');
  assert.equal(rag.retrieve(a, { query: 'beta' }).length, 0);
  assert.equal(rag.retrieve(b, { query: 'beta' }).length, 1);
  assert.throws(() => rag.indexDocument(a, { title: 'long id', content: 'x', docId: 'x'.repeat(90) }), /docId/);

  assert.throws(
    () => memory.put(a, { layer: 'semantic', key: 'badid', content: 'x', id: 'recall' }),
    /UUID/,
  );
  assert.throws(
    () => memory.put(a, { layer: 'semantic', key: 'badid2', content: 'x', id: 'not-a-uuid' }),
    /UUID/,
  );
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  const mA = memory.put(a, { layer: 'semantic', key: 'same-id', content: 'alpha', id: uuid });
  const mB = memory.put(b, { layer: 'semantic', key: 'same-id', content: 'beta', id: uuid });
  assert.equal(mA.id, uuid);
  assert.equal(mB.id, uuid);
  memory.update(b, uuid, { content: 'beta2' });
  assert.equal(memory.get(a, uuid).content, 'alpha');
  assert.equal(memory.get(b, uuid).content, 'beta2');
  assert.equal(memory.list(a).length, 1);
});

test('M6 middleware rules are capped per profile and evaluation loads only enabled rules', () => {
  const profile = 'member-m6';
  for (let i = 0; i < 100; i += 1) {
    middleware.createRule(profile, {
      kind: 'retry', name: `rule-${i}`, priority: i + 1, config: { maxRetries: 1 },
    });
  }
  assert.equal(middleware.listRules(profile).length, 100);
  assert.throws(
    () => middleware.createRule(profile, { kind: 'retry', name: 'overflow', config: {} }),
    (err) => err.status === 409 && /at most 100/.test(err.message),
  );
  const rules = middleware.listRules(profile);
  middleware.updateRule(profile, rules[0].id, { enabled: false });
  const retry = middleware.evaluateRetry(profile, {
    toolName: 'x', attempt: 1, errorCode: 'E', idempotent: true,
  });
  assert.equal(typeof retry.retry, 'boolean');
});

test('M7 trace names and statuses are scrubbed, spans are capped and big fields are truncated', () => {
  const profile = 'member-m7';
  const trace = traces.startTrace(profile, {
    name: 'password: hunter2',
    kind: 'Bearer abcdefgh%secret',
    runId: 'token=abc12345',
    input: { text: 'Bearer abcdefgh%secret' },
  });
  assert.ok(!trace.name.includes('hunter2'));
  assert.equal(trace.kind, 'Bearer [REDACTED_TOKEN]');
  assert.equal(trace.runId, 'token=[REDACTED_SECRET]');
  const span = traces.addSpan(profile, trace.id, {
    name: 'secretKey=abc12345',
    kind: 'tool',
    status: 'x-api-key: abc123',
    input: { big: 'y'.repeat(40000) },
  });
  assert.ok(!span.name.includes('abc12345'));
  assert.equal(span.status, 'x-api-key: [REDACTED_SECRET]');
  assert.equal(span.input.truncated, true);
  assert.ok(span.input.originalBytes > 32000);

  for (let i = 1; i < MAX_SPANS_PER_TRACE; i += 1) {
    traces.addSpan(profile, trace.id, { name: `s${i}` });
  }
  assert.throws(
    () => traces.addSpan(profile, trace.id, { name: 'overflow' }),
    (err) => err.status === 409 && /at most/.test(err.message),
  );

  const bigTrace = traces.startTrace(profile, { name: 'big', input: { big: 'z'.repeat(70000) } });
  assert.equal(bigTrace.input.truncated, true);
  traces.finishTrace(profile, bigTrace.id, { status: 'completed', output: { big: 'z'.repeat(70000) } });
  const finished = traces.getTrace(profile, bigTrace.id).trace;
  assert.equal(finished.output.truncated, true);
});

test('M8 condition node config is validated at createWorkflow time and fails closed', async () => {
  await expectError(
    () => workflows.createWorkflow('owner', {
      name: 'm8-missing-key', entryNode: 'c', nodes: [{ id: 'c', kind: 'condition', config: {} }],
    }),
    400, /config.key/,
  );
  await expectError(
    () => workflows.createWorkflow('owner', {
      name: 'm8-bad-op', entryNode: 'c',
      nodes: [{ id: 'c', kind: 'condition', config: { key: 'x', op: 'eval', value: 1 } }],
    }),
    400, /config.op/,
  );
  await expectError(
    () => workflows.createWorkflow('owner', {
      name: 'm8-missing-value', entryNode: 'c',
      nodes: [{ id: 'c', kind: 'condition', config: { key: 'x', op: 'eq' } }],
    }),
    400, /value/,
  );
  const wf = workflows.createWorkflow('owner', {
    name: 'm8-ok', entryNode: 'c',
    nodes: [{ id: 'c', kind: 'condition', config: { key: 'x', op: 'eq', value: 1 } }],
  });
  const run = await workflows.startRun('owner', wf.id, { x: 1 });
  assert.equal(run.status, 'completed');
  assert.equal(run.state.conditionResult, true);

  const corruptWf = workflows.createWorkflow('owner', {
    name: 'm8-corrupt', entryNode: 'c',
    nodes: [{ id: 'c', kind: 'condition', config: { key: 'x', op: 'eq', value: 1 } }],
  });
  store.db.prepare('UPDATE lc_workflows SET nodes_json = ? WHERE id = ?').run(
    JSON.stringify([{ id: 'c', kind: 'condition', config: {}, requiresApproval: false, maxVisits: 10 }]),
    corruptWf.id,
  );
  const corrupt = await workflows.startRun('owner', corruptWf.id, { x: 1 });
  assert.equal(corrupt.status, 'failed');
  assert.match(corrupt.error, /needs config.key|valid config.op/i);
});

test('L1 memory recall and middleware check ids do not shadow PATCH/DELETE routes', async () => {
  const patchMemory = await srv.request('/api/lc/memory/recall', { method: 'PATCH', body: { content: 'x' } });
  assert.notEqual(patchMemory.status, 405);
  assert.equal(patchMemory.status, 400);
  const deleteMemory = await srv.request('/api/lc/memory/recall', { method: 'DELETE' });
  assert.notEqual(deleteMemory.status, 405);
  assert.equal(deleteMemory.status, 400);
  const patchMiddleware = await srv.request('/api/lc/middleware/check', { method: 'PATCH', body: { priority: 5 } });
  assert.notEqual(patchMiddleware.status, 405);
  const deleteMiddleware = await srv.request('/api/lc/middleware/check', { method: 'DELETE' });
  assert.notEqual(deleteMiddleware.status, 405);
  const recall = await srv.request('/api/lc/memory/recall', { method: 'POST', body: { query: 'zebras' } });
  assert.equal(recall.status, 200);
  const badId = await srv.request('/api/lc/memory', {
    method: 'POST', body: { id: 'recall', layer: 'semantic', key: 'k', content: 'c' },
  });
  assert.equal(badId.status, 400);
  assert.match(badId.body.error, /UUID/);
});

test('L2 normalizeText folds alef maksura and punctuation-only recall returns no results', () => {
  assert.equal(normalizeText('على'), normalizeText('علی'));
  assert.deepEqual(tokenize('على'), tokenize('علی'));
  const profile = 'member-l2';
  memory.put(profile, { layer: 'semantic', key: 'fa-alef', content: 'على الكتاب' });
  memory.put(profile, { layer: 'semantic', key: 'other', content: 'unrelated text' });
  assert.equal(memory.recall(profile, { query: 'علی' }).length, 1);
  assert.deepEqual(memory.recall(profile, { query: '!!! ... ???' }), []);
  assert.equal(memory.list(profile).length, 2);
});

test('L3 trace status follows rewind and resume, including pausing again on approval', async () => {
  const wf = workflows.createWorkflow('owner', {
    name: 'l3-wf',
    entryNode: 'a',
    nodes: [
      { id: 'a', kind: 'transform', config: { mapping: { a: 1 } } },
      { id: 'gate', kind: 'approval', config: { message: 'Again?' } },
      { id: 'b', kind: 'transform', config: { mapping: { b: 2 } } },
    ],
    edges: [{ from: 'a', to: 'gate' }, { from: 'gate', to: 'b' }],
  });
  const waiting = await workflows.startRun('owner', wf.id, {});
  assert.equal(waiting.status, 'waiting_approval');
  assert.equal(traces.getTrace('owner', waiting.traceId).trace.status, 'running');
  const rewound = workflows.rewindRun('owner', waiting.id, waiting.checkpoints[0].id);
  assert.equal(rewound.status, 'rewound');
  assert.equal(traces.getTrace('owner', rewound.traceId).trace.status, 'interrupted');
  const waitingAgain = await workflows.resumeRun('owner', waiting.id, { approved: true });
  assert.equal(waitingAgain.status, 'waiting_approval');
  assert.equal(traces.getTrace('owner', waitingAgain.traceId).trace.status, 'running');
  const done = await workflows.resumeRun('owner', waiting.id, { approved: true });
  assert.equal(done.status, 'completed');
  assert.equal(traces.getTrace('owner', done.traceId).trace.status, 'completed');
});

test('L4 lc_middleware_check description does not advertise missing HTTP routes', async () => {
  const list = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const tool = list.body.result.tools.find((entry) => entry.name === 'lc_middleware_check');
  assert.ok(tool);
  assert.equal(tool.description.includes('through the HTTP API'), false);
  const check = await srv.tool('lc_middleware_check', { toolName: 'x', args: {} });
  assert.equal(check.isError, false, check.text);
});

test('L5 trimContext keeps original message order and reserves space for recent turns', () => {
  const ordered = trimContext([
    { role: 'user', content: 'first' },
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'second' },
  ], { maxChars: 100, keepRecent: 5 });
  assert.deepEqual(ordered.map((message) => message.content), ['first', 'SYS', 'second']);
  const trimmed = trimContext([
    { role: 'system', content: 'S'.repeat(100) },
    { role: 'user', content: 'latest user question' },
  ], { maxChars: 40, keepRecent: 1 });
  const recentKept = trimmed.filter((message) => message.role !== 'system');
  assert.equal(recentKept.length, 1);
  assert.ok(recentKept[0].content.includes('latest'));
  const total = trimmed.reduce((sum, message) => sum + message.content.length, 0);
  assert.ok(total <= 40, `total chars ${total}`);
});
