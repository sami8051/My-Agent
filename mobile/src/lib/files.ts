// Files: preview kinds, delimiter parsing, version labels and edit guards.
// Routes follow ../nod/src/server/app.ts (/api/artifacts/:id, /versions, /metadata).

import { ownerName } from './bidi.ts';

export type FilePreviewKind =
  | 'pdf'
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

const SLIDES_EXTENSIONS = /\.(?:ppt|pptx|odp|key|pps|ppsx)$/i;
const TABLE_EXTENSIONS = /\.(?:csv|tsv|xlsx|xls|ods)$/i;
const TEXT_EXTENSIONS = /\.(?:txt|md|markdown|log|rst|rtf)$/i;
const AUDIO_EXTENSIONS = /\.(?:m4a|mp3|aac|wav|ogg|oga|opus|flac|amr|3gp)$/i;

/** An audio recording in the chat: an audio MIME type or an audio file name. */
export function isAudioFile(mimeType: string, name: string): boolean {
  const mime = ((mimeType || '').toLowerCase().split(';')[0] ?? '').trim();
  if (mime.startsWith('audio/')) return true;
  return AUDIO_EXTENSIONS.test(name || '');
}

/** Classifies a file by its MIME type and name for the preview screen. */
export function filePreviewKind(mimeType: string, name: string): FilePreviewKind {
  const mime = ((mimeType || '').toLowerCase().split(';')[0] ?? '').trim();
  const fileName = name || '';
  if (mime === 'application/pdf' || /\.pdf$/i.test(fileName)) return 'pdf';
  if (
    SLIDES_EXTENSIONS.test(fileName) ||
    mime.includes('presentation') ||
    mime.includes('powerpoint') ||
    mime === 'application/vnd.oasis.opendocument.presentation'
  ) {
    return 'slides';
  }
  if (
    TABLE_EXTENSIONS.test(fileName) ||
    mime === 'text/csv' ||
    mime === 'text/tab-separated-values' ||
    mime.includes('spreadsheet') ||
    mime.includes('excel')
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

/** What the app can preview with the packages already installed. */
export function previewSupport(kind: FilePreviewKind): PreviewSupport {
  switch (kind) {
    case 'pdf':
      return { available: false, missing: PDF_MISSING_TEXT };
    case 'slides':
      return { available: false, missing: SLIDES_MISSING_TEXT };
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
