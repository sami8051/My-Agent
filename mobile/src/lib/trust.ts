// Plain-language text and pure logic for trust entries, spending limits,
// activity steps, traces, privacy notice, public configuration and prepared
// work. Ported from reference/nod/trust.ts (Apache 2.0, Nod) and the engine
// routes in ../nod/src/server/ledger.ts, activity-log.ts, turn-traces.ts,
// privacy.ts, app.ts and proactivity.ts.

import type {
  AskReason,
  ModelCallTrace,
  PreparedIssue,
  PrivacyNoticeResponse,
  PublicConfiguration,
  TraceStep,
  TraceTurn,
  TrustAction,
  TrustBecause,
  TrustCheck,
  TrustCommand,
  TrustEntry,
  TrustModel,
  TrustStep,
  TrustStepPage,
  TrustView,
  TurnTrace,
} from '../api/types';
import { renameEngineText } from './engine-name.ts';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';
import { isOlderServerStatus } from './this-pc.ts';

export const TRUST_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const PRIVACY_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const PREPARED_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;

export const TRUST_SUBTITLE_DEFAULT = 'Spending limits, activity, traces and prepared work';
export const PRIVACY_SUBTITLE_DEFAULT = 'Read the privacy notice and phone storage notes';

export function actionText(action: Pick<TrustAction, 'label' | 'target'>): string {
  return action.target ? `${action.label} · ${action.target}` : action.label;
}

export function becauseText(reason: TrustBecause): string {
  if (reason.kind === 'approved') return 'You approved it';
  if (reason.kind === 'scheduleApproval') return 'You approved this schedule';
  if (reason.kind === 'message' && reason.whole) return 'You asked for it';
  const quote = `“${reason.text}”`;
  if (reason.kind === 'message') return `You said ${quote}`;
  if (reason.kind === 'schedule') return `Your schedule says ${quote}`;
  if (reason.kind === 'standing') return `Your standing instruction says ${quote}`;
  return `Your rule says ${quote}`;
}

export function askReasonText(reason: AskReason | undefined): string {
  switch (reason) {
    case 'unrequested':
      return 'My Agent was not asked to do this.';
    case 'rule':
      return 'Your rule asks My Agent to confirm this first.';
    case 'background':
      return 'This runs in the background.';
    case 'schedule':
      return 'Your schedule needs this approval.';
    case 'check_failed':
      return 'A safety check did not pass.';
    case 'answer_rejected':
      return 'The answer was not accepted.';
    default:
      return 'My Agent needs your decision before it continues.';
  }
}

export function trustSourceLabel(source: string): string {
  switch (source) {
    case 'chat':
      return 'Chat';
    case 'task':
      return 'Goal';
    case 'started':
      return 'Started';
    case 'schedule':
      return 'Scheduled';
    case 'event':
      return 'Event';
    case 'check':
      return 'Check';
    case 'resume':
      return 'Resumed';
    default:
      return source;
  }
}

export function trustCheckText(check: TrustCheck | undefined): string {
  if (!check) return '';
  if ('rejection' in check) return `Not allowed: ${check.rejection.replaceAll('_', ' ')}`;
  const parts = [check.errorClass];
  if (check.status) parts.push(`HTTP ${check.status}`);
  if (check.code) parts.push(check.code.replaceAll('_', ' '));
  return parts.join(' · ');
}

// --- Safe record helpers ----------------------------------------------------

type Rec = Record<string, unknown>;

function asRecord(raw: unknown): Rec | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Rec) : null;
}

function asString(raw: unknown): string {
  return typeof raw === 'string' ? raw : '';
}

function asNullableString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw : null;
}

function asFiniteNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function asBool(raw: unknown): boolean {
  return raw === true;
}

export function parseBecause(raw: unknown): TrustBecause | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const kind = record.kind;
  if (kind === 'approved' || kind === 'scheduleApproval') return { kind };
  if (kind === 'message' || kind === 'schedule' || kind === 'standing' || kind === 'rule') {
    const text = asString(record.text);
    if (!text) return undefined;
    if (kind === 'message') {
      return asBool(record.whole) ? { kind, text, whole: true } : { kind, text };
    }
    return { kind, text };
  }
  return undefined;
}

// --- Trust view (GET /api/trust) -------------------------------------------

function parseTrustModel(raw: unknown): TrustModel | null {
  const record = asRecord(raw);
  if (!record) return null;
  const billing = record.billing === 'plan' ? 'plan' : 'api';
  return {
    provider: asNullableString(record.provider),
    model: asNullableString(record.model),
    billing,
  };
}

function parseTrustAction(raw: unknown): TrustAction | null {
  const record = asRecord(raw);
  if (!record) return null;
  const label = renameEngineText(asString(record.label).trim());
  if (!label) return null;
  const target = asString(record.target).trim();
  const because = parseBecause(record.because);
  return {
    label,
    ...(target ? { target: renameEngineText(target) } : {}),
    ...(because ? { because } : {}),
    ...(asBool(record.read) ? { read: true as const } : {}),
  };
}

const TRUST_SOURCES = new Set([
  'chat',
  'task',
  'started',
  'schedule',
  'event',
  'check',
  'resume',
]);

function parseTrustEntry(raw: unknown): TrustEntry | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id).trim();
  if (!id) return null;
  const sourceRaw = asString(record.source);
  const source = (TRUST_SOURCES.has(sourceRaw) ? sourceRaw : 'chat') as TrustEntry['source'];
  const actions = Array.isArray(record.actions)
    ? record.actions.map(parseTrustAction).filter((item): item is TrustAction => item !== null)
    : [];
  const models = Array.isArray(record.models)
    ? record.models.map(parseTrustModel).filter((item): item is TrustModel => item !== null)
    : [];
  const pricing =
    record.pricing === 'plan' || record.pricing === 'unpriced' ? record.pricing : undefined;
  const preparedId = asNullableString(record.preparedId) ?? asNullableString(record.preparedWorkId);
  const costUsd = asFiniteNumber(record.costUsd);
  return {
    id,
    messageId: asNullableString(record.messageId),
    at: asString(record.at),
    title: renameEngineText(asString(record.title)),
    source,
    channel: asString(record.channel),
    error: asNullableString(record.error) ? renameEngineText(asString(record.error)) : null,
    costUsd: costUsd !== null && costUsd >= 0 ? costUsd : null,
    models,
    ...(pricing ? { pricing } : {}),
    actions,
    ...(preparedId ? { preparedId } : {}),
  };
}

/** Reads GET /api/trust. Null when the answer is not an object. Never throws. */
export function parseTrustView(raw: unknown): TrustView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const entries = Array.isArray(record.entries)
    ? record.entries.map(parseTrustEntry).filter((item): item is TrustEntry => item !== null)
    : [];
  const nextRecord = asRecord(record.next);
  const nextAt = nextRecord ? asString(nextRecord.at) : '';
  const nextId = nextRecord ? asString(nextRecord.id) : '';
  const week = asRecord(record.week);
  const month = asRecord(record.month);
  const limit = asRecord(record.limit);
  const limitUsd = limit ? asFiniteNumber(limit.monthlyUsd) : null;
  const preparation = asRecord(record.preparation);
  const daily = Array.isArray(month?.daily)
    ? month.daily.map((value) => asFiniteNumber(value) ?? 0)
    : [];
  return {
    entries,
    next: nextAt && nextId ? { at: nextAt, id: nextId } : null,
    week: {
      things: asFiniteNumber(week?.things) ?? 0,
      actions: asFiniteNumber(week?.actions) ?? 0,
      spentUsd: asFiniteNumber(week?.spentUsd) ?? 0,
      planUsd: asFiniteNumber(week?.planUsd) ?? 0,
    },
    month: {
      start: asString(month?.start),
      ...(asNullableString(month?.timeZone) ? { timeZone: asString(month?.timeZone) } : {}),
      days: asFiniteNumber(month?.days) ?? 0,
      elapsedDays: asFiniteNumber(month?.elapsedDays) ?? 0,
      spentUsd: asFiniteNumber(month?.spentUsd) ?? 0,
      forecastUsd: asFiniteNumber(month?.forecastUsd) ?? 0,
      planUsd: asFiniteNumber(month?.planUsd) ?? 0,
      daily,
      unpriced: asBool(month?.unpriced),
      planUsage: asBool(month?.planUsage),
      proactiveUsd: asFiniteNumber(month?.proactiveUsd) ?? 0,
    },
    limit:
      limitUsd !== null && limitUsd >= 0
        ? { monthlyUsd: limitUsd, reached: asBool(limit?.reached) }
        : null,
    taskUsd: typeof record.taskUsd === 'number' && Number.isFinite(record.taskUsd)
      ? record.taskUsd
      : record.taskUsd === null
        ? null
        : null,
    ...(preparation
      ? {
          preparation: {
            monthlyUsd: asFiniteNumber(preparation.monthlyUsd) ?? 0,
            spentUsd: asFiniteNumber(preparation.spentUsd) ?? 0,
            ...(asFiniteNumber(preparation.reservedUsd) !== null
              ? { reservedUsd: asFiniteNumber(preparation.reservedUsd) ?? 0 }
              : {}),
            reached: asBool(preparation.reached),
            exhausted: asBool(preparation.exhausted),
          },
        }
      : {}),
  };
}

// --- Spending limits (PUT /api/trust/limit) --------------------------------

export type LimitField = 'monthlyUsd' | 'taskUsd' | 'preparationUsd';

export type LimitCheck = { ok: true; value: number | null } | { ok: false; error: string };

/**
 * Checks typed text for one spending limit. Empty text clears the limit.
 * Matches the engine rule (../nod/src/server/ledger.ts limitsInput):
 * a finite USD number of at least 1 with at most 2 decimal places.
 */
export function validateLimit(raw: string, field: LimitField = 'monthlyUsd'): LimitCheck {
  const text = (raw ?? '').trim();
  if (field === 'preparationUsd') {
    // Preparation limit cannot be cleared on the engine; it must be a number.
    if (!text) return { ok: false, error: 'Enter a monthly preparation limit.' };
  }
  if (!text) return { ok: true, value: null };
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    return { ok: false, error: 'Type a dollar amount, such as 20 or 2.50.' };
  }
  if (/\.\d{3,}$/.test(text)) {
    return { ok: false, error: 'Use no more than 2 decimal places.' };
  }
  const value = Number(text);
  if (!Number.isFinite(value)) return { ok: false, error: 'Type a finite dollar amount.' };
  if (value <= 0) return { ok: false, error: 'A spending limit must be more than $0.' };
  if (value < 1) return { ok: false, error: 'A spending limit must be at least $1.' };
  if (!Number.isSafeInteger(Math.round(value * 100))) {
    return { ok: false, error: 'That spending limit is too large.' };
  }
  return { ok: true, value };
}

export interface CurrentLimits {
  monthlyUsd: number | null;
  taskUsd: number | null;
  preparationUsd: number | null;
}

export function limitsFromView(view: TrustView | null): CurrentLimits {
  return {
    monthlyUsd: view?.limit?.monthlyUsd ?? null,
    taskUsd: view?.taskUsd ?? null,
    preparationUsd: view?.preparation?.monthlyUsd ?? null,
  };
}

export function limitText(value: number | null): string {
  if (value === null) return 'No limit';
  return formatLimitUsd(value);
}

export function formatLimitUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  if (value === 0) return '$0';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 10) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(2)}`;
}

/** True when a change raises a limit or removes it and needs a confirmation. */
export function limitNeedsConfirm(
  current: number | null,
  next: number | null,
  field: LimitField,
): boolean {
  if (field === 'preparationUsd') {
    if (next === null) return current !== null;
    return current === null || next > current;
  }
  if (next === null) return current !== null;
  if (current === null) return false;
  return next > current;
}

export function limitChangeLabel(current: number | null, next: number | null): string {
  if (next === null) return `Remove the spending limit (${limitText(current)})?`;
  return `Raise the spending limit from ${limitText(current)} to ${limitText(next)}?`;
}

export function limitChangeBody(action: 'raise' | 'remove' | 'set' | 'lower'): string {
  if (action === 'remove') {
    return 'My Agent will spend without this limit. You can set a limit again at any time.';
  }
  if (action === 'raise') {
    return 'My Agent can spend more of your money while this request is active.';
  }
  if (action === 'lower') return 'My Agent will stop sooner when it reaches the new limit.';
  return 'My Agent will stop when spending reaches this amount.';
}

export function limitBody(field: LimitField, value: number | null): Record<string, number | null> {
  return { [field]: value };
}

// --- Activity step details (GET /api/trust/entries/:id/steps) --------------

function parseTrustCommand(raw: unknown): TrustCommand | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id).trim();
  const command = asString(record.command).trim();
  if (!id && !command) return null;
  const stateRaw = asString(record.state);
  const state: TrustCommand['state'] =
    stateRaw === 'finished' || stateRaw === 'failed' || stateRaw === 'running' || stateRaw === 'interrupted'
      ? stateRaw
      : 'interrupted';
  const exitCode = asFiniteNumber(record.exitCode);
  return {
    id,
    command: renameEngineText(command),
    state,
    exitCode: exitCode !== null && Number.isInteger(exitCode) ? exitCode : null,
    output: asString(record.output),
    helper: asBool(record.helper),
    startedAt: asString(record.startedAt),
    finishedAt: asNullableString(record.finishedAt),
  };
}

const STEP_KINDS = new Set(['model', 'action', 'tool', 'note', 'reply']);

function parseTrustStep(raw: unknown): TrustStep | null {
  const record = asRecord(raw);
  if (!record) return null;
  const kindRaw = asString(record.kind);
  const kind = (STEP_KINDS.has(kindRaw) ? kindRaw : 'note') as TrustStep['kind'];
  const title = renameEngineText(asString(record.title).trim());
  const detail = asNullableString(record.detail);
  const because = parseBecause(record.because);
  const costUsd = asFiniteNumber(record.costUsd);
  const command = parseTrustCommand(record.command);
  if (!title && !detail && !command) return null;
  return {
    at: asString(record.at),
    kind,
    title: title || command?.command || 'Step',
    ...(detail ? { detail: renameEngineText(detail) } : {}),
    ...(because ? { because } : {}),
    ...(costUsd !== null && costUsd >= 0 ? { costUsd } : {}),
    ...(asBool(record.helper) ? { helper: true as const } : {}),
    ...(asBool(record.failed) ? { failed: true as const } : {}),
    ...(command
      ? {
          command: {
            id: command.id,
            command: command.command,
            state: command.state,
            exitCode: command.exitCode,
            ...(record.command && asRecord(record.command)?.output !== undefined
              ? { output: command.output }
              : {}),
          },
        }
      : {}),
  };
}

/** Reads GET /api/trust/entries/:id/steps. Never throws. */
export function parseTrustStepPage(raw: unknown): TrustStepPage {
  const record = asRecord(raw);
  const steps = Array.isArray(record?.steps)
    ? record.steps.map(parseTrustStep).filter((item): item is TrustStep => item !== null)
    : [];
  const total = asFiniteNumber(record?.total);
  return {
    steps,
    total: total !== null && total >= steps.length ? Math.floor(total) : steps.length,
  };
}

export function stepKindLabel(kind: TrustStep['kind']): string {
  switch (kind) {
    case 'model':
      return 'Model';
    case 'action':
      return 'Action';
    case 'tool':
      return 'Tool';
    case 'reply':
      return 'Reply';
    default:
      return 'Note';
  }
}

export function commandStateLabel(state: TrustCommand['state']): string {
  switch (state) {
    case 'finished':
      return 'Finished';
    case 'failed':
      return 'Failed';
    case 'running':
      return 'Running';
    default:
      return 'Interrupted';
  }
}

export function commandExitText(command: Pick<TrustCommand, 'exitCode' | 'state'>): string {
  if (command.state === 'running') return 'Still running';
  if (command.exitCode === null) return commandStateLabel(command.state);
  return `${commandStateLabel(command.state)} · exit code ${command.exitCode}`;
}

export function hasMoreSteps(loaded: number, total: number): boolean {
  return Number.isFinite(total) && loaded < total;
}

/** Reads GET /api/trust/commands/:id. Null when the answer has no command. */
export function parseTrustCommandDetails(raw: unknown): TrustCommand | null {
  const record = asRecord(raw);
  if (!record) return null;
  return parseTrustCommand(record.command ?? record);
}

// --- Turn traces (GET /api/traces, GET /api/turns/:id/trace) ----------------

function parseTraceTurn(raw: unknown): TraceTurn | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id).trim();
  if (!id) return null;
  return {
    id,
    source: asString(record.source),
    status: asString(record.status) || 'unknown',
    prompt: renameEngineText(asString(record.prompt)),
    createdAt: asString(record.createdAt),
    startedAt: asString(record.startedAt),
  };
}

/** Reads GET /api/traces. Never throws. */
export function parseTraces(raw: unknown): { turns: TraceTurn[] } {
  const record = asRecord(raw);
  const turns = Array.isArray(record?.turns)
    ? record.turns.map(parseTraceTurn).filter((item): item is TraceTurn => item !== null)
    : [];
  return { turns };
}

function parseTraceStep(raw: unknown): TraceStep | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id).trim();
  const summary = renameEngineText(asString(record.summary));
  const detail = asNullableString(record.detail);
  if (!id && !summary && !detail) return null;
  return {
    id,
    type: asString(record.type) || 'step',
    summary,
    detail: detail ? renameEngineText(detail) : null,
    runId: asNullableString(record.runId),
    createdAt: asString(record.createdAt),
  };
}

function parseCallUsage(raw: unknown): ModelCallTrace['usage'] {
  const record = asRecord(raw);
  return {
    inputTokens: asFiniteNumber(record?.inputTokens) ?? 0,
    outputTokens: asFiniteNumber(record?.outputTokens) ?? 0,
    totalTokens: asFiniteNumber(record?.totalTokens) ?? 0,
    cacheReadTokens: asFiniteNumber(record?.cacheReadTokens) ?? 0,
    cacheWriteTokens: asFiniteNumber(record?.cacheWriteTokens) ?? 0,
    costUsd: asFiniteNumber(record?.costUsd),
  };
}

function parseModelCall(raw: unknown): ModelCallTrace | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id).trim();
  if (!id && !asString(record.model)) return null;
  const tools = Array.isArray(record.tools)
    ? record.tools
        .map((tool) => {
          const entry = asRecord(tool);
          const name = asString(entry?.name).trim();
          return name ? { name, description: renameEngineText(asString(entry?.description)), parameters: entry?.parameters } : null;
        })
        .filter((item): item is { name: string; description: string; parameters: unknown } => item !== null)
    : [];
  return {
    id,
    source: asString(record.source),
    ...(asNullableString(record.task) ? { task: renameEngineText(asString(record.task)) } : {}),
    ...(asNullableString(record.turnId) ? { turnId: asString(record.turnId) } : {}),
    provider: asString(record.provider),
    model: asString(record.model),
    startedAt: asString(record.startedAt),
    endedAt: asString(record.endedAt),
    systemPrompt: asString(record.systemPrompt),
    tools,
    messages: Array.isArray(record.messages) ? record.messages : [],
    output: record.output,
    usage: parseCallUsage(record.usage),
    stopReason: asString(record.stopReason),
    ...(asNullableString(record.requestKind) ? { requestKind: asString(record.requestKind) } : {}),
    ...(asNullableString(record.error) ? { error: renameEngineText(asString(record.error)) } : {}),
  };
}

/** Reads GET /api/turns/:id/trace. Null when the answer is not a trace object. */
export function parseTurnTrace(raw: unknown): TurnTrace | null {
  const record = asRecord(raw);
  const turnRecord = asRecord(record?.turn);
  if (!record || !turnRecord) return null;
  const id = asString(turnRecord.id).trim();
  if (!id) return null;
  const calls = Array.isArray(record.calls)
    ? record.calls.map(parseModelCall).filter((item): item is ModelCallTrace => item !== null)
    : [];
  const steps = Array.isArray(record.steps)
    ? record.steps.map(parseTraceStep).filter((item): item is TraceStep => item !== null)
    : [];
  return {
    turn: {
      id,
      threadId: asString(turnRecord.threadId),
      source: asString(turnRecord.source),
      status: asString(turnRecord.status) || 'unknown',
      background: asBool(turnRecord.background),
      parentTurnId: asNullableString(turnRecord.parentTurnId),
      prompt: renameEngineText(asString(turnRecord.prompt)),
      createdAt: asString(turnRecord.createdAt),
      startedAt: asNullableString(turnRecord.startedAt),
      finishedAt: asNullableString(turnRecord.finishedAt),
    },
    calls,
    steps,
  };
}

export function traceStatusLabel(status: string): string {
  switch (status) {
    case 'succeeded':
      return 'Succeeded';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Stopped';
    case 'running':
      return 'Running';
    case 'queued':
      return 'Waiting';
    case 'waiting':
      return 'Needs you';
    default:
      return status || 'Unknown';
  }
}

/** Short duration of a trace or one model call: "1.2 s", "3 min". */
export function traceDuration(start: string | null | undefined, end: string | null | undefined): string {
  if (!start || !end) return '';
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return '';
  const ms = to - from;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

export function traceCallSummary(call: Pick<ModelCallTrace, 'provider' | 'model' | 'source' | 'usage'>): string {
  const parts: string[] = [];
  const name = [call.provider, call.model].filter(Boolean).join(' / ');
  if (name) parts.push(name);
  if (call.source) parts.push(call.source);
  const tokens = call.usage.totalTokens || call.usage.inputTokens + call.usage.outputTokens;
  if (tokens > 0) parts.push(`${formatTokenCount(tokens)} tokens`);
  if (call.usage.costUsd !== null && call.usage.costUsd >= 0) parts.push(formatLimitUsd(call.usage.costUsd));
  return parts.join(' · ');
}

// --- Privacy notice (GET /api/privacy) -------------------------------------

/** Reads GET /api/privacy. Returns the trimmed notice or null when none is set. */
export function parsePrivacyNotice(raw: unknown): PrivacyNoticeResponse | null {
  const record = asRecord(raw);
  if (!record) return null;
  if (record.content === null || record.content === undefined) return { content: null };
  if (typeof record.content !== 'string') return null;
  const content = record.content.trim();
  return { content: content ? renameEngineText(content) : null };
}

export const PRIVACY_NO_NOTICE_TEXT =
  'No custom privacy notice is published on this PC yet. My Agent keeps your data on this PC and on this phone, and does not send the activity shown in the app to other services. Your access key stays in the phone’s secure storage.';

export const PRIVACY_LOCAL_STORAGE_TEXT =
  'On this phone, My Agent keeps the server address, the access key in secure storage, saved chats and messages, reminders, notification settings and app cache files. Signing out removes the saved address and access key.';

// --- Public configuration (GET /api/configuration) -------------------------

/** Reads GET /api/configuration. Null when the answer is not an object. */
export function parsePublicConfiguration(raw: unknown): PublicConfiguration | null {
  const record = asRecord(raw);
  if (!record) return null;
  const reconnect = asBool(record.modelReconnect);
  const alternativeRecord = asRecord(record.modelAlternative);
  return {
    provider: asString(record.provider),
    model: asString(record.model),
    llmReady: asBool(record.llmReady),
    modelReconnect: reconnect,
    ...(alternativeRecord
      ? {
          modelAlternative: {
            connectionId: asString(alternativeRecord.connectionId),
            modelId: asString(alternativeRecord.modelId),
            effort: asString(alternativeRecord.effort),
            label: renameEngineText(asString(alternativeRecord.label)),
          },
        }
      : {}),
    ...(asBool(record.modelChecking) ? { modelChecking: true } : {}),
    ...(asNullableString(record.modelIssue)
      ? { modelIssue: renameEngineText(asString(record.modelIssue)) }
      : {}),
    integrationsReady: asBool(record.integrationsReady),
    conversationResetEnabled: asBool(record.conversationResetEnabled),
  };
}

/** Plain-word lines for the public configuration shown on Privacy and Trust. */
export function configurationSummary(config: PublicConfiguration | null): string[] {
  if (!config) return [];
  const lines: string[] = [];
  if (config.llmReady) {
    const model = [config.provider, config.model].filter((part) => part && part !== 'unconfigured').join(' / ');
    lines.push(model ? `A model is connected: ${model}.` : 'A model is connected.');
  } else {
    lines.push('No model is connected yet. Open Model in My Agent to add one.');
  }
  if (config.modelReconnect) lines.push('The model connection needs to sign in again.');
  if (config.modelIssue) lines.push(`Model issue: ${config.modelIssue}`);
  if (config.modelAlternative) lines.push(`Another model can be used: ${config.modelAlternative.label || config.modelAlternative.modelId}.`);
  lines.push(config.integrationsReady ? 'Connected apps are ready.' : 'No connected app is ready yet.');
  lines.push(
    config.conversationResetEnabled
      ? 'Starting a fresh conversation is allowed on this PC.'
      : 'Starting a fresh conversation is turned off on this PC.',
  );
  return lines;
}

// --- Prepared work (GET /api/prepared/:id) ---------------------------------

const ISSUE_STATES = new Set(['open', 'offered', 'resolved', 'dismissed']);
const ISSUE_IMPACTS = new Set(['low', 'medium', 'high']);

/** Reads GET /api/prepared/:id. Null when the answer is not a prepared issue. */
export function parsePreparedIssue(raw: unknown): PreparedIssue | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record.id).trim();
  if (!id) return null;
  const stateRaw = asString(record.state);
  const impactRaw = asString(record.impact);
  const state = (ISSUE_STATES.has(stateRaw) ? stateRaw : 'open') as PreparedIssue['state'];
  const impact = (ISSUE_IMPACTS.has(impactRaw) ? impactRaw : 'low') as PreparedIssue['impact'];
  const sources = Array.isArray(record.sources)
    ? record.sources
        .map((source) => {
          const entry = asRecord(source);
          if (!entry) return null;
          const sourceId = asString(entry.sourceId);
          const sourceRef = asString(entry.id);
          if (!sourceId || !sourceRef) return null;
          const url = asNullableString(entry.url);
          return {
            sourceId,
            id: sourceRef,
            version: asString(entry.version),
            label: renameEngineText(asString(entry.label) || sourceId),
            ...(url ? { url } : {}),
            checkedAt: asString(entry.checkedAt),
          };
        })
        .filter((item): item is PreparedIssue['sources'][number] => item !== null)
    : [];
  const unknowns = Array.isArray(record.unknowns)
    ? record.unknowns
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => renameEngineText(item))
    : [];
  const primary = asRecord(record.primary);
  const deadline = asNullableString(record.deadline);
  const nextCheck = asNullableString(record.nextCheck);
  const snoozedUntil = asNullableString(record.snoozedUntil);
  const notifiedAt = asNullableString(record.notifiedAt);
  return {
    id,
    url: asString(record.url),
    matterKey: asString(record.matterKey),
    primary: {
      sourceId: asString(primary?.sourceId),
      id: asString(primary?.id),
    },
    category: asString(record.category),
    title: renameEngineText(asString(record.title)),
    summary: renameEngineText(asString(record.summary)),
    benefit: renameEngineText(asString(record.benefit)),
    delayCost: renameEngineText(asString(record.delayCost)),
    draft: renameEngineText(asString(record.draft)),
    unknowns,
    sources,
    state,
    impact,
    deadline,
    nextCheck,
    snoozedUntil,
    notifiedAt,
    feedback:
      record.feedback === 'useful' || record.feedback === 'not_useful' ? record.feedback : null,
    updatedAt: asString(record.updatedAt),
  };
}

export function preparedStateLabel(state: PreparedIssue['state']): string {
  switch (state) {
    case 'resolved':
      return 'This matter is resolved.';
    case 'dismissed':
      return 'You dismissed this matter.';
    case 'offered':
      return 'This prepared work is offered to you.';
    default:
      return 'This prepared work is open.';
  }
}

// --- CSV export -------------------------------------------------------------

/** Clean name for the CSV in the app cache: my-agent-activity-YYYY-MM-DD.csv */
export function safeCsvFilename(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const safeYear = year >= 2000 && year <= 2999 ? year : 2000;
  const safeMonth = /^\d{2}$/.test(month) ? month : '01';
  const safeDay = /^\d{2}$/.test(day) ? day : '01';
  return `my-agent-activity-${safeYear}-${safeMonth}-${safeDay}.csv`;
}

/** Turns a Content-Disposition file name into a safe name, or null. */
export function csvHeaderFilename(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
  const raw = match?.[1]?.trim();
  if (!raw) return null;
  const base = raw.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return clean && /\.csv$/i.test(clean) ? clean : null;
}

// --- Older server fallback and Settings subtitle ----------------------------

export function isTrustOlderServer(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return isOlderServerStatus((error as { status?: number | null }).status);
}

/** Message for a failed call: the older-server notice on 404/405, else the error text. */
export function trustErrorMessage(error: unknown, fallback: string): string {
  if (isTrustOlderServer(error)) return OLDER_SERVER_MESSAGE;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

/** Short line under the Activity & trust row in Settings. */
export function trustSubtitle(view: TrustView | null): string {
  if (!view) return TRUST_SUBTITLE_DEFAULT;
  const parts: string[] = [];
  const monthly = view.limit?.monthlyUsd;
  if (typeof monthly === 'number') {
    parts.push(monthly === 0 ? 'No monthly limit' : `Monthly limit ${formatLimitUsd(monthly)}`);
  } else {
    parts.push('No monthly limit');
  }
  const count = view.entries.length;
  parts.push(count === 1 ? '1 recent entry' : `${count} recent entries`);
  return parts.join(' · ');
}

/** Toolbar summary of this month's spending against the monthly limit. */
export function trustSpendingLine(view: TrustView | null): string {
  if (!view) return '';
  const spent = formatLimitUsd(view.month.spentUsd);
  if (view.limit) {
    return `${spent} spent this month of ${formatLimitUsd(view.limit.monthlyUsd)}${
      view.limit.reached ? ' · limit reached' : ''
    }.`;
  }
  return `${spent} spent this month. No monthly limit is set.`;
}
