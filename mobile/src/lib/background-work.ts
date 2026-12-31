// Pause background work (TASK-19B 5). Pure rules around the engine setting
// `proactivePaused` and the schedules' enabled state.

import type { Preferences, Schedule } from '../api/types.ts';

export const BACKGROUND_PAUSED_LINE = 'Background work is paused';
export const BACKGROUND_STOPS_TEXT =
  'Schedules, briefs and the agent’s own work stop until you resume.';
export const BACKGROUND_KEEPS_TEXT = 'Reminders you made keep ringing.';

export function isBackgroundPaused(preferences: Partial<Preferences> | null | undefined): boolean {
  return Boolean(preferences && (preferences as { proactivePaused?: boolean }).proactivePaused);
}

/** Schedules the app disables while background work is paused. */
export function pauseScheduleTargets(schedules: readonly Schedule[] | null | undefined): Schedule[] {
  return (schedules ?? []).filter((schedule) => schedule.enabled);
}

/** Local record of what the app paused, so Resume turns only those back on. */
export function pausedScheduleIds(schedules: readonly Schedule[] | null | undefined): string[] {
  return pauseScheduleTargets(schedules).map((schedule) => schedule.id);
}

export function pausePatch(paused: boolean): { proactivePaused: boolean } {
  return { proactivePaused: paused };
}

export function resumeScheduleIds(remembered: readonly string[], schedules: readonly Schedule[]): string[] {
  const present = new Set(schedules.map((schedule) => schedule.id));
  return remembered.filter((id) => present.has(id));
}
