// Saved draft records per chat: typed text and reply target.
// The saved record is the source of truth; chat state mirrors it.

export interface DraftRecord {
  text: string;
  replyToId: string | null;
}

export type DraftMap = Record<string, DraftRecord>;

export interface DraftPatch {
  text?: string;
  replyToId?: string | null;
}

export function draftKey(threadId: string, botId: string | null): string {
  return `${botId ?? 'main'}:${threadId}`;
}

/** Changes one field of a chat's draft and keeps the other from the saved record. Removes an empty record. */
export function updateDraft(drafts: DraftMap, key: string, patch: DraftPatch): DraftMap {
  const current = drafts[key] ?? { text: '', replyToId: null };
  const next: DraftRecord = {
    text: patch.text !== undefined ? patch.text : current.text,
    replyToId: patch.replyToId !== undefined ? patch.replyToId : current.replyToId,
  };
  const empty = next.text === '' && next.replyToId === null;
  if (empty) {
    if (!(key in drafts)) return drafts;
    const copy = { ...drafts };
    delete copy[key];
    return copy;
  }
  return { ...drafts, [key]: next };
}

/** Moves a saved draft to another chat key, for a thread id that becomes known or changes. */
export function moveDraft(drafts: DraftMap, fromKey: string, toKey: string): DraftMap {
  if (fromKey === toKey) return drafts;
  const record = drafts[fromKey];
  if (!record) return drafts;
  const next = { ...drafts };
  delete next[fromKey];
  next[toKey] = record;
  return next;
}
