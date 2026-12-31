// Voice language setting of the phone (TASK-19T), kept in the phone's secure
// storage as an offline copy and in /api/shared-settings as the truth (TASK-19W).

import * as SecureStore from 'expo-secure-store';
import { isSpeechLanguageChoice, type SpeechLanguageChoice } from './local-speech.ts';
import {
  getSharedSettingsValues,
  subscribeSharedSettings,
  writeSharedSetting,
} from '../state/shared-settings';

const KEY = 'myagent.speech.language';

let choice: SpeechLanguageChoice = 'auto';
let loaded = false;
let loading: Promise<SpeechLanguageChoice> | null = null;

subscribeSharedSettings(() => {
  const next = getSharedSettingsValues().voiceLanguage;
  if (next !== choice) {
    choice = next;
    loaded = true;
  }
});

export function getSpeechLanguageChoice(): SpeechLanguageChoice {
  return choice;
}

export function ensureSpeechLanguageLoaded(): Promise<SpeechLanguageChoice> {
  if (loaded) return Promise.resolve(choice);
  if (loading) return loading;
  loading = SecureStore.getItemAsync(KEY)
    .then((raw) => {
      if (isSpeechLanguageChoice(raw)) choice = raw;
    })
    .catch(() => undefined)
    .then(() => {
      loaded = true;
      loading = null;
      return choice;
    });
  return loading;
}

export async function saveSpeechLanguageChoice(next: SpeechLanguageChoice): Promise<SpeechLanguageChoice> {
  choice = isSpeechLanguageChoice(next) ? next : 'auto';
  loaded = true;
  writeSharedSetting('voiceLanguage', choice);
  return choice;
}
