import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';

import {
  documentViewerMode,
  filePreviewKind,
  isJsonFile,
  isMarkdownFile,
  previewSupport,
} from '../src/lib/files.ts';
import {
  MAX_DOC_BLOCKS,
  MAX_SHEET_COLS,
  MAX_SHEET_ROWS,
  parseDocxEntries,
  parseOdpEntries,
  parseOdsEntries,
  parseOdtEntries,
  parsePptxEntries,
  parseRtfText,
  parseXlsxEntries,
} from '../src/lib/office-doc.ts';
import { artifactRouteParams, formatJsonPreview } from '../src/lib/document-viewer.ts';
import { canReadTextSnippet } from '../src/lib/library.ts';
import type { Artifact, ArtifactEntry } from '../src/api/types.ts';

function entry(name: string, mimeType: string, type = 'docs'): ArtifactEntry {
  const artifact: Artifact = {
    id: `id-${name}`,
    name,
    mimeType,
    size: 1234,
    url: `/api/artifacts/id-${name}/content`,
  };
  return {
    id: `entry-${name}`,
    title: name,
    type,
    createdAt: '2026-01-01T00:00:00.000Z',
    artifact,
  } as unknown as ArtifactEntry;
}

// ---------------------------------------------------------------------------
// 1. Classification, routing, snippets and pure helpers
// ---------------------------------------------------------------------------

test('filePreviewKind classifies PDF, Office, OpenDocument, table, markdown, code and media', () => {
  assert.equal(filePreviewKind('application/pdf', 'report.pdf'), 'pdf');
  assert.equal(
    filePreviewKind('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'brief.docx'),
    'document',
  );
  assert.equal(filePreviewKind('application/vnd.oasis.opendocument.text', 'brief.odt'), 'document');
  assert.equal(filePreviewKind('application/rtf', 'brief.rtf'), 'document');
  assert.equal(filePreviewKind('application/msword', 'old.doc'), 'document');
  assert.equal(
    filePreviewKind('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'budget.xlsx'),
    'spreadsheet',
  );
  assert.equal(filePreviewKind('application/vnd.oasis.opendocument.spreadsheet', 'budget.ods'), 'spreadsheet');
  assert.equal(filePreviewKind('application/vnd.ms-excel', 'old.xls'), 'spreadsheet');
  assert.equal(filePreviewKind('text/csv', 'expenses.csv'), 'table');
  assert.equal(filePreviewKind('text/tab-separated-values', 'expenses.tsv'), 'table');
  assert.equal(
    filePreviewKind('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'deck.pptx'),
    'slides',
  );
  assert.equal(filePreviewKind('application/vnd.oasis.opendocument.presentation', 'deck.odp'), 'slides');
  assert.equal(filePreviewKind('application/vnd.ms-powerpoint', 'old.ppt'), 'slides');
  assert.equal(filePreviewKind('application/vnd.apple.keynote', 'old.key'), 'slides');
  assert.equal(filePreviewKind('text/markdown', 'notes.md'), 'text');
  assert.equal(filePreviewKind('application/json', 'data.json'), 'code');
  assert.equal(filePreviewKind('text/x-python', 'main.py'), 'code');
  assert.equal(filePreviewKind('image/png', 'pic.png'), 'image');
  assert.equal(filePreviewKind('video/mp4', 'clip.mp4'), 'video');
  assert.equal(filePreviewKind('audio/mp4', 'voice.m4a'), 'audio');
  assert.equal(filePreviewKind('application/octet-stream', 'blob.bin'), 'other');
});

test('previewSupport is available for every supported kind and false for unknown', () => {
  for (const kind of [
    'pdf',
    'document',
    'spreadsheet',
    'slides',
    'table',
    'code',
    'text',
    'image',
    'video',
    'audio',
  ] as const) {
    assert.equal(previewSupport(kind).available, true, `${kind} is available`);
  }
  const unknown = previewSupport('other');
  assert.equal(unknown.available, false);
  assert.ok(unknown.missing);
});

test('isMarkdownFile and isJsonFile check MIME and extension', () => {
  assert.equal(isMarkdownFile('text/markdown', 'a.txt'), true);
  assert.equal(isMarkdownFile('text/plain', 'notes.markdown'), true);
  assert.equal(isMarkdownFile('text/plain', 'notes.txt'), false);
  assert.equal(isJsonFile('application/json', 'a.txt'), true);
  assert.equal(isJsonFile('application/ld+json', 'a.txt'), true);
  assert.equal(isJsonFile('text/plain', 'data.json'), true);
  assert.equal(isJsonFile('text/plain', 'data.txt'), false);
});

test('documentViewerMode dispatches every format and explains legacy Office files calmly', () => {
  assert.equal(documentViewerMode('application/pdf', 'a.pdf').mode, 'pdf');
  assert.equal(documentViewerMode('application/pdf', 'a.pdf').label.length > 0, true);
  assert.equal(
    documentViewerMode('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx').mode,
    'docx',
  );
  assert.equal(documentViewerMode('application/vnd.oasis.opendocument.text', 'a.odt').mode, 'odt');
  assert.equal(documentViewerMode('application/rtf', 'a.rtf').mode, 'rtf');
  assert.equal(
    documentViewerMode('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'a.xlsx').mode,
    'xlsx',
  );
  assert.equal(documentViewerMode('application/vnd.oasis.opendocument.spreadsheet', 'a.ods').mode, 'ods');
  assert.equal(
    documentViewerMode('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'a.pptx').mode,
    'pptx',
  );
  assert.equal(documentViewerMode('application/vnd.oasis.opendocument.presentation', 'a.odp').mode, 'odp');
  assert.equal(documentViewerMode('text/markdown', 'notes.md').mode, 'markdown');
  assert.equal(documentViewerMode('text/csv', 'table.csv').mode, 'table');
  assert.equal(documentViewerMode('text/tab-separated-values', 'table.tsv').mode, 'table');
  assert.equal(documentViewerMode('text/html', 'page.html').mode, 'html');
  assert.equal(documentViewerMode('application/json', 'data.json').mode, 'code');
  assert.equal(documentViewerMode('text/x-python', 'main.py').mode, 'code');
  assert.equal(documentViewerMode('text/plain', 'notes.txt').mode, 'text');
  assert.equal(documentViewerMode('image/jpeg', 'photo.jpg').mode, 'image');
  assert.equal(documentViewerMode('video/mp4', 'clip.mp4').mode, 'video');
  assert.equal(documentViewerMode('audio/mp4', 'voice.m4a').mode, 'audio');
  for (const name of ['old.doc', 'old.xls', 'old.ppt', 'old.pps', 'old.key']) {
    const legacy = documentViewerMode('application/octet-stream', name);
    assert.equal(legacy.mode, 'legacy-office', name);
    assert.ok(legacy.reason && /another app|convert/i.test(legacy.reason), `${name} explains what to do`);
  }
  assert.equal(documentViewerMode('application/msword', 'renamed.bin').mode, 'legacy-office');
  assert.equal(documentViewerMode('application/vnd.ms-excel', 'renamed.bin').mode, 'legacy-office');
  assert.equal(documentViewerMode('application/vnd.ms-powerpoint', 'renamed.bin').mode, 'legacy-office');
  assert.equal(documentViewerMode('application/vnd.apple.keynote', 'renamed.bin').mode, 'legacy-office');
  const unknown = documentViewerMode('application/octet-stream', 'blob.bin');
  assert.equal(unknown.mode, 'unsupported');
  assert.ok(unknown.reason);
});

test('canReadTextSnippet only allows plain text formats, never binary documents or raw bytes', () => {
  for (const [name, mime, type] of [
    ['notes.md', 'text/markdown', 'docs'],
    ['notes.txt', 'text/plain', 'docs'],
    ['table.csv', 'text/csv', 'data'],
    ['table.tsv', 'text/tab-separated-values', 'data'],
    ['data.json', 'application/json', 'data'],
    ['main.py', 'text/x-python', 'files'],
    ['page.html', 'text/html', 'files'],
  ] as const) {
    assert.equal(canReadTextSnippet(entry(name, mime, type)), true, `${name} is readable text`);
  }
  for (const [name, mime, type] of [
    ['report.pdf', 'application/pdf', 'docs'],
    ['brief.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docs'],
    ['brief.odt', 'application/vnd.oasis.opendocument.text', 'docs'],
    ['brief.rtf', 'application/rtf', 'docs'],
    ['budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'data'],
    ['budget.ods', 'application/vnd.oasis.opendocument.spreadsheet', 'data'],
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'slides'],
    ['deck.odp', 'application/vnd.oasis.opendocument.presentation', 'slides'],
    ['old.doc', 'application/msword', 'docs'],
    ['old.xls', 'application/vnd.ms-excel', 'data'],
    ['old.ppt', 'application/vnd.ms-powerpoint', 'slides'],
    ['photo.png', 'image/png', 'images'],
    ['clip.mp4', 'video/mp4', 'files'],
    ['voice.m4a', 'audio/mp4', 'files'],
    ['archive.zip', 'application/zip', 'files'],
    ['blob.bin', 'application/octet-stream', 'files'],
  ] as const) {
    assert.equal(canReadTextSnippet(entry(name, mime, type)), false, `${name} is not read as text`);
  }
  const noArtifact = { id: 'x', title: 'x', type: 'docs', createdAt: '' } as unknown as ArtifactEntry;
  assert.equal(canReadTextSnippet(noArtifact), false);
});

test('artifactRouteParams builds one route shape for Chat, Library and versions', () => {
  const artifact: Artifact = {
    id: 'abc-1',
    name: 'report.pdf',
    mimeType: 'application/pdf',
    size: 2048,
    url: '/api/artifacts/abc-1/content',
  };
  assert.deepEqual(artifactRouteParams(artifact, 'Quarterly Summary'), {
    pathname: '/artifact',
    params: {
      id: 'abc-1',
      title: 'Quarterly Summary',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: '2048',
      url: '/api/artifacts/abc-1/content',
    },
  });
  assert.equal(artifactRouteParams(artifact).params.title, 'report.pdf');
  assert.equal(artifactRouteParams(artifact, '   ').params.title, 'report.pdf');
  const missingMime: Artifact = { ...artifact, mimeType: '', size: Number.NaN };
  const params = artifactRouteParams(missingMime);
  assert.equal(params.params.mimeType, 'application/octet-stream');
  assert.equal(params.params.size, '0');
});

test('formatJsonPreview pretty-prints valid JSON and leaves invalid JSON unchanged', () => {
  const good = formatJsonPreview('{"a":1,"b":[true,null]}');
  assert.equal(good.valid, true);
  assert.equal(good.formatted, '{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}');
  const bad = formatJsonPreview('{"a":');
  assert.equal(bad.valid, false);
  assert.equal(bad.formatted, '{"a":');
  const empty = formatJsonPreview('   ');
  assert.equal(empty.valid, false);
  assert.equal(empty.formatted, '   ');
});

// ---------------------------------------------------------------------------
// 2. Pure Office and RTF parsers
// ---------------------------------------------------------------------------

test('parseDocxEntries reads headings, styled runs, lists, tables, page breaks, Persian and entities', () => {
  const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Report &amp; Notes</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Second heading</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:rPr><w:b/><w:i/><w:u w:val="single"/></w:rPr><w:t>world</w:t></w:r><w:r><w:t> again</w:t></w:r><w:r><w:tab/><w:t>end</w:t></w:r></w:p>
<w:p><w:r><w:t>line1</w:t><w:br/><w:t>line2</w:t></w:r></w:p>
<w:p><w:r><w:t>گزارش خلاصه &lt;پروژه&gt; &#x645;&#1585;&#1581;&#1604;&#1607; &quot;ok&quot; &apos;yes&apos;</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bullet one</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Ordered one</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Ordered two</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>H1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>H2</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:br w:type="page"/></w:r></w:p>
<w:p><w:r><w:t>After break</w:t></w:r></w:p>
</w:body></w:document>`;
  const numberingXml = `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
  const parsed = parseDocxEntries({ 'word/document.xml': documentXml, 'word/numbering.xml': numberingXml });
  assert.equal(parsed.truncated, false);
  assert.ok(parsed.wordCount > 10);
  const headings = parsed.blocks.filter((block) => block.kind === 'heading');
  assert.deepEqual(headings, [
    { kind: 'heading', level: 1, text: 'Report & Notes' },
    { kind: 'heading', level: 2, text: 'Second heading' },
  ]);

  const styled = parsed.blocks.find(
    (block) => block.kind === 'paragraph' && block.runs.map((run) => run.text).join('').includes('Hello'),
  );
  assert.ok(styled && styled.kind === 'paragraph');
  const worldRun = styled.runs.find((run) => run.text.includes('world'));
  assert.ok(worldRun);
  assert.equal(worldRun.bold, true);
  assert.equal(worldRun.italic, true);
  assert.equal(worldRun.underline, true);
  assert.ok(styled.runs.map((run) => run.text).join('').includes('\tend'));

  const lineBreak = parsed.blocks.find(
    (block) => block.kind === 'paragraph' && block.runs.map((run) => run.text).join('').includes('line1'),
  );
  assert.ok(lineBreak && lineBreak.kind === 'paragraph');
  assert.ok(lineBreak.runs.map((run) => run.text).join('').includes('\n'));

  const persian = parsed.blocks.find(
    (block) => block.kind === 'paragraph' && block.runs.map((run) => run.text).join('').includes('گزارش'),
  );
  assert.ok(persian && persian.kind === 'paragraph');
  const persianText = persian.runs.map((run) => run.text).join('');
  assert.ok(persianText.includes('گزارش خلاصه <پروژه> مرحله "ok" \'yes\''));

  const listItems = parsed.blocks.filter((block) => block.kind === 'listItem');
  assert.equal(listItems.length, 3);
  assert.deepEqual(
    listItems.map((item) => (item.kind === 'listItem' ? { ordered: item.ordered, level: item.level, text: item.runs.map((r) => r.text).join('') } : null)),
    [
      { ordered: false, level: 0, text: 'Bullet one' },
      { ordered: true, level: 1, text: 'Ordered one' },
      { ordered: true, level: 1, text: 'Ordered two' },
    ],
  );

  const tables = parsed.blocks.filter((block) => block.kind === 'table');
  assert.deepEqual(tables, [{ kind: 'table', rows: [['H1', 'H2'], ['A', 'B']] }]);
  const pageBreakIndex = parsed.blocks.findIndex((block) => block.kind === 'pageBreak');
  assert.ok(pageBreakIndex > 0);
  assert.ok(parsed.blocks[pageBreakIndex + 1] && parsed.blocks[pageBreakIndex + 1]!.kind === 'paragraph');
  assert.equal(parseDocxEntries({}).blocks.length, 0);
  assert.equal(parseDocxEntries({ 'word/document.xml': '<w:document><w:body></w:body></w:document>' }).blocks.length, 0);
});

test('parseDocxEntries caps long documents at MAX_DOC_BLOCKS and reports truncation', () => {
  const paragraphs = Array.from({ length: MAX_DOC_BLOCKS + 5 }, (_, index) => `<w:p><w:r><w:t>Line ${index}</w:t></w:r></w:p>`).join('');
  const parsed = parseDocxEntries({
    'word/document.xml': `<w:document><w:body>${paragraphs}</w:body></w:document>`,
  });
  assert.equal(parsed.blocks.length, MAX_DOC_BLOCKS);
  assert.equal(parsed.truncated, true);
  assert.ok(parsed.wordCount > 0);
});

test('parseOdtEntries reads headings, styled paragraphs, lists, tables, page breaks and missing content', () => {
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
<office:automatic-styles><style:style style:name="BoldP"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles>
<office:body><office:text>
<text:h text:outline-level="2">Heading ODT</text:h>
<text:p>Plain <text:span text:style-name="BoldP">bold bit</text:span> end</text:p>
<text:list text:style-name="Numbering1"><text:list-item><text:p>First item</text:p></text:list-item><text:list-item><text:p>Second item</text:p></text:list-item></text:list>
<table:table><table:table-row><table:table-cell><text:p>Cell A</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"><text:p>Cell B</text:p></table:table-cell></table:table-row></table:table>
<text:soft-page-break/>
</office:text></office:body></office:document-content>`;
  const parsed = parseOdtEntries({ 'content.xml': content });
  assert.equal(parsed.truncated, false);
  assert.deepEqual(parsed.blocks[0], { kind: 'heading', level: 2, text: 'Heading ODT' });
  const paragraph = parsed.blocks.find((block) => block.kind === 'paragraph');
  assert.ok(paragraph && paragraph.kind === 'paragraph');
  assert.ok(paragraph.runs.some((run) => run.text.includes('bold bit') && run.bold === true));
  assert.equal(paragraph.runs.map((run) => run.text).join(''), 'Plain bold bit end');
  const listItems = parsed.blocks.filter((block) => block.kind === 'listItem');
  assert.equal(listItems.length, 2);
  for (const item of listItems) {
    assert.ok(item.kind === 'listItem' && item.ordered === true);
  }
  const table = parsed.blocks.find((block) => block.kind === 'table');
  assert.deepEqual(table, { kind: 'table', rows: [['Cell A', 'Cell B', 'Cell B']] });
  assert.ok(parsed.blocks.some((block) => block.kind === 'pageBreak'));
  assert.equal(parseOdtEntries({}).blocks.length, 0);
});

test('parseXlsxEntries resolves sheets in workbook order, handles sparse cells and value types', () => {
  const entries = {
    'xl/workbook.xml': `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Alpha" sheetId="1" r:id="rId9"/><sheet name="Beta" sheetId="2" r:id="rId3"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId3" Target="worksheets/sheet1.xml" Type="worksheet"/><Relationship Id="rId9" Target="worksheets/sheet2.xml" Type="worksheet"/></Relationships>`,
    'xl/sharedStrings.xml': `<sst><si><t>Shared &amp; text</t></si><si><t>Second</t></si></sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Beta cell</t></is></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<worksheet><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="D1" t="inlineStr"><is><t>Inline</t></is></c></row>
<row r="2"><c r="A2" t="b"><v>1</v></c><c r="AA2"><v>42</v></c><c r="C2" t="e"><v>#DIV/0!</v></c></row>
<row r="3"><c r="B3"><f>SUM(A1:A2)</f><v>123</v></c><c r="C3" t="str"><v>cached</v></c></row>
</sheetData></worksheet>`,
  };
  const workbook = parseXlsxEntries(entries);
  assert.deepEqual(workbook.sheets.map((sheet) => sheet.name), ['Alpha', 'Beta']);
  const alpha = workbook.sheets[0]!;
  assert.equal(alpha.rows[0]![0], 'Shared & text');
  assert.equal(alpha.rows[0]![1], '');
  assert.equal(alpha.rows[0]![3], 'Inline');
  assert.equal(alpha.rows[1]![0], 'TRUE');
  assert.equal(alpha.rows[1]![2], '#DIV/0!');
  assert.equal(alpha.rows[1]![26], '42');
  assert.equal(alpha.rows.length, 3);
  assert.equal(alpha.rowCount, 3);
  assert.equal(alpha.colCount, 27);
  assert.equal(alpha.truncated, false);
  const beta = workbook.sheets[1]!;
  assert.equal(beta.rows[0]![0], 'Beta cell');
  assert.equal(beta.colCount, 1);
});

test('parseXlsxEntries falls back to numeric sheet files and caps rows and columns', () => {
  const fallback = parseXlsxEntries({
    'xl/worksheets/sheet10.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Ten</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Two</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>One</t></is></c></row></sheetData></worksheet>',
  });
  assert.deepEqual(fallback.sheets.map((sheet) => sheet.name), ['Sheet1', 'Sheet2', 'Sheet3']);
  assert.deepEqual(fallback.sheets.map((sheet) => sheet.rows[0]?.[0]), ['One', 'Two', 'Ten']);

  const manyRows = Array.from(
    { length: MAX_SHEET_ROWS + 3 },
    (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${index + 1}</v></c></row>`,
  ).join('');
  const capped = parseXlsxEntries({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Big" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${manyRows}<row r="${MAX_SHEET_ROWS + 1}"><c r="A1"><v>late</v></c><c r="BA1"><v>wide</v></c></row></sheetData></worksheet>`,
  });
  const big = capped.sheets[0]!;
  assert.equal(big.rows.length, MAX_SHEET_ROWS);
  assert.equal(big.rowCount, MAX_SHEET_ROWS);
  assert.equal(big.rows[MAX_SHEET_ROWS - 1]![0], String(MAX_SHEET_ROWS));
  assert.equal(big.colCount <= MAX_SHEET_COLS, true);
  assert.equal(big.truncated, true);

  const wideCell = parseXlsxEntries({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Wide" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="BA1"><v>2</v></c></row></sheetData></worksheet>',
  }).sheets[0]!;
  assert.equal(wideCell.colCount <= MAX_SHEET_COLS, true);
  assert.equal(wideCell.truncated, true);
  assert.equal(wideCell.rows[0]![0], '1');
});

test('parseOdsEntries reads multiple sheets, repeated columns and rows, booleans and values', () => {
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
<office:body><office:spreadsheet>
<table:table table:name="One">
<table:table-row><table:table-cell><text:p>A</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"><text:p>B</text:p></table:table-cell></table:table-row>
<table:table-row table:number-rows-repeated="2"><table:table-cell office:boolean-value="true"><text:p>TRUE</text:p></table:table-cell><table:table-cell office:value="12.5"/></table:table-row>
</table:table>
<table:table table:name="Two"><table:table-row><table:table-cell office:string-value="Hi"/></table:table-row></table:table>
</office:spreadsheet></office:body></office:document-content>`;
  const workbook = parseOdsEntries({ 'content.xml': content });
  assert.deepEqual(workbook.sheets.map((sheet) => sheet.name), ['One', 'Two']);
  const one = workbook.sheets[0]!;
  assert.deepEqual(one.rows, [
    ['A', 'B', 'B'],
    ['TRUE', '12.5'],
    ['TRUE', '12.5'],
  ]);
  assert.equal(one.rowCount, 3);
  assert.equal(one.colCount, 3);
  assert.equal(workbook.sheets[1]!.rows[0]![0], 'Hi');
  assert.deepEqual(parseOdsEntries({}).sheets, []);
});

test('parsePptxEntries follows presentation rels for slide order and reads titles, bullets, tables and notes', () => {
  const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const shape = (id: string, phType: string, paragraphs: string[], title = false) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr><p:ph type="${phType}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paragraphs
      .map((text) => `<a:p>${title ? '' : '<a:pPr lvl="0"/>'}<a:r><a:t>${text}</a:t></a:r></a:p>`)
      .join('')}</p:txBody></p:sp>`;
  const entries = {
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rIdB"/><p:sldId id="257" r:id="rIdA"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships><Relationship Id="rIdA" Target="slides/slide1.xml" Type="slide"/><Relationship Id="rIdB" Target="slides/slide2.xml" Type="slide"/></Relationships>`,
    'ppt/slides/slide1.xml': `<p:sld ${ns}><p:cSld><p:spTree>${shape('2', 'title', ['Second shown'], true)}${shape('3', 'body', ['Second bullet'])}<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Header</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Value</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>Row</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>9</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`,
    'ppt/slides/slide2.xml': `<p:sld ${ns}><p:cSld><p:spTree>${shape('2', 'title', ['First shown'], true)}${shape('3', 'body', ['Point A', 'Point B'])}</p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide2.xml.rels': `<Relationships><Relationship Id="rId1" Target="../notesSlides/notesSlide7.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide"/></Relationships>`,
    'ppt/notesSlides/notesSlide7.xml': `<p:notes ${ns}><p:cSld><p:spTree>${shape('2', 'sldNum', ['7'])}${shape('3', 'body', ['Speaker note here'])}</p:spTree></p:cSld></p:notes>`,
  };
  const presentation = parsePptxEntries(entries);
  assert.equal(presentation.slides.length, 2);
  const first = presentation.slides[0]!;
  assert.equal(first.number, 1);
  assert.equal(first.title, 'First shown');
  assert.deepEqual(first.items, [
    { kind: 'bullet', text: 'Point A', level: 0 },
    { kind: 'bullet', text: 'Point B', level: 0 },
  ]);
  assert.equal(first.notes, 'Speaker note here');
  const second = presentation.slides[1]!;
  assert.equal(second.title, 'Second shown');
  assert.ok(second.items.some((item) => item.kind === 'bullet' && item.text === 'Second bullet'));
  assert.ok(
    second.items.some(
      (item) => item.kind === 'table' && item.rows[0]?.[0] === 'Header' && item.rows[1]?.[1] === '9',
    ),
  );
  assert.equal(second.notes, undefined);
});

test('parsePptxEntries falls back to numeric slide files when presentation xml is missing', () => {
  const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const slide = (title: string) =>
    `<p:sld ${ns}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const presentation = parsePptxEntries({
    'ppt/slides/slide10.xml': slide('Ten'),
    'ppt/slides/slide2.xml': slide('Two'),
    'ppt/slides/slide1.xml': slide('One'),
  });
  assert.deepEqual(presentation.slides.map((entrySlide) => entrySlide.title), ['One', 'Two', 'Ten']);
});

test('parseOdpEntries reads slides, titles, text, lists, tables and speaker notes', () => {
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
<office:body><office:presentation>
<draw:page draw:name="page1">
<draw:frame presentation:class="title"><draw:text-box><text:p>ODP Title</text:p></draw:text-box></draw:frame>
<draw:frame presentation:class="body"><draw:text-box><text:p>ODP paragraph</text:p><text:list><text:list-item><text:p>List bullet</text:p></text:list-item></text:list></draw:text-box></draw:frame>
<table:table><table:table-row><table:table-cell><text:p>Col</text:p></table:table-cell></table:table-row></table:table>
<presentation:notes><draw:frame presentation:class="page-number"><draw:text-box><text:p>1</text:p></draw:text-box></draw:frame><draw:frame><draw:text-box><text:p>ODP notes text</text:p></draw:text-box></draw:frame></presentation:notes>
</draw:page>
</office:presentation></office:body></office:document-content>`;
  const presentation = parseOdpEntries({ 'content.xml': content });
  assert.equal(presentation.slides.length, 1);
  const slide = presentation.slides[0]!;
  assert.equal(slide.number, 1);
  assert.equal(slide.title, 'ODP Title');
  assert.ok(slide.items.some((item) => item.kind === 'paragraph' && item.text === 'ODP paragraph'));
  assert.ok(slide.items.some((item) => item.kind === 'bullet' && item.text === 'List bullet'));
  assert.ok(slide.items.some((item) => item.kind === 'table' && item.rows[0]?.[0] === 'Col'));
  assert.equal(slide.notes, 'ODP notes text');
  assert.deepEqual(parseOdpEntries({}).slides, []);
});

test('parseRtfText decodes paragraphs, escapes, Persian Unicode, skips destinations and keeps formatting', () => {
  const rtf = String.raw`{\rtf1\ansi\deff0
{\fonttbl{\f0 Arial;}}
{\colortbl;\red0\green0\blue0;}
{\stylesheet{\s0 Normal;}}
{\info{\title Secret title}}
{\*\generator Test; }
\pard Hello\par
{\b Bold} and {\i italic} and {\ul under} and \'e9 \'93quote\'94\par
Line one\line Line two\tab tabbed\par
\uc1 \u1587?\u1604?\u1575?\u1605? \u-1138? \uc2\u1575xy\par
\page After page
}`;
  const parsed = parseRtfText(rtf);
  const texts = parsed.blocks.map((block) =>
    block.kind === 'paragraph' ? block.runs.map((run) => run.text).join('') : block.kind === 'pageBreak' ? '---PAGE---' : '',
  );
  assert.ok(texts.includes('Hello'));
  assert.ok(!texts.some((line) => line.includes('Arial')));
  assert.ok(!texts.some((line) => line.includes('Secret title')));
  assert.ok(!texts.some((line) => line.includes('Test;')));
  const styled = parsed.blocks[1];
  assert.ok(styled && styled.kind === 'paragraph');
  const styledText = styled.runs.map((run) => run.text).join('');
  assert.ok(styledText.includes('é'));
  assert.ok(styledText.includes('“quote”'));
  assert.ok(styled.runs.some((run) => run.text.includes('Bold') && run.bold === true));
  assert.ok(styled.runs.some((run) => run.text.includes('italic') && run.italic === true));
  assert.ok(styled.runs.some((run) => run.text.includes('under') && run.underline === true));
  const lineBlock = parsed.blocks.find(
    (block) => block.kind === 'paragraph' && block.runs.map((run) => run.text).join('').includes('Line one'),
  );
  assert.ok(lineBlock && lineBlock.kind === 'paragraph');
  const lineText = lineBlock.runs.map((run) => run.text).join('');
  assert.ok(lineText.includes('\n'));
  assert.ok(lineText.includes('\t'));
  const persianBlock = parsed.blocks.find(
    (block) => block.kind === 'paragraph' && block.runs.map((run) => run.text).join('').includes('سلام'),
  );
  assert.ok(persianBlock && persianBlock.kind === 'paragraph');
  const persianText = persianBlock.runs.map((run) => run.text).join('');
  assert.ok(persianText.includes('سلام'));
  assert.ok(persianText.includes(String.fromCharCode(65536 - 1138)));
  assert.ok(persianText.includes('ا'));
  assert.equal(persianText.includes('xy'), false, 'uc2 skips both fallback characters');
  const pageIndex = parsed.blocks.findIndex((block) => block.kind === 'pageBreak');
  assert.ok(pageIndex >= 0);
  const afterPage = parsed.blocks[pageIndex + 1];
  assert.ok(afterPage && afterPage.kind === 'paragraph' && afterPage.runs.map((run) => run.text).join('').includes('After page'));
});

// ---------------------------------------------------------------------------
// 3. Live mock server: real binary sample documents
// ---------------------------------------------------------------------------

const port = 56000 + Math.floor(Math.random() * 2000);
const base = `http://127.0.0.1:${port}`;
const headers = { Authorization: 'Bearer mock-token-4311' };
let server: ChildProcess | null = null;

async function waitForServer(): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/state`, { headers });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

function unzipEntries(buffer: Buffer): Record<string, string> {
  const entries: Record<string, string> = {};
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const flags = buffer.readUInt16LE(offset + 6);
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    assert.equal((flags & 0x08) !== 0, false, 'no data descriptors in the generated ZIP');
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const dataStart = offset + 30 + nameLength + extraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const raw = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed) : null;
    assert.ok(raw, `supported compression method for ${name}`);
    entries[name] = raw.toString('utf8');
    offset = dataStart + compressedSize;
  }
  return entries;
}

interface LibraryEntry {
  id: string;
  title: string;
  type: string;
  artifact: Artifact;
}

async function artifactList(): Promise<LibraryEntry[]> {
  const response = await fetch(`${base}/api/artifacts`, { headers });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { artifacts?: LibraryEntry[] } | LibraryEntry[];
  return Array.isArray(body) ? body : body.artifacts ?? [];
}

async function fetchArtifact(artifact: Artifact): Promise<{ bytes: Buffer; contentType: string | null; contentLength: string | null }> {
  const response = await fetch(`${base}${artifact.url}`, { headers });
  assert.equal(response.status, 200, artifact.name);
  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    bytes,
    contentType: response.headers.get('content-type'),
    contentLength: response.headers.get('content-length'),
  };
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  await waitForServer();
});

after(() => {
  server?.kill();
});

test('mock server serves the five sample documents as binary content with proper headers', async () => {
  const list = await artifactList();
  const byName = new Map(list.map((entry) => [entry.artifact.name, entry]));
  for (const name of [
    'quarterly-summary.pdf',
    'project-brief.docx',
    'budget-2027.xlsx',
    'roadmap-deck.pptx',
    'meeting-notes.md',
  ]) {
    assert.ok(byName.has(name), `library has ${name}`);
  }

  const pdfEntry = byName.get('quarterly-summary.pdf')!;
  assert.equal(pdfEntry.title, 'Quarterly Summary');
  const pdf = await fetchArtifact(pdfEntry.artifact);
  assert.ok(pdf.contentType?.includes('application/pdf'));
  assert.equal(pdf.contentLength, String(pdf.bytes.length));
  assert.equal(pdf.bytes.subarray(0, 8).toString('latin1'), '%PDF-1.4');
  const pdfText = pdf.bytes.toString('latin1');
  assert.ok(pdfText.includes('%%EOF'));
  assert.ok(pdfText.includes('(Quarterly Summary) Tj'));
  assert.ok(pdfText.includes('(Highlights) Tj'));

  const docxEntry = byName.get('project-brief.docx')!;
  assert.equal(docxEntry.title, 'Project Brief');
  const docx = await fetchArtifact(docxEntry.artifact);
  assert.equal(docx.bytes.subarray(0, 4).toString('hex'), '504b0304');
  assert.equal(docx.contentLength, String(docx.bytes.length));
  const docxEntries = unzipEntries(docx.bytes);
  assert.ok(docxEntries['word/document.xml']?.includes('گزارش خلاصه پروژه و مراحل بعدی'));
  const parsedDocx = parseDocxEntries(docxEntries);
  assert.ok(parsedDocx.blocks.some((block) => block.kind === 'heading' && block.text === 'Project Brief'));
  assert.ok(
    parsedDocx.blocks.some(
      (block) =>
        block.kind === 'paragraph' &&
        block.runs.some((run) => run.text.includes('گزارش خلاصه پروژه و مراحل بعدی')),
    ),
  );
  assert.equal(parsedDocx.blocks.filter((block) => block.kind === 'listItem').length, 2);
  const docxTable = parsedDocx.blocks.find((block) => block.kind === 'table');
  assert.ok(docxTable && docxTable.kind === 'table' && docxTable.rows.length === 3);
  assert.ok(parsedDocx.blocks.some((block) => block.kind === 'pageBreak'));

  const xlsxEntry = byName.get('budget-2027.xlsx')!;
  assert.equal(xlsxEntry.title, 'Budget 2027');
  const xlsx = await fetchArtifact(xlsxEntry.artifact);
  assert.equal(xlsx.bytes.subarray(0, 4).toString('hex'), '504b0304');
  const xlsxEntries = unzipEntries(xlsx.bytes);
  const parsedXlsx = parseXlsxEntries(xlsxEntries);
  assert.deepEqual(parsedXlsx.sheets.map((sheet) => sheet.name), ['Summary', 'Monthly']);
  const summary = parsedXlsx.sheets[0]!;
  assert.deepEqual(summary.rows[0], ['Category', 'Amount']);
  assert.deepEqual(summary.rows[1], ['Rent', '1200']);
  assert.deepEqual(summary.rows[3], ['Total', '1650']);
  const monthly = parsedXlsx.sheets[1]!;
  assert.deepEqual(monthly.rows.map((row) => row[0]), ['Month', 'January', 'February']);
  assert.deepEqual(monthly.rows[2], ['February', '1550']);

  const pptxEntry = byName.get('roadmap-deck.pptx')!;
  assert.equal(pptxEntry.title, 'Product Roadmap');
  const pptx = await fetchArtifact(pptxEntry.artifact);
  assert.equal(pptx.bytes.subarray(0, 4).toString('hex'), '504b0304');
  const pptxEntries = unzipEntries(pptx.bytes);
  const parsedPptx = parsePptxEntries(pptxEntries);
  assert.equal(parsedPptx.slides.length, 3);
  assert.deepEqual(
    parsedPptx.slides.map((slide) => slide.title),
    ['Product Roadmap', 'Milestones', 'Summary'],
  );
  assert.ok(parsedPptx.slides[0]!.items.some((item) => item.kind === 'bullet' && item.text === 'Launch in January'));
  assert.equal(parsedPptx.slides[0]!.notes, 'Welcome everyone to the roadmap review.');
  assert.ok(parsedPptx.slides[2]!.items.some((item) => item.kind === 'table' && item.rows[1]?.[1] === 'Launch'));

  const mdEntry = byName.get('meeting-notes.md')!;
  assert.equal(mdEntry.title, 'Meeting Notes');
  const md = await fetchArtifact(mdEntry.artifact);
  assert.notEqual(md.bytes.subarray(0, 4).toString('hex'), '504b0304', 'md is plain UTF-8, not a zip');
  assert.ok(md.contentType?.includes('text/markdown'));
  assert.equal(md.contentLength, String(md.bytes.length));
  assert.ok(md.bytes.toString('utf8').startsWith('# Meeting Notes'));
});

test('mock server seeds the sample documents into a chat message with attachments', async () => {
  const response = await fetch(`${base}/api/state`, { headers });
  assert.equal(response.status, 200);
  const state = (await response.json()) as {
    messages: Array<{ role: string; attachments?: Array<{ name: string; url: string }> }>;
  };
  const message = state.messages.find(
    (entry) => entry.role === 'assistant' && (entry.attachments ?? []).some((a) => a.name === 'quarterly-summary.pdf'),
  );
  assert.ok(message, 'sample document message exists in the main chat');
  assert.deepEqual(
    (message.attachments ?? []).map((attachment) => attachment.name).sort(),
    ['budget-2027.xlsx', 'meeting-notes.md', 'project-brief.docx', 'quarterly-summary.pdf', 'roadmap-deck.pptx'].sort(),
  );
  const mdResponse = await fetch(`${base}${message.attachments!.find((a) => a.name === 'meeting-notes.md')!.url}`, { headers });
  assert.equal(mdResponse.status, 200);
  const mdText = await mdResponse.text();
  assert.ok(mdText.includes('# Meeting Notes'));
  assert.ok(mdText.includes('**Launch date**'));
  assert.ok(mdText.includes('`npm run mock`'));
  assert.ok(mdText.includes('گزارش جلسه امروز آماده شد و مراحل بعدی مشخص است.'));
});
