// The shell's one history model (smooth pass; CONTRACT.md §1.3, §1.8, §2, §8). Lane S.
// Runs navigation.ts in a history emulator (test/fixtures/smooth-history.ts): stamped entries, scroll memory, opened
// levels, the upload hold, the plain-link rule, the re-stamp after the pinned wipes, and ruling 6.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { identify, keptStats, resetKeptForTests } from '../client/src/kept.ts';
import {
  FORGET_SCROLL,
  back,
  initialOpened,
  install,
  interceptedHref,
  ownReturn,
  pageOffset,
  popped,
  push,
  replaceAddress,
  resetNavigationForTests,
  restamp,
  showingAlready,
  undoPop,
  useOpened,
  type EntryState,
  type OpenedKind,
} from '../client/src/navigation.ts';
import { resetPageRegionForTests } from '../client/src/page-region.tsx';
import { FakeTab, hooks, settle } from './fixtures/smooth-history.ts';

const ROOT = join(import.meta.dir, '..');
const STAMP_KEYS = ['burrow', 'entry', 'index', 'opened'];

let tab: FakeTab;
let restore: () => void;
let renders: string[];
let held: boolean;
let heldPops: number;
let heldTarget: string;
let uninstall: () => void;
let gone: string[];

function render() { renders.push(tab.url.pathname); }
/** App's popstate listener, as App.tsx wires it: the shell's own return first, then the upload hold, then navigation. */
function onPop(event: PopStateEvent) {
  if (ownReturn()) return;
  if (held) {
    heldPops += 1;
    heldTarget = `${tab.url.pathname}${tab.url.search}${tab.url.hash}`;   // App captures pathname + search + hash
    undoPop();
    return;
  }
  popped(event, render);
}
/** Throw away the tab beforeEach made and start one whose first entry is `path` (a tab opened straight onto a door). */
function startAt(path: string) {
  uninstall();
  restore();
  tab = new FakeTab(path);
  restore = tab.install();
  resetNavigationForTests();
  (globalThis as any).window.addEventListener('popstate', onPop);
  uninstall = install({ go });
}
/** A reload: the same entries and position, every module's memory gone. */
async function reload() {
  uninstall();
  resetNavigationForTests();
  tab.reload();
  uninstall = install({ go });
  await settle();
}
function go(next: string) {
  gone.push(next);
  if (showingAlready(next)) return;
  push(next, render);
}
function state(): EntryState { return tab.history && (globalThis as any).window.history.state; }
/** The whole history: every entry's state and address, and the position. */
function snapshot() { return { entries: tab.entries.map((entry) => structuredClone(entry)), at: tab.at }; }
function waitMs(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
/** Long enough for a way back from an upload hold whose first step asks past the end of the history (it waits
 *  200 ms) and its next step, and for a skip's 200 ms wait. */
const RETURN_SETTLE_MS = 450;

beforeEach(() => {
  tab = new FakeTab('/');
  restore = tab.install();
  resetKeptForTests();
  resetNavigationForTests();
  resetPageRegionForTests();
  identify({ person: 'person-a', viewedAs: null, role: 'member' });
  renders = [];
  held = false;
  heldPops = 0;
  heldTarget = '';
  gone = [];
  (globalThis as any).window.addEventListener('popstate', onPop);
  uninstall = install({ go });
});

afterEach(() => {
  uninstall();
  resetNavigationForTests();
  restore();
});

describe('stamps and scroll memory', () => {
  test('install stamps the first entry, sets manual restoration and pushes stamp every door', () => {
    expect(tab.scrollRestoration).toBe('manual');
    const first = state();
    expect(first.burrow).toBe(1);
    expect(first.index).toBe(0);
    expect(first.entry).toMatch(/^[0-9a-f]{24}$/);
    go('/owlery');
    expect(tab.entries).toHaveLength(2);
    expect(state().index).toBe(1);
    expect(state().entry).not.toBe(first.entry);
    expect(renders).toEqual(['/owlery']);
    expect(typeof (globalThis as any).window.__burrowKept?.stats).toBe('function');
    expect((globalThis as any).window.__burrowKept.stats).toBe(keptStats);   // the store's own reader, closed or open
  });

  test('a tap lands at the top; Back and Forward land on each entry\'s own spot', async () => {
    go('/owlery');
    tab.scrollY = 900;
    go('/tasks');
    expect(tab.scrollY).toBe(0);                 // ISC-42: a door opened by a tap starts at the top
    tab.scrollY = 300;
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/owlery');
    expect(tab.scrollY).toBe(900);               // ISC-41: Back restores the spot
    await tab.travel(1);
    expect(tab.url.pathname).toBe('/tasks');
    expect(tab.scrollY).toBe(300);
    expect(renders).toEqual(['/owlery', '/tasks', '/owlery', '/tasks']);
  });

  test('two visits to one door in the same history keep two different spots (ISC-95)', async () => {
    go('/owlery'); tab.scrollY = 400;
    go('/tasks');
    go('/owlery'); tab.scrollY = 1200;
    go('/grocery');
    await tab.travel(-1);
    expect(tab.scrollY).toBe(1200);
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/tasks');
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/owlery');
    expect(tab.scrollY).toBe(400);
  });

  test('a door left through the More sheet remembers the locked body offset (ISC-90)', async () => {
    go('/owlery');
    tab.scrollY = 0;                              // lockBodyScroll: the window reads 0 while the sheet is open
    tab.bodyStyle.position = 'fixed';
    tab.bodyStyle.top = '-640px';
    expect(pageOffset()).toBe(640);
    go('/grocery');
    tab.bodyStyle.position = '';
    tab.bodyStyle.top = '';
    expect(tab.scrollY).toBe(0);
    await tab.travel(-1);
    expect(tab.scrollY).toBe(640);
  });

  test('FORGET_SCROLL is empty: /prayer and /prayer/today restore their spot on Back like every door (ISC-41)', async () => {
    expect([...FORGET_SCROLL]).toEqual([]);
    go('/prayer'); tab.scrollY = 700;
    go('/owlery');
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/prayer');
    expect(tab.scrollY).toBe(700);
    go('/prayer/today'); tab.scrollY = 420;
    go('/owlery');
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/prayer/today');
    expect(tab.scrollY).toBe(420);
  });

  test('what navigation hands the region: direction, scroll target and motion per kind of move (§9.2, §9.3)', () => {
    // page-region is replaced in a child process so every afterCommit call is recorded as it was made.
    const probe = Bun.spawnSync(['bun', '--eval', `
      import { mock } from 'bun:test';
      const moves = [];
      mock.module('./client/src/page-region.tsx', () => ({ afterCommit: (move) => { moves.push(move); window.scrollTo(0, move.scrollTo); } }));
      const { FakeTab, settle } = await import('./test/fixtures/smooth-history.ts');
      const tab = new FakeTab('/');
      tab.install();
      const nav = await import('./client/src/navigation.ts');
      const go = (next) => { if (!nav.showingAlready(next)) nav.push(next, () => {}); };
      window.addEventListener('popstate', (event) => nav.popped(event, () => {}));
      nav.install({ go });
      go('/owlery'); tab.scrollY = 600;
      go('/tasks');
      go('/remembrall');
      go('/');
      go('/grocery');
      await tab.travel(-1);                         // the browser's own Back (the phone's edge swipe)
      await tab.travel(1);
      go('/tasks/family');
      go('/tasks/keeper?user=a');
      nav.back('/tasks/family', go);                // the app's own back control
      await settle();
      console.log(JSON.stringify(moves));
    `], { cwd: ROOT, timeout: 10000 });
    expect(probe.exitCode, probe.stderr.toString()).toBe(0);
    const moves = JSON.parse(probe.stdout.toString()) as Array<{ visit: number; direction: string; scrollTo: number; motion: boolean }>;
    expect(moves.map((m) => [m.direction, m.scrollTo, m.motion])).toEqual([
      ['forward', 0, true],    // / → /owlery: later in the bar
      ['back', 0, true],       // /owlery → /tasks: earlier in the bar
      ['back', 0, true],       // /tasks → /remembrall
      ['back', 0, true],       // /remembrall → /
      ['forward', 0, true],    // / → /grocery: not a bar door
      ['back', 0, false],      // a Back the app did not start plays no motion (ISC-49)
      ['forward', 0, false],
      ['forward', 0, true],
      ['forward', 0, true],
      ['back', 0, true],       // back(): the app started it
    ]);
    const visits = moves.map((m) => m.visit);
    expect(new Set(visits).size).toBe(visits.length);
  });
});

describe('ruling 6: the door already showing', () => {
  test('a tap on the address showing scrolls to the top, keeps the screen and adds no entry', () => {
    go('/owlery');
    tab.scrollY = 1500;
    const before = tab.entries.length;
    go('/owlery');
    expect(tab.entries.length).toBe(before);
    expect(renders).toEqual(['/owlery']);
    expect(tab.scrollY).toBe(0);
  });

  test('a different query or hash is a real visit', () => {
    go('/admin#bread');
    go('/admin#tasks');
    go('/tasks/keeper?user=a');
    go('/tasks/keeper?user=b');
    expect(renders).toEqual(['/admin', '/admin', '/tasks/keeper', '/tasks/keeper']);
    expect(tab.entries).toHaveLength(5);
  });

  test('App routes go() through it and keeps the pinned go text', () => {
    const app = readFileSync(join(ROOT, 'client/src/App.tsx'), 'utf8');
    const body = app.slice(app.indexOf('  function go(next: string) {'), app.indexOf('  function loadSession() {'));
    expect(body.indexOf('if (showingAlready(next)) return;')).toBeGreaterThan(0);
    expect(body).toContain('push(next, () => { setPath(window.location.pathname); setScreenGen((n) => n + 1); });');
  });
});

describe('plain links', () => {
  const here = { origin: 'http://127.0.0.1:7825', pathname: '/videos', search: '' };
  const click = (href: string, extra: Partial<Parameters<typeof interceptedHref>[0]> = {}) =>
    interceptedHref({ button: 0, defaultPrevented: false, modified: false, href, target: '', download: false, ...extra }, here);

  test('same-origin in-app links become go() addresses, path + search + hash, never absolute', () => {
    const corpus = [
      ['http://127.0.0.1:7825/videos/shelf', '/videos/shelf'],
      ['/videos/person/someone?x=1', '/videos/person/someone?x=1'],
      ['/remembrall/cards#deck', '/remembrall/cards#deck'],
      ['/videos?start=abc', '/videos?start=abc'],
      ['/videos', '/videos'],
    ] as const;
    expect(corpus.length).toBeGreaterThan(0);
    for (const [href, address] of corpus) expect(click(href), href).toBe(address);
  });

  test('handled, modified, downloaded, targeted, foreign, api, asset, arcade and same-page hash links are left alone', () => {
    expect(click('/videos/shelf', { defaultPrevented: true })).toBeNull();
    expect(click('/videos/shelf', { modified: true })).toBeNull();
    expect(click('/videos/shelf', { button: 1 })).toBeNull();
    expect(click('/videos/shelf', { download: true })).toBeNull();
    expect(click('/videos/shelf', { target: '_blank' })).toBeNull();
    expect(click('/videos/shelf', { target: '_self' })).toBe('/videos/shelf');
    expect(click('https://example.org/videos')).toBeNull();
    expect(click('http://127.0.0.1:7826/videos')).toBeNull();
    expect(click('/api/m/scriptorium/anki/open?page=decks')).toBeNull();
    expect(click('/assets/index.js')).toBeNull();
    expect(click('/arcade')).toBeNull();
    expect(click('/arcade/house')).toBeNull();
    expect(click('/arcadeish')).toBe('/arcadeish');
    expect(click('#top')).toBeNull();
    expect(click('/videos#top')).toBeNull();
    expect(click('mailto:someone@example.org')).toBeNull();
  });

  test('the wall board and its pages are left to the browser: a full navigation, never an in-app visit (A3, merge)', () => {
    // An open document whose visit moves onto a wall page retires and shows the neutral screen before the board
    // loads; a document load from the link itself never opens a document, so the board loads straight away.
    for (const href of ['/panel', '/panel/', '/panel/tasks', 'http://127.0.0.1:7825/panel/tasks?x=1', '/panel#top']) {
      expect(click(href), href).toBeNull();
    }
    expect(click('/panelish')).toBe('/panelish');
    expect(click('/family/panel')).toBe('/family/panel');
  });

  test('the document listener is BUBBLE phase, skips handled clicks and pushes exactly once', () => {
    const listeners = tab.documentListeners.get('click');
    expect(listeners?.size).toBe(1);
    const listener = [...listeners!][0]!;
    const anchor = {
      href: 'http://127.0.0.1:7825/videos/shelf', target: '', hasAttribute: () => false,
      closest(selector: string) { return selector === 'a[href]' ? anchor : null; },
    };
    let prevented = 0;
    const event = (handled: boolean) => ({
      button: 0, defaultPrevented: handled, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false,
      target: anchor, preventDefault: () => { prevented += 1; },
    });
    listener(event(true));                        // a nav anchor's own onClick already went
    expect(gone).toEqual([]);
    listener(event(false));                       // a plain link
    expect(gone).toEqual(['/videos/shelf']);
    expect(prevented).toBe(1);
    expect(tab.entries).toHaveLength(2);
    const source = readFileSync(join(ROOT, 'client/src/navigation.ts'), 'utf8');
    expect(source).toContain("document.addEventListener('click', onClick);");
    expect(source).not.toMatch(/addEventListener\('click',[^)]*(true|capture)/);
  });
});

describe('upload hold', () => {
  const urls = () => tab.entries.map((entry) => entry.url);

  test('a held Back restores a stamped entry with no render; cancel leaves the history exactly as it was', async () => {
    go('/videos');
    go('/owlery');
    await tab.travel(-1);                        // the Feed showing, the Owlery ahead
    tab.scrollY = 250;
    const left = state();
    renders = [];
    held = true;
    await tab.travel(-1);
    expect(heldPops).toBe(1);                    // one ask: the shell's own way back is not asked about again
    expect(renders).toEqual([]);                 // no render for the held pop
    expect(tab.url.pathname).toBe('/videos');    // the left entry is back: the same entry, not a copy
    expect(state()).toEqual(left);
    expect(urls()).toEqual(['/', '/videos', '/owlery']);   // nothing pushed, nothing ahead cut off
    expect(tab.at).toBe(1);
    expect(tab.scrollY).toBe(250);
    // Cancel: nothing else happens. A later Forward still reaches the Owlery, a later Back still reaches Today.
    held = false;
    await tab.travel(1);
    expect(tab.url.pathname).toBe('/owlery');
    await tab.travel(-1);
    expect(tab.scrollY).toBe(250);
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/owlery', '/videos', '/']);
  });

  test('proceeding after the prompt is one stamped push and one remount', async () => {
    go('/videos');
    held = true;
    await tab.travel(-1);                        // held: the left entry is put back
    held = false;
    const rendersBefore = renders.length;
    push('/', render);                           // App's follow(): the person chose to leave
    expect(renders.length).toBe(rendersBefore + 1);
    expect(renders.at(-1)).toBe('/');
    expect(urls()).toEqual(['/', '/videos', '/']);
    expect(tab.entries.every((entry) => (entry.state as EntryState).burrow === 1)).toBe(true);
    expect(state().index).toBe(2);
  });

  test('the same for Forward', async () => {
    go('/videos');
    go('/owlery');
    await tab.travel(-1);
    const left = state();
    renders = [];
    held = true;
    await tab.travel(1);
    expect(heldPops).toBe(1);
    expect(renders).toEqual([]);
    expect(tab.url.pathname).toBe('/videos');
    expect(state()).toEqual(left);               // the entry it left, not a new one after the Owlery
    expect(urls()).toEqual(['/', '/videos', '/owlery']);
    expect(tab.at).toBe(1);
    held = false;
    await tab.travel(-1);                        // cancel: the next Back goes where it went before the hold
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
  });

  test('a leave chosen before the way back has landed waits for it: still one stamped push and one remount', async () => {
    go('/videos');
    held = true;
    tab.history.go(-1);                          // the Back
    await new Promise((resolve) => setTimeout(resolve, 0));   // its pop ran and asked; the way back is still queued
    held = false;
    const rendersBefore = renders.length;
    push('/', render);                           // "Stop and leave" at once
    await settle();
    expect(renders.length).toBe(rendersBefore + 1);
    expect(renders.at(-1)).toBe('/');
    expect(urls()).toEqual(['/', '/videos', '/']);
    expect(tab.at).toBe(2);
    expect(state().index).toBe(2);
  });

  test('a held pop onto an entry with no stamp is undone by traversal: the history is exactly as it was; its spot survives', async () => {
    tab.entries.unshift({ state: null, url: '/from-before' });
    tab.at += 1;
    go('/videos');
    tab.scrollY = 320;
    const before = snapshot();
    const writes = tab.writes.length;
    renders = [];
    held = true;
    await tab.travel(-2);
    await waitMs(RETURN_SETTLE_MS);
    expect(heldPops).toBe(1);
    expect(renders).toEqual([]);
    expect(tab.url.pathname).toBe('/videos');
    expect(state().burrow).toBe(1);
    expect(snapshot()).toEqual(before);          // the same entries, states and position: nothing pushed or replaced
    expect(tab.writes.length).toBe(writes);
    held = false;                                // cancel, then leave by a door and come Back
    go('/owlery');
    expect(tab.scrollY).toBe(0);
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/videos');
    expect(tab.scrollY).toBe(320);
  });

  /** The audit's walk (Sol's second read, R2): Today, Videos, Prayer with GC picked, Back to Videos, an upload sending,
   *  Forward, "Keep sending". `pick` is how the Prayer entry's address is changed. */
  async function heldForwardOntoPrayer(pick: () => void) {
    go('/videos');
    go('/prayer');
    pick();
    await tab.travel(-1);                        // Back to Videos
    expect(tab.url.pathname).toBe('/videos');
    const before = snapshot();
    const writes = tab.writes.length;
    renders = [];
    held = true;
    await tab.travel(1);                         // Forward while the film is sending
    await waitMs(RETURN_SETTLE_MS);
    expect(heldPops).toBe(1);
    expect(renders).toEqual([]);
    held = false;                                // "Keep sending"
    expect(snapshot()).toEqual(before);          // the whole history, exactly as it was
    expect(tab.writes.length).toBe(writes);      // nothing pushed, nothing replaced
    expect(urls()).toEqual(['/', '/videos', '/prayer?view=gc']);
    expect(tab.at).toBe(1);
    await tab.travel(-1);                        // the next Back lands on Today
    expect(`${tab.url.pathname}${tab.url.search}`).toBe('/');
    await tab.travel(1);
    await tab.travel(1);                         // and the next Forwards on Videos, then Prayer with GC
    expect(`${tab.url.pathname}${tab.url.search}`).toBe('/prayer?view=gc');
    expect(renders).toEqual(['/', '/videos', '/prayer']);
  }

  test('the audit\'s walk with Prayer\'s GC pick through the shell: Keep sending leaves the history exactly as it was', async () => {
    await heldForwardOntoPrayer(() => {
      replaceAddress('/prayer?view=gc');         // Prayer's choose('gc') (Prayer.tsx), through the shell
      expect(state().burrow).toBe(1);            // the entry keeps its stamp
    });
  });

  test('the same walk when something outside the shell wiped the Prayer entry\'s stamp: still a traversal, never a push', async () => {
    await heldForwardOntoPrayer(() => {
      (globalThis as any).window.history.replaceState(null, '', '/prayer?view=gc');   // what Prayer.tsx:889 used to write
    });
  });

  test('a held Forward onto the browser\'s own fragment entry steps back onto the entry it left', async () => {
    go('/videos');
    (globalThis as any).window.history.pushState(null, '', '/videos#later');   // the browser's fragment entry
    await tab.travel(-1);                        // the shell never heard of it: Back lands on the page showing
    const before = snapshot();
    held = true;
    await tab.travel(1);
    await waitMs(RETURN_SETTLE_MS);
    held = false;
    expect(heldPops).toBe(1);
    expect(snapshot()).toEqual(before);
    expect(`${tab.url.pathname}${tab.url.hash}`).toBe('/videos');
  });

  test('a leave chosen while the way back is still looking waits for it, then leaves from the entry it kept', async () => {
    go('/videos');
    go('/prayer');
    (globalThis as any).window.history.replaceState(null, '', '/prayer?view=gc');
    await tab.travel(-1);
    held = true;
    await tab.travel(1);                         // the way back's first step asks past the end: it waits
    held = false;
    push('/', render);                           // "Stop and leave" before the way back has found Videos
    expect(urls()).toEqual(['/', '/videos', '/prayer?view=gc']);   // nothing yet
    await waitMs(RETURN_SETTLE_MS);
    expect(urls()).toEqual(['/', '/videos', '/']);                 // one push, from Videos
    expect(tab.at).toBe(2);
    expect(state().index).toBe(2);
  });

  test('a jump of several steps onto entries the shell never stamped: when the way back cannot find the entry, a replace, never a push', async () => {
    go('/videos');
    for (const url of ['/x', '/y', '/z']) (globalThis as any).window.history.pushState(null, '', url);   // never stamped
    await tab.travel(-3);                        // back onto the page showing (the shell never heard of the three)
    const pushes = tab.writes.filter((write) => write.kind === 'push').length;
    renders = [];
    held = true;
    await tab.travel(3);                         // a held jump to the last of them
    await waitMs(RETURN_SETTLE_MS);
    held = false;
    expect(heldPops).toBe(1);
    expect(renders).toEqual([]);
    expect(urls()).toEqual(['/', '/videos', '/x', '/videos', '/z']);   // the entry it ended on names the page showing
    expect(tab.at).toBe(3);
    expect(state().burrow).toBe(1);
    expect(tab.writes.filter((write) => write.kind === 'push').length).toBe(pushes);
    const left = tab.entries[1]!.state as EntryState;
    expect(state().entry).not.toBe(left.entry);  // never two entries with one token
  });

  test('no client file but navigation.ts and App.tsx writes history', () => {
    const files = [...new Bun.Glob('client/src/**/*.{ts,tsx}').scanSync({ cwd: ROOT })];
    expect(files.length).toBeGreaterThan(50);    // the sweep found the client
    const writers = files.filter((file) => /history\.(pushState|replaceState)\s*\(/.test(readFileSync(join(ROOT, file), 'utf8')));
    expect(writers.sort()).toEqual(['client/src/App.tsx', 'client/src/navigation.ts']);
  });

  test('App lets its own way back through and delegates popstate to popped', () => {
    const app = readFileSync(join(ROOT, 'client/src/App.tsx'), 'utf8');
    expect(app).toContain('popped(event, () => { setPath(routedPath()); setScreenGen((n) => n + 1); });');
    const onPop = app.slice(app.indexOf('const onPop = (event: PopStateEvent) => {'), app.indexOf("window.addEventListener('popstate', onPop);"));
    expect(onPop.indexOf('if (ownReturn()) return;')).toBeGreaterThan(0);
    expect(onPop.indexOf('if (ownReturn()) return;')).toBeLessThan(onPop.indexOf('popped('));
  });

  test('a leave confirmed toward a hash-selected Keeper area lands on that area', async () => {
    go('/admin#bread');
    go('/videos');
    held = true;
    await tab.travel(-1);
    held = false;
    expect(heldTarget).toBe('/admin#bread');         // what the onPop captured when the held Back landed there
    push(heldTarget, render);                    // follow()
    expect(`${tab.url.pathname}${tab.url.hash}`).toBe('/admin#bread');
  });
});

describe('restamp', () => {
  const REDIRECTS = ['/admin', '/illuminator', '/calendar/keeper'];

  test('after each of the redirects and HomeDoor\'s land, the entry keeps its token and index', () => {
    for (const door of [...REDIRECTS, '/a-door-nobody-may-open']) {
      push(door, () => {
        (globalThis as any).window.history.replaceState({}, '', '/');   // the pinned wipe
        restamp();
      });
      const after = state();
      const pushed = tab.writes.filter((write) => write.kind === 'push').at(-1)!.state as EntryState;
      expect(after, door).toEqual({ burrow: 1, entry: pushed.entry, index: pushed.index });
      expect(tab.url.pathname, door).toBe('/');
    }
  });

  test('App.tsx: restamp() follows each pinned replaceState and HomeDoor\'s land; no pushState left in App', () => {
    const app = readFileSync(join(ROOT, 'client/src/App.tsx'), 'utf8');
    const wipes = [...app.matchAll(/window\.history\.replaceState\(\{\}, '', '\/'\);\n(\s*)(\S[^\n]*)/g)];
    expect(wipes.length).toBe(3);
    for (const wipe of wipes) expect(wipe[2]).toBe('restamp();');
    expect(app).toContain("if (path !== '/') landRef.current();\n    restamp();");
    expect(app).toContain("<HomeDoor path={path} land={() => { window.history.replaceState({}, '', '/'); setPath('/'); }}>");
    expect(app).not.toContain('pushState');
    for (const door of REDIRECTS) expect(app).toContain(`if (path !== '${door}' || !me ||`);
  });

  test('a restamp after a wipe that changed the URL drops that entry\'s opened memory', () => {
    go('/owlery');
    const levels = mountOpened('owlery:letter');
    levels.open('letter-1');
    (globalThis as any).window.history.replaceState({}, '', '/');
    restamp();
    expect(state().opened).toBeUndefined();
    expect(initialOpened('owlery:letter')).toBeNull();
    levels.ui.unmount();
  });
});

/** One screen with one opened thing, as a lane-O screen wires it: the state, then useOpened. */
function mountOpened(kind: OpenedKind, initial: string | null = null) {
  let setter: (value: string | null) => void = () => undefined;
  const ui = hooks(() => {
    const React = require('react');
    const [value, setValue] = React.useState(() => initialOpened<string>(kind) ?? initial);
    setter = setValue;
    useOpened(kind, value, setValue);
    return value as string | null;
  });
  ui.update();
  return {
    ui,
    get value() { return ui.render(); },
    open(value: string) { setter(value); ui.update(); },
    close() { setter(null); ui.update(); },
    /** Render, let `commit` change the page the way React's commit would, then run the effects. */
    openThen(value: string, commit: () => void) { setter(value); ui.render(); commit(); ui.flush(); },
    closeThen(commit: () => void) { setter(null); ui.render(); commit(); ui.flush(); },
  };
}

describe('opened things', () => {
  test('opening pushes a marker with no id and no URL change; Back closes it at the spot it was opened from', async () => {
    go('/owlery');
    tab.scrollY = 1100;
    const letter = mountOpened('owlery:letter');
    const pushesBefore = tab.writes.filter((w) => w.kind === 'push').length;
    letter.open('a-private-letter-id-123');
    expect(tab.writes.filter((w) => w.kind === 'push').length).toBe(pushesBefore + 1);
    expect(tab.url.pathname + tab.url.search).toBe('/owlery');
    expect(state().opened).toEqual(['owlery:letter']);
    tab.scrollY = 0;                               // the letter shows at the top
    await tab.travel(-1);
    letter.ui.update();
    expect(letter.value).toBeNull();
    expect(tab.scrollY).toBe(1100);                // ISC-45
    expect(renders).toEqual(['/owlery']);          // no new visit for a level
    letter.ui.unmount();
  });

  test('the app\'s own back control leaves the same history as Back, and nothing reopens (ISC-46)', async () => {
    go('/owlery');
    tab.scrollY = 500;
    const letter = mountOpened('owlery:letter');
    letter.open('letter-7');
    tab.scrollY = 0;
    letter.close();                                // the screen's own ← control
    await settle();
    letter.ui.update();
    expect(letter.value).toBeNull();
    expect(tab.scrollY).toBe(500);
    expect(state().opened).toBeUndefined();
    expect(tab.url.pathname).toBe('/owlery');
    await tab.travel(-1);                          // the next Back leaves the door
    expect(tab.url.pathname).toBe('/');
    letter.ui.update();
    expect(letter.value).toBeNull();
    letter.ui.unmount();
  });

  test('the list\'s spot is read before a shorter opened view replaces it and clamps the page (ISC-43, ISC-45)', async () => {
    go('/owlery');
    tab.scrollY = 1100;
    const letter = mountOpened('owlery:letter');
    letter.openThen('letter-1', () => {
      tab.scrollHeight = 900;                      // the letter is short: the browser clamps the offset
      tab.scrollY = Math.min(tab.scrollY, tab.scrollHeight - tab.innerHeight);
    });
    expect(tab.scrollY).toBe(100);
    tab.scrollHeight = 5000;                       // the list is tall again once it shows
    await tab.travel(-1);
    letter.ui.update();
    expect(letter.value).toBeNull();
    expect(tab.scrollY).toBe(1100);
    letter.ui.unmount();
  });

  test('closing by the screen\'s own control keeps the opened view\'s own spot for Forward (ISC-95)', async () => {
    go('/owlery');
    tab.scrollY = 500;
    const letter = mountOpened('owlery:letter');
    letter.open('letter-2');
    tab.scrollY = 200;                             // read a way down the letter
    letter.closeThen(() => undefined);             // the list shows; the offset is still the letter's
    await settle();
    letter.ui.update();
    expect(letter.value).toBeNull();
    expect(tab.scrollY).toBe(500);
    await tab.travel(1);
    letter.ui.update();
    expect(letter.value).toBe('letter-2');
    expect(tab.scrollY).toBe(200);
    letter.ui.unmount();
  });

  test('Forward reopens a closed level from memory', async () => {
    go('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open('letter-9');
    await tab.travel(-1);
    letter.ui.update();
    expect(letter.value).toBeNull();
    await tab.travel(1);
    letter.ui.update();
    expect(letter.value).toBe('letter-9');
    letter.ui.unmount();
  });

  test('nested levels close one per Back and reopen one per Forward (ISC-95)', async () => {
    go('/margins');
    tab.scrollY = 300;
    const book = mountOpened('margins:book');
    const chapter = mountOpened('margins:chapter');
    book.open('john');
    tab.scrollY = 800;
    chapter.open('john-3');
    expect(state().opened).toEqual(['margins:book', 'margins:chapter']);
    await tab.travel(-1);
    book.ui.update(); chapter.ui.update();
    expect([book.value, chapter.value]).toEqual(['john', null]);
    expect(tab.scrollY).toBe(800);
    await tab.travel(-1);
    book.ui.update(); chapter.ui.update();
    expect([book.value, chapter.value]).toEqual([null, null]);
    expect(tab.scrollY).toBe(300);
    await tab.travel(1);
    book.ui.update(); chapter.ui.update();
    expect([book.value, chapter.value]).toEqual(['john', null]);
    await tab.travel(1);
    book.ui.update(); chapter.ui.update();
    expect([book.value, chapter.value]).toEqual(['john', 'john-3']);
    book.ui.unmount(); chapter.ui.unmount();
  });

  test('a Back from another door reopens the level in the screen\'s first render', async () => {
    go('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open('letter-3');
    letter.ui.unmount();
    go('/tasks');
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/owlery');
    expect(initialOpened<string>('owlery:letter')).toBe('letter-3');
    const again = mountOpened('owlery:letter');
    expect(again.value).toBe('letter-3');
    const pushes = tab.writes.filter((w) => w.kind === 'push').length;
    again.ui.update();
    expect(tab.writes.filter((w) => w.kind === 'push').length).toBe(pushes);   // restored, not reopened
    again.ui.unmount();
  });

  test('another person never reopens what the first person opened', async () => {
    go('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open('letter-of-a');
    letter.ui.unmount();
    go('/tasks');
    identify({ person: 'person-b', viewedAs: null, role: 'member' });
    await tab.travel(-1);
    expect(initialOpened('owlery:letter')).toBeNull();
  });
});

describe('no trace', () => {
  test('every state written is exactly an EntryState and holds no value passed to useOpened (ISC-89)', async () => {
    const secrets = ['private-letter-4f1d9a', 'immich-person-77', 'spotify:album:xyz'];
    go('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open(secrets[0]!);
    const person = mountOpened('pensieve:person');
    person.open(secrets[1]!);
    const album = mountOpened('music:collection');
    album.open(secrets[2]!);
    await tab.travel(-1);
    await tab.travel(1);
    expect(tab.writes.length).toBeGreaterThan(3);
    for (const write of tab.writes) {
      const written = write.state as Record<string, unknown>;
      expect(Object.keys(written).every((key) => STAMP_KEYS.includes(key)), JSON.stringify(written)).toBe(true);
      expect(written.burrow).toBe(1);
      const text = JSON.stringify(written) + write.url;
      for (const secret of secrets) expect(text).not.toContain(secret);
      for (const kind of (written.opened as string[] | undefined) ?? []) expect(kind).toMatch(/^[a-z-]+:[a-z-]+$/);
    }
    expect(new Set(tab.writes.filter((w) => w.kind === 'push').map((w) => w.url))).toEqual(new Set(['/owlery']));
    letter.ui.unmount(); person.ui.unmount(); album.ui.unmount();
  });
});

describe('no dead back', () => {
  test('after a reload with an opened marker, every Back changes the screen or leaves', async () => {
    go('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open('letter-5');
    letter.ui.unmount();
    // Reload: the page's memory is gone; the entries and the position stay.
    uninstall();
    resetNavigationForTests();
    tab.reload();
    uninstall = install({ go });
    expect(state().opened).toBeUndefined();        // ISC-47: the door's list shows
    expect(tab.url.pathname).toBe('/owlery');
    renders = [];
    await settle();
    expect(tab.at).toBe(1);                        // the browser was walked onto the list entry
    expect(renders).toEqual([]);                   // with no visit: the list was already showing
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
  });

  test('a tab opened straight onto a door: after a reload with an opened thing, Back leaves the Burrow', async () => {
    startAt('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open('letter-1');
    letter.ui.unmount();
    expect(tab.entries.map((entry) => entry.url)).toEqual(['/owlery', '/owlery']);
    renders = [];
    await reload();
    expect(tab.url.pathname).toBe('/owlery');
    expect(tab.at).toBe(0);                        // on the list entry: nothing in this tab before it, so Back leaves
    expect(state().opened).toBeUndefined();
    expect(renders).toEqual([]);
  });

  test('a Back onto an opened entry the app no longer remembers walks on to its list, so the next Back moves', async () => {
    startAt('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open('letter-1');
    letter.ui.unmount();
    go('/tasks');
    await reload();                                // memory gone while on /tasks
    renders = [];
    await tab.travel(-1);                          // to the forgotten letter: its door's list shows
    expect(tab.url.pathname).toBe('/owlery');
    expect(renders).toEqual(['/owlery']);
    expect(tab.at).toBe(0);                        // walked onto the list entry: the next Back leaves the Burrow
    expect(state().opened).toBeUndefined();
  });

  test('more entries that change nothing than the old eight-step bound are still skipped (ISC-96)', async () => {
    go('/owlery');
    for (let i = 0; i < 12; i += 1) {              // twelve "write to" links that the Owlery tidies back to /owlery
      go(`/owlery?to=p${i}`);
      replaceAddress('/owlery');
    }
    expect(tab.entries).toHaveLength(14);
    expect(new Set(tab.entries.slice(1).map((entry) => entry.url))).toEqual(new Set(['/owlery']));
    renders = [];
    await tab.travel(-1);
    await settle(40);
    expect(tab.url.pathname).toBe('/');
    expect(tab.at).toBe(0);
    expect(renders).toEqual(['/']);
  });

  test('Back still changes the screen when the bound on skips is spent: a replace to the nearest earlier address', async () => {
    go('/owlery');
    for (let i = 0; i < 105; i += 1) {           // more entries that change nothing than the bound of 100
      go(`/owlery?to=p${i}`);
      replaceAddress('/owlery');
    }
    expect(tab.entries).toHaveLength(107);
    const pushes = tab.writes.filter((write) => write.kind === 'push').length;
    renders = [];
    await tab.travel(-1);
    await settle(250);
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
    expect(tab.at).toBe(5);                       // where the bound was spent: the entry was replaced in place
    expect(tab.entries).toHaveLength(107);
    expect(tab.writes.filter((write) => write.kind === 'push').length).toBe(pushes);
    expect(tab.writes.at(-1)).toMatchObject({ kind: 'replace', url: '/' });
    expect(state()).toMatchObject({ burrow: 1, index: 5 });
  });

  test('a tab opened straight onto a door: a Back over entries that change nothing, with nothing behind, goes to Today', async () => {
    startAt('/owlery');
    go('/owlery?to=a'); replaceAddress('/owlery');
    go('/owlery?to=b'); replaceAddress('/owlery');
    renders = [];
    await tab.travel(-1);
    await waitMs(RETURN_SETTLE_MS);              // the last skip asked for an entry that does not exist
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
    expect(tab.at).toBe(0);
    expect(tab.entries.map((entry) => entry.url)).toEqual(['/', '/owlery', '/owlery']);
    expect(tab.writes.at(-1)).toMatchObject({ kind: 'replace', url: '/' });
  });

  test('a skip toward an entry of another document is a Back that leaves the Burrow: nothing is replaced', async () => {
    startAt('/owlery');
    go('/owlery?to=a'); replaceAddress('/owlery');
    renders = [];
    const writes = tab.writes.length;
    await tab.travel(-1);                        // the skip asks for the entry behind the tab's first
    for (const listener of tab.windowListeners.get('beforeunload') ?? []) listener({ type: 'beforeunload' });
    await waitMs(RETURN_SETTLE_MS);
    expect(renders).toEqual([]);
    expect(tab.writes.length).toBe(writes);
    expect(tab.windowListeners.get('beforeunload')?.size ?? 0).toBe(0);
    expect(tab.windowListeners.get('pagehide')?.size ?? 0).toBe(0);
  });

  test('a run of skips does not record the spots it only passes through (ISC-95)', async () => {
    go('/owlery');
    tab.scrollY = 700;                           // the first visit's spot
    go('/owlery?to=x'); replaceAddress('/owlery');
    tab.scrollY = 300;                           // the second visit to the same address, its own spot
    go('/tasks');
    await tab.travel(-1);
    expect(tab.scrollY).toBe(300);
    await tab.travel(-1);                        // the first visit changes nothing on screen: skipped, to Today
    expect(tab.url.pathname).toBe('/');
    await tab.travel(1);                         // Forward from Today is a real visit to it, at its own spot
    expect(tab.url.pathname).toBe('/owlery');
    expect(tab.scrollY).toBe(700);
  });

  test('Back from a fragment entry the shell never heard about lands on the page showing, with no skip and no visit', async () => {
    go('/owlery');
    renders = [];
    (globalThis as any).window.history.pushState(null, '', '/owlery#later');   // no popstate reached the shell
    await tab.travel(-1);
    expect(`${tab.url.pathname}${tab.url.hash}`).toBe('/owlery');
    expect(tab.at).toBe(1);
    expect(renders).toEqual([]);
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
  });

  test('a run of skips keeps its direction even when an entry\'s index disagrees with it', async () => {
    go('/owlery');
    go('/owlery?to=a'); replaceAddress('/owlery');
    go('/owlery?to=b'); replaceAddress('/owlery');
    // An entry stamped by an earlier page load can carry any index: give the earliest duplicate a higher one.
    const earliest = tab.entries[1]!.state as EntryState;
    tab.entries[1] = { state: { ...earliest, index: 99 }, url: '/owlery' };
    renders = [];
    await tab.travel(-1);
    await settle(30);
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
    expect(tab.popsDispatched).toBeLessThan(10);   // no back-and-forth between two entries
  });

  test('once memory of an opened thing is gone (another person), Back skips its dead entries', async () => {
    go('/owlery');
    const letter = mountOpened('owlery:letter');
    letter.open('letter-6');
    identify({ person: 'person-b', viewedAs: null, role: 'member' });
    letter.ui.unmount();                           // the identity key remounted the screen
    renders = [];
    await tab.travel(-1);
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
  });

  test('a same-page fragment the browser handles is no visit and no dead Back, either way', async () => {
    go('/owlery');
    renders = [];
    // The browser's own fragment navigation: a new entry with no state, then a popstate.
    (globalThis as any).window.history.pushState(null, '', '/owlery#later');
    for (const listener of tab.windowListeners.get('popstate') ?? []) listener({ state: null });
    expect(state().burrow).toBe(1);
    expect(state().index).toBe(2);
    await tab.travel(-1);
    expect(tab.url.pathname + tab.url.hash).toBe('/owlery');
    await tab.travel(1);
    expect(tab.url.hash).toBe('#later');
    expect(renders).toEqual([]);
    await tab.travel(-1);
    await tab.travel(-1);                          // the next Back leaves the door, it is not skipped past
    expect(tab.url.pathname).toBe('/');
    expect(renders).toEqual(['/']);
  });

  test('an entry with no stamp is played as a Back to the top and stamped on arrival', async () => {
    tab.entries.unshift({ state: null, url: '/from-before' });
    tab.at += 1;
    go('/owlery');
    await tab.travel(-2);
    expect(tab.url.pathname).toBe('/from-before');
    expect(state().burrow).toBe(1);
    expect(tab.scrollY).toBe(0);
  });
});

describe('route-level back and addresses', () => {
  test('back(fallback) is a real Back when the previous entry is the fallback; else a push', async () => {
    go('/tasks/family');
    go('/tasks/keeper?user=a');
    back('/tasks/family', go);
    await settle();
    expect(tab.url.pathname).toBe('/tasks/family');
    expect(tab.entries).toHaveLength(3);           // nothing pushed
    go('/owlery');
    go('/tasks/keeper?user=b');
    back('/tasks/family', go);
    expect(tab.url.pathname).toBe('/tasks/family');
    expect(gone.at(-1)).toBe('/tasks/family');
  });

  test('replaceAddress keeps the stamp', () => {
    go('/owlery?to=someone');
    const before = state();
    replaceAddress('/owlery');
    expect(state()).toEqual(before);
    expect(tab.url.search).toBe('');
  });
});

describe('no-op where history.pushState is missing', () => {
  test('the hand-built test windows: push and popped only render, the rest do nothing', () => {
    restore();
    const saved = (globalThis as any).window;
    (globalThis as any).window = { location: { pathname: '/prayer', search: '', hash: '' }, history: {} };
    try {
      resetNavigationForTests();
      const calls: string[] = [];
      push('/x', () => calls.push('push'));
      popped({} as PopStateEvent, () => calls.push('pop'));
      restamp();
      undoPop();
      replaceAddress('/y');
      expect(showingAlready('/prayer')).toBe(false);
      expect(install({ go: () => undefined })()).toBeUndefined();
      expect(calls).toEqual(['push', 'pop']);
    } finally {
      (globalThis as any).window = saved;
      restore = tab.install();
    }
  });

  test('importing the shell modules touches no window, document or history', () => {
    const probe = Bun.spawnSync(['bun', '--eval', `
      await import('./client/src/navigation.ts');
      await import('./client/src/page-region.tsx');
      console.log(typeof globalThis.window, typeof globalThis.document);
    `], { cwd: ROOT, timeout: 10000 });
    expect(probe.exitCode, probe.stderr.toString()).toBe(0);
    expect(probe.stdout.toString().trim()).toBe('undefined undefined');
  });
});
