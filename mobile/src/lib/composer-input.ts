// When the composer must push a draft from app state into the native TextInput
// (TASK-18-POLISH 2). Pure, so Node tests can check all four cases.
//
// The field is uncontrolled. Typing echoes and unrelated parent re-renders
// (for example an SSE streaming chunk) must never call setNativeProps, because
// that resets Android's IME composing span and deletes the letter just typed.

export interface NativeTextSync {
  /** The draft in app state for this render. */
  externalDraft: string;
  /** The draft in app state for the previous render. */
  prevExternalDraft: string;
  /** The last value the user typed in onChangeText. */
  lastTypedDraft: string;
  /** The last value written to the native field or typed by the user. */
  lastSyncedDraft: string;
  /** The chat key for this render. */
  chatKey: string;
  /** The chat key of the previous render. */
  prevChatKey: string;
}

/**
 * Returns true only for a genuine programmatic change: a chat switch, or an
 * external draft that changed from the previous render to a value the user
 * did not just type (clear after send, fillComposer, voice insert).
 * Returns false for typing echoes and stale streaming re-renders.
 */
export function shouldSyncNativeText({
  externalDraft,
  prevExternalDraft,
  lastTypedDraft,
  lastSyncedDraft,
  chatKey,
  prevChatKey,
}: NativeTextSync): boolean {
  if (chatKey !== prevChatKey) return true;
  if (externalDraft === prevExternalDraft) return false;
  if (externalDraft === lastTypedDraft || externalDraft === lastSyncedDraft) return false;
  return true;
}
