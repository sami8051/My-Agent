// Goals (TASK-17A item 9 / TASK-17C B). A goal is a chat started from the
// Goals page. Its mark lives in the chat's own `job` text on the server
// (PATCH /api/bots/:id, limit 80 characters, ../nod/src/shared/bot-profile.ts):
// "Goal: Health" and "Goal: Health (done)".

import { markdownPlainText } from './markdown.ts';

export const GOAL_JOB_PREFIX = 'Goal: ';
export const GOAL_DONE_SUFFIX = ' (done)';
/** Same limit as botJobLimit in ../nod/src/shared/bot-profile.ts. */
export const BOT_JOB_LIMIT = 80;

export type GoalCheckIn = 'none' | 'daily' | 'weekly';

export interface GoalArea {
  key: string;
  label: string;
  examples: [string, string, string];
}

export const GOAL_AREAS: readonly GoalArea[] = [
  {
    key: 'health',
    label: 'Health',
    examples: ['Exercise three times a week', 'Sleep eight hours a night', 'Eat more vegetables'],
  },
  {
    key: 'relationships',
    label: 'Relationships',
    examples: ['Call my family every week', 'Meet a friend once a month', 'Plan a weekend with my partner'],
  },
  {
    key: 'finance',
    label: 'Finance',
    examples: ['Save 10% of my pay', 'Track my spending each week', 'Pay off my card by summer'],
  },
  {
    key: 'career',
    label: 'Career',
    examples: ['Finish my course', 'Update my CV', 'Lead one project this quarter'],
  },
  {
    key: 'interests',
    label: 'Interests',
    examples: ['Read six books this year', 'Learn to cook three dishes', 'Practise guitar twice a week'],
  },
  {
    key: 'productivity',
    label: 'Productivity',
    examples: ['Clear my inbox daily', 'Plan my week on Sunday', 'Finish one task before lunch'],
  },
  {
    key: 'something',
    label: 'Something else',
    examples: ['Write what you want to reach', 'Pick a small first step', 'Choose when to check in'],
  },
];

export const CHECK_IN_OPTIONS: readonly { value: GoalCheckIn; label: string }[] = [
  { value: 'none', label: 'Not at all' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
];

/** Writes the goal mark for the chat's job text, within the server limit. */
export function goalJob(area: string, done: boolean): string {
  const suffix = done ? GOAL_DONE_SUFFIX : '';
  const room = BOT_JOB_LIMIT - GOAL_JOB_PREFIX.length - suffix.length;
  const clean = area.replace(/\s+/gu, ' ').trim().slice(0, Math.max(0, room));
  return `${GOAL_JOB_PREFIX}${clean}${suffix}`;
}

export interface GoalMark {
  area: string;
  done: boolean;
}

/** Reads a goal mark from a chat's job text; unknown text is simply no goal. */
export function readGoalJob(job: string | null | undefined): GoalMark | null {
  if (typeof job !== 'string') return null;
  const clean = job.replace(/\s+/gu, ' ').trim();
  if (!clean.startsWith(GOAL_JOB_PREFIX)) return null;
  let rest = clean.slice(GOAL_JOB_PREFIX.length).trim();
  let done = false;
  if (rest.endsWith('(done)')) {
    done = true;
    rest = rest.slice(0, -'(done)'.length).trim();
  }
  if (!rest) return null;
  return { area: rest, done };
}

const CHECK_IN_WORDS: Record<GoalCheckIn, string> = {
  none: 'no regular check-in',
  daily: 'a daily check-in',
  weekly: 'a weekly check-in',
};

/**
 * One clear message in plain words for the new goal chat: the goal, its area,
 * the date and the check-in, asking the agent to agree a small plan first,
 * then keep to it and set the check-in as a schedule.
 */
export function goalStartMessage(input: {
  text: string;
  areaLabel: string;
  byWhen?: string;
  checkIn: GoalCheckIn;
}): string {
  const goal = input.text.replace(/\s+/gu, ' ').trim();
  const when = input.byWhen?.trim();
  const parts: string[] = [
    `My goal (${input.areaLabel}): ${goal}.`,
    when ? `I want to reach it by ${when}.` : '',
    `Please agree a small plan with me first, then keep to it and check in with ${CHECK_IN_WORDS[input.checkIn]}.`,
    input.checkIn === 'none'
      ? 'No schedule is needed for a regular check-in.'
      : `Set the ${input.checkIn} check-in as a schedule.`,
  ];
  return parts.filter(Boolean).join(' ');
}

export interface GoalQuietInput {
  /** The open question of its chat. */
  question?: string | null;
  /** What a running task does now. */
  now?: string | null;
  /** The last message of the agent in that chat. */
  lastAssistant?: string | null;
}

function oneLine(text: string, max = 120): string {
  const clean = text.replace(/\s+/gu, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** Normal form for the repeated-line check: case, spaces, prefix and end marks. */
function repeatKey(text: string): string {
  return text
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^needs you:\s*/iu, '')
    .replace(/[.?!\u2026]+$/u, '')
    .trim()
    .toLowerCase();
}

/** True when a line says the same as, is part of, or contains an earlier line. */
function repeats(first: string, second: string): boolean {
  if (!first || !second) return false;
  return first === second || first.includes(second) || second.includes(first);
}

/** Undo bar duration in Goals: 7 s, longer when the system asks for more (TalkBack). */
export const UNDO_BAR_MS = 7000;

export function undoBarTimeout(recommendedMs?: number | null): number {
  if (typeof recommendedMs !== 'number' || !Number.isFinite(recommendedMs)) return UNDO_BAR_MS;
  return Math.max(UNDO_BAR_MS, Math.round(recommendedMs));
}

/**
 * Up to two quiet status lines from what is really known, first that applies:
 * the open question ("Needs you: ..."), what a running task does now, the last
 * agent message as clean text. Never invent progress: "Being planned".
 */
export function goalQuietLines(input: GoalQuietInput, maxLines = 2): string[] {
  const lines: string[] = [];
  const seen: string[] = [];
  const add = (payload: string, line: string) => {
    const key = repeatKey(payload);
    if (key && seen.some((earlier) => repeats(earlier, key))) return;
    if (key) seen.push(key);
    lines.push(line);
  };
  const question = input.question?.replace(/\s+/gu, ' ').trim();
  if (question) add(question, `Needs you: ${oneLine(question, 100)}`);
  const now = input.now?.replace(/\s+/gu, ' ').trim();
  if (now) add(now, oneLine(now, 100));
  const last = input.lastAssistant ?? '';
  const firstLine = last.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  if (firstLine) {
    const plain = markdownPlainText(firstLine) || firstLine;
    add(plain, oneLine(plain, 100));
  }
  const picked = lines.slice(0, maxLines);
  return picked.length ? picked : ['Being planned'];
}

/** The first four goals in fixed order, then "Show more". Ticking never reorders. */
export function planGoalList<T>(goals: readonly T[], expanded: boolean): { visible: T[]; hasMore: boolean } {
  const max = 4;
  const hasMore = !expanded && goals.length > max;
  return { visible: expanded ? [...goals] : goals.slice(0, max), hasMore };
}

/** Name of the new goal chat, within the chat name limit (24 characters). */
export function goalChatName(areaLabel: string, goalText: string, max = 24): string {
  const clean = goalText.replace(/\s+/gu, ' ').trim();
  if (!clean) return oneLine(`${areaLabel} goal`, max);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  const words = lastSpace > Math.floor(max / 2) ? cut.slice(0, lastSpace) : cut;
  return `${words.trimEnd()}` || oneLine(clean, max);
}
