// Child-process runner for test/smooth-merge-hold.test.ts (smooth pass merge, ISC-28). Unlike
// smooth-page-region-run.ts, nothing here stands in for request tracking: the region reads the REAL kept store, the
// screens read through the REAL `call` (api.ts), and the document is opened the way `call` opens it (a stamped session
// read through `admit`). Only the network and the page are fakes: `fetch` answers after a set delay with the
// server's stamp, and a screen "renders" its answer the way React does after a setState from a promise, in a task of
// its own after the answer was delivered, which mutates `.main`. Each scenario prints one JSON line.
// Run: bun test/fixtures/smooth-merge-hold-run.ts <scenario>
export {};

const page = { scrollY: 0, innerHeight: 800, scrollHeight: 5000, path: '/' };
const observers = { mutation: new Set<() => void>(), resize: new Set<() => void>() };
const windowListeners = new Map<string, Set<(event: unknown) => void>>();
(globalThis as any).window = {
  get scrollY() { return page.scrollY; },
  get innerHeight() { return page.innerHeight; },
  location: { get pathname() { return page.path; } },
  scrollTo: (_x: number, y: number) => { page.scrollY = Math.max(0, Math.min(y, page.scrollHeight - page.innerHeight)); },
  addEventListener: (name: string, fn: (event: unknown) => void) => { if (!windowListeners.has(name)) windowListeners.set(name, new Set()); windowListeners.get(name)!.add(fn); },
  removeEventListener: (name: string, fn: (event: unknown) => void) => { windowListeners.get(name)?.delete(fn); },
};
const documentListeners = new Map<string, Set<() => void>>();
const tab = { visibility: 'visible' as 'visible' | 'hidden' };
/** fix4: focus, as far as the region sees it. `field` is a text field inside `.main`; the body is outside it. */
const body = { name: 'body' };
const field = { name: 'field', isConnected: true, focus: () => { focus.active = field; note('field focused'); } };
const focus = { active: body as object };
(globalThis as any).document = {
  documentElement: { get scrollHeight() { return page.scrollHeight; } },
  querySelector: () => null,
  body,
  get activeElement() { return focus.active; },
  get visibilityState() { return tab.visibility; },
  addEventListener: (name: string, fn: () => void) => { if (!documentListeners.has(name)) documentListeners.set(name, new Set()); documentListeners.get(name)!.add(fn); },
  removeEventListener: (name: string, fn: () => void) => { documentListeners.get(name)?.delete(fn); },
};
/** The tab is hidden or shown again: the browser's visibilitychange. */
const setVisibility = (to: 'visible' | 'hidden') => { tab.visibility = to; for (const fn of [...(documentListeners.get('visibilitychange') ?? [])]) fn(); };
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

const t0 = performance.now();
const at = () => Math.round((performance.now() - t0) * 10) / 10;
const log: { at: number; what: string }[] = [];
const note = (what: string) => { log.push({ at: at(), what }); };

const attributes = new Map<string, string>();
const node = {
  _inert: false,
  get inert() { return this._inert; },
  set inert(value: boolean) {
    if (value !== this._inert) note(value ? 'inert' : 'operable');
    this._inert = value;
    if (value && focus.active === field) focus.active = body;   // Chrome takes focus out of an inert subtree (probe3)
  },
  contains: (other: unknown) => other === field,
  setAttribute: (name: string, value: string) => { if (!attributes.has(name)) note(`+${name}`); attributes.set(name, value); },
  removeAttribute: (name: string) => { if (attributes.delete(name)) note(`-${name}`); },
  hasAttribute: (name: string) => attributes.has(name),
  querySelector: () => null,
  firstElementChild: {},
  offsetWidth: 100,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
/** A real MutationObserver delivers its records in a microtask after the DOM changed: so does this one. */
const mutate = () => { queueMicrotask(() => { for (const fn of [...observers.mutation]) fn(); }); };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const held = () => attributes.has('data-settling');

// The network: every answer is the signed-in girl's, stamped as the server stamps it, after `delay[path]` ms.
const { STAMP, json, openAs, freshDocument } = await import('./smooth-document.ts');
const delay = new Map<string, number>();
let defaultDelay = 2;
const sent: string[] = [];
const writes: string[] = [];
/** fix4: an answer other than the girl's 200 for one path (a failure, a refusal, another person's stamp). */
const special = new Map<string, () => Response>();
(globalThis as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input);
  const method = (init?.method ?? 'GET').toUpperCase();
  if (method === 'GET') sent.push(path);
  else { writes.push(`${method} ${path}`); note(`write ${path}`); }
  await wait(delay.get(path) ?? defaultDelay);
  note(`answer ${path}`);
  const odd = method === 'GET' ? special.get(path) : undefined;
  if (odd) return odd();
  return json({ path, rows: [1, 2, 3] }, 200, STAMP.a);
};

const kept = await import('../../client/src/kept.ts');
const { api } = await import('../../client/src/api.ts');
const region = await import('../../client/src/page-region.tsx');
const { hooks } = await import('./smooth-history.ts');

freshDocument();
openAs(STAMP.a);

/** A screen's mount effect: each read's answer is delivered to its `.then`, which sets state; React renders that in a
 *  task of its own (`renderMs` after delivery: 0 is a free main thread) and the commit mutates `.main`.
 *  Like React's automatic batching, answers delivered while a render is already scheduled join that one render and
 *  commit: two answers that land before the render runs are one commit, not two (without this the fake page painted
 *  each answer in its own task, and the region, rightly operable after the commit that shows every delivered answer,
 *  logged `operable` between two renders React would never have split). */
let renderQueued = false;
function scheduleRender(renderMs: number): void {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; note('rendered'); mutate(); }, renderMs);
}
function mountScreen(reads: (() => Promise<unknown>)[], renderMs = 0): void {
  for (const read of reads) {
    void read().then(() => {
      note('delivered');
      note(`outstanding at delivery ${kept.visitReads(kept.currentVisit()).outstanding}`);
      scheduleRender(renderMs);
    }, () => {
      note('read failed');                          // the screen renders its own error
      scheduleRender(renderMs);
    });
  }
}

/** fix4: the screen's controls, delivered to the way the HTML inert rule delivers: a tap or a key reaches a control
 *  only when it has no inert ancestor, and `.main` is the only ancestor these controls have that the shell makes inert.
 *  This proves WHEN the region applies the rule; the browser run is the proof that Chrome honours it. A tap on the
 *  check box sends the real write through the real `call`. */
const control = {
  tap(): boolean {
    note(node.inert ? 'tap dropped' : 'tap');
    if (node.inert) return false;
    void api.checkOffGroceryItem('i1').catch(() => undefined);
    return true;
  },
  key(): boolean {
    note(node.inert ? 'key dropped' : 'key');
    return !node.inert;
  },
};

/** fix4: the visit a person makes the first time: cold, held until the answers render, and the answers are kept. */
async function warmUp(): Promise<void> {
  attachQuietly();
  delay.set('/api/m/grocery/state', 5);
  delay.set('/api/home', 5);
  visit('/grocery', [() => api.groceryState(), () => api.home()]);
  await until(() => !held() && !node.inert, 1000);
  await wait(40);
  visit('/', []);
  if (node.inert || held()) throw new Error('warmUp: the quiet door stayed held');
  log.length = 0;
  sent.length = 0;
}

/** fix4: a second visit as a converted screen makes it: its render seeds from the kept store (`useState(() =>
 *  kept(...))`), its effects send the same reads, then PageMark and afterCommit, in one synchronous step. */
function warmVisit(path: string, seeds: (() => Promise<unknown>)[], reads: (() => Promise<unknown>)[],
  move: Partial<{ direction: 'forward' | 'back'; scrollTo: number }> = {}, renderMs = 0): { v: number; handed: boolean[] } {
  page.path = path;
  const v = kept.beginVisit(path);
  note(`commit ${path}`);
  const handed = seeds.map((seed) => kept.kept(seed) !== undefined);
  mountScreen(reads, renderMs);
  hooks(() => region.PageMark({ visit: v })).update();
  region.afterCommit({ visit: v, direction: move.direction ?? 'forward', scrollTo: move.scrollTo ?? 0, motion: true });
  return { v, handed };
}

/** Every 5 ms until `ms` has passed: the region's state. */
async function sample(ms: number): Promise<{ at: number; held: boolean; inert: boolean }[]> {
  const samples: { at: number; held: boolean; inert: boolean }[] = [];
  const end = performance.now() + ms;
  while (performance.now() < end) { samples.push({ at: at(), held: held(), inert: node.inert }); await wait(5); }
  return samples;
}
const count = (what: string) => log.filter((e) => e.what === what).length;
const lastAt = (what: string) => log.filter((e) => e.what === what).pop()?.at ?? null;

/** One visit the way navigation.push makes it: beginVisit, the commit (the screen's effects, then PageMark's), then
 *  afterCommit, all in one synchronous step as flushSync gives it. */
function visit(path: string, reads: (() => Promise<unknown>)[], renderMs = 0): number {
  page.path = path;
  const v = kept.beginVisit(path);
  note(`commit ${path}`);
  mountScreen(reads, renderMs);
  hooks(() => region.PageMark({ visit: v })).update();
  region.afterCommit({ visit: v, direction: 'forward', scrollTo: 0, motion: true });
  return v;
}

/** The kept store's own word that the visit's reads are over, as the region asks for it. */
function watchSettled(v: number): void {
  void kept.visitSettled(v, 10_000, performance.now()).then((how) => note(`kept settled (${how})`));
}

async function until(test: () => boolean, ms: number): Promise<void> {
  const end = performance.now() + ms;
  while (!test() && performance.now() < end) await wait(1);
}

const first = (what: string) => log.find((e) => e.what === what)?.at ?? null;
const firstStarting = (prefix: string) => log.find((e) => e.what.startsWith(prefix))?.at ?? null;

/** Attach the region with a first screen that reads nothing, so later scenarios start from a quiet shell. */
function attachQuietly(): void {
  page.path = '/';
  region.regionRef(node as unknown as HTMLElement);
  hooks(() => region.PageMark({ visit: kept.currentVisit() })).update();
  if (held()) throw new Error('a first screen with no reads stayed held');
  log.length = 0;
}

const scenario = process.argv[2]!;
let result: Record<string, unknown> = {};

if (scenario === 'house') {
  attachQuietly();
  defaultDelay = 2;
  const v = visit('/grocery', [() => api.home()]);
  const heldAtCommit = held();
  watchSettled(v);
  await until(() => !held(), 1000);
  await wait(20);
  result = { heldAtCommit, outstandingAtCommit: 1, liftAt: first('-data-settling'), renderedAt: first('rendered'), commitAt: first('commit /grocery'), log };
} else if (scenario === 'delayed') {
  attachQuietly();
  delay.set('/api/home', 100);
  const v = visit('/grocery', [() => api.home()]);
  watchSettled(v);
  const samples: { at: number; held: boolean; inert: boolean }[] = [];
  const end = performance.now() + 400;
  while (performance.now() < end) { samples.push({ at: at(), held: held(), inert: node.inert }); await wait(5); }
  result = { samples, log, liftAt: first('-data-settling'), answerAt: first('answer /api/home'), settledAt: firstStarting('kept settled'), deliveredAt: first('delivered'), renderedAt: first('rendered') };
} else if (scenario === 'long') {
  attachQuietly();
  delay.set('/api/home', 500);
  const v = visit('/grocery', [() => api.home()]);
  watchSettled(v);
  await wait(700);
  result = { log, commitAt: first('commit /grocery'), liftAt: first('-data-settling'), answerAt: first('answer /api/home'), renderedAt: first('rendered'), heldAtEnd: held() };
} else if (scenario === 'two-reads') {
  attachQuietly();
  delay.set('/api/home', 40);
  delay.set('/api/m/videos/feed', 140);
  const v = visit('/videos', [() => api.home(), () => api.videoFeed()]);
  watchSettled(v);
  await wait(400);
  result = { log, liftAt: first('-data-settling'), lastAnswerAt: first('answer /api/m/videos/feed'), renderedAt: log.filter((e) => e.what === 'rendered').map((e) => e.at) };
} else if (scenario === 'no-read') {
  attachQuietly();
  visit('/family', []);
  result = { heldAtCommit: held(), inertAtCommit: node.inert, log };
} else if (scenario === 'first-screen') {
  // A direct load or a sign-in: the region attaches with the first screen, whose reads go out in its own effects.
  delay.set('/api/home', 100);
  page.path = '/';
  region.regionRef(node as unknown as HTMLElement);
  const heldAtAttach = held();
  mountScreen([() => api.home()]);
  hooks(() => region.PageMark({ visit: kept.currentVisit() })).update();
  const heldAfterEffects = held();
  watchSettled(kept.currentVisit());
  await wait(400);
  result = { heldAtAttach, heldAfterEffects, log, liftAt: first('-data-settling'), renderedAt: first('rendered'), answerAt: first('answer /api/home') };
} else if (scenario === 'first-screen-cap') {
  delay.set('/api/home', 600);
  page.path = '/';
  region.regionRef(node as unknown as HTMLElement);
  const attachAt = at();
  mountScreen([() => api.home()]);
  hooks(() => region.PageMark({ visit: kept.currentVisit() })).update();
  await wait(800);
  result = { attachAt, log, liftAt: first('-data-settling'), answerAt: first('answer /api/home') };
} else if (scenario === 'inert-exits') {
  attachQuietly();
  const ways: Record<string, { heldInert: boolean; after: { held: boolean; inert: boolean } }> = {};
  // 1. lifted by the answer rendering
  delay.set('/api/home', 60);
  visit('/a', [() => api.home()]);
  let heldInert = held() && node.inert;
  await until(() => !held(), 1000);
  ways.answer = { heldInert, after: { held: held(), inert: node.inert } };
  // 2. lifted by the cap
  delay.set('/api/home', 900);
  visit('/b', [() => api.home()]);
  heldInert = held() && node.inert;
  await until(() => !held(), 1000);
  ways.cap = { heldInert, after: { held: held(), inert: node.inert } };
  // 3. replaced by a newer visit that reads nothing (released at once)
  delay.set('/api/home', 900);
  visit('/c', [() => api.home()]);
  heldInert = held() && node.inert;
  visit('/d', []);
  ways.replacedByReleased = { heldInert, after: { held: held(), inert: node.inert } };
  // 4. replaced by a newer held visit, then that one lifts by its answer
  delay.set('/api/home', 900);
  visit('/e', [() => api.home()]);
  heldInert = held() && node.inert;
  delay.set('/api/m/videos/feed', 50);
  visit('/f', [() => api.videoFeed()]);
  const heldInertNewer = held() && node.inert;
  await until(() => !held(), 1000);
  ways.replacedByHeld = { heldInert: heldInert && heldInertNewer, after: { held: held(), inert: node.inert } };
  // 5. the region detached while held (signed out, a screen with no shell)
  delay.set('/api/home', 900);
  visit('/g', [() => api.home()]);
  heldInert = held() && node.inert;
  region.regionRef(null);
  ways.detached = { heldInert, after: { held: held(), inert: node.inert } };
  await wait(1000);                                 // nothing left over fires after the detach
  result = { ways, inertAtEnd: node.inert, heldAtEnd: held() };
} else if (scenario === 'slow-render') {
  // Evidence only (not a pass bar): the reader counts a read settled when its answer arrives; when React's render of
  // that answer is held up past the region's 32 ms quiet fallback, the region lifts before the answer has rendered.
  attachQuietly();
  delay.set('/api/home', 60);
  const v = visit('/grocery', [() => api.home()], 80);
  watchSettled(v);
  await wait(400);
  result = { log, settledAt: firstStarting('kept settled'), deliveredAt: first('delivered'), liftAt: first('-data-settling'), renderedAt: first('rendered') };
} else if (scenario === 'warm-gap') {
  // fix4: a second visit paints from memory at once and cannot be operated until its fresh answer has rendered.
  await warmUp();
  delay.set('/api/m/grocery/state', 600);
  const { v, handed } = warmVisit('/grocery', [() => api.groceryState()], [() => api.groceryState()], {}, 10);
  const atCommit = { warm: kept.visitWarm(v), held: held(), inert: node.inert };
  await wait(50);
  const tapInGap = control.tap();
  const keyInGap = control.key();
  note('clock ticked');
  mutate();                                          // something on the page changes before the answer: not the answer
  const samples = await sample(800);
  const tapAfter = control.tap();
  const keyAfter = control.key();
  await wait(30);
  result = { handed, atCommit, samples, tapInGap, keyInGap, tapAfter, keyAfter, writes, log,
    commitAt: first('commit /grocery'), operableAt: first('operable'), answerAt: first('answer /api/m/grocery/state'),
    renderedAt: first('rendered'), settlingEver: count('+data-settling') };
} else if (scenario === 'warm-cap') {
  // fix4: the answer never comes in time: operable at EARLIER_AFTER_MS, as the line says it is an earlier copy.
  await warmUp();
  delay.set('/api/m/grocery/state', 3000);
  const lines: { at: number; why: string | null }[] = [];
  kept.onEarlierCopy((copy) => lines.push({ at: at(), why: copy?.why ?? null }));
  warmVisit('/grocery', [() => api.groceryState()], [() => api.groceryState()]);
  const inertAtCommit = node.inert;
  await wait(3300);
  result = { inertAtCommit, lines, log, commitAt: first('commit /grocery'), operableAt: first('operable'),
    answerAt: first('answer /api/m/grocery/state'), inertCount: count('inert'), inertAtEnd: node.inert };
} else if (scenario === 'warm-focus') {
  // fix4: a screen that focuses its field in its own commit (Typing) gets that focus back when the page becomes
  // operable; a person who moved focus elsewhere in the gap keeps theirs.
  await warmUp();
  delay.set('/api/m/grocery/state', 100);
  const once = (moveFocus: boolean) => {
    page.path = '/grocery';
    const v = kept.beginVisit('/grocery');
    kept.kept(() => api.groceryState());
    mountScreen([() => api.groceryState()]);
    field.focus();                                  // the screen's commit focuses its field
    hooks(() => region.PageMark({ visit: v })).update();
    region.afterCommit({ visit: v, direction: 'forward', scrollTo: 0, motion: true });
    const inGap = { inert: node.inert, focused: focus.active === field };
    if (moveFocus) focus.active = { name: 'sidebar link' };
    return inGap;
  };
  const restored = { inGap: once(false), after: { inert: true, focused: false } };
  await until(() => !node.inert, 1000);
  restored.after = { inert: node.inert, focused: focus.active === field };
  visit('/', []);
  focus.active = body;
  const moved = { inGap: once(true), after: { inert: true, focused: false } };
  await until(() => !node.inert, 1000);
  moved.after = { inert: node.inert, focused: focus.active === field };
  result = { restored, moved, log };
} else if (scenario === 'warm-cap-unshown') {
  // fix4: the copy's own re-read answers, but a never-kept read of the door (no copy, so no earlier-copy line) never
  // answers in time: the region's own cap still makes the page operable at EARLIER_AFTER_MS.
  await warmUp();
  delay.set('/api/m/grocery/state', 20);
  delay.set('/api/m/map/state', 3000);
  const lines: { at: number; why: string | null }[] = [];
  kept.onEarlierCopy((copy) => lines.push({ at: at(), why: copy?.why ?? null }));
  warmVisit('/grocery', [() => api.groceryState()], [() => api.groceryState(), () => api.mapState()]);
  await wait(2000);
  result = { lines, log, commitAt: first('commit /grocery'), operableAt: lastAt('operable'), inertAtEnd: node.inert };
} else if (scenario === 'warm-exits') {
  // fix4: every way out of the confirmation other than the answer leaves the page operable, with nothing left over.
  const ways: Record<string, { inertBefore: boolean; inertAfter: boolean; inertLater: boolean }> = {};
  await warmUp();
  delay.set('/api/m/grocery/state', 900);
  const way = async (name: string, act: () => void | Promise<void>) => {
    warmVisit('/grocery', [() => api.groceryState()], [() => api.groceryState()]);
    await wait(30);
    const inertBefore = node.inert;
    await act();
    const inertAfter = node.inert;
    const inertsBefore = count('inert');
    await wait(1700);                                // past the answer and past EARLIER_AFTER_MS
    ways[name] = { inertBefore, inertAfter, inertLater: count('inert') > inertsBefore || node.inert };
  };
  await way('replaced', () => { visit('/family', []); });
  await way('hidden', () => { setVisibility('hidden'); });
  setVisibility('visible');                          // the return to the tab, during the wait above
  await way('detached', () => { region.regionRef(null); });
  region.regionRef(node as unknown as HTMLElement);
  hooks(() => region.PageMark({ visit: kept.currentVisit() })).update();
  await wait(400);
  // a door that seeds but makes no read of its own: nothing to wait for, never inert
  warmVisit('/grocery', [() => api.groceryState()], []);
  const noRead = node.inert;
  await wait(50);
  result = { ways, noRead, inertAtEnd: node.inert, log };
} else if (scenario === 'warm-outcomes') {
  // fix4: the first answer is a failure, a refusal, or another person's: each ends the confirmation.
  const outcomes: Record<string, { inertBefore: boolean; operableAfterAnswerMs: number | null; earlier: string | null; retiredInert?: boolean }> = {};
  for (const [name, answerWith] of [
    ['failed', () => json({ message: 'down' }, 500, STAMP.a)],
    ['refused', () => json({ error: 'forbidden' }, 403, STAMP.a)],
    ['retired', () => json({ path: 'x' }, 200, STAMP.b)],
    ['failed, another read still out', () => json({ message: 'down' }, 500, STAMP.a)],
  ] as const) {
    freshDocument();
    openAs(STAMP.a);
    await warmUp();
    delay.set('/api/m/grocery/state', 200);
    delay.set('/api/home', 900);
    special.set('/api/m/grocery/state', answerWith);
    let earlier: string | null = null;
    const off = kept.onEarlierCopy((copy) => { if (copy) earlier = copy.why; });
    const two = name === 'failed, another read still out';
    // the second: the page says it is an earlier copy while /api/home is still out, which is when it is told
    warmVisit('/grocery', two ? [() => api.groceryState(), () => api.home()] : [() => api.groceryState()],
      two ? [() => api.groceryState(), () => api.home()] : [() => api.groceryState()]);
    let retiredInert: boolean | undefined;
    const offRetired = kept.onRetired(() => { retiredInert = node.inert; });   // told after the region's listener
    await wait(30);
    const inertBefore = node.inert;
    await wait(400);
    const answerAt = first('answer /api/m/grocery/state');
    const operableAt = first('operable');
    outcomes[name] = { inertBefore, operableAfterAnswerMs: answerAt !== null && operableAt !== null ? operableAt - answerAt : null, earlier,
      ...(name === 'retired' ? { retiredInert } : {}) };
    off();
    offRetired();
    special.clear();
  }
  result = { outcomes, log };
} else if (scenario === 'warm-reread') {
  // fix4: re-reads later in the visit (a poll, the refresh after a write) never make the page inert again.
  await warmUp();
  delay.set('/api/m/grocery/state', 80);
  warmVisit('/grocery', [() => api.groceryState()], [() => api.groceryState()]);
  await until(() => !node.inert, 1000);
  const inertsAfterFirst = count('inert');
  delay.set('/api/m/grocery/state', 300);
  mountScreen([() => api.groceryState()]);           // a poll
  control.tap();                                     // a write, whose answer drops the copy and refreshes
  const samples = await sample(900);
  result = { inertsAfterFirst, inertsAtEnd: count('inert'), samples, writes, sent, log };
} else if (scenario === 'partly-kept') {
  // fix4: one read had a copy and one did not: held (unpainted) to the 300 ms cap, then painted and still inert until
  // the answers render, because the page shows a remembered copy.
  await warmUp();
  delay.set('/api/m/grocery/state', 600);
  delay.set('/api/m/videos/feed', 600);                // never read before: no copy
  const { v, handed } = warmVisit('/grocery', [() => api.groceryState()], [() => api.groceryState(), () => api.videoFeed()]);
  const atCommit = { warm: kept.visitWarm(v), held: held(), inert: node.inert };
  const samples = await sample(900);
  result = { handed, atCommit, samples, log, commitAt: first('commit /grocery'), unheldAt: first('-data-settling'),
    operableAt: first('operable'), renderedAt: log.filter((e) => e.what === 'rendered').map((e) => e.at) };
} else if (scenario === 'warm-back' || scenario === 'warm-back-slow-render') {
  // fix4: a warm Back whose page is too short for its spot is held until its reads settle (as at 34b149de); when the
  // hold lifts the copy is on screen but the fresh answer is not, so the page stays inert until that renders.
  // 'warm-back-slow-render' is evidence only (not a pass bar), as 'slow-render' is for the hold: a render held up past
  // the 32 ms quiet fallback is not waited for.
  await warmUp();
  delay.set('/api/m/grocery/state', 200);
  page.scrollHeight = 1000;
  const renderMs = scenario === 'warm-back' ? 0 : 40;
  warmVisit('/grocery', [() => api.groceryState()], [() => api.groceryState()], { direction: 'back', scrollTo: 2400 }, renderMs);
  await wait(50);
  page.scrollHeight = 5000;
  for (const fn of [...observers.resize]) fn();      // an image sized: tall enough, but the reads are still out
  const samples = await sample(400);
  result = { samples, log, unheldAt: first('-data-settling'), operableAt: first('operable'), renderedAt: first('rendered'),
    answerAt: first('answer /api/m/grocery/state'), scrollY: page.scrollY };
} else {
  throw new Error(`unknown scenario ${scenario}`);
}

console.log(JSON.stringify({ ...result, sent }));
process.exit(0);
