import test from 'node:test';
import assert from 'node:assert/strict';

import {
  chosenModelMissing,
  confirmBody,
  confirmLabel,
  defaultModelId,
  filterModelList,
  formatUsd,
  jobNeedsFileRetry,
  jobsNeedingNotification,
  jobCostText,
  modelCapabilities,
  modelPriceText,
  openRouterAuthUrl,
  jobsOfChat,
  planJobCards,
  priceLine,
  type MediaEstimateAnswer,
  type MediaJob,
  type MediaModel,
} from '../src/lib/make.ts';

const pictureModel: MediaModel = {
  id: 'meta/muse-image-2',
  name: 'Muse Image 2',
  kind: 'picture',
  priceText: 'about 0.01 USD a picture',
  price: { known: true, perPicture: 0.01, perSecond: null, exampleSeconds: null, exampleUsd: null },
  choices: {
    resolutions: ['1K', '2K', '4K'],
    aspectRatios: ['1:1', '16:9'],
    minCount: 1,
    maxCount: 4,
    maxInputPictures: 4,
    durations: [],
    frameImages: [],
    generateAudio: null,
  },
  takesPictures: true,
  firstFrame: false,
};

const videoModel: MediaModel = {
  id: 'meta/muse-video-2',
  name: 'Muse Video 2',
  kind: 'video',
  priceText: '10 seconds: about 0.80 USD',
  price: { known: true, perPicture: null, perSecond: 0.08, exampleSeconds: 10, exampleUsd: 0.8 },
  choices: {
    resolutions: ['720p'],
    aspectRatios: ['16:9', '9:16'],
    minCount: 1,
    maxCount: 1,
    maxInputPictures: 10,
    durations: [4, 8, 10],
    frameImages: [],
    generateAudio: true,
  },
  takesPictures: true,
  firstFrame: false,
};

const silentModel: MediaModel = {
  ...videoModel,
  id: 'other/video',
  name: 'Quiet Video',
  price: { known: false, perPicture: null, perSecond: null, exampleSeconds: 10, exampleUsd: null },
  choices: { ...videoModel.choices, durations: [5], generateAudio: false, aspectRatios: ['1:1'] },
  takesPictures: false,
  firstFrame: false,
};

test('price texts are plain words, and unknown price is said', () => {
  assert.equal(formatUsd(0.64), '0.64');
  assert.equal(formatUsd(0.8), '0.80');
  assert.equal(formatUsd(0.0125), '0.0125');
  assert.equal(modelPriceText('picture', pictureModel), 'about 0.01 USD a picture');
  assert.equal(modelPriceText('video', videoModel), '10 seconds: about 0.80 USD');
  assert.equal(modelPriceText('picture', { ...pictureModel, price: { known: false, perPicture: null, perSecond: null, exampleSeconds: null, exampleUsd: null } }), 'Price unknown');
  assert.ok(modelCapabilities('picture', pictureModel).some((line) => /1 to 4 at once/.test(line)));
  assert.ok(modelCapabilities('video', videoModel).some((line) => /with sound/.test(line)));
  assert.deepEqual(filterModelList([pictureModel, videoModel], 'muse').map((model) => model.id), [pictureModel.id, videoModel.id]);
  assert.deepEqual(filterModelList([pictureModel, videoModel], 'quiet'), []);
});

test('a chosen model that is gone is named, never switched by itself', () => {
  assert.equal(chosenModelMissing([pictureModel], 'gone/model'), true);
  assert.equal(chosenModelMissing([pictureModel], pictureModel.id), false);
  assert.equal(chosenModelMissing([pictureModel], ''), false);
  assert.equal(defaultModelId('picture'), 'meta/muse-image-2');
  assert.equal(defaultModelId('video'), 'meta/muse-video-2');
});

test('confirm sends exactly the number shown; 409 means the price changed and asks again', () => {
  const estimate: MediaEstimateAnswer = {
    kind: 'picture',
    model: pictureModel.id,
    prompt: 'A cat',
    choices: { count: 1 },
    inputs: [],
    firstFrame: null,
    estimate: { known: true, usd: 0.64, text: 'about 0.64 USD' },
    known: true,
    estimateUsd: 0.64,
    priceText: 'about 0.64 USD',
    withinDailyLimit: false,
    withinMonthlyLimit: true,
    needsConfirm: true,
    waitReason: 'dailyLimit',
    spentToday: 0.9,
    spentThisMonth: 2,
  };
  assert.equal(priceLine(estimate), 'about 0.64 USD');
  assert.equal(confirmLabel(estimate), 'Make for about 0.64 USD');
  assert.deepEqual(confirmBody(estimate), { estimate: 0.64 });
  const unknown: MediaEstimateAnswer = { ...estimate, known: false, estimateUsd: null, estimate: { known: false, usd: null, text: 'price unknown' } };
  assert.equal(priceLine(unknown), 'Price unknown');
  assert.deepEqual(confirmBody(unknown), { estimate: null });
});

function job(overrides: Partial<MediaJob> = {}): MediaJob {
  return {
    id: 'job-1',
    kind: 'picture',
    status: 'done',
    model: pictureModel.id,
    prompt: 'A cat',
    choices: { count: 1 },
    inputs: [],
    firstFrame: null,
    estimateUsd: 0.01,
    estimateKnown: true,
    priceText: 'about 0.01 USD a picture',
    realCostUsd: 0.01,
    mayHaveCost: false,
    failure: null,
    note: null,
    progress: null,
    waitReason: null,
    files: [{ id: 'file-1', kind: 'picture', type: 'image/png', size: 100, name: 'A cat.png', createdAt: '2026-12-30T10:00:00.000Z' }],
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:05.000Z',
    confirmedAt: '2026-12-30T10:00:01.000Z',
    startedAt: '2026-12-30T10:00:01.000Z',
    finishedAt: '2026-12-30T10:00:05.000Z',
    canStop: false,
    canConfirm: false,
    ...overrides,
  };
}

test('a job and its message never show the same file twice', () => {
  const done = job();
  const messages = [
    { attachments: [{ id: 'a1', name: 'A cat.png', mimeType: 'image/png', size: 100, url: '/api/artifacts/x/content' }] },
  ];
  assert.equal(planJobCards([done], messages)[0]!.hidden, false);
  const withMedia = [
    { attachments: [{ id: 'a1', name: 'A cat.png', mimeType: 'image/png', size: 100, url: '/my-apps/api/media/file-1/file' }] },
  ];
  const planned = planJobCards([done], withMedia);
  assert.equal(planned[0]!.hidden, true, 'the done card is hidden when the same picture is in the message');
  const running = job({ status: 'running', files: [], finishedAt: null });
  assert.equal(planJobCards([running], withMedia)[0]!.hidden, false);
  const twice = planJobCards([done, done], []);
  assert.equal(twice.length, 1, 'the same job is listed once');
});

test('a side chat shows the jobs that were asked for there, and no others', () => {
  const at = (minute: string) => `2026-12-31T16:${minute}:00.000Z`;
  const say = (role: 'user' | 'assistant', minute: string) => ({ role, createdAt: at(minute) });
  const chat = [say('assistant', '20'), say('user', '16'), say('assistant', '10'), say('user', '09'), say('user', '59')];
  const shown = (minute: string) => jobsOfChat([job({ createdAt: at(minute) })], chat).length === 1;
  assert.equal(shown('17'), true, 'asked at 16:16, card at 16:17');
  assert.equal(shown('09'), true);
  assert.equal(shown('05'), false, 'before the first question');
  assert.equal(shown('45'), false, 'long after the answer: from another chat');
  assert.equal(jobsOfChat([job({ createdAt: at('17') })], [say('assistant', '16')]).length, 0);
});

test('a job that took over 20 seconds notifies once when the app is not in front', () => {
  const long = job({
    createdAt: '2026-12-30T10:00:00.000Z',
    finishedAt: '2026-12-30T10:00:25.000Z',
    status: 'failed',
    files: [],
    realCostUsd: null,
    mayHaveCost: true,
  });
  const now = Date.parse('2026-12-30T10:01:00.000Z');
  assert.equal(jobsNeedingNotification([long], new Set(), true, now).length, 0, 'no notification while in front');
  assert.equal(jobsNeedingNotification([long], new Set(), false, now).length, 1);
  assert.equal(jobsNeedingNotification([long], new Set(['job-1']), false, now).length, 0);
  const fast = job({ createdAt: '2026-12-30T10:00:00.000Z', finishedAt: '2026-12-30T10:00:10.000Z' });
  assert.equal(jobsNeedingNotification([fast], new Set(), false, now).length, 0, 'under 20 seconds stays quiet');
  assert.match(jobCostText(long), /may have cost about 0\.01 USD/);
  assert.equal(jobCostText({ ...long, mayHaveCost: false }), 'It cost nothing.');
});

test('a failed job does not say both "Nothing was charged." and "It cost nothing."', () => {
  const failed = job({
    status: 'failed',
    failure: 'The model stopped with an error. Nothing was charged.',
    realCostUsd: null,
    mayHaveCost: false,
    files: [],
  });
  assert.equal(jobCostText(failed), '');
  const plain = job({ status: 'failed', failure: 'It stopped.', realCostUsd: null, mayHaveCost: false, files: [] });
  assert.equal(jobCostText(plain), 'It cost nothing.');
});

test('the free file retry is only for a paid video whose file could not be loaded', () => {
  const paid = job({
    kind: 'video',
    status: 'failed',
    files: [],
    failure: 'The video was paid for, but the file could not be loaded.',
  });
  assert.equal(jobNeedsFileRetry(paid), true);
  assert.equal(jobNeedsFileRetry({ ...paid, kind: 'picture' }), false);
  assert.equal(jobNeedsFileRetry({ ...paid, status: 'done' }), false);
  assert.equal(jobNeedsFileRetry({ ...paid, failure: 'It stopped.' }), false);
});

test('only an https openrouter.ai/auth link is accepted for one-tap connect', () => {
  assert.equal(openRouterAuthUrl('https://openrouter.ai/auth?redirect_uri=x'), 'https://openrouter.ai/auth?redirect_uri=x');
  assert.equal(openRouterAuthUrl('https://openrouter.ai/auth'), 'https://openrouter.ai/auth');
  assert.equal(openRouterAuthUrl('http://openrouter.ai/auth'), null);
  assert.equal(openRouterAuthUrl('https://evil.example.com/auth'), null);
  assert.equal(openRouterAuthUrl('https://openrouter.ai.evil.com/auth'), null);
  assert.equal(openRouterAuthUrl('https://user:pass@openrouter.ai/auth'), null);
  assert.equal(openRouterAuthUrl('https://openrouter.ai/settings/keys'), null);
  assert.equal(openRouterAuthUrl('/auth'), null);
  assert.equal(openRouterAuthUrl(42), null);
});
