// "Don't ask again for this button": remembered for this app, this action and
// exactly this prompt, and forgotten when the prompt changes. A remembered
// button runs at most once in 30 seconds and six times in an hour.

export const MIN_GAP_MS = 30_000;
export const MAX_PER_HOUR = 6;
export const HOUR_MS = 3_600_000;

export interface RememberedButton {
  appId: string;
  actionId: string;
  prompt: string;
}

export type RememberedMap = Record<string, RememberedButton>;

export function buttonKey(appId: string, actionId: string): string {
  return `${appId}:${actionId}`;
}

export function isRemembered(
  map: RememberedMap,
  appId: string,
  actionId: string,
  prompt: string,
): boolean {
  const entry = map[buttonKey(appId, actionId)];
  return Boolean(entry && entry.appId === appId && entry.actionId === actionId && entry.prompt === prompt);
}

/** Stores the button; a different prompt replaces the old record. */
export function rememberButton(
  map: RememberedMap,
  appId: string,
  actionId: string,
  prompt: string,
): RememberedMap {
  return { ...map, [buttonKey(appId, actionId)]: { appId, actionId, prompt } };
}

export function forgetButton(map: RememberedMap, appId: string, actionId: string): RememberedMap {
  const key = buttonKey(appId, actionId);
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

/** Drops remembered buttons whose prompt changed or whose action is gone. */
export function pruneRemembered(
  map: RememberedMap,
  appId: string,
  actions: Array<{ id: string; prompt: string }>,
): RememberedMap {
  let changed = false;
  const next: RememberedMap = {};
  for (const [key, entry] of Object.entries(map)) {
    if (entry.appId !== appId) {
      next[key] = entry;
      continue;
    }
    const action = actions.find((item) => item.id === entry.actionId);
    if (!action || action.prompt !== entry.prompt) {
      changed = true;
      continue;
    }
    next[key] = entry;
  }
  return changed ? next : map;
}

/** True when a remembered button may run without the sheet right now. */
export function canRunWithoutSheet(times: number[], now: number): boolean {
  const recent = times.filter((time) => now - time < HOUR_MS && time <= now);
  if (recent.length >= MAX_PER_HOUR) return false;
  const last = recent.length > 0 ? Math.max(...recent) : null;
  if (last !== null && now - last < MIN_GAP_MS) return false;
  return true;
}

/** Records a run and keeps only the last hour of history. */
export function recordRun(times: number[], now: number): number[] {
  return [...times.filter((time) => now - time < HOUR_MS && time <= now), now];
}

export type ButtonRunTimes = Record<string, number[]>;

export type RunDecision = 'refuse_sheet' | 'refuse_offline' | 'fast' | 'sheet';

export interface RunDecisionInput {
  /** True while another run or open question owns the screen. */
  sheetOpen: boolean;
  readOnly: boolean;
  note: string | undefined;
  remembered: boolean;
  times: number[];
  now: number;
}

/**
 * One place decides whether a button run may start. A second call while a sheet
 * or a run is active is refused; an offline phone is refused; a remembered
 * button without a note, within the rate limit, skips the sheet; all other
 * runs open the owner's sheet.
 */
export function decideRun(input: RunDecisionInput): RunDecision {
  if (input.sheetOpen) return 'refuse_sheet';
  if (input.readOnly) return 'refuse_offline';
  if (!input.note && input.remembered && canRunWithoutSheet(input.times, input.now)) return 'fast';
  return 'sheet';
}
