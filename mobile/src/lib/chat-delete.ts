// Wording, summaries and the single-flight runner for deleting chats (DELETE /api/bots/:id).

import { ownerName } from './bidi.ts';

export const MAIN_CHAT_DELETE_LINE = 'This is your main chat. It cannot be deleted.';
export const CHAT_DELETED_NOTICE = 'Chat deleted';

export interface ChatDeleteResult {
  ok: boolean;
  message?: string;
}

export type ChatDeleteAnswer =
  | { ok: true }
  | { ok: false; status?: number; offline?: boolean; message: string };

export interface ChatDeleteRunner {
  deleteOne: (botId: string) => Promise<ChatDeleteResult>;
  deleteMany: (
    entries: Array<{ id: string; name: string }>,
  ) => Promise<{ deleted: string[]; failed: Array<{ name: string; reason: string }> }>;
}

/**
 * One delete per chat at a time: two quick taps share the same promise and
 * ask the server only once. A 404 is treated as already deleted.
 */
export function createChatDeleter(
  send: (botId: string) => Promise<ChatDeleteAnswer>,
): ChatDeleteRunner {
  const inFlight = new Map<string, Promise<ChatDeleteResult>>();
  const deleteOne = (botId: string): Promise<ChatDeleteResult> => {
    if (!botId) return Promise.resolve({ ok: false, message: 'There is no chat to delete.' });
    const existing = inFlight.get(botId);
    if (existing) return existing;
    const run = (async (): Promise<ChatDeleteResult> => {
      try {
        const answer = await send(botId);
        if (answer.ok || answer.status === 404) return { ok: true };
        return { ok: false, message: answer.message || 'Try again.' };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : 'Try again.',
        };
      } finally {
        inFlight.delete(botId);
      }
    })();
    inFlight.set(botId, run);
    return run;
  };
  const deleteMany = async (
    entries: Array<{ id: string; name: string }>,
  ): Promise<{ deleted: string[]; failed: Array<{ name: string; reason: string }> }> => {
    const deleted: string[] = [];
    const failed: Array<{ name: string; reason: string }> = [];
    for (const entry of entries) {
      const result = await deleteOne(entry.id);
      if (result.ok) deleted.push(entry.name);
      else failed.push({ name: entry.name, reason: result.message ?? 'Try again.' });
    }
    return { deleted, failed };
  };
  return { deleteOne, deleteMany };
}

export interface DeleteChatQuestion {
  title: string;
  body: string;
  cancelLabel: string;
  deleteLabel: string;
}

/** One question for deleting a chat; says exactly what the server does. */
export function deleteChatQuestion(name: string, working: boolean): DeleteChatQuestion {
  const stops = working
    ? 'Now its work stops.'
    : 'Its work stops.';
  return {
    title: `Delete “${ownerName(name)}”?`,
    body:
      `It disappears from My Agent and its schedules are switched off. ` +
      `Files, apps and notes it saved stay. ${stops} This cannot be undone.`,
    cancelLabel: 'Cancel',
    deleteLabel: 'Delete',
  };
}

/** One question for deleting several chats; more than five says "and n more". */
export function bulkDeleteQuestion(names: string[]): DeleteChatQuestion {
  const count = names.length;
  const shown = names.length > 5 ? names.slice(0, 5) : names;
  const rest = names.length > 5 ? ` and ${names.length - 5} more` : '';
  const list = count === 1 ? ownerName(shown[0] ?? '') : `${shown.map(ownerName).join(', ')}${rest}`;
  return {
    title: count === 1 ? `Delete “${ownerName(shown[0] ?? '')}”?` : `Delete ${count} chats?`,
    body:
      `${list}. They disappear from My Agent, their work stops and their schedules are switched off. ` +
      `Files, apps and notes they saved stay. This cannot be undone.`,
    cancelLabel: 'Cancel',
    deleteLabel: count === 1 ? 'Delete' : `Delete (${count})`,
  };
}

/** Short result after deleting several chats. */
export function bulkDeleteSummary(
  deleted: string[],
  failed: Array<{ name: string; reason: string }>,
): string {
  const deletedText =
    deleted.length === 1 ? 'Deleted 1 chat.' : `Deleted ${deleted.length} chats.`;
  if (!failed.length) return deletedText;
  const failedText = failed.map((entry) => `${ownerName(entry.name)}: ${entry.reason}`).join(' ');
  return `${deletedText} Failed: ${failedText}`;
}
