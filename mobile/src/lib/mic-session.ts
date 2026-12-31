// Microphone session state machine of the message field (TASK-19C 1).
// It takes the real order of events (press in, recorder start, re-render
// without any event, release, slide, system interruption, max length, Cancel,
// Send) and returns the next state plus the effects the recorder must run.
// Pure, so Node tests can replay the exact order of events.
//
// The view that owns the touch stays mounted for the whole press (the row
// changes around it), so the release always reaches this machine.

import { MIC_CANCEL_DP, MIC_HANDSFREE_DP, micHoldMove, micHoldRelease } from './mic-gesture.ts';

export type MicPhase = 'idle' | 'starting' | 'holding' | 'handsfree' | 'paused';

/** What the recorder must do after an event. 'done' puts the words into the field (TASK-19T). */
export type MicEffect = 'none' | 'start' | 'send' | 'cancel' | 'pause' | 'done';

/** A release or interruption that arrives before the recorder has started. */
export type MicPending = 'send' | 'cancel' | 'handsfree' | 'pause' | null;

export interface MicSessionState {
  phase: MicPhase;
  /** True while the finger of the initial press is still on the microphone button. */
  fingerDown: boolean;
  dx: number;
  dy: number;
  pressStartMs: number;
  cancelArmed: boolean;
  pending: MicPending;
  /** Recorded length kept for the paused row. */
  pausedAtMs: number;
}

export const initialMicSession: MicSessionState = {
  phase: 'idle',
  fingerDown: false,
  dx: 0,
  dy: 0,
  pressStartMs: 0,
  cancelArmed: false,
  pending: null,
  pausedAtMs: 0,
};

export type MicEvent =
  | { type: 'pressIn'; at: number }
  | { type: 'started' }
  | { type: 'startFailed' }
  | { type: 'move'; dx: number; dy: number }
  | { type: 'release'; at: number }
  | { type: 'terminate'; durationMs?: number }
  | { type: 'interrupt'; durationMs?: number }
  | { type: 'maxLength'; durationMs?: number }
  | { type: 'cancel' }
  | { type: 'done' }
  | { type: 'send' };

export interface MicReducerResult {
  state: MicSessionState;
  effects: MicEffect[];
}

function result(state: MicSessionState, ...effects: MicEffect[]): MicReducerResult {
  return { state, effects };
}

function durationOf(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function toPaused(durationMs: number | undefined): MicReducerResult {
  return result(
    {
      ...initialMicSession,
      phase: 'paused',
      pausedAtMs: durationOf(durationMs),
    },
    'pause',
  );
}

/**
 * The next state and recorder effects for one event. A re-render changes
 * nothing here: the machine keeps its phase while the row redraws around the
 * view that owns the touch.
 */
export function micReducer(state: MicSessionState, event: MicEvent): MicReducerResult {
  switch (event.type) {
    case 'pressIn': {
      if (state.phase !== 'idle') return result(state, 'none');
      return result(
        {
          ...initialMicSession,
          phase: 'starting',
          fingerDown: true,
          pressStartMs: event.at,
        },
        'start',
      );
    }
    case 'started': {
      if (state.phase !== 'starting') return result(state, 'none');
      const pending = state.pending;
      if (pending === 'cancel') return result({ ...initialMicSession }, 'cancel');
      if (pending === 'send') return result({ ...initialMicSession }, 'send');
      if (pending === 'handsfree') return result({ ...initialMicSession, phase: 'handsfree' }, 'none');
      if (pending === 'pause') {
        return result({ ...initialMicSession, phase: 'paused', pausedAtMs: state.pausedAtMs }, 'pause');
      }
      return result({ ...state, phase: state.fingerDown ? 'holding' : 'starting', pending: null }, 'none');
    }
    case 'startFailed': {
      if (state.phase !== 'starting') return result(state, 'none');
      return result({ ...initialMicSession }, 'none');
    }
    case 'move': {
      if (state.phase === 'starting' || state.phase === 'holding') {
        const move = micHoldMove({ dx: event.dx, dy: event.dy, mode: 'holding' });
        const cancelArmed = move === 'cancel' || event.dx <= -MIC_CANCEL_DP ? true : event.dx > -MIC_CANCEL_DP / 2 ? false : state.cancelArmed;
        const nextPhase: MicPhase =
          state.phase === 'holding' && move === 'handsfree' ? 'handsfree' : state.phase;
        return result({
          ...state,
          dx: event.dx,
          dy: event.dy,
          cancelArmed,
          phase: nextPhase,
        });
      }
      return result(state, 'none');
    }
    case 'release': {
      if (!state.fingerDown || (state.phase !== 'starting' && state.phase !== 'holding')) {
        return result(state, 'none');
      }
      const elapsedMs = Math.max(0, event.at - state.pressStartMs);
      const decision = micHoldRelease({
        dx: state.dx,
        dy: state.dy,
        elapsedMs,
        mode: 'holding',
        cancelArmed: state.cancelArmed,
      });
      if (state.phase === 'starting') {
        return result({ ...state, fingerDown: false, pending: decision });
      }
      if (decision === 'send') return result({ ...initialMicSession }, 'send');
      if (decision === 'cancel') return result({ ...initialMicSession }, 'cancel');
      return result({ ...state, fingerDown: false, phase: 'handsfree' });
    }
    case 'terminate':
    case 'interrupt': {
      if (state.phase === 'idle' || state.phase === 'paused') return result(state, 'none');
      if (state.phase === 'starting') {
        return result({ ...state, fingerDown: false, pending: 'pause', pausedAtMs: durationOf(event.durationMs) });
      }
      return toPaused(event.durationMs);
    }
    case 'maxLength': {
      if (state.phase !== 'holding' && state.phase !== 'handsfree') return result(state, 'none');
      return toPaused(event.durationMs);
    }
    case 'cancel': {
      if (state.phase === 'idle') return result(state, 'none');
      return result({ ...initialMicSession }, 'cancel');
    }
    case 'done': {
      if (state.phase !== 'handsfree' && state.phase !== 'paused') return result(state, 'none');
      return result({ ...initialMicSession }, 'done');
    }
    case 'send': {
      if (state.phase !== 'handsfree' && state.phase !== 'paused') return result(state, 'none');
      return result({ ...initialMicSession }, 'send');
    }
    default:
      return result(state, 'none');
  }
}

/** True while a recording row is on screen (microphone on or paused with a file). */
export function micShowsRow(state: MicSessionState): boolean {
  return state.phase !== 'idle';
}

/** True while the microphone itself is on (not paused). */
export function micIsLive(state: MicSessionState): boolean {
  return state.phase === 'starting' || state.phase === 'holding' || state.phase === 'handsfree';
}

/** The row offers Send only once the finger is up or the recorder stopped at its limit/interruption. */
export function micShowsSend(state: MicSessionState): boolean {
  return state.phase === 'handsfree' || state.phase === 'paused';
}

/** Done puts the words into the field to read and correct (hands-free or paused with words). */
export function micShowsDone(state: MicSessionState): boolean {
  return state.phase === 'handsfree' || state.phase === 'paused';
}

/** Slide-up target only works while the finger holds on the button. */
export const MIC_HANDS_FREE_DP = MIC_HANDSFREE_DP;
