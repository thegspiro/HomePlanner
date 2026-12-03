// The kept store: memory only, one module Map. Imports nothing from api.ts (no import loop); api.ts imports it.
//
// Smooth pass (repo Phase 52), CONTRACT.md §1.1. A page someone opened today is handed back from memory
// the next time it mounts, while the screen's own read refreshes it behind. Every rule that keeps a moment-old answer
// from misleading has one enforcement point here: the gate (`keepable`, never-stale data and the session never
// stored, judged by the path the server would route), identity (`admit`: the server names who every answer is for,
// and the document holds one identity for its whole life), the house day (`houseDay`, read at the moment of every
// read, never a timer), write marks (`wrote`: a write drops what it may have changed, success or not, and a read sent
// before it is re-sent), lost authorization (`refused`: the copy goes, never shown again, every earlier send of that
// address is void), and order (an answer older than one already landed for its address is never delivered; the caller
// gets the newer one).
//
// Round 3 (ISA Decisions 2026-11-12 19:40 S1-S9 and 19:50 A1-A7): only the server knows who it answered as, so every
// answer under `/api/` carries a stamp (`shared/answered-as.ts`) and nothing on the client tries to predict a change
// of person. The document is in one of three states and moves one way: never opened, open, retired. It opens once, on
// the first signed-in session read `call` processes, under that answer's stamp; while open, an answer whose stamp
// names anyone else retires it, and so does a 2xx to one of the four session writes. Retired is final: nothing is sent,
// stored, delivered or reported again, every listener goes quiet, the shell's screen is taken down and the document is
// replaced (`onRetired`, `takeDown`). Returning to the tab puts the identity in doubt until an answer to a request sent
// after the return has matched (`watchDocument`): no kept copy is handed out meanwhile, nothing is held or resent.
// Nothing here touches window, document, history or any device-side persistence at import time; nothing is ever
// written anywhere but these Maps, except the one retirement time `takeDown` keeps for its loop guard (A7). Every
// record kept per address is bounded, and a new house day empties them.

import { ANSWERED_AS_NOBODY, ANSWERED_AS_UNRESOLVED } from '../../shared/answered-as.ts';
import { houseTimeZone, setHouseTimeZone } from './wall/home/header.ts';

/** Who the shell says is signed in. person = the signed-in person (impersonating.real.id, else user.id);
 *  viewedAs = impersonating.as.id, else null; role = the session user's role. Any field differing = a new identity.
 *  Since round 3 the store keys and judges by the server's stamp, not by this (see `identify`). */
export type Identity = { readonly person: string; readonly viewedAs: string | null; readonly role: string };

export const KEPT_CAP: { readonly entries: 256; readonly bytes: 8_388_608 } = Object.freeze({ entries: 256, bytes: 8_388_608 }); // ISC-37: oldest STORED entry goes first
export const HOLD_CAP_MS = 300;                                               // ISC-28
export const EARLIER_AFTER_MS = 1500;                                         // ISC-36: "within 2 seconds"

/** §4.3: what the background refresh after a write may re-read, and how often. */
const REFRESH_WINDOW_MS = 10 * 60 * 1000;   // handed to a visit in the last ten minutes
const REFRESH_BURST = 4;                    // at most four per burst, newest first
const REFRESH_DEBOUNCE_MS = 250;            // trailing
const REFRESH_SPACING_MS = 5000;            // at most once per address per five seconds
const VISITS_KEPT = 8;                      // visit records kept for the shell's late questions
/** Ruling (vi): the most addresses any one visit records in each of its sets; a visit past it is never called warm. */
const VISIT_ADDRESS_CAP = 64;
/** Ruling (vi): the most addresses the refresh bookkeeping remembers, the same as the payload cap. */
const ADDRESS_RECORD_CAP = KEPT_CAP.entries;
/** A7: a document that retires within this long of the last retirement shows its reload button and stays. */
export const RETIRE_LOOP_MS = 5000;
/** A7: the one device-storage key the store ever writes, only when a document retires: a time, never an answer. */
export const RETIRED_AT_KEY = 'burrow.retired-at';
/** S7/A6: the channel a session change is announced on, with no data in the message. */
export const SESSION_CHANNEL = 'burrow-session';

let now: () => number = () => Date.now();

// ── the gate (§3) ─────────────────────────────────────────────────────────────

type AddressRule =
  | { readonly path: string }
  | { readonly prefix: string; readonly suffix?: string };

/** §3.1, frozen: may grow; a member leaves only by explicit review. Matched on the routed path (`routedPath`). */
const NEVER_KEPT: readonly AddressRule[] = [
  { path: '/api/session' }, { prefix: '/api/session/' },                       // the session read (ISC-86)
  { path: '/api/perch' }, { prefix: '/api/perch/' },                           // the Perch (ISC-86)
  { path: '/api/panel' }, { prefix: '/api/panel/' },                           // every /panel read, wherever made (Family.tsx:250)
  { path: '/api/m/scriptorium/queue' }, { prefix: '/api/m/scriptorium/guided/' },   // the review session and its queue
  { prefix: '/api/m/scriptorium/study/decks/', suffix: '/next' },              // the new Remembrall's study card
  { path: '/api/m/telly/state' }, { path: '/api/m/telly/keeper' },             // Telly time left
  { path: '/api/m/tasks/zone-mode' },                                          // the Zone clock (NOT /zone-mode/settings)
  { path: '/api/m/prayer/session/today' }, { prefix: '/api/m/prayer/session/today/' },  // the prayer card deck
  { prefix: '/api/m/prayer/session/pray-for/' },                               // a read sent as POST that deals cards
  { prefix: '/api/m/prayer/folders/', suffix: '/deck' },                       // a prayer folder's own deck (#151): it deals on read
  { path: '/api/m/prayer/gc' }, { prefix: '/api/m/prayer/gc/' },               // the parents' GC list
  { path: '/api/m/map/state' }, { path: '/api/m/map/controls' }, { prefix: '/api/m/map/music/' },  // live devices, catalogue
  { prefix: '/api/m/map/snapshot/' }, { prefix: '/api/m/map/stream/' },        // camera frames
  { path: '/api/m/music/rooms' },                                              // the speakers' play state
  { path: '/api/m/school/draft' },                                             // a School draft (its rev)
  { prefix: '/api/m/videos/uploads/' }, { path: '/api/media' }, { prefix: '/api/media/' },   // upload offsets, media
  { prefix: '/api/m/tasks/tasks/', suffix: '/audio' }, { prefix: '/api/m/school/narrations/', suffix: '/audio' },
  { prefix: '/assets/' },
  { path: '/api/m/calendar/today' },                                           // the day view: the free or busy line (ruling iii)
];

/** The path the server routes `address` to (ruling iii): the query and fragment cut, dot segments resolved as the
 *  browser resolves them before sending, empty segments dropped as `matchPath` drops them (so no trailing slash), and
 *  each segment percent-decoded. Used to CLASSIFY an address (the gate, the withheld fields, the session, marks);
 *  the store's key is always the full address exactly as `call` was given it. Pure, never throws. */
export function routedPath(address: string): string {
  let pathname: string;
  try {
    pathname = new URL(address, 'http://burrow.invalid/').pathname;
  } catch {
    const cut = address.search(/[?#]/);
    pathname = cut < 0 ? address : address.slice(0, cut);
  }
  const segments: string[] = [];
  for (const raw of pathname.split('/')) {
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch { /* a malformed escape: the server cannot route it either */ }
    for (const part of decoded.split('/')) if (part !== '') segments.push(part);
  }
  return `/${segments.join('/')}`;
}

/** Under a prefix: startsWith, and a prefix that ends in '/' also covers its own bare path (no trailing slash
 *  survives `routedPath`, so `/api/session/` and `/api/session` are one address). */
function underPrefix(path: string, prefix: string): boolean {
  return path.startsWith(prefix) || (prefix.endsWith('/') && path === prefix.slice(0, -1));
}

function ruleMatches(rule: AddressRule, path: string): boolean {
  if ('path' in rule) return path === rule.path;
  if (rule.suffix !== undefined) return path.startsWith(rule.prefix) && path.endsWith(rule.suffix);
  return underPrefix(path, rule.prefix);
}

/** May this address (path and query, exactly as `call` was given it) ever be stored or handed out? */
export function keepable(address: string): boolean {
  const path = routedPath(address);
  return !NEVER_KEPT.some((rule) => ruleMatches(rule, path));
}

/** Fields deleted from a stored answer before it is kept, by routed path. Only '/api/home' has any. */
export const WITHHELD: { readonly '/api/home': readonly ['widgets.telly', 'widgets.calendar', 'widgets.music'] } =
  Object.freeze({ '/api/home': Object.freeze(['widgets.telly', 'widgets.calendar', 'widgets.music'] as const) });

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** YYYY-MM-DD in the house timezone (Intl, en-CA), at `at` or now. */
export function houseDay(at?: number): string {
  const zone = houseTimeZone();
  let fmt = dayFormats.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(zone, fmt);
  }
  return fmt.format(at ?? now());
}

// ── bounded records (ruling vi) ───────────────────────────────────────────────

/** Adds `value` as the newest member; past `cap` the oldest goes. True when something was evicted. */
function addBounded(set: Set<string>, value: string, cap: number): boolean {
  set.delete(value);
  set.add(value);
  if (set.size <= cap) return false;
  set.delete(set.values().next().value as string);
  return true;
}

/** Sets `key` as the newest entry; past `cap` the oldest goes and is returned. */
function setBounded<V>(map: Map<string, V>, key: string, value: V, cap: number): string | undefined {
  map.delete(key);
  map.set(key, value);
  if (map.size <= cap) return undefined;
  const oldest = map.keys().next().value as string;
  map.delete(oldest);
  return oldest;
}

// ── the store's memory ────────────────────────────────────────────────────────

type Entry = {
  readonly address: string;
  readonly text: string;                      // the answer's text as stored (WITHHELD fields already deleted)
  readonly withheld: readonly string[];       // the WITHHELD paths that were present in the real answer
  readonly storedAt: number;
};

const store = new Map<string, Entry>();        // key → entry, in storage order: re-inserted on every store (ISC-37)
let storeBytes = 0;
let storeDay: string | null = null;            // the house day the entries belong to
let highWater = 0;                             // the most entries held at once since the last identity change
let sendCounter = 0;                           // every ticket's seq: one counter, so two sends of one address compare
const footprints = new Map<string, number>();  // held-cell id → last measured height, numbers only

let writes = 0;                                // the global write counter
let allMarkedAt = 0;                           // the counter at the last write that marked every scope
const markedAt = new Map<string, number>();    // marked prefix → the counter at its last mark

let seedsReported = 0;
let abandoned = 0;
let resent = 0;
let refreshes = 0;

// ── the document: never opened, open, retired (round 3) ──────────────────────

/** S2: a document is never opened, open, or retired, and moves only in that order. */
export type DocumentState = 'unopened' | 'open' | 'retired';

let state: DocumentState = 'unopened';
let stamp: string | null = null;               // the stamp the document opened under: the identity part of every key
let named: Identity | null | undefined;        // the identity the shell last named since the document opened
let epoch = 0;
/** S6/A6: the identity is in doubt since request number `mark` was sent; no kept copy is handed out until an answer
 *  to a later request matches. `session`: only a session read clears it, and nothing is stored meanwhile (ruling i,
 *  after a refused session read). */
let doubt: { readonly mark: number; readonly session: boolean } | null = null;
let requestSends = 0;                          // every request announced through `sending`, in send order

function sameIdentity(a: Identity | null, b: Identity | null): boolean {
  if (a === null || b === null) return a === b;
  return a.person === b.person && a.viewedAs === b.viewedAs && a.role === b.role;
}

function keyFor(address: string, day: string): string {
  return `${stamp ?? '-'}|${day}|${address}`;
}

/** The store's state: what `call` and the tools read. */
export function documentState(): DocumentState {
  return state;
}

export function documentRetired(): boolean {
  return state === 'retired';
}

/** Shell only: App's session apply calls it on every answer, signOut with null. Since round 3 the store opens and
 *  retires on the server's stamp (`admit`), never on this, so a call never opens or empties the store. What it still
 *  does: while the document is open, the first call records who the shell names and a later call naming anyone else
 *  retires the document (a stamp that failed to tell two people apart must not keep the first one's pages); before
 *  the document opens it only moves identityEpoch() when the named identity changes, which is what the shell's memory
 *  of opened things keys on (navigation.ts). A retired document ignores it. */
export function identify(next: Identity | null): void {
  if (state === 'retired') return;
  const copy = next === null ? null : { person: next.person, viewedAs: next.viewedAs, role: next.role };
  if (named !== undefined && sameIdentity(named, copy)) return;
  const first = named === undefined;
  named = copy;
  if (state === 'open') {
    if (!first) retire(copy === null ? '/' : null);
    return;
  }
  epoch += 1;
}

export function identityEpoch(): number {
  return epoch;
}

/** S2/A3: the document opens once, under the stamp of the signed-in session answer that opened it. */
function open(as: string): void {
  state = 'open';
  stamp = as;
  named = undefined;
  doubt = null;
  epoch += 1;
  forgetEverything();
}

const retiredListeners = new Set<(to: string | null) => void>();

/** S4: retired is final. The store empties, every request still out is abandoned when it lands (the epoch moves and
 *  `admit` stops every answer), nothing is sent, stored, delivered or reported again, and the listeners are told once:
 *  `to` is where the document is replaced, '/' or a path, or null for the address it is at. */
function retire(to: string | null): void {
  if (state !== 'open') return;                // a document that never opened never retires
  state = 'retired';
  epoch += 1;
  doubt = null;
  forgetEverything();
  for (const listener of [...retiredListeners]) {
    try { listener(to); } catch (error) { console.error('kept: a retirement listener threw', error); }
  }
}

/** The document retired: main.tsx takes the screen down and replaces the document (`takeDown`); anything that owns
 *  work outside `call` (the uploader, the task speaker) stops it. A listener added after the retirement is told at
 *  once. */
export function onRetired(listener: (to: string | null) => void): () => void {
  if (state === 'retired') { listener(null); return () => undefined; }
  retiredListeners.add(listener);
  return () => { retiredListeners.delete(listener); };
}

// ── every answer under the cookie session (S3, A1, A3, A4) ───────────────────

/** A request as it leaves: its number in send order (S6 marks a request when it is sent, A6), and whether it carries
 *  its own credential, which puts it outside the stamp check and the store (S5). */
export type Sending = { readonly n: number; readonly path: string; readonly method: string; readonly own: boolean };

/** What to do with an answer. 'match': the document's own identity answered, carry on under rulings (i), (iii) to
 *  (vi). 'neutral': nobody's identity is in the answer, or no document is open yet; deliver it, never store it, never
 *  retire on it. 'stop': the document is retired (now or before); the answer goes nowhere. */
export type Verdict = 'match' | 'neutral' | 'stop';

const OWN_CREDENTIALS = ['authorization', 'x-burrow-wall-session'];

/** S5: does a request carry its own credential (a Bearer token, the wall's PIN session)? */
export function carriesOwnCredential(headers: HeadersInit | null | undefined): boolean {
  if (!headers) return false;
  let names: string[];
  if (typeof Headers !== 'undefined' && headers instanceof Headers) names = [...headers.keys()];
  else if (Array.isArray(headers)) names = headers.map((pair) => String(pair[0]));
  else names = Object.keys(headers);
  return names.some((name) => OWN_CREDENTIALS.includes(name.toLowerCase()));
}

/** Every request through `call` or around it announces itself here just before it is sent. null: the document is
 *  retired, so the request must not be sent at all. */
export function sending(path: string, method: string, headers?: HeadersInit | null): Sending | null {
  if (state === 'retired') return null;
  requestSends += 1;
  return Object.freeze({ n: requestSends, path, method: method.toUpperCase(), own: carriesOwnCredential(headers) });
}

/** A3: the four writes that change who this browser is answered as, by method and routed path. */
export function sessionWrite(path: string, method: string): boolean {
  const p = routedPath(path);
  const m = method.toUpperCase();
  if (p === '/api/session') return m === 'POST' || m === 'DELETE';
  if (p === '/api/admin/impersonate') return m === 'DELETE';
  return m === 'POST' && /^\/api\/admin\/impersonate\/[^/]+$/.test(p);
}

function isSessionRead(s: Sending): boolean {
  return s.method === 'GET' && routedPath(s.path) === '/api/session';
}

/** S4: the sign-out and both view-as writes replace the document at '/', anything else at the address it is at. */
function replacementFor(s: Sending): string | null {
  const p = routedPath(s.path);
  if (s.method === 'DELETE' && (p === '/api/session' || p === '/api/admin/impersonate')) return '/';
  if (s.method === 'POST' && /^\/api\/admin\/impersonate\/[^/]+$/.test(p)) return '/';
  return null;
}

function wallPath(path: string): boolean {
  return path === '/panel' || path.startsWith('/panel/');
}

/** A3: the wall's pages never open a document, so the wall can never retire and lose its PIN session. */
function onWallPage(): boolean {
  const here = (globalThis as { location?: { pathname?: string } }).location?.pathname;
  return typeof here === 'string' && wallPath(here);
}

/** S3: the stamp of every answer made under the cookie session is read here before anything else is done with it,
 *  whatever its status. `value` is the answer's ANSWERED_AS_HEADER, null when it has none. */
export function admit(s: Sending, value: string | null, status: number): Verdict {
  if (state === 'retired') return 'stop';
  if (s.own) return 'neutral';                                               // S5
  const ok = status >= 200 && status < 300;
  const as = value === null || value === '' || value === ANSWERED_AS_UNRESOLVED ? null : value;
  if (state === 'unopened') {
    // A3: only a session read ever opens a document; never the sign-in answer, never on a wall page.
    if (ok && as !== null && as !== ANSWERED_AS_NOBODY && isSessionRead(s) && !onWallPage()) {
      open(as);
      return 'match';
    }
    return 'neutral';
  }
  if (ok && sessionWrite(s.path, s.method)) {                                // A3: a backstop, whatever the stamp says
    retire(replacementFor(s));
    return 'stop';
  }
  if (as === null) return 'neutral';                                         // A1, A4
  if (as !== stamp) {                                                        // S3: anyone else, nobody included
    retire(replacementFor(s));
    return 'stop';
  }
  if (doubt !== null && s.n > doubt.mark && (!doubt.session || isSessionRead(s))) doubt = null;   // S6
  return 'match';
}

// ── returning to the tab, and other tabs (S6, S7, A6) ────────────────────────

type Listening = {
  addEventListener(type: string, listener: (event: { readonly persisted?: boolean }) => void): void;
  removeEventListener(type: string, listener: (event: { readonly persisted?: boolean }) => void): void;
};
type Channel = Listening & { postMessage(message: unknown): void; close(): void };

/** What `watchDocument` listens to; main.tsx passes nothing and gets the browser's own. */
export type DocumentEnv = {
  readonly window: Listening;
  readonly document: Listening & { readonly visibilityState?: string };
  readonly channel: (() => Channel | null) | null;
};

let channel: Channel | null = null;
let probing = false;

/** S6/A6: the document came back (visible, focused, restored from history) or heard another tab's session change:
 *  its identity is in doubt from this send on, and a session read is sent to settle it. Only an open document. */
function returned(): void {
  if (state !== 'open') return;
  doubt = { mark: requestSends, session: doubt?.session ?? false };
  if (probing || refresher === null) return;
  probing = true;
  try {
    const pending = refresher('/api/session');
    const done = () => { probing = false; };
    if (pending && typeof pending.then === 'function') pending.then(done, done);
    else done();
  } catch {
    probing = false;                            // a probe that throws did not happen; the next return sends another
  }
}

/** main.tsx, once: arms the doubt on every return and listens for other tabs' session changes. Returns the undo. */
export function watchDocument(env?: DocumentEnv): () => void {
  const g = globalThis as { window?: Listening; document?: DocumentEnv['document']; BroadcastChannel?: new (name: string) => Channel };
  const target = env ?? (g.window && g.document ? {
    window: g.window, document: g.document,
    channel: g.BroadcastChannel ? () => new g.BroadcastChannel!(SESSION_CHANNEL) : null,
  } : null);
  if (!target) return () => undefined;
  const onVisible = () => { if (target.document.visibilityState === 'visible') returned(); };
  const onFocus = () => returned();
  const onShow = (event: { readonly persisted?: boolean }) => { if (event.persisted) returned(); };
  const onHeard = () => returned();
  target.document.addEventListener('visibilitychange', onVisible);
  target.window.addEventListener('focus', onFocus);
  target.window.addEventListener('pageshow', onShow);
  let made: Channel | null = null;
  try { made = target.channel?.() ?? null; } catch { made = null; }        // no channel: S3 and S6 are the whole guard
  made?.addEventListener('message', onHeard);
  channel = made;
  return () => {
    target.document.removeEventListener('visibilitychange', onVisible);
    target.window.removeEventListener('focus', onFocus);
    target.window.removeEventListener('pageshow', onShow);
    made?.removeEventListener('message', onHeard);
    try { made?.close(); } catch { /* already closed */ }
    if (channel === made) channel = null;
  };
}

/** api.ts only, from a session write's `finally`: tells the other tabs, with no data, that this browser's session may
 *  have changed. Only after an outcome that is not a 4xx (a definite no changed nothing): `status` is the answer's,
 *  or null for a network error. Never on load. */
export function sessionWriteEnded(path: string, method: string, status: number | null): void {
  if (!sessionWrite(path, method)) return;
  if (status !== null && status >= 400 && status < 500) return;
  try { channel?.postMessage(''); } catch { /* a closed channel: S3 and S6 still hold */ }
}

// ── taking the screen down (S4, A5, A7) ──────────────────────────────────────

/** What `takeDown` acts on; main.tsx wires the real page. */
export type TakeDownEnv = {
  readonly hide: () => void;                   // off the screen in this frame, before anything else
  readonly unmount: () => void;                // the React root, unmounted, not hidden
  readonly neutral: (reload: () => void) => void;   // the neutral screen with its reload button
  readonly replace: (to: string | null) => void;    // replace the document: '/' or a path, null for where it is
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly now: () => number;
};

/** main.tsx's retirement listener. The screen goes in this frame, the React root is unmounted, the neutral screen
 *  with a reload button takes its place, and the document is replaced, unless the last retirement was under
 *  RETIRE_LOOP_MS ago (A7), when the neutral screen stays and only its button reloads. Returns what it did. */
export function takeDown(env: TakeDownEnv, to: string | null): 'replaced' | 'held' {
  try { env.hide(); } catch (error) { console.error('kept: hiding the retired screen failed', error); }
  try { env.unmount(); } catch (error) { console.error('kept: unmounting the retired screen failed', error); }
  const reload = () => env.replace(to);
  try { env.neutral(reload); } catch (error) { console.error('kept: the neutral screen failed', error); }
  const at = env.now();
  let last: number | null = null;
  try {
    const store = env.storage();
    const raw = store?.getItem(RETIRED_AT_KEY) ?? null;
    last = raw !== null && /^\d+$/.test(raw) ? Number(raw) : null;
    store?.setItem(RETIRED_AT_KEY, String(at));
  } catch {
    last = null;                                 // private browsing: no guard to read, the replacement goes ahead
  }
  if (last !== null && at - last >= 0 && at - last < RETIRE_LOOP_MS) return 'held';
  reload();
  return 'replaced';
}

/** A person pressed a key or the screen in this document. Whatever retires it next is their own doing and not a reload
 *  loop, so the loop guard's time is forgotten: a quick sign-out, or view-as ended a moment after it began, is replaced
 *  at once (A7, amended 2026-11-12). A loop, where a fresh document retires again with nobody touching it, still finds
 *  the time and is held. */
export function personActed(storage: () => Pick<Storage, 'removeItem'> | null): void {
  try { storage()?.removeItem(RETIRED_AT_KEY); } catch { /* private browsing: there is no guard to forget */ }
}

/** Everything one person's visits left behind. The write counter and the visit number stay monotonic. */
function forgetEverything(): void {
  clearStore();
  storeDay = null;
  highWater = 0;
  footprints.clear();
  markedAt.clear();
  allMarkedAt = writes;
  handedAt.clear();
  lastRefreshAt.clear();
  refreshQueue.clear();
  if (refreshTimer !== null) { clearTimeout(refreshTimer); refreshTimer = null; }
  openTickets.clear();
  const path = visits.get(visit)?.path ?? '';
  for (const record of visits.values()) retireVisit(record);
  visits.clear();
  visits.set(visit, newVisit(visit, path));
  emitEarlier();
}

function clearStore(): void {
  store.clear();
  storeBytes = 0;
}

/** A new house day (ISC-34, ruling vi): the payloads and every record kept per address go. What the current visit has
 *  on screen stays recorded (a refusal must still take it down), and the marks are dropped because every read sent on
 *  the old day is re-sent anyway. */
function newHouseDay(): void {
  clearStore();
  handedAt.clear();
  lastRefreshAt.clear();
  refreshQueue.clear();
  if (refreshTimer !== null) { clearTimeout(refreshTimer); refreshTimer = null; }
  markedAt.clear();
  for (const [id, record] of [...visits]) {
    if (id === visit) continue;
    retireVisit(record);
    visits.delete(id);
  }
  const current = visits.get(visit);
  if (current) {
    for (const set of [current.keepable, current.neverKept, current.seeded, current.unmet, current.sent]) set.clear();
    current.handed.clear();
  }
}

/** The house day at this moment; a different day than the entries' empties the store first (ISC-34). */
function currentDay(): string {
  const day = houseDay();
  if (storeDay !== day) {
    if (storeDay !== null) newHouseDay();
    storeDay = day;
  }
  return day;
}

// ── screens ───────────────────────────────────────────────────────────────────

type Captured = { readonly address: string; readonly method: string };
let capture: Captured[] | null = null;

function report(message: string): undefined {
  seedsReported += 1;
  console.error(message);
  return undefined;
}

/** Runs `read` in capture mode and returns the kept entry for the one GET it reached, or undefined. Never throws. */
function seed(read: () => Promise<unknown>): Entry | undefined {
  if (state !== 'open') return undefined;
  const list: Captured[] = [];
  capture = list;
  try {
    const pending = read();
    if (pending && typeof (pending as Promise<unknown>).catch === 'function') (pending as Promise<unknown>).catch(() => undefined);
  } catch {
    // A thunk that throws before reaching `call` sent nothing; the report below names it.
  } finally {
    capture = null;
  }
  if (list.length === 0) return report('kept: a seed reached no request');
  if (list.some((c) => c.method !== 'GET')) return report('kept: a seed reached a write');
  if (list.length > 1) return report('kept: a seed reached two requests');
  const address = list[0]!.address;
  if (!keepable(address)) return report(`kept: a seed reached the never-kept ${address}`);
  const record = visitRecord(visit);
  note(record, record.seeded, address);
  if (!record.sent.has(address)) note(record, record.unmet, address);
  if (doubt !== null) return undefined;                     // S6: in doubt, a door opens cold, as it does today
  const entry = store.get(keyFor(address, currentDay()));
  if (!entry) return undefined;
  if (setBounded(record.handed, address, entry.storedAt, VISIT_ADDRESS_CAP) !== undefined) record.overflowed = true;
  showing(record, address, entry.storedAt);
  rememberHanded(address);
  if ([...record.open].some((t) => t.address === address)) armSlow(record, address);
  return entry;
}

function parsed(entry: Entry): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: entry.text ? JSON.parse(entry.text) : null };
  } catch {
    return { ok: false };
  }
}

/** The kept copy of the ONE GET that `read` would send, parsed fresh for this caller, or undefined.
 *  `read` is exactly `() => api.<member>(args)` or `() => christmasApi.<member>(args)` for a DIRECT GET member (its
 *  body returns `call`/`musicCall`/`guidedCall`/`tasksRequest` unchanged; §7.4 rule S4), so the stored answer IS the
 *  value `read` resolves to. Any selection or second read happens outside kept() (§7.7). Runs `read` in capture
 *  mode: `call` records its address and sends nothing. Undefined when: the store is closed; the address is not
 *  keepable; no copy; the copy was dropped by a write; the copy is from another house day.
 *  It never sends a request and never throws. A copy it returns is recorded against the current visit.
 *  Reported with console.error, never silently cold: `read` reached no `call` synchronously ("kept: a seed
 *  reached no request"); `read` reached a non-GET ("kept: a seed reached a write"); `read` reached two requests
 *  ("kept: a seed reached two requests"); `read` reached an address keepable() refuses ("kept: a seed reached the
 *  never-kept <a>"); and, when the visit ends, an address seeded in the visit that the visit never sent as a GET
 *  ("kept: seed for <a> but the page read <b…>"). */
export function kept<T>(read: () => Promise<T>): T | undefined {
  const entry = seed(read);
  if (!entry) return undefined;
  const value = parsed(entry);
  return value.ok ? value.value as T : undefined;
}

/** As kept(), with the paths WITHHELD deleted from this copy (only those present in the stored answer). */
export type KeptPage<T> = { readonly value: T; readonly withheld: ReadonlySet<string>; readonly storedAt: number };
export function keptPage<T>(read: () => Promise<T>): KeptPage<T> | undefined {
  const entry = seed(read);
  if (!entry) return undefined;
  const value = parsed(entry);
  return value.ok ? { value: value.value as T, withheld: new Set(entry.withheld), storedAt: entry.storedAt } : undefined;
}

/** Last measured height in px of a held cell (§3.3), memory only, emptied when the document opens or retires.
 *  Numbers, never values. */
export function footprint(id: string): number | undefined {
  return state !== 'open' ? undefined : footprints.get(id);
}

/** Records el.getBoundingClientRect().height under id; null is ignored. Call it from a ref callback. */
export function recordFootprint(id: string, el: Element | null): void {
  if (el === null || state !== 'open') return;
  const height = el.getBoundingClientRect().height;
  if (Number.isFinite(height) && height > 0) footprints.set(id, height);
}

/** Forgets the height recorded under id. A region calls it when it has its answer and draws nothing, so the next held
 *  visit keeps no empty box where nothing was (the Zone slot once Zone Mode has ended, the Keepers block once nothing
 *  needs a parent). Without it the last height stayed for the life of the document. */
export function forgetFootprint(id: string): void {
  footprints.delete(id);
}

// ── the request seam: api.ts and nothing else ─────────────────────────────────

/** `call` checks it first: true only while kept() runs a seed thunk, synchronously. */
export function capturing(): boolean {
  return capture !== null;
}

export function captured(address: string, method: string): void {
  capture?.push({ address, method: method.toUpperCase() });
}

export type Ticket = {
  readonly address: string; readonly key: string;           // key = `${stamp}|${day}|${address}`
  readonly epoch: number; readonly day: string;             // identityEpoch() and houseDay() at send
  readonly writes: number; readonly seq: number;            // global write counter at send; send order (one counter for
                                                            // every address, so any two sends of one address compare)
  readonly visit: number; readonly origin: 'page' | 'refresh';
};

const openTickets = new Set<Ticket>();
const countedTickets = new WeakSet<Ticket>();
/** Open tickets a refusal of their address made void (ruling i): never stored, never delivered, never an earlier copy. */
const voided = new WeakSet<Ticket>();
/** Open tickets a newer send of their address already answered (ruling v), with that newer answer's text and the time
 *  it was delivered, which a replay keeps (round 3: a replay never makes the screen look newer than it is). */
const newer = new WeakMap<Ticket, { readonly text: string; readonly at: number }>();
let refreshingNow = false;

/** null unless the document is open, and always for '/api/session' (live-session.ts:3-18 keeps its own revision).
 *  `origin` defaults to 'refresh' while the store's own background refresh is sending, else 'page'. */
export function ticket(address: string, origin?: 'page' | 'refresh'): Ticket | null {
  if (state !== 'open') return null;
  if (routedPath(address) === '/api/session') return null;
  const day = currentDay();
  sendCounter += 1;
  const from = origin ?? (refreshingNow ? 'refresh' : 'page');
  const t: Ticket = Object.freeze({ address, key: keyFor(address, day), epoch, day, writes, seq: sendCounter, visit, origin: from });
  openTickets.add(t);
  if (from === 'page') {
    const record = visitRecord(visit);
    note(record, record.sent, address);
    record.unmet.delete(address);
    if (counts(address, record.path)) {
      countedTickets.add(t);
      record.open.add(t);
      note(record, keepable(address) ? record.keepable : record.neverKept, address);
      if (record.shown.has(address)) armSlow(record, address);
    }
  }
  return t;
}

/** A ticket's send is over. True the first time only. */
function settle(t: Ticket): boolean {
  if (!openTickets.delete(t)) return false;
  const record = visits.get(t.visit);
  if (record && record.open.delete(t)) {
    if (![...record.open].some((o) => o.address === t.address)) disarmSlow(record, t.address);
    if (record.open.size === 0) wakeSettled(record);
  }
  return true;
}

/** Has a write marked this address since the write counter stood at `since`? */
function markedSince(address: string, since: number): boolean {
  if (allMarkedAt > since) return true;
  const path = routedPath(address);
  for (const [prefix, at] of markedAt) if (at > since && underPrefix(path, prefix)) return true;
  return false;
}

export type Landing = 'deliver' | 'resend' | 'abandon';

/** What `call` does with a 2xx answer, and the text it hands its caller: the answer's own, or (ruling v) the newer
 *  answer a later send of the same address already delivered. */
export type Arrival = { readonly landing: Landing; readonly text: string };

/** api.ts only: a 2xx answer arrived for t. As landed(), and also says which text to deliver (ruling v): an answer
 *  older than one already delivered for its address is never delivered, the newer one is, and nothing is stored.
 *  'abandon' also covers a send a refusal of its address made void (ruling i). `matched`: `admit` found the
 *  document's own stamp on it; an answer with no identity in it (A4) is delivered but never stored. */
export function arrived(t: Ticket, text: string, matched = true): Arrival {
  settle(t);
  if (t.epoch !== epoch || state !== 'open' || voided.has(t)) { abandoned += 1; return { landing: 'abandon', text }; }
  const day = currentDay();
  if (t.day !== day || markedSince(t.address, t.writes)) { resent += 1; return { landing: 'resend', text }; }
  const newest = newer.get(t);
  if (newest !== undefined) {
    onScreen(t, newest.at);                     // the newer answer, with its own time
    clearSlow(t.address);                       // a failure after it keeps its line
    return { landing: 'deliver', text: newest.text };
  }
  const at = now();
  for (const other of openTickets) if (other.address === t.address && other.seq < t.seq) newer.set(other, { text, at });
  if (matched && doubt?.session !== true && keepable(t.address)) put(t.address, day, text);
  onScreen(t, at);
  clearEarlier(t.address);
  return { landing: 'deliver', text };
}

/** A 2xx answer arrived for t. Stores it (minus WITHHELD) when keepable, current and newest.
 *  'resend': a write marked t's address after t was sent, or the house day changed. 'abandon': t.epoch is stale, a
 *  refusal of t's address made it void, or a newer send of the address was already delivered (the caller of
 *  `arrived` hands over the newer answer instead; this frozen form cannot, so it delivers nothing). */
export function landed(t: Ticket, text: string): Landing {
  const arrival = arrived(t, text);
  return arrival.landing === 'deliver' && arrival.text !== text ? 'abandon' : arrival.landing;
}

/** Deletes the WITHHELD paths from a clone of the answer; null when the answer cannot be kept safely. */
function withholding(address: string, text: string): { readonly text: string; readonly withheld: readonly string[] } | null {
  const fields = routedPath(address) === '/api/home' ? WITHHELD['/api/home'] : [];
  if (fields.length === 0) return { text, withheld: [] };
  let answer: unknown;
  try { answer = text ? JSON.parse(text) : null; } catch { return null; }
  if (answer === null || typeof answer !== 'object') return null;
  const withheld: string[] = [];
  for (const field of fields) {
    const steps = field.split('.');
    let parent: unknown = answer;
    for (const step of steps.slice(0, -1)) parent = parent !== null && typeof parent === 'object' ? (parent as Record<string, unknown>)[step] : undefined;
    const last = steps[steps.length - 1]!;
    if (parent !== null && typeof parent === 'object' && Object.prototype.hasOwnProperty.call(parent, last)) {
      delete (parent as Record<string, unknown>)[last];
      withheld.push(field);
    }
  }
  return { text: JSON.stringify(answer), withheld };
}

function put(address: string, day: string, text: string): void {
  const key = keyFor(address, day);
  const previous = store.get(key);
  if (previous) { store.delete(key); storeBytes -= previous.text.length; }
  const kept = withholding(address, text);
  if (!kept || kept.text.length > KEPT_CAP.bytes) return;
  store.set(key, Object.freeze({ address, text: kept.text, withheld: Object.freeze(kept.withheld), storedAt: now() }));
  storeBytes += kept.text.length;
  for (const [oldest, entry] of store) {                     // ISC-37: the entry stored longest ago goes first
    if (store.size <= KEPT_CAP.entries && storeBytes <= KEPT_CAP.bytes) break;
    store.delete(oldest);
    storeBytes -= entry.text.length;
  }
  highWater = Math.max(highWater, store.size);
}

/** Drops every kept entry whose address the marks cover; returns the dropped addresses. */
function drop(marks: readonly string[] | 'all'): string[] {
  const gone: string[] = [];
  for (const [key, entry] of store) {
    if (!covers(marks, entry.address)) continue;
    store.delete(key);
    storeBytes -= entry.text.length;
    gone.push(entry.address);
  }
  return gone;
}

/** Called only from refused(), which acts only while the document is open: a retired one never fires it (S4). */
function fireRefused(): void {
  for (const listener of [...refusedListeners]) listener();
}

/** A GET was answered 401 or 403 (ISC-94) by the document's own identity or by an answer with none in it (`admit`
 *  stopped every other), decided on the status BEFORE the body is read (§1.2 step 4): drop that address's copy and make
 *  every other send of it still out void (ruling i). A refused '/api/session' (t null) empties the store and abandons
 *  every read in flight, and nothing is stored or handed out again until a session read sent after it matches the
 *  document's stamp (ruling i). Whatever the visit on screen showed of it (a seed or a fresh answer, ruling iv) is taken
 *  down: `onRefusedCopy` fires. Called at most once per send. */
export function refused(t: Ticket | null, address: string, status: 401 | 403): void {
  if (t) settle(t);
  if (state !== 'open') return;
  const record = visits.get(visit);
  if (routedPath(address) === '/api/session') {
    const onScreenNow = (record?.shown.size ?? 0) > 0;
    epoch += 1;
    forgetEverything();
    doubt = { mark: requestSends, session: true };
    if (onScreenNow) fireRefused();
    return;
  }
  if (t && t.epoch !== epoch) return;
  for (const other of openTickets) if (other.address === address) voided.add(other);
  const key = keyFor(address, currentDay());
  const entry = store.get(key);
  if (entry) { store.delete(key); storeBytes -= entry.text.length; }
  if (record?.shown.has(address)) {
    record.shown.delete(address);
    record.handed.delete(address);
    record.earlier.delete(address);
    emitEarlier();
    fireRefused();
  }
}

/** A GET failed for any other reason (network, 5xx, unreadable or unparsable body of a status that is not 401/403).
 *  Feeds the earlier-copy line (ISC-36) with the time of the answer the visit has on screen, seeded or fresh. Never
 *  called for a send that refused() already took; a send made void by a refusal, or overtaken by a newer answer, says
 *  nothing. */
export function unreachable(t: Ticket): void {
  settle(t);
  if (t.epoch !== epoch || state !== 'open' || voided.has(t) || newer.has(t)) return;
  const record = visits.get(visit);
  const since = record?.shown.get(t.address);
  if (!record || since === undefined) return;               // nothing of it on screen: the page shows its own error
  record.earlier.set(t.address, { since, why: 'failed' });
  emitEarlier();
}

/** A GET its caller aborted, or one answered after its identity ended: the send is over, nothing is stored and
 *  nothing is reported. (Smooth pass addition beside the frozen seam: `call` needs it so an aborted read does not
 *  hold a visit open until the cap.) */
export function settled(t: Ticket): void {
  settle(t);
}

/** A write settled, success, failure or lost answer. Drops every kept entry marksFor() names and records the mark for
 *  tickets. Called EXACTLY ONCE per write, whatever happened to its transport (§1.2, §4.2). extra.none: marks nothing.
 *  Only while the document is open: before it opens nothing is kept, and once it retires nothing is reported. */
export function wrote(path: string, method: string, extra?: { readonly also?: readonly string[]; readonly none?: true }): void {
  if (state !== 'open') return;
  pruneMarks();
  writes += 1;
  const marks = marksFor(path, method, extra);
  if (marks === 'all') allMarkedAt = writes;
  else for (const prefix of marks) markedAt.set(prefix, writes);
  scheduleRefresh(drop(marks));
}

/** A mark matters only to a ticket sent before it that is still open; one older than every open ticket is spent. */
function pruneMarks(): void {
  let oldest = Infinity;
  for (const t of openTickets) oldest = Math.min(oldest, t.writes);
  for (const [prefix, at] of [...markedAt]) if (at <= oldest) markedAt.delete(prefix);
}

/** Every write marks these (§4.1 rule 2): the pages that change behind any action. */
const AGGREGATES: readonly string[] = [
  '/api/home', '/api/me/', '/api/admin/audit', '/api/admin/stats/', '/api/m/christmas/spots/', '/api/m/christmas/book',
];

/** §4.1 rule 3, by module word. A row is added only with a write-effect matrix row or an inventory pair as proof. */
const ALSO: Readonly<Record<string, readonly string[]>> = {
  margins: ['/api/m/devotions/'],
  map: ['/api/m/music/'],
  music: ['/api/m/map/'],
  scriptorium: ['/api/admin/illuminator'],
};

/** The module word of `/api/m/<mod>/…` or `/api/panel/m/<mod>/…`, read from the routed path at run time. */
function moduleOf(path: string): string | null {
  const match = /^\/api\/(?:panel\/)?m\/([^/?#]+)(?:\/|$)/.exec(path);
  return match ? match[1]! : null;
}

/** The marks rule (§4.1), pure, exported for the matrix check. 'all' = every scope. Judged on the routed path. */
export function marksFor(path: string, method: string, extra?: { readonly also?: readonly string[]; readonly none?: true }): readonly string[] | 'all' {
  const p = routedPath(path);
  const m = method.toUpperCase();
  if (extra?.none) return [];                                                         // rule 6
  if (m === 'POST' && p === '/api/m/scriptorium/preview') return [];                  // rule 5: a read sent as POST
  if (underPrefix(p, '/api/admin/') || underPrefix(p, '/api/session/')) return 'all'; // rule 4
  const marks = new Set<string>(AGGREGATES);                                          // rule 2
  const mod = m === 'POST' && p === '/api/perch/seen' ? null : moduleOf(p);           // rule 5: aggregates only
  if (mod !== null) {
    marks.add(`/api/m/${mod}/`);                                                      // rule 1
    for (const prefix of ALSO[mod] ?? []) marks.add(prefix);                          // rule 3
  }
  for (const prefix of extra?.also ?? []) marks.add(prefix);                          // rule 6
  return [...marks];
}

/** Does a prefix list cover an address or an address template? Prefix match on the routed path, query ignored. */
export function covers(marks: readonly string[] | 'all', address: string): boolean {
  if (marks === 'all') return true;
  const path = routedPath(address);
  return marks.some((prefix) => underPrefix(path, prefix));
}

// ── the background refresh after a write (§4.3) ──────────────────────────────

let refresher: ((address: string) => Promise<unknown>) | null = null;
const handedAt = new Map<string, number>();     // address → when a copy of it was last handed to a visit (oldest first)
const lastRefreshAt = new Map<string, number>();
const refreshQueue = new Set<string>();
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

/** api.ts registers `call` as the background re-reader (§4.3). */
export function setRefresher(refresh: (address: string) => Promise<unknown>): void {
  refresher = refresh;
}

/** Records a hand-out for the refresh window; entries past the window can never be refreshed and go, and so does any
 *  refresh queued for them (ruling vi: the queue holds only addresses this record still holds, so it is bounded with
 *  it). */
function rememberHanded(address: string): void {
  const at = now();
  const evicted = setBounded(handedAt, address, at, ADDRESS_RECORD_CAP);
  if (evicted !== undefined) refreshQueue.delete(evicted);
  for (const [oldest, when] of handedAt) {
    if (at - when <= REFRESH_WINDOW_MS) break;
    handedAt.delete(oldest);
    refreshQueue.delete(oldest);
  }
}

function scheduleRefresh(dropped: readonly string[]): void {
  if (refresher === null) return;
  const at = now();
  for (const address of dropped) {
    const handed = handedAt.get(address);
    if (handed !== undefined && at - handed <= REFRESH_WINDOW_MS) refreshQueue.add(address);   // only what handedAt holds
  }
  if (refreshQueue.size === 0) return;
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(runRefresh, REFRESH_DEBOUNCE_MS);
}

function hidden(): boolean {
  const doc = (globalThis as { document?: { visibilityState?: string } }).document;
  return doc?.visibilityState === 'hidden';
}

function runRefresh(): void {
  refreshTimer = null;
  const queued = [...refreshQueue];
  refreshQueue.clear();
  if (state !== 'open' || refresher === null || hidden()) return;
  const at = now();
  for (const [address, when] of [...lastRefreshAt]) if (at - when >= REFRESH_SPACING_MS) lastRefreshAt.delete(address);
  const record = visits.get(visit);
  const chosen = queued
    .filter((address) => !record?.sent.has(address) && !record?.seeded.has(address))      // the mounted screen re-reads its own
    .filter((address) => at - (lastRefreshAt.get(address) ?? -Infinity) >= REFRESH_SPACING_MS)
    .sort((a, b) => (handedAt.get(b) ?? 0) - (handedAt.get(a) ?? 0))
    .slice(0, REFRESH_BURST);
  for (const address of chosen) {
    setBounded(lastRefreshAt, address, at, ADDRESS_RECORD_CAP);
    refreshes += 1;
    refreshingNow = true;
    try {
      const pending = refresher(address);
      if (pending && typeof pending.catch === 'function') pending.catch(() => undefined);
    } catch {
      // a refresh that throws is a refresh that did not happen; the next visit re-reads anyway
    } finally {
      refreshingNow = false;
    }
  }
}

// ── visits: page-region.tsx and navigation.ts only ────────────────────────────

export type VisitId = number;

type VisitRecord = {
  readonly id: VisitId;
  readonly path: string;
  readonly keepable: Set<string>;               // K
  readonly handed: Map<string, number>;         // H, with each copy's storedAt
  readonly neverKept: Set<string>;              // N
  readonly seeded: Set<string>;                 // every address a seed asked for in this visit
  readonly unmet: Set<string>;                  // seeded addresses the visit has not yet sent (the seed report)
  readonly sent: Set<string>;                   // every GET the page sent in this visit
  readonly shown: Map<string, number>;          // what the screen shows (ruling iv): a seed's storedAt or a fresh
                                                // answer's delivery time, the newest delivery winning
  readonly open: Set<Ticket>;                   // counted GETs not yet settled
  readonly earlier: Map<string, EarlierCopy>;   // copies on screen whose re-read failed or is overdue
  readonly slow: Map<string, ReturnType<typeof setTimeout>>;
  readonly waiters: Set<() => void>;
  overflowed: boolean;                          // a set reached VISIT_ADDRESS_CAP: never warm (ruling vi)
};

let visit: VisitId = 0;
const visits = new Map<VisitId, VisitRecord>();

function newVisit(id: VisitId, path: string): VisitRecord {
  return {
    id, path, keepable: new Set(), handed: new Map(), neverKept: new Set(), seeded: new Set(), unmet: new Set(),
    sent: new Set(), shown: new Map(), open: new Set(), earlier: new Map(), slow: new Map(), waiters: new Set(),
    overflowed: false,
  };
}

function visitRecord(id: VisitId): VisitRecord {
  let record = visits.get(id);
  if (!record) { record = newVisit(id, ''); visits.set(id, record); }
  return record;
}

/** Adds an address to one of a visit's sets, bounded (ruling vi). */
function note(record: VisitRecord, set: Set<string>, address: string): void {
  if (addBounded(set, address, VISIT_ADDRESS_CAP)) record.overflowed = true;
}

/** Records what the screen shows of `address` and since when; an address the bound pushes out takes its line along. */
function showing(record: VisitRecord, address: string, since: number): void {
  const evicted = setBounded(record.shown, address, since, VISIT_ADDRESS_CAP);
  if (evicted !== undefined && record.earlier.delete(evicted)) emitEarlier();
}

/** A fresh answer delivered to a counted page read of the visit on screen is on screen too (ruling iv), since `at`:
 *  when that answer was delivered. */
function onScreen(t: Ticket, at: number): void {
  if (t.origin !== 'page' || t.visit !== visit || !countedTickets.has(t)) return;
  const record = visits.get(visit);
  if (record) showing(record, t.address, at);
}

/** The shell's and the stickers' own reads, and QUIET_PENDING, never make a visit cold or hold it. */
function counts(address: string, visitPath: string): boolean {
  const path = routedPath(address);
  if (path === '/api/session' || path.startsWith('/api/perch') || path.startsWith('/api/m/christmas/spots/')) return false;
  return !QUIET_PENDING.some((q) => q.address === path && (q.onPaths === undefined || q.onPaths.includes(visitPath)));
}

function retireVisit(record: VisitRecord): void {
  for (const timer of record.slow.values()) clearTimeout(timer);
  record.slow.clear();
  for (const wake of [...record.waiters]) wake();
  record.waiters.clear();
}

function seedReport(record: VisitRecord): void {
  for (const address of record.unmet) {
    report(`kept: seed for ${address} but the page read ${[...record.sent].join(', ') || 'nothing'}`);
  }
}

/** Ends the previous visit (and runs its seed report). `path` is the routed pathname the visit shows.
 *  An open document whose visit moves onto a wall page retires and is replaced there (A3: the wall never opens a
 *  document, so it can never retire and lose its PIN session). */
export function beginVisit(path: string): VisitId {
  if (wallPath(path)) retire(path);              // retire() itself refuses a document that never opened
  const previous = visits.get(visit);
  if (previous) {
    seedReport(previous);
    for (const timer of previous.slow.values()) clearTimeout(timer);
    previous.slow.clear();
  }
  visit += 1;
  visits.set(visit, newVisit(visit, path));
  for (const id of [...visits.keys()]) if (id <= visit - VISITS_KEPT) { retireVisit(visits.get(id)!); visits.delete(id); }
  emitEarlier();
  return visit;
}

export function currentVisit(): VisitId {
  return visit;
}

/** Never-kept reads whose region on a navigation door is silent while they are outstanding, so they neither make a
 *  visit cold nor extend a hold. `onPaths`: only on visits to these pathnames. Frozen; only the orchestrator adds one. */
export type QuietRead = { readonly address: string; readonly onPaths?: readonly string[] };
export const QUIET_PENDING: readonly QuietRead[] = Object.freeze([
  { address: '/api/m/tasks/zone-mode' },                   // ZoneHome on Today: a footprint box (§7.6)
  { address: '/api/panel' },                               // Family's Quill row: a footprint box (§3.3)
  { address: '/api/m/music/rooms', onPaths: ['/'] },       // Today's music card: it mounts only from a FRESH /api/home
                                                           // answer and draws from it before its first poll (Music.tsx:244-246);
                                                           // on /music the same poll is the door's content and stays counted
]);

/** The visit's counted GETs so far (origin 'page', not the shell's or the stickers' reads), split by the gate. */
export type VisitReads = {
  readonly keepable: ReadonlySet<string>;      // K: keepable addresses sent
  readonly handed: ReadonlySet<string>;        // H: addresses kept()/keptPage() handed a copy for in this visit
  readonly neverKept: ReadonlySet<string>;     // N: never-kept addresses sent, QUIET_PENDING excluded
  readonly outstanding: number;                // counted GETs of K and N not yet settled
};

const NO_ADDRESSES: ReadonlySet<string> = new Set<string>();
const NO_READS: VisitReads = Object.freeze({ keepable: NO_ADDRESSES, handed: NO_ADDRESSES, neverKept: NO_ADDRESSES, outstanding: 0 });

export function visitReads(v: VisitId): VisitReads {
  const record = visits.get(v);
  if (!record) return NO_READS;
  return Object.freeze({
    keepable: new Set(record.keepable), handed: new Set(record.handed.keys()),
    neverKept: new Set(record.neverKept), outstanding: record.open.size,
  });
}

/** WARM (§6.1): K is not empty, every address in K is in H, and N is empty. Anything else is not warm, and a visit
 *  whose records reached their bound is never warm (ruling vi). */
export function visitWarm(v: VisitId): boolean {
  if (visits.get(v)?.overflowed) return false;
  const reads = visitReads(v);
  if (reads.keepable.size === 0 || reads.neverKept.size > 0) return false;
  for (const address of reads.keepable) if (!reads.handed.has(address)) return false;
  return true;
}

/** How long ago `from` was. `from` may be a Date.now() time (this module's clock) or a performance.now() time: a
 *  page that has run for less than three years has a performance clock far below 1e11, a wall clock far above it. */
function elapsedSince(from: number): number {
  if (from > 1e11) return now() - from;
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf ? perf.now() - from : 0;
}

/** Resolves when no counted GET of K or N is outstanding (at once if none), or `capMs` after `from`.
 *  Counted: origin 'page', address not '/api/session', '/api/perch*', '/api/m/christmas/spots/*' (the shell's and the
 *  stickers' own reads) and not in QUIET_PENDING. Abandoned GETs count as settled. */
export function visitSettled(v: VisitId, capMs: number, from: number): Promise<'settled' | 'cap'> {
  const record = visits.get(v);
  if (!record || record.open.size === 0) return Promise.resolve('settled');
  return new Promise((resolve) => {
    let done = false;
    const finish = (how: 'settled' | 'cap') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      record.waiters.delete(wake);
      resolve(how);
    };
    const wake = () => finish('settled');
    record.waiters.add(wake);
    const timer = setTimeout(() => finish('cap'), Math.max(0, capMs - elapsedSince(from)));
  });
}

/** A resend takes its new ticket in the same synchronous step that settled the old one, so the check waits a
 *  microtask before telling anyone the visit is quiet. */
function wakeSettled(record: VisitRecord): void {
  queueMicrotask(() => {
    if (record.open.size !== 0) return;
    for (const wake of [...record.waiters]) wake();
  });
}

const refusedListeners = new Set<() => void>();

/** Something the visit on screen shows (a seed or a fresh answer) was refused (401/403), or the session read was:
 *  App remounts the page synchronously (§5). */
export function onRefusedCopy(listener: () => void): () => void {
  refusedListeners.add(listener);
  return () => { refusedListeners.delete(listener); };
}

export type EarlierCopy = { readonly since: number; readonly why: 'failed' | 'slow' };

const earlierListeners = new Set<(copy: EarlierCopy | null) => void>();
let lastEarlier: EarlierCopy | null = null;

/** The oldest copy on screen whose re-read failed (not 401/403) or is EARLIER_AFTER_MS overdue; null clears. */
export function onEarlierCopy(listener: (copy: EarlierCopy | null) => void): () => void {
  earlierListeners.add(listener);
  return () => { earlierListeners.delete(listener); };
}

function emitEarlier(): void {
  if (state === 'retired') return;             // S4: every listener goes quiet
  const record = visits.get(visit);
  let oldest: EarlierCopy | null = null;
  for (const copy of record?.earlier.values() ?? []) {
    if (oldest === null || copy.since < oldest.since || (copy.since === oldest.since && copy.why === 'failed')) oldest = copy;
  }
  if (oldest === lastEarlier || (oldest && lastEarlier && oldest.since === lastEarlier.since && oldest.why === lastEarlier.why)) return;
  lastEarlier = oldest;
  for (const listener of [...earlierListeners]) listener(oldest);
}

function clearEarlier(address: string): void {
  const record = visits.get(visit);
  if (record?.earlier.delete(address)) emitEarlier();
}

/** Clears an overdue line only; a failure's line stays until an answer newer than the one showing lands. */
function clearSlow(address: string): void {
  const record = visits.get(visit);
  if (record?.earlier.get(address)?.why === 'slow' && record.earlier.delete(address)) emitEarlier();
}

function armSlow(record: VisitRecord, address: string): void {
  if (record.slow.has(address)) return;
  record.slow.set(address, setTimeout(() => {
    record.slow.delete(address);
    const since = record.shown.get(address);
    if (record.id !== visit || since === undefined) return;
    if (![...record.open].some((t) => t.address === address)) return;
    if (record.earlier.get(address)?.why === 'failed') return;
    record.earlier.set(address, { since, why: 'slow' });
    emitEarlier();
  }, EARLIER_AFTER_MS));
}

function disarmSlow(record: VisitRecord, address: string): void {
  const timer = record.slow.get(address);
  if (timer === undefined) return;
  clearTimeout(timer);
  record.slow.delete(address);
}

// ── probes and tests ──────────────────────────────────────────────────────────

/** Numbers only, no data: what the run's tools read through window.__burrowKept (set by navigation.install).
 *  highWater: the most entries held at once since the document opened. `document`: never opened, open or retired;
 *  `doubt`: the identity is in doubt since a return (S6), so no copy is handed out. */
export type KeptStats = {
  readonly open: boolean; readonly entries: number; readonly bytes: number; readonly highWater: number;
  readonly epoch: number; readonly day: string; readonly visit: number; readonly warm: boolean;
  readonly seedsReported: number; readonly abandoned: number; readonly resent: number; readonly refreshes: number;
  readonly document: DocumentState; readonly doubt: boolean;
};

export function keptStats(): KeptStats {
  return {
    open: state === 'open', entries: store.size, bytes: storeBytes, highWater,
    epoch, day: houseDay(), visit, warm: visitWarm(visit),
    seedsReported, abandoned, resent, refreshes,
    document: state, doubt: doubt !== null,
  };
}

/** Numbers only (ruling vi): the size of every record the store keeps, for the bounds test and the run tools.
 *  perAddressTotal sums every record keyed by an address or a mark prefix, the payloads included. */
export type KeptRecordSizes = {
  readonly store: number; readonly openTickets: number; readonly handedAt: number; readonly lastRefreshAt: number;
  readonly refreshQueue: number; readonly markedAt: number; readonly footprints: number; readonly visits: number;
  readonly largestVisitRecord: number; readonly shownOnScreen: number;
  readonly perAddressTotal: number;
};

export function keptRecordSizes(): KeptRecordSizes {
  let largest = 0;
  let inVisits = 0;
  for (const record of visits.values()) {
    for (const size of [record.keepable.size, record.handed.size, record.neverKept.size, record.seeded.size, record.unmet.size,
      record.sent.size, record.shown.size, record.earlier.size, record.slow.size]) {
      largest = Math.max(largest, size);
      inVisits += size;
    }
  }
  return {
    store: store.size, openTickets: openTickets.size, handedAt: handedAt.size, lastRefreshAt: lastRefreshAt.size,
    refreshQueue: refreshQueue.size, markedAt: markedAt.size, footprints: footprints.size, visits: visits.size,
    largestVisitRecord: largest, shownOnScreen: visits.get(visit)?.shown.size ?? 0,
    perAddressTotal: store.size + handedAt.size + lastRefreshAt.size + refreshQueue.size + markedAt.size + inVisits,
  };
}

/** Back to a fresh module: a document that never opened, epoch 0, visit 0, nothing kept, every counter at 0. `clock`
 *  replaces Date.now for houseDay() and the store. The refresher api.ts registered, the listeners a caller subscribed
 *  and the channel `watchDocument` made stay. */
export function resetKeptForTests(clock?: () => number): void {
  setHouseTimeZone((typeof process !== 'undefined' ? process.env?.BURROW_TZ?.trim() : undefined) || 'America/Chicago');
  now = clock ?? (() => Date.now());
  state = 'unopened';
  stamp = null;
  named = undefined;
  doubt = null;
  requestSends = 0;
  probing = false;
  sendCounter = 0;
  capture = null;
  refreshingNow = false;
  writes = 0;
  forgetEverything();
  allMarkedAt = 0;
  epoch = 0;
  for (const record of visits.values()) retireVisit(record);
  visits.clear();
  visit = 0;
  lastEarlier = null;
  seedsReported = 0;
  abandoned = 0;
  resent = 0;
  refreshes = 0;
}