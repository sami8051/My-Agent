// Create studio (Feature #18, version 1.9.6): the five creation types, the
// price rule for paid media and the clean prompt handoff to chat. Nothing here
// sends a message; the screen only fills the composer and opens Chat.

import { formatUsd } from './format.ts';

export type CreateKind = 'document' | 'picture' | 'music' | 'video' | 'app';

export const CREATE_MAX_PROMPT = 1000;
export const DEFAULT_CREATE_CONFIRM_USD = 0.1;

export interface CreateKindInfo {
  kind: CreateKind;
  label: string;
  description: string;
  free: boolean;
  /** Rate for one item, from the configured provider and model defaults. */
  estimatedUsd: number;
  model: string;
  promptStart: string;
}

export const CREATE_KINDS: readonly CreateKindInfo[] = [
  {
    kind: 'document',
    label: 'Document',
    description: 'A note, report or table written for you.',
    free: true,
    estimatedUsd: 0,
    model: 'included',
    promptStart: 'Make a document: ',
  },
  {
    kind: 'picture',
    label: 'Picture',
    description: 'One picture from a text prompt.',
    free: false,
    estimatedUsd: 0.04,
    model: 'meta/muse-image-2',
    promptStart: 'Make a picture: ',
  },
  {
    kind: 'music',
    label: 'Music',
    description: 'A short music track from a text prompt.',
    free: false,
    estimatedUsd: 0.15,
    model: 'music-v2',
    promptStart: 'Make music: ',
  },
  {
    kind: 'video',
    label: 'Video',
    description: 'One short video clip from a text prompt.',
    free: false,
    estimatedUsd: 0.6,
    model: 'meta/muse-video-2',
    promptStart: 'Make a video: ',
  },
  {
    kind: 'app',
    label: 'My app',
    description: 'A small app for your lists, notes or reminders.',
    free: true,
    estimatedUsd: 0,
    model: 'included',
    promptStart: 'Make me an app: ',
  },
];

export function createKindInfo(kind: CreateKind): CreateKindInfo {
  const info = CREATE_KINDS.find((entry) => entry.kind === kind);
  return info ?? CREATE_KINDS[0]!;
}

/** True only for the five creation types this screen offers. */
export function isCreateKind(value: unknown): value is CreateKind {
  return typeof value === 'string' && CREATE_KINDS.some((entry) => entry.kind === value);
}

/** "Free (included)" for free items, else "About $0.04 USD" from the rate. */
export function createPriceText(kind: CreateKind, rateUsd?: number): string {
  const info = createKindInfo(kind);
  if (info.free) return 'Free (included)';
  const rate =
    typeof rateUsd === 'number' && Number.isFinite(rateUsd) && rateUsd >= 0
      ? rateUsd
      : info.estimatedUsd;
  return `About ${formatUsd(rate)} USD`;
}

export interface CreateRequestInput {
  kind: CreateKind;
  prompt: string;
  /** The owner's confirm threshold; above it the screen must ask first. */
  confirmThresholdUsd?: number;
  /** True after the owner tapped the cost confirmation. */
  confirmed?: boolean;
  /** Optional configured provider/model rate for one item. */
  rateUsd?: number;
}

export interface CreatePlan {
  ok: true;
  kind: CreateKind;
  label: string;
  free: boolean;
  model: string;
  estimatedUsd: number;
  priceText: string;
  confirmThresholdUsd: number;
  needsCostConfirm: boolean;
  canProceed: boolean;
  handoffPrompt: string;
}

export interface CreatePlanError {
  ok: false;
  error: string;
}

export type CreatePlanResult = CreatePlan | CreatePlanError;

/**
 * Validates one create request, estimates its price and builds the prompt
 * that is placed in the chat composer. Free items are included; paid items
 * need an explicit confirmation whenever the estimate is above the threshold.
 */
export function planCreateRequest(input: CreateRequestInput | null | undefined): CreatePlanResult {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Choose what you want to make.' };
  }
  if (!isCreateKind(input.kind)) {
    return { ok: false, error: 'Choose Document, Picture, Music, Video or My app.' };
  }
  const rawPrompt = input.prompt;
  if (typeof rawPrompt !== 'string') {
    return { ok: false, error: 'Describe what you want to make.' };
  }
  const prompt = rawPrompt.trim();
  if (!prompt) {
    return { ok: false, error: 'Describe what you want to make.' };
  }
  if (prompt.length > CREATE_MAX_PROMPT) {
    return {
      ok: false,
      error: `Use ${CREATE_MAX_PROMPT} characters or fewer for the description.`,
    };
  }
  const info = createKindInfo(input.kind);
  const threshold =
    typeof input.confirmThresholdUsd === 'number' &&
    Number.isFinite(input.confirmThresholdUsd) &&
    input.confirmThresholdUsd >= 0
      ? input.confirmThresholdUsd
      : DEFAULT_CREATE_CONFIRM_USD;
  const estimatedUsd = info.free
    ? 0
    : typeof input.rateUsd === 'number' && Number.isFinite(input.rateUsd) && input.rateUsd >= 0
      ? input.rateUsd
      : info.estimatedUsd;
  const needsCostConfirm = !info.free && estimatedUsd > threshold;
  const canProceed = !needsCostConfirm || input.confirmed === true;
  return {
    ok: true,
    kind: info.kind,
    label: info.label,
    free: info.free,
    model: info.model,
    estimatedUsd,
    priceText: createPriceText(info.kind, estimatedUsd),
    confirmThresholdUsd: threshold,
    needsCostConfirm,
    canProceed,
    handoffPrompt: `${info.promptStart}${prompt}`,
  };
}
