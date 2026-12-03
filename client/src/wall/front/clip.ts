/**
 * The lead photograph's moving half (run ISA wall-kit F5, ISC-41, ISC-42, ISC-50, ISC-114):
 * when a Live Photo's clip shows, plays on without end, and gives up. Pure, with no DOM and no React, so every rule is
 * proven with made-up events (test/wall-front-page.test.tsx); LeadPhoto.tsx's `ClipFilm` is the thin element
 * around it, driven in the tiny DOM by test/wall-front-motion.test.tsx.
 *
 * The still is always drawn under the clip. The clip shows only while it is `playing`, which it reaches only on
 * a real picture it has actually presented, so the wall never shows a black or empty frame: loading, starting,
 * held before its first frame, and failed all leave the still in view, drifting.
 *
 * - `loading`: the clip fetches, unseen, until it can play through. Too long, or any error (a 404 from a wall
 *   outside the house network, a clip not made yet, a codec the Pi cannot decode), and it has `failed`.
 * - `starting`: asked to play, unseen, until it reports a real picture (width and height above 0; the Pi plays a
 *   clip it cannot decode with a 0 by 0 picture and no error); none within CLIP_STALL_MS is `failed`.
 * - `playing`: shown, playing silently on and on (ISC-41, 2026-11-24: "a continuous loop, just like Harry
 *   Potter, where they're constantly moving"). The element loops (`loop`), and the Burrow makes the clip forward
 *   then backward (server/modules/pensieve/motion.ts), so the wrap has no jump and it never ends, rests or fades.
 *   A stall drops it back to `starting` (the still shows).
 * - `failed`: the element goes, the still drifts, and that address is not asked again for CLIP_RETRY_AFTER_MS.
 *
 * `held` (Pat is up, or the page is turning) pauses it where it is: a clip on screen keeps its frame, a still
 * stays the still, and no clock runs, so nothing times out while held. Letting go carries on.
 */

/** A clip that cannot play through this soon after it starts loading is given up. */
export const CLIP_LOAD_MS = 10_000;
/** A clip asked to play that reports no real picture this soon is given up. */
export const CLIP_STALL_MS = 3_000;
/** An address that failed is not asked again on this load of the wall for this long: one try, never a storm. */
export const CLIP_RETRY_AFTER_MS = 10 * 60_000;

export type ClipPhase = 'loading' | 'starting' | 'playing' | 'failed';
export type ClipState = { phase: ClipPhase; held: boolean };

export type ClipEvent =
  /** It has enough to play through (`canplaythrough`). */
  | { kind: 'ready' }
  /**
   * A look at the element once it plays (each presented frame, `playing`, `timeupdate`): the picture size it
   * reports. On the wall's Pi a clip it cannot decode plays on with a 0 by 0 picture and no error, so only a real
   * picture counts as a frame; none within CLIP_STALL_MS of asking and it has failed.
   */
  | { kind: 'frame'; width: number; height: number }
  /** It is waiting for data mid-play (`waiting`). */
  | { kind: 'stall' }
  /** Its clock for loading or starting ran out. */
  | { kind: 'timeout' }
  /** The element failed, or refused to play for any reason but being paused. */
  | { kind: 'error' }
  /** Pat or a page turn holds it, or lets it go. */
  | { kind: 'hold'; held: boolean };

export function clipStart(held: boolean): ClipState {
  return { phase: 'loading', held };
}

/** The element reports a real picture: a clip the Pi cannot decode reports 0 by 0 while it "plays". */
export const hasPicture = (width: number, height: number) => width > 0 && height > 0;

/** A move to `phase`, keeping the hold. */
const to = (state: ClipState, phase: ClipPhase): ClipState => ({ phase, held: state.held });

export function clipStep(state: ClipState, event: ClipEvent): ClipState {
  if (state.phase === 'failed') return state;
  switch (event.kind) {
    case 'hold':
      return state.held === event.held ? state : { ...state, held: event.held };
    case 'error':
      return to(state, 'failed');
    case 'ready':
      return state.phase === 'loading' ? to(state, 'starting') : state;
    case 'frame':
      return state.phase === 'starting' && hasPicture(event.width, event.height) ? to(state, 'playing') : state;
    case 'stall':
      return state.phase === 'playing' ? to(state, 'starting') : state;
    case 'timeout':
      return clipClock(state) === 'give-up' ? to(state, 'failed') : state;
  }
}

/** Whether the clip is on screen over the still: only once it has presented a frame, and never once failed. */
export const clipShown = (state: ClipState) => state.phase === 'playing';

/** Whether the element should be playing this instant. */
export const clipPlays = (state: ClipState) => !state.held && (state.phase === 'starting' || state.phase === 'playing');

/** Whether the element is still drawn at all: a failed clip leaves only the still. */
export const clipDrawn = (state: ClipState) => state.phase !== 'failed';

/**
 * Which clock runs this instant: the loading deadline, the stall deadline, or none. While held, no clock runs,
 * so a held clip never times out during Pat's turn or a page turn.
 */
export function clipClock(state: ClipState): 'give-up' | null {
  if (state.held) return null;
  if (state.phase === 'loading' || state.phase === 'starting') return 'give-up';
  return null;
}

/** How long the clock that runs in this state is, in milliseconds, or null when none runs. */
export function clipClockMs(state: ClipState): number | null {
  if (clipClock(state) === null) return null;
  return state.phase === 'loading' ? CLIP_LOAD_MS : CLIP_STALL_MS;
}

/** A refused `play()`: paused before it began (`AbortError`) is no failure; anything else is. */
export const playRefused = (name: string) => name !== 'AbortError';

/** Whether an address may be asked for: never failed, or failed long enough ago (`failedAt` from `refusedClips`). */
export const clipMayTry = (failedAt: number | undefined, now: number) => failedAt === undefined || now - failedAt >= CLIP_RETRY_AFTER_MS;

/** Whether a clip is wanted at all: the photograph has one, and the system does not ask for reduced motion. */
export const clipWanted = (motion: string | null, reducedMotion: boolean): motion is string => Boolean(motion) && !reducedMotion;

/** The addresses that failed on this load of the wall, and when. Memory only: a reload starts it empty. */
export const refusedClips = new Map<string, number>();
