// Pure rules for a new chat name.
// They match botName and botNameLimit in ../nod/src/shared/bot-profile.ts.

export const BOT_NAME_LIMIT = 24;

/** Trims the name and turns every run of whitespace into one space. */
export function normalizeBotName(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

export type BotNameCheck =
  | { ok: true; name: string }
  | { ok: false; reason: 'empty' | 'too_long'; message: string };

/** Checks a chat name with the server's rules: a visible character and at most the limit. */
export function checkBotName(value: string, limit: number = BOT_NAME_LIMIT): BotNameCheck {
  const name = normalizeBotName(value);
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(name)) {
    return { ok: false, reason: 'empty', message: 'Enter a name for this chat.' };
  }
  if (name.length > limit) {
    return { ok: false, reason: 'too_long', message: `Use ${limit} characters or fewer.` };
  }
  return { ok: true, name };
}
