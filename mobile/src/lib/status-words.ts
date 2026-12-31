// Words of the chat header while My Agent works (TASK-19A 1): what it does
// now, from the real activity of the PC ("Reading your mail",
// "Searching the web"), and "Thinking" when nothing is known.
// Pure, so Node tests can check every state.

export const THINKING_WORD = 'Thinking';

export interface StatusActivityLike {
  step?: string | null;
  title?: string | null;
  site?: string | null;
  doing?: string | null;
  tool?: string | null;
}

const TOOL_WORDS: Record<string, string> = {
  web_search: 'Searching the web',
  web: 'Searching the web',
  search: 'Searching the web',
  search_web: 'Searching the web',
  browser: 'Reading the web',
  read_mail: 'Reading your mail',
  email: 'Reading your mail',
  mail: 'Reading your mail',
  gmail: 'Reading your mail',
  read_calendar: 'Reading your calendar',
  calendar: 'Reading your calendar',
  files: 'Looking at your files',
  read_file: 'Looking at your files',
  code: 'Writing code',
  shell: 'Running a command',
  command: 'Running a command',
};

function clean(value: string | null | undefined): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function sentenceCase(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function hostOf(site: string): string {
  return site.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
}

/** The words under the name while it works; empty at rest. */
export function statusWords(
  activities: ReadonlyArray<StatusActivityLike> | null | undefined,
  working: boolean,
): string {
  if (!working) return '';
  for (const item of activities ?? []) {
    const step = clean(item.step);
    if (step) return sentenceCase(step);
    const title = clean(item.title);
    if (title) return sentenceCase(title);
    if (item.doing === 'tool') {
      const tool = clean(item.tool).toLowerCase();
      const mapped = tool ? TOOL_WORDS[tool] : undefined;
      if (mapped) return mapped;
      const site = clean(item.site);
      if (site) return `Reading ${hostOf(site)}`;
    }
  }
  return THINKING_WORD;
}

/**
 * The one small line under the chat picture. At rest: the name (and its model
 * where one shows today). While it works: the name and what it does now.
 */
export function headerLine(input: {
  name: string;
  model?: string | null;
  working: boolean;
  words?: string | null;
}): string {
  const name = clean(input.name) || 'My Agent';
  if (input.working) {
    const words = clean(input.words) || THINKING_WORD;
    return `${name} · ${words}`;
  }
  const model = clean(input.model);
  return model ? `${name} · ${model}` : name;
}

/** TalkBack words of the chat picture: the status, and that a tap shows details. */
export function headerPictureLabel(input: { name: string; line: string }): string {
  const name = clean(input.name) || 'My Agent';
  const line = clean(input.line) || name;
  return `${line}. Show what My Agent is doing`;
}
