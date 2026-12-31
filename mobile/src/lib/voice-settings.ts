// Pure logic for TASK-18-ACCOUNT: the Voices & audio screen
// (GET /api/speech, POST /api/speech/voices/refresh, /api/speech/prepare and
// /api/speech/preview). Mirrors ../nod/src/server/speech-settings.ts and
// ../nod/src/shared/speech.ts.

import type {
  LocalSpeechStatus,
  SpeechPrepareResult,
  SpeechSettings,
  SpeechVoice,
} from '../api/types';
import { ApiError } from '../api/client.ts';
import { renameEngineText } from './engine-name.ts';
import { isolateBidi } from './bidi.ts';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';

export const VOICE_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const VOICE_READ_ERROR = 'Voices could not be loaded. Try again.';
export const VOICE_REFRESH_ERROR = 'The voice list could not be refreshed. Try again.';
export const VOICE_PREVIEW_PLAYING_MESSAGE =
  'A voice preview is already playing. Wait a moment and try again.';
export const VOICE_PREVIEW_ERROR = 'The voice preview could not play. Try again.';
export const VOICE_PREPARE_ERROR = 'Audio could not be prepared. Try again.';
export const VOICE_SAVE_ERROR = 'The voice choice could not be saved. Try again.';
export const VOICE_SUBTITLE_DEFAULT = 'Voices, try-out preview and on-device audio.';

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function parseStatus(raw: unknown): LocalSpeechStatus | undefined {
  const value = rec(raw);
  if (!value) return undefined;
  const state = value.state;
  if (state !== 'not_downloaded' && state !== 'downloading' && state !== 'ready' && state !== 'failed') {
    return undefined;
  }
  const progress =
    typeof value.progress === 'number' && Number.isFinite(value.progress)
      ? Math.max(0, Math.min(1, value.progress))
      : undefined;
  return progress === undefined ? { state } : { state, progress };
}

export function parseVoice(raw: unknown): SpeechVoice | null {
  const value = rec(raw);
  if (!value || typeof value.id !== 'string' || !value.id) return null;
  if (typeof value.name !== 'string' || !value.name) return null;
  const voice: SpeechVoice = {
    id: value.id,
    name: value.name,
    description: typeof value.description === 'string' ? value.description : '',
    engine: typeof value.engine === 'string' && value.engine ? value.engine : 'Voice',
  };
  if (typeof value.language === 'string' && value.language) voice.language = value.language;
  if (typeof value.source === 'string' && value.source) voice.source = value.source;
  return voice;
}

/** Reads a GET /api/speech answer without throwing on partial answers. */
export function parseSpeechSettings(raw: unknown): SpeechSettings | null {
  const value = rec(raw);
  if (!value) return null;
  const voices: SpeechVoice[] = [];
  if (Array.isArray(value.voices)) {
    for (const entry of value.voices) {
      const voice = parseVoice(entry);
      if (voice) voices.push(voice);
    }
  }
  const settings: SpeechSettings = {
    transcription: value.transcription === true,
    synthesis: value.synthesis === true,
    voices,
    speechVoice: typeof value.speechVoice === 'string' && value.speechVoice ? value.speechVoice : null,
    defaultVoice: typeof value.defaultVoice === 'string' && value.defaultVoice ? value.defaultVoice : null,
    speechReply:
      value.speechReply === 'auto' ||
      value.speechReply === 'voice' ||
      value.speechReply === 'always' ||
      value.speechReply === 'never'
        ? value.speechReply
        : 'auto',
  };
  if (typeof value.voicesError === 'string' && value.voicesError.trim()) {
    settings.voicesError = renameEngineText(value.voicesError.trim());
  }
  const local = parseStatus(value.local);
  if (local) settings.local = local;
  const localInput = parseStatus(value.localInput);
  if (localInput) settings.localInput = localInput;
  if (value.transcriptionFormat === 'wav') settings.transcriptionFormat = 'wav';
  return settings;
}

/** Reads a POST /api/speech/prepare answer safely. */
export function parseSpeechPrepare(raw: unknown): SpeechPrepareResult | null {
  const value = rec(raw);
  if (!value) return null;
  const result: SpeechPrepareResult = {};
  const local = parseStatus(value.local);
  if (local) result.local = local;
  const localInput = parseStatus(value.localInput);
  if (localInput) result.localInput = localInput;
  if (typeof value.transcription === 'boolean') result.transcription = value.transcription;
  if (value.transcriptionFormat === 'wav') result.transcriptionFormat = 'wav';
  return result;
}

export function selectedVoiceId(settings: SpeechSettings | null): string | null {
  if (!settings) return null;
  return settings.speechVoice ?? settings.defaultVoice;
}

export function voiceProviderName(voice: SpeechVoice): string {
  return voice.engine === 'Local' ? 'On this PC' : voice.engine;
}

/** Name and provider label of one voice; the name is user-visible text from the server. */
export function voiceOptionLabel(voice: SpeechVoice): string {
  return `${isolateBidi(voice.name)} · ${voiceProviderName(voice)}`;
}

/** Description and language line of one voice. */
export function voiceMetaLine(voice: SpeechVoice): string {
  const parts: string[] = [];
  if (voice.description.trim()) parts.push(voice.description.trim());
  if (voice.language) parts.push(voice.language);
  return parts.join(' · ');
}

export function voiceList(settings: SpeechSettings | null): SpeechVoice[] {
  if (!settings) return [];
  return settings.voices.filter(
    (voice) => voice.engine !== 'Local' || settings.local?.state === 'ready',
  );
}

/** Live subtitle for the Voices & audio button in Settings. */
export function speechSubtitle(settings: SpeechSettings | null): string {
  if (!settings) return VOICE_SUBTITLE_DEFAULT;
  const voices = voiceList(settings);
  const count = voices.length;
  const selected = voices.find((voice) => voice.id === selectedVoiceId(settings));
  const parts: string[] = [];
  if (settings.synthesis) {
    parts.push(
      count
        ? `${count} voice${count === 1 ? '' : 's'} ready to try.`
        : 'No voices are available yet.',
    );
  } else {
    parts.push('Add a voice provider on your PC to try voices.');
  }
  if (selected) parts.push(`Selected: ${isolateBidi(selected.name)}.`);
  if (settings.local) parts.push(localAudioLine(settings.local, 'On-device audio'));
  return parts.join(' ');
}

export function localAudioLine(status: LocalSpeechStatus | undefined, label: string): string {
  if (!status) return '';
  if (status.state === 'ready') return `${label} is ready.`;
  if (status.state === 'downloading') {
    const percent =
      typeof status.progress === 'number' ? ` ${Math.round(status.progress * 100)}%` : '';
    return `${label} is downloading${percent}.`;
  }
  if (status.state === 'failed') return `${label} could not be prepared. Try again.`;
  return `${label} is not on this PC yet.`;
}

/** POST /api/speech/preview body: voice id (or null for the default) and locale. */
export function voicePreviewBody(
  voice: string | null,
  locale?: string,
): { voice: string | null; locale?: string } {
  const body: { voice: string | null; locale?: string } = { voice };
  const clean = locale?.trim();
  if (clean && clean.length <= 35) body.locale = clean;
  return body;
}

/** POST /api/speech/prepare body: locale and inputOnly only when set. */
export function speechPrepareBody(
  options: { locale?: string; inputOnly?: boolean } = {},
): { locale?: string; inputOnly?: boolean } {
  const body: { locale?: string; inputOnly?: boolean } = {};
  const clean = options.locale?.trim();
  if (clean && clean.length <= 35) body.locale = clean;
  if (options.inputOnly === true) body.inputOnly = true;
  return body;
}

/** PATCH /api/preferences body that saves the chosen voice. */
export function speechVoicePatch(voiceId: string): { speechVoice: string } {
  return { speechVoice: voiceId };
}

/** True when the PC has no speech routes (404/405 on GET /api/speech). */
export function isVoiceOlderServer(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 404 || error.status === 405;
}

/** Plain words for a failed speech call. */
export function voiceErrorMessage(error: unknown, fallback = VOICE_READ_ERROR): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return error.message || VOICE_PREVIEW_PLAYING_MESSAGE;
    }
    if (error.status === 404 || error.status === 405) {
      const text = error.message.trim();
      // A missing route means an older PC. A named 404 (on-device audio is
      // unavailable) keeps its own plain words.
      if (!text || /^not found/i.test(text)) return VOICE_OLDER_SERVER_MESSAGE;
      return text;
    }
    return error.message || fallback;
  }
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

/** File extension for preview bytes from the answer content type. */
export function previewExtension(mimeType: string): 'wav' | 'mp3' {
  return mimeType.toLowerCase().includes('wav') ? 'wav' : 'mp3';
}
