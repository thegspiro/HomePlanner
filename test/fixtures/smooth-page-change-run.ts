// Child-process runner for test/smooth-page-change.test.ts (CONTRACT.md §9; ISC-50, ISC-55, ISC-57).
// The kept store is replaced with a controllable one and the page region runs with Alex's pick switched on, so the
// entry is driven through the cases §9.1 and §9.3 name: when it goes on, when it comes off, and the still pages (a
// typing run, a Zone countdown) on the page left as well as the page entered. Each scenario prints one JSON line.
// Run: bun test/fixtures/smooth-page-change-run.ts <scenario>
import { mock } from 'bun:test';

type Reads = { keepable: Set<string>; handed: Set<string>; neverKept: Set<string>; outstanding: number };
const none = (): Reads => ({ keepable: new Set(), handed: new Set(), neverKept: new Set(), outstanding: 0 });
const out = (): Reads => ({ keepable: new Set(['/api/a']), handed: new Set(), neverKept: new Set(), outstanding: 1 });
const store = {
  warm: false,
  visit: 0,
  reads: none(),
  settle: null as null | ((how: 'settled' | 'cap') => void),
};
mock.module('../../client/src/kept.ts', () => ({
  HOLD_CAP_MS: 300,
  EARLIER_AFTER_MS: 1500,
  documentRetired: () => false,
  onRetired: () => () => undefined,
  currentVisit: () => store.visit,
  visitWarm: () => store.warm,
  visitReads: () => store.reads,
  visitSettled: () => store.reads.outstanding === 0
    ? Promise.resolve('settled')
    : new Promise((resolve) => { store.settle = resolve; setTimeout(() => resolve('cap'), 300); }),
  onEarlierCopy: () => () => undefined,
}));

// The page: its path, whether it holds a still element ([data-no-page-motion]), and whether reduced motion is on.
const page = { scrollY: 0, innerHeight: 800, scrollHeight: 5000, path: '/owlery', still: false, reduced: false };
const mutationCallbacks = new Set<() => void>();
(globalThis as any).window = {
  get scrollY() { return page.scrollY; },
  get innerHeight() { return page.innerHeight; },
  location: { get pathname() { return page.path; } },
  scrollTo: (_x: number, y: number) => { page.scrollY = Math.max(0, Math.min(y, page.scrollHeight - page.innerHeight)); },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
const stillQuery = (selector: string) => (selector === '[data-no-page-motion]' && page.still ? {} : null);
(globalThis as any).document = {
  documentElement: { get scrollHeight() { return page.scrollHeight; } },
  querySelector: stillQuery,
  visibilityState: 'visible',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => '120ms' });
(globalThis as any).matchMedia = (query: string) => ({ matches: query.includes('reduce') && page.reduced });
(globalThis as any).requestAnimationFrame = (fn: () => void) => setTimeout(fn, 16);
(globalThis as any).MutationObserver = class {
  constructor(private readonly fn: () => void) {}
  observe() { mutationCallbacks.add(this.fn); }
  disconnect() { mutationCallbacks.delete(this.fn); }
};
(globalThis as any).ResizeObserver = class { observe() {} disconnect() {} };

const attributes = new Map<string, string>();
const timeline: string[] = [];
const animationListeners = new Set<(event: any) => void>();
const firstChild = { id: 'screen root' };
const node = {
  inert: false,
  setAttribute: (name: string, value: string) => { attributes.set(name, value); timeline.push(`+${name}${value ? `=${value}` : ''}`); },
  removeAttribute: (name: string) => { if (attributes.delete(name)) timeline.push(`-${name}`); },
  hasAttribute: (name: string) => attributes.has(name),
  querySelector: (selector: string) => stillQuery(selector),
  firstElementChild: firstChild,
  offsetWidth: 100,
  addEventListener: (name: string, fn: (event: any) => void) => { if (name === 'animationend') animationListeners.add(fn); },
  removeEventListener: (name: string, fn: (event: any) => void) => { if (name === 'animationend') animationListeners.delete(fn); },
};
/** The mutation observers' microtask: the DOM change of a commit is seen only after afterCommit has run. */
const observe = () => { for (const fn of [...mutationCallbacks]) fn(); };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const animationEnd = (target: unknown, animationName: string) => { for (const fn of [...animationListeners]) fn({ target, animationName }); };

const region = await import('../../client/src/page-region.tsx');
const { hooks } = await import('./smooth-history.ts');

let nextVisit = 1;
/** Commit a visit the way navigation does: effects ran (PageMark), then afterCommit. */
function commit(move: Partial<{ direction: 'forward' | 'back'; motion: boolean }> = {}): void {
  const visit = nextVisit++;
  store.visit = visit;
  hooks(() => region.PageMark({ visit })).update();
  region.afterCommit({ visit, direction: move.direction ?? 'forward', scrollTo: 0, motion: move.motion ?? true });
}
const entry = () => attributes.get('data-enter') ?? null;

// Attach, and let a first screen with nothing outstanding release (a first screen never takes motion).
region.regionRef(node as unknown as HTMLElement);
hooks(() => region.PageMark({ visit: 0 })).update();
const firstScreen = entry();
observe();
timeline.length = 0;

const scenario = process.argv[2]!;
let result: Record<string, unknown> = {};

if (scenario === 'plays') {
  page.path = '/tasks';
  commit();
  const forward = entry();
  page.path = '/';
  commit({ direction: 'back' });
  const back = entry();
  const restart = [...timeline];
  page.path = '/owlery';
  commit({ motion: false });                       // a Back the app did not start (the phone's edge swipe)
  const browserBack = entry();
  page.reduced = true;
  page.path = '/tasks';
  commit();
  const reduced = entry();
  page.reduced = false;
  // A first visit held for its reads: the entry starts at the hold's lift, never before.
  timeline.length = 0;
  page.path = '/grocery';
  store.reads = out();
  commit();
  const heldEntry = entry();
  store.reads.outstanding = 0;
  store.settle?.('settled');
  await wait(0);
  observe();                                       // the answers render: the hold lifts
  const cold = { heldEntry, timeline: [...timeline] };
  store.reads = none();
  // The same door again with another query or hash: no door change, no entry.
  commit();
  const sameDoor = entry();
  result = { pageChange: region.PAGE_CHANGE, firstScreen, forward, back, restart, browserBack, reduced, cold, sameDoor };
} else if (scenario === 'finish') {
  page.path = '/tasks';
  commit();
  const on = entry();
  animationEnd({ id: 'a card inside the page' }, 'burrow-page-fade-forward');
  const afterInnerEnd = entry();
  animationEnd(firstChild, 'burrow-enter-fade');
  const afterOtherName = entry();
  animationEnd(firstChild, 'burrow-page-fade-forward');
  const afterEnd = entry();
  page.path = '/owlery';
  commit();
  const started = Date.now();
  while (entry() !== null && Date.now() - started < 1000) await wait(5);
  result = { on, afterInnerEnd, afterOtherName, afterEnd, fallbackMs: Date.now() - started, listenersLeft: animationListeners.size };
} else if (scenario === 'still') {
  // A typing run starts on the page showing: the root gains [data-no-page-motion].
  page.path = '/typing';
  commit();
  page.still = true;
  observe();
  // She taps a door mid-run: the commit swaps the page before the observers hear of it.
  page.path = '/tasks';
  page.still = false;
  commit();
  const leavingWarm = entry();
  observe();
  await wait(5);
  // The next door: the run's page is long gone, so the entry plays.
  page.path = '/owlery';
  commit();
  const nextDoor = entry();

  // A run that ended (logged) before she left: the entry plays.
  page.path = '/typing';
  commit();
  page.still = true;
  observe();
  page.still = false;
  observe();
  await wait(5);
  page.path = '/tasks';
  commit();
  const afterRunLogged = entry();

  // Leaving a still page for a door that is held (a first visit): decided at the lift, still no entry.
  page.path = '/';
  commit();
  page.still = true;                               // a Zone countdown runs on Today
  observe();
  page.path = '/calendar';
  page.still = false;
  store.reads = out();
  commit();
  const heldAtCommit = attributes.has('data-settling');
  observe();                                       // the observers hear the page change while the visit is held
  store.reads.outstanding = 0;
  store.settle?.('settled');
  await wait(0);
  observe();                                       // the answers render: the hold lifts
  const leavingCold = { held: heldAtCommit, lifted: !attributes.has('data-settling'), entry: entry() };
  store.reads = none();

  // Entering a page that holds a still element (Today with a Zone countdown running).
  await wait(5);
  page.path = '/';
  page.still = true;
  commit();
  const entering = entry();
  result = { leavingWarm, nextDoor, afterRunLogged, leavingCold, entering };
} else if (scenario === 'late-still') {
  // Today's Zone countdown renders after the commit (its clock is read fresh): the entry already running stops.
  page.path = '/owlery';
  commit();
  page.path = '/';
  commit();
  const atCommit = entry();
  page.still = true;
  observe();
  const afterCountdown = entry();
  await wait(5);
  page.path = '/owlery';                           // she leaves while the countdown still runs
  page.still = false;
  commit();
  result = { atCommit, afterCountdown, afterwards: entry() };
} else if (scenario === 'reattach') {
  // The shell unmounts for a screen with none (a review, a wall page) and mounts again on the way out.
  region.regionRef(null);
  const second = { ...node, firstElementChild: firstChild };
  page.path = '/';                                 // the review's own control went home: pushState, then the render
  region.regionRef(second as unknown as HTMLElement);   // the shell mounts in that render
  commit();                                        // and the push's visit commits, with motion asked for
  const outOfReview = entry();
  page.path = '/owlery';
  commit();
  result = { outOfReview, next: entry() };
} else if (scenario === 'excluded') {
  // Alex's pick, Fade in, through the real exclusions (ISC-57), leaving and entering.
  const cases: Record<string, string | null> = {};
  for (const [from, to] of [['/', '/owlery'], ['/', '/review'], ['/review', '/'], ['/', '/prayer/today'], ['/prayer/today', '/prayer'],
    ['/', '/videos'], ['/videos', '/'], ['/', '/videos/shelf'], ['/', '/panel'], ['/panel/tasks', '/panel'], ['/typing', '/tasks']] as const) {
    page.path = from;
    commit();
    page.path = to;
    commit();
    cases[`${from} → ${to}`] = entry();
  }
  result = { cases };
} else {
  throw new Error(`unknown scenario ${scenario}`);
}
console.log(JSON.stringify(result));
process.exit(0);
