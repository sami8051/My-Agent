// Local hybrid agentic RAG: structure-aware Markdown/Persian/English chunking,
// deterministic query rewriting, BM25 + heading match + phrase boost, relevance grading
// and citations. Every table row is scoped by profile_id.

import { randomUUID } from 'node:crypto';
import { AppError, isPlainObject } from './checks.mjs';
import { checkProfileId, nowMs, safeJsonParse, txn, byteLength, ensureColumn } from './lc-common.mjs';
import { LANGCHAIN_SCHEMA } from './lc-schema.mjs';
import { normalizeText, tokenize } from './memory-layers.mjs';

export const MAX_DOCS_PER_PROFILE = 500;
export const MAX_DOC_BYTES = 2097152;
export const DEFAULT_CHUNK_SIZE = 1000;
export const DEFAULT_CHUNK_OVERLAP = 100;
export const MIN_CHUNK_SIZE = 100;
export const MAX_CHUNK_SIZE = 8000;
export const MAX_CHUNKS_PER_DOC = 2000;
export const MAX_CHUNKS_PER_PROFILE = 10000;
export const MAX_CORPUS_BYTES_PER_PROFILE = 32 * 1024 * 1024;
export const MAX_SOURCE_TYPES = 20;
export const MAX_RETRIEVAL_CANDIDATES = 5000;
export const MAX_PROBE_TERMS = 64;
export const MIN_RELEVANCE_SCORE = 0;
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;

const SOURCE_TYPE_RE = /^[a-z][a-z0-9_-]{0,39}$/;

const ENGLISH_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have', 'in', 'is', 'it',
  'its', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'were', 'with', 'what', 'how', 'why',
  'when', 'where', 'which', 'who', 'will', 'can', 'do', 'does', 'did', 'not', 'but', 'if', 'then',
  'than', 'so', 'about', 'into', 'over', 'under', 'after', 'before', 'between', 'please', 'tell', 'me',
]);
const PERSIAN_STOPWORDS = new Set([
  'و', 'به', 'در', 'از', 'که', 'این', 'آن', 'را', 'با', 'برای', 'تا', 'هم', 'یا', 'بر', 'یک', 'است',
  'هست', 'بود', 'شد', 'شود', 'میشود', 'میشود', 'کن', 'کند', 'کرد', 'می', 'نمی', 'نه', 'بله', 'چه',
  'چی', 'چگونه', 'چطور', 'کجا', 'کی', 'چرا', 'اگر', 'اما', 'بلکه', 'نیز', 'هر', 'همه', 'بیشتر', 'کمتر',
  'من', 'تو', 'او', 'ما', 'شما', 'آنها', 'انها', 'خود', 'دیگر', 'بعد', 'قبل', 'روی', 'زیر', 'بین',
]);

/**
 * @param {string} token
 */
function isStopword(token) {
  return ENGLISH_STOPWORDS.has(token) || PERSIAN_STOPWORDS.has(token);
}

/**
 * @param {unknown} value
 * @param {string} field
 * @param {number} max
 */
function checkText(value, field, max) {
  if (typeof value !== 'string') throw new AppError(400, `${field} must be text, 1 to ${max} characters.`);
  const text = value.trim();
  if (text === '' || text.length > max) throw new AppError(400, `${field} must be text, 1 to ${max} characters.`);
  if (/[\u0000-\u001F\u007F]/.test(text)) throw new AppError(400, `${field} must not have control characters.`);
  return text;
}

/**
 * Flush a paragraph block into the block list.
 * @param {Array<{ heading: string, text: string }>} blocks
 * @param {string} heading
 * @param {string[]} lines
 */
function flushParagraph(blocks, heading, lines) {
  const text = lines.join('\n').trim();
  if (text !== '') blocks.push({ heading, text });
  lines.length = 0;
}

/**
 * Split one long paragraph into sentence/word-safe pieces no longer than maxLen.
 * @param {string} text
 * @param {number} maxLen
 * @returns {string[]}
 */
function splitLongText(text, maxLen) {
  const sentences = text.split(/(?<=[.!?؟۔;؛:])\s+|\n+/).map((part) => part.trim()).filter((part) => part !== '');
  /** @type {string[]} */
  const pieces = [];
  let current = '';
  for (const sentence of sentences.length > 0 ? sentences : [text]) {
    if (sentence.length > maxLen) {
      if (current !== '') {
        pieces.push(current);
        current = '';
      }
      const words = sentence.split(/\s+/).filter((word) => word !== '');
      let line = '';
      for (const word of words) {
        if (word.length > maxLen) {
          if (line !== '') {
            pieces.push(line);
            line = '';
          }
          for (let index = 0; index < word.length; index += maxLen) {
            pieces.push(word.slice(index, index + maxLen));
          }
          continue;
        }
        const candidate = line === '' ? word : `${line} ${word}`;
        if (candidate.length <= maxLen) line = candidate;
        else {
          if (line !== '') pieces.push(line);
          line = word;
        }
      }
      if (line !== '') pieces.push(line);
      continue;
    }
    const candidate = current === '' ? sentence : `${current} ${sentence}`;
    if (candidate.length <= maxLen) current = candidate;
    else {
      if (current !== '') pieces.push(current);
      current = sentence;
    }
  }
  if (current !== '') pieces.push(current);
  return pieces.length > 0 ? pieces : [text.slice(0, maxLen)];
}

/**
 * Structure-aware chunking by Markdown headings and paragraphs. Safe for English and
 * Persian text; long paragraphs split on sentence and word boundaries.
 * @param {string} content
 * @param {{ chunkSize?: number, chunkOverlap?: number }} [options]
 * @returns {Array<{ heading: string, content: string }>}
 */
export function chunkDocumentContent(content, options = {}) {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const chunkOverlap = options.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP;
  const normalized = content.replace(/\r\n?/g, '\n');
  /** @type {Array<{ heading: string, text: string }>} */
  const blocks = [];
  let heading = '';
  /** @type {string[]} */
  let lines = [];
  let inFence = false;
  for (const line of normalized.split('\n')) {
    const trimmed = line.trim();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      lines.push(line);
      continue;
    }
    if (!inFence) {
      const headingMatch = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (headingMatch !== null) {
        flushParagraph(blocks, heading, lines);
        heading = headingMatch[2].trim();
        continue;
      }
      if (trimmed === '') {
        flushParagraph(blocks, heading, lines);
        continue;
      }
    }
    lines.push(line);
  }
  flushParagraph(blocks, heading, lines);
  if (blocks.length === 0) blocks.push({ heading, text: normalized.trim() });

  /** @type {Array<{ heading: string, content: string }>} */
  const chunks = [];
  let previousBody = '';
  let current = null;
  const finalize = () => {
    if (current === null) return;
    const body = current.body.trim();
    if (body !== '') {
      let chunkBody = body;
      if (chunkOverlap > 0 && previousBody !== '') {
        let tail = previousBody.slice(-chunkOverlap);
        const spaceIndex = tail.search(/\s/);
        if (spaceIndex > 0 && spaceIndex < tail.length - 1) tail = tail.slice(spaceIndex + 1);
        if (tail.trim() !== '' && tail.length + 1 + chunkBody.length <= chunkSize) {
          chunkBody = `${tail.trim()}\n${chunkBody}`;
        }
      }
      chunks.push({ heading: current.heading, content: chunkBody });
      previousBody = body;
    }
    current = null;
  };
  const addBody = (chunkHeading, body) => {
    if (current !== null && current.heading === chunkHeading
      && current.body.length + 2 + body.length <= chunkSize) {
      current.body = `${current.body}\n\n${body}`;
      return;
    }
    finalize();
    current = { heading: chunkHeading, body };
  };

  for (const block of blocks) {
    if (block.text.length <= chunkSize) {
      addBody(block.heading, block.text);
    } else {
      finalize();
      for (const piece of splitLongText(block.text, Math.max(1, chunkSize - Math.min(chunkOverlap, Math.floor(chunkSize / 2))))) {
        addBody(block.heading, piece);
      }
    }
  }
  finalize();
  if (chunks.length === 0) chunks.push({ heading, content: normalized.trim().slice(0, chunkSize) });
  return chunks;
}

/**
 * Deterministic query rewrite: normalized base query plus keyword variants for English
 * and Persian (stopword removal, simple suffix stripping).
 * @param {string} query
 * @returns {string[]}
 */
export function rewriteQuery(query) {
  if (typeof query !== 'string') return [];
  const base = normalizeText(query).replace(/\s+/g, ' ').trim();
  if (base === '') return [];
  const variants = [base];
  const tokens = tokenize(base);
  if (tokens.length === 0) return variants;
  const meaningful = tokens.filter((token) => !isStopword(token));
  const keywords = meaningful.length > 0 ? meaningful : tokens;
  const keywordText = keywords.join(' ');
  if (keywordText !== base && !variants.includes(keywordText)) variants.push(keywordText);
  const stemmed = keywords.map((token) => {
    if (/^[a-z0-9]+$/.test(token)) {
      if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
      if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
      if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
      return token;
    }
    if (token.length > 4 && token.endsWith('های')) return token.slice(0, -3);
    if (token.length > 4 && token.endsWith('ها')) return token.slice(0, -2);
    if (token.length > 3 && token.endsWith('ی')) return token.slice(0, -1);
    return token;
  });
  const stemmedText = stemmed.join(' ');
  if (stemmedText !== '' && stemmedText !== base && !variants.includes(stemmedText)) variants.push(stemmedText);
  return variants;
}

/**
 * @param {string} content
 * @param {string[]} terms
 * @param {number} [max]
 */
function makeExcerpt(content, terms, max = 320) {
  const flat = content.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const lower = flat.toLowerCase();
  let hit = -1;
  for (const term of terms) {
    if (term === '') continue;
    const index = lower.indexOf(term.toLowerCase());
    if (index !== -1 && (hit === -1 || index < hit)) hit = index;
  }
  if (hit === -1 || hit < 80) {
    return `${flat.slice(0, max - 1).trimEnd()}…`;
  }
  const start = Math.max(0, hit - 80);
  const end = Math.min(flat.length, start + max - 2);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

/**
 * @param {any} row
 */
function rowToDocument(row) {
  return {
    id: row.id,
    profileId: row.profile_id,
    title: row.title,
    sourceType: row.source_type,
    sourceRef: row.source_ref ?? null,
    contentBytes: row.content_bytes,
    chunkSize: row.chunk_size,
    chunkOverlap: row.chunk_overlap,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    chunkCount: row.chunk_count ?? undefined,
  };
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} store
 */
export function createAgenticRagService(options = {}) {
  const { store } = options;
  const maxChunksPerProfile = Number.isInteger(options.maxChunksPerProfile) && options.maxChunksPerProfile > 0
    ? Math.min(options.maxChunksPerProfile, MAX_CHUNKS_PER_PROFILE)
    : MAX_CHUNKS_PER_PROFILE;
  const maxCorpusBytesPerProfile = Number.isInteger(options.maxCorpusBytesPerProfile) && options.maxCorpusBytesPerProfile > 0
    ? Math.min(options.maxCorpusBytesPerProfile, MAX_CORPUS_BYTES_PER_PROFILE)
    : MAX_CORPUS_BYTES_PER_PROFILE;
  const db = store.db;
  db.exec(LANGCHAIN_SCHEMA);
  ensureColumn(db, 'lc_rag_chunks', 'normalized_content', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'lc_rag_chunks', 'heading_tokens_json', "TEXT NOT NULL DEFAULT '[]'");
  // Backfill normalized text once for chunks written by older versions so retrieval
  // never has to normalize full content during a query.
  const legacyChunks = db.prepare(
    "SELECT id, profile_id, heading, content FROM lc_rag_chunks WHERE normalized_content = ''"
  ).all();
  if (legacyChunks.length > 0) {
    const updateLegacy = db.prepare(
      'UPDATE lc_rag_chunks SET normalized_content = ?, heading_tokens_json = ? WHERE id = ? AND profile_id = ?'
    );
    txn(db, () => {
      for (const row of legacyChunks) {
        const normalized = normalizeText(`${row.heading} ${row.content}`).replace(/\s+/g, ' ').trim();
        const headingTokens = [...new Set(tokenize(row.heading))];
        updateLegacy.run(normalized, JSON.stringify(headingTokens), row.id, row.profile_id);
      }
    });
  }

  /**
   * @param {string} profile
   * @param {string} docId
   */
  function docWithChunkCount(profile, docId) {
    const row = db.prepare(
      `SELECT d.*, (SELECT COUNT(*) FROM lc_rag_chunks c WHERE c.doc_id = d.id AND c.profile_id = d.profile_id) AS chunk_count
       FROM lc_rag_docs d WHERE d.id = ? AND d.profile_id = ?`
    ).get(docId, profile);
    if (!row) return null;
    const doc = rowToDocument(row);
    return doc;
  }

  /**
   * Index or replace one document. Content is chunked by Markdown headings and paragraphs.
   * @param {unknown} profileId
   * @param {Record<string, unknown>} input
   */
  function indexDocument(profileId, input) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(input)) throw new AppError(400, 'Document input must be an object.');
    const allowed = ['title', 'sourceType', 'sourceRef', 'content', 'chunkSize', 'chunkOverlap', 'docId'];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    const title = checkText(input.title, 'title', 200);
    let sourceType = 'note';
    if (input.sourceType !== undefined && input.sourceType !== null) {
      if (typeof input.sourceType !== 'string' || !SOURCE_TYPE_RE.test(input.sourceType)) {
        throw new AppError(400, 'sourceType must be a lowercase word: letters, numbers, "_" or "-", 1 to 40 characters.');
      }
      sourceType = input.sourceType;
    }
    let sourceRef = null;
    if (input.sourceRef !== undefined && input.sourceRef !== null) {
      if (typeof input.sourceRef !== 'string') throw new AppError(400, 'sourceRef must be text, 1 to 500 characters.');
      const text = input.sourceRef.trim();
      if (text === '' || text.length > 500) throw new AppError(400, 'sourceRef must be text, 1 to 500 characters.');
      if (/[\u0000-\u001F\u007F]/.test(text)) throw new AppError(400, 'sourceRef must not have control characters.');
      sourceRef = text;
    }
    if (typeof input.content !== 'string' || input.content.trim() === '') {
      throw new AppError(400, 'content is required: text, 1 byte to 2 MiB.');
    }
    const contentBytes = byteLength(input.content);
    if (contentBytes > MAX_DOC_BYTES) throw new AppError(413, 'content must be at most 2 MiB.');
    const chunkSize = input.chunkSize === undefined || input.chunkSize === null ? DEFAULT_CHUNK_SIZE : input.chunkSize;
    if (!Number.isInteger(chunkSize) || chunkSize < MIN_CHUNK_SIZE || chunkSize > MAX_CHUNK_SIZE) {
      throw new AppError(400, `chunkSize must be a whole number from ${MIN_CHUNK_SIZE} to ${MAX_CHUNK_SIZE}.`);
    }
    const chunkOverlap = input.chunkOverlap === undefined || input.chunkOverlap === null
      ? Math.min(DEFAULT_CHUNK_OVERLAP, chunkSize - 1)
      : input.chunkOverlap;
    if (!Number.isInteger(chunkOverlap) || chunkOverlap < 0 || chunkOverlap >= chunkSize || chunkOverlap > 2000) {
      throw new AppError(400, 'chunkOverlap must be a whole number, 0 or more and less than chunkSize (at most 2000).');
    }
    let requestedId = null;
    if (input.docId !== undefined && input.docId !== null) {
      requestedId = checkText(input.docId, 'docId', 80);
    }

    const at = nowMs();
    const chunks = chunkDocumentContent(input.content, { chunkSize, chunkOverlap });
    if (chunks.length > MAX_CHUNKS_PER_DOC) {
      throw new AppError(413, `A document can have at most ${MAX_CHUNKS_PER_DOC} chunks; use a larger chunkSize.`);
    }
    try {
      return txn(db, () => {
        let existing = null;
        if (requestedId !== null) {
          existing = db.prepare('SELECT * FROM lc_rag_docs WHERE id = ? AND profile_id = ?').get(requestedId, profile) ?? null;
        } else if (sourceRef !== null) {
          existing = db.prepare(
            'SELECT * FROM lc_rag_docs WHERE profile_id = ? AND source_ref = ? ORDER BY updated_at_ms DESC, rowid DESC LIMIT 1'
          ).get(profile, sourceRef) ?? null;
        }
        if (existing === null) {
          const countRow = db.prepare('SELECT COUNT(*) AS n FROM lc_rag_docs WHERE profile_id = ?').get(profile);
          if ((countRow ? countRow.n : 0) >= MAX_DOCS_PER_PROFILE) {
            throw new AppError(409, `A profile can have at most ${MAX_DOCS_PER_PROFILE} RAG documents.`);
          }
        }
        const existingBytes = existing ? existing.content_bytes : 0;
        const existingChunkRow = existing
          ? db.prepare('SELECT COUNT(*) AS n FROM lc_rag_chunks WHERE profile_id = ? AND doc_id = ?').get(profile, existing.id)
          : null;
        const existingChunks = existingChunkRow ? existingChunkRow.n : 0;
        const corpusRow = db.prepare(
          'SELECT COALESCE(SUM(content_bytes), 0) AS bytes FROM lc_rag_docs WHERE profile_id = ?'
        ).get(profile);
        const chunkCountRow = db.prepare('SELECT COUNT(*) AS n FROM lc_rag_chunks WHERE profile_id = ?').get(profile);
        const nextBytes = (corpusRow ? corpusRow.bytes : 0) - existingBytes + contentBytes;
        const nextChunks = (chunkCountRow ? chunkCountRow.n : 0) - existingChunks + chunks.length;
        if (nextBytes > maxCorpusBytesPerProfile) {
          throw new AppError(413, `A profile can store at most ${maxCorpusBytesPerProfile} bytes of RAG documents.`);
        }
        if (nextChunks > maxChunksPerProfile) {
          throw new AppError(409, `A profile can have at most ${maxChunksPerProfile} RAG chunks.`);
        }
        if (existing === null) {
          const id = requestedId ?? randomUUID();
          const finalRef = sourceRef;
          db.prepare(
            `INSERT INTO lc_rag_docs
               (id, profile_id, title, source_type, source_ref, content, content_bytes, chunk_size, chunk_overlap,
                created_at_ms, updated_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(id, profile, title, sourceType, finalRef, input.content, contentBytes, chunkSize, chunkOverlap, at, at);
          insertChunks(profile, id, chunks, at);
          return docWithChunkCount(profile, id);
        }
        const docId = existing.id;
        const finalRef = sourceRef !== null ? sourceRef : (existing.source_ref ?? null);
        db.prepare('DELETE FROM lc_rag_chunks WHERE doc_id = ? AND profile_id = ?').run(docId, profile);
        db.prepare(
          `UPDATE lc_rag_docs
           SET title = ?, source_type = ?, source_ref = ?, content = ?, content_bytes = ?,
               chunk_size = ?, chunk_overlap = ?, updated_at_ms = ?
           WHERE id = ? AND profile_id = ?`
        ).run(title, sourceType, finalRef, input.content, contentBytes, chunkSize, chunkOverlap, at, docId, profile);
        insertChunks(profile, docId, chunks, at);
        return docWithChunkCount(profile, docId);
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err && typeof err.message === 'string' && /UNIQUE constraint failed/i.test(err.message)) {
        throw new AppError(409, 'A document with this id already exists.');
      }
      throw err;
    }
  }

  /**
   * @param {string} profile
   * @param {string} docId
   * @param {Array<{ heading: string, content: string }>} chunks
   * @param {number} at
   */
  function insertChunks(profile, docId, chunks, at) {
    const insertChunk = db.prepare(
      `INSERT INTO lc_rag_chunks
         (id, doc_id, profile_id, chunk_index, heading, content, tokens_json, token_count,
          normalized_content, heading_tokens_json, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    chunks.forEach((chunk, index) => {
      const text = `${chunk.heading} ${chunk.content}`;
      const tokens = tokenize(text);
      /** @type {Record<string, number>} */
      const frequencies = Object.create(null);
      for (const token of tokens) frequencies[token] = (frequencies[token] ?? 0) + 1;
      const normalized = normalizeText(text).replace(/\s+/g, ' ').trim();
      const headingTokens = [...new Set(tokenize(chunk.heading))];
      insertChunk.run(
        randomUUID(), docId, profile, index, chunk.heading, chunk.content,
        JSON.stringify(frequencies), tokens.length, normalized, JSON.stringify(headingTokens), at
      );
    });
  }

  /**
   * @param {unknown} profileId
   */
  function listDocuments(profileId) {
    const profile = checkProfileId(profileId);
    const rows = db.prepare(
      `SELECT d.*, (SELECT COUNT(*) FROM lc_rag_chunks c WHERE c.doc_id = d.id AND c.profile_id = d.profile_id) AS chunk_count
       FROM lc_rag_docs d WHERE d.profile_id = ? ORDER BY d.updated_at_ms DESC, d.rowid DESC`
    ).all(profile);
    return rows.map(rowToDocument);
  }

  /**
   * Delete one document and its chunks.
   * @param {unknown} profileId
   * @param {unknown} docId
   */
  function deleteDocument(profileId, docId) {
    const profile = checkProfileId(profileId);
    if (typeof docId !== 'string' || docId.trim() === '') throw new AppError(400, 'docId is required.');
    const id = docId.trim();
    return txn(db, () => {
      const row = db.prepare('SELECT id FROM lc_rag_docs WHERE id = ? AND profile_id = ?').get(id, profile);
      if (!row) throw new AppError(404, 'Document not found.');
      db.prepare('DELETE FROM lc_rag_chunks WHERE doc_id = ? AND profile_id = ?').run(id, profile);
      db.prepare('DELETE FROM lc_rag_docs WHERE id = ? AND profile_id = ?').run(id, profile);
      return { ok: true, docId: id, deleted: true };
    });
  }

  /**
   * Hybrid retrieval with BM25, heading match, phrase boost, grading and citations.
   * @param {unknown} profileId
   * @param {{ query?: unknown, topK?: unknown, sourceTypes?: unknown, rewriteQueries?: unknown }} input
   */
  function retrieve(profileId, input) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(input)) throw new AppError(400, 'Retrieve input must be an object.');
    const allowed = ['query', 'topK', 'sourceTypes', 'rewriteQueries'];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    if (typeof input.query !== 'string' || input.query.trim() === '') {
      throw new AppError(400, 'query is required: text, 1 to 2000 characters.');
    }
    if (input.query.length > 2000) throw new AppError(400, 'query must be at most 2000 characters.');
    const query = input.query.trim();
    let topK = 5;
    if (input.topK !== undefined && input.topK !== null) {
      if (!Number.isInteger(input.topK) || input.topK < 1 || input.topK > 50) {
        throw new AppError(400, 'topK must be a whole number from 1 to 50.');
      }
      topK = input.topK;
    }
    let sourceTypes = null;
    if (input.sourceTypes !== undefined && input.sourceTypes !== null) {
      if (!Array.isArray(input.sourceTypes) || input.sourceTypes.length === 0 || input.sourceTypes.length > MAX_SOURCE_TYPES) {
        throw new AppError(400, `sourceTypes must be a non-empty array of at most ${MAX_SOURCE_TYPES} source type names.`);
      }
      const unique = [];
      const seen = new Set();
      for (const entry of input.sourceTypes) {
        if (typeof entry !== 'string') throw new AppError(400, 'sourceTypes must contain source type names.');
        const name = entry.trim();
        if (!SOURCE_TYPE_RE.test(name)) {
          throw new AppError(400, 'sourceType must be a lowercase word: letters, numbers, "_" or "-", 1 to 40 characters.');
        }
        if (seen.has(name)) continue;
        seen.add(name);
        unique.push(name);
      }
      if (unique.length === 0) throw new AppError(400, 'sourceTypes must be a non-empty array of source type names.');
      sourceTypes = unique;
    }
    let useRewrites = true;
    if (input.rewriteQueries !== undefined) {
      if (typeof input.rewriteQueries !== 'boolean') throw new AppError(400, 'rewriteQueries must be true or false.');
      useRewrites = input.rewriteQueries;
    }

    const variants = useRewrites ? rewriteQuery(query) : [normalizeText(query).replace(/\s+/g, ' ').trim()];
    const baseNormalized = normalizeText(query).replace(/\s+/g, ' ').trim();
    const rawBaseTokens = tokenize(baseNormalized);
    const meaningfulBase = rawBaseTokens.filter((token) => !isStopword(token));
    const baseTerms = [...new Set(meaningfulBase.length > 0 ? meaningfulBase : rawBaseTokens)].slice(0, MAX_PROBE_TERMS);
    /** @type {Map<string, number>} */
    const termWeights = new Map();
    for (const term of baseTerms) termWeights.set(term, 1);
    if (useRewrites) {
      for (const variant of variants) {
        for (const token of tokenize(variant)) {
          if (!termWeights.has(token) && termWeights.size < MAX_PROBE_TERMS) termWeights.set(token, 0.5);
        }
      }
    }
    const probeTerms = [...termWeights.keys()];

    const clauses = ['c.profile_id = ?'];
    const params = [profile];
    if (sourceTypes !== null) {
      clauses.push(`d.source_type IN (${sourceTypes.map(() => '?').join(', ')})`);
      params.push(...sourceTypes);
    }
    const rows = db.prepare(
      `SELECT c.id, c.doc_id, c.profile_id, c.chunk_index, c.heading, c.content,
              c.tokens_json, c.token_count, c.normalized_content, c.heading_tokens_json,
              d.title, d.source_type, d.source_ref
       FROM lc_rag_chunks c
       JOIN lc_rag_docs d ON d.id = c.doc_id AND d.profile_id = c.profile_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY c.doc_id ASC, c.chunk_index ASC
       LIMIT ?`
    ).all(...params, MAX_RETRIEVAL_CANDIDATES);
    if (rows.length === 0 || probeTerms.length === 0) return [];

    const parsedChunks = rows.map((row) => {
      const parsed = safeJsonParse(row.tokens_json, {});
      const frequencies = new Map();
      if (isPlainObject(parsed)) {
        for (const key of Object.keys(parsed)) {
          const value = parsed[key];
          if (typeof value === 'number' && Number.isFinite(value) && value > 0) frequencies.set(key, value);
        }
      }
      const storedHeading = safeJsonParse(row.heading_tokens_json, []);
      const headingTokens = new Set(Array.isArray(storedHeading)
        ? storedHeading.filter((token) => typeof token === 'string')
        : []);
      return {
        row,
        frequencies,
        headingTokens,
        contentNormalized: typeof row.normalized_content === 'string' ? row.normalized_content : '',
      };
    });
    const chunkCount = parsedChunks.length;
    let totalLength = 0;
    for (const chunk of parsedChunks) totalLength += chunk.row.token_count;
    const avgdl = chunkCount > 0 ? totalLength / chunkCount : 1;

    /** @type {Map<string, number>} */
    const documentFrequency = new Map();
    for (const term of probeTerms) {
      let df = 0;
      for (const chunk of parsedChunks) {
        if ((chunk.frequencies.get(term) ?? 0) > 0) df += 1;
      }
      documentFrequency.set(term, df);
    }

    /** @type {Array<{ row: any, rawScore: number, grade: string, score: number }>} */
    const scored = [];
    for (const chunk of parsedChunks) {
      const dl = Math.max(1, chunk.row.token_count);
      let bm25 = 0;
      let matchedBase = 0;
      let matchedAll = 0;
      for (const term of probeTerms) {
        const weight = termWeights.get(term) ?? 1;
        const tf = chunk.frequencies.get(term) ?? 0;
        if (!(tf > 0)) continue;
        matchedAll += 1;
        if (baseTerms.includes(term)) matchedBase += 1;
        const df = documentFrequency.get(term) ?? 0;
        const idf = Math.log(1 + (chunkCount - df + 0.5) / (df + 0.5));
        const denominator = tf + BM25_K1 * (1 - BM25_B + BM25_B * (dl / avgdl));
        bm25 += weight * idf * (tf * (BM25_K1 + 1)) / denominator;
      }
      if (matchedAll === 0) continue;

      let headingMatched = 0;
      for (const term of new Set([...baseTerms, ...probeTerms])) {
        if (chunk.headingTokens.has(term)) headingMatched += 1;
      }
      const headingBoost = headingMatched > 0
        ? 0.8 * (headingMatched / Math.max(1, new Set(probeTerms).size)) + 0.4
        : 0;
      const phraseMatch = baseNormalized.length > 0
        && (baseNormalized.includes(' ') || baseNormalized.length >= 3)
        && chunk.contentNormalized.includes(baseNormalized);
      const phraseBoost = phraseMatch ? 1.5 : 0;
      const rawScore = bm25 + headingBoost + phraseBoost;
      if (!(rawScore > MIN_RELEVANCE_SCORE)) continue;

      const coverageBase = baseTerms.length > 0 ? matchedBase / baseTerms.length : 1;
      let grade = 'low';
      if (phraseMatch || (baseTerms.length > 0 && matchedBase === baseTerms.length)) grade = 'high';
      else if (coverageBase >= 0.4 || (baseTerms.length === 0 && matchedAll > 0)) grade = 'medium';
      scored.push({ row: chunk.row, rawScore, grade, score: Number(rawScore.toFixed(4)) });
    }

    scored.sort((a, b) => {
      if (b.rawScore !== a.rawScore) return b.rawScore - a.rawScore;
      if (a.row.doc_id !== b.row.doc_id) return a.row.doc_id.localeCompare(b.row.doc_id);
      return a.row.chunk_index - b.row.chunk_index;
    });

    return scored.slice(0, topK).map((entry) => ({
      docId: entry.row.doc_id,
      title: entry.row.title,
      sourceType: entry.row.source_type,
      sourceRef: entry.row.source_ref ?? null,
      chunkIndex: entry.row.chunk_index,
      heading: entry.row.heading,
      score: entry.score,
      grade: entry.grade,
      excerpt: makeExcerpt(entry.row.content, baseTerms),
    }));
  }

  return {
    indexDocument,
    listDocuments,
    deleteDocument,
    retrieve,
  };
}
