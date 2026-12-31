// Voice language setting of the phone (TASK-19T), kept in the phone's secure storage.

import * as SecureStore from 'expo-secure-store';
import { isSpeechLanguageChoice, type SpeechLanguageChoice } from './local-speech.ts';

const KEY = 'myagent.speech.language';

let choice: SpeechLanguageChoice = 'auto';
let loaded = false;
let loading: Promise<SpeechLanguageChoice> | null = null;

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
  await SecureStore.setItemAsync(KEY, choice).catch(() => undefined);
  return choice;
}
