// The thin bridge to the local Expo module `modules/tiny-asr` (TASK-19T).
// The module is optional: when it is not on the device the message field uses
// the old way (sound to the PC).

import { requireOptionalNativeModule } from 'expo-modules-core';
import type { SpeechLanguageChoice, SpeechTextEvent } from './local-speech.ts';

export interface SpeechLevelPayload {
  id: number;
  /** Microphone level in dBFS, about -60 to 0. */
  level: number;
  /** Recorded length in milliseconds. */
  durationMs: number;
}

export interface SpeechTextPayload extends SpeechTextEvent {
  id: number;
}

export interface SpeechErrorPayload {
  id: number;
  message: string;
}

export interface SpeechInterruptedPayload {
  id: number;
  durationMs: number;
}

export type TinyAsrEventName = 'level' | 'text' | 'error' | 'interrupted';
export type TinyAsrEvent =
  | SpeechLevelPayload
  | SpeechTextPayload
  | SpeechErrorPayload
  | SpeechInterruptedPayload;

interface Subscription {
  remove(): void;
}

interface TinyAsrModule {
  isAvailable(): boolean;
  start(options: { language: SpeechLanguageChoice }): Promise<number>;
  stop(): Promise<string>;
  cancel(): Promise<void>;
  addListener(eventName: TinyAsrEventName, listener: (event: TinyAsrEvent) => void): Subscription;
}

let cached: TinyAsrModule | null | undefined;

/** The native module, or null when this build has no such module. */
export function localSpeechModule(): TinyAsrModule | null {
  if (cached !== undefined) return cached;
  try {
    cached = requireOptionalNativeModule<TinyAsrModule>('TinyAsr') ?? null;
  } catch {
    cached = null;
  }
  return cached;
}

/** True when speech to text runs on this phone (the native module is loaded). */
export function isLocalSpeechAvailable(): boolean {
  const module = localSpeechModule();
  if (!module) return false;
  try {
    return module.isAvailable() === true;
  } catch {
    return false;
  }
}
