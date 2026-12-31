// App cards in the chat: reads links to apps from an answer and matches an
// answer back to an app when the assistant forgot the link.

export interface AppLike {
  id: string;
  name: string;
  icon: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  lastChange?: 'created' | 'updated';
}

export interface AnswerAppLink {
  id: string;
  label: string;
}

export interface ExtractedAnswerLinks {
  cleanedText: string;
  links: AnswerAppLink[];
}

export interface AppCard {
  appId: string;
  name: string;
  icon: string;
  description: string;
  change: 'created' | 'updated';
  linkLabel?: string;
  deleted: boolean;
}

export type LinkedAppStatus = 'present' | 'check' | 'deleted';

/**
 * What to show for a linked app that is not in the loaded list (TASK-18F 3).
 * Before a successful list load from this PC after the answer was written, the
 * card stays normal and opens the app, which asks the PC. With such a fresh
 * load the list is loaded once more first; only a later load that still lacks
 * the app says deleted.
 */
export function linkedAppStatus(input: {
  present: boolean;
  listLoadedAt: number | null;
  answerAt: number;
  seenMissingAt: number | null;
}): LinkedAppStatus {
  if (input.present) return 'present';
  const loaded = input.listLoadedAt;
  if (loaded === null || !Number.isFinite(loaded) || !Number.isFinite(input.answerAt)) return 'present';
  if (loaded <= input.answerAt) return 'present';
  if (input.seenMissingAt === null || !Number.isFinite(input.seenMissingAt)) return 'check';
  return loaded > input.seenMissingAt ? 'deleted' : 'check';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ownOrigin(serverUrl: string | null): string | null {
  if (!serverUrl) return null;
  try {
    return new URL(serverUrl).origin;
  } catch {
    return null;
  }
}

/** The app id in a link, only for our own server's address or a myagent link. */
export function appIdFromLink(href: string, serverUrl: string | null): string | null {
  const raw = href.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'myagent:') {
      const match = /^\/my-app\/([^/]+)\/?$/.exec(url.pathname);
      if (match && UUID.test(match[1] ?? '')) return match[1] ?? null;
      return null;
    }
    const origin = ownOrigin(serverUrl);
    if (!origin || url.origin !== origin) return null;
    const match = /^\/my-apps\/open\/([^/]+)\/?$/.exec(url.pathname);
    if (match && UUID.test(match[1] ?? '')) return match[1] ?? null;
    return null;
  } catch {
    return null;
  }
}

/** Removes our app links from the answer text and lists the apps they point to. */
export function extractAnswerAppLinks(text: string, serverUrl: string | null): ExtractedAnswerLinks {
  const links: AnswerAppLink[] = [];
  let cleaned = text.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, label: string, href: string) => {
    const id = appIdFromLink(href, serverUrl);
    if (!id) return whole;
    links.push({ id, label: label.trim() });
    return '';
  });
  const origin = ownOrigin(serverUrl);
  const bare = new RegExp(
    `(?:myagent:\\/\\/\\/my-app\\/[0-9a-f-]{36}|${origin ? escapeRegExp(origin) : '(?!)'}\\/my-apps\\/open\\/[0-9a-f-]{36})(?:\\?[^\\s)]*)?`,
    'gi',
  );
  cleaned = cleaned.replace(bare, (whole) => {
    const id = appIdFromLink(whole, serverUrl);
    if (!id) return whole;
    links.push({ id, label: '' });
    return '';
  });
  const unique: AnswerAppLink[] = [];
  const seen = new Set<string>();
  for (const link of links) {
    if (seen.has(link.id)) continue;
    seen.add(link.id);
    unique.push(link);
  }
  cleaned = cleaned.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { cleanedText: cleaned, links: unique };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface WorkingTurn {
  botId?: string | null;
  createdAt: string;
  finishedAt?: string | null;
  status: string;
}

/** True when a chat other than this one was working at any time in [from, to]. */
export function otherChatWorkingBetween(input: {
  turns: WorkingTurn[];
  botId: string | null;
  from: string;
  to: string;
}): boolean {
  const from = Date.parse(input.from);
  const to = Date.parse(input.to);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
  const mine = input.botId ?? null;
  for (const turn of input.turns) {
    if ((turn.botId ?? null) === mine) continue;
    const created = Date.parse(turn.createdAt);
    if (!Number.isFinite(created) || created > to) continue;
    const finished = turn.finishedAt ? Date.parse(turn.finishedAt) : NaN;
    const open = turn.status === 'running' || turn.status === 'queued' || !Number.isFinite(finished);
    if (open || finished >= from) return true;
  }
  return false;
}

function changeFor(app: AppLike, ownerAt: number, answerAt: number): 'created' | 'updated' | null {
  const created = Date.parse(app.createdAt);
  const updated = Date.parse(app.updatedAt);
  if (Number.isFinite(created) && created >= ownerAt && created <= answerAt) return 'created';
  if (Number.isFinite(updated) && updated >= ownerAt && updated <= answerAt) return 'updated';
  return null;
}

function toCard(app: AppLike, change: 'created' | 'updated', linkLabel?: string): AppCard {
  return {
    appId: app.id,
    name: app.name,
    icon: app.icon || '📱',
    description: app.description || '',
    change,
    ...(linkLabel ? { linkLabel } : {}),
    deleted: false,
  };
}

/**
 * App cards for one assistant answer. Valid links in the answer win. Without a
 * link, an app counts when it was created or changed between the owner's
 * message and the end of the answer, and no other chat was working then.
 */
export function appCardsForAnswer(input: {
  text: string;
  answerAt: string;
  ownerAt: string | null;
  apps: AppLike[];
  otherChatWorking: boolean;
  serverUrl: string | null;
}): AppCard[] {
  const extracted = extractAnswerAppLinks(input.text, input.serverUrl);
  const byId = new Map(input.apps.map((app) => [app.id, app]));
  const answerAt = Date.parse(input.answerAt);
  const ownerAt = input.ownerAt ? Date.parse(input.ownerAt) : NaN;
  if (extracted.links.length > 0) {
    const cards: AppCard[] = [];
    for (const link of extracted.links) {
      const app = byId.get(link.id);
      if (!app) {
        cards.push({
          appId: link.id,
          name: link.label || 'App',
          icon: '📱',
          description: '',
          change: 'updated',
          ...(link.label ? { linkLabel: link.label } : {}),
          deleted: false,
        });
        continue;
      }
      let change: 'created' | 'updated';
      if (app.lastChange === 'created' || app.lastChange === 'updated') change = app.lastChange;
      else if (Number.isFinite(ownerAt) && changeFor(app, ownerAt, answerAt) === 'created') change = 'created';
      else if (app.createdAt && app.createdAt === app.updatedAt) change = 'created';
      else change = 'updated';
      cards.push(toCard(app, change, link.label));
    }
    return cards;
  }
  if (input.otherChatWorking) return [];
  if (!Number.isFinite(answerAt) || !Number.isFinite(ownerAt)) return [];
  const matched: Array<{ card: AppCard; at: number }> = [];
  const seen = new Set<string>();
  for (const app of input.apps) {
    if (seen.has(app.id)) continue;
    const change = changeFor(app, ownerAt, answerAt);
    if (!change) continue;
    seen.add(app.id);
    const at = change === 'created' ? Date.parse(app.createdAt) : Date.parse(app.updatedAt);
    matched.push({ card: toCard(app, change), at });
  }
  matched.sort((a, b) => a.at - b.at);
  return matched.map((entry) => entry.card);
}

export interface AnswerForCards {
  id: string;
  text: string;
  answerAt: string;
  ownerAt: string | null;
}

interface ChangeEvent {
  appId: string;
  kind: 'created' | 'updated';
  at: number;
  claimed: boolean;
}

function appChangeEvents(app: AppLike): ChangeEvent[] {
  const created = Date.parse(app.createdAt);
  const updated = Date.parse(app.updatedAt);
  const events: ChangeEvent[] = [];
  const add = (kind: 'created' | 'updated', at: number, other: number) => {
    if (!Number.isFinite(at)) return;
    if (kind === 'updated' && Number.isFinite(other) && at <= other) return;
    events.push({ appId: app.id, kind, at, claimed: false });
  };
  if (app.lastChange === 'created' && Number.isFinite(created)) {
    add('created', created, NaN);
    return events;
  }
  if (app.lastChange === 'updated' && Number.isFinite(updated)) {
    add('updated', updated, NaN);
    return events;
  }
  add('created', created, NaN);
  add('updated', updated, created);
  return events;
}

/**
 * App cards for every assistant answer of one chat. Each app's creation and
 * each update belongs to exactly one answer: explicit links claim first, then
 * the remaining changes go to the answer whose time window holds them.
 */
export function planAppCardsForAnswers(input: {
  answers: AnswerForCards[];
  apps: AppLike[];
  otherChatWorking: (answer: AnswerForCards) => boolean;
  serverUrl: string | null;
}): Map<string, AppCard[]> {
  const byId = new Map(input.apps.map((app) => [app.id, app]));
  const eventsById = new Map<string, ChangeEvent[]>();
  for (const app of input.apps) {
    eventsById.set(app.id, appChangeEvents(app));
  }
  const sorted = input.answers
    .map((answer, index) => ({ answer, index, at: Date.parse(answer.answerAt) }))
    .sort((a, b) => {
      if (Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at) return a.at - b.at;
      return a.index - b.index;
    })
    .map((entry) => entry.answer);
  const extractedById = new Map<string, ExtractedAnswerLinks>();
  for (const answer of sorted) {
    extractedById.set(answer.id, extractAnswerAppLinks(answer.text, input.serverUrl));
  }
  const result = new Map<string, AppCard[]>();
  const unclaimed = (appId: string) => (eventsById.get(appId) ?? []).filter((event) => !event.claimed);
  const inWindow = (event: ChangeEvent, ownerAt: number, answerAt: number) =>
    Number.isFinite(ownerAt) && Number.isFinite(answerAt) && event.at >= ownerAt && event.at <= answerAt;

  // Links first: an answer that names an app claims that app's matching change.
  for (const answer of sorted) {
    const extracted = extractedById.get(answer.id)!;
    if (extracted.links.length === 0) continue;
    const answerAt = Date.parse(answer.answerAt);
    const ownerAt = answer.ownerAt ? Date.parse(answer.ownerAt) : NaN;
    const cards: AppCard[] = [];
    for (const link of extracted.links) {
      const app = byId.get(link.id);
      if (!app) {
        cards.push({
          appId: link.id,
          name: link.label || 'App',
          icon: '📱',
          description: '',
          change: 'updated',
          ...(link.label ? { linkLabel: link.label } : {}),
          deleted: false,
        });
        continue;
      }
      const events = unclaimed(app.id);
      const allEvents = appChangeEvents(app);
      const latest = [...allEvents].sort((a, b) => b.at - a.at)[0];
      let chosen = events.find((event) => inWindow(event, ownerAt, answerAt));
      if (!chosen && app.lastChange) chosen = events.find((event) => event.kind === app.lastChange);
      if (!chosen && latest) chosen = events.find((event) => event.kind === latest.kind);
      if (!chosen) {
        // A stale creation must not show again after a later update was claimed.
        chosen = undefined;
      }
      if (!chosen) {
        if ((eventsById.get(app.id) ?? []).length === 0) {
          cards.push(toCard(app, app.lastChange ?? 'updated', link.label));
        }
        continue;
      }
      chosen.claimed = true;
      cards.push(toCard(app, chosen.kind, link.label));
    }
    result.set(answer.id, cards);
  }

  // Time next: only answers without links, and only unclaimed changes in their window.
  for (const answer of sorted) {
    if (result.has(answer.id)) continue;
    const matched: Array<{ card: AppCard; at: number }> = [];
    const answerAt = Date.parse(answer.answerAt);
    const ownerAt = answer.ownerAt ? Date.parse(answer.ownerAt) : NaN;
    if (input.otherChatWorking(answer) || !Number.isFinite(answerAt) || !Number.isFinite(ownerAt)) {
      result.set(answer.id, []);
      continue;
    }
    for (const app of input.apps) {
      const due = unclaimed(app.id).filter((event) => inWindow(event, ownerAt, answerAt));
      if (due.length === 0) continue;
      for (const event of due) event.claimed = true;
      const kind: 'created' | 'updated' = due.some((event) => event.kind === 'created') ? 'created' : 'updated';
      const chosen = due.find((event) => event.kind === kind)!;
      matched.push({ card: toCard(app, kind), at: chosen.at });
    }
    matched.sort((a, b) => a.at - b.at);
    result.set(answer.id, matched.map((entry) => entry.card));
  }

  for (const answer of input.answers) {
    if (!result.has(answer.id)) result.set(answer.id, []);
  }
  return result;
}
