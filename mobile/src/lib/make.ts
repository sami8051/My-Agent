// Pure rules for making pictures and videos (TASK-15 C) and the "Pictures and
// videos" settings (D): choices by model, price texts, estimate/confirm, one
// job for two taps, and a job and its message showing the same file once.

import type { Artifact, Message } from '../api/types';
import type { MediaMeta } from './video.ts';

export type MediaKind = 'picture' | 'video';
export type MediaJobStatus = 'waiting' | 'queued' | 'running' | 'done' | 'failed' | 'stopped' | 'unknown';

export const DEFAULT_PICTURE_MODEL = 'meta/muse-image-2';
export const DEFAULT_VIDEO_MODEL = 'meta/muse-video-2';
export const OPENROUTER_KEYS_URL = 'https://openrouter.ai/settings/keys';
export const MIN_JOB_NOTIFY_MS = 20_000;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export interface MediaModelPrice {
  known: boolean;
  perPicture: number | null;
  perSecond: number | null;
  exampleSeconds: number | null;
  exampleUsd: number | null;
}

export interface MediaModelChoices {
  resolutions: string[];
  aspectRatios: string[];
  outputFormats?: string[];
  qualities?: string[];
  backgrounds?: string[];
  minCount: number;
  maxCount: number;
  maxInputPictures: number;
  durations: number[];
  tasks?: string[];
  frameImages: string[];
  generateAudio: boolean | null;
  defaultResolution?: string | null;
}

export interface MediaModel {
  id: string;
  name: string;
  kind: MediaKind;
  created?: unknown;
  priceText: string;
  price: MediaModelPrice;
  choices: MediaModelChoices;
  takesPictures: boolean;
  firstFrame: boolean;
  new?: boolean;
}

export interface MediaEstimate {
  known: boolean;
  usd: number | null;
  text: string;
}

export interface MediaEstimateAnswer {
  kind: MediaKind;
  model: string;
  prompt: string;
  choices: Record<string, unknown>;
  inputs: string[];
  firstFrame: string | null;
  estimate: MediaEstimate;
  known: boolean;
  estimateUsd: number | null;
  priceText: string;
  withinDailyLimit: boolean;
  withinMonthlyLimit: boolean;
  needsConfirm: boolean;
  waitReason: string | null;
  spentToday: number;
  spentThisMonth: number;
}

export interface MediaJobFile {
  id: string;
  kind: MediaKind;
  type: string;
  size: number;
  name: string;
  createdAt?: string;
}

export interface MediaJob {
  id: string;
  /** The side chat that asked for this job, when known. */
  botId?: string | null;
  /** Set to 'main' when the main chat asked for this job. */
  chatId?: string | null;
  kind: MediaKind;
  status: MediaJobStatus;
  model: string;
  prompt: string;
  choices: Record<string, unknown>;
  inputs: string[];
  firstFrame: string | null;
  estimateUsd: number | null;
  estimateKnown: boolean;
  priceText: string;
  realCostUsd: number | null;
  mayHaveCost: boolean;
  failure: string | null;
  note: string | null;
  progress: number | null;
  waitReason: string | null;
  files: MediaJobFile[];
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  canStop: boolean;
  canConfirm: boolean;
}

export interface MediaKeyStatus {
  set: boolean;
  checkedAt: string | null;
  limit: number | null;
  remaining: number | null;
  /** True when the PC can connect OpenRouter with one tap. */
  connect?: boolean;
}

/** Only an OpenRouter https auth link is accepted for one-tap connect. */
export function openRouterAuthUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text || text !== input) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname !== 'openrouter.ai') return null;
  if (parsed.port) return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.pathname !== '/auth') return null;
  return text;
}

export interface MediaSettings {
  defaultPictureModel: string;
  defaultVideoModel: string;
  dailyLimitUsd: number;
  monthlyLimitUsd: number;
  spentToday: number;
  spentThisMonth: number;
}

/** USD text with at least two and at most six decimals, rounded up as the service does. */
export function formatUsd(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '0.00';
  const rounded = Math.ceil(value * 1e6 - 1e-9) / 1e6;
  let text = rounded.toFixed(6).replace(/0+$/, '');
  const dot = text.indexOf('.');
  if (dot === -1) return `${text}.00`;
  if (text.length - dot - 1 < 2) return text.padEnd(dot + 3, '0');
  return text;
}

/** Plain words for a model's price. */
export function modelPriceText(kind: MediaKind, model: MediaModel): string {
  const price = model.price;
  if (!price || !price.known) return 'Price unknown';
  if (kind === 'picture') {
    if (typeof price.perPicture === 'number' && Number.isFinite(price.perPicture)) {
      return `about ${formatUsd(price.perPicture)} USD a picture`;
    }
    return 'Price unknown';
  }
  if (
    typeof price.perSecond === 'number' &&
    Number.isFinite(price.perSecond) &&
    typeof price.exampleSeconds === 'number' &&
    typeof price.exampleUsd === 'number'
  ) {
    return `${price.exampleSeconds} seconds: about ${formatUsd(price.exampleUsd)} USD`;
  }
  return 'Price unknown';
}

export interface MakeChoices {
  shapes: string[];
  sizes: string[];
  counts: number[];
  seconds: number[];
  sound: boolean;
  soundOffered: boolean;
  canTakePicture: boolean;
  firstFrame: boolean;
  maxInputPictures: number;
}

function intRange(min: number, max: number): number[] {
  const result: number[] = [];
  for (let value = min; value <= max; value += 1) result.push(value);
  return result;
}

/** Only what the chosen model offers. */
export function choicesForModel(kind: MediaKind, model: MediaModel | null | undefined): MakeChoices {
  const choices = model?.choices;
  if (!choices) {
    return {
      shapes: [],
      sizes: [],
      counts: [],
      seconds: [],
      sound: false,
      soundOffered: false,
      canTakePicture: false,
      firstFrame: false,
      maxInputPictures: 0,
    };
  }
  if (kind === 'picture') {
    const min = Math.max(1, IntegerOr(choices.minCount, 1));
    const max = Math.min(4, IntegerOr(choices.maxCount, 1));
    return {
      shapes: [...(choices.aspectRatios ?? [])],
      sizes: [...(choices.resolutions ?? [])],
      counts: min <= max ? intRange(min, max) : [1],
      seconds: [],
      sound: false,
      soundOffered: false,
      canTakePicture: Boolean(model?.takesPictures) && IntegerOr(choices.maxInputPictures, 0) > 0,
      firstFrame: false,
      maxInputPictures: Math.max(0, IntegerOr(choices.maxInputPictures, 0)),
    };
  }
  const durations = (choices.durations ?? []).filter((value) => Number.isInteger(value) && value > 0);
  const soundOffered = choices.generateAudio === true;
  const takesPictures = Boolean(model?.takesPictures);
  return {
    shapes: [...(choices.aspectRatios ?? [])],
    sizes: [...(choices.resolutions ?? [])],
    counts: [],
    seconds: durations,
    sound: soundOffered,
    soundOffered,
    canTakePicture: takesPictures,
    firstFrame: Boolean(model?.firstFrame),
    maxInputPictures: takesPictures ? Math.max(1, IntegerOr(choices.maxInputPictures, 1)) : 0,
  };
}

function IntegerOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) ? value : fallback;
}

/** Short plain phrases about what a model can do. */
export function modelCapabilities(kind: MediaKind, model: MediaModel): string[] {
  const options = choicesForModel(kind, model);
  const result: string[] = [];
  const sizes = options.sizes.filter(Boolean);
  if (sizes.length) result.push(sizes.length <= 3 ? sizes.join(', ') : `Sizes: ${sizes.slice(0, 3).join(', ')} and more`);
  if (kind === 'picture') {
    if (options.counts.length <= 1) result.push(options.counts[0] && options.counts[0] > 1 ? 'Up to 4 at once' : 'One at a time');
    else result.push(`${options.counts[0]} to ${options.counts[options.counts.length - 1]} at once`);
  } else {
    if (options.seconds.length) {
      const first = options.seconds[0] ?? 0;
      const last = options.seconds[options.seconds.length - 1] ?? 0;
      result.push(first === last ? `${first} seconds` : `${first} to ${last} seconds`);
    }
    if (options.soundOffered) result.push('with sound');
  }
  if (options.firstFrame) result.push('starts with a picture');
  else if (options.canTakePicture) result.push('pictures as a reference');
  return result;
}

export function filterModelList(models: MediaModel[], query: string): MediaModel[] {
  const q = query.trim().toLowerCase();
  if (!q) return models;
  return models.filter((model) => model.name.toLowerCase().includes(q) || model.id.toLowerCase().includes(q));
}

export function defaultModelId(kind: MediaKind): string {
  return kind === 'picture' ? DEFAULT_PICTURE_MODEL : DEFAULT_VIDEO_MODEL;
}

/** True when the saved chosen model is no longer offered: say so and offer the default, never switch by itself. */
export function chosenModelMissing(models: MediaModel[], chosenId: string | null | undefined): boolean {
  if (!chosenId) return false;
  return !models.some((model) => model.id === chosenId);
}

/** Price line in the sheet: "about 0.64 USD" or "Price unknown". */
export function priceLine(estimate: Pick<MediaEstimateAnswer, 'known' | 'estimateUsd'>): string {
  if (!estimate.known || typeof estimate.estimateUsd !== 'number') return 'Price unknown';
  return `about ${formatUsd(estimate.estimateUsd)} USD`;
}

/** The yes button: exactly the number shown. */
export function confirmLabel(estimate: Pick<MediaEstimateAnswer, 'known' | 'estimateUsd'>): string {
  if (!estimate.known || typeof estimate.estimateUsd !== 'number') return 'Make anyway';
  return `Make for about ${formatUsd(estimate.estimateUsd)} USD`;
}

/** Body for POST confirm: the exact number the owner saw, or null for an unknown price. */
export function confirmBody(estimate: Pick<MediaEstimateAnswer, 'known' | 'estimateUsd'>): { estimate: number | null } {
  return { estimate: estimate.known && typeof estimate.estimateUsd === 'number' ? estimate.estimateUsd : null };
}

export interface JobCardFile {
  id: string;
  name: string;
  type: string;
  size: number;
  kind: MediaKind;
}

export function mediaFileUrl(fileId: string): string {
  return `/my-apps/api/media/${encodeURIComponent(fileId)}/file`;
}

export function mediaMetaForJob(job: MediaJob, fileId: string): MediaMeta {
  return {
    jobId: job.id,
    fileId,
    kind: job.kind,
    prompt: job.prompt,
    model: job.model,
    costUsd: job.realCostUsd,
    estimateUsd: job.estimateUsd,
  };
}

/** True when a job's result file is already shown in a message attachment (or its text). */
export function jobFileShownInMessages(
  file: { id: string; name?: string },
  messages: Array<Pick<Message, 'attachments' | 'text' | 'displayText'>>,
): boolean {
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      const url = attachment.url ?? '';
      if (url.includes(`/media/${file.id}/`) || url.endsWith(`/media/${file.id}`)) return true;
      if (attachment.id === file.id) return true;
    }
    const text = `${message.text ?? ''}\n${message.displayText ?? ''}`;
    if (text.includes(`/media/${file.id}/`)) return true;
  }
  return false;
}

export interface JobCardPlan {
  job: MediaJob;
  /** Files of this job that are not already in a message. */
  files: MediaJobFile[];
  /** True when the job is done and every file is already in a message, so no card is needed. */
  hidden: boolean;
}

/**
 * Jobs for the main chat: running, waiting and failed jobs always show; a done
 * job shows its pictures or video only when the same file is not already in a
 * message. The same file never appears twice.
 */
export function planJobCards(jobs: MediaJob[], messages: Array<Pick<Message, 'attachments' | 'text' | 'displayText'>>): JobCardPlan[] {
  const seenJobs = new Set<string>();
  const seenFiles = new Set<string>();
  const plans: JobCardPlan[] = [];
  for (const job of jobs) {
    if (seenJobs.has(job.id)) continue;
    seenJobs.add(job.id);
    const files: MediaJobFile[] = [];
    for (const file of job.files ?? []) {
      if (seenFiles.has(file.id)) continue;
      if (jobFileShownInMessages(file, messages)) continue;
      seenFiles.add(file.id);
      files.push(file);
    }
    const done = job.status === 'done';
    const hidden = done && (job.files ?? []).length > 0 && files.length === 0;
    if (done && (job.files ?? []).length === 0) {
      plans.push({ job, files, hidden: false });
      continue;
    }
    plans.push({ job, files, hidden });
  }
  return plans;
}

/** A job belongs to a turn when it began at most this long after the last message of that turn. */
const JOB_TURN_MS = 15 * 60_000;

/**
 * The jobs that were asked for in one side chat. The media service does not know
 * the chat, so the time decides: the job began after a question of the owner in
 * this chat, before the next question, and while that turn was still going on.
 */
export function jobsOfChat(jobs: MediaJob[], messages: Array<Pick<Message, 'role' | 'createdAt'>>): MediaJob[] {
  const sorted = messages
    .map((message) => ({ role: message.role, at: Date.parse(message.createdAt) }))
    .filter((message) => Number.isFinite(message.at))
    .sort((a, b) => a.at - b.at);
  return jobs.filter((job) => {
    const at = Date.parse(job.createdAt);
    let asked = -1;
    sorted.forEach((message, index) => {
      if (message.role === 'user' && message.at <= at) asked = index;
    });
    if (asked < 0) return false;
    let last = asked;
    while (sorted[last + 1]?.role === 'assistant') last += 1;
    return at - sorted[last]!.at <= JOB_TURN_MS;
  });
}

type ChatMessageRef = Pick<Message, 'role' | 'createdAt' | 'attachments' | 'text' | 'displayText'>;

/** True when a message mentions this job or one of its files. */
function messageReferencesJob(message: ChatMessageRef, job: MediaJob): boolean {
  const ids = [job.id, ...(job.files ?? []).map((file) => file.id)].filter(Boolean);
  for (const attachment of message.attachments ?? []) {
    for (const id of ids) {
      if (attachment.id === id) return true;
      const url = attachment.url ?? '';
      if (url.includes(`/media/${id}/`) || url.endsWith(`/media/${id}`)) return true;
    }
  }
  const text = `${message.text ?? ''}\n${message.displayText ?? ''}`;
  for (const id of ids) {
    if (id && text.includes(id)) return true;
  }
  return false;
}

/** The latest timestamp at or before `limit` for a chat, from its messages or its last activity. */
function latestActivityAt(
  chat: { messages?: ChatMessageRef[]; lastActivityAt?: string | null },
  limit: number,
): number | null {
  let best: number | null = null;
  if (chat.messages && chat.messages.length > 0) {
    for (const message of chat.messages) {
      const at = Date.parse(message.createdAt);
      if (!Number.isFinite(at) || at > limit) continue;
      if (best === null || at > best) best = at;
    }
  }
  if (best !== null) return best;
  if (chat.lastActivityAt) {
    const at = Date.parse(chat.lastActivityAt);
    if (Number.isFinite(at) && at <= limit) return at;
  }
  return null;
}

/**
 * The jobs of the chat on screen. Every job belongs to at most one chat:
 * 1. An explicit owner on the job wins.
 * 2. A message that mentions the job or one of its files owns it.
 * 3. Otherwise the single chat with the closest message at or before the job's
 *    start (within 15 minutes) owns it; a job with no such chat belongs only to
 *    the main chat.
 */
export function jobsForActiveChat(input: {
  jobs: MediaJob[];
  activeBotId: string | null;
  activeMessages: ChatMessageRef[];
  allChats: Array<{
    botId: string | null;
    messages?: ChatMessageRef[];
    lastActivityAt?: string | null;
  }>;
}): MediaJob[] {
  const { jobs, activeBotId, activeMessages, allChats } = input;
  const chats = allChats.map((chat) => ({
    ...chat,
    messages: chat.messages ?? (chat.botId === activeBotId ? activeMessages : undefined),
  }));
  const result: MediaJob[] = [];
  for (const job of jobs) {
    let owner: string | null | undefined;
    // Priority 1: explicit owner on the job.
    if (typeof job.botId === 'string' && job.botId.length > 0) owner = job.botId;
    else if (job.chatId === 'main') owner = null;
    // Priority 2: a message that references this job or its file.
    if (owner === undefined) {
      for (const chat of chats) {
        if ((chat.messages ?? []).some((message) => messageReferencesJob(message, job))) {
          owner = chat.botId;
          break;
        }
      }
    }
    // Priority 3: the single closest preceding chat turn.
    if (owner === undefined) {
      const jobAt = Date.parse(job.createdAt);
      if (!Number.isFinite(jobAt)) {
        owner = activeBotId === null ? null : '__none__';
      } else {
        let bestChat: { botId: string | null } | null = null;
        let bestAt = -Infinity;
        for (const chat of chats) {
          const at = latestActivityAt(chat, jobAt);
          if (at === null) continue;
          if (jobAt - at > JOB_TURN_MS) continue;
          if (at > bestAt) {
            bestAt = at;
            bestChat = chat;
          }
        }
        owner = bestChat ? bestChat.botId : activeBotId === null ? null : '__none__';
      }
    }
    if (owner === activeBotId) result.push(job);
  }
  return result;
}

/** One notification when a job that took over 20 seconds is ready and the app is not in front. */
export function jobsNeedingNotification(
  jobs: MediaJob[],
  notified: Set<string>,
  appActive: boolean,
  now: number,
): MediaJob[] {
  if (appActive) return [];
  const ready = jobs.filter((job) => {
    if (notified.has(job.id)) return false;
    if (job.status !== 'done' && job.status !== 'failed' && job.status !== 'stopped') return false;
    const created = Date.parse(job.createdAt);
    const finishedRaw = job.finishedAt ? Date.parse(job.finishedAt) : NaN;
    const finished = Number.isFinite(finishedRaw) ? finishedRaw : now;
    if (!Number.isFinite(created)) return false;
    if (finished - created <= MIN_JOB_NOTIFY_MS) return false;
    return finished <= now;
  });
  ready.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return ready;
}

/** A paid video that failed only because its file could not be loaded can be retried for free. */
export function jobNeedsFileRetry(job: MediaJob): boolean {
  if (job.kind !== 'video' || job.status !== 'failed') return false;
  const text = `${job.failure ?? ''} ${job.note ?? ''}`;
  return /file could not be loaded/i.test(text) && /paid/i.test(text);
}

/** Whether a failed or stopped job cost something, in plain words. */
export function jobCostText(job: MediaJob): string {
  if (job.status === 'failed' || job.status === 'stopped') {
    if (job.realCostUsd !== null && job.realCostUsd !== undefined) {
      return `It cost about ${formatUsd(job.realCostUsd)} USD.`;
    }
    if (job.mayHaveCost) {
      if (typeof job.estimateUsd === 'number') return `It may have cost about ${formatUsd(job.estimateUsd)} USD.`;
      return 'It may have cost something.';
    }
    if (/nothing was charged/i.test(job.failure ?? '')) return '';
    return 'It cost nothing.';
  }
  if (job.status === 'done') {
    if (typeof job.realCostUsd === 'number') return `Cost: about ${formatUsd(job.realCostUsd)} USD.`;
    if (typeof job.estimateUsd === 'number') return `About ${formatUsd(job.estimateUsd)} USD.`;
    return '';
  }
  return '';
}

export function jobStatusLine(job: MediaJob): string {
  if (job.status === 'waiting') return job.waitReason === 'connect' ? 'Waiting for OpenRouter' : 'Waiting for your yes';
  if (job.status === 'queued') return 'Waiting to start';
  if (job.status === 'running') return job.kind === 'video' ? 'Making the video' : 'Making the picture';
  if (job.status === 'done') return 'Done';
  if (job.status === 'failed') return 'Failed';
  if (job.status === 'stopped') return 'Stopped';
  return 'Not sure it finished';
}

export function elapsedText(createdAt: string, now: number): string {
  const start = Date.parse(createdAt);
  if (!Number.isFinite(start)) return '0:00';
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function modelById(models: MediaModel[], id: string | null | undefined): MediaModel | null {
  if (!id) return null;
  return models.find((model) => model.id === id) ?? null;
}

export function jobModelName(models: MediaModel[], modelId: string): string {
  return modelById(models, modelId)?.name ?? modelId;
}

export function usageText(settings: Pick<MediaSettings, 'dailyLimitUsd' | 'monthlyLimitUsd' | 'spentToday' | 'spentThisMonth'>): string {
  return `Today ${formatUsd(settings.spentToday)} of ${formatUsd(settings.dailyLimitUsd)} USD. This month ${formatUsd(settings.spentThisMonth)} of ${formatUsd(settings.monthlyLimitUsd)} USD.`;
}

export const PRIVACY_LINE = 'Your text and pictures go to OpenRouter and to the maker of the model.';

/** Artifact from a media file, for sharing/saving/opening in another app. */
export function artifactForMediaFile(file: { id: string; name: string; type: string; size: number }): Artifact {
  return {
    id: file.id,
    name: file.name,
    mimeType: file.type,
    size: file.size,
    url: mediaFileUrl(file.id),
  };
}
