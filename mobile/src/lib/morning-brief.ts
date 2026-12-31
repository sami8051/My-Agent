// Morning brief rules (TASK-19B 1). Pure, so Node tests can check every rule.
// The engine key is `default_key = 'morning-brief'`; its own title is
// "Morning brief" and its cron is 0 8 * * *, as in ../nod/src/shared/morning-brief.ts.

import type { Message, Schedule } from '../api/types.ts';
import { parseMarkdown, inlineText } from './markdown.ts';

export const MORNING_BRIEF_TITLE = 'Morning brief';
/** Same cron the engine test uses for its morning brief. */
export const MORNING_BRIEF_CRON = '0 8 * * *';
export const MORNING_BRIEF_PROMPT =
  'Give me a short morning brief from my connected apps, the way a sharp chief of staff would. Lead with what needs me today, then what happened that I should know. Separate facts from guesses. Use only what you can verify. Keep it short. Never act for me.';
export const MORNING_BRIEF_COST_LINE =
  'Each brief uses the model you chose and costs what a message costs.';

export const BRIEF_DAY_GROUPS: ReadonlyArray<{ id: string; label: string; days: number[] }> = [
  { id: 'every', label: 'Every day', days: [0, 1, 2, 3, 4, 5, 6] },
  { id: 'weekdays', label: 'Weekdays', days: [1, 2, 3, 4, 5] },
  { id: 'weekends', label: 'Weekends', days: [0, 6] },
];

export const BRIEF_TIME_OPTIONS = ['07:00', '08:00', '09:00', '12:00', '18:00'] as const;

export interface BriefSettings {
  time: string;
  days: number[];
}

/** Builds a 5-field cron from a HH:mm time and days (0 = Sunday). */
export function buildBriefCron(time: string, days: readonly number[]): string {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
  const hour = match ? Number(match[1]) : 8;
  const minute = match ? Number(match[2]) : 0;
  const unique = [...new Set(days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))].sort((a, b) => a - b);
  let dow = '*';
  if (unique.length > 0 && unique.length < 7) {
    if (unique.length === 5 && unique.join(',') === '1,2,3,4,5') dow = '1-5';
    else if (unique.length === 2 && unique.join(',') === '0,6') dow = '0,6';
    else dow = unique.join(',');
  }
  return `${minute} ${hour} * * ${dow}`;
}

/** Reads a cron back into the time and days used by the settings. */
export function parseBriefCron(cron: string | null | undefined): BriefSettings & { hourCycle: string } {
  const parts = (cron ?? '').trim().split(/\s+/);
  if (parts.length < 5) return { time: '08:00', days: [0, 1, 2, 3, 4, 5, 6], hourCycle: 'server' };
  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  const time = `${String(Number.isFinite(hour) ? Math.min(23, Math.max(0, hour)) : 8).padStart(2, '0')}:${String(
    Number.isFinite(minute) ? Math.min(59, Math.max(0, minute)) : 0,
  ).padStart(2, '0')}`;
  const raw = parts[4] ?? '*';
  let days: number[] = [0, 1, 2, 3, 4, 5, 6];
  if (raw !== '*') {
    const set = new Set<number>();
    for (const piece of raw.split(',')) {
      const range = /^(\d)-(\d)$/.exec(piece);
      if (range) {
        for (let day = Number(range[1]); day <= Number(range[2]); day += 1) set.add(day);
      } else if (/^\d$/.test(piece)) {
        set.add(Number(piece));
      }
    }
    if (set.size) days = [...set].sort((a, b) => a - b);
  }
  return { time, days, hourCycle: 'server' };
}

export function briefDayGroupId(days: readonly number[]): string {
  const unique = [...new Set(days)].sort((a, b) => a - b).join(',');
  const found = BRIEF_DAY_GROUPS.find((group) => group.days.join(',') === unique);
  return found?.id ?? 'custom';
}

/** Finds the one morning brief schedule the engine owns (by key when given, else by its own title). */
export function findMorningBriefSchedule(schedules: readonly Schedule[] | null | undefined): Schedule | null {
  const list = schedules ?? [];
  const keyed = list.find((schedule) => (schedule as Schedule & { defaultKey?: string | null }).defaultKey === 'morning-brief');
  if (keyed) return keyed;
  const byTitle = list.find((schedule) => schedule.title.trim().toLowerCase() === MORNING_BRIEF_TITLE.toLowerCase());
  return byTitle ?? null;
}

/** Body to create the morning brief schedule on the engine. */
export function createMorningBriefBody(input: BriefSettings & { timeZone?: string }): Record<string, unknown> {
  return {
    title: MORNING_BRIEF_TITLE,
    prompt: MORNING_BRIEF_PROMPT,
    kind: 'recurring',
    cron: buildBriefCron(input.time, input.days),
    timeZone: input.timeZone ?? 'UTC',
  };
}

/** Body to change the existing morning brief schedule. */
export function updateMorningBriefBody(
  schedule: Schedule,
  input: { enabled?: boolean; time?: string; days?: number[]; timeZone?: string },
): Record<string, unknown> {
  const parsed = parseBriefCron(schedule.cron);
  const body: Record<string, unknown> = { expectedRevision: schedule.revision };
  if (input.enabled !== undefined) body.enabled = input.enabled;
  if (input.time !== undefined || input.days !== undefined) {
    body.cron = buildBriefCron(input.time ?? parsed.time, input.days ?? parsed.days);
  }
  if (input.timeZone) body.timeZone = input.timeZone;
  return body;
}

export interface BriefPoint {
  title: string;
  sub: string;
  canWait: boolean;
  raw: string;
}

export type BriefParse = { kind: 'points'; points: BriefPoint[] } | { kind: 'text' };

const WAIT_MARKER = /(?:\(\s*)?(?:can wait|no rush|not urgent|when you can|later|قابل تأخیر|می‌تواند صبر کند|می‌توان بعداً|بعداً|بعدا)(?:\s*\))?/i;

function stripWaitMarker(text: string): { text: string; canWait: boolean } {
  const match = WAIT_MARKER.exec(text);
  if (!match) return { text: text.trim(), canWait: false };
  const cleaned = `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;؛،])/g, '$1')
    .replace(/[.\s]+$/g, '')
    .trim();
  return { text: cleaned, canWait: true };
}

/** Splits text into sentences at . ! ? ؟ ؛ and line breaks. Never drops words. */
export function briefSentences(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const pieces = trimmed.split(/(?<=[.!?؟؛])\s+/u);
    for (const piece of pieces) {
      const value = piece.trim();
      if (value) out.push(value);
    }
  }
  return out;
}

function pointFromText(raw: string): BriefPoint {
  const stripped = stripWaitMarker(raw);
  const sentences = briefSentences(stripped.text);
  const title = sentences[0] ?? stripped.text;
  const sub = sentences.slice(1).join(' ');
  return { title, sub, canWait: stripped.canWait, raw };
}

/**
 * Reads the brief answer into points. The answer must have at least one list
 * item; otherwise it is shown as normal text. Every sentence of the answer
 * stays in a point (paragraphs, headings and quotes become points too).
 * Points marked able to wait go last and keep their order.
 */
export function parseBriefPoints(source: string): BriefParse {
  const blocks = parseMarkdown(source);
  const hasList = blocks.some((block) => block.type === 'list' && block.items.length > 0);
  if (!hasList) return { kind: 'text' };
  const points: BriefPoint[] = [];
  for (const block of blocks) {
    if (block.type === 'list') {
      for (const item of block.items) {
        const text = inlineText(item).trim();
        if (text) points.push(pointFromText(text));
      }
    } else if (block.type === 'paragraph') {
      for (const line of block.lines) {
        const text = inlineText(line).trim();
        if (text) points.push(pointFromText(text));
      }
    } else if (block.type === 'heading' || block.type === 'quote') {
      const text = inlineText(block.inlines).trim();
      if (text) points.push(pointFromText(text));
    } else if (block.type === 'code') {
      const text = block.code.trim();
      if (text) points.push(pointFromText(text));
    } else if (block.type === 'table') {
      for (const row of [block.header, ...block.rows]) {
        const text = row.join(' | ').trim();
        if (text) points.push(pointFromText(text));
      }
    }
  }
  if (!points.length) return { kind: 'text' };
  const ordered = points.filter((point) => !point.canWait).concat(points.filter((point) => point.canWait));
  return { kind: 'points', points: ordered };
}

/** The date shown on the brief card and sheet, for example "31 Dec 2026". */
export function briefDateLabel(iso: string | null | undefined): string {
  const date = iso ? new Date(iso) : new Date(NaN);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.getDate();
  const month = date.toLocaleString('en-GB', { month: 'short' });
  return `${day} ${month} ${date.getFullYear()}`;
}

/** True when this message is the answer of the morning brief schedule. */
export function isMorningBriefMessage(message: Message, schedules: readonly Schedule[] | null | undefined): boolean {
  const schedule = findMorningBriefSchedule(schedules);
  const messageScheduleId = (message as Message & { scheduleId?: string | null }).scheduleId;
  if (!schedule || !messageScheduleId) return false;
  return messageScheduleId === schedule.id;
}

/** Stable tick storage key of one brief point. */
/** Holds the place of the point, never its words: this is kept on the phone. */
export function briefTickKey(messageId: string, index: number): string {
  return `${messageId}:${index}`;
}

export function toggleBriefTick(ticks: readonly string[], key: string): string[] {
  return ticks.includes(key) ? ticks.filter((entry) => entry !== key) : [...ticks, key];
}
