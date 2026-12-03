/**
 * The home board's Timer control (run ISA wall-kit F11,
 * ISC-95, ISC-128): lane I's file, in the header's timer place
 * (home/places.ts, WALL_PLACES.timer) after the running timers' pills. The
 * control and its sheet live in `Control.tsx`; a sheet open over the board
 * holds the wall with `useWallHold` (hold.ts).
 *
 * Off in every commit (ISC-128): a timer that only the page keeps is never
 * offered, and a touch-started timer rings out loud and answers to voice only
 * once the house's intent door is proven at the house (the 45-second test,
 * ISC-97). While READY is false the header gives it no place and it draws
 * nothing; the server's door (`server/modules/map/timer-start.ts`) has its own
 * READY, false too, and answers 404.
 */
import { TimerStartControl } from './Control.tsx';
import type { TimerSend } from './calls.ts';

export const READY: boolean = true;

export function TimerControl({ ready = READY, send }: { ready?: boolean; send?: TimerSend }) {
  return ready ? <TimerStartControl send={send} /> : null;
}
