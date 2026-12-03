// The page region: the routed screen's box, `.main` (smooth pass, repo Phase 52; CONTRACT.md §1.4, §6,
// §9). It owns the hold (a first or partly kept visit stays unpainted and untouchable for at most HOLD_CAP_MS while
// its reads arrive, so no waiting line flashes, ISC-28), its sibling the confirmation (a visit painted from memory is
// visible at once and inert until its first reads have answered and the answers are on screen, capped at
// EARLIER_AFTER_MS, so nobody can act on, or write back, a remembered copy), the scroll a visit lands on (top on a tap,
// the remembered spot on Back, ISC-41 to ISC-43), the earlier-copy line (ISC-36) and the page change's entry (§9,
// Alex's pick: Fade in).
// Every decision a first frame depends on is taken synchronously in afterCommit(), before the browser can paint.
// Nothing here touches window or document at import time.

import { useEffect, useState, type JSX } from 'react';
import {
  EARLIER_AFTER_MS,
  HOLD_CAP_MS,
  currentVisit,
  documentRetired,
  onEarlierCopy,
  onRetired,
  visitReads,
  visitSettled,
  visitWarm,
  type EarlierCopy,
  type VisitId,
} from './kept.ts';
import type { Direction } from './navigation.ts';
import { words as houseWords } from './words.ts';

export type PageChangeKind = 'off' | 'fade' | 'slide' | 'rise';
/** Alex's pick in the feel lab, 2026-11-12: "Fade in" (ISA Decisions, ISC-15, ISC-50). The old page goes at once and
 *  the new one fades in where it sits, over --motion-base on --ease-out (family-shell.css). */
export const PAGE_CHANGE: PageChangeKind = 'fade';

export type RegionMove = {
  readonly visit: VisitId;
  readonly direction: Direction;          // §9.2
  readonly scrollTo: number;              // 0 forward; the target entry's remembered offset on Back/Forward
  readonly motion: boolean;               // navigation's verdict before page-region's own exclusions (§9.3)
};

/** After the cap, a Back's spot is still re-applied until it is reached, the person scrolls, or this long after the
 *  visit's commit (§6.1). */
const RESTORE_LIMIT_MS = 1000;
/** When the reads settle and the answers changed nothing on screen, the hold lifts after this long (§6.1). */
const QUIET_LIFT_MS = 32;
/** A spot within this many pixels of its target counts as reached (ISC-41's bar). */
const REACHED_PX = 2;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar']);

type Visit = {
  readonly move: RegionMove;
  readonly from: string;
  readonly to: string;
  readonly commitAt: number;
  decided: boolean;
  held: boolean;
  settled: boolean;
  /** The visit's answers are on screen: nothing was outstanding when it was decided, it is warm, or a mutation of
   *  `.main` came after its reads settled (or the quiet fallback passed). Only then can a cold hold lift. */
  rendered: boolean;
  /** This visit's FRESH answers are on screen: nothing was outstanding when it was decided, or a mutation of `.main`
   *  (or the quiet fallback) came after its reads settled. A warm visit is `rendered` from its commit (the copy is on
   *  screen) but not `answered` until its re-reads land. Until then a page painted from memory stays inert. */
  answered: boolean;
  counted: boolean;
  readonly undo: Array<() => void>;
};

let region: HTMLElement | null = null;
let shownPath: string | null = null;
let showing: Visit | null = null;
const effectsRan = new Set<VisitId>();
let restoring: (() => void) | null = null;
let entryUndo: (() => void) | null = null;

function clock(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function scrollWindow(top: number): void {
  if (typeof window === 'undefined') return;
  window.scrollTo(0, top);
}

function reached(top: number): boolean {
  return Math.abs(window.scrollY - top) <= REACHED_PX;
}

/** The document can show `top` at the window's top edge. */
function tallEnough(top: number): boolean {
  if (top <= REACHED_PX) return true;
  const root = document.documentElement;
  return root.scrollHeight - window.innerHeight >= top - REACHED_PX;
}

function stop(visit: Visit): void {
  for (const undo of visit.undo.splice(0)) undo();
}

/** App: <div className="main perch-clearance" ref={regionRef}>. The hold and the entry live on this node. */
export function regionRef(node: HTMLElement | null): void {
  if (node === region) return;
  if (region) {
    unhold(region);
    region.removeAttribute('data-enter');
  }
  if (showing) stop(showing);
  restoring?.();
  entryUndo?.();
  region = node;
  if (!node || typeof window === 'undefined') return;
  if (shownPath === null) shownPath = window.location.pathname;
  armFirstScreen(node);
}

/** The region attached: App rendered its first screen for a person (a direct load, a sign-in, a return from a
 *  screen with no shell). That screen's reads go out in its effects, after this commit, so it is held from here, in
 *  the commit, before the browser can paint (ISC-28). PageMark's effect decides it like any visit, bounded by the cap
 *  counted from now. A push or pop committing in this same flush replaces it at once in afterCommit. */
function armFirstScreen(node: HTMLElement): void {
  if (showing) stop(showing);
  const to = window.location.pathname;
  const visit: Visit = {
    move: { visit: currentVisit(), direction: 'forward', scrollTo: window.scrollY, motion: false },
    from: to,
    to,
    commitAt: clock(),
    decided: false,
    held: false,
    settled: false,
    rendered: false,
    answered: false,
    counted: false,
    undo: [],
  };
  shownPath = to;
  showing = visit;
  hold(visit, node);
}

/** navigation calls this synchronously right after flushSync(render) returns (§6). */
export function afterCommit(move: RegionMove): void {
  if (showing) stop(showing);
  restoring?.();
  entryUndo?.();
  const to = typeof window === 'undefined' ? '' : window.location.pathname;
  const visit: Visit = {
    move,
    from: shownPath ?? to,
    to,
    commitAt: clock(),
    decided: false,
    held: false,
    settled: false,
    rendered: false,
    answered: false,
    counted: false,
    undo: [],
  };
  shownPath = to;
  showing = visit;
  for (const old of [...effectsRan]) if (old < move.visit - 8) effectsRan.delete(old);

  const node = region;
  if (!node) {
    scrollWindow(move.scrollTo);
    return;
  }
  if (effectsRan.has(move.visit)) {
    decide(visit, node);
    return;
  }
  // React deferred this visit's effects (a go() made inside an effect): keep the page held and decide when PageMark
  // reports, still bounded by the cap (§6.2).
  scrollWindow(Math.min(move.scrollTo, Math.max(0, document.documentElement.scrollHeight - window.innerHeight)));
  hold(visit, node);
}

function decide(visit: Visit, node: HTMLElement): void {
  visit.decided = true;
  const target = visit.move.scrollTo;
  scrollWindow(target);
  const reads = visitReads(visit.move.visit);
  visit.answered = reads.outstanding === 0;
  if (visitWarm(visit.move.visit)) {
    visit.rendered = true;                // every keepable read had its copy: the content is in this commit
    if (reached(target)) {
      release(visit, node);
      return;
    }
    hold(visit, node);   // a warm Back that cannot reach its spot yet is held like a cold visit (§6.1)
    armLift(visit, node);
    return;
  }
  visit.counted = reads.keepable.size + reads.neverKept.size > 0;
  visit.rendered = reads.outstanding === 0;
  if (reads.outstanding === 0 && reached(target)) {
    release(visit, node);   // nothing outstanding: not held
    return;
  }
  // Something is outstanding, or a Back's spot is not reachable yet: held until both are done or the cap passes.
  hold(visit, node);
  armLift(visit, node);
}

/** The hold: the region is unpainted (the CSS on [data-settling]) and inert, so nothing in it can be operated, by
 *  pointer, by keyboard, or through a descendant that sets its own pointer-events. Every way a hold ends goes through
 *  unhold: lift (the answers rendered, or the cap), release, a newer visit's decision, and the region's detach. */
function hold(visit: Visit, node: HTMLElement): void {
  if (visit.held) return;
  visit.held = true;
  node.setAttribute('data-settling', '');
  node.inert = true;
  const wait = Math.max(0, HOLD_CAP_MS - (clock() - visit.commitAt));
  const cap = setTimeout(() => lift(visit, node), wait);
  visit.undo.push(() => clearTimeout(cap));
}

/** A held visit lifts when its reads have settled, its answers are on screen and, on Back, the page is tall enough
 *  for its spot. Settling is only readiness: the answers render in a later React commit, so the lift happens in the
 *  `.main` mutation callback that follows that commit (a microtask before the paint), or QUIET_LIFT_MS after the
 *  settlement when an answer changed nothing on screen (§6.1). A resize alone never counts as the answers. */
function armLift(visit: Visit, node: HTMLElement): void {
  const check = () => {
    if (showing !== visit || !visit.held) return;
    if (visit.settled && visit.rendered && tallEnough(visit.move.scrollTo)) lift(visit, node);
  };
  const mutated = () => {
    if (visit.settled) { visit.rendered = true; visit.answered = true; }
    check();
  };
  if (typeof MutationObserver !== 'undefined') {
    const mutations = new MutationObserver(mutated);
    mutations.observe(node, { subtree: true, childList: true, characterData: true });
    visit.undo.push(() => mutations.disconnect());
  }
  if (typeof ResizeObserver !== 'undefined') {
    const sizes = new ResizeObserver(check);
    sizes.observe(node);
    visit.undo.push(() => sizes.disconnect());
  }
  void visitSettled(visit.move.visit, HOLD_CAP_MS, visit.commitAt).then((how) => {
    if (showing !== visit || !visit.held) return;
    if (how === 'cap') {
      lift(visit, node);
      return;
    }
    visit.settled = true;
    check();                              // lifts now only when the answers were already on screen
    const quiet = setTimeout(() => { visit.rendered = true; visit.answered = true; check(); }, QUIET_LIFT_MS);
    visit.undo.push(() => clearTimeout(quiet));
  });
}

function lift(visit: Visit, node: HTMLElement): void {
  if (showing !== visit || !visit.held) return;
  visit.held = false;
  stop(visit);
  const target = visit.move.scrollTo;
  scrollWindow(target);
  unhold(node);
  if (!reached(target)) keepRestoring(visit, node);
  startEntry(visit, node);
  confirm(visit, node);
}

function release(visit: Visit, node: HTMLElement): void {
  visit.held = false;
  stop(visit);
  unhold(node);
  startEntry(visit, node);
  confirm(visit, node);
}

function unhold(node: HTMLElement): void {
  node.removeAttribute('data-settling');
  node.inert = false;
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/** The confirmation, the hold's sibling: a visit that shows anything kept() or keptPage() handed it is visible at once
 *  and inert until this visit's first reads have answered (success, failure or refusal) and the answers are on screen,
 *  so nothing a person does can act on, or send back, the remembered copy. Painted, so ISC-27's first frame is
 *  unchanged; inert, so no tap, click, key, focus or form submission reaches anything in `.main`, whatever
 *  pointer-events a descendant sets. The shell's bars, the More sheet and the Perch sit outside `.main` and stay
 *  operable. "On screen" is the region's own wait, as for the hold: the store settles a read when its answer arrives,
 *  so the confirmation ends in the `.main` mutation callback after the settlement, or QUIET_LIFT_MS after it when the
 *  answers changed nothing. It also ends when the page says it is an earlier copy (a read failed, or one is
 *  EARLIER_AFTER_MS overdue), at EARLIER_AFTER_MS after the commit whatever is still out, when the tab is hidden, and
 *  when the document retires; and through stop() and unhold() when a newer visit or the region's detach takes over.
 *  Started only from lift() and release(), once per visit, so a poll, a refresh after a write or a return to the tab
 *  never makes the page inert again (ISC-102). */
function confirm(visit: Visit, node: HTMLElement): void {
  if (visit.answered || showing !== visit) return;
  if (visitReads(visit.move.visit).handed.size === 0) return;   // nothing on screen came from memory
  if (documentRetired() || pageHidden()) return;
  // A screen that focuses a field in its own commit (Typing's input) has done so before this runs; inert takes that
  // focus away (Chrome moves it to the body by the next key), so it is given back when the page becomes operable,
  // unless the person has put focus somewhere else meanwhile.
  const active = document.activeElement;
  const refocus = active && active !== node && node.contains(active) ? active as HTMLElement : null;
  node.inert = true;
  let done = false;
  let settled = false;
  const free = () => {
    if (done) return;
    done = true;
    if (showing !== visit) return;        // a newer visit already took over, through stop()
    stop(visit);
    unhold(node);
    const now = document.activeElement;
    if (refocus && refocus.isConnected && node.contains(refocus) && (now === null || now === document.body || now === refocus)) {
      refocus.focus({ preventScroll: true });
    }
  };
  const answered = () => {
    visit.answered = true;
    free();
  };
  visit.undo.push(() => { done = true; });
  if (typeof MutationObserver !== 'undefined') {
    const mutations = new MutationObserver(() => { if (settled) answered(); });
    mutations.observe(node, { subtree: true, childList: true, characterData: true, attributes: true });
    visit.undo.push(() => mutations.disconnect());
  }
  // The cap: visitSettled resolves 'cap' EARLIER_AFTER_MS after the commit, whatever is still out; after a settlement
  // the quiet fallback always fires. So the confirmation always ends.
  void visitSettled(visit.move.visit, EARLIER_AFTER_MS, visit.commitAt).then((how) => {
    if (done) return;
    if (how === 'cap') {
      free();
      return;
    }
    settled = true;
    const quiet = setTimeout(answered, QUIET_LIFT_MS);
    visit.undo.push(() => clearTimeout(quiet));
  });
  visit.undo.push(onEarlierCopy((copy) => { if (copy !== null) free(); }));
  visit.undo.push(onRetired(free));
  const onVisibility = () => { if (pageHidden()) free(); };
  document.addEventListener('visibilitychange', onVisibility);
  visit.undo.push(() => document.removeEventListener('visibilitychange', onVisibility));
}

/** After the cap on a Back: the spot stays pending and is re-applied until it is reached, the person scrolls, the
 *  visit's counted reads have settled plus two frames, or RESTORE_LIMIT_MS after the commit (§6.1). */
function keepRestoring(visit: Visit, node: HTMLElement): void {
  restoring?.();
  const target = visit.move.scrollTo;
  const undo: Array<() => void> = [];
  let placed = window.scrollY;
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    for (const step of undo.splice(0)) step();
    if (restoring === end) restoring = null;
  };
  const apply = () => {
    if (done || showing !== visit) return end();
    scrollWindow(target);
    placed = window.scrollY;
    if (reached(target)) end();
  };
  const scrolledByPerson = () => end();
  const onScroll = () => { if (Math.abs(window.scrollY - placed) > REACHED_PX) end(); };
  const onKey = (event: KeyboardEvent) => { if (SCROLL_KEYS.has(event.key)) end(); };
  if (typeof MutationObserver !== 'undefined') {
    const mutations = new MutationObserver(apply);
    mutations.observe(node, { subtree: true, childList: true, characterData: true });
    undo.push(() => mutations.disconnect());
  }
  if (typeof ResizeObserver !== 'undefined') {
    const sizes = new ResizeObserver(apply);
    sizes.observe(node);
    undo.push(() => sizes.disconnect());
  }
  node.addEventListener('load', apply, true);
  undo.push(() => node.removeEventListener('load', apply, true));
  window.addEventListener('wheel', scrolledByPerson, { passive: true });
  window.addEventListener('touchmove', scrolledByPerson, { passive: true });
  window.addEventListener('keydown', onKey);
  window.addEventListener('scroll', onScroll, { passive: true });
  undo.push(() => {
    window.removeEventListener('wheel', scrolledByPerson);
    window.removeEventListener('touchmove', scrolledByPerson);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('scroll', onScroll);
  });
  const limit = setTimeout(end, Math.max(0, RESTORE_LIMIT_MS - (clock() - visit.commitAt)));
  undo.push(() => clearTimeout(limit));
  if (visit.counted) {
    void visitSettled(visit.move.visit, RESTORE_LIMIT_MS, visit.commitAt).then(() => {
      if (done) return;
      requestAnimationFrame(() => requestAnimationFrame(() => { apply(); end(); }));
    });
  }
  restoring = end;
}

// ── the page change's entry (§9; PAGE_CHANGE is Alex's pick) ───────────────────────────────────────────────────

/** The still pages (§9.3): a typing run and a Zone countdown mark their root `[data-no-page-motion]`. A visit's entry is
 *  decided after its commit, when the page it left is already gone, so the region keeps the last time it held such an
 *  element: Infinity while one is there, otherwise the moment it went. The mutation callback runs in a microtask after
 *  the commit's DOM change, so at a visit's commit time the value still describes the page being left. */
let stillWatch: { readonly node: HTMLElement; readonly observer: MutationObserver } | null = null;
let stillUntil = -Infinity;
function watchStill(node: HTMLElement): void {
  if (stillWatch?.node === node || typeof MutationObserver === 'undefined') return;
  stillWatch?.observer.disconnect();
  const read = () => {
    if (node.querySelector('[data-no-page-motion]') !== null) {
      stillUntil = Infinity;
      entryUndo?.();                      // a countdown that renders after the commit stops an entry already running
    } else if (stillUntil === Infinity) stillUntil = clock();
  };
  const observer = new MutationObserver(read);
  observer.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-no-page-motion'] });
  stillWatch = { node, observer };
  read();
}

/** The page this visit left held a still element at the moment the visit committed. */
function leftStillPage(visit: Visit): boolean {
  return stillUntil >= visit.commitAt;
}

/** Paths that never take page motion, leaving or entering (ISC-57): a review session and every wall page. */
export function motionExcludedPath(path: string): boolean {
  return path === '/review'
    || path === '/prayer/today'
    || path === '/videos'
    || path.startsWith('/panel');
}

/** The `data-enter` value for a move, or null for none (§9.1, §9.3). Pure, so the exclusions are unit-tested with
 *  motion switched on while PAGE_CHANGE stays off. */
export function entryAttribute(kind: PageChangeKind, move: RegionMove, from: string, to: string, page: {
  readonly reducedMotion: boolean;        // prefers-reduced-motion: reduce (ISC-55)
  readonly noPageMotion: boolean;         // the document holds [data-no-page-motion] (a typing run, a Zone countdown)
  readonly windowFixed: boolean;          // `.main` holds [data-window-fixed] (the Music mini player, ISC-100)
}): string | null {
  if (kind === 'off' || !move.motion || page.reducedMotion || page.noPageMotion) return null;
  if (motionExcludedPath(from) || motionExcludedPath(to)) return null;
  const shown = (kind === 'slide' || kind === 'rise') && page.windowFixed ? 'fade' : kind;
  return `${shown}-${move.direction}`;
}

function motionMs(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--motion-base').trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return 200;
  return raw.endsWith('ms') ? value : raw.endsWith('s') ? value * 1000 : value;
}

function startEntry(visit: Visit, node: HTMLElement, kind: PageChangeKind = PAGE_CHANGE): void {
  if (kind === 'off') return;
  watchStill(node);
  // A change between two doors leaves one path for another. The same path on both sides is no door change: a query
  // or hash on the door showing, or the first visit after the shell mounts again on the way out of a screen that has
  // none (a review, a wall page, the sign-in), whose attach records the new path as the one showing. None plays.
  const sameDoor = visit.from === visit.to;
  const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const attribute = sameDoor ? null : entryAttribute(kind, visit.move, visit.from, visit.to, {
    reducedMotion,
    noPageMotion: leftStillPage(visit) || document.querySelector('[data-no-page-motion]') !== null,
    windowFixed: node.querySelector('[data-window-fixed]') !== null,
  });
  node.removeAttribute('data-enter');
  if (attribute === null) return;
  void node.offsetWidth;                  // restart: a second door tapped mid-change replaces the first at once
  node.setAttribute('data-enter', attribute);
  const finish = () => {
    node.removeAttribute('data-enter');
    node.removeEventListener('animationend', onEnd);
    clearTimeout(fallback);
    if (entryUndo === finish) entryUndo = null;
  };
  const onEnd = (event: AnimationEvent) => {
    if (event.target === node.firstElementChild && event.animationName.startsWith('burrow-page-')) finish();
  };
  node.addEventListener('animationend', onEnd);
  const fallback = setTimeout(finish, motionMs() + 50);
  entryUndo = finish;
}

// ── marks and lines ──────────────────────────────────────────────────────────────────────────────────────────────

/** App renders it right after .main inside .shell. Renders nothing. Its passive effect (deps [visit]) runs after
 *  every effect inside .main and tells the region "this visit's screen effects ran" (§6.2). useEffect only. */
export function PageMark(props: { readonly visit: VisitId }): null {
  const { visit } = props;
  useEffect(() => {
    effectsRan.add(visit);
    const pending = showing;
    if (pending && pending.move.visit === visit && !pending.decided && region) decide(pending, region);
  }, [visit]);
  return null;
}

function sinceWords(since: number): string {
  try {
    return new Date(since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return 'a little while ago';
  }
}

/** App renders it after MobileNavigation. null at rest; one fixed role="status" line otherwise (§5, ISC-36). */
export function EarlierCopyLine(): JSX.Element | null {
  const [copy, setCopy] = useState<EarlierCopy | null>(null);
  useEffect(() => onEarlierCopy(setCopy), []);
  if (!copy) return null;
  const when = sinceWords(copy.since);
  return (
    <p className="earlier-copy" role="status">
      {copy.why === 'failed'
        ? `${houseWords().house.name} can't be reached right now. This is an earlier copy from ${when}.`
        : `Still checking with ${houseWords().house.mid}. This is an earlier copy from ${when}.`}
    </p>
  );
}

/** Tests only: forget the region, the visit on screen and every mark. */
export function resetPageRegionForTests(): void {
  if (showing) stop(showing);
  restoring?.();
  entryUndo?.();
  region = null;
  shownPath = null;
  showing = null;
  effectsRan.clear();
  stillWatch?.observer.disconnect();
  stillWatch = null;
  stillUntil = -Infinity;
}

/** Tests only: start the entry for the visit on screen as if PAGE_CHANGE were `kind` (ISC-57, ISC-100 units). */
export function startEntryForTests(kind: PageChangeKind): void {
  if (showing && region) startEntry(showing, region, kind);
}
