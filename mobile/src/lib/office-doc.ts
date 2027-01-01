// Pure TypeScript parsers for Office and RTF documents (TASK-DOCS-VIEWER 2B).
// No React Native imports: every parser is linear-time and testable in Node.
// All XML entities are decoded and control characters are stripped.

export type DocRun = { text: string; bold?: boolean; italic?: boolean; underline?: boolean };

export type DocBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'paragraph'; runs: DocRun[] }
  | { kind: 'listItem'; ordered: boolean; level: number; runs: DocRun[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'pageBreak' };

export interface ParsedDocument {
  blocks: DocBlock[];
  truncated: boolean;
  wordCount: number;
}

export interface ParsedSheet {
  name: string;
  rows: string[][];
  rowCount: number;
  colCount: number;
  truncated: boolean;
}

export interface ParsedWorkbook {
  sheets: ParsedSheet[];
}

export type SlideItem =
  | { kind: 'bullet'; text: string; level?: number }
  | { kind: 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] };

export interface ParsedSlide {
  number: number;
  title: string;
  items: SlideItem[];
  notes?: string;
}

export interface ParsedPresentation {
  slides: ParsedSlide[];
}

export const MAX_DOC_BLOCKS = 1500;
export const MAX_SHEET_ROWS = 500;
export const MAX_SHEET_COLS = 50;

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const PRESERVE_TEXT_PARENTS = new Set(['w:t', 'a:t', 't', 'v', 'text:p', 'text:h', 'text:span']);

export function stripControlChars(text: string): string {
  return text.replace(CONTROL_CHARS, '');
}

/** Full XML entity decoding: named, decimal numeric and hex numeric. */
export function decodeXmlEntities(input: string): string {
  if (!input) return '';
  let out = '';
  let index = 0;
  while (index < input.length) {
    const amp = input.indexOf('&', index);
    if (amp === -1) {
      out += stripControlChars(input.slice(index));
      break;
    }
    if (amp > index) out += stripControlChars(input.slice(index, amp));
    const semi = input.indexOf(';', amp + 1);
    if (semi === -1 || semi - amp > 16) {
      out += '&';
      index = amp + 1;
      continue;
    }
    const body = input.slice(amp + 1, semi);
    let decoded: string | null = null;
    if (body === 'amp') decoded = '&';
    else if (body === 'lt') decoded = '<';
    else if (body === 'gt') decoded = '>';
    else if (body === 'quot') decoded = '"';
    else if (body === 'apos') decoded = "'";
    else if (body.startsWith('#x') || body.startsWith('#X')) {
      const hex = body.slice(2);
      if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
        const code = Number.parseInt(hex, 16);
        if (code > 0 && code <= 0x10ffff) decoded = String.fromCodePoint(code);
      }
    } else if (body.startsWith('#')) {
      const dec = body.slice(1);
      if (/^[0-9]{1,7}$/.test(dec)) {
        const code = Number.parseInt(dec, 10);
        if (code > 0 && code <= 0x10ffff) decoded = String.fromCodePoint(code);
      }
    }
    if (decoded === null) {
      out += `&${body};`;
    } else {
      out += stripControlChars(decoded);
    }
    index = semi + 1;
  }
  return out.replace(CONTROL_CHARS, '');
}

interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlElement | string>;
}

function findTagEnd(xml: string, from: number): number {
  let quote = '';
  for (let index = from; index < xml.length; index += 1) {
    const char = xml[index]!;
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return index;
    }
  }
  return -1;
}

const ATTRIBUTE_PATTERN = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (!raw) return attrs;
  ATTRIBUTE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTRIBUTE_PATTERN.exec(raw)) !== null) {
    const name = match[1] ?? '';
    if (!name) continue;
    const value = match[2] !== undefined ? match[2] : match[3] ?? '';
    attrs[name] = decodeXmlEntities(value);
  }
  return attrs;
}

function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: '#root', attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  const length = xml.length;
  let index = 0;
  const appendText = (text: string) => {
    if (!text) return;
    const parent = stack[stack.length - 1]!;
    if (!text.trim() && parent.name !== '#root' && !PRESERVE_TEXT_PARENTS.has(parent.name)) return;
    const decoded = decodeXmlEntities(text);
    if (decoded) parent.children.push(decoded);
  };
  while (index < length) {
    const lt = xml.indexOf('<', index);
    if (lt === -1) {
      appendText(xml.slice(index));
      break;
    }
    if (lt > index) appendText(xml.slice(index, lt));
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) break;
      index = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) break;
      const parent = stack[stack.length - 1]!;
      const text = stripControlChars(xml.slice(lt + 9, end));
      if (text) parent.children.push(text);
      index = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) break;
      index = end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = findTagEnd(xml, lt + 2);
      if (end === -1) break;
      index = end + 1;
      continue;
    }
    const gt = findTagEnd(xml, lt + 1);
    if (gt === -1) break;
    const raw = xml.slice(lt + 1, gt);
    index = gt + 1;
    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      let at = stack.length - 1;
      while (at > 0 && stack[at]!.name !== name) at -= 1;
      if (at > 0) stack.length = at;
      continue;
    }
    const selfClosing = raw.endsWith('/');
    const content = selfClosing ? raw.slice(0, -1) : raw;
    let nameEnd = 0;
    while (nameEnd < content.length && !/[\s/>]/.test(content[nameEnd]!)) nameEnd += 1;
    const name = content.slice(0, nameEnd);
    if (!name) continue;
    const element: XmlElement = {
      name,
      attrs: parseAttributes(content.slice(nameEnd)),
      children: [],
    };
    stack[stack.length - 1]!.children.push(element);
    if (!selfClosing) stack.push(element);
  }
  return root;
}

function isElement(value: XmlElement | string): value is XmlElement {
  return typeof value !== 'string';
}

function childElements(node: XmlElement, name?: string): XmlElement[] {
  const result: XmlElement[] = [];
  for (const child of node.children) {
    if (!isElement(child)) continue;
    if (name === undefined || child.name === name) result.push(child);
  }
  return result;
}

function firstChild(node: XmlElement, name: string): XmlElement | null {
  for (const child of node.children) {
    if (isElement(child) && child.name === name) return child;
  }
  return null;
}

function descendants(node: XmlElement, name: string): XmlElement[] {
  const found: XmlElement[] = [];
  const stack: XmlElement[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (let index = current.children.length - 1; index >= 0; index -= 1) {
      const child = current.children[index]!;
      if (!isElement(child)) continue;
      if (child.name === name) found.push(child);
      stack.push(child);
    }
  }
  return found.reverse();
}

function firstDescendant(node: XmlElement, name: string): XmlElement | null {
  const found = descendants(node, name);
  return found.length ? found[0]! : null;
}

function nodeText(node: XmlElement): string {
  const parts: string[] = [];
  const stack: Array<XmlElement | string> = [node];
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (typeof item === 'string') {
      parts.push(item);
      continue;
    }
    for (let index = item.children.length - 1; index >= 0; index -= 1) {
      stack.push(item.children[index]!);
    }
  }
  return parts.join('');
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function entryByLowerName(entries: Record<string, string>, wanted: string): string | undefined {
  const target = wanted.toLowerCase();
  for (const [key, value] of Object.entries(entries)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function pushRun(runs: DocRun[], text: string, bold: boolean, italic: boolean, underline: boolean): void {
  if (!text) return;
  const last = runs[runs.length - 1];
  if (last && Boolean(last.bold) === bold && Boolean(last.italic) === italic && Boolean(last.underline) === underline) {
    last.text += text;
    return;
  }
  const run: DocRun = { text };
  if (bold) run.bold = true;
  if (italic) run.italic = true;
  if (underline) run.underline = true;
  runs.push(run);
}

function trimRuns(runs: DocRun[]): DocRun[] {
  const result: DocRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const copy: DocRun = { ...run };
    result.push(copy);
  }
  while (result.length > 0 && result[0]!.text.trim() === '') result.shift();
  while (result.length > 0 && result[result.length - 1]!.text.trim() === '') result.pop();
  if (result.length === 0) return [];
  const first = result[0]!;
  first.text = first.text.replace(/^\s+/, '');
  const last = result[result.length - 1]!;
  last.text = last.text.replace(/\s+$/, '');
  return result.filter((run) => run.text.length > 0);
}

function runsText(runs: DocRun[]): string {
  let out = '';
  for (const run of runs) out += run.text;
  return out;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const matches = trimmed.match(/\S+/g);
  return matches ? matches.length : 0;
}

function docWordCount(blocks: DocBlock[]): number {
  let words = 0;
  for (const block of blocks) {
    if (block.kind === 'heading') words += countWords(block.text);
    else if (block.kind === 'paragraph' || block.kind === 'listItem') words += countWords(runsText(block.runs));
    else if (block.kind === 'table') {
      for (const row of block.rows) for (const cell of row) words += countWords(cell);
    }
  }
  return words;
}

function docxHeadingLevel(style: string | undefined): 1 | 2 | 3 | 4 | null {
  const clean = (style ?? '').toLowerCase().replace(/[\s_-]/g, '');
  if (clean === 'title') return 1;
  if (clean === 'subtitle') return 2;
  const match = /^heading([1-4])$/.exec(clean);
  if (match) return Number(match[1]) as 1 | 2 | 3 | 4;
  return null;
}

function hasToggleProperty(parent: XmlElement, name: string): boolean {
  const property = firstChild(parent, name);
  if (!property) return false;
  const value = (property.attrs['w:val'] ?? '').toLowerCase();
  return value !== '0' && value !== 'false' && value !== 'none' && value !== 'off';
}

function docxRunFormat(run: XmlElement): { bold: boolean; italic: boolean; underline: boolean } {
  const props = firstChild(run, 'w:rPr');
  if (!props) return { bold: false, italic: false, underline: false };
  return {
    bold: hasToggleProperty(props, 'w:b'),
    italic: hasToggleProperty(props, 'w:i'),
    underline: hasToggleProperty(props, 'w:u'),
  };
}

interface NumberingInfo {
  orderedByNumId: Map<string, Map<string, boolean>>;
}

function defaultOrdered(numId: string | undefined): boolean {
  void numId;
  return false;
}

function parseDocxNumbering(xml: string | undefined): NumberingInfo {
  const orderedByNumId = new Map<string, Map<string, boolean>>();
  if (!xml) return { orderedByNumId };
  const root = parseXml(xml);
  const abstractLevels = new Map<string, Map<string, boolean>>();
  for (const abstract of descendants(root, 'w:abstractNum')) {
    const id = abstract.attrs['w:abstractNumId'] ?? '';
    const levels = new Map<string, boolean>();
    let index = 0;
    for (const level of childElements(abstract, 'w:lvl')) {
      const levelId = level.attrs['w:ilvl'] ?? String(index);
      index += 1;
      const format = firstChild(level, 'w:numFmt')?.attrs['w:val']?.toLowerCase() ?? '';
      levels.set(levelId, format !== '' && format !== 'bullet' && format !== 'none');
    }
    abstractLevels.set(id, levels);
  }
  for (const num of descendants(root, 'w:num')) {
    const numId = num.attrs['w:numId'] ?? '';
    const abstractId = firstChild(num, 'w:abstractNumId')?.attrs['w:val'] ?? '';
    const levels = abstractLevels.get(abstractId);
    if (numId && levels) orderedByNumId.set(numId, new Map(levels));
  }
  return { orderedByNumId };
}

function docxNumberingOrdered(info: NumberingInfo, numId: string | undefined, level: string | undefined): boolean {
  if (!numId) return false;
  const levels = info.orderedByNumId.get(numId);
  if (!levels) return defaultOrdered(numId);
  if (level !== undefined && levels.has(level)) return levels.get(level) ?? false;
  const first = levels.values().next();
  return first.done ? false : Boolean(first.value);
}

interface DocxParagraphRun {
  kind: 'run';
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

type DocxParagraphEvent = DocxParagraphRun | { kind: 'pageBreak' };

function collectDocxRuns(node: XmlElement, events: DocxParagraphEvent[]): void {
  for (const child of node.children) {
    if (!isElement(child)) continue;
    const name = child.name;
    if (name.endsWith('Pr') || name === 'w:del' || name === 'w:instrText' || name === 'w:delText') continue;
    if (name === 'w:r') {
      const format = docxRunFormat(child);
      for (const piece of child.children) {
        if (!isElement(piece)) continue;
        if (piece.name === 'w:t') {
          const text = nodeText(piece);
          if (text) events.push({ kind: 'run', text, ...format });
        } else if (piece.name === 'w:tab') {
          events.push({ kind: 'run', text: '\t', ...format });
        } else if (piece.name === 'w:br') {
          if (piece.attrs['w:type'] === 'page') events.push({ kind: 'pageBreak' });
          else events.push({ kind: 'run', text: '\n', ...format });
        } else if (piece.name === 'w:cr') {
          events.push({ kind: 'run', text: '\n', ...format });
        } else if (piece.name === 'w:noBreakHyphen') {
          events.push({ kind: 'run', text: '-', ...format });
        } else if (piece.name === 'w:softHyphen') {
          // Soft hyphens are invisible.
        }
      }
      continue;
    }
    if (name === 'w:hyperlink' || name === 'w:smartTag' || name === 'w:ins' || name === 'w:fldSimple' || name === 'w:sdt' || name === 'w:sdtContent') {
      collectDocxRuns(child, events);
    }
  }
}

function docxParagraphBlocks(
  paragraph: XmlElement,
  numInfo: NumberingInfo,
  blocks: DocBlock[],
  state: { truncated: boolean },
): void {
  const props = firstChild(paragraph, 'w:pPr');
  const styleId = props ? firstChild(props, 'w:pStyle')?.attrs['w:val'] : undefined;
  const headingLevel = docxHeadingLevel(styleId);
  const numProps = props ? firstChild(props, 'w:numPr') : null;
  const numId = numProps ? firstChild(numProps, 'w:numId')?.attrs['w:val'] : undefined;
  const levelText = numProps ? firstChild(numProps, 'w:ilvl')?.attrs['w:val'] : undefined;
  const level = levelText !== undefined && /^\d+$/.test(levelText) ? Number(levelText) : 0;
  const ordered = docxNumberingOrdered(numInfo, numId, levelText);
  const events: DocxParagraphEvent[] = [];
  collectDocxRuns(paragraph, events);
  let current: DocRun[] = [];
  const flush = () => {
    const runs = trimRuns(current);
    current = [];
    if (runs.length === 0) return;
    if (blocks.length >= MAX_DOC_BLOCKS) {
      state.truncated = true;
      return;
    }
    if (numProps) {
      blocks.push({ kind: 'listItem', ordered, level, runs });
    } else if (headingLevel) {
      const text = collapseWhitespace(runsText(runs));
      if (text) blocks.push({ kind: 'heading', level: headingLevel, text });
    } else {
      blocks.push({ kind: 'paragraph', runs });
    }
  };
  for (const event of events) {
    if (event.kind === 'pageBreak') {
      flush();
      if (blocks.length >= MAX_DOC_BLOCKS) {
        state.truncated = true;
      } else {
        blocks.push({ kind: 'pageBreak' });
      }
      continue;
    }
    pushRun(current, event.text, event.bold, event.italic, event.underline);
  }
  flush();
}

function docxCellText(cell: XmlElement): string {
  const lines: string[] = [];
  for (const paragraph of childElements(cell, 'w:p')) {
    const events: DocxParagraphEvent[] = [];
    collectDocxRuns(paragraph, events);
    let text = '';
    for (const event of events) {
      if (event.kind === 'run') text += event.text;
      else text += '\n';
    }
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean) lines.push(clean);
  }
  return lines.join('\n');
}

function docxTableBlock(table: XmlElement): DocBlock | null {
  const rows: string[][] = [];
  for (const row of childElements(table, 'w:tr')) {
    const cells: string[] = [];
    for (const cell of childElements(row, 'w:tc')) cells.push(docxCellText(cell));
    if (cells.length > 0) rows.push(cells);
  }
  return rows.length > 0 ? { kind: 'table', rows } : null;
}

function walkDocxBody(body: XmlElement, numInfo: NumberingInfo, blocks: DocBlock[], state: { truncated: boolean }): void {
  for (const child of childElements(body)) {
    if (child.name === 'w:p') {
      docxParagraphBlocks(child, numInfo, blocks, state);
    } else if (child.name === 'w:tbl') {
      const table = docxTableBlock(child);
      if (table) {
        if (blocks.length >= MAX_DOC_BLOCKS) state.truncated = true;
        else blocks.push(table);
      }
    } else if (child.name === 'w:sdt') {
      const content = firstChild(child, 'w:sdtContent') ?? child;
      walkDocxBody(content, numInfo, blocks, state);
    } else if (child.name === 'w:ins' || child.name === 'w:customXml') {
      walkDocxBody(child, numInfo, blocks, state);
    }
  }
}

export function parseDocxEntries(entries: Record<string, string>): ParsedDocument {
  const blocks: DocBlock[] = [];
  const state = { truncated: false };
  const documentXml = entryByLowerName(entries, 'word/document.xml');
  if (!documentXml) return { blocks: [], truncated: false, wordCount: 0 };
  const numberingXml = entryByLowerName(entries, 'word/numbering.xml');
  const numInfo = parseDocxNumbering(numberingXml);
  const root = parseXml(documentXml);
  const body = firstDescendant(root, 'w:body') ?? root;
  walkDocxBody(body, numInfo, blocks, state);
  const capped = blocks.slice(0, MAX_DOC_BLOCKS);
  return { blocks: capped, truncated: state.truncated || blocks.length > MAX_DOC_BLOCKS, wordCount: docWordCount(capped) };
}

// ---------------------------------------------------------------------------
// OpenDocument text (.odt)
// ---------------------------------------------------------------------------

interface OdtStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

function parseOdtStyles(root: XmlElement): Map<string, OdtStyle> {
  const styles = new Map<string, OdtStyle>();
  for (const style of descendants(root, 'style:style')) {
    const name = style.attrs['style:name'];
    if (!name) continue;
    const props = firstChild(style, 'style:text-properties');
    if (!props) continue;
    const weight = (props.attrs['fo:font-weight'] ?? '').toLowerCase();
    const styleValue = (props.attrs['fo:font-style'] ?? '').toLowerCase();
    const underlineStyle = (props.attrs['style:text-underline-style'] ?? '').toLowerCase();
    styles.set(name, {
      bold: weight === 'bold' || weight === 'bolder' || (weight !== '' && Number(weight) >= 600),
      italic: styleValue === 'italic' || styleValue === 'oblique',
      underline: underlineStyle !== '' && underlineStyle !== 'none',
    });
  }
  return styles;
}

function odtParagraphRuns(node: XmlElement, styles: Map<string, OdtStyle>, runs: DocRun[], format: OdtStyle): void {
  for (const child of node.children) {
    if (typeof child === 'string') {
      pushRun(runs, child, format.bold, format.italic, format.underline);
      continue;
    }
    const name = child.name;
    if (name === 'text:span') {
      const styleName = child.attrs['text:style-name'];
      const own = styleName ? styles.get(styleName) : undefined;
      const next: OdtStyle = {
        bold: format.bold || Boolean(own?.bold),
        italic: format.italic || Boolean(own?.italic),
        underline: format.underline || Boolean(own?.underline),
      };
      odtParagraphRuns(child, styles, runs, next);
    } else if (name === 'text:s') {
      const countRaw = child.attrs['text:c'] ?? '1';
      const count = /^\d+$/.test(countRaw) ? Math.min(200, Math.max(1, Number(countRaw))) : 1;
      pushRun(runs, ' '.repeat(count), format.bold, format.italic, format.underline);
    } else if (name === 'text:tab') {
      pushRun(runs, '\t', format.bold, format.italic, format.underline);
    } else if (name === 'text:line-break') {
      pushRun(runs, '\n', format.bold, format.italic, format.underline);
    } else if (
      name === 'text:a' ||
      name === 'text:bookmark' ||
      name === 'text:bookmark-start' ||
      name === 'text:bookmark-end' ||
      name === 'text:span' ||
      name === 'text:ruby'
    ) {
      odtParagraphRuns(child, styles, runs, format);
    } else if (name === 'office:annotation' || name === 'text:note') {
      // Comments and footnotes stay out of the main text.
    } else {
      odtParagraphRuns(child, styles, runs, format);
    }
  }
}

function odtParagraphRunsOf(paragraph: XmlElement, styles: Map<string, OdtStyle>): DocRun[] {
  const runs: DocRun[] = [];
  odtParagraphRuns(paragraph, styles, runs, { bold: false, italic: false, underline: false });
  return trimRuns(runs);
}

function odtListOrdered(list: XmlElement): boolean {
  const style = (list.attrs['text:style-name'] ?? '').toLowerCase();
  return /number|ordered|decimal|roman|alpha/.test(style);
}

function walkOdtList(
  list: XmlElement,
  styles: Map<string, OdtStyle>,
  blocks: DocBlock[],
  state: { truncated: boolean },
  level: number,
): void {
  const ordered = odtListOrdered(list);
  for (const item of childElements(list, 'text:list-item')) {
    for (const child of childElements(item)) {
      if (child.name === 'text:p' || child.name === 'text:h') {
        const runs = odtParagraphRunsOf(child, styles);
        if (runs.length === 0) continue;
        if (blocks.length >= MAX_DOC_BLOCKS) {
          state.truncated = true;
          continue;
        }
        blocks.push({ kind: 'listItem', ordered, level, runs });
      } else if (child.name === 'text:list') {
        walkOdtList(child, styles, blocks, state, level + 1);
      }
    }
  }
}

function parseOdtTable(table: XmlElement): string[][] {
  const rows: string[][] = [];
  const collectRows = (node: XmlElement) => {
    for (const child of childElements(node)) {
      if (child.name === 'table:table-row') {
        const cells: string[] = [];
        const visitCells = (rowNode: XmlElement) => {
          for (const cell of childElements(rowNode)) {
            if (cell.name === 'table:table-cell' || cell.name === 'table:covered-table-cell') {
              const repeatRaw = cell.attrs['table:number-columns-repeated'] ?? '1';
              const repeat = /^\d+$/.test(repeatRaw) ? Math.min(200, Math.max(1, Number(repeatRaw))) : 1;
              const paragraphs = childElements(cell, 'text:p');
              const text = paragraphs.length
                ? paragraphs.map((p) => collapseWhitespace(nodeText(p))).filter(Boolean).join('\n')
                : collapseWhitespace(nodeText(cell));
              for (let index = 0; index < repeat; index += 1) cells.push(text);
            }
          }
        };
        visitCells(child);
        if (cells.length > 0) rows.push(cells);
      } else if (child.name === 'table:table-header-rows' || child.name === 'table:table-rows' || child.name === 'table:table-row-group') {
        collectRows(child);
      }
    }
  };
  collectRows(table);
  return rows;
}

function walkOdtText(node: XmlElement, styles: Map<string, OdtStyle>, blocks: DocBlock[], state: { truncated: boolean }): void {
  for (const child of childElements(node)) {
    const name = child.name;
    if (name === 'text:h') {
      const text = collapseWhitespace(runsText(odtParagraphRunsOf(child, styles)));
      if (!text) continue;
      if (blocks.length >= MAX_DOC_BLOCKS) {
        state.truncated = true;
        continue;
      }
      const rawLevel = child.attrs['text:outline-level'] ?? '1';
      const parsed = /^\d+$/.test(rawLevel) ? Number(rawLevel) : 1;
      const level = Math.min(4, Math.max(1, parsed)) as 1 | 2 | 3 | 4;
      blocks.push({ kind: 'heading', level, text });
    } else if (name === 'text:p') {
      const runs = odtParagraphRunsOf(child, styles);
      if (runs.length === 0) continue;
      if (blocks.length >= MAX_DOC_BLOCKS) {
        state.truncated = true;
        continue;
      }
      blocks.push({ kind: 'paragraph', runs });
    } else if (name === 'text:list') {
      walkOdtList(child, styles, blocks, state, 0);
    } else if (name === 'table:table') {
      const rows = parseOdtTable(child);
      if (rows.length === 0) continue;
      if (blocks.length >= MAX_DOC_BLOCKS) {
        state.truncated = true;
        continue;
      }
      blocks.push({ kind: 'table', rows });
    } else if (name === 'text:section' || name === 'text:soft-page-break') {
      if (name === 'text:section') {
        walkOdtText(child, styles, blocks, state);
      } else if (blocks.length < MAX_DOC_BLOCKS) {
        blocks.push({ kind: 'pageBreak' });
      } else {
        state.truncated = true;
      }
    }
  }
}

export function parseOdtEntries(entries: Record<string, string>): ParsedDocument {
  const content = entryByLowerName(entries, 'content.xml');
  if (!content) return { blocks: [], truncated: false, wordCount: 0 };
  const root = parseXml(content);
  const styles = parseOdtStyles(root);
  const textRoot = firstDescendant(root, 'office:text') ?? root;
  const blocks: DocBlock[] = [];
  const state = { truncated: false };
  walkOdtText(textRoot, styles, blocks, state);
  const capped = blocks.slice(0, MAX_DOC_BLOCKS);
  return { blocks: capped, truncated: state.truncated || blocks.length > MAX_DOC_BLOCKS, wordCount: docWordCount(capped) };
}

// ---------------------------------------------------------------------------
// Spreadsheets (.xlsx and .ods)
// ---------------------------------------------------------------------------

function normalizeZipPath(path: string): string {
  const absolute = path.startsWith('/');
  const parts = path.split('/');
  const result: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (result.length > 0) result.pop();
      continue;
    }
    result.push(part);
  }
  return (absolute ? '/' : '') + result.join('/');
}

function zipLookup(entries: Record<string, string>, path: string): string | undefined {
  const normalized = normalizeZipPath(path).replace(/^\/+/, '').toLowerCase();
  for (const [key, value] of Object.entries(entries)) {
    if (normalizeZipPath(key).replace(/^\/+/, '').toLowerCase() === normalized) return value;
  }
  return undefined;
}

function zipKeyLookup(entries: Record<string, string>, path: string): string | null {
  const normalized = normalizeZipPath(path).replace(/^\/+/, '').toLowerCase();
  for (const key of Object.keys(entries)) {
    if (normalizeZipPath(key).replace(/^\/+/, '').toLowerCase() === normalized) return key;
  }
  return null;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const root = parseXml(xml);
  const strings: string[] = [];
  for (const item of childElements(root, 'sst').length ? childElements(firstChild(root, 'sst')!, 'si') : descendants(root, 'si')) {
    strings.push(nodeText(item));
  }
  return strings;
}

interface Relationship {
  id: string;
  target: string;
  type: string;
}

function parseRelationships(xml: string | undefined): Relationship[] {
  if (!xml) return [];
  const root = parseXml(xml);
  const result: Relationship[] = [];
  for (const rel of descendants(root, 'Relationship')) {
    const id = rel.attrs.Id ?? rel.attrs.id ?? '';
    const target = rel.attrs.Target ?? rel.attrs.target ?? '';
    const type = rel.attrs.Type ?? rel.attrs.type ?? '';
    if (id) result.push({ id, target, type });
  }
  return result;
}

function columnIndexFromRef(ref: string | undefined): number | null {
  if (!ref) return null;
  const match = /^([A-Za-z]+)/.exec(ref);
  if (!match) return null;
  let value = 0;
  for (const char of match[1]!.toUpperCase()) {
    value = value * 26 + (char.charCodeAt(0) - 64);
  }
  return value > 0 ? value - 1 : null;
}

function parseXlsxSheet(xml: string, shared: string[]): ParsedSheet {
  const rows: string[][] = [];
  const sheetName = '';
  void sheetName;
  let truncated = false;
  const root = parseXml(xml);
  const sheetData = firstDescendant(root, 'sheetData') ?? root;
  let sequentialRow = 0;
  for (const rowEl of childElements(sheetData, 'row')) {
    const rowAttr = rowEl.attrs.r;
    let rowIndex = sequentialRow;
    if (rowAttr && /^\d+$/.test(rowAttr)) {
      rowIndex = Math.max(0, Number(rowAttr) - 1);
    } else if (rowAttr) {
      truncated = true;
    }
    sequentialRow = rowIndex + 1;
    if (rowIndex >= MAX_SHEET_ROWS) {
      truncated = true;
      continue;
    }
    while (rows.length <= rowIndex && rows.length < MAX_SHEET_ROWS) rows.push([]);
    if (rowIndex >= rows.length) continue;
    const row = rows[rowIndex]!;
    let sequentialCol = 0;
    for (const cell of childElements(rowEl, 'c')) {
      const ref = cell.attrs.r;
      const explicitCol = columnIndexFromRef(ref);
      const col = explicitCol ?? sequentialCol;
      sequentialCol = col + 1;
      if (col < 0) continue;
      if (col >= MAX_SHEET_COLS) {
        truncated = true;
        continue;
      }
      const type = (cell.attrs.t ?? '').toLowerCase();
      let value = '';
      if (type === 's') {
        const v = firstChild(cell, 'v');
        const index = v ? Number.parseInt(nodeText(v).trim(), 10) : Number.NaN;
        value = Number.isFinite(index) ? shared[index] ?? '' : '';
      } else if (type === 'inlinestr') {
        const inline = firstChild(cell, 'is') ?? firstDescendant(cell, 'is');
        value = inline ? nodeText(inline) : '';
      } else if (type === 'b') {
        const v = firstChild(cell, 'v') ?? firstDescendant(cell, 'v');
        const raw = v ? nodeText(v).trim().toLowerCase() : '';
        value = raw === '1' || raw === 'true' ? 'TRUE' : raw === '0' || raw === 'false' ? 'FALSE' : raw;
      } else if (type === 'e') {
        const v = firstChild(cell, 'v') ?? firstDescendant(cell, 'v');
        value = v ? nodeText(v) : '';
      } else if (type === 'str') {
        const v = firstChild(cell, 'v') ?? firstDescendant(cell, 'v');
        value = v ? nodeText(v) : '';
      } else {
        const v = firstChild(cell, 'v') ?? firstDescendant(cell, 'v');
        value = v ? nodeText(v) : '';
        if (!v) {
          const f = firstChild(cell, 'f') ?? firstDescendant(cell, 'f');
          value = f ? '' : '';
        }
      }
      while (row.length <= col) row.push('');
      row[col] = value;
    }
  }
  let colCount = 0;
  for (const row of rows) if (row.length > colCount) colCount = row.length;
  return { name: '', rows, rowCount: rows.length, colCount, truncated };
}

export function parseXlsxEntries(entries: Record<string, string>): ParsedWorkbook {
  const shared = parseSharedStrings(zipLookup(entries, 'xl/sharedStrings.xml'));
  const workbookXml = zipLookup(entries, 'xl/workbook.xml');
  const relsXml = zipLookup(entries, 'xl/_rels/workbook.xml.rels');
  const rels = parseRelationships(relsXml);
  const relById = new Map<string, Relationship>();
  for (const rel of rels) relById.set(rel.id, rel);

  const sheetEntries: Array<{ name: string; path: string }> = [];
  if (workbookXml) {
    const root = parseXml(workbookXml);
    for (const sheet of descendants(root, 'sheet')) {
      const name = sheet.attrs.name ?? '';
      const id = sheet.attrs['r:id'] ?? sheet.attrs.id ?? '';
      const rel = relById.get(id);
      if (rel && rel.target) {
        const target = rel.target.startsWith('/') ? rel.target : `xl/${rel.target}`;
        sheetEntries.push({ name, path: normalizeZipPath(target) });
      } else {
        sheetEntries.push({ name, path: '' });
      }
    }
  }
  if (sheetEntries.length === 0) {
    const files: Array<{ key: string; number: number }> = [];
    for (const key of Object.keys(entries)) {
      const match = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(key);
      if (match) files.push({ key, number: Number(match[1]) });
    }
    files.sort((a, b) => a.number - b.number);
    for (let index = 0; index < files.length; index += 1) {
      sheetEntries.push({ name: `Sheet${index + 1}`, path: files[index]!.key });
    }
  } else {
    // Fill missing rel targets from the numeric sheet files in order.
    const files: Array<{ key: string; number: number }> = [];
    for (const key of Object.keys(entries)) {
      const match = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(key);
      if (match) files.push({ key, number: Number(match[1]) });
    }
    files.sort((a, b) => a.number - b.number);
    for (let index = 0; index < sheetEntries.length; index += 1) {
      if (!sheetEntries[index]!.path) {
        const fallback = files[index]?.key ?? `xl/worksheets/sheet${index + 1}.xml`;
        sheetEntries[index] = { ...sheetEntries[index]!, path: fallback };
      }
    }
  }

  const sheets: ParsedSheet[] = [];
  for (let index = 0; index < sheetEntries.length; index += 1) {
    const entry = sheetEntries[index]!;
    const xml = zipLookup(entries, entry.path);
    if (!xml) {
      sheets.push({ name: entry.name || `Sheet${index + 1}`, rows: [], rowCount: 0, colCount: 0, truncated: false });
      continue;
    }
    const parsed = parseXlsxSheet(xml, shared);
    sheets.push({ ...parsed, name: entry.name || `Sheet${index + 1}` });
  }
  return { sheets };
}

function odsCellValue(cell: XmlElement): string {
  const paragraphs = descendants(cell, 'text:p');
  if (paragraphs.length > 0) {
    return paragraphs
      .map((p) => collapseWhitespace(nodeText(p)))
      .filter(Boolean)
      .join('\n');
  }
  const stringValue = cell.attrs['office:string-value'];
  if (stringValue !== undefined) return stringValue;
  const booleanValue = cell.attrs['office:boolean-value'];
  if (booleanValue !== undefined) return booleanValue.toUpperCase();
  const value = cell.attrs['office:value'];
  return value ?? '';
}

function collectOdsRows(table: XmlElement): XmlElement[] {
  const rows: XmlElement[] = [];
  const visit = (node: XmlElement) => {
    for (const child of childElements(node)) {
      if (child.name === 'table:table-row') rows.push(child);
      else if (child.name === 'table:table-header-rows' || child.name === 'table:table-rows' || child.name === 'table:table-row-group') {
        visit(child);
      }
    }
  };
  visit(table);
  return rows;
}

function parseOdsSheet(table: XmlElement): Omit<ParsedSheet, 'name'> {
  const rows: string[][] = [];
  let truncated = false;
  for (const rowEl of collectOdsRows(table)) {
    if (rows.length >= MAX_SHEET_ROWS) {
      truncated = true;
      break;
    }
    const repeatRaw = rowEl.attrs['table:number-rows-repeated'] ?? '1';
    const rowRepeatRaw = /^\d+$/.test(repeatRaw) ? Math.max(1, Number(repeatRaw)) : 1;
    const cells = childElements(rowEl).filter(
      (child) => child.name === 'table:table-cell' || child.name === 'table:covered-table-cell',
    );
    const values = new Map<number, string>();
    let maxCol = -1;
    let col = 0;
    for (const cell of cells) {
      const repeatAttr = cell.attrs['table:number-columns-repeated'] ?? '1';
      const repeat = /^\d+$/.test(repeatAttr) ? Math.max(1, Number(repeatAttr)) : 1;
      const value = odsCellValue(cell);
      if (value === '') {
        col = Math.min(MAX_SHEET_COLS, col + repeat);
        continue;
      }
      for (let offset = 0; offset < repeat; offset += 1) {
        const at = col + offset;
        if (at >= MAX_SHEET_COLS) {
          truncated = true;
          break;
        }
        values.set(at, value);
        if (at > maxCol) maxCol = at;
      }
      col = Math.min(MAX_SHEET_COLS, col + repeat);
      if (col >= MAX_SHEET_COLS && values.size > 0) {
        // Later cells fall outside the cap; flagged only when content exists.
      }
    }
    if (maxCol < 0) continue;
    const row: string[] = [];
    for (let index = 0; index <= maxCol; index += 1) row.push(values.get(index) ?? '');
    const repeats = Math.min(rowRepeatRaw, MAX_SHEET_ROWS - rows.length);
    if (rowRepeatRaw > repeats) truncated = true;
    for (let count = 0; count < repeats; count += 1) rows.push([...row]);
  }
  let colCount = 0;
  for (const row of rows) if (row.length > colCount) colCount = row.length;
  return { rows, rowCount: rows.length, colCount, truncated };
}

export function parseOdsEntries(entries: Record<string, string>): ParsedWorkbook {
  const content = entryByLowerName(entries, 'content.xml');
  if (!content) return { sheets: [] };
  const root = parseXml(content);
  const spreadsheet = firstDescendant(root, 'office:spreadsheet');
  if (!spreadsheet) return { sheets: [] };
  const sheets: ParsedSheet[] = [];
  for (const table of childElements(spreadsheet, 'table:table')) {
    const name = table.attrs['table:name'] ?? `Sheet${sheets.length + 1}`;
    sheets.push({ name, ...parseOdsSheet(table) });
  }
  return { sheets };
}

// ---------------------------------------------------------------------------
// Presentations (.pptx and .odp)
// ---------------------------------------------------------------------------

function pptxParagraphs(txBody: XmlElement | null): Array<{ text: string; bullet: boolean; level?: number }> {
  if (!txBody) return [];
  const result: Array<{ text: string; bullet: boolean; level?: number }> = [];
  for (const paragraph of childElements(txBody, 'a:p')) {
    const props = firstChild(paragraph, 'a:pPr');
    let text = '';
    const collect = (node: XmlElement) => {
      for (const child of node.children) {
        if (typeof child === 'string') continue;
        if (child.name === 'a:t') text += nodeText(child);
        else if (child.name === 'a:br') text += '\n';
        else if (child.name === 'a:tab') text += '\t';
        else if (child.name === 'a:r' || child.name === 'a:fld' || child.name === 'a:endParaRPr') collect(child);
        else if (child.name === 'a:pPr') continue;
        else if (child.name === 'a:rPr') continue;
        else collect(child);
      }
    };
    collect(paragraph);
    const clean = text.replace(/[ \t]+/g, ' ').trim();
    if (!clean) continue;
    const hasBuChar = props ? Boolean(firstDescendant(props, 'a:buChar')) : false;
    const hasBuAuto = props ? Boolean(firstDescendant(props, 'a:buAutoNum')) : false;
    const hasBuNone = props ? Boolean(firstDescendant(props, 'a:buNone')) : false;
    const levelRaw = props?.attrs.lvl;
    const level = levelRaw !== undefined && /^\d+$/.test(levelRaw) ? Number(levelRaw) : undefined;
    const bullet = hasBuChar || hasBuAuto ? true : hasBuNone ? false : level !== undefined || false;
    result.push({ text: clean, bullet, ...(level !== undefined ? { level } : {}) });
  }
  return result;
}

function pptxTableRows(table: XmlElement): string[][] {
  const rows: string[][] = [];
  for (const row of childElements(table, 'a:tr')) {
    const cells: string[] = [];
    for (const cell of childElements(row, 'a:tc')) {
      const lines: string[] = [];
      for (const paragraph of childElements(cell, 'a:txBody')) {
        for (const item of pptxParagraphs(paragraph)) lines.push(item.text);
      }
      if (lines.length === 0) {
        const direct = childElements(cell, 'a:p');
        if (direct.length) {
          for (const p of direct) {
            let text = '';
            const visit = (node: XmlElement) => {
              for (const child of node.children) {
                if (typeof child === 'string') continue;
                if (child.name === 'a:t') text += nodeText(child);
                else visit(child);
              }
            };
            visit(p);
            const clean = text.trim();
            if (clean) lines.push(clean);
          }
        }
      }
      cells.push(lines.join('\n'));
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function pptxNotesText(xml: string): string {
  const root = parseXml(xml);
  const notesRoot = firstDescendant(root, 'p:notes') ?? root;
  const lines: string[] = [];
  for (const shape of descendants(notesRoot, 'p:sp')) {
    const ph = firstDescendant(shape, 'p:ph');
    const phType = (ph?.attrs.type ?? '').toLowerCase();
    if (ph && (phType === 'sldnum' || phType === 'dt' || phType === 'ftr' || phType === 'hdr')) continue;
    const txBody = firstChild(shape, 'p:txBody') ?? firstDescendant(shape, 'p:txBody');
    const paragraphs = pptxParagraphs(txBody);
    for (const paragraph of paragraphs) lines.push(paragraph.text);
  }
  return lines.join('\n').trim();
}

export function parsePptxEntries(entries: Record<string, string>): ParsedPresentation {
  const slidePaths: string[] = [];
  const presentationXml = zipLookup(entries, 'ppt/presentation.xml');
  const rels = parseRelationships(zipLookup(entries, 'ppt/_rels/presentation.xml.rels'));
  const relById = new Map<string, Relationship>();
  for (const rel of rels) relById.set(rel.id, rel);
  if (presentationXml) {
    const root = parseXml(presentationXml);
    for (const slideId of descendants(root, 'p:sldId')) {
      const id = slideId.attrs['r:id'] ?? slideId.attrs.id ?? '';
      const rel = relById.get(id);
      if (!rel || !rel.target) continue;
      const target = rel.target.startsWith('/') ? rel.target : `ppt/${rel.target}`;
      const resolved = normalizeZipPath(target);
      if (zipKeyLookup(entries, resolved)) slidePaths.push(resolved);
    }
  }
  if (slidePaths.length === 0) {
    const numeric: Array<{ path: string; number: number }> = [];
    for (const key of Object.keys(entries)) {
      const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(key);
      if (match) numeric.push({ path: key, number: Number(match[1]) });
    }
    numeric.sort((a, b) => a.number - b.number);
    for (const item of numeric) slidePaths.push(item.path);
  }

  const slides: ParsedSlide[] = [];
  for (let index = 0; index < slidePaths.length; index += 1) {
    const slidePath = slidePaths[index]!;
    const xml = zipLookup(entries, slidePath);
    if (!xml) continue;
    const root = parseXml(xml);
    const spTree = firstDescendant(root, 'p:spTree') ?? root;
    const ordered: Array<{ kind: 'shape'; el: XmlElement } | { kind: 'table'; el: XmlElement }> = [];
    const walk = (node: XmlElement) => {
      for (const child of childElements(node)) {
        if (child.name === 'p:sp') ordered.push({ kind: 'shape', el: child });
        else if (child.name === 'a:tbl') ordered.push({ kind: 'table', el: child });
        else if (
          child.name === 'p:grpSp' ||
          child.name === 'p:graphicFrame' ||
          child.name === 'a:graphic' ||
          child.name === 'a:graphicData'
        ) {
          walk(child);
        } else if (child.name === 'p:spTree') {
          walk(child);
        }
      }
    };
    walk(spTree);

    const shapeInfos = ordered
      .filter((item): item is { kind: 'shape'; el: XmlElement } => item.kind === 'shape')
      .map((item) => {
        const ph = firstDescendant(item.el, 'p:ph');
        const phType = (ph?.attrs.type ?? '').toLowerCase();
        const txBody = firstChild(item.el, 'p:txBody') ?? firstDescendant(item.el, 'p:txBody');
        return { el: item.el, ph, phType, txBody, paragraphs: pptxParagraphs(txBody), consumed: false };
      });

    let title = '';
    for (const shape of shapeInfos) {
      if ((shape.phType === 'title' || shape.phType === 'ctrtitle') && shape.paragraphs.length > 0) {
        title = shape.paragraphs.map((paragraph) => paragraph.text).join(' ').trim();
        shape.consumed = true;
        break;
      }
    }
    if (!title) {
      for (const shape of shapeInfos) {
        if (shape.paragraphs.length > 0) {
          title = shape.paragraphs[0]!.text;
          shape.paragraphs[0] = { ...shape.paragraphs[0]!, text: '' };
          break;
        }
      }
    }

    const items: SlideItem[] = [];
    let shapeIndex = 0;
    for (const entry of ordered) {
      if (entry.kind === 'table') {
        const rows = pptxTableRows(entry.el);
        if (rows.length) items.push({ kind: 'table', rows });
        continue;
      }
      const shape = shapeInfos[shapeIndex]!;
      shapeIndex += 1;
      if (shape.consumed) continue;
      const phType = shape.phType;
      if (shape.ph && (phType === 'sldnum' || phType === 'dt' || phType === 'ftr' || phType === 'hdr')) continue;
      const isTitleShape = phType === 'title' || phType === 'ctrtitle';
      if (isTitleShape) continue;
      const bodyPlaceholder = Boolean(shape.ph) && (phType === 'body' || phType === 'subtitle' || phType === 'obj' || phType === '');
      for (const paragraph of shape.paragraphs) {
        if (!paragraph.text) continue;
        const isBullet = paragraph.bullet || (bodyPlaceholder && paragraph.text.length > 0);
        if (isBullet) {
          items.push({
            kind: 'bullet',
            text: paragraph.text,
            ...(paragraph.level !== undefined ? { level: paragraph.level } : {}),
          });
        } else {
          items.push({ kind: 'paragraph', text: paragraph.text });
        }
      }
    }

    // Speaker notes: from the slide's rels or a notes slide with the same index.
    let notes: string | undefined;
    const baseName = slidePath.split('/').pop() ?? '';
    const slideRelsPath = `ppt/slides/_rels/${baseName}.rels`;
    const slideRels = parseRelationships(zipLookup(entries, slideRelsPath));
    const notesRel = slideRels.find(
      (rel) => rel.type.toLowerCase().endsWith('/notesslide') || rel.target.toLowerCase().includes('notesslide'),
    );
    let notesPath = '';
    if (notesRel && notesRel.target) {
      notesPath = normalizeZipPath(notesRel.target.startsWith('/') ? notesRel.target : `ppt/slides/${notesRel.target}`);
    }
    if (!notesPath || !zipLookup(entries, notesPath)) {
      notesPath = `ppt/notesSlides/notesSlide${index + 1}.xml`;
    }
    const notesXml = zipLookup(entries, notesPath);
    if (notesXml) {
      const text = pptxNotesText(notesXml);
      if (text) notes = text;
    }

    slides.push({ number: slides.length + 1, title, items, ...(notes ? { notes } : {}) });
  }
  return { slides };
}

function odpParagraphText(paragraph: XmlElement): string {
  return collapseWhitespace(nodeText(paragraph));
}

function odpCollectParagraphs(node: XmlElement): string[] {
  const lines: string[] = [];
  for (const child of childElements(node)) {
    if (child.name === 'text:p' || child.name === 'text:h') {
      const text = odpParagraphText(child);
      if (text) lines.push(text);
    } else if (
      child.name === 'text:list' ||
      child.name === 'text:list-item' ||
      child.name === 'text:section' ||
      child.name === 'text:span'
    ) {
      for (const line of odpCollectParagraphs(child)) lines.push(line);
    }
  }
  return lines;
}

export function parseOdpEntries(entries: Record<string, string>): ParsedPresentation {
  const content = entryByLowerName(entries, 'content.xml');
  if (!content) return { slides: [] };
  const root = parseXml(content);
  const presentation = firstDescendant(root, 'office:presentation');
  if (!presentation) return { slides: [] };
  const slides: ParsedSlide[] = [];
  for (const page of childElements(presentation, 'draw:page')) {
    const ordered: Array<{ kind: 'frame'; el: XmlElement } | { kind: 'table'; el: XmlElement } | { kind: 'notes'; el: XmlElement }> = [];
    const walk = (node: XmlElement) => {
      for (const child of childElements(node)) {
        if (child.name === 'draw:frame') ordered.push({ kind: 'frame', el: child });
        else if (child.name === 'table:table') ordered.push({ kind: 'table', el: child });
        else if (child.name === 'presentation:notes') ordered.push({ kind: 'notes', el: child });
        else if (child.name === 'draw:g' || child.name === 'draw:custom-shape') walk(child);
      }
    };
    walk(page);

    const frameInfos = ordered
      .filter((item): item is { kind: 'frame'; el: XmlElement } => item.kind === 'frame')
      .map((item) => {
        const cls = (item.el.attrs['presentation:class'] ?? '').toLowerCase();
        const textBoxes = descendants(item.el, 'draw:text-box');
        const items: SlideItem[] = [];
        const paragraphs: string[] = [];
        for (const box of textBoxes) {
          for (const child of childElements(box)) {
            if (child.name === 'text:p' || child.name === 'text:h') {
              const text = odpParagraphText(child);
              if (text) {
                paragraphs.push(text);
                items.push({ kind: 'paragraph', text });
              }
            } else if (child.name === 'text:list') {
              for (const listItem of descendants(child, 'text:list-item')) {
                const p = firstChild(listItem, 'text:p') ?? firstDescendant(listItem, 'text:p');
                if (!p) continue;
                const text = odpParagraphText(p);
                if (text) {
                  paragraphs.push(text);
                  items.push({ kind: 'bullet', text });
                }
              }
            }
          }
        }
        const tables: string[][] = [];
        return { el: item.el, cls, items, paragraphs, tables };
      });

    let title = '';
    for (const frame of frameInfos) {
      if (frame.cls === 'title' && frame.paragraphs.length > 0) {
        title = frame.paragraphs.join(' ').trim();
        break;
      }
    }
    if (!title) {
      for (const frame of frameInfos) {
        if (frame.paragraphs.length > 0) {
          title = frame.paragraphs[0]!;
          frame.items.shift();
          break;
        }
      }
    }

    const items: SlideItem[] = [];
    let frameIndex = 0;
    for (const entry of ordered) {
      if (entry.kind === 'notes') continue;
      if (entry.kind === 'table') {
        const rows = parseOdtTable(entry.el);
        if (rows.length) items.push({ kind: 'table', rows });
        continue;
      }
      const frame = frameInfos[frameIndex]!;
      frameIndex += 1;
      if (frame.cls === 'title') continue;
      for (const item of frame.items) items.push(item);
      // Tables inside a frame (for example a spreadsheet frame).
      for (const table of descendants(entry.el, 'table:table')) {
        const rows = parseOdtTable(table);
        if (rows.length) items.push({ kind: 'table', rows });
      }
    }

    let notes: string | undefined;
    for (const entry of ordered) {
      if (entry.kind !== 'notes') continue;
      const lines: string[] = [];
      for (const frame of descendants(entry.el, 'draw:frame')) {
        const cls = (frame.attrs['presentation:class'] ?? '').toLowerCase();
        if (cls === 'page-number' || cls === 'date-time' || cls === 'footer') continue;
        for (const box of descendants(frame, 'draw:text-box')) {
          for (const line of odpCollectParagraphs(box)) lines.push(line);
        }
      }
      if (lines.length === 0) {
        for (const box of descendants(entry.el, 'draw:text-box')) {
          for (const line of odpCollectParagraphs(box)) lines.push(line);
        }
      }
      const text = lines.join('\n').trim();
      if (text) notes = text;
    }

    slides.push({ number: slides.length + 1, title, items, ...(notes ? { notes } : {}) });
  }
  return { slides };
}

// ---------------------------------------------------------------------------
// Rich Text Format (.rtf)
// ---------------------------------------------------------------------------

const RTF_SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'headerl',
  'headerr',
  'footerl',
  'footerr',
  'footnote',
  'annotation',
  'field',
  'fldinst',
  'listtable',
  'listoverridetable',
  'listtext',
  'listlevel',
  'revtbl',
  'rsidtbl',
  'generator',
  'xmlnstbl',
  'datastore',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'mmathpr',
  'pgdsctbl',
  'filetbl',
  'file',
  'nonshppict',
  'shpict',
  'bkmkstart',
  'bkmkend',
  'template',
]);

const CP1252_EXTRA: Record<number, string> = {
  0x80: '\u20AC',
  0x82: '\u201A',
  0x83: '\u0192',
  0x84: '\u201E',
  0x85: '\u2026',
  0x86: '\u2020',
  0x87: '\u2021',
  0x88: '\u02C6',
  0x89: '\u2030',
  0x8A: '\u0160',
  0x8B: '\u2039',
  0x8C: '\u0152',
  0x8E: '\u017D',
  0x91: '\u2018',
  0x92: '\u2019',
  0x93: '\u201C',
  0x94: '\u201D',
  0x95: '\u2022',
  0x96: '\u2013',
  0x97: '\u2014',
  0x98: '\u02DC',
  0x99: '\u2122',
  0x9A: '\u0161',
  0x9B: '\u203A',
  0x9C: '\u0153',
  0x9E: '\u017E',
  0x9F: '\u0178',
};

function rtfHexByte(hex: string): string {
  if (!/^[0-9a-fA-F]{2}$/.test(hex)) return '';
  const code = Number.parseInt(hex, 16);
  if (code >= 0x80 && code <= 0x9F) return CP1252_EXTRA[code] ?? String.fromCharCode(code);
  return String.fromCharCode(code);
}

export function parseRtfText(rtf: string): ParsedDocument {
  const source = rtf ?? '';
  const length = source.length;
  let index = 0;
  const blocks: DocBlock[] = [];
  let truncated = false;
  let runs: DocRun[] = [];
  let bold = false;
  let italic = false;
  let underline = false;
  let uc = 1;

  const append = (text: string) => {
    if (!text) return;
    pushRun(runs, text, bold, italic, underline);
  };

  const pushBlock = (block: DocBlock) => {
    if (blocks.length >= MAX_DOC_BLOCKS) {
      truncated = true;
      return;
    }
    blocks.push(block);
  };

  const flushParagraph = () => {
    const trimmed = trimRuns(runs);
    runs = [];
    if (trimmed.length === 0) return;
    pushBlock({ kind: 'paragraph', runs: trimmed });
  };

  const skipBalancedGroup = () => {
    // index is just after the opening '{'
    let depth = 1;
    while (index < length && depth > 0) {
      const char = source[index]!;
      if (char === '\\') {
        index += 1;
        if (index < length && source[index] === "'") index += 3;
        else if (index < length && source[index] === 'b' && source.startsWith('bin', index)) {
          while (index < length && /[a-zA-Z]/.test(source[index]!)) index += 1;
          let digits = '';
          while (index < length && /[0-9-]/.test(source[index]!)) {
            digits += source[index];
            index += 1;
          }
          const count = Number.parseInt(digits, 10);
          if (Number.isFinite(count) && count > 0) index = Math.min(length, index + count);
        } else {
          index += 1;
        }
        continue;
      }
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      index += 1;
    }
  };

  const skipFallback = (count: number) => {
    let left = Math.max(0, count);
    while (left > 0 && index < length) {
      const char = source[index]!;
      if (char === '{' || char === '}') break;
      if (char === '\\') {
        if (source[index + 1] === "'") {
          index = Math.min(length, index + 4);
        } else {
          index += 1;
          if (index < length && /[a-zA-Z]/.test(source[index]!)) {
            while (index < length && /[a-zA-Z]/.test(source[index]!)) index += 1;
            while (index < length && /[0-9-]/.test(source[index]!)) index += 1;
            if (source[index] === ' ') index += 1;
          }
        }
      } else {
        index += 1;
      }
      left -= 1;
    }
  };

  const isDestinationGroup = (): boolean => {
    if (source.startsWith('\\*', index)) return true;
    if (source[index] !== '\\') return false;
    let cursor = index + 1;
    const start = cursor;
    while (cursor < length && /[a-zA-Z]/.test(source[cursor]!)) cursor += 1;
    const word = source.slice(start, cursor).toLowerCase();
    return RTF_SKIP_DESTINATIONS.has(word);
  };

  interface SavedState {
    bold: boolean;
    italic: boolean;
    underline: boolean;
    uc: number;
  }

  const parseGroup = (saved: SavedState | null) => {
    while (index < length) {
      const char = source[index]!;
      if (char === '{') {
        index += 1;
        if (isDestinationGroup()) {
          skipBalancedGroup();
          continue;
        }
        parseGroup({ bold, italic, underline, uc });
        continue;
      }
      if (char === '}') {
        index += 1;
        if (saved) {
          bold = saved.bold;
          italic = saved.italic;
          underline = saved.underline;
          uc = saved.uc;
          return;
        }
        continue;
      }
      if (char === '\\') {
        index += 1;
        if (index >= length) break;
        const control = source[index]!;
        if (control === '\\' || control === '{' || control === '}') {
          append(control);
          index += 1;
          continue;
        }
        if (control === "'") {
          const hex = source.slice(index + 1, index + 3);
          append(rtfHexByte(hex));
          index += 3;
          continue;
        }
        if (control === '~') {
          append('\u00A0');
          index += 1;
          continue;
        }
        if (control === '-' || control === '_' || control === '*' || control === '\n' || control === '\r') {
          index += 1;
          continue;
        }
        if (/[a-zA-Z]/.test(control)) {
          const start = index;
          while (index < length && /[a-zA-Z]/.test(source[index]!)) index += 1;
          const word = source.slice(start, index).toLowerCase();
          let sign = 1;
          let paramText = '';
          if (source[index] === '-') {
            sign = -1;
            index += 1;
          }
          while (index < length && /[0-9]/.test(source[index]!)) {
            paramText += source[index];
            index += 1;
          }
          if (source[index] === ' ') index += 1;
          const hasParam = paramText.length > 0;
          const param = hasParam ? sign * Number.parseInt(paramText, 10) : undefined;
          if (word === 'par' || word === 'sect') {
            flushParagraph();
          } else if (word === 'line') {
            append('\n');
          } else if (word === 'tab') {
            append('\t');
          } else if (word === 'page') {
            flushParagraph();
            pushBlock({ kind: 'pageBreak' });
          } else if (word === 'uc') {
            uc = Math.min(10, Math.max(0, param ?? 1));
          } else if (word === 'u') {
            if (param !== undefined) {
              let code = param;
              if (code < 0) code += 65536;
              code &= 0xffff;
              append(String.fromCharCode(code));
              skipFallback(uc);
            }
          } else if (word === 'bin') {
            if (param !== undefined && param > 0) index = Math.min(length, index + param);
          } else if (word === 'b') {
            bold = param === undefined ? true : param !== 0;
          } else if (word === 'i') {
            italic = param === undefined ? true : param !== 0;
          } else if (word === 'ul') {
            underline = param === undefined ? true : param !== 0;
          } else if (word === 'ulnone') {
            underline = false;
          } else if (word === 'plain') {
            bold = false;
            italic = false;
            underline = false;
          } else if (word === 'emdash') {
            append('\u2014');
          } else if (word === 'endash') {
            append('\u2013');
          } else if (word === 'bullet') {
            append('\u2022');
          } else if (word === 'lquote') {
            append('\u2018');
          } else if (word === 'rquote') {
            append('\u2019');
          } else if (word === 'ldblquote') {
            append('\u201C');
          } else if (word === 'rdblquote') {
            append('\u201D');
          }
          continue;
        }
        index += 1;
        continue;
      }
      if (char === '\r' || char === '\n') {
        index += 1;
        continue;
      }
      append(char);
      index += 1;
    }
  };

  parseGroup(null);
  flushParagraph();
  const capped = blocks.slice(0, MAX_DOC_BLOCKS);
  return { blocks: capped, truncated: truncated || blocks.length > MAX_DOC_BLOCKS, wordCount: docWordCount(capped) };
}
