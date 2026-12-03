/**
 * The Timer sheet's state as a pure function of (state, tap) (run ISA
 * wall-kit F11, ISC-95). Two taps start a timer: TIMER, then
 * a length. Three with a name: TIMER, a name, a length. Three typed: TIMER,
 * the minutes, START. A tap that starts one hands back what to send; the sheet
 * then waits for the house's answer and either closes or says what went wrong.
 *
 * Nothing here counts a timer down: the house counts it, and the wall hears it
 * on the voice service's feed like any spoken timer (ISC-128).
 */
import { TIMER_LENGTHS, TIMER_NAME_CHOICES, TYPED_MAX_MINUTES } from './presets.ts';

export type TimerProblem = 'not_set_up' | 'house' | 'too_many' | 'away' | 'failed';

export type TimerSheetState = {
  open: boolean;
  /** The chosen name's key, or null for none. */
  name: string | null;
  /** The digits typed so far, as minutes. */
  typed: string;
  /** A start is on its way to the house: every start button rests until it answers. */
  sending: boolean;
  problem: TimerProblem | null;
};

export type TimerTap =
  | { kind: 'open' }
  | { kind: 'close' }
  | { kind: 'name'; key: string }
  | { kind: 'typed'; value: string }
  | { kind: 'length'; minutes: number }
  | { kind: 'start-typed' };

export type TimerAnswer = { kind: 'answer'; ok: true } | { kind: 'answer'; ok: false; problem: TimerProblem };

/** What a starting tap asks the house for. */
export type TimerStartAsk = { seconds: number; name: string | null };

export const CLOSED: TimerSheetState = { open: false, name: null, typed: '', sending: false, problem: null };

/** The minutes typed, or null when nothing usable is typed. */
export function typedMinutes(typed: string): number | null {
  if (!/^\d{1,3}$/.test(typed)) return null;
  const minutes = Number(typed);
  return minutes >= 1 && minutes <= TYPED_MAX_MINUTES ? minutes : null;
}

export function timerTap(state: TimerSheetState, tap: TimerTap): { state: TimerSheetState; start?: TimerStartAsk } {
  switch (tap.kind) {
    case 'open':
      return { state: { ...CLOSED, open: true } };
    case 'close':
      return { state: CLOSED };
    case 'name': {
      if (!state.open || state.sending || !TIMER_NAME_CHOICES.some((choice) => choice.key === tap.key)) return { state };
      return { state: { ...state, name: state.name === tap.key ? null : tap.key, problem: null } };
    }
    case 'typed':
      if (!state.open || state.sending) return { state };
      return { state: { ...state, typed: tap.value, problem: null } };
    case 'length': {
      if (!state.open || state.sending || !TIMER_LENGTHS.includes(tap.minutes)) return { state };
      return { state: { ...state, sending: true, problem: null }, start: { seconds: tap.minutes * 60, name: state.name } };
    }
    case 'start-typed': {
      const minutes = typedMinutes(state.typed);
      if (!state.open || state.sending || minutes === null) return { state };
      return { state: { ...state, sending: true, problem: null }, start: { seconds: minutes * 60, name: state.name } };
    }
  }
}

/** The house's answer to a start: the sheet closes on a timer started, and says why on anything else. */
export function timerAnswer(state: TimerSheetState, answer: TimerAnswer): TimerSheetState {
  if (!state.open || !state.sending) return state;
  return answer.ok ? CLOSED : { ...state, sending: false, problem: answer.problem };
}

/** A start's refusal, read from the route's status and reason. */
export function problemOf(status: number | null, reason: unknown): TimerProblem {
  if (status === 404) return 'away';
  if (reason === 'not_set_up') return 'not_set_up';
  if (reason === 'too_many') return 'too_many';
  if (reason === 'house_said_no' || reason === 'house_unreachable') return 'house';
  return 'failed';
}

/** A refusal in words, so a tap that did nothing never looks like a broken button. Every line names the voice road too. */
export function problemWords(problem: TimerProblem): string {
  switch (problem) {
    case 'not_set_up': return 'Timers by touch are not set up yet. Say “Hey Pat, set a timer”.';
    case 'away': return 'Timers by touch work at home only. Say “Hey Pat, set a timer”.';
    case 'too_many': return 'That is a lot of timers at once. Wait a moment and try again.';
    case 'house': return 'The house did not start it. Try again, or say “Hey Pat, set a timer”.';
    case 'failed': return 'That did not go through. Try again, or say “Hey Pat, set a timer”.';
  }
}
