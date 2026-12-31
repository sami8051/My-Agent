// Media service: models, checks, key, uploads, jobs, workers, files and settings.
// SQLite schema version 4; files live in a folder `media` beside the data file.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AppError } from './checks.mjs';
import { createOpenRouterClient, OpenRouterError, plainOpenRouterError, validateOrigin } from './openrouter.mjs';
import {
  MAX_PICTURE_BYTES, MAX_VIDEO_BYTES, MAX_TOTAL_BYTES, MAX_UPLOAD_BYTES,
  detectMediaType, looksLikeSvg, isPictureType, isVideoType, safeFileName, serveMediaFile,
} from './media-files.mjs';
import {
  estimatePicture, estimateVideo, cleanModel, modelChoices, checkChoice, ceilUsd, formatUsd, megapixelsFor,
} from './media-prices.mjs';

export const DEFAULT_PICTURE_MODEL = 'meta/muse-image-2';
export const DEFAULT_VIDEO_MODEL = 'meta/muse-video-2';
export const DEFAULT_DAILY_LIMIT = 1;
export const DEFAULT_MONTHLY_LIMIT = 10;
export const WAITING_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_PROMPT_CHARS = 8000;
export const MAX_VIDEO_SECONDS = 300;
export const MAX_PICTURE_CONCURRENCY = 2;
export const MAX_PICTURE_INPUTS = 10;
export const POLL_DEFAULT_MS = 15000;
export const POLL_MAX_MS = 30 * 60 * 1000;
export const MAX_TOOL_PICTURE_COUNT = 4;
export const VIDEO_RESOURCE_MAX_BYTES = 60 * 1024 * 1024;
export const PICTURE_RESPONSE_MAX_BYTES = Math.ceil(MAX_PICTURE_BYTES * 4 / 3) + 2 * 1024 * 1024;
export const CANCELLED = Symbol('cancelled');

export function nowIso() {
  return new Date().toISOString();
}

export function bit(value) {
  return value ? 1 : 0;
}

/**
 * @param {string} dataFile
 */
export function mediaDirOf(dataFile) {
  return path.join(path.dirname(dataFile), 'media');
}

/**
 * Local date and month in the given time zone.
 * @param {Date | number} date
 * @param {string} timeZone
 */
export function zonedDayMonth(date, timeZone) {
  const value = date instanceof Date ? date : new Date(date);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value);
  const get = (/** @type {string} */ type) => parts.find((part) => part.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  return { day: `${year}-${month}-${day}`, month: `${year}-${month}` };
}

/**
 * @param {unknown} value
 * @param {string} name
 * @param {number} min
 * @param {number} max
 */
export function checkInteger(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new AppError(400, `${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 */
export function checkPrompt(value, { required = true } = {}) {
  if (value === undefined || value === null) {
    if (!required) return '';
    throw new AppError(400, 'prompt is required: write the picture or video in words.');
  }
  if (typeof value !== 'string') throw new AppError(400, 'prompt must be text.');
  const text = value.trim();
  const length = Array.from(text).length;
  if (required && length < 1) throw new AppError(400, 'prompt must not be empty.');
  if (length > MAX_PROMPT_CHARS) throw new AppError(400, `prompt must be at most ${MAX_PROMPT_CHARS} characters.`);
  return text;
}

/**
 * @param {unknown} kind
 */
export function checkKind(kind) {
  if (kind !== 'picture' && kind !== 'video') throw new AppError(400, 'kind must be picture or video.');
  return kind;
}

/**
 * @param {unknown} model
 */
export function checkModelId(model) {
  if (typeof model !== 'string' || model.trim() === '') throw new AppError(400, 'model must be a model id.');
  const id = model.trim();
  if (id.length > 200 || !/^[0-9A-Za-z._:/@-]+$/.test(id)) throw new AppError(400, 'model must be a model id.');
  return id;
}

/**
 * @param {Record<string, any>} body
 */
export function requestHash(body) {
  const keys = Object.keys(body).sort();
  const normalized = {};
  for (const key of keys) normalized[key] = body[key];
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

/**
 * Parse an estimate field from a confirm body: a number or null.
 * @param {unknown} value
 */
export function checkEstimateValue(value) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new AppError(400, 'estimate must be the number the owner saw, or null for an unknown price.');
  }
  return value;
}

/**
 * @param {number | null} a
 * @param {number | null} b
 */
export function sameEstimate(a, b) {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) < 1e-6;
}

/**
 * @param {number} value
 * @param {string} [msg]
 */
export function tooLarge(value, msg) {
  return new AppError(413, msg ?? `The file must be at most ${formatBytes(value)}.`);
}

/**
 * Format a byte limit for people, for example 5 GB or 15 MB.
 * @param {number} bytes
 */
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return `${bytes} bytes`;
  if (value >= 1024 * 1024 * 1024) {
    const gb = value / (1024 * 1024 * 1024);
    return Number.isInteger(gb) ? `${gb} GB` : `${Math.round(gb * 100) / 100} GB`;
  }
  if (value >= 1024 * 1024) {
    const mb = value / (1024 * 1024);
    return Number.isInteger(mb) ? `${mb} MB` : `${Math.round(mb * 100) / 100} MB`;
  }
  if (value >= 1024) {
    const kb = value / 1024;
    return Number.isInteger(kb) ? `${kb} KB` : `${Math.round(kb * 100) / 100} KB`;
  }
  if (value === 1) return '1 byte';
  return `${Math.round(value)} bytes`;
}

/**
 * Remove trailing stops and spaces before joining two sentences.
 * @param {unknown} text
 */
export function trimSentence(text) {
  return String(text ?? '').trim().replace(/[\s.]+$/, '');
}

/**
 * The one rule for money.
 * A request that was sent and has no numeric usage.cost counts with its estimate and says
 * "may have cost". Only an explicit 0, a clear 4xx refusal, or a request that was never
 * sent is free.
 * @param {{ sent?: boolean, refusal?: boolean, cost?: number | null, estimate?: number | null }} input
 */
export function moneyOutcome({ sent = true, refusal = false, cost = null, estimate = null } = {}) {
  const numericCost = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0;
  const numericEstimate = typeof estimate === 'number' && Number.isFinite(estimate) && estimate >= 0;
  if (!sent || refusal) {
    return {
      kind: 'free',
      realCost: null,
      mayHaveCost: false,
      charged: 0,
      hasNumericCost: false,
      costText: 'It costs nothing.',
    };
  }
  if (numericCost) {
    const usd = ceilUsd(cost);
    if (usd === 0) {
      return {
        kind: 'free',
        realCost: 0,
        mayHaveCost: false,
        charged: 0,
        hasNumericCost: true,
        costText: 'It costs nothing.',
      };
    }
    return {
      kind: 'paid',
      realCost: usd,
      mayHaveCost: false,
      charged: usd,
      hasNumericCost: true,
      costText: `It cost ${formatUsd(usd)} USD.`,
    };
  }
  const charged = numericEstimate ? ceilUsd(estimate) : 0;
  return {
    kind: 'unknown',
    realCost: null,
    mayHaveCost: true,
    charged,
    hasNumericCost: false,
    costText: numericEstimate
      ? `It may have cost about ${formatUsd(estimate)} USD.`
      : 'It may have cost; the price was unknown.',
  };
}

