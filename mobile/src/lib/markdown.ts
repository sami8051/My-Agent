// Small Markdown parser for agent replies: paragraphs, headings, fenced code,
// lists, tables, quotes, inline code, bold, italic and links.
// Pure TypeScript, no React Native imports.

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'image'; text: string; href: string };

export type TableAlign = 'left' | 'center' | 'right' | null;

export type Block =
  | { type: 'paragraph'; lines: Inline[][] }
  | { type: 'heading'; level: 1 | 2 | 3; inlines: Inline[] }
  | { type: 'code'; language: string | null; code: string }
  | { type: 'list'; ordered: boolean; items: Inline[][] }
  | { type: 'table'; header: string[]; aligns: TableAlign[]; rows: string[][] }
  | { type: 'quote'; inlines: Inline[] }
  | { type: 'hr' };

export function isSafeLink(href: string): boolean {
  try {
    const url = new URL(href);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !!url.hostname;
  } catch {
    return false;
  }
}

const INLINE_PATTERN =
  /(`+)([^`]*?)\1|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*([^*\n]+?)\*|_([^_\n]+?)_|(!?)\[([^\]\n]+)\]\((?:<([^<>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'")\]])/;

export function parseInline(source: string): Inline[] {
  const result: Inline[] = [];
  let rest = source;
  while (rest.length) {
    const match = INLINE_PATTERN.exec(rest);
    if (!match || match.index === undefined) {
      result.push({ type: 'text', text: rest });
      break;
    }
    if (match.index > 0) {
      result.push({ type: 'text', text: rest.slice(0, match.index) });
    }
    const [
      whole,
      ,
      code,
      boldStar,
      boldUnderscore,
      italicStar,
      italicUnderscore,
      imageBang,
      linkText,
      angleHref,
      plainHref,
      bareUrl,
    ] = match;
    const linkHref = angleHref ?? plainHref;
    if (code !== undefined) {
      result.push({ type: 'code', text: code });
    } else if (boldStar !== undefined || boldUnderscore !== undefined) {
      const text = boldStar ?? boldUnderscore ?? '';
      result.push(...parseInline(text).map((part): Inline => (part.type === 'text' ? { type: 'bold', text: part.text } : part)));
    } else if (italicStar !== undefined || italicUnderscore !== undefined) {
      const text = italicStar ?? italicUnderscore ?? '';
      result.push(...parseInline(text).map((part): Inline => (part.type === 'text' ? { type: 'italic', text: part.text } : part)));
    } else if (linkText !== undefined && linkHref !== undefined) {
      if (imageBang) {
        const ownServerPath = linkHref.startsWith('/') && !linkHref.startsWith('//');
        if (isSafeLink(linkHref) || ownServerPath) {
          result.push({ type: 'image', text: linkText, href: linkHref });
        } else {
          result.push({ type: 'text', text: linkText });
        }
      } else if (isSafeLink(linkHref)) {
        result.push({ type: 'link', text: linkText, href: linkHref });
      } else {
        result.push({ type: 'text', text: linkText });
      }
    } else if (bareUrl) {
      result.push({ type: 'link', text: bareUrl, href: bareUrl });
    }
    rest = rest.slice(match.index + whole.length);
  }
  return result.map((token) => (token.type === 'link' && !isSafeLink(token.href) ? { type: 'text', text: token.text } : token));
}

const FENCE_START = /^[ \t]*(```+|~~~+)[ \t]*([^\s`]*)?.*$/;
const HEADING = /^[ \t]{0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const HR = /^[ \t]{0,3}(?:([-*_])[ \t]*){3,}$/;
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const QUOTE = /^[ \t]{0,3}>[ \t]?(.*)$/;
const TABLE_SEPARATOR = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (char === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (char === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function tableAligns(separator: string): TableAlign[] {
  return splitTableRow(separator).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE_START.exec(line);
    if (fence) {
      const marker = fence[1] ?? '```';
      const fenceChar = marker[0] ?? '`';
      const language = fence[2] || null;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const current = lines[i] ?? '';
        const trimmed = current.trim();
        if (trimmed.startsWith(fenceChar.repeat(3)) && new RegExp(`^\\${fenceChar === '`' ? '`' : '~'}{3,}$`).test(trimmed)) {
          i++;
          break;
        }
        codeLines.push(current);
        i++;
      }
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(3, (heading[1] ?? '#').length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, inlines: parseInline(heading[2] ?? '') });
      i++;
      continue;
    }
    if (HR.test(line) && !line.includes('|')) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }
    // Table: current line has a pipe and the next line is a separator.
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1] ?? '')) {
      const header = splitTableRow(line);
      const aligns = tableAligns(lines[i + 1] ?? '');
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        const cells = splitTableRow(lines[i] ?? '');
        rows.push(cells);
        i++;
      }
      blocks.push({ type: 'table', header, aligns, rows });
      continue;
    }
    const listMatch = LIST_ITEM.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2] ?? '');
      const items: Inline[][] = [];
      while (i < lines.length) {
        const itemMatch = LIST_ITEM.exec(lines[i] ?? '');
        if (!itemMatch) {
          // Continuation line of the last item.
          const current = lines[i] ?? '';
          if (current.trim() && /^[ \t]+/.test(current) && items.length) {
            const last = items[items.length - 1] ?? [];
            last.push(...parseInline(` ${current.trim()}`));
            items[items.length - 1] = last;
            i++;
            continue;
          }
          break;
        }
        if (/\d/.test(itemMatch[2] ?? '') !== ordered) break;
        items.push(parseInline(itemMatch[3] ?? ''));
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const current = QUOTE.exec(lines[i] ?? '');
        if (!current) break;
        quoteLines.push(current[1] ?? '');
        i++;
      }
      blocks.push({ type: 'quote', inlines: parseInline(quoteLines.join(' ')) });
      continue;
    }
    // Paragraph: collect until blank line or the start of another block.
    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? '';
      if (!current.trim()) break;
      if (paragraphLines.length && (FENCE_START.test(current) || HEADING.test(current) || LIST_ITEM.test(current) || QUOTE.test(current))) {
        break;
      }
      paragraphLines.push(current);
      i++;
    }
    blocks.push({ type: 'paragraph', lines: paragraphLines.map((entry) => parseInline(entry)) });
  }
  return blocks;
}

/** Plain text version of inline tokens, for accessibility labels. */
export function inlineText(inlines: Inline[]): string {
  return inlines.map((token) => token.text).join('');
}

/** Reads a task list item like "[ ] Call Sam" or "[x] Sent". Others return null. */
export function taskItem(inlines: Inline[]): { checked: boolean; inlines: Inline[] } | null {
  const first = inlines[0];
  if (!first || first.type !== 'text') return null;
  const match = /^\[([ xX])\]\s+/.exec(first.text);
  if (!match) return null;
  const rest = first.text.slice(match[0].length);
  const remaining: Inline[] = [];
  if (rest) remaining.push({ type: 'text', text: rest });
  remaining.push(...inlines.slice(1));
  return { checked: match[1]!.toLowerCase() === 'x', inlines: remaining };
}

/** Plain text of a whole Markdown message for TalkBack, with the alt text of pictures. */
export function markdownPlainText(source: string): string {
  const lines: string[] = [];
  for (const block of parseMarkdown(source)) {
    switch (block.type) {
      case 'paragraph':
        lines.push(block.lines.map((line) => inlineText(line)).join(' '));
        break;
      case 'heading':
      case 'quote':
        lines.push(inlineText(block.inlines));
        break;
      case 'code':
        lines.push(block.code);
        break;
      case 'list':
        lines.push(block.items.map((item) => inlineText(item)).join(' '));
        break;
      case 'table':
        lines.push([block.header.join(' '), ...block.rows.map((row) => row.join(' '))].join(' '));
        break;
      case 'hr':
        break;
    }
  }
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}
