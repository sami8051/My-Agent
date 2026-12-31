import { setAudioModeAsync } from 'expo-audio';
import type { AudioMode } from 'expo-audio';

type Mode = Partial<AudioMode>;

// expo-audio has no getter for the active mode. Keep the last mode this app
// applied so the video screen can put it back when it closes.
let current: Mode = {
  allowsRecording: false,
  playsInSilentMode: true,
  shouldPlayInBackground: false,
  interruptionMode: 'mixWithOthers',
};

export function currentAudioMode(): Mode {
  return { ...current };
}

export async function applyAudioMode(next: Mode): Promise<Mode> {
  const previous = { ...current };
  current = { ...current, ...next };
  try {
    await setAudioModeAsync(next);
  } catch (error) {
    current = previous;
    throw error;
  }
  return previous;
}
