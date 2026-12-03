/**
 * A wall left open picks up a new deploy by itself (run ISA
 * burrow-wall-command-center, ISC-96), with no server change: the page
 * compares its own entry script and stylesheet with the ones /panel serves
 * now, and reloads while nobody is using it, it shows the home board, and Pat
 * is quiet.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import {
  buildMark, createFreshWatch, FRESH_ANSWER_MS, FRESH_CHECK_MS, FRESH_QUIET_MS, FRESH_REQUEST_MS, FRESH_SAME_STEP_MS, reloadAttempt, type FreshReloaded,
} from '../client/src/wall/home/fresh.ts';
import { createWallHold, useWallHold, WALL_HOLD_MS, WallHoldContext, type WallHoldClock } from '../client/src/wall/hold.ts';
import { installTinyDom } from './fixtures/tiny-dom.ts';

const OLD = '<!doctype html><html data-theme="christmas"><head><script type="module" crossorigin src="/assets/index-AAAA.js"></script><link rel="stylesheet" crossorigin href="/assets/index-AAAA.css"></head><body><div id="root"></div></body></html>';
const NEW = OLD.replaceAll('AAAA', 'BBBB').replace('data-theme="christmas"', 'data-theme="base"');
/** A deploy that changed only the styles: same entry script, new stylesheet. */
const NEW_STYLES = OLD.replace('/assets/index-AAAA.css', '/assets/index-CCCC.css');
const OLD_MARK = '/assets/index-AAAA.css /assets/index-AAAA.js';
const NEW_MARK = '/assets/index-BBBB.css /assets/index-BBBB.js';
const TO_NEW = reloadAttempt(OLD_MARK, NEW_MARK);

describe('wall fresh', () => {
  test('the build mark is the entry script and the stylesheet, and the season stamp does not count', () => {
    expect(buildMark(OLD, 'https://burrow.example')).toBe(OLD_MARK);
    expect(buildMark(OLD.replace('data-theme="christmas"', 'data-theme="base"'), 'https://burrow.example')).toBe(OLD_MARK);
    expect(buildMark(NEW, 'https://burrow.example')).toBe(NEW_MARK);
    expect(buildMark(NEW_STYLES, 'https://burrow.example')).toBe('/assets/index-AAAA.js /assets/index-CCCC.css');
    expect(buildMark('<html><body>no scripts</body></html>', 'https://burrow.example')).toBe('');
  });

  function rig(options: { serve: string | (() => string); current?: string; quietMs?: () => number; canReload?: () => boolean; reloadedFor?: FreshReloaded | null; fetchMark?: () => Promise<string | null> }) {
    let now = 1_000_000;
    const queue: { at: number; run: () => void; id: number }[] = [];
    let serial = 0;
    const reloads: string[] = [];
    const watch = createFreshWatch({
      current: options.current ?? OLD_MARK,
      fetchMark: options.fetchMark ?? (async () => buildMark(typeof options.serve === 'function' ? options.serve() : options.serve, 'https://burrow.example')),
      quietFor: options.quietMs ?? (() => 10 * 60_000),
      canReload: options.canReload ?? (() => true),
      reloadedFor: () => options.reloadedFor ?? null,
      reload: (attempt) => { reloads.push(attempt); },
      now: () => now,
      schedule: (run, ms) => { const id = ++serial; queue.push({ at: now + ms, run, id }); return id; },
      cancel: (id) => { const at = queue.findIndex((entry) => entry.id === id); if (at >= 0) queue.splice(at, 1); },
    });
    const advance = async (ms: number) => {
      const end = now + ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const next = queue[0];
        if (!next || next.at > end) break;
        queue.shift();
        now = next.at;
        next.run();
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      }
      now = end;
    };
    return { watch, reloads, advance, now: () => now, queued: () => queue.length };
  }

  test('a check whose answer never comes is abandoned: the watch checks again and still reloads for a new build', async () => {
    // Reviewer's order (review of the follow-up): /panel sends its headers and
    // then the body stalls for good. The next check must still go out.
    let calls = 0;
    const r = rig({ serve: NEW, fetchMark: () => { calls += 1; return calls === 1 ? new Promise<string | null>(() => {}) : Promise.resolve(NEW_MARK); } });
    r.watch.start();
    await r.advance(10 * 60_000);
    expect(calls).toBeGreaterThan(1);
    expect(r.reloads).toEqual([TO_NEW]);
    // The page's real request has its own deadline, body included, inside the watch's.
    const page = readFileSync(new URL('../client/src/wall/WallPage.tsx', import.meta.url), 'utf8');
    expect(page).toContain("fetch('/panel', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(FRESH_REQUEST_MS) })");
    expect(FRESH_REQUEST_MS).toBeLessThan(FRESH_ANSWER_MS);
  });

  test('a late answer from an abandoned check is ignored: one loop of checks runs, never two', async () => {
    const late: ((mark: string | null) => void)[] = [];
    let calls = 0;
    const r = rig({ serve: OLD, fetchMark: () => { calls += 1; return calls === 1 ? new Promise<string | null>((resolve) => { late.push(resolve); }) : Promise.resolve(OLD_MARK); } });
    const stop = r.watch.start();
    await r.advance(FRESH_CHECK_MS + FRESH_ANSWER_MS + 1);
    expect(calls).toBe(1); // abandoned; the next check is scheduled, not yet out
    late[0]!(NEW_MARK); // the stalled answer finally lands, naming a new build
    await Promise.resolve(); await Promise.resolve();
    expect(r.queued()).toBe(1); // still one check scheduled: the late answer started nothing
    await r.advance(30 * 60_000);
    expect(r.reloads).toEqual([]);
    expect(r.queued()).toBe(1);
    stop();
    expect(r.queued()).toBe(0);
  });

  test('a page whose build differs from the server\'s reloads itself while idle on home, within 5 minutes', async () => {
    const { watch, reloads, advance } = rig({ serve: NEW });
    const stop = watch.start();
    await advance(5 * 60_000);
    expect(reloads).toEqual([TO_NEW]);
    stop();
    expect(FRESH_CHECK_MS + FRESH_QUIET_MS).toBeLessThan(5 * 60_000);
  });

  test('a deploy that changed only the stylesheet is a new build too', async () => {
    const { watch, reloads, advance } = rig({ serve: NEW_STYLES });
    watch.start();
    await advance(5 * 60_000);
    expect(reloads).toEqual([reloadAttempt(OLD_MARK, '/assets/index-AAAA.js /assets/index-CCCC.css')]);
  });

  test('a stylesheet a lazy chunk added to this page is not a new build: the same deployment never reloads it', async () => {
    // The reviewer's order: a lazily loaded chunk put its own stylesheet in
    // the page before the watch read the page's mark; the served HTML names
    // only the entry files.
    const running = '/assets/Care-ZZZZ.css /assets/index-AAAA.css /assets/index-AAAA.js';
    const same = rig({ serve: OLD, current: running });
    same.watch.start();
    await same.advance(FRESH_SAME_STEP_MS * 3);
    expect(same.reloads).toEqual([]);
    // A real deploy still reloads the same page within five minutes (ISC-96).
    const deployed = rig({ serve: NEW, current: running });
    deployed.watch.start();
    await deployed.advance(5 * 60_000);
    expect(deployed.reloads).toEqual([reloadAttempt(running, NEW_MARK)]);
  });

  test('the same build never reloads', async () => {
    const { watch, reloads, advance } = rig({ serve: OLD });
    watch.start();
    await advance(30 * 60_000);
    expect(reloads).toEqual([]);
  });

  test('while someone is using the wall, it is off home, or Pat is busy, it waits, then reloads once it can', async () => {
    let touchedAgo = 5_000;
    let home = false;
    const { watch, reloads, advance } = rig({ serve: NEW, quietMs: () => touchedAgo, canReload: () => home });
    watch.start();
    await advance(10 * 60_000);
    expect(reloads).toEqual([]);
    touchedAgo = 10 * 60_000;
    await advance(5 * 60_000);
    expect(reloads).toEqual([]);
    home = true;
    await advance(60_000);
    expect(reloads).toEqual([TO_NEW]);
  });

  test('a reload that already went after this step and came back old does not loop, and tries again only after the window', async () => {
    const r = rig({ serve: NEW, reloadedFor: { attempt: TO_NEW, at: 1_000_000 } });
    r.watch.start();
    await r.advance(FRESH_SAME_STEP_MS - 2 * FRESH_CHECK_MS);
    expect(r.reloads).toEqual([]);
    // Never shut out for the life of the tab: once the window is over it tries once more.
    await r.advance(5 * 60_000);
    expect(r.reloads).toEqual([TO_NEW]);
  });

  test('a build the tab once went after is a new step when the tab is running another build (rollback, then redeploy)', async () => {
    // The tab went B -> C before; it is now on C, and the server serves B again after a rollback.
    const r = rig({ serve: NEW, current: '/assets/index-CCCC.css /assets/index-CCCC.js', reloadedFor: { attempt: reloadAttempt(NEW_MARK, '/assets/index-CCCC.css /assets/index-CCCC.js'), at: 1_000_000 } });
    r.watch.start();
    await r.advance(5 * 60_000);
    expect(r.reloads).toEqual([reloadAttempt('/assets/index-CCCC.css /assets/index-CCCC.js', NEW_MARK)]);
  });


  test('a new build seen while the wall is busy is checked again when it may reload: a rollback in between reloads nothing', async () => {
    let serving = NEW;
    let busy = true;
    const r = rig({ serve: () => serving, canReload: () => !busy });
    r.watch.start();
    await r.advance(3 * 60_000);
    expect(r.reloads).toEqual([]);
    // The deploy is rolled back to this page's own build before the wall is free.
    serving = OLD;
    busy = false;
    await r.advance(10 * 60_000);
    expect(r.reloads).toEqual([]);
  });

  test('a new build seen while busy, then another deploy: the reload goes after what the server serves at that moment', async () => {
    let serving = NEW;
    let busy = true;
    const r = rig({ serve: () => serving, canReload: () => !busy });
    r.watch.start();
    await r.advance(3 * 60_000);
    serving = NEW_STYLES;
    busy = false;
    await r.advance(60_000);
    expect(r.reloads).toEqual([reloadAttempt(OLD_MARK, '/assets/index-AAAA.js /assets/index-CCCC.css')]);
  });

  test('the wall is checked again when the confirming read comes back: a tap or Pat waking while it is in flight reloads nothing', async () => {
    // Reviewer's race (2026-11-22): the idle wall starts its confirming fetch,
    // a child taps (or Pat wakes) before the answer lands, and the answer must
    // not reload the page under her.
    for (const interrupt of ['tap', 'pat'] as const) {
      let now = 1_000_000;
      let lastTouch = now - 10 * 60_000;
      let patBusy = false;
      const queue: { at: number; run: () => void; id: number }[] = [];
      let serial = 0;
      const pending: ((mark: string) => void)[] = [];
      const reloads: string[] = [];
      const watch = createFreshWatch({
        current: OLD_MARK,
        fetchMark: () => new Promise<string>((resolve) => { pending.push(resolve); }),
        quietFor: () => now - lastTouch,
        canReload: () => !patBusy,
        reloadedFor: () => null,
        reload: (attempt) => { reloads.push(attempt); },
        now: () => now,
        schedule: (run, ms) => { const id = ++serial; queue.push({ at: now + ms, run, id }); return id; },
        cancel: (id) => { const at = queue.findIndex((entry) => entry.id === id); if (at >= 0) queue.splice(at, 1); },
      });
      const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
      const runNext = async () => {
        queue.sort((a, b) => a.at - b.at);
        const next = queue.shift();
        if (!next) throw new Error('nothing scheduled');
        now = next.at;
        next.run();
        await flush();
      };
      watch.start();
      await runNext(); // the minute's check: the server names a new build
      expect(pending.length).toBe(1);
      pending.shift()!(NEW_MARK);
      await flush();
      // The wall is idle, so the confirming fetch has gone out at once.
      expect(pending.length).toBe(1);
      if (interrupt === 'tap') lastTouch = now; else patBusy = true;
      pending.shift()!(NEW_MARK);
      await flush();
      expect(reloads).toEqual([]);
      // Once the wall is free again, it reloads for what the server serves then.
      lastTouch = now - 10 * 60_000;
      patBusy = false;
      for (let i = 0; i < 8 && reloads.length === 0; i += 1) {
        await runNext();
        while (pending.length) { pending.shift()!(NEW_MARK); await flush(); }
        lastTouch = Math.min(lastTouch, now - 10 * 60_000);
      }
      expect(reloads).toEqual([TO_NEW]);
    }
  });

  test('the page answers "may it reload" from Pat and the view this instant, not from its last render', () => {
    // A wake or a door can land between React's render and the watch's check;
    // the page's answer reads the feed's state and the view setView just wrote.
    const page = readFileSync(new URL('../client/src/wall/WallPage.tsx', import.meta.url), 'utf8');
    const pat = readFileSync(new URL('../client/src/wall/pat/Pat.tsx', import.meta.url), 'utf8');
    const canReload = /canReload: \(\) => \{([\s\S]*?)\n    \},/.exec(page)?.[1] ?? '';
    expect(canReload).toContain('patNow()');
    expect(canReload).toContain('viewNow.current');
    expect(page).toMatch(/const setView = useCallback\(\(next: WallView[^)]*\) => \{\s*viewNow\.current = next;/);
    expect(pat).toMatch(/onChange: \(next\) => \{\s*stateRef\.current = next;/);
  });

  test('a page with no build mark (the dev server) never reloads', async () => {
    const { watch, reloads, advance } = rig({ serve: '<html></html>' });
    watch.start();
    await advance(30 * 60_000);
    expect(reloads).toEqual([]);
  });

  test('a busy hold that lapsed while still open is re-acquired when touch() runs again; a released hold stays dead', async () => {
    let now = 10_000;
    let nextId = 0;
    const timers: { id: number; at: number; run: () => void }[] = [];
    const clock: WallHoldClock = {
      now: () => now,
      schedule: (run, ms) => { const id = ++nextId; timers.push({ id, at: now + ms, run }); return id; },
      cancel: (id) => { const at = timers.findIndex((t) => t.id === id); if (at >= 0) timers.splice(at, 1); },
    };
    const advance = (ms: number) => {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.run();
      }
      now = end;
    };
    const hold = createWallHold(clock);
    let heard = 0;
    hold.subscribe(() => { heard += 1; });

    const sheet = hold.hold('timer sheet');
    expect([hold.held(), heard]).toEqual([true, 1]);
    advance(WALL_HOLD_MS);
    expect([hold.held(), heard]).toEqual([false, 2]);

    // User types/draws again while the unreleased sheet is still open: hold is restored cleanly.
    sheet.touch();
    expect([hold.held(), heard]).toEqual([true, 3]);
    advance(WALL_HOLD_MS - 1);
    expect(hold.held()).toBe(true);
    advance(1);
    expect([hold.held(), heard]).toEqual([false, 4]);

    // Explicitly releasing kills the handle permanently: a subsequent touch never brings it back.
    sheet();
    sheet.touch();
    expect([hold.held(), heard]).toEqual([false, 4]);

    // Mounted useWallHold: restores hold when `touch` advances after a 4-minute lapse while `busy` is true.
    const dom = installTinyDom();
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as unknown as HTMLElement);
      const Sheet = ({ busy, touch }: { busy: boolean; touch: number }) => { useWallHold(busy, 'editing note', touch); return null; };
      await act(async () => { root.render(createElement(WallHoldContext.Provider, { value: hold }, createElement(Sheet, { busy: true, touch: 1 }))); });
      expect(hold.held()).toBe(true);
      advance(WALL_HOLD_MS);
      expect(hold.held()).toBe(false);
      await act(async () => { root.render(createElement(WallHoldContext.Provider, { value: hold }, createElement(Sheet, { busy: true, touch: 2 }))); });
      expect(hold.held()).toBe(true);
      await act(async () => { root.render(createElement(WallHoldContext.Provider, { value: hold }, createElement(Sheet, { busy: false, touch: 3 }))); });
      expect(hold.held()).toBe(false);
      await act(async () => { root.unmount(); });
    } finally {
      dom.restore();
    }
  });
});
