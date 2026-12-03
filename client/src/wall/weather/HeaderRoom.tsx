/**
 * How the header's row is shared between the weather and the running timers
 * (run ISA wall-kit, the rule agreed with the timers' owner
 * on 2026-11-22): the weather shows in the header only while one timer runs at
 * most and no quiet notice stands. Beside two or more pills, or beside the
 * notice (up to 440 px, it never shrinks), the weather's 340 px would cost the
 * timers a pill, so it steps out and the header is laid out exactly as with no
 * weather at all.
 *
 * The timers' view changes every second while a timer runs, so it is read here,
 * in one small leaf, and never by the header itself: `HeaderRoomGate` reads it
 * and hands the header only the two facts it lays out by, through a context
 * whose value is one of three fixed objects. The gate draws again every second;
 * its children are the header's own elements, which React does not draw again
 * unless one of the two facts changes. Outside the timers' provider there are
 * no timers, so the room is the quiet one.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useTimersFront, type TimersFront } from '../timers/Timers.tsx';

export type HeaderRoom = {
  /** The header row carries something of the timers' (a running timer or the quiet notice): the date shortens. */
  readonly timers: boolean;
  /** The weather may take its place: at most one timer runs and no quiet notice stands. */
  readonly weather: boolean;
};

// The three rooms, made once, so the context's value changes only when one of the two facts does.
const QUIET: HeaderRoom = Object.freeze({ timers: false, weather: true });
const ONE: HeaderRoom = Object.freeze({ timers: true, weather: true });
const FULL: HeaderRoom = Object.freeze({ timers: true, weather: false });

/** The room with no timers: what the header reads outside the gate. */
export const QUIET_ROOM: HeaderRoom = QUIET;

/**
 * The header's room from the timers' own view, both facts from the one view: the weather while
 * `running.length <= 1 && missed === null`, and the row holds the timers' while a timer runs or the notice stands
 * (the same answer as the timers' `useTimersInHeader`, which a test holds it to). Always one of three fixed objects.
 */
export function headerRoom(front: TimersFront): HeaderRoom {
  if (front.missed !== null || front.running.length > 1) return FULL;
  return front.running.length === 1 ? ONE : QUIET;
}

const HeaderRoomContext = createContext<HeaderRoom>(QUIET_ROOM);

/** The leaf that reads the timers each second and hands the header its room. */
export function HeaderRoomGate({ children }: { children?: ReactNode }) {
  return <HeaderRoomContext.Provider value={headerRoom(useTimersFront())}>{children}</HeaderRoomContext.Provider>;
}

/** The header's room this instant: changes only when one of its two facts does. */
export function useHeaderRoom(): HeaderRoom {
  return useContext(HeaderRoomContext);
}
