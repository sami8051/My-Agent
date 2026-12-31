// Pure helpers for the top bar avatar and the shared app logo lookup.

import type { AppState } from '../api/types';

type MaybeNamed = { name?: unknown; ownerName?: unknown } | null | undefined;

function firstLetter(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const letter = Array.from(trimmed)[0];
  if (!letter) return null;
  return letter.toUpperCase();
}

/**
 * The owner's first letter when the server sends a name, otherwise null so the
 * top bar shows the person icon. The frozen API types do not name this field,
 * so every optional place a server may put it is checked.
 */
export function ownerInitial(appState: AppState | null): string | null {
  if (!appState) return null;
  const loose = appState as AppState & {
    ownerName?: unknown;
    owner?: MaybeNamed;
    profile?: MaybeNamed;
    user?: MaybeNamed;
  };
  const configuration = appState.configuration as
    | (AppState['configuration'] & {
        ownerName?: unknown;
        owner?: MaybeNamed;
        profile?: MaybeNamed;
        user?: MaybeNamed;
      })
    | undefined;
  const candidates: unknown[] = [
    loose.ownerName,
    loose.owner?.name,
    loose.profile?.name,
    loose.user?.name,
    configuration?.ownerName,
    configuration?.owner?.name,
    configuration?.profile?.name,
    configuration?.user?.name,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const letter = firstLetter(candidate);
      if (letter) return letter;
    }
  }
  return null;
}
