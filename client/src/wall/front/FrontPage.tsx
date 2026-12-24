/**
 * The Daily Burrow (run ISA wall-kit F5, ISC-40 to ISC-51,
 * ISC-108 to ISC-114, ISC-129 to ISC-131, ISC-154): lane F's file.
 *
 * The shell mounts this once, as a layer over the home board, only while the
 * home board shows and the memories viewer is closed, under Pat's layer and
 * the timers' (WallPage.tsx). It is never a view: the reload rule reloads only
 * on home (reload-rule.ts), so a new build reaches the wall while it is up
 * (ISC-111), and it takes no busy hold. After a reload the wall comes back on
 * the home board, and five quiet minutes later on the front page again; it
 * keeps nothing between loads.
 *
 * It decides for itself when to show (front.ts `frontStep`): five minutes with
 * no touch and no voice, never while Pat is up, a sheet over the board is in
 * use (the busy hold), a timer rings, or in the night hours. A touch anywhere
 * but the photograph takes it down at once and reaches nothing under it; a
 * tap on the photograph opens the memories viewer on it, and closing the
 * viewer comes back to the home board (ISC-131). It never plays sound.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { WallFrontPageProps } from '../contract.ts';
import { useWallHeld } from '../hold.ts';
import { wallSlides } from '../../screens/PensieveWall.tsx';
import { FrontPageView } from './FrontPageView.tsx';
import { CLIP_RETRY_AFTER_MS, clipMayTry, refusedClips } from './clip.ts';
import { FrontTimerHoldsGate, useFrontTimerHolds } from './timers-read.ts';
import {
  FRONT_CHECK_MS, FRONT_LET_GO_MS, LEAD_TURN_MS, TURN_MS, anyHold, frontDrawn, frontStart, frontStep, inNightHours, leadOrder, restHours,
  type FrontHolds, type FrontInput, type FrontState,
} from './front.ts';

export const READY: boolean = true;

/** The lead photograph's turn: which of the lead photographs is anchored on screen, and whether the page is turning to the next. */
type LeadTurn = { at: number; shownSrc: string | null; comingSrc: string | null; turning: boolean };

/**
 * The timers' view changes every second while one runs; the page reads only its holds, from the gate, so it draws
 * again when a hold changes (a timer starts or ends, the alarm, the notice), never for a second ticking by. STOP
 * PRESS is its own leaf and draws each second (FrontPageView.tsx).
 */
export function FrontPage(props: WallFrontPageProps) {
  return <FrontTimerHoldsGate><FrontPageLayer {...props} /></FrontTimerHoldsGate>;
}

function FrontPageLayer({ panel, now, lost, patActive, openPhoto }: WallFrontPageProps) {
  const held = useWallHeld();
  const timers = useFrontTimerHolds();
  const [state, apply] = useReducer((current: FrontState, input: FrontInput) => frontStep(current, input), Date.now(), frontStart);
  const rest = restHours(panel?.blocks.pensieve?.front);

  // What holds the wall this instant, written at each render and read by the clock's own callback (never inside an updater).
  const holds = useRef<FrontHolds>({ pat: patActive, held, ringing: timers.ringing, night: false });
  holds.current = { pat: patActive, held, ringing: timers.ringing, night: false };
  // The phase drawn, written at each render and read by the clock's own callback (never inside an updater).
  const phase = useRef(state.phase);
  phase.current = state.phase;

  // While a hold stands with the board showing, each second's check moves only the instant the quiet will count from
  // when the hold ends: the newest such check is kept here and handed to the rules before anything else they hear,
  // exactly as if it had been heard on its second. So the layer does not draw again every second of an alarm, the
  // notice, Pat or the night for a state it does not show.
  const heldCheck = useRef<FrontInput | null>(null);
  const dispatch = useCallback((input: FrontInput) => {
    const kept = heldCheck.current;
    heldCheck.current = null;
    if (kept) apply(kept);
    apply(input);
  }, []);

  // The clock: every second, read the time and what holds the wall, and let the rules decide.
  useEffect(() => {
    const tick = () => {
      const holdsNow: FrontHolds = { ...holds.current, night: inNightHours(new Date(), rest) };
      const check: FrontInput = { kind: 'tick', at: Date.now(), holds: holdsNow };
      if (phase.current === 'board' && anyHold(holdsNow)) heldCheck.current = check;
      else dispatch(check);
    };
    const timer = window.setInterval(tick, FRONT_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [rest.from, rest.to]);

  // Pat waking, a sheet taken up or a timer ringing comes through at once, not at the next second; and the
  // moment the last of them ends, the five quiet minutes start from then (ISC-109): the clock is told the hold
  // that just ended, as at its last instant.
  const wasHeld = useRef<FrontHolds | null>(null);
  useEffect(() => {
    const current = { ...holds.current };
    const any = current.pat || current.held || current.ringing;
    if (any) dispatch({ kind: 'tick', at: Date.now(), holds: current });
    else if (wasHeld.current) dispatch({ kind: 'tick', at: Date.now(), holds: wasHeld.current });
    wasHeld.current = any ? current : null;
  }, [patActive, held, timers.ringing]);

  // A timer starting comes through the front page (ISC-47): the timers' own "Timer set" card shows over the board.
  const started = useRef(timers.ids);
  useEffect(() => {
    const before = new Set(started.current.split('|'));
    if (timers.ids && timers.ids.split('|').some((id) => !before.has(id))) dispatch({ kind: 'arrival', at: Date.now() });
    started.current = timers.ids;
  }, [timers.ids]);

  // A finger anywhere on the wall: the quiet starts over, and on the front page it begins taking it down.
  // A key is a whole touch at once, unless Enter or Space is activating the focused lead photograph button.
  useEffect(() => {
    const onLeadTarget = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      return Boolean(target?.closest('[data-front-lead]'));
    };
    const touched = (event: Event) => {
      dispatch({ kind: 'touch', at: Date.now(), onLead: onLeadTarget(event) });
    };
    const keyed = (event: Event) => {
      const key = 'key' in event ? (event as KeyboardEvent).key : '';
      if ((key === 'Enter' || key === ' ') && onLeadTarget(event)) {
        dispatch({ kind: 'touch', at: Date.now(), onLead: true });
        return;
      }
      dispatch({ kind: 'touch', at: Date.now(), onLead: false });
      dispatch({ kind: 'let-go', at: Date.now() });
    };
    window.addEventListener('pointerdown', touched, { capture: true, passive: true });
    window.addEventListener('keydown', keyed, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', touched, { capture: true });
      window.removeEventListener('keydown', keyed, { capture: true });
    };
  }, []);

  // The finger that is taking the page down lets go: on its tap the board is back; a drag or a cancelled touch
  // lets it back a moment after it lifts. The layer is still there for that tap, so it reaches nothing under it.
  const letGo = useCallback(() => dispatch({ kind: 'let-go', at: Date.now() }), []);
  const lifted = useCallback(() => { window.setTimeout(letGo, FRONT_LET_GO_MS); }, [letGo]);

  // The lead photograph: today's Live Photos, else today's stills, else the library's (`leadOrder`), turning on an interval while the page is up.
  const [, bumpClips] = useState(0);
  const liveEntries = panel?.blocks.pensieve?.front?.live;
  const onClipFailed = useCallback(() => bumpClips((n) => n + 1), []);
  const order = leadOrder(wallSlides(panel?.blocks.pensieve), panel?.blocks.pensieve?.front);
  useEffect(() => {
    if (!liveEntries?.length) return undefined;
    const nowMs = Date.now();
    let soonest: { motion: string; wait: number } | null = null;
    for (const entry of liveEntries) {
      const failedAt = refusedClips.get(entry.motion);
      if (failedAt === undefined || clipMayTry(failedAt, nowMs)) continue;
      const wait = Math.max(1, CLIP_RETRY_AFTER_MS - (nowMs - failedAt));
      if (!soonest || wait < soonest.wait) soonest = { motion: entry.motion, wait };
    }
    if (!soonest) return undefined;
    const target = soonest.motion;
    const timer = window.setTimeout(() => {
      refusedClips.delete(target);
      bumpClips((n) => n + 1);
    }, soonest.wait);
    return () => window.clearTimeout(timer);
  }, [liveEntries, order.length]);
  const [turn, setTurn] = useState<LeadTurn>({ at: 0, shownSrc: null, comingSrc: null, turning: false });
  const orderRef = useRef(order);
  orderRef.current = order;
  const lastDrawnSrc = useRef<string | null>(null);
  const up = state.phase === 'front';
  const count = order.length;

  let shownIdx = -1;
  if (count > 0) {
    const anchor = turn.shownSrc ?? lastDrawnSrc.current;
    const found = anchor ? order.findIndex((entry) => entry.slide.src === anchor) : -1;
    shownIdx = found >= 0 ? found : turn.at % count;
  }
  const shown = shownIdx >= 0 ? order[shownIdx]! : null;
  let coming: (typeof order)[number] | null = null;
  if (shown && count > 1 && turn.turning) {
    const dest = turn.comingSrc ? order.findIndex((entry) => entry.slide.src === turn.comingSrc) : -1;
    coming = dest >= 0 && dest !== shownIdx ? order[dest]! : order[(shownIdx + 1) % count]!;
  }

  useEffect(() => {
    lastDrawnSrc.current = shown?.slide.src ?? null;
    if (turn.turning && count < 2) {
      setTurn((current) => (current.turning ? { ...current, shownSrc: shown?.slide.src ?? null, comingSrc: null, turning: false } : current));
    } else if (turn.shownSrc !== null && turn.shownSrc !== (shown?.slide.src ?? null)) {
      setTurn((current) => (current.shownSrc === (shown?.slide.src ?? null) ? current : { ...current, shownSrc: shown?.slide.src ?? null }));
    }
  }, [turn.turning, turn.shownSrc, count, shown?.slide.src]);

  useEffect(() => {
    if (!up || count < 2) return undefined;
    const every = window.setInterval(() => setTurn((current) => {
      if (current.turning) return current;
      const list = orderRef.current;
      if (list.length < 2) return current;
      const anchor = current.shownSrc ?? lastDrawnSrc.current;
      const cur = anchor ? list.findIndex((entry) => entry.slide.src === anchor) : -1;
      const from = cur >= 0 ? cur : current.at % list.length;
      const next = (from + 1) % list.length;
      return { at: from, shownSrc: list[from]!.slide.src, comingSrc: list[next]!.slide.src, turning: true };
    }), LEAD_TURN_MS);
    return () => window.clearInterval(every);
  }, [up, count]);
  useEffect(() => {
    if (!turn.turning) return undefined;
    const done = window.setTimeout(() => setTurn((current) => {
      const list = orderRef.current;
      if (!list.length) return { at: 0, shownSrc: null, comingSrc: null, turning: false };
      const dest = current.comingSrc ? list.findIndex((entry) => entry.slide.src === current.comingSrc) : -1;
      const next = dest >= 0 ? dest : (current.at + 1) % list.length;
      return { at: next, shownSrc: list[next]!.slide.src, comingSrc: null, turning: false };
    }), TURN_MS);
    return () => window.clearTimeout(done);
  }, [turn.turning]);

  if (!frontDrawn(state)) return null;
  return (
    <div className="wall-front-catch" onClick={letGo} onPointerUp={lifted} onPointerCancel={lifted}>
      <FrontPageView
        panel={panel}
        now={now}
        lost={lost}
        lead={shown ? { shown, coming } : null}
        leaving={state.phase === 'leaving'}
        motionHeld={patActive}
        onOpen={openPhoto}
        onClipFailed={onClipFailed}
      />
    </div>
  );
}
