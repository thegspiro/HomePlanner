// The shell's one history model (smooth pass, repo Phase 52; CONTRACT.md §1.3, §8).
//
// Every history entry the app writes carries an EntryState stamp and nothing else: a random token, a position index
// and, for an opened thing, the stack of its kind words. What a person opened and where the page was scrolled live in
// this module's memory only, keyed by the token, so no id of anything private and no answer ever reaches the address
// bar or history.state (ISC-89). Nothing here touches window, document or history at import time; every export is a
// no-op, or degrades to the plain behaviour, where history.pushState is not a function (the hand-built test windows).

import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { beginVisit, identityEpoch, keptStats } from './kept.ts';
import { MOBILE_PINNED_HREFS } from './nav.ts';
import { afterCommit } from './page-region.tsx';

/** The only history state the app writes. No id of anything private, no API answer (ISC-89). */
export type OpenedKind = `${string}:${string}`;              // a word pair such as 'owlery:letter'; never an id
export type EntryState = {
  readonly burrow: 1;
  readonly entry: string;                 // crypto-random token minted here (fallback Math.random); no data in it
  readonly index: number;                 // position per tab: direction = target.index < current.index ? back : forward
  readonly opened?: readonly OpenedKind[];// the stack of opened kinds at this entry, parent first
};
export type Direction = 'forward' | 'back';

/** What an opened level holds (tracked issue fix7, the identity ruling): the smallest thing that finds the opened thing
 *  again, plus the context it was opened under, and never content (no API answer, no editor's starting copy, no view
 *  object). A marker word, an id or a number; or, where context comes with it, a frozen record of plain fields made by
 *  `openedIdentity`, whose brand an API answer or a view object cannot carry, so a payload does not compile. Reopening
 *  goes through the screen's own way of opening that thing from its identity, so content always comes from current
 *  state or a fresh read. */
declare const OPENED_IDENTITY: unique symbol;
export type IdentityField = string | number | boolean | null;
export type IdentityRecord<Shape extends Record<string, IdentityField> = Record<string, IdentityField>> =
  Readonly<Shape> & { readonly [OPENED_IDENTITY]: true };
export type OpenedIdentity = string | number | IdentityRecord;

/** An identity with context (`{ person, task }`): a frozen copy of plain fields, nothing nested. */
export function openedIdentity<Shape extends Record<string, IdentityField>>(shape: Shape): IdentityRecord<Shape> {
  return Object.freeze({ ...shape }) as unknown as IdentityRecord<Shape>;
}

/** One string per identity: two identities are the same thing when their keys are equal. */
export function identityKey(value: OpenedIdentity | null): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return `s:${value}`;
  if (typeof value === 'number') return `n:${value}`;
  const fields = Object.keys(value).sort().map((name) => [name, (value as Record<string, IdentityField>)[name]]);
  return `r:${JSON.stringify(fields)}`;
}

/** A screen's way of opening a thing from its identity, the same path a tap takes; null closes it. Returning false
 *  says the identity no longer resolves (deleted, sent, another person selected): it does not reopen, and the entry
 *  holding it is forgotten as an opened level, so Forward into it moves on and no Back lands on it. */
export type Reopen<T extends OpenedIdentity> = (identity: T | null) => boolean | void;

/** Paths whose entries remember no scroll spot: Back lands at the top. Empty since Alex's answer (ISA Decisions
 *  2026-11-13 07:50: /prayer "should act like any other one"); every spot lives in this module's memory only. */
export const FORGET_SCROLL: readonly string[] = Object.freeze([]);

// ── memory (this tab, this page load; nothing on the device) ─────────────────────────────────────────────────────

type Remembered = { url: string; index: number; offset: number };
type Held = { readonly kind: OpenedKind; value: OpenedIdentity; readonly epoch: number };
/** A screen's way of opening a thing from its identity (null closes it). False: the identity no longer resolves. */
type Opener = { set: (value: OpenedIdentity | null) => boolean };

const ENTRY_LIMIT = 200;
/** Skips over entries that would change nothing (ISC-96), per Back or Forward press. A run keeps the direction it
 *  started in, so it can only move toward one end of the tab's history and ends there; this bound is a safety net
 *  above any browser's own history length (Chrome keeps 50 entries), never the thing that stops a real run. */
const DEAD_SKIP_LIMIT = 100;
/** Steps of a walk from a forgotten opened entry back to its door's list entry (each step is one stack's depth). */
const WALK_LIMIT = 8;
/** A skip's traversal that has not landed after this long asked for an entry that does not exist (the start of the
 *  tab's history, or its end): the run is over where it is (ISC-96). A same-document traversal lands in a few ms. */
const SKIP_WAIT_MS = 200;
/** The way back from an upload hold looks for the entry it left in at most this many traversals, each given this
 *  long to land before it counts as asking for an entry that does not exist. */
const RETURN_STEPS = 4;
const RETURN_STEP_MS = 200;
/** A push asked for while the way back from an upload hold is still in flight waits at most this long for it: past
 *  the longest the way back can take. */
const RETURN_WAIT_MS = RETURN_STEPS * RETURN_STEP_MS + 100;
/** A level queued behind the shell's own traversal (a switch, below) is pushed at the latest after this long, should
 *  that traversal never land: past the longest a same-document traversal takes. */
const OPEN_WAIT_MS = 600;

const entries = new Map<string, Remembered>();     // token → url, index, offset (oldest first; capped)
const openedAt = new Map<string, Held[]>();        // token → the opened levels at that entry, parent first
const positions = new Map<number, string>();       // index → the token last seen at that position
let current: { token: string; index: number } | null = null;
let goTo: ((href: string) => void) | null = null;
let uninstall: (() => void) | null = null;
/** The next pop was started by the app's own control (back(), a level closed in-app): it may play motion. */
let appStarted = false;
/** The pop our own history.go(-n) will land on, after a level was closed by the screen's own control. */
let expectedIndex: number | null = null;
let deadSkips = 0;
/** The direction a run of skips started in (the Back or Forward the person pressed). */
let skipDirection: Direction | null = null;
/** A walk in flight from a forgotten opened entry to its door's list entry (after a reload, ISC-96). */
let walking: { readonly steps: number } | null = null;
/** The way back undoPop started to put the left entry back: every pop it causes is the shell's own (ownReturn).
 *  `at` is where the tab is, counted from the entry the held pop landed on; `tried` the spots already looked at for
 *  the left entry; `going` the traversal in flight (0: none). */
type Return = {
  readonly token: string;
  readonly index: number;
  readonly url: string;
  at: number;
  going: number;
  steps: number;
  readonly tried: Set<number>;
  timer: ReturnType<typeof setTimeout> | null;
};
let returning: Return | null = null;
/** A skip's traversal waiting to land; cleared by any pop (it landed) or a page leaving the Burrow. */
let skipWait: { readonly timer: ReturnType<typeof setTimeout>; readonly leave: () => void } | null = null;
/** A push made before that traversal landed, run when it lands (or after RETURN_WAIT_MS). */
let afterReturn: { readonly run: () => void; readonly timer: ReturnType<typeof setTimeout> } | null = null;
const openers = new Map<OpenedKind, Opener>();
/** Kinds showing now, parent first. */
let showing: OpenedKind[] = [];
/** Identities (by key) a pop is applying through a screen's opener; the screen's effect must not answer them with
 *  history. */
const applying = new Map<OpenedKind, string | null>();
/** Entries the browser made for a same-page fragment; moving between one and its page is no visit. */
const fragments = new Set<string>();
/** The identity each mounted useOpened holds now, for the kinds open on screen (memory only). */
const openValues = new Map<OpenedKind, OpenedIdentity>();
/** Levels a screen opened while the shell's own traversal was still travelling: a switch from one opened thing to
 *  another in one commit (one level closes and another opens, in either effect order). A push made before that
 *  traversal lands would be counted from the wrong entry, so these wait, parent first, and are pushed from the entry
 *  it lands on (popped), or after OPEN_WAIT_MS if it never lands. */
let pendingOpens: { readonly kind: OpenedKind; value: OpenedIdentity }[] = [];
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function usableHistory(): History | null {
  if (typeof window === 'undefined' || !window.history) return null;
  return typeof window.history.pushState === 'function' ? window.history : null;
}

function isStamp(state: unknown): state is EntryState {
  if (!state || typeof state !== 'object') return false;
  const s = state as Partial<EntryState>;
  return s.burrow === 1 && typeof s.entry === 'string' && s.entry.length > 0 && Number.isInteger(s.index);
}

function mintToken(): string {
  const bytes = new Uint8Array(12);
  const random = globalThis.crypto;
  if (random && typeof random.getRandomValues === 'function') random.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function here(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

function remember(token: string, entry: Remembered): void {
  entries.delete(token);
  entries.set(token, entry);
  while (entries.size > ENTRY_LIMIT) {
    const oldest = entries.keys().next().value as string;
    entries.delete(oldest);
    openedAt.delete(oldest);
  }
}

function place(token: string, index: number, url: string): void {
  current = { token, index };
  positions.set(index, token);
  const known = entries.get(token);
  remember(token, { url, index, offset: known?.offset ?? 0 });
}

/** Everything above `index` is gone from the browser's list once a new entry is pushed there. */
function truncateAbove(index: number): void {
  for (const at of [...positions.keys()]) if (at > index) positions.delete(at);
}

function stamp(token: string, index: number, opened?: readonly OpenedKind[]): EntryState {
  return opened && opened.length > 0 ? { burrow: 1, entry: token, index, opened: [...opened] } : { burrow: 1, entry: token, index };
}

function liveHeld(token: string): Held[] {
  const epoch = identityEpoch();
  return (openedAt.get(token) ?? []).filter((held) => held.epoch === epoch);
}

function liveKinds(token: string): OpenedKind[] {
  return liveHeld(token).map((held) => held.kind);
}

function sameKinds(a: readonly OpenedKind[], b: readonly OpenedKind[]): boolean {
  return a.length === b.length && a.every((kind, i) => kind === b[i]);
}

function pathOfUrl(url: string): string {
  const cut = url.search(/[?#]/);
  return cut < 0 ? url : url.slice(0, cut);
}

function forgets(url: string): boolean {
  return FORGET_SCROLL.includes(pathOfUrl(url));
}

/** Remember where `token`'s page was scrolled: `at` when the caller read it earlier (before a commit replaced the
 *  view, ISC-45), else the page's offset now. */
function recordOffset(token: string, at: number | null = null): void {
  const entry = entries.get(token);
  if (!entry) return;
  entry.offset = forgets(entry.url) ? 0 : at ?? pageOffset();
}

function offsetOf(token: string): number {
  const entry = entries.get(token);
  if (!entry || forgets(entry.url)) return 0;
  return entry.offset;
}

/** An entry stamped with opened levels the app no longer remembers (a reload, another person): its screen shows the
 *  door's list, the same as the list entry its levels were opened from. */
function forgotten(state: EntryState): boolean {
  return (state.opened?.length ?? 0) > 0 && liveHeld(state.entry).length === 0;
}

/** The browser sits on a forgotten opened entry while its door's list shows: strip the stamp and walk the browser
 *  back to the list entry the levels were opened from (one entry per level), with no visit, so the next Back leaves
 *  the door instead of landing on another copy of the same list (ISC-96, ISC-47). */
function walkToList(h: History, state: EntryState, steps: number): void {
  const depth = state.opened?.length ?? 0;
  h.replaceState(stamp(state.entry, state.index), '', here());
  place(state.entry, state.index, here());
  if (depth === 0 || steps >= WALK_LIMIT) return;
  walking = { steps: steps + 1 };
  expectedIndex = state.index - depth;
  deadSkips = 0;
  skipDirection = null;
  h.go(-depth);
}

/** The current entry, stamped: a wiped stamp is put back first (restamp). */
function currentEntry(h: History): { token: string; index: number } {
  if (!isStamp(h.state)) restamp();
  const state = h.state as EntryState;
  if (!current || current.token !== state.entry) place(state.entry, state.index, here());
  return current!;
}

/** A push from one phone-bar door to a door earlier in the bar's order plays as Back (§9.2). */
function barSlot(path: string): number {
  return MOBILE_PINNED_HREFS.findIndex((href) => (href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`)));
}

function pushDirection(from: string, to: string): Direction {
  const a = barSlot(from);
  const b = barSlot(to);
  return a >= 0 && b >= 0 && b < a ? 'back' : 'forward';
}

function startVisit(render: () => void, direction: Direction, scrollTo: number, motion: boolean): void {
  const visit = beginVisit(window.location.pathname);
  flushSync(render);
  afterCommit({ visit, direction, scrollTo, motion });
}

// ── the shell's calls ────────────────────────────────────────────────────────────────────────────────────────────

/** App effect, once. Sets history.scrollRestoration = 'manual'; stamps the current entry (replaceState, same URL);
 *  strips an `opened` stack it has no memory for (a reload, ISC-47); begins the first visit; installs the BUBBLE-
 *  phase plain-link interceptor on document (§8.4), one passive document touchstart listener (WebKit :active), and
 *  window.__burrowKept = { stats: keptStats }. Returns the uninstall. */
export function install(app: { readonly go: (href: string) => void }): () => void {
  const h = usableHistory();
  if (!h || typeof document === 'undefined') return () => undefined;
  uninstall?.();
  goTo = app.go;
  try { h.scrollRestoration = 'manual'; } catch { /* a browser that refuses keeps its own restore */ }

  const state = h.state;
  if (isStamp(state)) {
    const live = liveKinds(state.entry);
    if (forgotten(state)) {
      walkToList(h, state, 0);                 // a reload: the door's list shows, and the browser moves onto its entry
    } else {
      if ((state.opened?.length ?? 0) > 0 && !sameKinds(live, state.opened ?? [])) {
        h.replaceState(stamp(state.entry, state.index, live), '', here());
      }
      place(state.entry, state.index, here());
    }
  } else {
    const token = current?.token ?? mintToken();
    const index = current?.index ?? 0;
    h.replaceState(stamp(token, index), '', here());
    place(token, index, here());
  }
  beginVisit(window.location.pathname);

  const onClick = (event: MouseEvent) => interceptClick(event);
  const onTouch = () => undefined;
  document.addEventListener('click', onClick);
  document.addEventListener('touchstart', onTouch, { passive: true });
  (window as unknown as { __burrowKept?: { stats: typeof keptStats } }).__burrowKept = { stats: keptStats };

  const done = () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', onClick);
      document.removeEventListener('touchstart', onTouch);
    }
    if (goTo === app.go) goTo = null;
    if (uninstall === done) uninstall = null;
  };
  uninstall = done;
  return done;
}

function interceptClick(event: MouseEvent): void {
  if (!goTo) return;
  const target = event.target;
  if (!target || typeof (target as Element).closest !== 'function') return;
  const anchor = (target as Element).closest('a[href]');
  if (!anchor || typeof (anchor as HTMLAnchorElement).href !== 'string') return;
  const link = anchor as HTMLAnchorElement;
  const address = interceptedHref({
    button: event.button,
    defaultPrevented: event.defaultPrevented,
    modified: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
    href: link.href,
    target: link.target,
    download: link.hasAttribute('download'),
  }, window.location);
  if (address === null) return;
  event.preventDefault();
  goTo(address);
}

/** The plain-link rule as a pure function (§8.4). Returns the in-app address to hand to go() (pathname + search +
 *  hash, never an absolute URL), or null to leave the click to the browser. */
export function interceptedHref(click: {
  readonly button: number; readonly defaultPrevented: boolean; readonly modified: boolean;   // modified: meta/ctrl/shift/alt
  readonly href: string; readonly target: string; readonly download: boolean;
}, here: { readonly origin: string; readonly pathname: string; readonly search: string }): string | null {
  if (click.button !== 0 || click.defaultPrevented || click.modified || click.download) return null;
  if (click.target !== '' && click.target !== '_self') return null;
  let url: URL;
  try {
    url = new URL(click.href, `${here.origin}${here.pathname}${here.search}`);
  } catch {
    return null;
  }
  if (url.origin !== here.origin) return null;
  const path = url.pathname;
  if (path.startsWith('/api/') || path.startsWith('/assets/') || path === '/arcade' || path.startsWith('/arcade/')) return null;
  // The wall's pages are their own document (kept.ts A3: a wall page never opens one): a full navigation, so "Open
  // board" loads the board at once instead of retiring an open document through the neutral screen first.
  if (path === '/panel' || path.startsWith('/panel/')) return null;
  if (url.hash !== '' && path === here.pathname && url.search === here.search) return null;   // the browser scrolls
  return `${path}${url.search}${url.hash}`;
}

/** Ruling 6 (ISA Decisions, rulings on the contract's open points): a tap on the address already showing does not
 *  remount it. When `next` is that address, the page scrolls to the top, its state is left alone, no entry is pushed,
 *  and this returns true; otherwise false. A different query or hash is a different address and a real visit. */
export function showingAlready(next: string): boolean {
  if (!usableHistory()) return false;
  let url: URL;
  try {
    url = new URL(next, window.location.href);
  } catch {
    return false;
  }
  if (url.origin !== window.location.origin || `${url.pathname}${url.search}${url.hash}` !== here()) return false;
  // A sheet closed by the same tap (the More sheet) puts its body lock back first, in this commit.
  flushSync(() => undefined);
  window.scrollTo(0, 0);
  return true;
}

/** Re-stamp the current entry in place when something outside navigation wrote its state (the seven role redirects
 *  and HomeDoor's land). Keeps the current entry's token and index, records the new URL against the token, and drops
 *  that token's opened stack when the URL changed. A no-op when history.state is already stamped. */
export function restamp(): void {
  const h = usableHistory();
  if (!h || isStamp(h.state)) return;
  const token = current?.token ?? mintToken();
  const index = current?.index ?? 0;
  const url = here();
  const known = entries.get(token);
  let kinds: OpenedKind[] = [];
  if (known && known.url !== url) openedAt.delete(token);
  else kinds = liveKinds(token);
  h.replaceState(stamp(token, index, kinds), '', url);
  place(token, index, url);
}

/** App.go, after its upload hold and hard-navigation checks. Records the leaving entry's offset, restamps the leaving
 *  entry if something wiped it, pushes a stamped entry, beginVisit(location.pathname), commits `render` inside
 *  flushSync, then calls page-region afterCommit() synchronously, before the browser can paint. Where
 *  history.pushState is missing it only renders. */
export function push(next: string, render: () => void): void {
  const h = usableHistory();
  if (!h) {
    render();
    return;
  }
  if (returning) {
    // The way back from an upload hold is still queued (the person chose to leave within a few ms of the pop): the
    // push waits for it, so it starts from the entry that was left, as it would have a moment later.
    if (afterReturn) clearTimeout(afterReturn.timer);
    const timer = setTimeout(() => {
      if (afterReturn?.timer !== timer) return;
      const run = afterReturn.run;
      afterReturn = null;
      dropReturn();                            // it never landed (the entry was gone): leave from where the tab is
      run();
    }, RETURN_WAIT_MS);
    afterReturn = { run: () => push(next, render), timer };
    return;
  }
  const from = currentEntry(h);
  recordOffset(from.token);
  const fromPath = window.location.pathname;
  const token = mintToken();
  const index = from.index + 1;
  h.pushState(stamp(token, index), '', next);
  truncateAbove(index);
  place(token, index, here());
  appStarted = false;
  expectedIndex = null;
  startVisit(render, pushDirection(fromPath, window.location.pathname), 0, true);
}

/** App's popstate listener, after its upload hold. Records the leaving entry's offset, reads direction from index,
 *  skips a dead entry (ISC-96), closes or reopens opened levels when the URL is unchanged (no visit, no motion), else
 *  begins a visit, commits `render` inside flushSync and calls afterCommit(). A target entry with no stamp is played
 *  as a Back with scroll spot 0 and stamped on arrival. A Back onto an opened entry the app no longer remembers shows
 *  its door's list and walks the browser on to that list's entry, so no later Back lands on a second copy of it. */
export function popped(_event: PopStateEvent, render: () => void): void {
  const h = usableHistory();
  if (!h) {
    render();
    return;
  }
  // The shell's own traversal landing where it was sent: levels queued behind it are pushed from here, after the pop
  // is played. Any other pop (the person pressed Back or Forward meanwhile) drops them.
  const landing = isStamp(h.state) && expectedIndex !== null && expectedIndex === h.state.index;
  const queued = takeQueued();
  playPop(h, render);
  if (landing) for (const level of queued) openLevel(level.kind, level.value, null, true);
}

function playPop(h: History, render: () => void): void {
  clearSkipWait();                              // a skip's traversal, if one was in flight, has landed
  const leaving = current;
  const state = h.state;
  const own = isStamp(state) && expectedIndex !== null && expectedIndex === state.index;
  const inRun = deadSkips > 0;
  // A spot is recorded once, when the person leaves it: not again for an entry a run of skips only passed through, nor
  // for a level the screen's own control closed (closeLevel read that spot before the list replaced the view).
  if (leaving && !inRun && !own) recordOffset(leaving.token);
  const started = appStarted;
  appStarted = false;
  const leavingUrl = leaving ? entries.get(leaving.token)?.url : undefined;
  const walk = walking;
  walking = null;

  // A walk from a forgotten opened entry reached the next entry back. Another forgotten copy of the same door: walk
  // on. The door's list entry: stop there, with no visit (its list is what is showing). Anywhere else: an ordinary pop.
  if (walk && isStamp(state) && leavingUrl !== undefined && pathOfUrl(leavingUrl) === window.location.pathname) {
    expectedIndex = null;
    if (forgotten(state)) {
      walkToList(h, state, walk.steps);
      return;
    }
    place(state.entry, state.index, here());
    return;
  }

  // An entry the browser made for a same-page fragment (a #link the interceptor leaves to the browser) holds the
  // page that is showing: stamp it in place, no visit, no skip. The browser scrolls to the fragment itself.
  if (!isStamp(state) && leavingUrl !== undefined && leavingUrl !== here()
    && leavingUrl.split('#')[0] === `${window.location.pathname}${window.location.search}`) {
    const token = mintToken();
    const index = (leaving?.index ?? 0) + 1;
    h.replaceState(stamp(token, index, leaving ? liveKinds(leaving.token) : []), '', here());
    place(token, index, here());
    if (leaving) openedAt.set(token, liveHeld(leaving.token).map((held) => ({ ...held })));
    fragments.add(token);
    endRun();
    return;
  }
  if (isStamp(state) && leaving && state.entry === leaving.token) {
    endRun();                                   // back onto the entry showing, from a fragment entry: nothing to do
    return;
  }
  if (isStamp(state) && leaving && leavingUrl !== undefined && (fragments.has(state.entry) || fragments.has(leaving.token))
    && leavingUrl.split('#')[0] === `${window.location.pathname}${window.location.search}`) {
    place(state.entry, state.index, here());    // between a page and its own fragment: the same page, no visit
    endRun();
    return;
  }

  if (!isStamp(state)) {
    const token = mintToken();
    const index = (leaving?.index ?? 0) - 1;
    h.replaceState(stamp(token, index), '', here());
    place(token, index, here());
    expectedIndex = null;
    endRun();
    startVisit(render, 'back', 0, false);
    return;
  }

  // A run of skips keeps the direction the person pressed: an index from an earlier page load cannot turn it round.
  const byIndex: Direction = leaving && state.index < leaving.index ? 'back' : 'forward';
  const direction: Direction = inRun && skipDirection ? skipDirection : byIndex;
  expectedIndex = null;
  place(state.entry, state.index, here());
  const target = liveHeld(state.entry);

  if (leavingUrl !== undefined && leavingUrl === here()) {
    const wanted = target.map((held) => held.kind);
    // An entry whose levels its screen will not reopen (their identity no longer resolves: deleted, sent, another
    // person selected) changes nothing on screen either, and is skipped the same way (fix7).
    const changed = !own && sameKinds(wanted, showing) ? false : applyLevels(h, state, target);
    if (!own && !changed) {
      // This entry would change nothing on screen: skip it, unless the bound is spent.
      if (deadSkips < DEAD_SKIP_LIMIT) {
        deadSkips += 1;
        skipDirection = direction;
        skip(h, direction, render);
        return;
      }
      endRun();
      if (direction === 'back') {
        recoverBack(h, render);                // the bound is spent: Back still changes the screen
        return;
      }
    }
    endRun();
    window.scrollTo(0, offsetOf(state.entry));
    const landed = h.state;                    // restamped when a level was refused
    if (direction === 'back' && isStamp(landed) && forgotten(landed)) walkToList(h, landed, 0);
    return;
  }

  endRun();
  startVisit(render, direction, offsetOf(state.entry), started);
  if (direction === 'back' && forgotten(state)) walkToList(h, state, 0);
}

function endRun(): void {
  deadSkips = 0;
  skipDirection = null;
}

/** One skip of a run: the traversal, and a wait for it to land. A skip that never lands asked for an entry that does
 *  not exist: a Back run has reached the start of the tab's history with nothing different behind it, so it recovers
 *  (recoverBack); a Forward run has reached the end and stops where it is. A page leaving the Burrow (the entry
 *  behind belongs to another document) is a Back that changed the screen, and cancels the wait. */
function skip(h: History, direction: Direction, render: () => void): void {
  clearSkipWait();
  const leave = () => clearSkipWait();
  const timer = setTimeout(() => {
    if (skipWait?.timer !== timer) return;
    clearSkipWait();
    if (deadSkips === 0) return;               // the run already ended
    endRun();
    if (direction === 'back') recoverBack(h, render);
  }, SKIP_WAIT_MS);
  skipWait = { timer, leave };
  window.addEventListener('beforeunload', leave);
  window.addEventListener('pagehide', leave);
  h.go(direction === 'back' ? -1 : 1);
}

function clearSkipWait(): void {
  const wait = skipWait;
  if (!wait) return;
  skipWait = null;
  clearTimeout(wait.timer);
  if (typeof window === 'undefined') return;
  window.removeEventListener('beforeunload', wait.leave);
  window.removeEventListener('pagehide', wait.leave);
}

/** A Back whose run of skips ended on an entry that changes nothing (ISA Decisions 2026-11-12 19:55): the entry the
 *  browser is on is replaced, in place, by the nearest earlier address this page load knows that differs from the
 *  one showing, or by Today when it knows none, and that address is visited, so the press changes the screen. No
 *  entry is pushed. Nothing to do when the address showing is that address already (Today, with nothing behind). */
function recoverBack(h: History, render: () => void): void {
  const at = current;
  if (!at) return;
  const showingUrl = here();
  let target = '/';
  const earlier = [...positions.keys()].filter((index) => index < at.index).sort((a, b) => b - a);
  for (const index of earlier) {
    const url = entries.get(positions.get(index)!)?.url;
    if (url !== undefined && url !== showingUrl) {
      target = url;
      break;
    }
  }
  if (target === showingUrl) return;
  entries.delete(at.token);
  openedAt.delete(at.token);
  const token = mintToken();
  h.replaceState(stamp(token, at.index), '', target);
  place(token, at.index, here());
  expectedIndex = null;
  startVisit(render, 'back', 0, false);
}

/** Close the levels showing that the target entry does not hold (deepest first) and reopen the ones it holds that
 *  are not showing (parent first), in one commit. Each reopens through its screen's own opener, from the identity
 *  held; a level its screen refuses (and every level above it) is forgotten at this entry, which is restamped.
 *  True when the screen changed. */
function applyLevels(h: History, at: EntryState, target: readonly Held[]): boolean {
  applying.clear();
  const wanted = target.map((held) => held.kind);
  const closing = showing.filter((kind) => !wanted.includes(kind)).reverse();
  const opening = target.filter((held) => !showing.includes(held.kind));
  if (closing.length === 0 && opening.length === 0) return false;
  const opened: OpenedKind[] = [];
  const refused: OpenedKind[] = [];
  flushSync(() => {
    for (const kind of closing) {
      const opener = openers.get(kind);
      if (!opener) continue;
      applying.set(kind, null);
      opener.set(null);
    }
    for (const held of opening) {
      const opener = openers.get(held.kind);
      if (!opener) continue;
      if (refused.length > 0) {                // above a level that did not reopen: it has nothing to open on
        refused.push(held.kind);
        continue;
      }
      applying.set(held.kind, identityKey(held.value));
      if (opener.set(held.value)) opened.push(held.kind);
      else {
        applying.delete(held.kind);
        refused.push(held.kind);
      }
    }
  });
  showing = showing.filter((kind) => !closing.includes(kind));
  for (const kind of opened) if (!showing.includes(kind)) showing.push(kind);
  if (refused.length > 0) dropLevels(h, at.entry, at.index, refused);
  return closing.length > 0 || opened.length > 0;
}

/** Forget `kinds` as opened levels of the entry `token`: its memory, and its stamp when it is the entry showing. */
function dropLevels(h: History, token: string, index: number, kinds: readonly OpenedKind[]): void {
  const held = openedAt.get(token);
  if (!held) return;
  openedAt.set(token, held.filter((item) => !kinds.includes(item.kind)));
  if (isStamp(h.state) && h.state.entry === token) h.replaceState(stamp(token, index, liveKinds(token)), '', here());
}

/** The upload hold took a pop: put the left entry back, by traversal only. No render, no visit, nothing written to
 *  history: the browser is moved back onto the very entry it left, so the history is exactly what it was before the
 *  pop, nothing pushed and nothing ahead cut off (ISA Decisions 2026-11-12 19:55). When the popped-to entry is
 *  stamped with another index the distance is known (a Back is undone by stepping forward, a Forward by stepping
 *  back). When it is not (an entry the shell never stamped), the left entry is looked for: one step forward first (a
 *  Back), one step back first when the entry is a fragment of the page left (the browser's own push), and every
 *  stamped entry the search lands on gives the exact distance. Every pop of the way back is the shell's own
 *  (ownReturn). When the person then chooses to leave, App calls push(target, render), which waits for the way back. */
export function undoPop(): void {
  const h = usableHistory();
  if (!h || !current) return;
  const left = current;
  const leftEntry = entries.get(left.token);
  if (leftEntry) leftEntry.offset = forgets(leftEntry.url) ? 0 : pageOffset();
  const state = h.state;
  appStarted = false;
  expectedIndex = null;
  endRun();
  clearSkipWait();
  dropReturn();
  if (isStamp(state) && state.entry === left.token) return;   // onto the entry showing (from a fragment): nothing moved
  const leftUrl = leftEntry?.url ?? here();
  const way: Return = { token: left.token, index: left.index, url: leftUrl, at: 0, going: 0, steps: 0, tried: new Set([0]), timer: null };
  returning = way;
  if (isStamp(state) && state.index !== left.index) {
    positions.set(state.index, state.entry);
    if (!entries.has(state.entry)) remember(state.entry, { url: here(), index: state.index, offset: 0 });
    returnStep(h, way, left.index - state.index);
    return;
  }
  const fragmentOfLeft = !isStamp(state) && here() !== leftUrl && here().split('#')[0] === leftUrl.split('#')[0];
  returnStep(h, way, fragmentOfLeft ? -1 : 1);
}

/** One traversal of the way back, with a wait for it to land. */
function returnStep(h: History, way: Return, delta: number): void {
  way.steps += 1;
  way.going = delta;
  way.tried.add(way.at + delta);
  way.timer = setTimeout(() => {
    if (returning !== way) return;
    way.timer = null;
    way.going = 0;                             // nothing landed: that entry does not exist
    returnNext(h, way);
  }, RETURN_STEP_MS);
  h.go(delta);
}

/** The next place to look: one step either side of the entry the held pop landed on, whichever is not looked at. */
function returnNext(h: History, way: Return): void {
  const next = [1, -1].find((spot) => !way.tried.has(spot));
  if (next === undefined || way.steps >= RETURN_STEPS) {
    returnLost(h, way);
    return;
  }
  returnStep(h, way, next - way.at);
}

/** The left entry was not found in RETURN_STEPS traversals (only entries the shell never stamped on both sides of a
 *  jump of several steps can do this). The entry the tab is on takes the address of the page still showing, by a
 *  replace, so the address bar and the screen agree; nothing is pushed. */
function returnLost(h: History, way: Return): void {
  returning = null;
  const state = h.state;
  const index = isStamp(state) ? state.index : way.index;
  const held = liveHeld(way.token);
  const token = mintToken();                   // the left entry still exists somewhere: never two entries, one token
  h.replaceState(stamp(token, index, held.map((item) => item.kind)), '', way.url);
  if (held.length > 0) openedAt.set(token, held.map((item) => ({ ...item })));
  remember(token, { url: way.url, index, offset: entries.get(way.token)?.offset ?? 0 });
  place(token, index, here());
  const pending = afterReturn;
  afterReturn = null;
  if (pending) {
    clearTimeout(pending.timer);
    pending.run();
  }
}

function dropReturn(): void {
  if (returning?.timer) clearTimeout(returning.timer);
  returning = null;
}

/** App's popstate listener asks this first. True while the pop is part of undoPop's way back: the page is already
 *  showing the entry the upload hold kept, so nothing is rendered and the hold is not asked again. When the pop lands
 *  on that entry the way back is done, and a push the person chose meanwhile runs now, from it; when it lands
 *  elsewhere the way back carries on. False for every pop when no way back is in flight. */
export function ownReturn(): boolean {
  const way = returning;
  if (!way) return false;
  const h = usableHistory();
  if (!h) {
    dropReturn();
    return false;
  }
  if (way.timer) clearTimeout(way.timer);
  way.timer = null;
  way.at += way.going;
  way.going = 0;
  const state = h.state;
  if (isStamp(state) && state.entry === way.token) {
    returning = null;
    place(state.entry, state.index, here());
    const pending = afterReturn;
    afterReturn = null;
    if (pending) {
      clearTimeout(pending.timer);
      pending.run();
    }
    return true;
  }
  if (way.steps >= RETURN_STEPS) {
    returnLost(h, way);
    return true;
  }
  if (isStamp(state) && state.index !== way.index && !way.tried.has(way.at + (way.index - state.index))) {
    positions.set(state.index, state.entry);
    returnStep(h, way, way.index - state.index);
    return true;
  }
  returnNext(h, way);
  return true;
}

/** replaceState that keeps the current stamp (Owlery clearing ?to=, Prayer's ?view= switch). Where the shell's
 *  history is unusable but replaceState exists, a plain replace. */
export function replaceAddress(url: string): void {
  const h = usableHistory();
  if (!h) {
    if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') window.history.replaceState(null, '', url);
    return;
  }
  if (!isStamp(h.state)) {
    h.replaceState(h.state, '', url);
    restamp();
    return;
  }
  h.replaceState(h.state, '', url);
  place(h.state.entry, h.state.index, here());
}

/** A route-level back control (§8.3): history.back(), marked app-started, when the previous entry's URL is
 *  `fallback`; else go(fallback). */
export function back(fallback: string, go: (href: string) => void): void {
  const h = usableHistory();
  if (!h || !current) {
    go(fallback);
    return;
  }
  const previous = positions.get(current.index - 1);
  const entry = previous ? entries.get(previous) : undefined;
  let wanted: string;
  try {
    const url = new URL(fallback, window.location.href);
    wanted = `${url.pathname}${url.search}${url.hash}`;
  } catch {
    go(fallback);
    return;
  }
  if (entry && entry.url === wanted) {
    appStarted = true;
    h.back();
    return;
  }
  go(fallback);
}

/** The page offset to remember: when body is position:fixed (lockBodyScroll; the Tasks family dialog's class),
 *  -parseFloat(getComputedStyle(body).top) || 0; else window.scrollY. ISC-90. */
export function pageOffset(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) return 0;
  const style = window.getComputedStyle(document.body);
  if (style.position === 'fixed') return -parseFloat(style.top) || 0;
  return window.scrollY;
}

// ── opened things (§8) ───────────────────────────────────────────────────────────────────────────────────────────

function onPanel(): boolean {
  return typeof window !== 'undefined' && window.location.pathname.startsWith('/panel');
}

/** `before`: the list's offset read while it still showed (useOpened's render), since this runs after the commit
 *  that replaced it, when a shorter opened view may already have clamped the page (ISC-45). */
function openLevel(kind: OpenedKind, value: OpenedIdentity, before: number | null, queuedOpen = false): void {
  const h = usableHistory();
  if (!h) return;
  if (expectedIndex !== null) {
    queueOpen(kind, value);                    // the shell's own traversal is in flight: push once it lands
    return;
  }
  const from = currentEntry(h);
  // A queued level is pushed from the entry the traversal landed on, whose spot was kept when it was left.
  if (!queuedOpen) recordOffset(from.token, before);
  const parent = liveHeld(from.token);
  const levels: Held[] = [...parent.filter((held) => held.kind !== kind), { kind, value, epoch: identityEpoch() }];
  const token = mintToken();
  const index = from.index + 1;
  const url = here();
  h.pushState(stamp(token, index, levels.map((held) => held.kind)), '', url);
  truncateAbove(index);
  openedAt.set(token, levels);
  remember(token, { url, index, offset: pageOffset() });
  current = { token, index };
  positions.set(index, token);
  if (!showing.includes(kind)) showing.push(kind);
}

function queueOpen(kind: OpenedKind, value: OpenedIdentity): void {
  const waiting = pendingOpens.find((level) => level.kind === kind);
  if (waiting) waiting.value = value;
  else pendingOpens.push({ kind, value });
  if (pendingTimer !== null) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const queued = takeQueued();
    if (queued.length === 0) return;
    expectedIndex = null;                      // the traversal never landed: push from where the tab is
    for (const level of queued) openLevel(level.kind, level.value, null, true);
  }, OPEN_WAIT_MS);
}

function dropQueued(kind: OpenedKind): void {
  pendingOpens = pendingOpens.filter((level) => level.kind !== kind);
}

function takeQueued(): { readonly kind: OpenedKind; value: OpenedIdentity }[] {
  const queued = pendingOpens;
  pendingOpens = [];
  if (pendingTimer !== null) clearTimeout(pendingTimer);
  pendingTimer = null;
  return queued;
}

function replaceLevel(kind: OpenedKind, value: OpenedIdentity): void {
  if (pendingOpens.some((level) => level.kind === kind)) {
    queueOpen(kind, value);                    // still waiting for its push: it goes up with the newer value
    return;
  }
  if (!current) return;
  const held = (openedAt.get(current.token) ?? []).find((item) => item.kind === kind);
  if (held) held.value = value;
}

/** `before`: the opened view's own offset read while it still showed, kept for a Forward that reopens it (ISC-95);
 *  popped() does not record it again when this close's own traversal lands. */
function closeLevel(kind: OpenedKind, before: number | null): void {
  const at = showing.indexOf(kind);
  if (at < 0) return;
  const levels = showing.length - at;
  const above = showing.slice(at + 1);
  showing = showing.slice(0, at);
  const h = usableHistory();
  if (!h || !current) return;
  const parentIndex = current.index - levels;
  const parent = positions.get(parentIndex);
  if (parent === undefined) return;
  recordOffset(current.token, before);
  window.scrollTo(0, offsetOf(parent));
  expectedIndex = parentIndex;
  appStarted = true;
  // A level above this one that its screen still holds open was opened in this same commit (a switch whose open ran
  // first): it goes back on top once the traversal lands. One its screen closed in this commit leaves the queue when
  // its own effect runs.
  for (const kind of above) {
    const value = openValues.get(kind);
    if (value !== undefined) queueOpen(kind, value);
  }
  h.go(-levels);
}

/** One line per opened thing in a screen (§8). The screen keeps its own state; this hook mirrors its IDENTITY into
 *  history (never content: `T` is an OpenedIdentity). On Back it calls `reopen(null)`; on Forward, `reopen(identity)`,
 *  which opens the thing the way a tap does, from current state or a fresh read, or returns false when the identity
 *  no longer resolves. Uses useState and useEffect only; a no-op on /panel paths. It never scrolls on open. */
export function useOpened<T extends OpenedIdentity>(kind: OpenedKind, value: T | null, reopen: Reopen<T>): void {
  const key = identityKey(value);
  const [box] = useState(() => ({ mounted: false, last: null as string | null, set: reopen, before: null as number | null }));
  box.set = reopen;
  // Opening or closing by the screen's own control: read the page's offset now, during the render, while the DOM
  // still shows what this commit replaces. The effect below runs after the commit, when a short view may already
  // have clamped the offset (ISC-43, ISC-45, ISC-95). The first reading stands until the effect uses it.
  if (box.before === null && (key === null) !== (box.last === null) && !(applying.has(kind) && applying.get(kind) === key)
    && usableHistory() && !onPanel()) {
    box.before = pageOffset();
  }

  useEffect(() => {
    const opener: Opener = { set: (next) => box.set(next as T | null) !== false };
    openers.set(kind, opener);
    return () => {
      if (openers.get(kind) === opener) openers.delete(kind);
      showing = showing.filter((item) => item !== kind);
      applying.delete(kind);
      openValues.delete(kind);
      dropQueued(kind);
    };
  }, [kind]);

  useEffect(() => {
    const before = box.before;
    box.before = null;
    const was = box.mounted ? box.last : null;
    box.mounted = true;
    box.last = key;
    if (value === null) {
      openValues.delete(kind);
      dropQueued(kind);                        // closed before the traversal it waited for landed
    } else openValues.set(kind, value);
    if (applying.has(kind) && applying.get(kind) === key) {
      applying.delete(kind);
      return;
    }
    if (!usableHistory() || onPanel()) return;
    if (was === null && value !== null) {
      if (current && liveKinds(current.token).includes(kind)) {
        if (!showing.includes(kind)) showing.push(kind);   // reopened from memory (Back from another door)
        replaceLevel(kind, value);
        return;
      }
      openLevel(kind, value, before);
    } else if (was !== null && value !== null && was !== key) {
      replaceLevel(kind, value);
    } else if (was !== null && value === null) {
      closeLevel(kind, before);
    }
  }, [key]);
}

/** For the screen's useState initializer: the identity remembered for `kind` at the current entry, if it is live and
 *  of this identity epoch, so a Back from another door reopens with no frame of the list; else null. The screen
 *  resolves it the way a tap would; one that no longer resolves calls `forgetOpened`. */
export function initialOpened<T extends OpenedIdentity>(kind: OpenedKind): T | null {
  if (!current) return null;
  const held = liveHeld(current.token).find((item) => item.kind === kind);
  return held ? (held.value as T) : null;
}

/** The screen found that the level `kind` it was asked to reopen (by Forward, or a remount through initialOpened)
 *  no longer resolves, after its own read: deleted, sent, answered, another person's. The entry showing forgets that
 *  level and every level above it (memory and stamp), and they stop counting as showing, so the screen shows what
 *  lies under them with no history move: that entry now changes nothing, and Back or Forward skips it like any dead
 *  entry (ISC-96). A no-op for a level the entry does not hold. The screen then sets its own state to null. */
export function forgetOpened(kind: OpenedKind): void {
  dropQueued(kind);
  const h = usableHistory();
  if (!h || !current || onPanel()) return;
  const held = liveHeld(current.token);
  const at = held.findIndex((item) => item.kind === kind);
  if (at < 0) return;
  const gone = held.slice(at).map((item) => item.kind);
  dropLevels(h, current.token, current.index, gone);
  showing = showing.filter((item) => !gone.includes(item));
  for (const item of gone) applying.delete(item);
}

/** Tests only: forget every entry, level and listener. */
export function resetNavigationForTests(): void {
  uninstall?.();
  entries.clear();
  openedAt.clear();
  positions.clear();
  openers.clear();
  fragments.clear();
  applying.clear();
  openValues.clear();
  takeQueued();
  showing = [];
  current = null;
  goTo = null;
  appStarted = false;
  expectedIndex = null;
  deadSkips = 0;
  skipDirection = null;
  walking = null;
  dropReturn();
  clearSkipWait();
  if (afterReturn) clearTimeout(afterReturn.timer);
  afterReturn = null;
}
