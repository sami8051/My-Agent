// Suggestion card and shared Hide state (TASK-19B 2). Pure store without
// React Native imports, so both the main chat and Tasks see the same hides.

import type { ScheduleIdea } from '../api/types.ts';
import { suggestedItems, type SuggestedRow } from './tasks.ts';

export const SUGGESTION_UNDO_MS = 6000;
export const SUGGESTION_HELLO = 'Suggest what you can do here';
export const SUGGESTION_PROGRESS_LINE = 'Started';

let hiddenIds: string[] = [];
let version = 0;
const listeners = new Set<() => void>();

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function getHiddenSuggestionIds(): string[] {
  return hiddenIds;
}

export function getSuggestionVersion(): number {
  return version;
}

export function subscribeSuggestions(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function hideSuggestionId(id: string): void {
  if (hiddenIds.includes(id)) return;
  hiddenIds = [...hiddenIds, id];
  emit();
}

export function unhideSuggestionId(id: string): void {
  if (!hiddenIds.includes(id)) return;
  hiddenIds = hiddenIds.filter((entry) => entry !== id);
  emit();
}

export function resetSuggestionHides(): void {
  hiddenIds = [];
  emit();
}

export interface SuggestionCardInput {
  ideas: readonly ScheduleIdea[];
  /** Ids hidden on this phone (shared with Tasks). */
  hidden: readonly string[];
  /** Ids already shown in this chat (never the same one twice). */
  shown: readonly string[];
  /** True while the owner types in the message field. */
  typing: boolean;
  /** True while the agent works. */
  working: boolean;
  /** Only the main chat shows the card. */
  mainChat: boolean;
}

/** Picks at most one suggestion card for the end of the main chat. */
export function nextSuggestionCard(input: SuggestionCardInput): SuggestedRow | null {
  if (!input.mainChat) return null;
  if (input.typing || input.working) return null;
  const rows = suggestedItems(input.ideas);
  const hidden = new Set(input.hidden);
  const shown = new Set(input.shown);
  return rows.find((row) => !hidden.has(row.id) && !shown.has(row.id)) ?? null;
}

/** The line under the title: what the suggestion would do. */
export function suggestionLine(row: SuggestedRow): string {
  return row.app ? `${row.when} · ${row.app}` : row.when;
}

/** The message a Start of a suggestion sends (same as Tasks page Start). */
export function suggestionStartText(row: SuggestedRow): string {
  return `${row.title}, ${row.when}`;
}
