// Pure view helpers for "Tools it added" (Feature #24, version 1.9.6).
// Parses GET /api/toolbox and the action answers defensively and formats the
// status badge, kind, source, version, last used and allowed domains.

import { formatRelative } from './format.ts';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';
import { isOlderServerStatus } from './this-pc.ts';

export const TOOLBOX_UNUSED_DAYS = 60;
export const TOOLBOX_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const TOOLBOX_STALE_DAY_MS = 24 * 60 * 60 * 1000;

export type ToolboxStatus = 'active' | 'pending_approval' | 'paused_changed';
export type ToolboxKind = 'mcp' | 'skill';

export interface ToolboxTool {
  id: string;
  name: string;
  kind: ToolboxKind;
  source: string;
  publisher: string;
  version: string;
  lastUsedAt: string | null;
  addedAt: string | null;
  allowedDomains: string[];
  status: ToolboxStatus;
}

export interface ToolboxView {
  tools: ToolboxTool[];
  askBeforeAdding: boolean;
  staleCount: number;
}

export interface ToolboxSettingsAnswer {
  askBeforeAdding: boolean;
}

export interface ToolboxPruneAnswer {
  removed: string[];
  count: number;
  unusedDays: number;
}

type Rec = Record<string, unknown>;

function asRecord(raw: unknown): Rec | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Rec) : null;
}

function cleanString(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

function nullableTime(raw: unknown): string | null {
  const value = cleanString(raw);
  if (!value) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function parseKind(raw: unknown): ToolboxKind | null {
  if (raw === 'mcp' || raw === 'skill') return raw;
  return null;
}

function parseStatus(raw: unknown): ToolboxStatus {
  if (raw === 'active' || raw === 'pending_approval' || raw === 'paused_changed') return raw;
  // An unknown status is never treated as active.
  return 'pending_approval';
}

function parseDomains(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const domains: string[] = [];
  for (const item of raw) {
    const domain = cleanString(item).toLowerCase();
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    domains.push(domain);
  }
  return domains;
}

function parseTool(raw: unknown): ToolboxTool | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = cleanString(record.id);
  if (!id) return null;
  const kind = parseKind(record.kind);
  if (!kind) return null;
  const name = cleanString(record.name) || id;
  return {
    id,
    name,
    kind,
    source: cleanString(record.source),
    publisher: cleanString(record.publisher),
    version: cleanString(record.version),
    lastUsedAt: nullableTime(record.lastUsedAt),
    addedAt: nullableTime(record.addedAt),
    allowedDomains: parseDomains(record.allowedDomains),
    status: parseStatus(record.status),
  };
}

/** True when a tool was used no later than TOOLBOX_UNUSED_DAYS days ago. */
export function isToolStale(tool: Pick<ToolboxTool, 'lastUsedAt' | 'addedAt'>, now = Date.now()): boolean {
  const reference = tool.lastUsedAt ? Date.parse(tool.lastUsedAt) : tool.addedAt ? Date.parse(tool.addedAt) : NaN;
  if (!Number.isFinite(reference)) return true;
  return now - reference >= TOOLBOX_UNUSED_DAYS * TOOLBOX_STALE_DAY_MS;
}

/** Number of installed tools unused for 60 days or more. */
export function staleToolCount(
  tools: ReadonlyArray<Pick<ToolboxTool, 'lastUsedAt' | 'addedAt'>>,
  now = Date.now(),
): number {
  let count = 0;
  for (const tool of tools) {
    if (isToolStale(tool, now)) count += 1;
  }
  return count;
}

/** Safe parse of GET /api/toolbox. Null when the answer is not an object. */
export function parseToolboxView(raw: unknown, now = Date.now()): ToolboxView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const tools: ToolboxTool[] = [];
  if (Array.isArray(record.tools)) {
    for (const item of record.tools) {
      const tool = parseTool(item);
      if (tool) tools.push(tool);
    }
  }
  const reported =
    typeof record.staleCount === 'number' &&
    Number.isFinite(record.staleCount) &&
    record.staleCount >= 0
      ? Math.floor(record.staleCount)
      : staleToolCount(tools, now);
  return {
    tools,
    askBeforeAdding: record.askBeforeAdding === true,
    staleCount: reported,
  };
}

/** Safe parse of PATCH /api/toolbox/settings. */
export function parseToolboxSettings(raw: unknown): ToolboxSettingsAnswer | null {
  const record = asRecord(raw);
  if (!record || typeof record.askBeforeAdding !== 'boolean') return null;
  return { askBeforeAdding: record.askBeforeAdding };
}

/** Safe parse of POST /api/toolbox/prune. */
export function parseToolboxPrune(raw: unknown): ToolboxPruneAnswer {
  const record = asRecord(raw);
  const removed = Array.isArray(record?.removed)
    ? record.removed.map(cleanString).filter(Boolean)
    : [];
  const reported = record?.count;
  const count =
    typeof reported === 'number' && Number.isFinite(reported) && reported >= 0
      ? Math.floor(reported)
      : removed.length;
  const days = record?.unusedDays;
  const unusedDays =
    typeof days === 'number' && Number.isFinite(days) && days > 0
      ? Math.floor(days)
      : TOOLBOX_UNUSED_DAYS;
  return { removed, count, unusedDays };
}

/** True when the PC runs an older server without the toolbox routes. */
export function isToolboxOlderServer(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && isOlderServerStatus(status);
}

export function toolboxStatusBadge(status: ToolboxStatus): string {
  if (status === 'active') return 'Active';
  if (status === 'pending_approval') return 'Needs approval';
  return 'Paused — changed';
}

export function toolboxKindLabel(kind: ToolboxKind): string {
  return kind === 'skill' ? 'Skill' : 'MCP';
}

export function formatAllowedDomains(domains: readonly string[]): string {
  if (!domains || domains.length === 0) return 'No domains';
  return domains.join(', ');
}

export function formatToolLastUsed(lastUsedAt: string | null, now = Date.now()): string {
  if (!lastUsedAt) return 'Never used';
  const text = formatRelative(lastUsedAt, now);
  return text || 'Never used';
}

export function toolboxSourceLine(tool: Pick<ToolboxTool, 'source' | 'publisher'>): string {
  const parts = [tool.source, tool.publisher].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'Unknown source';
}

export function toolboxVersionLine(tool: Pick<ToolboxTool, 'version'>): string {
  return tool.version ? `Version ${tool.version}` : 'Version unknown';
}

/** One plain error sentence for toolbox actions. */
export function toolboxErrorMessage(error: unknown, fallback: string): string {
  if (isToolboxOlderServer(error)) return TOOLBOX_OLDER_SERVER_MESSAGE;
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}
