// Files: preview kinds, delimiter parsing, version labels and edit guards.
// Routes follow ../nod/src/server/app.ts (/api/artifacts/:id, /versions, /metadata).

import { ownerName } from './bidi.ts';

export type FilePreviewKind =
  | 'pdf'
  | 'document'
  | 'spreadsheet'
  | 'slides'
  | 'table'
  | 'code'
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'other';

export interface PreviewSupport {
  available: boolean;
  missing?: string;
}

export const PDF_MISSING_TEXT =
  'PDF preview needs a PDF viewer package that is not installed. Open the file in another app instead.';
export const SLIDES_MISSING_TEXT =
  'Slide preview needs a presentation viewer package that is not installed. Open the file in another app instead.';

const CODE_EXTENSIONS =
  /\.(?:js|mjs|cjs|jsx|ts|tsx|json|jsonl|xml|yaml|yml|toml|ini|cfg|conf|css|scss|less|html|htm|sh|bash|zsh|ps1|bat|cmd|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sql|graphql|gql|lua|r|dart|vue|svelte|mdx)$/i;

const SLIDES_EXTENSIONS = /\.(?:ppt|pptx|pps|ppsx|odp|key)$/i;
const DOCUMENT_EXTENSIONS = /\.(?:docx|odt|rtf|doc)$/i;
const SPREADSHEET_EXTENSIONS = /\.(?:xlsx|ods|xls)$/i;
const TABLE_EXTENSIONS = /\.(?:csv|tsv)$/i;
const TEXT_EXTENSIONS = /\.(?:txt|md|markdown|log|rst)$/i;
const AUDIO_EXTENSIONS = /\.(?:m4a|mp3|aac|wav|ogg|oga|opus|flac|amr|3gp)$/i;

export interface DocumentViewerModeInfo {
  mode:
    | 'pdf'
    | 'docx'
    | 'odt'
    | 'rtf'
    | 'xlsx'
    | 'ods'
    | 'pptx'
    | 'odp'
    | 'markdown'
    | 'table'
    | 'html'
    | 'code'
    | 'text'
    | 'image'
    | 'video'
    | 'audio'
    | 'legacy-office'
    | 'unsupported';
  label: string;
  reason?: string;
}

const LEGACY_OFFICE_REASON =
  'Older binary Office files cannot be read inside My Agent. Open it in another app, or ask My Agent to convert it to a newer format.';
const UNSUPPORTED_REASON =
  'This file type cannot be shown inside My Agent. Open it in another app, or share it.';

function normalizedMime(mimeType: string): string {
  return ((mimeType || '').toLowerCase().split(';')[0] ?? '').trim();
}

/** An audio recording in the chat: an audio MIME type or an audio file name. */
export function isAudioFile(mimeType: string, name: string): boolean {
  const mime = normalizedMime(mimeType);
  if (mime.startsWith('audio/')) return true;
  return AUDIO_EXTENSIONS.test(name || '');
}

function isDocumentMime(mime: string): boolean {
  return (
    mime === 'application/msword' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.template' ||
    mime === 'application/vnd.oasis.opendocument.text' ||
    mime === 'application/vnd.oasis.opendocument.text-template' ||
    mime === 'application/rtf' ||
    mime === 'text/rtf' ||
    mime.includes('wordprocessingml') ||
    mime.includes('msword')
  );
}

function isSpreadsheetMime(mime: string): boolean {
  return (
    mime === 'application/vnd.ms-excel' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mime === 'application/vnd.oasis.opendocument.spreadsheet' ||
    mime === 'application/vnd.oasis.opendocument.spreadsheet-template' ||
    mime.includes('spreadsheetml') ||
    mime.includes('spreadsheet') ||
    mime.includes('excel')
  );
}

function isSlidesMime(mime: string): boolean {
  return (
    mime === 'application/vnd.ms-powerpoint' ||
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    mime === 'application/vnd.oasis.opendocument.presentation' ||
    mime === 'application/vnd.oasis.opendocument.presentation-template' ||
    mime === 'application/vnd.apple.keynote' ||
    mime.includes('presentation') ||
    mime.includes('powerpoint')
  );
}

/** Classifies a file by its MIME type and name for the preview screen. */
export function filePreviewKind(mimeType: string, name: string): FilePreviewKind {
  const mime = normalizedMime(mimeType);
  const fileName = name || '';
  if (mime === 'application/pdf' || /\.pdf$/i.test(fileName)) return 'pdf';
  if (
    DOCUMENT_EXTENSIONS.test(fileName) ||
    isDocumentMime(mime)
  ) {
    return 'document';
  }
  if (
    SPREADSHEET_EXTENSIONS.test(fileName) ||
    isSpreadsheetMime(mime)
  ) {
    return 'spreadsheet';
  }
  if (SLIDES_EXTENSIONS.test(fileName) || isSlidesMime(mime)) {
    return 'slides';
  }
  if (
    TABLE_EXTENSIONS.test(fileName) ||
    mime === 'text/csv' ||
    mime === 'text/tab-separated-values'
  ) {
    return 'table';
  }
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (isAudioFile(mime, fileName)) return 'audio';
  if (mime === 'application/json' || mime.endsWith('+json') || mime.includes('javascript') || mime.includes('xml')) {
    return 'code';
  }
  if (CODE_EXTENSIONS.test(fileName)) return 'code';
  if (mime.startsWith('text/') || TEXT_EXTENSIONS.test(fileName)) {
    if (TEXT_EXTENSIONS.test(fileName) || mime === 'text/plain' || mime === 'text/markdown') return 'text';
    return 'code';
  }
  return 'other';
}

export function isMarkdownFile(mimeType: string, name: string): boolean {
  const mime = normalizedMime(mimeType);
  if (mime === 'text/markdown' || mime === 'text/x-markdown') return true;
  return /\.(?:md|markdown)$/i.test(name || '');
}

export function isJsonFile(mimeType: string, name: string): boolean {
  const mime = normalizedMime(mimeType);
  if (mime === 'application/json' || mime.endsWith('+json')) return true;
  return /\.(?:json|jsonl)$/i.test(name || '');
}

/** The viewer the artifact screen uses for a file. */
export function documentViewerMode(mimeType: string, name: string): DocumentViewerModeInfo {
  const mime = normalizedMime(mimeType);
  const fileName = name || '';
  const lowerName = fileName.toLowerCase();

  if (/\.(?:doc)$/i.test(fileName)) {
    return { mode: 'legacy-office', label: 'Word 97–2003 document', reason: LEGACY_OFFICE_REASON };
  }
  if (/\.(?:xls)$/i.test(fileName)) {
    return { mode: 'legacy-office', label: 'Excel 97–2003 workbook', reason: LEGACY_OFFICE_REASON };
  }
  if (/\.(?:ppt|pps)$/i.test(fileName)) {
    return { mode: 'legacy-office', label: 'PowerPoint 97–2003 presentation', reason: LEGACY_OFFICE_REASON };
  }
  if (/\.(?:key)$/i.test(fileName)) {
    return { mode: 'legacy-office', label: 'Keynote presentation', reason: LEGACY_OFFICE_REASON };
  }
  if (mime === 'application/msword') {
    return { mode: 'legacy-office', label: 'Word 97–2003 document', reason: LEGACY_OFFICE_REASON };
  }
  if (mime === 'application/vnd.ms-excel') {
    return { mode: 'legacy-office', label: 'Excel 97–2003 workbook', reason: LEGACY_OFFICE_REASON };
  }
  if (mime === 'application/vnd.ms-powerpoint') {
    return { mode: 'legacy-office', label: 'PowerPoint 97–2003 presentation', reason: LEGACY_OFFICE_REASON };
  }
  if (mime === 'application/vnd.apple.keynote') {
    return { mode: 'legacy-office', label: 'Keynote presentation', reason: LEGACY_OFFICE_REASON };
  }
  if (mime === 'text/html' || /\.html?$/i.test(fileName)) {
    return { mode: 'html', label: 'Web page' };
  }
  if (mime === 'application/pdf' || /\.pdf$/i.test(fileName)) {
    return { mode: 'pdf', label: 'PDF document' };
  }
  if (
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.template' ||
    /\.docx$/i.test(fileName)
  ) {
    return { mode: 'docx', label: 'Word document' };
  }
  if (
    mime === 'application/vnd.oasis.opendocument.text' ||
    mime === 'application/vnd.oasis.opendocument.text-template' ||
    /\.odt$/i.test(fileName)
  ) {
    return { mode: 'odt', label: 'OpenDocument text' };
  }
  if (
    mime === 'application/rtf' ||
    mime === 'text/rtf' ||
    /\.rtf$/i.test(fileName)
  ) {
    return { mode: 'rtf', label: 'Rich text document' };
  }
  if (
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.template' ||
    /\.xlsx$/i.test(fileName)
  ) {
    return { mode: 'xlsx', label: 'Excel workbook' };
  }
  if (
    mime === 'application/vnd.oasis.opendocument.spreadsheet' ||
    mime === 'application/vnd.oasis.opendocument.spreadsheet-template' ||
    /\.ods$/i.test(fileName)
  ) {
    return { mode: 'ods', label: 'OpenDocument spreadsheet' };
  }
  if (
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.slideshow' ||
    /\.(?:pptx|ppsx)$/i.test(fileName)
  ) {
    return { mode: 'pptx', label: 'PowerPoint presentation' };
  }
  if (
    mime === 'application/vnd.oasis.opendocument.presentation' ||
    mime === 'application/vnd.oasis.opendocument.presentation-template' ||
    /\.odp$/i.test(fileName)
  ) {
    return { mode: 'odp', label: 'OpenDocument presentation' };
  }
  if (isMarkdownFile(mime, fileName) || lowerName.endsWith('.md')) {
    return { mode: 'markdown', label: 'Markdown document' };
  }
  if (
    mime === 'text/csv' ||
    mime === 'text/tab-separated-values' ||
    TABLE_EXTENSIONS.test(fileName)
  ) {
    return { mode: 'table', label: 'Table' };
  }
  if (mime.startsWith('image/')) return { mode: 'image', label: 'Picture' };
  if (mime.startsWith('video/')) return { mode: 'video', label: 'Video' };
  if (isAudioFile(mime, fileName)) return { mode: 'audio', label: 'Audio' };
  if (
    mime === 'application/json' ||
    mime.endsWith('+json') ||
    mime.includes('javascript') ||
    mime.includes('xml') ||
    CODE_EXTENSIONS.test(fileName)
  ) {
    return { mode: 'code', label: 'Code' };
  }
  if (mime.startsWith('text/') || TEXT_EXTENSIONS.test(fileName)) {
    return { mode: 'text', label: 'Text document' };
  }
  return { mode: 'unsupported', label: 'File', reason: UNSUPPORTED_REASON };
}

/** What the app can preview with the packages already installed. */
export function previewSupport(kind: FilePreviewKind): PreviewSupport {
  switch (kind) {
    case 'pdf':
    case 'document':
    case 'spreadsheet':
    case 'slides':
    case 'table':
    case 'code':
    case 'text':
    case 'image':
    case 'video':
    case 'audio':
      return { available: true };
    default:
      return { available: false, missing: 'This file kind has no preview in the app. Open or share it instead.' };
  }
}

/** Parses CSV or TSV text with quoted fields and doubled quotes. */
export function parseDelimited(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  if (!clean) return [];
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];
    if (quoted) {
      if (char === '"') {
        if (clean[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && clean[index + 1] === '\n') index += 1;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Drop a trailing wholly empty row from a final newline.
  const lastRow = rows[rows.length - 1];
  if (lastRow && lastRow.every((cell) => cell === '')) rows.pop();
  return rows;
}

export const VERSION_CONFLICT_MESSAGE =
  'A newer version of this file exists. Open the latest version before saving.';

/** A save is allowed only from the latest loaded version. */
export function canSaveEdit(input: {
  loadedVersion: number | null | undefined;
  latestVersion: number | null | undefined;
}): boolean {
  const latest = input.latestVersion ?? 0;
  const loaded = input.loadedVersion ?? 0;
  return latest <= loaded;
}

export function fileVersionLabel(version: number | null | undefined): string {
  const value = typeof version === 'number' && version > 0 ? version : 1;
  return `Version ${value}`;
}

export interface DeleteFileQuestion {
  title: string;
  body: string;
  cancelLabel: string;
  deleteLabel: string;
}

export function deleteFileQuestion(name: string): DeleteFileQuestion {
  const safe = (name || 'this file').trim() || 'this file';
  return {
    title: `Delete “${ownerName(safe)}”?`,
    body: 'The file and all its older versions are removed. This cannot be undone.',
    cancelLabel: 'Cancel',
    deleteLabel: 'Delete',
  };
}
