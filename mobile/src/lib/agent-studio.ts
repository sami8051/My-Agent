// Pure helpers for the Agent Studio screen (TASK-LC-WAVE2-MOBILE).
// No React Native imports: every function here is easy to test.

import type {
  LcCheckpoint,
  LcMemoryItem,
  LcMemoryLayer,
  LcWorkflowRun,
} from '../api/types';

/** Runs that wait for the owner to approve or deny the pending step. */
export function pendingApprovalRuns<T extends Pick<LcWorkflowRun, 'status'>>(
  runs: readonly T[],
): T[] {
  return runs.filter((run) => run.status === 'waiting_approval');
}

/** Groups memories into the three layers, keeping the order of each list. */
export function groupMemoriesByLayer(
  items: readonly LcMemoryItem[],
): Record<LcMemoryLayer, LcMemoryItem[]> {
  const groups: Record<LcMemoryLayer, LcMemoryItem[]> = {
    semantic: [],
    episodic: [],
    procedural: [],
  };
  for (const item of items) {
    if (item.layer === 'semantic' || item.layer === 'episodic' || item.layer === 'procedural') {
      groups[item.layer].push(item);
    }
  }
  return groups;
}

/** Short text for a trace or span duration in milliseconds. */
export function formatTraceDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const rounded = Math.round(ms);
  if (rounded < 1000) return `${rounded} ms`;
  if (rounded < 60000) {
    const seconds = rounded / 1000;
    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
  }
  const totalSeconds = Math.floor(rounded / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** Plain words for the relevance grade of one knowledge hit. */
export function formatRelevanceGrade(grade: string | null | undefined): string {
  const key = typeof grade === 'string' ? grade.trim().toLowerCase() : '';
  if (key === 'high') return 'High relevance';
  if (key === 'medium') return 'Medium relevance';
  if (key === 'low') return 'Low relevance';
  return 'Relevance unknown';
}

/** True only for a completed checkpoint: the server refuses every other rewind. */
export function canRewindCheckpoint(
  checkpoint: Pick<LcCheckpoint, 'status'> | null | undefined,
): boolean {
  return checkpoint?.status === 'completed';
}

function previewValue(value: unknown): string {
  let text: string;
  if (typeof value === 'string') {
    text = JSON.stringify(value);
  } else {
    try {
      const json = JSON.stringify(value);
      text = json === undefined ? String(value) : json;
    } catch {
      text = String(value);
    }
  }
  return text.length > 200 ? `${text.slice(0, 197)}…` : text;
}

function hasArgs(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

/**
 * Plain-language summary of the pending tool or approval of a paused run.
 * Shows the resolved tool name and its arguments exactly as the server sent them.
 */
export function summarizeInterruptPayload(
  run: Pick<LcWorkflowRun, 'status' | 'interruptPayload'> | null | undefined,
): string {
  if (!run) return 'This run is waiting for approval.';
  const payload = run.interruptPayload;
  if (!payload || typeof payload !== 'object') {
    return run.status === 'waiting_approval'
      ? 'This run is waiting for approval.'
      : 'No approval is needed.';
  }
  const toolName = typeof payload.toolName === 'string' ? payload.toolName.trim() : '';
  const message = typeof payload.message === 'string' ? payload.message.trim() : '';
  if (toolName) {
    return hasArgs(payload.args)
      ? `Approve the tool "${toolName}" with ${previewValue(payload.args)}.`
      : `Approve the tool "${toolName}".`;
  }
  if (message) return message;
  const nodeId = typeof payload.nodeId === 'string' ? payload.nodeId.trim() : '';
  if (nodeId) return `Approve step "${nodeId}" to continue.`;
  return 'This run is waiting for approval.';
}
