/**
 * The timers' front view: what a reader outside this folder may see of them (run ISA burrow-wall-command-center,
 * F8, ISC-213). Read-only and pure. It carries the words and figures the pills and the list draw, built from the
 * model's own helpers at the model's own clock, so it is never a second apart from them. It carries no action and
 * none of the model's inner state (the wait, the done card, the list, the replay window).
 *
 * A timer's name is something a person said aloud. A reader shows it and nothing more: it never stores it, logs it
 * or sends it anywhere (ISC-95).
 */
import {
  missedWords,
  timerClock,
  timerLabel,
  timerSecondsLeft,
  timerShare,
  timerShortName,
  timerSoon,
  type TimersState,
} from './model.ts';

/**
 * One running timer, as the pills draw it. `label` and `short` carry the name a person said, or the timer's length
 * when it had none: a reader shows them and nothing more, never stores, logs or sends them (ISC-95).
 */
export interface TimerFront {
  id: string;
  /** "Pasta timer", or "45 minute timer" when it has no name. */
  label: string;
  /** "Pasta", or "45 min": the pill's name. */
  short: string;
  secondsLeft: number;
  /** "9:59", "1:05:59": the pill's time text. */
  clock: string;
  totalSeconds: number;
  /** How much of the timer has gone, 0 to 100. */
  share: number;
  /** In its last minute. */
  soon: boolean;
}

export interface TimersFront {
  /** Running timers, soonest first. */
  running: TimerFront[];
  /** A timer has reached zero: its done card is up, or will be within the page's wait. */
  alarm: boolean;
  /**
   * The quiet notice's words while an unanswered alarm stands, else null. The name is something a person said: a
   * reader shows it and nothing more, never stores, logs or sends it (ISC-95).
   */
  missed: { name: string; when: string } | null;
}

/** The timers as a reader outside this folder may see them, at the state's own clock. */
export function timersFront(state: TimersState): TimersFront {
  return {
    running: state.timers.map((timer) => {
      const secondsLeft = timerSecondsLeft(timer, state.now);
      return {
        id: timer.id,
        label: timerLabel(timer),
        short: timerShortName(timer),
        secondsLeft,
        clock: timerClock(secondsLeft),
        totalSeconds: timer.totalSeconds,
        share: timerShare(timer, state.now),
        soon: timerSoon(timer, state.now),
      };
    }),
    alarm: state.ringing !== null || state.due.length > 0,
    missed: state.missed ? missedWords(state.missed) : null,
  };
}
