// Voice message player rules in the chat (TASK-19D 4). Pure, so Node tests
// can check the length and position text and the play/pause decision.

/** Player time text: 0:07, 1:02. */
export function audioClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** Position in seconds, kept between 0 and the known length. */
export function audioPosition(currentSeconds: number, durationSeconds: number): number {
  if (!Number.isFinite(currentSeconds) || currentSeconds <= 0) return 0;
  if (Number.isFinite(durationSeconds) && durationSeconds > 0) return Math.min(currentSeconds, durationSeconds);
  return currentSeconds;
}

/** Played part of the track from 0 to 1. */
export function audioProgress(currentSeconds: number, durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  const position = audioPosition(currentSeconds, durationSeconds);
  return Math.min(1, Math.max(0, position / durationSeconds));
}

export type VoiceToggleAction = 'pause' | 'restart' | 'play';

/** What the play/pause button does now: pause, start again from the top, or play. */
export function voiceToggleAction(status: {
  playing: boolean;
  currentTime: number;
  duration: number;
  didJustFinish?: boolean;
}): VoiceToggleAction {
  if (status.playing) return 'pause';
  const atEnd =
    status.didJustFinish === true ||
    (Number.isFinite(status.duration) && status.duration > 0 && status.currentTime >= status.duration - 0.05);
  return atEnd ? 'restart' : 'play';
}
