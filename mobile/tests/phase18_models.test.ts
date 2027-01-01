import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { ApiClient, ApiError } from '../src/api/client.ts';
import type { FetchLike } from '../src/api/client.ts';
import {
  CONFIRM_REMOVE_CONNECTION_TITLE,
  KEY_INPUT_PLACEHOLDER,
  MODELS_OLDER_SERVER_MESSAGE,
  azureAddress,
  buildBackupsBody,
  buildRouteBody,
  buildScheduleModelBody,
  buildTaskModelBody,
  commandStateLabel,
  commonKeyProviders,
  confirmRemoveConnectionCopy,
  connectionStatusLabel,
  endpointAddress,
  isModelsOlderServer,
  keyProviderLabels,
  keyProviders,
  mergeTasksHistory,
  modelsErrorMessage,
  openAIRegions,
  parseAzureModels,
  parsePreviewAnswer,
  parsePricingDraft,
  parseRenewedArtifacts,
  parseScheduleDraft,
  parseTaskCommands,
  parseTasksList,
  previewScheduleBody,
  previewSentence,
  pricingDraftFromChoice,
  renewUploadsBody,
  routeLabel,
  shouldRenewUpload,
  validateEndpointInput,
  validateModelKeyInput,
  validatePricingInput,
  validateSelection,
} from '../src/lib/models-manage.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

const selection = {
  connectionId: 'conn-openai-1',
  modelId: 'openai/gpt-5-mini',
  effort: 'medium' as const,
};

// ---------------------------------------------------------------------------
// 1. Pure unit tests for src/lib/models-manage.ts
// ---------------------------------------------------------------------------

test('older server errors and calm messages call the assistant My Agent', () => {
  assert.equal(isModelsOlderServer({ status: 404 }), true);
  assert.equal(isModelsOlderServer({ status: 405 }), true);
  assert.equal(isModelsOlderServer({ status: 501 }), true);
  assert.equal(isModelsOlderServer({ status: 500 }), false);
  assert.equal(isModelsOlderServer(null), false);
  assert.equal(isModelsOlderServer('404'), false);

  assert.equal(modelsErrorMessage(new ApiError('http', 'Not found.', 404)), MODELS_OLDER_SERVER_MESSAGE);
  assert.ok(MODELS_OLDER_SERVER_MESSAGE.includes('My Agent'));
  assert.equal(MODELS_OLDER_SERVER_MESSAGE.includes('Nod'), false);
  const renamed = modelsErrorMessage(new Error('Nod could not reach the model.'));
  assert.equal(renamed, 'My Agent could not reach the model.');
  assert.equal(modelsErrorMessage(new Error('   '), 'Try again.'), 'Try again.');
  assert.equal(modelsErrorMessage({ nope: true }, 'Fallback'), 'Fallback');
});

test('provider labels cover every listed provider and common providers come first', () => {
  assert.deepEqual(keyProviders, Object.keys(keyProviderLabels));
  assert.ok(keyProviders.length >= 40);
  for (const provider of commonKeyProviders) {
    assert.ok(keyProviders.includes(provider), `${provider} is a real provider`);
    assert.ok(keyProviderLabels[provider], `${provider} has a calm label`);
  }
  assert.deepEqual(Object.keys(openAIRegions), ['global', 'eu', 'us', 'au', 'ca', 'in', 'jp', 'sg', 'kr', 'ae', 'gb']);
  assert.equal(KEY_INPUT_PLACEHOLDER, 'Paste the API key');
});

test('API key validation mirrors the engine for all special providers', () => {
  assert.equal(validateModelKeyInput({ provider: 'unknown', key: 'sk-12345678' }).ok, false);
  assert.equal(validateModelKeyInput({ provider: 'openai', key: 'short' }).ok, false);
  assert.equal(validateModelKeyInput({ provider: 'openai', key: 'x'.repeat(32001) }).ok, false);

  const openai = validateModelKeyInput({ provider: 'openai', key: '  sk-12345678  ', region: 'eu' });
  assert.deepEqual(openai, { ok: true, value: { provider: 'openai', key: 'sk-12345678', region: 'eu' } });
  assert.equal(validateModelKeyInput({ provider: 'openai', key: 'sk-12345678', region: 'mars' }).ok, false);

  const anthropic = validateModelKeyInput({
    provider: 'anthropic',
    key: 'sk-ant-12345678',
    workspaceId: 'wrkspc_123',
  });
  assert.deepEqual(anthropic, {
    ok: true,
    value: { provider: 'anthropic', key: 'sk-ant-12345678', workspaceId: 'wrkspc_123' },
  });
  assert.equal(
    validateModelKeyInput({ provider: 'anthropic', key: 'sk-ant-12345678', region: 'eu' }).ok,
    true,
    'other providers keep region when given',
  );

  assert.equal(validateModelKeyInput({ provider: 'amazon-bedrock', key: 'bedrock-12345678' }).ok, false);
  assert.equal(
    validateModelKeyInput({ provider: 'amazon-bedrock', key: 'bedrock-12345678', region: 'us-east-1' }).ok,
    true,
  );

  const workers = validateModelKeyInput({
    provider: 'cloudflare-workers-ai',
    key: 'cf-key-12345678',
    accountId: 'ABCDEF0123456789ABCDEF0123456789',
  });
  assert.deepEqual(workers, {
    ok: true,
    value: { provider: 'cloudflare-workers-ai', key: 'cf-key-12345678', accountId: 'abcdef0123456789abcdef0123456789' },
  });
  assert.equal(validateModelKeyInput({ provider: 'cloudflare-workers-ai', key: 'cf-key-12345678' }).ok, false);
  assert.equal(
    validateModelKeyInput({
      provider: 'cloudflare-ai-gateway',
      key: 'cf-key-12345678',
      accountId: 'abcdef0123456789abcdef0123456789',
    }).ok,
    false,
  );
  assert.equal(
    validateModelKeyInput({
      provider: 'cloudflare-ai-gateway',
      key: 'cf-key-12345678',
      accountId: 'abcdef0123456789abcdef0123456789',
      gatewayId: 'my-gateway',
    }).ok,
    true,
  );

  assert.equal(validateModelKeyInput({ provider: 'azure', key: 'azure-key-1234' }).ok, false);
  assert.equal(
    validateModelKeyInput({ provider: 'azure', key: 'azure-key-1234', url: 'http://example.com', model: 'gpt-5-mini' }).ok,
    false,
    'a non-local Azure endpoint must be https',
  );
  const azure = validateModelKeyInput({
    provider: 'azure',
    key: 'azure-key-1234',
    url: 'my-resource.openai.azure.com',
    model: 'gpt-5-mini',
    deployment: 'my-deploy',
  });
  assert.deepEqual(azure, {
    ok: true,
    value: {
      provider: 'azure',
      key: 'azure-key-1234',
      url: 'https://my-resource.openai.azure.com/openai/v1',
      model: 'gpt-5-mini',
      deployment: 'my-deploy',
    },
  });
  const azureDefaultDeployment = validateModelKeyInput({
    provider: 'azure',
    key: 'azure-key-1234',
    url: 'https://my-resource.openai.azure.com',
    model: 'gpt-5-mini',
  });
  assert.ok(azureDefaultDeployment.ok);
  assert.equal(azureDefaultDeployment.value.deployment, 'gpt-5-mini');
  assert.equal(
    validateModelKeyInput({ provider: 'azure', key: 'azure-key-1234', url: 'https://x.openai.azure.com', model: 'gpt-5-mini', deployment: 'bad deploy!' }).ok,
    false,
  );

  // Non-Azure providers never send a url field.
  const groq = validateModelKeyInput({ provider: 'groq', key: 'gsk-12345678', url: 'https://ignored.example.com' });
  assert.deepEqual(groq, { ok: true, value: { provider: 'groq', key: 'gsk-12345678' } });
});

test('endpoint and Azure address rules: https for non-local, http only for local hosts', () => {
  assert.equal(endpointAddress('https://llm.example.com/v1'), 'https://llm.example.com/v1');
  assert.equal(endpointAddress('https://llm.example.com/v1/'), 'https://llm.example.com/v1');
  assert.equal(endpointAddress('http://llm.example.com/v1'), undefined);
  assert.equal(endpointAddress('http://localhost:11434/v1', true), 'http://localhost:11434/v1');
  assert.equal(endpointAddress('http://127.0.0.1:11434/v1', true), 'http://127.0.0.1:11434/v1');
  assert.equal(endpointAddress('http://192.168.1.5:8000/v1', true), 'http://192.168.1.5:8000/v1');
  assert.equal(endpointAddress('http://10.0.0.4/v1', true), 'http://10.0.0.4/v1');
  assert.equal(endpointAddress('http://172.20.10.2/v1', true), 'http://172.20.10.2/v1');
  assert.equal(endpointAddress('http://printer.local/v1', true), 'http://printer.local/v1');
  assert.equal(endpointAddress('localhost:11434/v1', true), 'http://localhost:11434/v1');
  assert.equal(endpointAddress('https://user:pass@llm.example.com/v1'), undefined);
  assert.equal(endpointAddress('https://llm.example.com/v1?key=1'), undefined);
  assert.equal(endpointAddress('https://llm.example.com/v1#x'), undefined);
  assert.equal(endpointAddress('ftp://llm.example.com/v1'), undefined);
  assert.equal(endpointAddress(''), undefined);

  assert.equal(azureAddress('my-resource.openai.azure.com'), 'https://my-resource.openai.azure.com/openai/v1');
  assert.equal(azureAddress('https://my-resource.openai.azure.com/openai'), 'https://my-resource.openai.azure.com/openai/v1');
  assert.equal(azureAddress('https://my-resource.openai.azure.com/custom/path'), 'https://my-resource.openai.azure.com/custom/path');
  assert.equal(azureAddress('http://my-resource.openai.azure.com'), undefined);
});

test('custom endpoint validation defaults to OpenAI-compatible and refuses insecure non-local http', () => {
  const secure = validateEndpointInput({ url: 'https://llm.example.com/v1', key: '  secret-key-123  ' });
  assert.deepEqual(secure, {
    ok: true,
    value: { url: 'https://llm.example.com/v1', key: 'secret-key-123', provider: 'compatible' },
  });
  const noKey = validateEndpointInput({ url: 'http://localhost:11434/v1' });
  assert.deepEqual(noKey, { ok: true, value: { url: 'http://localhost:11434/v1', provider: 'compatible' } });
  const bifrost = validateEndpointInput({ url: 'https://bifrost.example.com', provider: 'bifrost' });
  assert.deepEqual(bifrost, { ok: true, value: { url: 'https://bifrost.example.com', provider: 'bifrost' } });

  const insecure = validateEndpointInput({ url: 'http://llm.example.com/v1' });
  assert.equal(insecure.ok, false);
  if (!insecure.ok) assert.ok(insecure.error.includes('https'));
  assert.equal(validateEndpointInput({ url: '', provider: 'compatible' }).ok, false);
  assert.equal(validateEndpointInput({ url: 'https://llm.example.com', provider: 'other' }).ok, false);
  assert.equal(validateEndpointInput({ url: 'https://llm.example.com', key: 'x'.repeat(32001) }).ok, false);
});

test('Azure model discovery answers are read safely', () => {
  assert.deepEqual(parseAzureModels({ models: [{ id: 'gpt-5-mini', name: 'GPT-5 mini' }, { id: 'gpt-4.1-mini' }, { id: '' }, 'bad', null] }), {
    models: [
      { id: 'gpt-5-mini', name: 'GPT-5 mini' },
      { id: 'gpt-4.1-mini', name: 'gpt-4.1-mini' },
    ],
  });
  assert.deepEqual(parseAzureModels(null), { models: [] });
  assert.deepEqual(parseAzureModels({ models: 'nope' }), { models: [] });
});

test('pricing validation accepts default, free and four-field custom prices only', () => {
  assert.deepEqual(validatePricingInput({ modelId: ' local/model ', pricing: null }), {
    ok: true,
    value: { modelId: 'local/model', pricing: null },
  });
  assert.deepEqual(validatePricingInput({ modelId: 'local/model', pricing: 'free' }), {
    ok: true,
    value: { modelId: 'local/model', pricing: 'free' },
  });
  const custom = validatePricingInput({
    modelId: 'local/model',
    pricing: { input: 1.5, output: 4, cacheRead: 0, cacheWrite: 0.5 },
  });
  assert.deepEqual(custom, {
    ok: true,
    value: { modelId: 'local/model', pricing: { input: 1.5, output: 4, cacheRead: 0, cacheWrite: 0.5 } },
  });
  assert.equal(validatePricingInput({ modelId: '', pricing: null }).ok, false);
  assert.equal(validatePricingInput({ modelId: 'x', pricing: { input: 1, output: 2, cacheRead: 0 } }).ok, false);
  assert.equal(
    validatePricingInput({ modelId: 'x', pricing: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, extra: 1 } }).ok,
    false,
  );
  assert.equal(
    validatePricingInput({ modelId: 'x', pricing: { input: -1, output: 2, cacheRead: 0, cacheWrite: 0 } }).ok,
    false,
  );
  assert.equal(
    validatePricingInput({ modelId: 'x', pricing: { input: 1, output: 2, cacheRead: 0, cacheWrite: 1_000_001 } }).ok,
    false,
  );
  assert.equal(validatePricingInput({ modelId: 'x', pricing: 'paid' }).ok, false);

  assert.deepEqual(parsePricingDraft({ modelId: 'm', mode: 'default' }), {
    ok: true,
    value: { modelId: 'm', pricing: null },
  });
  assert.deepEqual(parsePricingDraft({ modelId: 'm', mode: 'free' }), {
    ok: true,
    value: { modelId: 'm', pricing: 'free' },
  });
  assert.deepEqual(
    parsePricingDraft({ modelId: 'm', mode: 'custom', input: '1.5', output: '3' }),
    { ok: true, value: { modelId: 'm', pricing: { input: 1.5, output: 3, cacheRead: 0, cacheWrite: 0 } } },
  );
  assert.equal(parsePricingDraft({ modelId: 'm', mode: 'custom', input: '', output: '3' }).ok, false);
  assert.equal(parsePricingDraft({ modelId: 'm', mode: 'custom', input: 'abc', output: '3' }).ok, false);
  assert.equal(parsePricingDraft({ modelId: 'm', mode: 'custom', input: '1', output: '3', cacheRead: 'x' }).ok, false);

  assert.deepEqual(pricingDraftFromChoice(undefined), {
    mode: 'custom',
    input: '',
    output: '',
    cacheRead: '0',
    cacheWrite: '0',
  });
  assert.equal(pricingDraftFromChoice('free').mode, 'free');
  assert.deepEqual(pricingDraftFromChoice({ input: 1, output: 2 }), {
    mode: 'custom',
    input: '1',
    output: '2',
    cacheRead: '0',
    cacheWrite: '0',
  });
  assert.deepEqual(pricingDraftFromChoice({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }), {
    mode: 'custom',
    input: '1',
    output: '2',
    cacheRead: '3',
    cacheWrite: '4',
  });
});

test('selection, backup and route builders match the strict engine bodies', () => {
  assert.deepEqual(validateSelection(selection), { ok: true, value: selection });
  assert.equal(validateSelection({ ...selection, extra: true }).ok, false);
  assert.equal(validateSelection({ ...selection, effort: 'turbo' }).ok, false);
  assert.equal(validateSelection({ ...selection, connectionId: '' }).ok, false);
  assert.equal(validateSelection({ ...selection, modelId: 'x'.repeat(201) }).ok, false);
  assert.equal(validateSelection(null).ok, false);

  assert.deepEqual(buildBackupsBody([selection, selection]), { ok: true, value: { backups: [selection] } });
  const second = { ...selection, modelId: 'openai/gpt-5' };
  const third = { ...selection, modelId: 'openai/gpt-4.1-mini' };
  const fourth = { ...selection, modelId: 'other/model' };
  assert.equal(buildBackupsBody([selection, second, third, fourth]).ok, false);
  assert.equal(buildBackupsBody([selection, second, third]).ok, true);
  assert.equal(buildBackupsBody([{ ...selection, effort: 'turbo' } as never]).ok, false);

  assert.deepEqual(buildRouteBody('light'), { ok: true, value: { lane: 'schedule', route: 'light' } });
  assert.deepEqual(buildRouteBody(null), { ok: true, value: { lane: 'schedule', route: null } });
  assert.deepEqual(buildRouteBody(selection), { ok: true, value: { lane: 'schedule', route: selection } });
  assert.equal(buildRouteBody('fast').ok, false);

  const models = {
    connections: [
      {
        id: 'conn-openai-1',
        label: 'OpenAI',
        models: [{ id: 'openai/gpt-5-mini', name: 'GPT-5 mini' }],
      },
    ],
  };
  assert.equal(routeLabel('light', models), 'Small background jobs');
  assert.equal(routeLabel(null, models), 'Same as main chat');
  assert.equal(routeLabel(undefined, models), 'Same as main chat');
  assert.equal(routeLabel(selection, models), 'GPT-5 mini');
  assert.equal(routeLabel({ ...selection, modelId: 'gone/model' }, models), 'gone/model');
});

test('removing a connection needs explicit destructive confirmation and says it cannot be undone', () => {
  const copy = confirmRemoveConnectionCopy('OpenAI');
  assert.equal(copy.title, CONFIRM_REMOVE_CONNECTION_TITLE);
  assert.equal(copy.title, 'Remove this connection?');
  assert.ok(copy.message.includes('OpenAI'));
  assert.ok(copy.message.includes('cannot be undone'));
  assert.ok(copy.message.includes('My Agent'));
  assert.equal(copy.message.includes('Nod'), false);
  assert.ok(confirmRemoveConnectionCopy('   ').message.includes('this connection'));
  assert.equal(connectionStatusLabel('connected'), 'Connected');
  assert.equal(connectionStatusLabel('loading'), 'Loading');
  assert.equal(connectionStatusLabel('reconnect'), 'Needs sign-in');
});

test('schedule and task model bodies and preview timing are validated before sending', () => {
  assert.deepEqual(buildScheduleModelBody(null), { ok: true, value: { model: null } });
  assert.deepEqual(buildScheduleModelBody(selection), { ok: true, value: { model: selection } });
  assert.equal(buildScheduleModelBody({ ...selection, effort: 'nope' }).ok, false);
  assert.deepEqual(buildTaskModelBody(null), { ok: true, value: { model: null } });
  assert.deepEqual(buildTaskModelBody(selection), { ok: true, value: { model: selection } });
  assert.equal(buildTaskModelBody('light').ok, false);

  assert.deepEqual(previewScheduleBody({ cron: '0 7 * * 1-5', timeZone: 'UTC' }), {
    ok: true,
    value: { cron: '0 7 * * 1-5', timeZone: 'UTC' },
  });
  const once = previewScheduleBody({ runAt: '2027-01-05T08:30:00.000Z', timeZone: 'UTC' });
  assert.deepEqual(once, { ok: true, value: { runAt: '2027-01-05T08:30:00.000Z', timeZone: 'UTC' } });
  assert.deepEqual(previewScheduleBody({ runAt: '2027-01-05T08:30:00+02:00' }), {
    ok: true,
    value: { runAt: '2027-01-05T06:30:00.000Z' },
  });
  assert.deepEqual(previewScheduleBody({ cron: '0 7 * * 1-5', runAt: null, timeZone: '' }), {
    ok: false,
    error: 'Enter the time zone.',
  });
  assert.equal(previewScheduleBody({ cron: '0 7 * *' }).ok, false);
  assert.equal(previewScheduleBody({ cron: '  ' }).ok, false);
  assert.equal(previewScheduleBody({ runAt: 'not a date' }).ok, false);
  assert.equal(previewScheduleBody({}).ok, false);
  assert.equal(previewScheduleBody({ cron: null, runAt: null }).ok, false);

  assert.deepEqual(parsePreviewAnswer({ nextRun: '2027-01-05T08:30:00.000Z' }), {
    nextRun: '2027-01-05T08:30:00.000Z',
  });
  assert.deepEqual(parsePreviewAnswer({ nextRun: null }), { nextRun: null });
  assert.equal(parsePreviewAnswer({ nextRun: 'soon' }), null);
  assert.equal(parsePreviewAnswer(null), null);
  assert.equal(parsePreviewAnswer([1]), null);
  assert.equal(previewSentence({ nextRun: null }), 'This time has already passed, so it will not run.');
  assert.ok(previewSentence({ nextRun: '2027-01-05T08:30:00.000Z' }).startsWith('Next run: '));
});

test('tasks list, commands, schedule draft and upload renew parsers skip bad data', () => {
  assert.equal(parseTasksList({ tasks: [] }), null);
  const tasks = parseTasksList([
    { id: 'task-done-1', title: 'Book a table for Friday', status: 'done' },
    { id: 'task-running-1', title: 'Running task' },
    { id: 'no-title' },
    { title: 'no id' },
    null,
  ]);
  assert.ok(tasks);
  assert.equal(tasks?.length, 2);
  assert.equal(tasks?.[0]?.id, 'task-done-1');
  assert.deepEqual(tasks?.[1]?.waitingFor, []);
  assert.deepEqual(mergeTasksHistory(null, [{ id: 'local' } as never]), [{ id: 'local' }]);
  assert.deepEqual(mergeTasksHistory([], undefined), []);
  assert.deepEqual(mergeTasksHistory([{ id: 'server' } as never], [{ id: 'local' } as never]), [{ id: 'server' } as never]);

  const commands = parseTaskCommands({
    commands: [
      {
        id: 'c1',
        command: 'ls -la',
        state: 'finished',
        exitCode: 0,
        output: 'a.txt\n',
        helper: false,
        startedAt: '2026-12-31T00:00:00.000Z',
        finishedAt: '2026-12-31T00:00:01.000Z',
      },
      { id: 'c2', command: 'npm test', state: 'weird' },
      { id: '', command: 'skip me' },
      { command: 'no id' },
      null,
    ],
  });
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], {
    id: 'c1',
    command: 'ls -la',
    state: 'finished',
    exitCode: 0,
    output: 'a.txt\n',
    helper: false,
    startedAt: '2026-12-31T00:00:00.000Z',
    finishedAt: '2026-12-31T00:00:01.000Z',
  });
  assert.equal(commands[1]?.state, 'finished');
  assert.equal(commands[1]?.exitCode, null);
  assert.equal(commands[1]?.helper, false);
  assert.deepEqual(parseTaskCommands([{ id: 'raw', command: 'pwd' }]).map((entry) => entry.command), ['pwd']);
  assert.deepEqual(parseTaskCommands(null), []);
  assert.equal(commandStateLabel('running'), 'Running');
  assert.equal(commandStateLabel('failed'), 'Failed');
  assert.equal(commandStateLabel('interrupted'), 'Stopped');
  assert.equal(commandStateLabel('finished'), 'Done');

  assert.deepEqual(parseScheduleDraft({ title: ' Morning check ', prompt: 'Check inbox.', omittedSensitive: true, hasAttachments: true }), {
    title: 'Morning check',
    prompt: 'Check inbox.',
    omittedSensitive: true,
    hasAttachments: true,
  });
  assert.deepEqual(parseScheduleDraft({ title: 'Morning check', prompt: '' }), {
    title: 'Morning check',
    prompt: '',
    omittedSensitive: false,
    hasAttachments: false,
  });
  assert.equal(parseScheduleDraft({ title: ' ', prompt: 'x' }), null);
  assert.equal(parseScheduleDraft({ title: 'x', prompt: 42 }), null);
  assert.equal(parseScheduleDraft(null), null);

  assert.deepEqual(renewUploadsBody([' a ', 'a', '', 'b']), { ids: ['a', 'b'] });
  const hundred = Array.from({ length: 120 }, (_, index) => `id-${index}`);
  assert.equal(renewUploadsBody(hundred).ids.length, 100);
  assert.deepEqual(renewUploadsBody([]), { ids: [] });
  assert.deepEqual(parseRenewedArtifacts([{ id: 'a' }, { id: 'b' }, { id: 3 }, null, 'x']), [{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(parseRenewedArtifacts({}), []);

  const uuid = randomUUID();
  assert.equal(shouldRenewUpload(new ApiError('http', 'Expired.', 404), [uuid]), true);
  assert.equal(shouldRenewUpload(new ApiError('http', 'Gone.', 410), [uuid]), true);
  assert.equal(shouldRenewUpload(new ApiError('http', 'Expired.', 404), []), false);
  assert.equal(shouldRenewUpload(new ApiError('http', 'Expired.', 404), undefined), false);
  assert.equal(shouldRenewUpload(new ApiError('http', 'Bad.', 400), [uuid]), false);
  assert.equal(shouldRenewUpload(null, [uuid]), false);
});

// ---------------------------------------------------------------------------
// 2. Real HTTP contract tests against dev/mock-server.mjs
// ---------------------------------------------------------------------------

const port = 46000 + Math.floor(Math.random() * 300);
const oldPort = port + 400;
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
const oldBaseUrl = `http://127.0.0.1:${oldPort}`;
let server: ChildProcess | null = null;
let oldServer: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/api/state`, {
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

async function statusOf(run: () => Promise<unknown>): Promise<number | 'throw'> {
  try {
    await run();
    return 'throw';
  } catch (caught) {
    return caught instanceof ApiError && caught.status !== null ? caught.status : 'throw';
  }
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

const SCHEDULE = '22222222-2222-4222-8222-222222222222';
const PAUSED_SCHEDULE = '33333333-3333-4333-8333-333333333333';

test('all 16 new endpoints answer realistic engine shapes through ApiClient', async () => {
  const client = makeClient();

  // 1. POST /api/models/keys: add an API-key connection and see no raw key back.
  assert.equal(await statusOf(() => client.addModelKey({ provider: 'openai', key: 'short' })), 400);
  assert.equal(await statusOf(() => client.addModelKey({ provider: 'openai', key: 'sk-test-12345678', extra: 1 })), 400);
  assert.equal(
    await statusOf(() => client.addModelKey({ provider: 'openai', key: 'sk-test-12345678', region: 'mars' })),
    400,
  );
  const withKey = await client.addModelKey({ provider: 'openai', key: 'sk-test-12345678', region: 'eu' });
  assert.equal(JSON.stringify(withKey).includes('sk-test-12345678'), false, 'the raw key is never sent back');
  const addedByKey = withKey.connections.find((connection) => connection.label === 'OpenAI · eu');
  assert.ok(addedByKey);
  assert.equal(addedByKey?.provider, 'openai');
  assert.equal(addedByKey?.keyEnding, '5678');
  assert.equal(addedByKey?.status, 'connected');

  // 2. GET /api/models/azure: discovery list.
  const azure = parseAzureModels(await client.getAzureModels());
  assert.deepEqual(azure.models.map((model) => model.id), ['gpt-5-mini', 'gpt-4.1-mini']);

  // 3. POST /api/models/endpoints: https required for non-local, http allowed locally.
  assert.equal(
    await statusOf(() => client.addModelEndpoint({ url: 'http://llm.example.com/v1', provider: 'compatible' })),
    400,
  );
  assert.equal(await statusOf(() => client.addModelEndpoint({ url: '', provider: 'compatible' })), 400);
  assert.equal(await statusOf(() => client.addModelEndpoint({ url: 'https://llm.example.com', provider: 'nope' })), 400);
  const withEndpoint = await client.addModelEndpoint({
    url: 'https://llm.example.com/v1',
    key: 'endpoint-secret-1234',
    provider: 'compatible',
  });
  assert.equal(JSON.stringify(withEndpoint).includes('endpoint-secret-1234'), false);
  const compatible = withEndpoint.connections.find((connection) => connection.label === 'llm.example.com');
  assert.ok(compatible);
  assert.equal(compatible?.provider, 'compatible');
  assert.equal(compatible?.models[0]?.id, 'compatible/mock-model');
  const local = await client.addModelEndpoint({ url: 'http://localhost:11434/v1', provider: 'compatible' });
  const localConnection = local.connections.find((connection) => connection.label === 'localhost:11434');
  assert.ok(localConnection);
  assert.ok(addedByKey);

  // 4. PUT /api/models/backups: valid selection, dedupe, max three, bad model refused.
  assert.equal(await statusOf(() => client.setModelBackups({ backups: [{ ...selection, effort: 'turbo' } as never] })), 400);
  assert.equal(
    await statusOf(() =>
      client.setModelBackups({
        backups: [{ connectionId: 'conn-openrouter-1', modelId: 'openai/old-model', effort: 'medium' }],
      }),
    ),
    400,
    'a connection that needs sign-in cannot be a backup',
  );
  const backupSelection = { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5', effort: 'high' as const };
  const withBackups = await client.setModelBackups({ backups: [backupSelection, selection] });
  assert.deepEqual(withBackups.backups, [backupSelection, selection]);
  const deduped = await client.setModelBackups({ backups: [backupSelection, backupSelection] });
  assert.equal(deduped.backups.length, 1);
  assert.equal(
    await statusOf(() =>
      client.setModelBackups({
        backups: [
          backupSelection,
          selection,
          { connectionId: 'conn-openai-1', modelId: 'openai/gpt-4.1-mini', effort: 'medium' },
          { connectionId: 'conn-openai-1', modelId: 'openai/gpt-4.1-mini', effort: 'low' },
        ],
      }),
    ),
    400,
  );

  // 5. PUT /api/models/routes: light, a fixed model and null.
  const lightRoute = await client.setModelRoute('schedule', 'light');
  assert.equal(lightRoute.routes.schedule, 'light');
  const fixedRoute = await client.setModelRoute('schedule', backupSelection);
  assert.deepEqual(fixedRoute.routes.schedule, backupSelection);
  const defaultRoute = await client.setModelRoute('schedule', null);
  assert.equal(defaultRoute.routes.schedule, null);
  assert.equal(
    await statusOf(() => client.setModelRoute('schedule', { ...selection, effort: 'turbo' } as never)),
    400,
  );

  // 6. PUT /api/models/connections/:id/pricing: only OpenAI-compatible connected models.
  const modelId = compatible!.models[0]!.id;
  assert.equal(
    await statusOf(() =>
      client.setModelPricing('conn-openai-1', {
        modelId: 'openai/gpt-5-mini',
        pricing: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      }),
    ),
    400,
    'pricing customisation is for compatible endpoints',
  );
  assert.equal(await statusOf(() => client.setModelPricing('conn-openai-1', { modelId: 'x', pricing: null })), 400);
  assert.equal(
    await statusOf(() =>
      client.setModelPricing('missing-connection', {
        modelId,
        pricing: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      }),
    ),
    404,
  );
  assert.equal(
    await statusOf(() =>
      client.setModelPricing(compatible!.id, {
        modelId,
        pricing: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, extra: 1 } as never,
      }),
    ),
    400,
  );
  assert.equal(
    await statusOf(() => client.setModelPricing(compatible!.id, { modelId: 'same/model', pricing: null })),
    400,
  );
  const priced = await client.setModelPricing(compatible!.id, {
    modelId,
    pricing: { input: 1.5, output: 3, cacheRead: 0.25, cacheWrite: 0.5 },
  });
  const pricedModel = priced.connections
    .find((connection) => connection.id === compatible!.id)
    ?.models.find((model) => model.id === modelId);
  assert.deepEqual(pricedModel?.ownerPricing, { input: 1.5, output: 3, cacheRead: 0.25, cacheWrite: 0.5 });
  const free = await client.setModelPricing(compatible!.id, { modelId, pricing: 'free' });
  assert.equal(
    free.connections.find((connection) => connection.id === compatible!.id)?.models.find((model) => model.id === modelId)
      ?.ownerPricing,
    'free',
  );
  const cleared = await client.setModelPricing(compatible!.id, { modelId, pricing: null });
  assert.equal(
    cleared.connections.find((connection) => connection.id === compatible!.id)?.models.find((model) => model.id === modelId)
      ?.ownerPricing,
    undefined,
  );

  // 7. POST /api/models/connections/:id/refresh: connected connection refreshes, reconnect needs PC action.
  const refreshed = await client.refreshModelConnection('conn-openai-1');
  assert.equal(refreshed.connections.find((connection) => connection.id === 'conn-openai-1')?.status, 'connected');
  assert.equal(await statusOf(() => client.refreshModelConnection('conn-openrouter-1')), 400);
  assert.equal(await statusOf(() => client.refreshModelConnection('missing-connection')), 404);

  // 8. DELETE /api/models/connections/:id: managed refused, normal removed, missing 404.
  assert.equal(await statusOf(() => client.removeModelConnection('conn-openrouter-1')), 400);
  assert.equal(await statusOf(() => client.removeModelConnection('missing-connection')), 404);
  const removed = await client.removeModelConnection(addedByKey!.id);
  assert.equal(removed.connections.some((connection) => connection.id === addedByKey!.id), false);
  assert.equal(await statusOf(() => client.removeModelConnection(addedByKey!.id)), 404);

  // 9. PUT /api/schedules/:id/model.
  assert.equal(await statusOf(() => client.setScheduleModel(SCHEDULE, { model: { ...selection, effort: 'turbo' } as never })), 400);
  assert.equal(await statusOf(() => client.setScheduleModel(SCHEDULE, {} as never)), 400);
  assert.equal(await statusOf(() => client.setScheduleModel('missing-schedule', { model: null })), 404);
  const scheduleWithModel = await client.setScheduleModel(SCHEDULE, { model: backupSelection });
  assert.equal(scheduleWithModel.id, SCHEDULE);
  assert.deepEqual(scheduleWithModel.model, backupSelection);
  const scheduleDefault = await client.setScheduleModel(SCHEDULE, { model: null });
  assert.equal(scheduleDefault.model, null);

  // 10. POST /api/schedules/:id/preview.
  assert.equal(await statusOf(() => client.previewSchedule(SCHEDULE, { cron: '0 7 * *' })), 400);
  assert.equal(await statusOf(() => client.previewSchedule(SCHEDULE, { runAt: 'soon' })), 400);
  assert.equal(await statusOf(() => client.previewSchedule(SCHEDULE, { extra: '1' })), 400);
  assert.equal(await statusOf(() => client.previewSchedule('missing-schedule', { cron: '0 7 * * 1-5' })), 404);
  const preview = parsePreviewAnswer(
    await client.previewSchedule(SCHEDULE, { cron: '0 7 * * 1-5', timeZone: 'UTC' }),
  );
  assert.ok(preview?.nextRun);
  assert.ok(Number.isFinite(Date.parse(preview!.nextRun!)));
  const futureOnce = new Date(Date.now() + 24 * 3600_000).toISOString();
  const oncePreview = parsePreviewAnswer(
    await client.previewSchedule(PAUSED_SCHEDULE, { runAt: futureOnce, timeZone: 'UTC' }),
  );
  assert.equal(oncePreview?.nextRun, futureOnce);

  // 11. POST /api/schedules/:id/runs/:turnId/stop.
  assert.equal(await statusOf(() => client.stopScheduleRun('missing-schedule', 'run-turn-1')), 404);
  assert.equal(await statusOf(() => client.stopScheduleRun(SCHEDULE, 'missing-turn')), 404);
  const stopped = await client.stopScheduleRun(SCHEDULE, 'run-turn-1');
  assert.deepEqual(stopped, { ok: true });

  // 12. GET /api/tasks includes closed tasks.
  const tasks = parseTasksList(await client.getTasks());
  assert.ok(tasks);
  assert.equal(tasks?.some((task) => task.id === 'task-done-1' && task.status === 'done'), true);
  assert.equal(tasks?.some((task) => task.id === 'task-running-1'), true);

  // 13. GET /api/tasks/:id/commands.
  assert.equal(await statusOf(() => client.getTaskCommands('missing-task')), 404);
  const commands = parseTaskCommands(await client.getTaskCommands('task-done-1'));
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.command, 'ls -la');
  assert.equal(commands[0]?.state, 'finished');
  assert.equal(commands[0]?.exitCode, 0);
  assert.deepEqual(parseTaskCommands(await client.getTaskCommands('task-running-1')), []);

  // 14. PUT /api/tasks/:id/model.
  assert.equal(await statusOf(() => client.setTaskModel('task-done-1', { model: 'light' as never })), 400);
  assert.equal(await statusOf(() => client.setTaskModel('missing-task', { model: null })), 404);
  const taskWithModel = await client.setTaskModel('task-done-1', { model: backupSelection });
  assert.equal(taskWithModel.id, 'task-done-1');
  assert.deepEqual(taskWithModel.model, backupSelection);
  const taskDefault = await client.setTaskModel('task-done-1', { model: null });
  assert.equal(taskDefault.model, null);

  // 15. GET /api/tasks/:id/schedule-draft: only a completed task has a draft.
  assert.equal(await statusOf(() => client.getTaskScheduleDraft('missing-task')), 404);
  assert.equal(await statusOf(() => client.getTaskScheduleDraft('task-running-1')), 404);
  const draft = parseScheduleDraft(await client.getTaskScheduleDraft('task-done-1'));
  assert.ok(draft);
  assert.equal(draft?.title, 'Book a table for Friday');
  assert.ok(draft?.prompt.includes('Book a table for Friday'));
  assert.equal(typeof draft?.omittedSensitive, 'boolean');
  assert.equal(typeof draft?.hasAttachments, 'boolean');

  // 16. POST /api/uploads/renew.
  const uuid = randomUUID();
  assert.equal(await statusOf(() => client.renewUpload(['not-a-uuid'])), 400);
  assert.equal(await statusOf(() => client.renewUpload(Array.from({ length: 101 }, () => randomUUID()))), 400);
  assert.equal(
    await statusOf(() => client.request('/api/uploads/renew', { method: 'POST', body: { ids: [uuid], extra: 1 } })),
    400,
  );
  const renewed = parseRenewedArtifacts(await client.renewUpload([uuid]));
  assert.deepEqual(renewed, []);

  // New upload renew retry semantics: a 404/410 with attachmentIds renews once.
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const retryClient = makeClient(baseUrl, async (target, init) => {
    calls.push({
      url: String(target),
      method: String(init.method ?? 'GET'),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    });
    return fetch(target, init);
  });
  assert.deepEqual(await retryClient.renewUpload(renewUploadsBody([uuid, uuid]).ids), []);
  assert.equal(calls[0]?.url, `${baseUrl}/api/uploads/renew`);
  assert.equal(calls[0]?.method, 'POST');
  assert.deepEqual(calls[0]?.body, { ids: [uuid] });
});

test('an older server answers 404 for all 16 new endpoint patterns and screens stay calm', async () => {
  const older = makeClient(oldBaseUrl);
  const uuid = randomUUID();
  // Models (8)
  assert.equal(await statusOf(() => older.addModelKey({ provider: 'openai', key: 'sk-test-12345678' })), 404);
  assert.equal(await statusOf(() => older.getAzureModels()), 404);
  assert.equal(await statusOf(() => older.addModelEndpoint({ url: 'https://llm.example.com/v1', provider: 'compatible' })), 404);
  assert.equal(await statusOf(() => older.setModelBackups({ backups: [selection] })), 404);
  assert.equal(await statusOf(() => older.setModelRoute('schedule', 'light')), 404);
  assert.equal(await statusOf(() => older.removeModelConnection('conn-openai-1')), 404);
  assert.equal(await statusOf(() => older.setModelPricing('conn-openai-1', { modelId: 'openai/gpt-5-mini', pricing: null })), 404);
  assert.equal(await statusOf(() => older.refreshModelConnection('conn-openai-1')), 404);
  // Schedules (3)
  assert.equal(await statusOf(() => older.setScheduleModel(SCHEDULE, { model: null })), 404);
  assert.equal(await statusOf(() => older.previewSchedule(SCHEDULE, { cron: '0 7 * * 1-5' })), 404);
  assert.equal(await statusOf(() => older.stopScheduleRun(SCHEDULE, 'run-turn-1')), 404);
  // Tasks (4)
  assert.equal(await statusOf(() => older.getTasks()), 404);
  assert.equal(await statusOf(() => older.getTaskCommands('task-done-1')), 404);
  assert.equal(await statusOf(() => older.setTaskModel('task-done-1', { model: null })), 404);
  assert.equal(await statusOf(() => older.getTaskScheduleDraft('task-done-1')), 404);
  // Uploads (1)
  assert.equal(await statusOf(() => older.renewUpload([uuid])), 404);

  // Screens turn those 404s into one calm sentence.
  assert.equal(modelsErrorMessage(new ApiError('http', 'Not found.', 404)), MODELS_OLDER_SERVER_MESSAGE);
  const modelScreen = read('src/app/model.tsx');
  assert.ok(modelScreen.includes('modelsErrorMessage('));
  const goalScreen = read('src/app/goal/[id].tsx');
  assert.ok(goalScreen.includes('modelsErrorMessage('));
  const goalsList = read('src/app/(tabs)/goals.tsx');
  assert.ok(goalsList.includes('api.getTasks()'));
  assert.ok(goalsList.includes('serverTasks ??'));
});

// ---------------------------------------------------------------------------
// 3. Screen and source checks
// ---------------------------------------------------------------------------

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  return from === -1 ? '' : to === -1 ? source.slice(from) : source.slice(from, to);
}

function sheetBlocks(source: string): string[] {
  const blocks: string[] = [];
  let index = 0;
  for (;;) {
    const start = source.indexOf('<Sheet', index);
    if (start === -1) break;
    const end = source.indexOf('</Sheet>', start);
    if (end === -1) break;
    blocks.push(source.slice(start, end));
    index = end + '</Sheet>'.length;
  }
  return blocks;
}

const ENGINE_WORD = /(?<![A-Za-z0-9])Nod(?![A-Za-z0-9])/;

test('Model screen keeps KeyboardAvoider out of Sheets, masks keys and confirms removal', () => {
  const model = read('src/app/model.tsx');
  assert.ok(model.includes('<KeyboardAvoider>'), 'the existing model picker keeps its KeyboardAvoider');
  assert.ok(model.includes('<Sheet'), 'the new sections use Sheet');
  for (const block of sheetBlocks(model)) {
    assert.equal(block.includes('KeyboardAvoider'), false, 'no KeyboardAvoider inside a Sheet');
  }
  assert.equal(ENGINE_WORD.test(model), false, 'the Model screen names My Agent, never the engine');
  assert.ok(model.includes('My Agent'));

  // Masked key inputs and secrets cleared after submit, never logged.
  assert.ok(model.includes('secureTextEntry'));
  const submitKey = between(model, 'const submitKey', 'const openEndpointSheet');
  assert.ok(submitKey.includes('api.addModelKey('));
  assert.ok(submitKey.includes("setKeyValue('')"), 'the raw key is cleared after submission');
  const submitEndpoint = between(model, 'const submitEndpoint', 'const refreshConnection');
  assert.ok(submitEndpoint.includes('api.addModelEndpoint('));
  assert.ok(submitEndpoint.includes("setEndpointKey('')"), 'the endpoint key is cleared after submission');
  assert.equal(model.includes('console.log'), false, 'secrets are never logged');
  assert.equal(model.includes('console.warn'), false);
  assert.equal(model.includes('console.error'), false);

  // Removing a connection goes through a destructive alert confirmation.
  const confirmRemove = between(model, 'const confirmRemoveConnection', 'const openPricing');
  assert.ok(confirmRemove.includes('confirmRemoveConnectionCopy(connection.label)'));
  assert.ok(confirmRemove.includes('alert(copy.title, copy.message'));
  assert.ok(confirmRemove.includes("style: 'destructive'"));
  assert.ok(confirmRemove.includes('void removeConnection(connection.id)'));
  assert.equal(model.includes('onPress={() => removeConnection('), false, 'Remove never skips the confirmation');
  assert.equal(model.includes('onPress={() => void removeConnection('), false);
  assert.ok(model.includes('label="Remove"'));
  assert.ok(model.includes('label="Refresh"'));
  assert.ok(model.includes('label="Pricing"'));
  assert.ok(model.includes('api.refreshModelConnection('));
  assert.ok(model.includes('api.setModelPricing('));
  assert.ok(model.includes('api.removeModelConnection('));
  assert.ok(model.includes('api.getAzureModels()'));
  assert.ok(model.includes('api.setModelBackups('));
  assert.ok(model.includes('api.setModelRoute('));
  assert.ok(model.includes('commonKeyProviders'));
  assert.ok(model.includes('openAIRegions'));

  // Existing primary picker, Use in all chats and media model rows stay.
  assert.ok(model.includes('MediaModelChooserSheet'));
  assert.ok(model.includes('Use in all chats'));
  assert.ok(model.includes('<MediaModelRow'));
});

test('Goal screens wire schedule and task actions to the new engine calls', () => {
  const goal = read('src/app/goal/[id].tsx');
  assert.equal(ENGINE_WORD.test(goal), false, 'the Goal screen names My Agent, never the engine');
  assert.ok(goal.includes('api.setTaskModel('));
  assert.ok(goal.includes('api.getTaskCommands('));
  assert.ok(goal.includes('api.getTaskScheduleDraft('));
  assert.ok(goal.includes('api.setScheduleModel('));
  assert.ok(goal.includes('api.previewSchedule('));
  assert.ok(goal.includes('api.stopScheduleRun('));
  assert.ok(goal.includes('buildTaskModelBody('));
  assert.ok(goal.includes('buildScheduleModelBody('));
  assert.ok(goal.includes('parseTaskCommands('));
  assert.ok(goal.includes('parseScheduleDraft('));
  assert.ok(goal.includes('parsePreviewAnswer('));
  assert.ok(goal.includes('previewSentence('));
  assert.ok(goal.includes("'Choose model'"));
  assert.ok(goal.includes('label="Try preview"'));
  assert.ok(goal.includes('label="Stop run"'));
  assert.ok(goal.includes('label="Make it a schedule"'));
  assert.ok(goal.includes('<Heading>Commands</Heading>'));

  // No TODO or placeholders in the new code.
  for (const file of ['src/lib/models-manage.ts', 'src/app/model.tsx', 'src/app/goal/[id].tsx', 'src/api/client.ts']) {
    const source = read(file);
    assert.equal(/TODO|FIXME/.test(source), false, `${file} has no TODO`);
  }
  const lib = read('src/lib/models-manage.ts');
  assert.ok(lib.includes('renameEngineText('), 'model errors are renamed to My Agent');
});

test('AppProvider renews an expired upload once and resends the same message', () => {
  const provider = read('src/state/AppProvider.tsx');
  assert.ok(provider.includes("import { renewUploadsBody, shouldRenewUpload } from '../lib/models-manage'"));
  assert.ok(provider.includes('shouldRenewUpload(firstError, payload.attachmentIds)'));
  assert.ok(provider.includes('await api.renewUpload(renewUploadsBody(payload.attachmentIds ?? []).ids)'));
  const retry = between(provider, '// An expired pending upload is renewed once', 'response = await sendOnce();');
  assert.ok(retry.includes('try'));
  assert.ok(retry.includes('catch'));
  assert.ok(provider.includes('response = await sendOnce();\n        }'), 'the same payload is sent again after renew');
});

test('version is 1.9.8 (versionCode 48) in package.json, app.json, build.gradle and the pinned tests', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.8');
  const appJson = JSON.parse(read('app.json')) as { expo: { version: string; android: { versionCode: number } } };
  assert.equal(appJson.expo.version, '1.9.8');
  assert.equal(appJson.expo.android.versionCode, 48);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 48'));
  assert.ok(gradle.includes('versionName "1.9.8"'));
  for (const file of [
    'tests/phase19t.test.ts',
    'tests/phase19w.test.ts',
    'tests/phase18_trust.test.ts',
    'tests/phase18_account.test.ts',
    'tests/phase18_channels.test.ts',
    'tests/phase18_memory.test.ts',
  ]) {
    const source = read(file);
    assert.ok(source.includes('1.9.8'), `${file} pins version 1.9.8`);
    assert.ok(source.includes('versionCode 48') || source.includes('versionCode, 48') || source.includes("includes('48')"), `${file} pins versionCode 48`);
  }
  const modelsTest = read('tests/phase18_models.test.ts');
  assert.ok(modelsTest.includes('appJson.expo.version, \'1.9.8\''));
  assert.ok(modelsTest.includes('gradle.includes(\'versionCode 48\')'));
});
