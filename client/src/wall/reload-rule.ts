/**
 * When the wall may pick up a new build by reloading itself (run ISA
 * burrow-wall-command-center, ISC-96, ISC-124, ISC-141). The fresh-reload
 * watch (home/fresh.ts) also waits for a minute with nobody touching the wall;
 * this is the rest of the rule, asked at the moment of the reload:
 *
 * - the home board is showing (a door's view is someone's work in progress);
 * - Pat is quiet: no card up, nothing of a run on screen;
 * - no timer runs, rings or stands as the quiet notice: the page is their only record;
 * - no sheet over the home board holds work in progress (hold.ts, run ISA
 *   wall-kit): `held` is the shell's busy hold, whose every
 *   hold lapses four minutes after its last touch. Absent means nothing holds.
 *
 * WallPage calls it with the view and the three readers as they are this
 * instant, never the last render. Pure, so the tests drive it with real states.
 */
import type { WallView } from './contract.ts';
import type { PatNow } from './pat/Pat.tsx';
import type { TimersNow } from './timers/Timers.tsx';

export function wallMayReload(view: WallView, pat: PatNow, timers: TimersNow, held = false): boolean {
  return view === 'home' && !pat.active && pat.phase === 'idle' && !timers.holdsReload && !held;
}
