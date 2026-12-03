// The page region (smooth pass; CONTRACT.md §1.4, §2, §6, §9). Lane S.
// The hold's cases run in a child process with a controllable store (test/fixtures/smooth-page-region-run.ts), so
// they are proven now, while the real store is still closed and every visit has nothing outstanding.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');

function run(scenario: string): any {
  const child = Bun.spawnSync(['bun', 'test/fixtures/smooth-page-region-run.ts', scenario], { cwd: ROOT, timeout: 15000 });
  expect(child.exitCode, `${scenario}: ${child.stderr.toString()}`).toBe(0);
  return JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!);
}

describe('the hold (ISC-28, §6.1)', () => {
  test('partial: a visit whose keepable reads were only partly handed copies is held until its reads render', () => {
    const r = run('partial');
    expect(r.heldAtCommit).toBe(true);
    expect(r.scrolledAtCommit).toBe(0);             // a forward visit goes to the top at once (ISC-42)
    expect(r.heldWhileOut).toBe(true);
    expect(r.heldAfterSettle).toBe(true);           // the reads settling is not the answer on screen
    expect(r.heldAfterResize).toBe(true);           // nor is a resize that came before the answer rendered
    expect(r.heldAfterAnswer).toBe(false);          // the answer's commit lifts it, in the mutation callback
    expect(r.timeline).toEqual(['+data-settling', '-data-settling']);
  });

  test('settled with nothing new on screen: the hold lifts on the quiet fallback, not at the settlement', () => {
    const r = run('quiet');
    expect(r.heldAtSettle).toBe(true);
    expect(r.liftedAfterSettleMs).toBeGreaterThanOrEqual(25);
    expect(r.liftedAfterSettleMs).toBeLessThan(150);
  });

  test('a first screen after a load or a sign-in is held from the moment the region attaches (ISC-28)', () => {
    const r = run('initial-held');
    expect(r.heldAtAttach).toBe(true);
    expect(r.heldAfterMark).toBe(true);             // its reads are still out
    expect(r.heldAfterSettle).toBe(true);
    expect(r.heldAfterAnswer).toBe(false);
    expect(r.timeline).toEqual(['+data-settling', '-data-settling']);
  });

  test('a first screen with nothing outstanding is released when its effects have run', () => {
    const r = run('initial-nothing');
    expect(r.heldAtAttach).toBe(true);              // until its effects say what they sent
    expect(r.heldAfterMark).toBe(false);
    expect(r.scrollY).toBe(0);
  });

  test('a sign-in reattaches the region: a new hold with its own cap', () => {
    const r = run('initial-reattach');
    expect(r.heldAtReattach).toBe(true);
    expect(r.liftedAfterMs).toBeGreaterThanOrEqual(250);
    expect(r.liftedAfterMs).toBeLessThan(450);
  });

  test('partial: a visit that sends a never-kept read outside QUIET_PENDING is held, at most the cap', () => {
    const r = run('never-kept');
    expect(r.heldAtCommit).toBe(true);
    expect(r.liftedAfterMs).toBeGreaterThanOrEqual(250);
    expect(r.liftedAfterMs).toBeLessThan(450);
  });

  test('a warm visit is never held and lands on its spot in the commit (ISC-27, ISC-43)', () => {
    const r = run('warm');
    expect(r.held).toBe(false);
    expect(r.scrollY).toBe(1200);
    expect(r.timeline).toEqual([]);
  });

  test('a visit with nothing outstanding is not held', () => {
    const r = run('nothing-outstanding');
    expect(r.held).toBe(false);
    expect(r.scrollY).toBe(0);
    expect(r.timeline).toEqual([]);
  });

  test('a warm Back that cannot reach its spot is held until the page is tall enough, then lands on it', () => {
    const r = run('warm-back-short');
    expect(r.heldShort).toBe(true);
    expect(r.heldAfterGrow).toBe(false);
    expect(r.scrollY).toBe(2400);
  });

  test('after the cap a Back\'s spot stays pending and is applied when the content arrives', () => {
    const r = run('cap-then-restore');
    expect(r.liftedAfterMs).toBeGreaterThanOrEqual(250);
    expect(r.liftedAfterMs).toBeLessThan(450);
    expect(r.scrollAtLift).toBeLessThan(2000);
    expect(r.scrollAfterContent).toBe(2000);
  });

  test('deferred effects: the region holds until PageMark reports, then decides', () => {
    const r = run('deferred-effects');
    expect(r.heldBeforeMark).toBe(true);
    expect(r.heldAfterMark).toBe(false);
  });

  test('the cap is the region\'s own: a mark that never comes still lifts the hold at 300 ms', () => {
    const r = run('deferred-never-marked');
    expect(r.heldAtCommit).toBe(true);
    expect(r.liftedAfterMs).toBeGreaterThanOrEqual(250);
    expect(r.liftedAfterMs).toBeLessThan(450);
    expect(r.timeline).toEqual(['+data-settling', '-data-settling']);
  });
});

describe('the held region cannot be operated (§6.1, §6.4)', () => {
  test('a held region is inert, and every way a hold ends makes it operable again', () => {
    const r = run('inert');
    expect(Object.keys(r.rows)).toEqual(['release', 'answer', 'cap', 'replaced by a released visit', 'replaced by a held visit', 'detach']);
    for (const [name, [inertHeld, settlingHeld, inertAfter, settlingAfter]] of Object.entries(r.rows as Record<string, boolean[]>)) {
      expect([inertHeld, settlingHeld], `${name}: while held`).toEqual([true, true]);
      expect([inertAfter, settlingAfter], `${name}: after`).toEqual([false, false]);
    }
    expect(r.stillHeld).toEqual([true, true]);      // a newer held visit keeps the region inert
  });

  test('inert goes on with the hold attribute and with the confirmation, and comes off in one place', () => {
    const source = readFileSync(join(ROOT, 'client/src/page-region.tsx'), 'utf8');
    // fix4: a second place puts inert on, the confirmation (a page painted from memory, inert until its answers
    // render). It is reached only from lift() and release(), and it comes off through the same unhold().
    expect(source.match(/\.inert = true/g)).toHaveLength(2);
    expect(source.match(/\.inert = false/g)).toHaveLength(1);
    expect(source.match(/removeAttribute\('data-settling'\)/g)).toHaveLength(1);
    const hold = source.slice(source.indexOf('function hold('), source.indexOf('function armLift('));
    expect(hold).toContain('node.inert = true;');
    const confirm = source.slice(source.indexOf('function confirm('), source.indexOf('\n}\n', source.indexOf('function confirm(')));
    expect(confirm).toContain('node.inert = true;');
    expect(confirm).toMatch(/\bunhold\(node\);/);
    expect([...source.matchAll(/\bconfirm\(visit, node\);/g)].length).toBe(2);
    for (const fn of ['function lift(', 'function release(']) {
      const at = source.indexOf(fn);
      expect(source.slice(at, source.indexOf('\n}\n', at)), fn).toContain('confirm(visit, node);');
    }
    const unhold = source.slice(source.indexOf('function unhold('), source.indexOf('\n}\n', source.indexOf('function unhold(')));
    expect(unhold).toContain("node.removeAttribute('data-settling');");
    expect(unhold).toContain('node.inert = false;');
    for (const fn of ['export function regionRef(', 'function lift(', 'function release(']) {
      const at = source.indexOf(fn);
      expect(source.slice(at, source.indexOf('\n}\n', at)), fn).toMatch(/\bunhold\((node|region)\);/);
    }
  });
});

describe('no hold on re-read (ISC-102)', () => {
  test('re-reads, polls and writes after a visit settled never put the hold back', () => {
    const r = run('no-hold-on-reread');
    expect(r.holdsBefore).toBe(1);
    expect(r.holdsAfter).toBe(1);
    expect(r.held).toBe(false);
  });

  test('the hold attribute is set in exactly one place, and only a visit\'s start reaches it', () => {
    const source = readFileSync(join(ROOT, 'client/src/page-region.tsx'), 'utf8');
    expect(source.match(/setAttribute\('data-settling'/g)).toHaveLength(1);
    const hold = source.slice(source.indexOf('function hold('), source.indexOf('function armLift('));
    expect(hold).toContain("setAttribute('data-settling'");
    const callers = [...source.matchAll(/\bhold\(visit, node\)/g)].length;
    expect(callers).toBeGreaterThan(0);
    // hold() is reached from afterCommit, decide() and the region's attach only; decide() from afterCommit and
    // PageMark only; the attach from regionRef only.
    expect([...source.matchAll(/\barmFirstScreen\(/g)].length).toBe(2);   // its definition and regionRef's one call
    const ref = source.slice(source.indexOf('export function regionRef('), source.indexOf('export function afterCommit('));
    expect(ref).toContain('armFirstScreen(node);');
    for (const fn of ['function lift(', 'function release(', 'function keepRestoring(', 'function startEntry(']) {
      const at = source.indexOf(fn);
      const body = source.slice(at, source.indexOf('\n}\n', at));
      expect(body, fn).not.toMatch(/\bhold\(|\bdecide\(/);
    }
  });
});

describe('excluded (ISC-57) and fixed (ISC-100)', () => {
  test('no entry inside a session, the feed or a wall page, under reduced motion, a typing run, or a Back the app did not start', () => {
    const r = run('excluded');
    expect(r.pageChange).toBe('fade');                 // Alex's pick, Fade in (ISA Decisions 2026-11-12 18:40; ISC-50)
    expect(r.cases).toEqual({
      '/ → /owlery': 'slide-forward',
      '/ → /review': null,
      '/review → /': null,
      '/ → /prayer/today': null,
      '/prayer/today → /prayer': null,
      '/ → /videos': null,
      '/videos → /videos/shelf': null,
      '/videos/shelf → /videos/new': 'slide-forward',
      '/ → /panel': null,
      '/panel → /panel/tasks': null,
      'reduced motion': null,
      'typing run': null,
      'browser Back': null,
      off: null,
    });
  });

  test('a translate kind falls back to fade when the page holds a window-fixed element', () => {
    const r = run('fixed');
    expect(r.slide).toBe('fade-back');
    expect(r.rise).toBe('fade-forward');
    expect(r.fade).toBe('fade-back');
    expect(r.applied).toBe('fade-back');
  });

  test('the hold and the line are one-frame rules: no transition declaration and no colour literal in the shell block', () => {
    const css = readFileSync(join(ROOT, 'client/src/family-shell.css'), 'utf8');
    const block = css.slice(css.indexOf('/* smooth pass: the shell'), css.indexOf('/* end smooth pass shell */'));
    expect(block.length).toBeGreaterThan(100);
    expect(block).toMatch(/\.main\[data-settling\]\s*\{\s*opacity:\s*0;\s*pointer-events:\s*none;\s*\}/);
    expect(block).not.toMatch(/(^|[;{\s])transition(-[a-z]+)?\s*:/);
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
});

describe('earlier copy line (ISC-36)', () => {
  test('null at rest; one role="status" line in words when a re-read failed or is slow; cleared by null', () => {
    const r = run('earlier-copy');
    expect(r.rest).toBeNull();
    expect(r.failed.role).toBe('status');
    expect(r.failed.className).toBe('earlier-copy');
    expect(r.failed.text).toMatch(/can't be reached right now\. This is an earlier copy from \d{1,2}:\d{2}/);
    expect(r.slow.text).toMatch(/Still checking with the Burrow\. This is an earlier copy from \d{1,2}:\d{2}/);
    for (const text of [r.failed.text, r.slow.text]) {
      expect(text).not.toMatch(/…$|\.\.\.$|^Loading/);   // never read as a waiting line
    }
    expect(r.cleared).toBeNull();
    expect(r.listenersAfter).toBe(0);
  });
});

describe('App wiring (§1.8)', () => {
  test('the region, the mark, the line and the remount key are where the contract puts them', () => {
    const app = readFileSync(join(ROOT, 'client/src/App.tsx'), 'utf8');
    expect(app).toContain('<div className="main perch-clearance" ref={regionRef}><Fragment key={screenKey}>{screen}</Fragment></div>\n        <PageMark visit={currentVisit()} />');
    expect(app.indexOf('<EarlierCopyLine />')).toBeGreaterThan(app.indexOf('<MobileNavigation'));
    expect(app).toContain("const screenKey = `${me.id}|${impersonating?.real.id ?? '-'}|${impersonating?.as.id ?? '-'}|${me.role}|${screenGen}`;");
    expect(app).toContain('useEffect(() => onRefusedCopy(() => flushSync(() => setScreenGen((n) => n + 1))), []);');
    expect(app).toContain('useEffect(() => install({ go }), []);');
    // The new states come after every existing useState, in the base's order (test/cycle-client.test.ts mocks
    // useState by order): the base's eleven exactly, then the shell's screenGen, then the merge's signOutFailed.
    const inApp = app.slice(app.indexOf('export function App()'));
    const order = [...inApp.matchAll(/const \[(\w+)(?:, \w+)?\] = useState[<(]/g)].map((m) => m[1]);
    expect(order).toEqual(['path', 'me', 'nav', 'branding', 'impersonating', 'perch', 'perchOpen', 'moreOpen',
      'season', 'seasonHeard', 'sessionReader', 'screenGen', 'signOutFailed']);
    expect([...inApp.matchAll(/useState[<(]/g)].length).toBe(order.length);
    // The session apply names the person before setMe. Sign-out (merge, ISA S9): a successful one in an open document
    // never settles (the store retires it); only a document that never opened signs out in place, and that path
    // empties the store first. A refused or failed sign-out never reaches it (test/smooth-merge-signout.test.ts).
    expect(app).toContain("identify(s.user ? { person: s.impersonating?.real.id ?? s.user.id, viewedAs: s.impersonating?.as.id ?? null, role: s.user.role } : null);\n    setMe(s.user);");
    const signOut = app.slice(app.indexOf('  function signOut() {'), app.indexOf('  if (path === \'/panel\')'));
    expect(signOut).toContain('afterSignOut(api.signOut(), signedOutInPlace, ');
    expect(signOut).not.toContain('.finally(');
    const inPlace = signOut.slice(signOut.indexOf('  function signedOutInPlace() {'));
    expect(inPlace).toMatch(/^ {2}function signedOutInPlace\(\) \{\n\s*identify\(null\);\n/);   // first (§1.8)
    expect(inPlace.indexOf('identify(null);')).toBeLessThan(inPlace.indexOf('push('));
    expect(app).toContain("onLeave={() => back('/tasks/family', go)}");
  });
});
