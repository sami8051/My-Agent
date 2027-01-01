import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError, type FetchLike } from '../src/api/client.ts';
import {
  PRIVACY_NO_NOTICE_TEXT,
  TRUST_SUBTITLE_DEFAULT,
  commandExitText,
  commandStateLabel,
  configurationSummary,
  csvHeaderFilename,
  formatLimitUsd,
  formatTokenCount,
  hasMoreSteps,
  isTrustOlderServer,
  limitBody,
  limitChangeBody,
  limitChangeLabel,
  limitNeedsConfirm,
  limitsFromView,
  parsePreparedIssue,
  parsePrivacyNotice,
  parsePublicConfiguration,
  parseTraces,
  parseTrustCommandDetails,
  parseTrustStepPage,
  parseTrustView,
  parseTurnTrace,
  preparedStateLabel,
  safeCsvFilename,
  stepKindLabel,
  traceCallSummary,
  traceDuration,
  traceStatusLabel,
  trustErrorMessage,
  trustSpendingLine,
  trustSubtitle,
  validateLimit,
  type LimitField,
} from '../src/lib/trust.ts';
import type { TrustLimitPatch } from '../src/api/types.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// 1. Trust payload parsing and plain-language summaries
// ---------------------------------------------------------------------------

test('parseTrustView reads limits, month summary, entries and next cursor; partial answers stay safe', () => {
  const view = parseTrustView({
    entries: [
      {
        id: 'e1',
        messageId: 'm1',
        at: '2026-12-31T10:00:00.000Z',
        title: "Nod's inbox check",
        source: 'schedule',
        channel: 'web',
        error: null,
        costUsd: 0.021,
        preparedId: 'prepared-1',
        models: [{ provider: 'openai', model: 'gpt', billing: 'plan' }],
        actions: [
          {
            label: 'Read inbox',
            target: 'Gmail',
            because: { kind: 'schedule', text: 'Check my inbox' },
            read: true,
          },
          { label: '', target: 'Drop' },
        ],
      },
      { id: '', title: 'No id' },
      {
        id: 'e2',
        messageId: null,
        at: '2026-12-31T09:00:00.000Z',
        title: 'Chat reply',
        source: 'weird',
        channel: '',
        error: 'Nod failed',
        costUsd: -1,
        models: [],
        actions: [],
      },
    ],
    next: { at: '2026-12-31T09:00:00.000Z', id: 'e2' },
    week: { things: 3, actions: 5, spentUsd: 1.2, planUsd: 0.1 },
    month: {
      start: '2026-12-01T00:00:00.000Z',
      days: 31,
      elapsedDays: 31,
      spentUsd: 1.42,
      forecastUsd: 44,
      planUsd: 0.2,
      daily: [1.42],
      unpriced: false,
      planUsage: false,
      proactiveUsd: 0.12,
    },
    limit: { monthlyUsd: 200, reached: false },
    taskUsd: 5,
    preparation: { monthlyUsd: 5, spentUsd: 0.12, reservedUsd: 0, reached: false, exhausted: false },
  });
  assert.ok(view);
  assert.deepEqual(view?.next, { at: '2026-12-31T09:00:00.000Z', id: 'e2' });
  assert.equal(view?.entries.length, 2);
  assert.equal(view?.entries[0]?.title, "My Agent's inbox check");
  assert.equal(view?.entries[0]?.preparedId, 'prepared-1');
  assert.equal(view?.entries[0]?.actions.length, 1);
  assert.equal(view?.entries[0]?.actions[0]?.read, true);
  assert.equal(view?.entries[0]?.models[0]?.billing, 'plan');
  assert.equal(view?.entries[1]?.source, 'chat');
  assert.equal(view?.entries[1]?.error, 'My Agent failed');
  assert.equal(view?.entries[1]?.costUsd, null);
  assert.equal(view?.limit?.monthlyUsd, 200);
  assert.equal(view?.limit?.reached, false);
  assert.equal(view?.taskUsd, 5);
  assert.equal(view?.preparation?.monthlyUsd, 5);
  assert.equal(view?.month.spentUsd, 1.42);
  assert.deepEqual(limitsFromView(view), { monthlyUsd: 200, taskUsd: 5, preparationUsd: 5 });
  assert.equal(trustSpendingLine(view), '$1.42 spent this month of $200.00.');
  assert.equal(trustSubtitle(view), 'Monthly limit $200.00 · 2 recent entries');

  assert.equal(trustSubtitle(null), TRUST_SUBTITLE_DEFAULT);
  assert.deepEqual(limitsFromView(null), { monthlyUsd: null, taskUsd: null, preparationUsd: null });
  assert.equal(trustSpendingLine(null), '');

  const partial = parseTrustView({ entries: 'bad', limit: null, taskUsd: null });
  assert.ok(partial);
  assert.deepEqual(partial?.entries, []);
  assert.equal(partial?.next, null);
  assert.equal(partial?.limit, null);
  assert.equal(partial?.taskUsd, null);
  assert.equal(partial?.preparation, undefined);
  assert.equal(parseTrustView(null), null);
  assert.equal(parseTrustView('bad'), null);
  assert.equal(parseTrustView([]), null);
});

// ---------------------------------------------------------------------------
// 2. Spending limit validation and confirmation rules
// ---------------------------------------------------------------------------

test('validateLimit accepts positive USD numbers with 2 decimals or blank to clear', () => {
  assert.deepEqual(validateLimit(''), { ok: true, value: null });
  assert.deepEqual(validateLimit('   '), { ok: true, value: null });
  assert.deepEqual(validateLimit('20', 'monthlyUsd'), { ok: true, value: 20 });
  assert.deepEqual(validateLimit('2.5', 'taskUsd'), { ok: true, value: 2.5 });
  assert.deepEqual(validateLimit('2.50', 'taskUsd'), { ok: true, value: 2.5 });
  assert.deepEqual(validateLimit(' 5 ', 'preparationUsd'), { ok: true, value: 5 });

  for (const bad of ['abc', '0', '-5', '1.234', '1e3', 'Infinity', 'NaN', '$5', '5,00']) {
    const result = validateLimit(bad);
    assert.equal(result.ok, false, `${bad} must be rejected`);
    if (!result.ok) assert.ok(result.error.length > 0);
  }
  // The engine requires at least $1.
  const tooSmall = validateLimit('0.5');
  assert.equal(tooSmall.ok, false);
  if (!tooSmall.ok) assert.match(tooSmall.error, /at least \$1/);

  // Preparation limit cannot be cleared on the engine.
  const blankPrep = validateLimit('', 'preparationUsd');
  assert.equal(blankPrep.ok, false);
  if (!blankPrep.ok) assert.match(blankPrep.error, /preparation limit/);
});

test('limitNeedsConfirm asks before raising or removing a limit, but not before lowering or setting a new one', () => {
  const field: LimitField = 'monthlyUsd';
  assert.equal(limitNeedsConfirm(200, 300, field), true);
  assert.equal(limitNeedsConfirm(200, null, field), true);
  assert.equal(limitNeedsConfirm(200, 100, field), false);
  assert.equal(limitNeedsConfirm(null, 200, field), false);
  assert.equal(limitNeedsConfirm(200, 200, field), false);
  assert.equal(limitNeedsConfirm(5, 10, 'preparationUsd'), true);
  assert.equal(limitNeedsConfirm(5, 2, 'preparationUsd'), false);
  assert.match(limitChangeLabel(200, 300), /Raise the spending limit/);
  assert.match(limitChangeLabel(200, null), /Remove the spending limit/);
  assert.match(limitChangeBody('remove'), /without this limit/);
  assert.match(limitChangeBody('raise'), /spend more/);
  assert.deepEqual(limitBody('taskUsd', 5), { taskUsd: 5 });
  assert.deepEqual(limitBody('monthlyUsd', null), { monthlyUsd: null });
  assert.equal(formatLimitUsd(200), '$200.00');
  assert.equal(formatLimitUsd(0), '$0');
  assert.equal(formatLimitUsd(null), '');
});

// ---------------------------------------------------------------------------
// 3. Steps, commands and traces
// ---------------------------------------------------------------------------

test('parseTrustStepPage reads steps, commands and total; bad entries are dropped', () => {
  const page = parseTrustStepPage({
    steps: [
      {
        at: '2026-12-31T10:00:00.000Z',
        kind: 'model',
        title: 'Read request',
        detail: 'openai/gpt',
        costUsd: 0.004,
      },
      {
        at: '2026-12-31T10:00:01.000Z',
        kind: 'tool',
        title: 'Run command',
        failed: true,
        helper: true,
        because: { kind: 'message', text: 'Run it', whole: true },
        command: { id: 'c1', command: 'npm test', state: 'failed', exitCode: 1, output: 'failed' },
      },
      { at: '', kind: 'note', title: '' },
    ],
    total: 5,
  });
  assert.equal(page.steps.length, 2);
  assert.equal(page.total, 5);
  assert.equal(page.steps[0]?.kind, 'model');
  assert.equal(page.steps[1]?.failed, true);
  assert.equal(page.steps[1]?.helper, true);
  assert.equal(page.steps[1]?.command?.command, 'npm test');
  assert.equal(page.steps[1]?.command?.exitCode, 1);
  assert.equal(hasMoreSteps(page.steps.length, page.total), true);
  assert.equal(hasMoreSteps(5, 5), false);
  assert.equal(hasMoreSteps(0, 0), false);

  const empty = parseTrustStepPage(null);
  assert.deepEqual(empty, { steps: [], total: 0 });
  assert.equal(parseTrustStepPage({ steps: [], total: -2 }).total, 0);

  const command = parseTrustCommandDetails({
    command: {
      id: 'c1',
      command: 'npm test',
      state: 'finished',
      exitCode: 0,
      output: 'ok',
      helper: false,
      startedAt: '2026-12-31T10:00:00.000Z',
      finishedAt: '2026-12-31T10:00:04.000Z',
    },
  });
  assert.equal(command?.command, 'npm test');
  assert.equal(command?.output, 'ok');
  assert.equal(parseTrustCommandDetails({}), null);
  assert.equal(parseTrustCommandDetails(null), null);

  assert.equal(stepKindLabel('model'), 'Model');
  assert.equal(stepKindLabel('action'), 'Action');
  assert.equal(stepKindLabel('tool'), 'Tool');
  assert.equal(stepKindLabel('reply'), 'Reply');
  assert.equal(stepKindLabel('note'), 'Note');
  assert.equal(commandStateLabel('finished'), 'Finished');
  assert.equal(commandStateLabel('failed'), 'Failed');
  assert.equal(commandStateLabel('running'), 'Running');
  assert.equal(commandStateLabel('interrupted'), 'Interrupted');
  assert.equal(commandExitText({ state: 'finished', exitCode: 0 }), 'Finished · exit code 0');
  assert.equal(commandExitText({ state: 'running', exitCode: null }), 'Still running');
  assert.equal(commandExitText({ state: 'failed', exitCode: null }), 'Failed');
});

test('parseTraces and parseTurnTrace read turns, calls and steps and redact engine names', () => {
  const list = parseTraces({
    turns: [
      {
        id: 't1',
        source: 'user',
        status: 'succeeded',
        prompt: 'Check Nod inbox',
        createdAt: '2026-12-31T10:00:00.000Z',
        startedAt: '2026-12-31T10:00:01.000Z',
      },
      { id: '', status: 'x' },
    ],
  });
  assert.equal(list.turns.length, 1);
  assert.equal(list.turns[0]?.prompt, 'Check My Agent inbox');
  assert.deepEqual(parseTraces(null), { turns: [] });

  const trace = parseTurnTrace({
    turn: {
      id: 't1',
      threadId: 'thread-1',
      source: 'user',
      status: 'succeeded',
      background: false,
      parentTurnId: null,
      prompt: 'Check Nod inbox',
      createdAt: '2026-12-31T10:00:00.000Z',
      startedAt: '2026-12-31T10:00:00.000Z',
      finishedAt: '2026-12-31T10:00:04.200Z',
    },
    calls: [
      {
        id: 'c1',
        source: 'agent',
        provider: 'openai',
        model: 'openai/gpt-5-mini',
        startedAt: '2026-12-31T10:00:00.000Z',
        endedAt: '2026-12-31T10:00:04.200Z',
        systemPrompt: 'secret prompt',
        tools: [{ name: 'read_inbox', description: 'Read the Nod inbox', parameters: {} }],
        messages: [],
        output: null,
        usage: {
          inputTokens: 1200,
          outputTokens: 320,
          totalTokens: 1520,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.021,
        },
        stopReason: 'end_turn',
        error: 'Nod timed out',
      },
    ],
    steps: [
      {
        id: 's1',
        type: 'step',
        summary: 'Read Nod inbox',
        detail: 'Nod found two messages',
        runId: null,
        createdAt: '2026-12-31T10:00:02.000Z',
      },
    ],
  });
  assert.ok(trace);
  assert.equal(trace?.turn.status, 'succeeded');
  assert.equal(trace?.calls.length, 1);
  assert.equal(trace?.calls[0]?.tools[0]?.description, 'Read the My Agent inbox');
  assert.equal(trace?.calls[0]?.error, 'My Agent timed out');
  assert.equal(trace?.steps[0]?.summary, 'Read My Agent inbox');
  assert.equal(trace?.steps[0]?.detail, 'My Agent found two messages');
  assert.equal(parseTurnTrace(null), null);
  assert.equal(parseTurnTrace({ calls: [] }), null);

  assert.equal(traceStatusLabel('succeeded'), 'Succeeded');
  assert.equal(traceStatusLabel('failed'), 'Failed');
  assert.equal(traceStatusLabel('cancelled'), 'Stopped');
  assert.equal(traceStatusLabel('running'), 'Running');
  assert.equal(traceStatusLabel('queued'), 'Waiting');
  assert.equal(traceStatusLabel('waiting'), 'Needs you');
  assert.equal(traceStatusLabel('other'), 'other');
  assert.equal(traceDuration('2026-12-31T10:00:00.000Z', '2026-12-31T10:00:04.200Z'), '4.2 s');
  assert.equal(traceDuration('2026-12-31T10:00:00.000Z', '2026-12-31T10:00:00.050Z'), '50 ms');
  assert.equal(traceDuration('2026-12-31T10:00:00.000Z', '2026-12-31T10:02:05.000Z'), '2 min 5 s');
  assert.equal(traceDuration(null, '2026-12-31T10:00:00.000Z'), '');
  assert.equal(traceDuration('bad', '2026-12-31T10:00:00.000Z'), '');
  assert.equal(formatTokenCount(1520), '1.5k');
  assert.equal(formatTokenCount(120000), '120k');
  assert.equal(formatTokenCount(2000000), '2.0M');
  assert.equal(formatTokenCount(0), '0');
  const call = trace?.calls[0];
  assert.ok(call);
  assert.equal(traceCallSummary(call!), 'openai / openai/gpt-5-mini · agent · 1.5k tokens · $0.02');
});

// ---------------------------------------------------------------------------
// 4. CSV file name
// ---------------------------------------------------------------------------

test('safeCsvFilename makes a clean dated cache name and csvHeaderFilename strips unsafe parts', () => {
  assert.equal(safeCsvFilename(new Date(2026, 11, 31)), 'my-agent-activity-2026-12-31.csv');
  assert.equal(safeCsvFilename(new Date(2026, 0, 5)), 'my-agent-activity-2026-01-05.csv');
  assert.match(safeCsvFilename(new Date(Number.NaN)), /^my-agent-activity-2000-01-01\.csv$/);
  assert.equal(
    csvHeaderFilename('attachment; filename="my-agent-activity-2026-12-31.csv"'),
    'my-agent-activity-2026-12-31.csv',
  );
  assert.equal(
    csvHeaderFilename("attachment; filename=\"../../evil.csv\""),
    'evil.csv',
  );
  assert.equal(csvHeaderFilename('attachment; filename="notes.txt"'), null);
  assert.equal(csvHeaderFilename(null), null);
  assert.equal(csvHeaderFilename(''), null);
});

// ---------------------------------------------------------------------------
// 5. Privacy notice, public configuration and prepared work
// ---------------------------------------------------------------------------

test('parsePrivacyNotice, parsePublicConfiguration and configurationSummary use plain words and My Agent naming', () => {
  assert.deepEqual(parsePrivacyNotice({ content: '  Nod keeps data.  ' }), {
    content: 'My Agent keeps data.',
  });
  assert.deepEqual(parsePrivacyNotice({ content: null }), { content: null });
  assert.deepEqual(parsePrivacyNotice({ content: '   ' }), { content: null });
  assert.equal(parsePrivacyNotice({ content: 7 }), null);
  assert.equal(parsePrivacyNotice(null), null);
  assert.match(PRIVACY_NO_NOTICE_TEXT, /privacy notice/i);
  assert.match(PRIVACY_NO_NOTICE_TEXT, /PC/);

  const config = parsePublicConfiguration({
    provider: 'openai',
    model: 'openai/gpt-5-mini',
    llmReady: true,
    modelReconnect: false,
    integrationsReady: true,
    conversationResetEnabled: false,
  });
  assert.ok(config);
  assert.equal(config?.llmReady, true);
  assert.equal(config?.conversationResetEnabled, false);
  const summary = configurationSummary(config);
  assert.ok(summary.some((line) => line.includes('openai / openai/gpt-5-mini')));
  assert.ok(summary.some((line) => line.includes('Connected apps are ready')));
  assert.ok(summary.some((line) => line.includes('turned off')));

  const issue = parsePreparedIssue({
    id: 'p1',
    url: '/prepared/p1',
    matterKey: 'matter',
    primary: { sourceId: 'email', id: 'msg-1' },
    category: 'reply',
    title: "Nod's reply to Dana",
    summary: 'Nod prepared a reply.',
    benefit: 'Saves time.',
    delayCost: 'Dana waits.',
    draft: 'Hello Nod team',
    unknowns: ['Check the date', '', 7],
    sources: [
      { sourceId: 'email', id: 'msg-1', version: '1', label: 'Nod mail', url: 'https://mail.example.com/1', checkedAt: '2026-12-31T10:00:00.000Z' },
      { sourceId: '', id: 'bad' },
    ],
    state: 'offered',
    impact: 'high',
    deadline: null,
    nextCheck: null,
    snoozedUntil: null,
    notifiedAt: null,
    feedback: 'useful',
    updatedAt: '2026-12-31T10:00:00.000Z',
  });
  assert.ok(issue);
  assert.equal(issue?.title, "My Agent's reply to Dana");
  assert.equal(issue?.summary, 'My Agent prepared a reply.');
  assert.equal(issue?.draft, 'Hello My Agent team');
  assert.deepEqual(issue?.unknowns, ['Check the date']);
  assert.equal(issue?.sources.length, 1);
  assert.equal(issue?.sources[0]?.label, 'My Agent mail');
  assert.equal(issue?.state, 'offered');
  assert.equal(issue?.impact, 'high');
  assert.equal(issue?.feedback, 'useful');
  assert.equal(preparedStateLabel('resolved'), 'This matter is resolved.');
  assert.equal(preparedStateLabel('dismissed'), 'You dismissed this matter.');
  assert.equal(parsePreparedIssue(null), null);
  assert.equal(parsePreparedIssue({ title: 'No id' }), null);
});

test('older server 404/405 answers turn into the update notice; other errors keep their text', () => {
  assert.equal(isTrustOlderServer(new ApiError('http', 'Not found.', 404)), true);
  assert.equal(isTrustOlderServer(new ApiError('http', 'No.', 405)), true);
  assert.equal(isTrustOlderServer(new ApiError('http', 'Bad.', 400)), false);
  assert.equal(isTrustOlderServer(null), false);
  assert.match(trustErrorMessage(new ApiError('http', 'Not found.', 404), 'fallback'), /Update My Agent on your PC/);
  assert.equal(trustErrorMessage(new ApiError('http', 'Server broke.', 500), 'fallback'), 'Server broke.');
  assert.equal(trustErrorMessage(new Error(''), 'fallback'), 'fallback');
  assert.equal(trustErrorMessage(null, 'fallback'), 'fallback');
});

// ---------------------------------------------------------------------------
// 6. Real HTTP contract tests against dev/mock-server.mjs
// ---------------------------------------------------------------------------

const port = 38000 + Math.floor(Math.random() * 800);
const oldPort = port + 900;
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
const oldBaseUrl = `http://127.0.0.1:${oldPort}`;
let server: ChildProcess | null = null;
let oldServer: ChildProcess | null = null;

async function waitForPort(p: number, base = `http://127.0.0.1:${p}`): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/state`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

function makeClient(base = baseUrl, fetchImpl?: FetchLike): ApiClient {
  return new ApiClient(
    () => ({ baseUrl: base, token }),
    fetchImpl ?? ((target, init) => fetch(target, init)),
  );
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  oldServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(oldPort), MOCK_KEEPALIVE_MS: '60000', MOCK_OLD: '1' },
    stdio: 'ignore',
  });
  await Promise.all([waitForPort(port), waitForPort(oldPort)]);
});

after(() => {
  server?.kill();
  oldServer?.kill();
});

test('all 10 TASK-18-TRUST endpoints answer with realistic engine shapes through ApiClient', async () => {
  const client = makeClient();

  // 1. GET /api/trust
  const trust = await client.getTrust();
  assert.equal(trust.entries.length, 2);
  assert.equal(trust.limit?.monthlyUsd, 200);
  assert.equal(trust.taskUsd, 5);
  assert.equal(trust.preparation?.monthlyUsd, 5);
  assert.equal(typeof trust.month.spentUsd, 'number');
  assert.equal(trust.next, null);

  // 2. GET /api/trust/entries/:id/steps with ?offset=
  const firstSteps = await client.getTrustEntrySteps('trust-1');
  assert.equal(firstSteps.steps.length, 2);
  assert.equal(firstSteps.total, 3);
  const moreSteps = await client.getTrustEntrySteps('trust-1', 2);
  assert.equal(moreSteps.steps.length, 1);
  assert.equal(moreSteps.total, 3);

  // 3. GET /api/trust/commands/:id
  const commandId = '66666666-6666-4666-8666-666666666666';
  const details = await client.getTrustCommand(commandId);
  assert.equal(details.command.command, 'npm test');
  assert.equal(details.command.state, 'finished');
  assert.equal(details.command.exitCode, 0);
  assert.equal(details.command.output, '668 tests pass');

  // 4. PUT /api/trust/limit (set, clear, and validation)
  await client.setTrustLimit({ monthlyUsd: 150 });
  assert.equal((await client.getTrust()).limit?.monthlyUsd, 150);
  await client.setTrustLimit({ taskUsd: null, monthlyUsd: null });
  const cleared = await client.getTrust();
  assert.equal(cleared.limit, null);
  assert.equal(cleared.taskUsd, null);
  await client.setTrustLimit({ monthlyUsd: 200, taskUsd: 5 });

  // 5. GET /api/trust/export (CSV without leaking the token)
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const recordingFetch: FetchLike = async (target, init) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    seen.push({ url: String(target), headers });
    return fetch(target, init);
  };
  const exportClient = makeClient(baseUrl, recordingFetch);
  const csv = await exportClient.getTrustExport();
  assert.ok(csv.text.includes('Time (UTC)'));
  assert.ok(csv.text.includes('Morning inbox check'));
  assert.ok(csv.text.includes('npm test'));
  assert.ok(csv.filename?.includes('my-agent-activity-'));
  assert.match(csv.filename ?? '', /my-agent-activity-\d{4}-\d{2}-\d{2}\.csv/);
  assert.equal(seen.length, 1);
  const request = seen[0];
  assert.ok(request);
  assert.ok(request!.url.startsWith(`${baseUrl}/api/trust/export`));
  assert.equal(request!.url.includes(token), false, 'the token is never in the URL');
  assert.equal(request!.headers.Authorization, `Bearer ${token}`);

  const ranged = await exportClient.getTrustExport({ from: '2026-12-01', to: '2026-12-31' });
  assert.ok(ranged.text.includes('Time (UTC)'));
  assert.ok(seen[1]?.url.includes('from=2026-12-01'));

  // 6. GET /api/traces
  const traces = await client.getTraces();
  assert.ok(traces.turns.length >= 1);
  const turn = traces.turns[0];
  assert.ok(turn?.id);
  assert.equal(typeof turn?.prompt, 'string');

  // 7. GET /api/turns/:id/trace
  const trace = await client.getTurnTrace(turn!.id);
  assert.equal(trace.turn.id, turn!.id);
  assert.equal(trace.turn.status, 'succeeded');
  assert.equal(trace.calls.length, 1);
  assert.equal(trace.calls[0]?.model, 'openai/gpt-5-mini');
  assert.equal(trace.steps.length, 1);

  // 8. GET /api/privacy
  const privacy = await client.getPrivacy();
  assert.equal(typeof privacy.content, 'string');
  assert.ok(privacy.content && privacy.content.length > 0);

  // 9. GET /api/configuration
  const config = await client.getConfiguration();
  assert.equal(config.provider, 'openai');
  assert.equal(config.llmReady, true);
  assert.equal(typeof config.integrationsReady, 'boolean');

  // 10. GET /api/prepared/:id
  const preparedId = '55555555-5555-4555-8555-555555555555';
  const prepared = await client.getPrepared(preparedId);
  assert.equal(prepared.id, preparedId);
  assert.equal(prepared.title, 'Reply to Dana');
  assert.equal(prepared.unknowns.length, 2);
  assert.equal(prepared.sources.length, 1);
  assert.equal(prepared.state, 'open');
});

test('validation answers 400 and missing things answer 404 through ApiClient', async () => {
  const client = makeClient();
  const statusOf = async (run: () => Promise<unknown>): Promise<number | null> => {
    try {
      await run();
      return null;
    } catch (error) {
      assert.ok(error instanceof ApiError);
      return (error as ApiError).status;
    }
  };

  // PUT /api/trust/limit validation
  assert.equal(await statusOf(() => client.setTrustLimit({ monthlyUsd: 0.5 })), 400);
  assert.equal(await statusOf(() => client.setTrustLimit({ monthlyUsd: 1.234 })), 400);
  assert.equal(await statusOf(() => client.setTrustLimit({})), 400);
  assert.equal(
    await statusOf(() =>
      client.setTrustLimit({ monthlyUsd: 20, extra: 1 } as unknown as TrustLimitPatch),
    ),
    400,
  );
  assert.equal(
    await statusOf(() =>
      client.setTrustLimit({ preparationUsd: null } as unknown as TrustLimitPatch),
    ),
    400,
  );

  // Steps offset validation
  assert.equal(
    await statusOf(() => client.request('/api/trust/entries/trust-1/steps?offset=-1')),
    400,
  );
  assert.equal(
    await statusOf(() => client.request('/api/trust/entries/trust-1/steps?offset=abc')),
    400,
  );
  assert.equal(
    await statusOf(() =>
      client.request('/api/trust/entries/trust-1/steps?offset=0&other=1'),
    ),
    400,
  );
  // Unknown valid entry id answers 200 with no steps, as the engine does.
  assert.deepEqual(await client.getTrustEntrySteps(randomUUID()), { steps: [], total: 0 });

  // Command, trace and prepared validation and 404
  assert.equal(await statusOf(() => client.getTrustCommand('not-a-uuid')), 400);
  assert.equal(await statusOf(() => client.getTrustCommand(randomUUID())), 404);
  assert.equal(await statusOf(() => client.getTurnTrace('not-a-uuid')), 400);
  assert.equal(await statusOf(() => client.getTurnTrace(randomUUID())), 404);
  assert.equal(await statusOf(() => client.getPrepared('not-a-uuid')), 400);
  assert.equal(await statusOf(() => client.getPrepared(randomUUID())), 404);

  // Export range validation
  assert.equal(await statusOf(() => client.getTrustExport({ from: 'yesterday' })), 400);
  assert.equal(await statusOf(() => client.getTrustExport({ to: '31-12-2026' })), 400);
  assert.equal(await statusOf(() => client.getTrustExport({ session: 'not-a-uuid' })), 400);
});

test('an older server answers 404 for all 10 endpoints so screens show a calm notice', async () => {
  const older = makeClient(oldBaseUrl);
  const statusOf = async (run: () => Promise<unknown>): Promise<number | null> => {
    try {
      await run();
      return null;
    } catch (error) {
      assert.ok(error instanceof ApiError);
      assert.equal(isTrustOlderServer(error), true);
      return (error as ApiError).status;
    }
  };
  const id = randomUUID();
  assert.equal(await statusOf(() => older.getTrust()), 404);
  assert.equal(await statusOf(() => older.getTrustEntrySteps(id)), 404);
  assert.equal(await statusOf(() => older.getTrustCommand(id)), 404);
  assert.equal(await statusOf(() => older.setTrustLimit({ monthlyUsd: 20 })), 404);
  assert.equal(await statusOf(() => older.getTrustExport()), 404);
  assert.equal(await statusOf(() => older.getTraces()), 404);
  assert.equal(await statusOf(() => older.getTurnTrace(id)), 404);
  assert.equal(await statusOf(() => older.getPrivacy()), 404);
  assert.equal(await statusOf(() => older.getConfiguration()), 404);
  assert.equal(await statusOf(() => older.getPrepared(id)), 404);
});

// ---------------------------------------------------------------------------
// 7. Source-level checks: safety, naming and version
// ---------------------------------------------------------------------------

test('screens keep safety rules: KeyboardAvoider never inside Sheet, confirmations before raising or removing limits', () => {
  const screen = read('../src/app/trust.tsx');
  const privacy = read('../src/app/privacy.tsx');
  const prepared = read('../src/app/prepared/[id].tsx');
  const settings = read('../src/app/settings.tsx');

  // Required building blocks.
  assert.match(screen, /RequireSession/);
  assert.match(screen, /SafeAreaView/);
  assert.match(screen, /KeyboardAvoider/);
  assert.match(screen, /<ScreenHeader title="Activity & trust"/);
  assert.match(screen, /RefreshControl/);
  assert.match(screen, /SkeletonRows/);
  assert.match(screen, /ErrorState/);

  // KeyboardAvoider is never inside a Sheet in any touched screen.
  for (const [name, source] of [
    ['src/app/trust.tsx', screen],
    ['src/app/privacy.tsx', privacy],
    ['src/app/prepared/[id].tsx', prepared],
  ] as const) {
    const sheetBlocks = source.match(/<Sheet[\s\S]*?<\/Sheet>/g) ?? [];
    for (const block of sheetBlocks) {
      assert.equal(block.includes('KeyboardAvoider'), false, `${name}: KeyboardAvoider inside Sheet`);
    }
  }
  assert.equal(settings.includes('KeyboardAvoider'), false, 'Settings has no KeyboardAvoider');
  assert.ok(screen.indexOf('<KeyboardAvoider>') > screen.indexOf('</ScreenHeader>'));
  assert.ok(screen.indexOf('<KeyboardAvoider>') < screen.indexOf('<ScrollView'));

  // Confirmation before raising or removing a spending limit.
  assert.ok(screen.includes('limitNeedsConfirm(current, next, field)'));
  assert.match(screen, /alert\(\s*removing \? 'Remove this spending limit\?' : 'Raise this spending limit\?'/);
  assert.match(screen, /text: 'Cancel', style: 'cancel'/);
  assert.match(screen, /style: 'destructive'/);
  const saveStart = screen.indexOf('const saveLimit');
  const confirmAt = screen.indexOf('limitNeedsConfirm(current, next, field)', saveStart);
  const confirmAlertAt = screen.indexOf('alert(', confirmAt);
  const applyAt = screen.indexOf('void applyLimit(field, next)', confirmAlertAt);
  assert.ok(saveStart >= 0 && confirmAt > saveStart && confirmAlertAt > confirmAt && applyAt > confirmAlertAt);
  assert.match(screen, /validateLimit\(drafts\[field\], field\)/);
  assert.ok(screen.includes('api.setTrustLimit(limitBody(field, value))'));
  assert.ok(screen.includes('limitBody(field, value)'));

  // All engine calls and the safe CSV path are wired.
  assert.ok(screen.includes('api.getTrust()'));
  assert.ok(screen.includes('api.getTrustEntrySteps('));
  assert.ok(screen.includes('api.getTrustCommand('));
  assert.ok(screen.includes('api.getTrustExport()'));
  assert.ok(screen.includes('api.getTraces()'));
  assert.ok(screen.includes('api.getTurnTrace('));
  assert.ok(screen.includes('api.getPrepared('));
  assert.ok(screen.includes('safeCsvFilename()'));
  assert.ok(screen.includes("new File(Paths.cache, name)"));
  assert.ok(screen.includes('Sharing.shareAsync('));
  assert.ok(screen.includes('Sharing.isAvailableAsync()'));
  assert.ok(screen.includes('hasMoreSteps(steps.length, stepsTotal)'));
  assert.ok(screen.includes('Load more steps'));

  // Privacy screen uses Markdown, renameEngineText and configuration summary.
  assert.ok(privacy.includes('<Markdown text={renameEngineText(notice)} />'));
  assert.ok(privacy.includes('PRIVACY_NO_NOTICE_TEXT'));
  assert.ok(privacy.includes('PRIVACY_LOCAL_STORAGE_TEXT'));
  assert.ok(privacy.includes('configurationSummary(config)'));
  assert.ok(privacy.includes('api.getPrivacy()'));
  assert.ok(privacy.includes('api.getConfiguration()'));
  assert.ok(privacy.includes('Markdown'));
  assert.ok(privacy.includes('renameEngineText'));

  // Prepared work screen and isolateBidi on untrusted text.
  assert.ok(prepared.includes('api.getPrepared('));
  assert.ok(prepared.includes('isolateBidi('));
  assert.ok(prepared.includes('renameEngineText('));
  assert.ok(screen.includes('isolateBidi('));

  // Settings entry points with live summary and Privacy.
  assert.match(settings, /router\.push\('\/trust'\)/);
  assert.match(settings, /router\.push\('\/privacy'\)/);
  assert.match(settings, /<Heading>Activity & trust<\/Heading>/);
  assert.match(settings, /<Heading>Privacy<\/Heading>|label="Privacy"/);
  assert.ok(settings.includes('trustSubtitle(parseTrustView(raw))'));
  assert.ok(settings.includes('TRUST_SUBTITLE_DEFAULT'));
  assert.match(settings, /api\s*\.\s*getTrust\(\)/);

  // Every screen calls the assistant My Agent, never the engine name.
  for (const [name, source] of [
    ['src/app/trust.tsx', screen],
    ['src/app/privacy.tsx', privacy],
    ['src/app/prepared/[id].tsx', prepared],
  ] as const) {
    assert.equal(/(?<![A-Za-z0-9])Nod(?![A-Za-z0-9])/.test(source), false, `${name} has no engine name`);
  }
});

test('version is 1.9.7 (versionCode 47) in package.json, app.json, build.gradle and version tests', () => {
  const pkg = JSON.parse(read('../package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.7');
  const appJson = JSON.parse(read('../app.json')) as { expo: { version: string; android: { versionCode: number } } };
  assert.equal(appJson.expo.version, '1.9.7');
  assert.equal(appJson.expo.android.versionCode, 47);
  const gradle = read('../android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 47'));
  assert.ok(gradle.includes('versionName "1.9.7"'));
  const phase19t = read('./phase19t.test.ts');
  assert.ok(phase19t.includes("appJson.expo.version, '1.9.7'"));
  assert.ok(phase19t.includes('appJson.expo.android.versionCode, 47'));
  assert.ok(phase19t.includes("gradle.includes('versionCode 47')"));
  assert.ok(phase19t.includes('gradle.includes(\'versionName "1.9.7"\')'));
  const phase19w = read('./phase19w.test.ts');
  assert.ok(phase19w.includes("assert.equal(pkg.version, '1.9.7')"));
  assert.ok(phase19w.includes('appJson.expo.android.versionCode, 47'));
});
