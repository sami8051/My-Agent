// Search in all chats: terms, highlighted parts, short snippets and merging.
// Uses GET /api/messages/search?q=&botId= (../nod/src/server/app.ts).

import type { Bot, Message } from '../api/types.ts';

export const SEARCH_PLACEHOLDER = 'Search all chats';
export const SEARCH_EMPTY_TEXT = 'No messages match your search.';
export const SEARCH_MAIN_CHAT_NAME = 'My Agent';

export interface HighlightPart {
  text: string;
  match?: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Query words without OR/AND/NOT, unique, in a stable order. */
export function searchTerms(query: string): string[] {
  const seen = new Map<string, string>();
  for (const raw of query.split(/\s+/)) {
    const word = raw.replace(/^["'(\[]+|["')\]]+$/g, '').trim();
    if (!word) continue;
    const upper = word.toUpperCase();
    if (upper === 'OR' || upper === 'AND' || upper === 'NOT') continue;
    const key = word.toLowerCase();
    if (!seen.has(key)) seen.set(key, word);
  }
  return [...seen.values()].sort();
}

/** Split text into plain and matching parts for a highlighted result. */
export function splitHighlight(text: string, terms: string[]): HighlightPart[] {
  if (!text) return [];
  const list = terms.filter(Boolean).slice().sort((a, b) => b.length - a.length);
  if (!list.length) return [{ text }];
  const pattern = new RegExp(list.map(escapeRegExp).join('|'), 'gi');
  const parts: HighlightPart[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ text: text.slice(last, index) });
    if (match[0]) parts.push({ text: match[0], match: true });
    last = index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  if (!parts.length) parts.push({ text });
  return parts;
}

/** Split a search result snippet into plain and marked matching parts (TASK-17C A9). */
export function highlightSnippet(snippet: string, query: string): HighlightPart[] {
  return splitHighlight(snippet, searchTerms(query));
}

const SNIPPET_MAX = 210;

/** A short line around the first match, with ellipses where text was cut. */
export function makeSnippet(text: string, query: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const terms = searchTerms(query);
  let index = -1;
  for (const term of terms) {
    const found = clean.toLowerCase().indexOf(term.toLowerCase());
    if (found !== -1 && (index === -1 || found < index)) index = found;
  }
  if (index === -1) {
    return clean.length > SNIPPET_MAX ? `${clean.slice(0, SNIPPET_MAX).trimEnd()}…` : clean;
  }
  let start = Math.max(0, index - 70);
  let end = Math.min(clean.length, start + SNIPPET_MAX);
  if (end - start < SNIPPET_MAX) start = Math.max(0, end - SNIPPET_MAX);
  if (end - index > SNIPPET_MAX) end = index + SNIPPET_MAX;
  let snippet = clean.slice(start, end).trim();
  if (start > 0) snippet = `…${snippet}`;
  if (end < clean.length) snippet = `${snippet}…`;
  return snippet;
}

export interface SearchHit {
  chatId: string | null;
  chatName: string;
  message: Message;
  snippet: string;
}

export type SearchCall = (
  query: string,
  botId?: string,
) => Promise<Array<Message & { snippet?: string }>>;

/** Runs the search in the main chat and every chat, newest hit first. */
export async function searchEverywhere(
  search: SearchCall,
  query: string,
  bots: Bot[],
): Promise<SearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const hits: SearchHit[] = [];
  const collect = (list: Array<Message & { snippet?: string }>, chatId: string | null, chatName: string) => {
    for (const message of list) {
      if (!message || typeof message.id !== 'string') continue;
      hits.push({
        chatId,
        chatName,
        message,
        snippet: message.snippet || makeSnippet(message.text ?? '', trimmed),
      });
    }
  };
  collect(await search(trimmed, undefined), null, SEARCH_MAIN_CHAT_NAME);
  for (const bot of bots) {
    collect(await search(trimmed, bot.id), bot.id, bot.name);
  }
  return hits.sort((a, b) => {
    const timeA = Date.parse(a.message.createdAt) || 0;
    const timeB = Date.parse(b.message.createdAt) || 0;
    if (timeB !== timeA) return timeB - timeA;
    return a.message.id < b.message.id ? 1 : a.message.id > b.message.id ? -1 : 0;
  });
}
