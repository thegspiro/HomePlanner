// Child-process runner for test/smooth-page-region.test.ts. The kept store is replaced with a controllable one, so
// the region's hold can be driven through every case §6.1 names while the real store is still closed. Each scenario
// prints one JSON line. Run: bun test/fixtures/smooth-page-region-run.ts <scenario>
import { mock } from 'bun:test';

type Reads = { keepable: Set<string>; handed: Set<string>; neverKept: Set<string>; outstanding: number };
const store = {
  warm: false,
  visit: 0,
  reads: { keepable: new Set<string>(), handed: new Set<string>(), neverKept: new Set<string>(), outstanding: 0 } as Reads,
  settle: null as null | ((how: 'settled' | 'cap') => void),
  earlier: new Set<(copy: unknown) => void>(),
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
  onEarlierCopy: (listener: (copy: unknown) => void) => { store.earlier.add(listener); return () => store.earlier.delete(listener); },
}));

// A window, a document and observers just big enough for the region.
const page = { scrollY: 0, innerHeight: 800, scrollHeight: 5000, path: '/owlery', fixed: false, noMotion: false };
const observers = { mutation: new Set<() => void>(), resize: new Set<() => void>() };
const windowListeners = new Map<string, Set<(event: any) => void>>();
(globalThis as any).window = {
  get scrollY() { return page.scrollY; },
  get innerHeight() { return page.innerHeight; },
  location: { get pathname() { return page.path; } },
  scrollTo: (_x: number, y: number) => { page.scrollY = Math.max(0, Math.min(y, page.scrollHeight - page.innerHeight)); },
  addEventListener: (name: string, fn: (event: any) => void) => { if (!windowListeners.has(name)) windowListeners.set(name, new Set()); windowListeners.get(name)!.add(fn); },
  removeEventListener: (name: string, fn: (event: any) => void) => { windowListeners.get(name)?.delete(fn); },
};
(globalThis as any).document = {
  documentElement: { get scrollHeight() { return page.scrollHeight; } },
  querySelector: (selector: string) => (selector === '[data-no-page-motion]' && page.noMotion ? {} : null),
  visibilityState: 'visible',
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => '120ms' });
(globalThis as any).matchMedia = () => ({ matches: false });
(globalThis as any).requestAnimationFrame = (fn: () => void) => setTimeout(fn, 16);
class FakeObserver {
  constructor(private readonly fn: () => void, private readonly set: Set<() => void>) {}
  observe() { this.set.add(this.fn); }
  disconnect() { this.set.delete(this.fn); }
}
(globalThis as any).MutationObserver = class extends FakeObserver { constructor(fn: () => void) { super(fn, observers.mutation); } };
(globalThis as any).ResizeObserver = class extends FakeObserver { constructor(fn: () => void) { super(fn, observers.resize); } };

const attributes = new Map<string, string>();
const timeline: string[] = [];
const node = {
  inert: false,
  setAttribute: (name: string, value: string) => { attributes.set(name, value); timeline.push(`+${name}${value ? `=${value}` : ''}`); },
  removeAttribute: (name: string) => { if (attributes.delete(name)) timeline.push(`-${name}`); },
  hasAttribute: (name: string) => attributes.has(name),
  querySelector: (selector: string) => (selector === '[data-window-fixed]' && page.fixed ? {} : null),
  firstElementChild: {},
  offsetWidth: 100,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
const mutate = () => { for (const fn of [...observers.mutation]) fn(); };
const resize = () => { for (const fn of [...observers.resize]) fn(); };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const region = await import('../../client/src/page-region.tsx');
const { hooks } = await import('./smooth-history.ts');

/** Commit a visit the way navigation does: effects ran (PageMark), then afterCommit. */
function commit(visit: number, move: Partial<{ direction: 'forward' | 'back'; scrollTo: number; motion: boolean }> = {}, deferEffects = false) {
  const mark = hooks(() => region.PageMark({ visit }));
  if (!deferEffects) mark.update();
  region.afterCommit({ visit, direction: move.direction ?? 'forward', scrollTo: move.scrollTo ?? 0, motion: move.motion ?? true });
  return mark;
}
const settling = () => attributes.has('data-settling');

const scenario = process.argv[2]!;
/** The region attaches (App's first render with a person): its first screen is held until its effects report. */
function attach() { region.regionRef(node as unknown as HTMLElement); }
/** Attach and let a first screen with nothing outstanding release, then forget the timeline. */
function attachQuietly() {
  attach();
  hooks(() => region.PageMark({ visit: store.visit })).update();
  if (settling()) throw new Error('a quiet first screen stayed held');
  timeline.length = 0;
}
if (!scenario.startsWith('initial')) attachQuietly();
let result: Record<string, unknown> = {};

if (scenario === 'partial') {
  // A door whose keepable reads were only partly handed copies: held, lifted when the reads settle and render.
  store.reads = { keepable: new Set(['/api/a', '/api/b']), handed: new Set(['/api/a']), neverKept: new Set(), outstanding: 1 };
  page.scrollY = 900;
  commit(2);
  const heldAtCommit = settling();
  const scrolledAtCommit = page.scrollY;
  await wait(40);
  const heldWhileOut = settling();
  store.reads.outstanding = 0;
  store.settle?.('settled');
  await wait(0);
  const heldAfterSettle = settling();              // settled, the answer not yet rendered
  resize();
  const heldAfterResize = settling();
  mutate();                                        // the answer rendered
  result = { heldAtCommit, scrolledAtCommit, heldWhileOut, heldAfterSettle, heldAfterResize, heldAfterAnswer: settling(), timeline };
} else if (scenario === 'quiet') {
  // The reads settle and the answers change nothing on screen: the 32 ms fallback lifts the hold.
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(), neverKept: new Set(), outstanding: 1 };
  commit(12);
  store.reads.outstanding = 0;
  store.settle?.('settled');
  const settledAt = Date.now();
  await wait(0);
  const heldAtSettle = settling();
  while (settling() && Date.now() - settledAt < 1000) await wait(2);
  result = { heldAtSettle, liftedAfterSettleMs: Date.now() - settledAt, timeline };
} else if (scenario === 'initial-held') {
  // A direct load or a sign-in: the first screen's reads go out in its effects, after the region attached.
  store.visit = 1;
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(), neverKept: new Set(), outstanding: 1 };
  attach();
  const heldAtAttach = settling();
  hooks(() => region.PageMark({ visit: 1 })).update();
  const heldAfterMark = settling();
  store.reads.outstanding = 0;
  store.settle?.('settled');
  await wait(0);
  const heldAfterSettle = settling();
  mutate();
  result = { heldAtAttach, heldAfterMark, heldAfterSettle, heldAfterAnswer: settling(), timeline };
} else if (scenario === 'initial-nothing') {
  store.visit = 1;
  page.scrollY = 0;
  attach();
  const heldAtAttach = settling();
  hooks(() => region.PageMark({ visit: 1 })).update();
  result = { heldAtAttach, heldAfterMark: settling(), scrollY: page.scrollY, timeline };
} else if (scenario === 'initial-reattach') {
  // Signed out (the shell unmounts) and in again within the same visit: the hold starts again with its own cap.
  store.visit = 1;
  attachQuietly();
  await wait(400);
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(), neverKept: new Set(), outstanding: 1 };
  region.regionRef(null);
  const started = Date.now();
  attach();
  const heldAtReattach = settling();
  while (settling() && Date.now() - started < 1500) await wait(5);
  result = { heldAtReattach, liftedAfterMs: Date.now() - started, timeline };
} else if (scenario === 'never-kept') {
  // A door that sends a never-kept read outside QUIET_PENDING: held even when every keepable read has a copy.
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(['/api/a']), neverKept: new Set(['/api/m/map/state']), outstanding: 1 };
  commit(3);
  const heldAtCommit = settling();
  const start = Date.now();
  while (settling() && Date.now() - start < 1000) await wait(5);
  result = { heldAtCommit, liftedAfterMs: Date.now() - start, timeline };
} else if (scenario === 'warm') {
  store.warm = true;
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(['/api/a']), neverKept: new Set(), outstanding: 1 };
  page.scrollY = 50;
  commit(4, { direction: 'back', scrollTo: 1200 });
  result = { held: settling(), scrollY: page.scrollY, timeline };
} else if (scenario === 'nothing-outstanding') {
  store.reads = { keepable: new Set(), handed: new Set(), neverKept: new Set(), outstanding: 0 };
  page.scrollY = 700;
  commit(5);
  result = { held: settling(), scrollY: page.scrollY, timeline };
} else if (scenario === 'warm-back-short') {
  // A warm Back whose document is not yet tall enough: held until it is, then lands on the spot.
  store.warm = true;
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(['/api/a']), neverKept: new Set(), outstanding: 0 };
  page.scrollHeight = 1000;
  commit(6, { direction: 'back', scrollTo: 2400 });
  const heldShort = settling();
  await wait(20);
  page.scrollHeight = 4000;
  resize();                                        // an image sized
  result = { heldShort, heldAfterGrow: settling(), scrollY: page.scrollY, timeline };
} else if (scenario === 'cap-then-restore') {
  // A cold Back whose reads outlast the cap: the hold lifts at 300 ms and the spot stays pending until reached.
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(), neverKept: new Set(), outstanding: 1 };
  page.scrollHeight = 900;
  const started = Date.now();
  commit(7, { direction: 'back', scrollTo: 2000 });
  while (settling() && Date.now() - started < 1000) await wait(5);
  const liftedAfterMs = Date.now() - started;
  const scrollAtLift = page.scrollY;
  page.scrollHeight = 5000;
  mutate();                                        // the content arrived after the cap
  result = { liftedAfterMs, scrollAtLift, scrollAfterContent: page.scrollY, timeline };
} else if (scenario === 'deferred-effects') {
  // React deferred the screen's effects: the region holds, then decides when PageMark reports.
  store.warm = true;
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(['/api/a']), neverKept: new Set(), outstanding: 0 };
  const mark = commit(8, {}, true);
  const heldBeforeMark = settling();
  mark.update();
  result = { heldBeforeMark, heldAfterMark: settling(), timeline };
} else if (scenario === 'deferred-never-marked') {
  // The mark never comes and the store never settles: the region's own cap still lifts the hold.
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(), neverKept: new Set(), outstanding: 1 };
  const started = Date.now();
  commit(11, {}, true);
  const heldAtCommit = settling();
  while (settling() && Date.now() - started < 1500) await wait(5);
  result = { heldAtCommit, liftedAfterMs: Date.now() - started, timeline };
} else if (scenario === 'no-hold-on-reread') {
  // A visit that settled is never held again by its own re-reads, polls or writes: only afterCommit holds.
  store.reads = { keepable: new Set(['/api/a']), handed: new Set(), neverKept: new Set(), outstanding: 1 };
  commit(9);
  store.reads.outstanding = 0;
  store.settle?.('settled');
  await wait(0);
  mutate();
  const holdsBefore = timeline.filter((step) => step === '+data-settling').length;
  for (let i = 0; i < 5; i += 1) { store.reads.outstanding = 1; mutate(); resize(); await wait(10); }
  await wait(350);
  result = { holdsBefore, holdsAfter: timeline.filter((step) => step === '+data-settling').length, held: settling(), timeline };
} else if (scenario === 'inert') {
  // A held region is inert, and every way a hold ends makes it operable again: release, the answer, the cap, a
  // newer visit's decision, and the region's detach. Each row: [inert while held, inert after the hold ended].
  const out = () => ({ keepable: new Set(['/api/a']), handed: new Set<string>(), neverKept: new Set<string>(), outstanding: 1 });
  const none = () => ({ keepable: new Set<string>(), handed: new Set<string>(), neverKept: new Set<string>(), outstanding: 0 });
  const rows: Record<string, [boolean, boolean, boolean, boolean]> = {};   // inert held, settling held, inert after, settling after
  const row = (name: string, held: [boolean, boolean]) => { rows[name] = [...held, node.inert, settling()]; };
  const now = (): [boolean, boolean] => [node.inert, settling()];

  region.regionRef(null);
  store.visit = 20;
  store.reads = none();
  attach();                                        // a first screen: held from attach
  let held = now();
  hooks(() => region.PageMark({ visit: 20 })).update();   // nothing outstanding: released
  row('release', held);

  store.reads = out();
  commit(21);
  held = now();
  store.reads.outstanding = 0;
  store.settle?.('settled');
  await wait(0);
  mutate();                                        // the answer rendered: lifted
  row('answer', held);

  store.reads = out();
  commit(22);
  held = now();
  await wait(400);                                 // nothing ever answers: the cap lifts it
  row('cap', held);

  store.reads = out();
  commit(23);
  held = now();
  store.reads = none();
  commit(24);                                      // a newer visit with nothing outstanding replaces the held one
  row('replaced by a released visit', held);

  store.reads = out();
  commit(25);
  held = now();
  commit(26);                                      // a newer visit that is itself held: still inert until it ends
  const stillHeld = now();
  store.reads.outstanding = 0;
  store.settle?.('settled');
  await wait(0);
  mutate();
  row('replaced by a held visit', held);

  store.reads = out();
  commit(27);
  held = now();
  region.regionRef(null);                          // the shell unmounts (a sign-out) while held
  row('detach', held);
  result = { rows, stillHeld };
} else if (scenario === 'excluded') {
  const on = { visit: 1, direction: 'forward' as const, scrollTo: 0, motion: true };
  const plain = { reducedMotion: false, noPageMotion: false, windowFixed: false };
  const cases: Record<string, string | null> = {};
  for (const [from, to] of [['/', '/owlery'], ['/', '/review'], ['/review', '/'], ['/', '/prayer/today'], ['/prayer/today', '/prayer'],
    ['/', '/videos'], ['/videos', '/videos/shelf'], ['/videos/shelf', '/videos/new'], ['/', '/panel'], ['/panel', '/panel/tasks']] as const) {
    cases[`${from} → ${to}`] = region.entryAttribute('slide', on, from, to, plain);
  }
  cases['reduced motion'] = region.entryAttribute('slide', on, '/', '/owlery', { ...plain, reducedMotion: true });
  cases['typing run'] = region.entryAttribute('slide', on, '/', '/owlery', { ...plain, noPageMotion: true });
  cases['browser Back'] = region.entryAttribute('slide', { ...on, motion: false }, '/', '/owlery', plain);
  cases['off'] = region.entryAttribute('off', on, '/', '/owlery', plain);
  result = { cases, pageChange: region.PAGE_CHANGE };
} else if (scenario === 'fixed') {
  const on = { visit: 1, direction: 'back' as const, scrollTo: 0, motion: true };
  const fixed = { reducedMotion: false, noPageMotion: false, windowFixed: true };
  result = {
    slide: region.entryAttribute('slide', on, '/', '/music', fixed),
    rise: region.entryAttribute('rise', { ...on, direction: 'forward' }, '/', '/music', fixed),
    fade: region.entryAttribute('fade', on, '/', '/music', fixed),
  };
  page.fixed = true;
  page.path = '/music';
  commit(10, { direction: 'back' });
  region.startEntryForTests('slide');
  result.applied = attributes.get('data-enter') ?? null;
  result.timeline = timeline;
} else if (scenario === 'earlier-copy') {
  const line = hooks(() => region.EarlierCopyLine());
  const rest = line.update();
  const since = new Date('2026-11-12T15:41:00Z').getTime();
  for (const fire of store.earlier) fire({ since, why: 'failed' });
  const failed = line.update() as any;
  for (const fire of store.earlier) fire({ since, why: 'slow' });
  const slow = line.update() as any;
  for (const fire of store.earlier) fire(null);
  const cleared = line.update();
  line.unmount();
  result = {
    rest,
    listenersWhileMounted: 1,
    listenersAfter: store.earlier.size,
    failed: { role: failed?.props.role, className: failed?.props.className, text: failed?.props.children },
    slow: { role: slow?.props.role, text: slow?.props.children },
    cleared,
  };
} else {
  throw new Error(`unknown scenario ${scenario}`);
}
console.log(JSON.stringify(result));
process.exit(0);
