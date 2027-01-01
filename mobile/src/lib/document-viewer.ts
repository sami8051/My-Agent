// Typed bridge to the Android DocumentViewer module and pure helpers shared by
// Chat, Library and the artifact screen (TASK-DOCS-VIEWER 2C).
// No static React Native import: the pure helpers run in Node tests too.

import type { Artifact } from '../api/types';

declare const require: ((moduleName: string) => unknown) | undefined;

export interface PdfPageInfo {
  index: number;
  width: number;
  height: number;
}

export interface PdfInfo {
  pageCount: number;
  pages: PdfPageInfo[];
}

export interface RenderedPdfPage {
  uri: string;
  width: number;
  height: number;
}

interface NativeDocumentViewer {
  inspectPdf(localUri: string): Promise<PdfInfo>;
  renderPdfPage(localUri: string, pageIndex: number, targetWidth: number): Promise<RenderedPdfPage>;
  readZipTextEntries(localUri: string, prefixes: string[], maxTotalBytes: number): Promise<Record<string, string>>;
  clearPdfCache(): Promise<boolean>;
}

function nativeModule(): NativeDocumentViewer | null {
  try {
    if (typeof require !== 'function') return null;
    const reactNative = require('react-native') as {
      NativeModules?: { DocumentViewer?: NativeDocumentViewer };
    };
    return reactNative?.NativeModules?.DocumentViewer ?? null;
  } catch {
    return null;
  }
}

export function isNativeDocumentViewerAvailable(): boolean {
  return nativeModule() !== null;
}

function requireModule(): NativeDocumentViewer {
  const module = nativeModule();
  if (!module) {
    throw new Error('The document viewer is not available on this phone. Open the file in another app.');
  }
  return module;
}

export async function inspectPdf(localUri: string): Promise<PdfInfo> {
  return requireModule().inspectPdf(localUri);
}

export async function renderPdfPage(localUri: string, pageIndex: number, targetWidth: number): Promise<RenderedPdfPage> {
  return requireModule().renderPdfPage(localUri, pageIndex, targetWidth);
}

export async function readZipTextEntries(
  localUri: string,
  prefixes: string[],
  maxTotalBytes = 8 * 1024 * 1024,
): Promise<Record<string, string>> {
  return requireModule().readZipTextEntries(localUri, prefixes, maxTotalBytes);
}

export async function clearPdfCache(): Promise<boolean> {
  const module = nativeModule();
  if (!module) return false;
  try {
    return await module.clearPdfCache();
  } catch {
    return false;
  }
}

export interface ArtifactRouteParams {
  pathname: '/artifact';
  params: {
    id: string;
    title: string;
    name: string;
    mimeType: string;
    size: string;
    url: string;
  };
}

/** Route parameters for the in-app artifact viewer, used by Chat and Library. */
export function artifactRouteParams(artifact: Artifact, title?: string): ArtifactRouteParams {
  const shownTitle = (title ?? '').trim() || artifact.name || 'File';
  return {
    pathname: '/artifact',
    params: {
      id: artifact.id,
      title: shownTitle,
      name: artifact.name,
      mimeType: artifact.mimeType || 'application/octet-stream',
      size: String(Number.isFinite(artifact.size) ? artifact.size : 0),
      url: artifact.url,
    },
  };
}

/** Pretty-prints JSON text; invalid JSON is returned unchanged with valid: false. */
export function formatJsonPreview(raw: string): { formatted: string; valid: boolean } {
  const text = raw ?? '';
  if (!text.trim()) return { formatted: text, valid: false };
  try {
    const parsed: unknown = JSON.parse(text);
    return { formatted: JSON.stringify(parsed, null, 2), valid: true };
  } catch {
    return { formatted: text, valid: false };
  }
}
