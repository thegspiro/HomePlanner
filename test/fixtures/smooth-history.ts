// A browser-history emulator for the smooth pass's shell tests (CONTRACT.md §1.3, §2): one tab's session history
// with structured-cloned states and an asynchronous popstate, a location, a scrolling window and a document that
// takes listeners. It establishes the History API's ordering rules and nothing about layout or real input.

export type FakeEntry = { state: unknown; url: string };

export class FakeTab {
  readonly origin = 'http://127.0.0.1:7825';
  entries: FakeEntry[];
  at = 0;
  scrollY = 0;
  innerHeight = 800;
  /** The document's scrollable height; scrollTo clamps to it. */
  scrollHeight = 5000;
  scrollRestoration: 'auto' | 'manual' = 'auto';
  readonly bodyStyle = { position: '', top: '' };
  readonly windowListeners = new Map<string, Set<(event: any) => void>>();
  readonly documentListeners = new Map<string, Set<(event: any) => void>>();
  /** Every history write, in order, for "no trace" checks. */
  readonly writes: Array<{ kind: 'push' | 'replace'; state: unknown; url: string }> = [];
  popsDispatched = 0;

  constructor(start = '/') {
    this.entries = [{ state: null, url: start }];
  }

  get url(): URL {
    return new URL(this.entries[this.at]!.url, this.origin);
  }

  private resolve(url: string | URL | null | undefined): string {
    if (url === null || url === undefined) return this.entries[this.at]!.url;
    const next = new URL(String(url), this.url);
    return `${next.pathname}${next.search}${next.hash}`;
  }

  readonly history = {
    pushState: (state: unknown, _title: string, url?: string | URL | null) => {
      const resolved = this.resolve(url);
      this.entries.splice(this.at + 1);
      this.entries.push({ state: structuredClone(state), url: resolved });
      this.at += 1;
      this.writes.push({ kind: 'push', state: structuredClone(state), url: resolved });
    },
    replaceState: (state: unknown, _title: string, url?: string | URL | null) => {
      const resolved = this.resolve(url);
      this.entries[this.at] = { state: structuredClone(state), url: resolved };
      this.writes.push({ kind: 'replace', state: structuredClone(state), url: resolved });
    },
    go: (delta = 0) => {
      if (delta === 0) return;
      // The traversal is queued and its delta applied when it runs, from wherever the tab is by then (the HTML
      // session-history traversal queue); one past either end does nothing.
      setTimeout(() => {
        const to = this.at + delta;
        if (to < 0 || to >= this.entries.length) return;
        this.at = to;
        this.popsDispatched += 1;
        const event = { type: 'popstate', state: structuredClone(this.entries[this.at]!.state) };
        for (const listener of [...(this.windowListeners.get('popstate') ?? [])]) listener(event);
      }, 0);
    },
    back: () => this.history.go(-1),
    forward: () => this.history.go(1),
  };

  /** Reload: the same entries and position, every module's memory gone (the caller resets the modules). */
  reload(): void {
    this.scrollY = 0;
  }

  install(): () => void {
    const tab = this;
    const location = {
      get pathname() { return tab.url.pathname; },
      get search() { return tab.url.search; },
      get hash() { return tab.url.hash; },
      get href() { return tab.url.href; },
      get origin() { return tab.origin; },
      assign() { throw new Error('a document load in the history emulator'); },
    };
    const history = Object.defineProperties({}, {
      state: { get: () => structuredClone(tab.entries[tab.at]!.state) },
      length: { get: () => tab.entries.length },
      scrollRestoration: { get: () => tab.scrollRestoration, set: (v) => { tab.scrollRestoration = v; } },
      pushState: { value: tab.history.pushState },
      replaceState: { value: tab.history.replaceState },
      go: { value: tab.history.go },
      back: { value: tab.history.back },
      forward: { value: tab.history.forward },
    });
    const listen = (map: Map<string, Set<(event: any) => void>>) => ({
      addEventListener: (name: string, fn: (event: any) => void) => {
        if (!map.has(name)) map.set(name, new Set());
        map.get(name)!.add(fn);
      },
      removeEventListener: (name: string, fn: (event: any) => void) => { map.get(name)?.delete(fn); },
    });
    const body = { style: tab.bodyStyle };
    const fakeWindow = {
      location,
      history,
      get scrollY() { return tab.scrollY; },
      get innerHeight() { return tab.innerHeight; },
      scrollTo: (_x: number, y: number) => {
        tab.scrollY = Math.max(0, Math.min(y, tab.scrollHeight - tab.innerHeight));
      },
      getComputedStyle: (element: { style: { position: string; top: string } }) => ({
        position: element.style.position || 'static',
        top: element.style.top || 'auto',
      }),
      ...listen(tab.windowListeners),
    };
    const fakeDocument = {
      body,
      documentElement: { get scrollHeight() { return tab.scrollHeight; } },
      ...listen(tab.documentListeners),
    };
    const saved = { window: (globalThis as any).window, document: (globalThis as any).document };
    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = fakeDocument;
    return () => {
      (globalThis as any).window = saved.window;
      (globalThis as any).document = saved.document;
    };
  }

  /** The browser's own Back or Forward (the phone's edge swipe): history.go plus the popstate, awaited. */
  async travel(delta: number): Promise<void> {
    this.history.go(delta);
    await settle();
  }
}

/** Lets every queued popstate (and any pop it starts) run. */
export async function settle(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setTimeout(resolve, 1));
}

/** The hand-rolled hook dispatcher the repo's harnesses use (test/fixtures/prayer-session-harness.ts): useState,
 *  useRef and useEffect only, effects run on flush(). */
export function hooks<T>(component: () => T) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = [];
  const effects: Array<() => void> = [];
  const cleanups = new Map<number, () => void>();
  let cursor = 0;
  let renders = 0;
  const dispatcher = {
    useState(initial: unknown) {
      const at = cursor++;
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [slots[at], (value: any) => { slots[at] = typeof value === 'function' ? value(slots[at]) : value; }];
    },
    useRef(initial: unknown) { const at = cursor++; if (!(at in slots)) slots[at] = { current: initial }; return slots[at]; },
    useEffect(effect: () => void | (() => void), deps?: unknown[]) {
      const at = cursor++;
      const previous = slots[at];
      if (!previous || !deps || deps.some((value, index) => value !== previous[index])) {
        slots[at] = deps ?? [];
        effects.push(() => {
          cleanups.get(at)?.();
          cleanups.delete(at);
          const cleanup = effect();
          if (cleanup) cleanups.set(at, cleanup);
        });
      }
    },
  };
  let output: T;
  return {
    render() {
      cursor = 0;
      renders += 1;
      const previous = internals.H;
      internals.H = dispatcher;
      try { output = component(); } finally { internals.H = previous; }
      return output;
    },
    flush() { for (const effect of effects.splice(0)) effect(); },
    /** Render, then run the effects that render scheduled. */
    update() { this.render(); this.flush(); return output; },
    unmount() { for (const cleanup of [...cleanups.values()].reverse()) cleanup(); cleanups.clear(); },
    get renders() { return renders; },
  };
}
