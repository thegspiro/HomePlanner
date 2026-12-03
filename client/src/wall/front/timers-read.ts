/**
 * What the front page reads of the wall's timers (run ISA wall-kit
 * F5, ISC-47, ISC-48, ISC-108): the timers' own read-only front view
 * (timers/Timers.tsx `useTimersFront`, the timers owner's), never their state.
 * The front page shows a timer's words and holds nothing of them: it never
 * starts, stops, stores, logs or sends one.
 *
 * - `ringing`: a timer has reached zero (the done card is up or coming), or its
 *   quiet notice stands: the front page comes down at once and stays down, so
 *   neither the done card nor the notice's tag is ever covered.
 * - `ids`: which timers run, so a new one comes through (the timers' own
 *   "Timer set" card shows over the board).
 *
 * The view changes every second while a timer runs, so it is read in small
 * leaves only. `FrontTimerHoldsGate` reads it and hands the page its holds
 * through a context whose value changes only when a hold does (a timer starts
 * or ends, the alarm comes or goes, the notice stands or goes); the gate's
 * children are the page's own elements, which React does not draw again for a
 * second ticking by. STOP PRESS reads the running timers in its own leaf.
 */
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';
import { useTimersFront, type TimerFront, type TimersFront } from '../timers/Timers.tsx';

export type FrontTimerHolds = { ringing: boolean; ids: string };

/** The front page's holds from the timers' view: pure, so a test reads it from a view it makes. */
export function frontTimerHolds(view: TimersFront): FrontTimerHolds {
  return { ringing: view.alarm || view.missed !== null, ids: view.running.map((timer) => timer.id).join('|') };
}

/** No timer running, none ringing, no notice: the holds outside the gate. */
export const NO_TIMER_HOLDS: FrontTimerHolds = Object.freeze({ ringing: false, ids: '' });

const FrontTimerHoldsContext = createContext<FrontTimerHolds>(NO_TIMER_HOLDS);

/** The leaf that reads the timers each second and hands the page its holds, the same object until one changes. */
export function FrontTimerHoldsGate({ children }: { children?: ReactNode }) {
  const { ringing, ids } = frontTimerHolds(useTimersFront());
  const holds = useMemo<FrontTimerHolds>(() => ({ ringing, ids }), [ringing, ids]);
  return createElement(FrontTimerHoldsContext.Provider, { value: holds }, children);
}

/** The page's timer holds this instant, from the gate above it. */
export function useFrontTimerHolds(): FrontTimerHolds {
  return useContext(FrontTimerHoldsContext);
}

/** The running timers, soonest first, each with its own words and clock, for STOP PRESS. */
export function useFrontTimersRunning(): readonly TimerFront[] {
  return useTimersFront().running;
}
