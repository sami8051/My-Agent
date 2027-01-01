// Pure rules for Models, Schedules, Tasks and upload renew (TASK-18-MODELS).
// No React Native imports, so Node tests can check them.
// Mirrors the validation of ../nod/src/server/models.ts, schedules.ts and tasks.ts.

import { renameEngineText } from './engine-name.ts';
import type { ModelEffort, ModelSelection, Task, WorkspaceCommand } from '../api/types.ts';

export const MODELS_OLDER_SERVER_MESSAGE =
  'This PC does not have this model setting yet. Update My Agent on your PC, then try again.';

export const KEY_INPUT_PLACEHOLDER = 'Paste the API key';

export const CONFIRM_REMOVE_CONNECTION_TITLE = 'Remove this connection?';

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

/** True when an older PC answers 404/405/501 for a newer engine call. */
export function isModelsOlderServer(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  return status === 404 || status === 405 || status === 501;
}

/** Calm error text for model, schedule and task calls. Uses My Agent, never the engine name. */
export function modelsErrorMessage(error: unknown, fallback = 'Try again.'): string {
  if (isModelsOlderServer(error)) return MODELS_OLDER_SERVER_MESSAGE;
  if (error instanceof Error && error.message.trim()) return renameEngineText(error.message.trim());
  return fallback;
}

// ---------------------------------------------------------------------------
// Provider keys (POST /api/models/keys)
// ---------------------------------------------------------------------------

export const keyProviderLabels: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
  openrouter: 'OpenRouter',
  hostinger: 'Hostinger AI Router',
  elevenlabs: 'ElevenLabs',
  'amazon-bedrock': 'Amazon Bedrock',
  'google-vertex': 'Google Vertex AI',
  azure: 'Azure OpenAI',
  'ant-ling': 'Ant Ling',
  baseten: 'Baseten',
  cerebras: 'Cerebras',
  'cloudflare-workers-ai': 'Cloudflare Workers AI',
  'cloudflare-ai-gateway': 'Cloudflare AI Gateway',
  deepseek: 'DeepSeek',
  fireworks: 'Fireworks AI',
  groq: 'Groq',
  huggingface: 'Hugging Face',
  'kimi-coding': 'Kimi Coding China',
  meta: 'Meta',
  minimax: 'MiniMax',
  'minimax-cn': 'MiniMax China',
  mistral: 'Mistral',
  moonshotai: 'Moonshot AI',
  'moonshotai-cn': 'Moonshot AI China',
  nvidia: 'NVIDIA',
  opencode: 'OpenCode',
  'opencode-go': 'OpenCode Go',
  'qwen-token-plan': 'Qwen Token Plan',
  'qwen-token-plan-cn': 'Qwen Token Plan China',
  'qwen-token-plan-individual': 'Qwen Token Plan Individual',
  radius: 'Radius',
  together: 'Together AI',
  'vercel-ai-gateway': 'Vercel AI Gateway',
  xai: 'xAI',
  xiaomi: 'Xiaomi MiMo',
  'xiaomi-token-plan-ams': 'Xiaomi Token Plan Amsterdam',
  'xiaomi-token-plan-cn': 'Xiaomi Token Plan China',
  'xiaomi-token-plan-sgp': 'Xiaomi Token Plan Singapore',
  zai: 'Z.AI',
  'zai-coding-cn': 'Z.AI Coding China',
};

export const keyProviders = Object.keys(keyProviderLabels);

/** Providers the phone form shows first, in calm short labels. */
export const commonKeyProviders = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'deepseek',
  'groq',
  'mistral',
  'xai',
  'amazon-bedrock',
  'azure',
  'cloudflare-workers-ai',
  'cloudflare-ai-gateway',
];

export const openAIRegions: Record<string, string> = {
  global: 'Global',
  eu: 'Europe (EEA + Switzerland)',
  us: 'United States',
  au: 'Australia',
  ca: 'Canada',
  in: 'India',
  jp: 'Japan',
  sg: 'Singapore',
  kr: 'South Korea',
  ae: 'United Arab Emirates',
  gb: 'United Kingdom',
};

export const bedrockRegionPattern = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/;
export const azureDeploymentPattern = /^[\w.-]{1,64}$/;
export const cloudflareAccountPattern = /^[a-f0-9]{32}$/i;
export const cloudflareGatewayPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ApiKeySettings {
  region?: string;
  url?: string;
  model?: string;
  deployment?: string;
  accountId?: string;
  gatewayId?: string;
  workspaceId?: string;
}

export interface ModelKeyInput extends ApiKeySettings {
  provider: string;
  key: string;
}

function trimmedOptional(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const clean = value.trim();
  return clean ? clean : undefined;
}

function tooLong(label: string, value: string, max: number): string | null {
  return value.length > max ? `${label} is too long.` : null;
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
  if (host.endsWith('.local') || host.endsWith('.localhost')) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

/**
 * Clean server address. Non-local endpoints must use https (TASK-18-MODELS safety).
 * Local addresses may use http for servers on the owner's own machine or network.
 */
export function endpointAddress(address: string, requireHttps = true): string | undefined {
  const value = address.trim();
  if (!value) return undefined;
  const withScheme =
    /^[a-z][a-z\d+.-]*:/i.test(value) && !/^[^/:]+:\d+(\/|$)/.test(value)
      ? value
      : `http://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return undefined;
  if (url.username || url.password) return undefined;
  if (/[?#]/.test(url.href)) return undefined;
  if (requireHttps && url.protocol === 'http:' && !isLocalHost(url.hostname)) return undefined;
  return url.href.replace(/\/+$/, '');
}

/** Azure OpenAI endpoint: https (or local http), always ends at /openai/v1 for a bare host. */
export function azureAddress(address: string): string | undefined {
  const value = address.trim();
  if (!value) return undefined;
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  const clean = endpointAddress(withScheme, true);
  if (!clean) return undefined;
  let url: URL;
  try {
    url = new URL(clean);
  } catch {
    return undefined;
  }
  if (url.pathname === '/' || url.pathname === '/openai') return `${url.origin}/openai/v1`;
  return clean;
}

export function validateModelKeyInput(input: ModelKeyInput): Validation<Record<string, unknown>> {
  if (!keyProviderLabels[input.provider]) return { ok: false, error: 'Choose a model provider.' };
  const key = typeof input.key === 'string' ? input.key.trim() : '';
  if (key.length < 8) return { ok: false, error: 'Enter the API key from your provider.' };
  if (key.length > 32000) return { ok: false, error: 'The API key is too long.' };
  const body: Record<string, unknown> = { provider: input.provider, key };

  const region = trimmedOptional(input.region);
  const url = trimmedOptional(input.url);
  const model = trimmedOptional(input.model);
  const deployment = trimmedOptional(input.deployment);
  const accountId = trimmedOptional(input.accountId);
  const gatewayId = trimmedOptional(input.gatewayId);
  const workspaceId = trimmedOptional(input.workspaceId);

  for (const [label, value, max] of [
    ['The region', region, 100],
    ['The address', url, 2000],
    ['The model', model, 200],
    ['The deployment name', deployment, 200],
    ['The account ID', accountId, 100],
    ['The gateway ID', gatewayId, 100],
    ['The workspace ID', workspaceId, 100],
  ] as const) {
    if (value) {
      const problem = tooLong(label, value, max);
      if (problem) return { ok: false, error: problem };
    }
  }

  if (input.provider === 'openai' && region && !Object.prototype.hasOwnProperty.call(openAIRegions, region)) {
    return { ok: false, error: 'Choose an OpenAI API region.' };
  }
  if (input.provider === 'anthropic' && workspaceId) {
    if (workspaceId.length > 100 || !/^[\x21-\x7e]+$/.test(workspaceId)) {
      return { ok: false, error: 'Enter a Workspace ID from the Claude Console.' };
    }
  }
  if (input.provider === 'amazon-bedrock') {
    if (!region || !bedrockRegionPattern.test(region)) {
      return { ok: false, error: 'Enter an AWS Region, such as us-east-1.' };
    }
  }
  if (input.provider === 'cloudflare-workers-ai' || input.provider === 'cloudflare-ai-gateway') {
    if (!accountId || !cloudflareAccountPattern.test(accountId)) {
      return { ok: false, error: 'Enter your 32-character Cloudflare account ID.' };
    }
    if (input.provider === 'cloudflare-ai-gateway' && (!gatewayId || !cloudflareGatewayPattern.test(gatewayId))) {
      return { ok: false, error: 'Enter your Cloudflare AI Gateway ID.' };
    }
  }
  if (input.provider === 'azure') {
    const cleanUrl = url ? azureAddress(url) : undefined;
    if (!url || !cleanUrl) {
      return {
        ok: false,
        error: 'Enter your Azure OpenAI endpoint, such as https://your-resource.openai.azure.com.',
      };
    }
    const deploymentName = deployment || model;
    if (!model || !deploymentName || !azureDeploymentPattern.test(deploymentName)) {
      return { ok: false, error: 'Choose the model and enter its deployment name.' };
    }
    body.url = cleanUrl;
    body.model = model;
    body.deployment = deploymentName;
  } else if (url) {
    // Other providers do not read a URL from settings, except azure.
    if (url.length > 2000) return { ok: false, error: 'The address is too long.' };
  }

  if (region && input.provider !== 'amazon-bedrock' && input.provider !== 'azure') body.region = region;
  if (workspaceId && input.provider === 'anthropic') body.workspaceId = workspaceId;
  if (accountId && (input.provider === 'cloudflare-workers-ai' || input.provider === 'cloudflare-ai-gateway')) {
    body.accountId = accountId.toLowerCase();
  }
  if (gatewayId && input.provider === 'cloudflare-ai-gateway') body.gatewayId = gatewayId;
  return { ok: true, value: body };
}

// ---------------------------------------------------------------------------
// Custom endpoints and Azure (POST /api/models/endpoints, GET /api/models/azure)
// ---------------------------------------------------------------------------

export type EndpointProvider = 'compatible' | 'bifrost';

export function validateEndpointInput(input: {
  url: string;
  key?: string;
  provider?: string;
}): Validation<{ url: string; key?: string; provider: EndpointProvider }> {
  const provider = input.provider === undefined || input.provider === '' ? 'compatible' : input.provider;
  if (provider !== 'compatible' && provider !== 'bifrost') {
    return { ok: false, error: 'Choose OpenAI-compatible or Bifrost.' };
  }
  const raw = typeof input.url === 'string' ? input.url.trim() : '';
  if (!raw || raw.length > 2000) {
    return { ok: false, error: 'Enter a server address such as http://localhost:11434/v1.' };
  }
  const clean = endpointAddress(raw, true);
  if (!clean) {
    const looksLocal = /^(http:\/\/)?(localhost|127\.|10\.|192\.168\.|172\.)/i.test(raw);
    return {
      ok: false,
      error: looksLocal
        ? 'Check the server address. It must be a full http or https address.'
        : 'Use a secure https server address. Only local addresses may use http.',
    };
  }
  const key = typeof input.key === 'string' ? input.key.trim() : '';
  if (key.length > 32000) return { ok: false, error: 'The API key is too long.' };
  return { ok: true, value: { url: clean, ...(key ? { key } : {}), provider } };
}

export interface AzureModelsResponse {
  models: Array<{ id: string; name: string }>;
}

export function parseAzureModels(raw: unknown): AzureModelsResponse {
  const list =
    raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown }).models)
      ? (raw as { models: unknown[] }).models
      : [];
  const models: Array<{ id: string; name: string }> = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const id = (entry as { id?: unknown }).id;
    const name = (entry as { name?: unknown }).name;
    if (typeof id === 'string' && id.trim()) {
      models.push({ id: id.trim(), name: typeof name === 'string' && name.trim() ? name.trim() : id.trim() });
    }
  }
  return { models };
}

// ---------------------------------------------------------------------------
// Pricing (PUT /api/models/connections/:id/pricing)
// ---------------------------------------------------------------------------

const MAX_RATE = 1_000_000;

export interface CustomPricing {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type PricingValue = 'free' | CustomPricing | null;

function parseRate(value: string, label: string, fallback?: number): Validation<number> {
  const clean = String(value ?? '').trim();
  if (!clean) {
    if (fallback !== undefined) return { ok: true, value: fallback };
    return { ok: false, error: `Enter the ${label} price.` };
  }
  if (!/^\d+(?:\.\d+)?$/.test(clean)) {
    return { ok: false, error: `Enter the ${label} price as a number, such as 2.5.` };
  }
  const number = Number(clean);
  if (!Number.isFinite(number) || number < 0 || number > MAX_RATE) {
    return { ok: false, error: `Enter the ${label} price as a number from 0 to 1000000.` };
  }
  return { ok: true, value: number };
}

export function validatePricingInput(input: {
  modelId: string;
  pricing: unknown;
}): Validation<{ modelId: string; pricing: PricingValue }> {
  const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : '';
  if (!modelId || modelId.length > 200) return { ok: false, error: 'Choose a model on this connection.' };
  const pricing = input.pricing;
  if (pricing === null || pricing === 'free') return { ok: true, value: { modelId, pricing } };
  if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) {
    return { ok: false, error: 'Enter a positive rate or choose Free / included.' };
  }
  const record = pricing as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(',');
  if (keys !== 'cacheRead,cacheWrite,input,output') {
    return { ok: false, error: 'Send only input, output, cacheRead and cacheWrite prices.' };
  }
  const parsed: Record<string, number> = {};
  for (const field of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
    const value = record[field];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_RATE) {
      return { ok: false, error: 'Enter a positive rate or choose Free / included.' };
    }
    parsed[field] = value;
  }
  return {
    ok: true,
    value: {
      modelId,
      pricing: {
        input: parsed.input as number,
        output: parsed.output as number,
        cacheRead: parsed.cacheRead as number,
        cacheWrite: parsed.cacheWrite as number,
      },
    },
  };
}

/** Turns the pricing form text into the strict engine body. */
export function parsePricingDraft(input: {
  modelId: string;
  mode: 'default' | 'free' | 'custom';
  input?: string;
  output?: string;
  cacheRead?: string;
  cacheWrite?: string;
}): Validation<{ modelId: string; pricing: PricingValue }> {
  const modelId = input.modelId.trim();
  if (input.mode === 'default') return validatePricingInput({ modelId, pricing: null });
  if (input.mode === 'free') return validatePricingInput({ modelId, pricing: 'free' });
  const inputRate = parseRate(input.input ?? '', 'input');
  if (!inputRate.ok) return inputRate;
  const outputRate = parseRate(input.output ?? '', 'output');
  if (!outputRate.ok) return outputRate;
  const cacheRead = parseRate(input.cacheRead ?? '', 'cache read', 0);
  if (!cacheRead.ok) return cacheRead;
  const cacheWrite = parseRate(input.cacheWrite ?? '', 'cache write', 0);
  if (!cacheWrite.ok) return cacheWrite;
  return validatePricingInput({
    modelId,
    pricing: {
      input: inputRate.value,
      output: outputRate.value,
      cacheRead: cacheRead.value,
      cacheWrite: cacheWrite.value,
    },
  });
}

export function pricingDraftFromChoice(
  pricing: string | { input: number; output: number; cacheRead?: number; cacheWrite?: number } | undefined,
): { mode: 'default' | 'free' | 'custom'; input: string; output: string; cacheRead: string; cacheWrite: string } {
  return {
    mode: pricing === 'free' ? 'free' : 'custom',
    input: typeof pricing === 'object' && pricing ? String(pricing.input) : '',
    output: typeof pricing === 'object' && pricing ? String(pricing.output) : '',
    cacheRead: typeof pricing === 'object' && pricing ? String(pricing.cacheRead ?? 0) : '0',
    cacheWrite: typeof pricing === 'object' && pricing ? String(pricing.cacheWrite ?? 0) : '0',
  };
}

// ---------------------------------------------------------------------------
// Selections, backups and routes
// ---------------------------------------------------------------------------

const EFFORTS: readonly ModelEffort[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function validateSelection(value: unknown): Validation<ModelSelection> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Choose an available model and effort.' };
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(',');
  if (keys !== 'connectionId,effort,modelId') {
    return { ok: false, error: 'A model choice needs connectionId, modelId and effort.' };
  }
  const connectionId = record.connectionId;
  const modelId = record.modelId;
  const effort = record.effort;
  if (typeof connectionId !== 'string' || !connectionId.trim()) {
    return { ok: false, error: 'Choose an available model and effort.' };
  }
  if (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 200) {
    return { ok: false, error: 'Choose an available model and effort.' };
  }
  if (typeof effort !== 'string' || !EFFORTS.includes(effort as ModelEffort)) {
    return { ok: false, error: 'Choose an available model and effort.' };
  }
  return { ok: true, value: { connectionId: connectionId.trim(), modelId: modelId.trim(), effort: effort as ModelEffort } };
}

/** PUT /api/models/backups: up to three backup models, unique by model. */
export function buildBackupsBody(backups: ModelSelection[]): Validation<{ backups: ModelSelection[] }> {
  if (!Array.isArray(backups)) return { ok: false, error: 'Choose up to three backup models.' };
  const seen = new Set<string>();
  const clean: ModelSelection[] = [];
  for (const entry of backups) {
    const checked = validateSelection(entry);
    if (!checked.ok) return checked;
    const key = `${checked.value.connectionId}:${checked.value.modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(checked.value);
  }
  if (clean.length > 3) return { ok: false, error: 'Choose up to three backup models.' };
  return { ok: true, value: { backups: clean } };
}

export type RouteValue = ModelSelection | 'light' | null;

/** PUT /api/models/routes: the small-job lane, or a fixed model, or null for default. */
export function buildRouteBody(route: unknown): Validation<{ lane: 'schedule'; route: RouteValue }> {
  if (route === null || route === 'light') return { ok: true, value: { lane: 'schedule', route } };
  const checked = validateSelection(route);
  if (!checked.ok) return checked;
  return { ok: true, value: { lane: 'schedule', route: checked.value } };
}

export function routeLabel(
  route: unknown,
  models: { connections: Array<{ id: string; label: string; models: Array<{ id: string; name: string }> }> } | null,
): string {
  if (route === 'light') return 'Small background jobs';
  if (!route || typeof route !== 'object') return 'Same as main chat';
  const selection = route as Partial<ModelSelection>;
  const connection = models?.connections.find((entry) => entry.id === selection.connectionId);
  const model = connection?.models.find((entry) => entry.id === selection.modelId);
  if (model) return model.name;
  return typeof selection.modelId === 'string' ? selection.modelId : 'Same as main chat';
}

// ---------------------------------------------------------------------------
// Connections: confirmation and helpers
// ---------------------------------------------------------------------------

export function confirmRemoveConnectionCopy(label: string): { title: string; message: string } {
  const name = label.trim() || 'this connection';
  return {
    title: CONFIRM_REMOVE_CONNECTION_TITLE,
    message:
      `Remove ${'\u2068'}${name}${'\u2069'} and its models from My Agent? ` +
      'Chats that use it will have no model until you pick another one. This cannot be undone.',
  };
}

export function connectionStatusLabel(status: string): string {
  if (status === 'connected') return 'Connected';
  if (status === 'loading') return 'Loading';
  return 'Needs sign-in';
}

// ---------------------------------------------------------------------------
// Schedules (PUT /api/schedules/:id/model, preview, stop run)
// ---------------------------------------------------------------------------

/** PUT /api/schedules/:id/model: a fixed selection or null for the default model. */
export function buildScheduleModelBody(model: unknown): Validation<{ model: ModelSelection | null }> {
  if (model === null) return { ok: true, value: { model: null } };
  const checked = validateSelection(model);
  if (!checked.ok) return checked;
  return { ok: true, value: { model: checked.value } };
}

/** PUT /api/tasks/:id/model: same body as a schedule. */
export function buildTaskModelBody(model: unknown): Validation<{ model: ModelSelection | null }> {
  return buildScheduleModelBody(model);
}

export interface ScheduleTiming {
  cron?: string | null;
  runAt?: string | null;
  timeZone?: string;
}

/** POST /api/schedules/:id/preview: timing to try before or after saving. */
export function previewScheduleBody(input: ScheduleTiming): Validation<Record<string, string>> {
  const body: Record<string, string> = {};
  if (input.cron !== undefined && input.cron !== null) {
    const cron = String(input.cron).trim();
    if (!cron) return { ok: false, error: 'Enter the repeat time.' };
    if (cron.split(/\s+/).length !== 5) return { ok: false, error: 'Enter a repeat rule with five parts, such as 0 7 * * 1-5.' };
    body.cron = cron;
  }
  if (input.runAt !== undefined && input.runAt !== null) {
    const runAt = String(input.runAt).trim();
    if (!runAt) return { ok: false, error: 'Enter the date and time.' };
    const time = Date.parse(runAt);
    if (!Number.isFinite(time)) return { ok: false, error: 'Enter the date and time in full.' };
    body.runAt = new Date(time).toISOString();
  }
  if (input.timeZone !== undefined && input.timeZone !== null) {
    const timeZone = String(input.timeZone).trim();
    if (!timeZone) return { ok: false, error: 'Enter the time zone.' };
    body.timeZone = timeZone;
  }
  if (!Object.keys(body).length) return { ok: false, error: 'Nothing to try yet.' };
  return { ok: true, value: body };
}

export function parsePreviewAnswer(raw: unknown): { nextRun: string | null } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const nextRun = (raw as { nextRun?: unknown }).nextRun;
  if (nextRun === null) return { nextRun: null };
  if (typeof nextRun !== 'string' || !Number.isFinite(Date.parse(nextRun))) return null;
  return { nextRun: new Date(nextRun).toISOString() };
}

/** Plain words for the preview answer. */
export function previewSentence(answer: { nextRun: string | null }): string {
  if (!answer.nextRun) return 'This time has already passed, so it will not run.';
  return `Next run: ${new Date(answer.nextRun).toLocaleString()}`;
}

// ---------------------------------------------------------------------------
// Tasks (GET /api/tasks, commands, schedule draft)
// ---------------------------------------------------------------------------

export function parseTasksList(raw: unknown): Task[] | null {
  if (!Array.isArray(raw)) return null;
  const tasks: Task[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Partial<Task> & Record<string, unknown>;
    if (typeof record.id !== 'string' || !record.id) continue;
    if (typeof record.title !== 'string') continue;
    tasks.push({
      ...(record as Task),
      waitingFor: Array.isArray(record.waitingFor) ? record.waitingFor : [],
    });
  }
  return tasks;
}

/** GET /api/tasks returns a plain array; an older server returns 404 so the caller keeps state. */
export function mergeTasksHistory(serverTasks: Task[] | null, stateTasks: Task[] | undefined): Task[] {
  if (serverTasks && serverTasks.length) return serverTasks;
  if (serverTasks && serverTasks.length === 0 && !(stateTasks ?? []).length) return [];
  return serverTasks ?? stateTasks ?? [];
}

const COMMAND_STATES = new Set(['running', 'finished', 'failed', 'interrupted']);

/** GET /api/tasks/:id/commands: { commands: WorkspaceCommand[] }. Bad rows are skipped. */
export function parseTaskCommands(raw: unknown): WorkspaceCommand[] {
  const list =
    raw && typeof raw === 'object' && Array.isArray((raw as { commands?: unknown }).commands)
      ? (raw as { commands: unknown[] }).commands
      : Array.isArray(raw)
        ? raw
        : [];
  const commands: WorkspaceCommand[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== 'string' || !record.id) continue;
    if (typeof record.command !== 'string') continue;
    const state = typeof record.state === 'string' && COMMAND_STATES.has(record.state) ? record.state : 'finished';
    commands.push({
      id: record.id,
      command: record.command,
      state: state as WorkspaceCommand['state'],
      exitCode: typeof record.exitCode === 'number' && Number.isFinite(record.exitCode) ? record.exitCode : null,
      output: typeof record.output === 'string' ? record.output : '',
      helper: record.helper === true,
      startedAt: typeof record.startedAt === 'string' ? record.startedAt : '',
      finishedAt: typeof record.finishedAt === 'string' ? record.finishedAt : null,
    });
  }
  return commands;
}

export function commandStateLabel(state: WorkspaceCommand['state']): string {
  if (state === 'running') return 'Running';
  if (state === 'failed') return 'Failed';
  if (state === 'interrupted') return 'Stopped';
  return 'Done';
}

export interface ScheduleDraft {
  title: string;
  prompt: string;
  omittedSensitive: boolean;
  hasAttachments: boolean;
}

/** GET /api/tasks/:id/schedule-draft. */
export function parseScheduleDraft(raw: unknown): ScheduleDraft | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.title !== 'string' || !record.title.trim()) return null;
  if (typeof record.prompt !== 'string') return null;
  return {
    title: record.title.trim(),
    prompt: record.prompt,
    omittedSensitive: record.omittedSensitive === true,
    hasAttachments: record.hasAttachments === true,
  };
}

// ---------------------------------------------------------------------------
// Uploads renew (POST /api/uploads/renew)
// ---------------------------------------------------------------------------

/** The renew body keeps only valid unique ids, at most 100 (same rule as the engine). */
export function renewUploadsBody(ids: string[]): { ids: string[] } {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids ?? []) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
    if (unique.length >= 100) break;
  }
  return { ids: unique };
}

export function parseRenewedArtifacts<T extends { id?: unknown }>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is T => Boolean(entry && typeof entry === 'object' && typeof (entry as T).id === 'string'));
}

/** True when a failed post mentions attachments that may have expired and can be renewed. */
export function shouldRenewUpload(
  error: unknown,
  attachmentIds: readonly string[] | undefined,
): boolean {
  if (!attachmentIds?.length) return false;
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  return status === 404 || status === 410;
}
