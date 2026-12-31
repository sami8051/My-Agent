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

import {
  DEFAULT_PICTURE_MODEL, DEFAULT_VIDEO_MODEL, DEFAULT_DAILY_LIMIT, DEFAULT_MONTHLY_LIMIT, WAITING_MS, UPLOAD_KEEP_MS, MAX_PROMPT_CHARS, MAX_VIDEO_SECONDS, MAX_PICTURE_CONCURRENCY, MAX_PICTURE_INPUTS, POLL_DEFAULT_MS, POLL_MAX_MS, MAX_TOOL_PICTURE_COUNT, VIDEO_RESOURCE_MAX_BYTES, PICTURE_RESPONSE_MAX_BYTES, CANCELLED, nowIso, bit, mediaDirOf, zonedDayMonth, checkInteger, checkPrompt, checkKind, checkModelId, requestHash, checkEstimateValue, sameEstimate, tooLarge, formatBytes, trimSentence, moneyOutcome,
} from './media-common.mjs';

/** Media service methods: mediaWorker. */
export const mediaPictureMethods = {
  pictureBody(row, inputUrls) {
    const choices = JSON.parse(row.choices || '{}');
    /** @type {Record<string, any>} */
    const body = { model: row.model, prompt: row.prompt };
    if (choices.size !== undefined) body.resolution = choices.size;
    if (choices.shape !== undefined) body.aspect_ratio = choices.shape;
    if (choices.format !== undefined) body.output_format = choices.format;
    if (choices.quality !== undefined) body.quality = choices.quality;
    if (inputUrls.length > 0) {
      body.input_references = inputUrls.map((url) => ({ type: 'image_url', image_url: { url } }));
    }
    return body;
  },

  pumpPictures() {
    if (this.stopping || this.pumping) return;
    this.pumping = true;
    try {
      while (this.activePictures < MAX_PICTURE_CONCURRENCY) {
        const started = this.startOnePicturePart();
        if (!started) break;
      }
    } finally {
      this.pumping = false;
    }
  },

  /**
   * Find a pending picture part on a queued/running job and start it.
   * Returns false when there is nothing to start.
   */
  startOnePicturePart() {
    const jobs = this.store.db.prepare(
      "SELECT * FROM media_jobs WHERE kind = 'picture' AND status IN ('queued', 'running') ORDER BY created_at ASC, rowid ASC"
    ).all();
    for (const job of jobs) {
      if (this.pictureSignals.has(job.id)) continue;
      let parts;
      try { parts = JSON.parse(job.parts || '[]'); } catch { continue; }
      if (!Array.isArray(parts)) continue;
      const pending = parts.find((part) => part.state === 'pending');
      if (!pending) continue;
      // Mark sending before anything leaves the process.
      const row = this.getJobRow(job.id);
      if (!row) continue;
      const claimRevision = this.store.write(() => {
        const current = this.getJobRow(job.id);
        if (!current || !['queued', 'running'].includes(current.status)) return { ok: false, revision: this.store.revision() };
        const currentParts = JSON.parse(current.parts || '[]');
        const target = currentParts.find((/** @type {any} */ part) => part.state === 'pending');
        if (!target) return { ok: false, revision: this.store.revision() };
        target.state = 'sending';
        const changes = { parts: JSON.stringify(currentParts), updated_at: nowIso() };
        if (current.status === 'queued') {
          changes.status = 'running';
          changes.started_at = nowIso();
        }
        this.updateJob(job.id, changes);
        return { ok: true, partIndex: target.index, revision: this.bump() };
      });
      if (!claimRevision.ok) continue;
      this.activePictures += 1;
      const controller = new AbortController();
      this.pictureSignals.set(job.id, controller);
      if (claimRevision.revision > 0) this.emitRevision(claimRevision.revision);
      this.notifyJob(job.id);
      this.runPicturePart(job.id, claimRevision.partIndex, controller).catch(() => {
        try {
          this.markPart(job.id, claimRevision.partIndex, {
            state: 'unknown',
            sent: true,
            error: 'The picture could not be made because of an error.',
          });
        } catch {
          // The job is already gone.
        }
      }).finally(() => {
        this.pictureSignals.delete(job.id);
        this.activePictures -= 1;
        this.pumpPictures();
      });
      return true;
    }
    return false;
  },

  /**
   * @param {string} jobId
   * @param {number} partIndex
   * @param {AbortController} controller
   */
  async runPicturePart(jobId, partIndex, controller) {
    const row = this.getJobRow(jobId);
    if (!row) return;
    const key = this.readKey();
    if (!key) {
      this.markPart(jobId, partIndex, { state: 'failed', error: 'No OpenRouter key in settings.' });
      return;
    }
    let body;
    try {
      const inputs = JSON.parse(row.inputs || '[]');
      const inputUrls = this.loadInputDataUrls(inputs);
      body = this.pictureBody(row, inputUrls);
    } catch (err) {
      const message = err instanceof AppError ? err.message : 'The picture request could not be prepared.';
      this.markPart(jobId, partIndex, { state: 'failed', error: message });
      return;
    }
    let sent = false;
    let paidCost = null;
    const costFields = () => (typeof paidCost === 'number' ? { cost: paidCost } : {});
    try {
      // The body is sent; from here on a break is unknown and never sent again.
      sent = true;
      const responseMaxBytes = Math.ceil(this.maxPictureBytes * 4 / 3) + 2 * 1024 * 1024;
      const result = await this.client.postImage({ key, body, maxBytes: responseMaxBytes, signal: controller.signal });
      // A stop aborts the request and marks the job stopped; a late answer is dropped.
      if (controller.signal.aborted) return;
      const watching = this.getJobRow(jobId);
      if (!watching || watching.status === 'stopped') return;
      paidCost = result.cost;
      const type = detectMediaType(result.bytes);
      if (looksLikeSvg(result.bytes)) {
        this.markPart(jobId, partIndex, {
          state: 'failed',
          sent: true,
          error: 'The maker sent an SVG picture. SVG is not allowed.',
          ...costFields(),
        });
        return;
      }
      if (type === null || !isPictureType(type)) {
        this.markPart(jobId, partIndex, {
          state: 'failed',
          sent: true,
          error: 'The maker sent a file that is not a picture.',
          ...costFields(),
        });
        return;
      }
      if (result.bytes.length > this.maxPictureBytes) {
        this.markPart(jobId, partIndex, {
          state: 'failed',
          sent: true,
          error: `The picture is too large (at most ${formatBytes(this.maxPictureBytes)}).`,
          ...costFields(),
        });
        return;
      }
      const fileId = randomUUID();
      const stored = await this.addFinishedFile({ id: fileId, jobId, kind: 'picture', type, bytes: result.bytes, prompt: row.prompt });
      this.markPart(jobId, partIndex, {
        state: 'done',
        sent: true,
        fileId,
        ...costFields(),
        ...(stored.warning ? { storeWarning: stored.warning } : {}),
      });
    } catch (err) {
      if (err instanceof OpenRouterError && err.aborted) {
        // Shutdown or stop: leave the part sending; a stop marks it stopped, a restart marks it unknown.
        return;
      }
      if (err instanceof OpenRouterError && typeof err.cost === 'number' && Number.isFinite(err.cost)) {
        paidCost = err.cost;
      }
      const message = plainOpenRouterError(err, key);
      const current = this.getJobRow(jobId);
      if (current && current.status === 'stopped') return;
      const costChange = costFields();
      if (err instanceof OpenRouterError && err.code === 'network') {
        this.markPart(jobId, partIndex, {
          state: 'unknown',
          sent: true,
          error: 'The connection broke after sending, so the picture may have been made.',
          ...costChange,
        });
      } else if (err instanceof OpenRouterError && (err.code === 'timeout' || err.code === 'too_large' || err.code === 'bad_json' || err.code === 'bad_answer') && sent) {
        this.markPart(jobId, partIndex, { state: 'unknown', sent: true, error: message, ...costChange });
      } else if (err instanceof OpenRouterError && err.status === 0 && err.code === 'aborted') {
        return;
      } else {
        // A clear 4xx refusal is free; a 5xx or another failure after sending may have cost.
        const clearRefusal = err instanceof OpenRouterError && err.status >= 400 && err.status < 500;
        this.markPart(jobId, partIndex, {
          state: 'failed',
          sent: true,
          ...(clearRefusal ? { refusal: true } : {}),
          error: message,
          ...costChange,
        });
      }
    }
  },

  /**
   * @param {string} jobId
   * @param {number} partIndex
   * @param {Record<string, any>} change
   */
  markPart(jobId, partIndex, change) {
    const row = this.getJobRow(jobId);
    if (!row) return;
    if (row.status === 'stopped' || row.status === 'done' || row.status === 'failed' || row.status === 'unknown') return;
    let parts;
    try { parts = JSON.parse(row.parts || '[]'); } catch { return; }
    const part = parts.find((/** @type {any} */ one) => one.index === partIndex);
    if (!part) return;
    // Do not overwrite a part changed by stop.
    if (!['sending'].includes(part.state)) return;
    Object.assign(part, change);
    const pending = parts.some((/** @type {any} */ one) => one.state === 'pending' || one.state === 'sending');
    if (pending) {
      this.updateJobNotice(jobId, { parts: JSON.stringify(parts) });
      return;
    }
    this.finalizePictureParts(row, parts);
  },

  /**
   * Apply the one money rule to every picture part.
   * @param {any} row
   * @param {any[]} parts
   */
  summarizePictureParts(row, parts) {
    const jobEstimate = row && row.estimate_known && typeof row.estimate_usd === 'number' ? row.estimate_usd : null;
    const fallbackEstimate = jobEstimate !== null && parts.length > 0 ? ceilUsd(jobEstimate / parts.length) : null;
    let numericSum = 0;
    let hasNumeric = false;
    let estimateSum = 0;
    let anyMay = false;
    for (const part of parts) {
      const outcome = moneyOutcome({
        sent: part.state === 'done' || part.state === 'unknown' || part.sent === true,
        refusal: part.refusal === true,
        cost: typeof part.cost === 'number' && Number.isFinite(part.cost) ? part.cost : null,
        estimate: typeof part.estimateUsd === 'number' && Number.isFinite(part.estimateUsd) ? part.estimateUsd : fallbackEstimate,
      });
      if (outcome.hasNumericCost) {
        hasNumeric = true;
        numericSum += outcome.realCost ?? 0;
      }
      if (outcome.kind === 'unknown') estimateSum += outcome.charged;
      if (outcome.mayHaveCost) anyMay = true;
    }
    const booked = hasNumeric || estimateSum > 0 ? ceilUsd(numericSum + estimateSum) : null;
    const chargedForText = booked ?? 0;
    let costText;
    if (anyMay) {
      costText = chargedForText > 0
        ? `It may have cost about ${formatUsd(chargedForText)} USD.`
        : 'It may have cost; the price was unknown.';
    } else if (chargedForText > 0) {
      costText = `It cost ${formatUsd(chargedForText)} USD.`;
    } else {
      costText = 'It costs nothing.';
    }
    return { booked, anyMay, hasNumeric, costText };
  },

  /**
   * End or update the whole picture job from its parts.
   * @param {any} row
   * @param {any[]} parts
   */
  finalizePictureParts(row, parts) {
    const jobId = row.id;
    const done = parts.filter((/** @type {any} */ one) => one.state === 'done');
    const unknown = parts.filter((/** @type {any} */ one) => one.state === 'unknown');
    const failed = parts.filter((/** @type {any} */ one) => one.state === 'failed');
    const summary = this.summarizePictureParts(row, parts);
    const storeWarnings = [...new Set(parts.map((/** @type {any} */ one) => one.storeWarning).filter(Boolean))];
    if (done.length > 0) {
      const notes = [];
      if (failed.length > 0) notes.push(`${failed.length} of ${parts.length} pictures failed.`);
      if (unknown.length > 0) notes.push(`${unknown.length} of ${parts.length} pictures may have been made and may have cost.`);
      if (summary.anyMay && unknown.length === 0) notes.push(`The maker did not report the exact cost. ${summary.costText}`);
      for (const warning of storeWarnings) notes.push(warning);
      this.updateJobNotice(jobId, {
        parts: JSON.stringify(parts),
        status: 'done',
        real_cost_usd: summary.booked,
        may_have_cost: summary.anyMay ? 1 : 0,
        note: notes.length > 0 ? notes.join(' ') : null,
        failure: null,
        progress: 100,
        finished_at: nowIso(),
      });
      return;
    }
    if (unknown.length > 0) {
      const detail = unknown.map((/** @type {any} */ one) => one.error).filter(Boolean)[0]
        ?? 'The connection broke after sending.';
      let sentence;
      if (summary.anyMay) {
        const costPart = summary.booked !== null && summary.booked > 0
          ? `may have cost about ${formatUsd(summary.booked)} USD`
          : 'may have cost; the price was unknown';
        sentence = `${trimSentence(detail)}. The picture may have been made and ${costPart}. It was not sent again.`;
      } else if (summary.booked !== null && summary.booked > 0) {
        sentence = `${trimSentence(detail)}. The picture may have been made and cost ${formatUsd(summary.booked)} USD. It was not sent again.`;
      } else {
        sentence = `${trimSentence(detail)}. The picture may have been made. It costs nothing. It was not sent again.`;
      }
      this.updateJobNotice(jobId, {
        parts: JSON.stringify(parts),
        status: 'unknown',
        real_cost_usd: summary.booked,
        may_have_cost: summary.anyMay ? 1 : 0,
        failure: sentence,
        finished_at: nowIso(),
      });
      return;
    }
    const details = failed.map((/** @type {any} */ one) => one.error).filter(Boolean);
    const sentence = `The picture could not be made: ${trimSentence(details[0] ?? 'the maker refused it')}. ${summary.costText}`;
    this.updateJobNotice(jobId, {
      parts: JSON.stringify(parts),
      status: 'failed',
      real_cost_usd: summary.booked,
      may_have_cost: summary.anyMay ? 1 : 0,
      failure: sentence,
      finished_at: nowIso(),
    });
  },

  // ---------- video worker ----------

  /**
   * @param {string} jobId
   */
};
