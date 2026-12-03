// Smooth pass merge (reader + shell): the hold proven against the REAL kept store and the REAL `call`, with no
// stand-in for request tracking (ISC-28; ISA Decisions 2026-11-12 19:55, Sol's N1). The region, the store and `call`
// are the shipped modules; only the network and the page are fakes (test/fixtures/smooth-merge-hold-run.ts). Each
// scenario runs in its own process because the page is a global.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
type Entry = { at: number; what: string };

function run(scenario: string): any {
  const proc = Bun.spawnSync(['bun', 'test/fixtures/smooth-merge-hold-run.ts', scenario], { cwd: ROOT, timeout: 20_000 });
  const out = proc.stdout.toString().trim().split('\n').pop() ?? '';
  if (proc.exitCode !== 0 || !out.startsWith('{')) throw new Error(`${scenario} exited ${proc.exitCode}: ${proc.stderr.toString()}`);
  return JSON.parse(out);
}
const at = (log: Entry[], what: string) => log.find((e) => e.what === what)?.at ?? null;

describe('the hold rides on the real store and the real call', () => {
  test('house latency: the read is outstanding at the commit, and the hold lifts as soon as its answer renders', () => {
    const r = run('house');
    expect(r.sent).toEqual(['/api/home']);
    expect(r.heldAtCommit).toBe(true);
    expect(r.liftAt).not.toBeNull();
    expect(r.liftAt).toBeGreaterThanOrEqual(r.renderedAt);
    expect(r.liftAt - r.renderedAt).toBeLessThan(5);       // in the commit's own mutation callback, before a paint
  });

  test('a delayed read (100 ms): held and inert until its answer has rendered, never lifted before', () => {
    const r = run('delayed');
    expect(r.samples.length).toBeGreaterThan(20);
    for (const s of r.samples as { at: number; held: boolean; inert: boolean }[]) {
      expect(s.held, `at ${s.at}`).toBe(s.inert);          // held and inert go together, every sample
      if (s.at < r.renderedAt) expect(s.held, `at ${s.at}`).toBe(true);
    }
    expect(r.liftAt).toBeGreaterThanOrEqual(r.renderedAt);
    expect(r.liftAt).toBeGreaterThan(r.answerAt);
    expect(r.liftAt - r.renderedAt).toBeLessThan(5);
  });

  test('a long delay (500 ms): it gives way at the 300 ms cap and is not held again when the answer lands', () => {
    const r = run('long');
    expect(r.liftAt - r.commitAt).toBeGreaterThanOrEqual(295);
    expect(r.liftAt - r.commitAt).toBeLessThan(450);
    expect(r.answerAt).toBeGreaterThan(r.liftAt);
    expect((r.log as Entry[]).filter((e) => e.what === '+data-settling')).toHaveLength(1);
    expect(r.heldAtEnd).toBe(false);
  });

  test('two reads: held through the first answer, lifted only after the last one renders', () => {
    const r = run('two-reads');
    const rendered = r.renderedAt as number[];
    expect(rendered).toHaveLength(2);
    expect(r.liftAt).toBeGreaterThan(rendered[0]!);
    expect(r.liftAt).toBeGreaterThanOrEqual(rendered[1]!);
    expect(r.liftAt).toBeGreaterThan(r.lastAnswerAt);
  });

  test('a screen that makes no read is not held at all', () => {
    const r = run('no-read');
    expect(r.sent).toEqual([]);
    expect(r.heldAtCommit).toBe(false);
    expect(r.inertAtCommit).toBe(false);
    expect((r.log as Entry[]).some((e) => e.what === '+data-settling')).toBe(false);
  });

  test('the first screen after a load or a sign-in is held from the attach until its answer renders', () => {
    const r = run('first-screen');
    expect(r.heldAtAttach).toBe(true);
    expect(r.heldAfterEffects).toBe(true);
    expect(r.liftAt).toBeGreaterThanOrEqual(r.renderedAt);
    expect(r.liftAt).toBeGreaterThan(r.answerAt);
  });

  test('the first screen gives way at the cap too, counted from the attach', () => {
    const r = run('first-screen-cap');
    expect(r.liftAt - r.attachAt).toBeGreaterThanOrEqual(295);
    expect(r.liftAt - r.attachAt).toBeLessThan(450);
    expect(r.answerAt).toBeGreaterThan(r.liftAt);
  });

  test('held means inert, and every way out leaves the region operable', () => {
    const r = run('inert-exits');
    const ways = r.ways as Record<string, { heldInert: boolean; after: { held: boolean; inert: boolean } }>;
    expect(Object.keys(ways)).toEqual(['answer', 'cap', 'replacedByReleased', 'replacedByHeld', 'detached']);
    for (const [way, seen] of Object.entries(ways)) {
      expect({ way, heldInert: seen.heldInert }).toEqual({ way, heldInert: true });
      expect({ way, ...seen.after }).toEqual({ way, held: false, inert: false });
    }
    expect(r.inertAtEnd).toBe(false);
    expect(r.heldAtEnd).toBe(false);
  });
});

type Sample = { at: number; held: boolean; inert: boolean };
const lastAt = (log: Entry[], what: string) => log.filter((e) => e.what === what).pop()?.at ?? null;

describe('a page shown from memory cannot be operated until its answers are on screen (fix4)', () => {
  test('painted and inert from the commit; a tap and a key in the gap do nothing and send nothing; both work after', () => {
    const r = run('warm-gap');
    expect(r.handed).toEqual([true]);
    expect(r.atCommit).toEqual({ warm: true, held: false, inert: true });   // visible at once (ISC-27), not operable
    expect(r.settlingEver).toBe(0);                                          // never unpainted
    expect(r.tapInGap).toBe(false);
    expect(r.keyInGap).toBe(false);
    const log = r.log as Entry[];
    const tapAfter = log.find((e) => e.what === 'tap')!.at;
    expect(log.filter((e) => e.what.startsWith('write ') && e.at < tapAfter)).toEqual([]);   // nothing sent in the gap
    for (const s of r.samples as Sample[]) {
      expect(s.held, `at ${s.at}`).toBe(false);
      if (s.at < r.renderedAt) expect(s.inert, `at ${s.at}`).toBe(true);
    }
    expect(r.operableAt).toBeGreaterThanOrEqual(r.renderedAt);               // never before the answer renders
    expect(r.operableAt).toBeGreaterThan(r.answerAt);
    expect(r.operableAt - r.renderedAt).toBeLessThan(5);                     // in the render's own mutation callback
    expect(r.tapAfter).toBe(true);
    expect(r.keyAfter).toBe(true);
    expect(r.writes).toEqual(['POST /api/m/grocery/items/i1/done']);
  });

  test('an answer that never comes in time: operable at EARLIER_AFTER_MS, when the page says it is an earlier copy', () => {
    const r = run('warm-cap');
    expect(r.inertAtCommit).toBe(true);
    expect(r.operableAt - r.commitAt).toBeGreaterThanOrEqual(1495);
    expect(r.operableAt - r.commitAt).toBeLessThan(1580);
    const slow = (r.lines as { at: number; why: string | null }[]).find((l) => l.why === 'slow');
    expect(slow).toBeDefined();
    expect(Math.abs(slow!.at - r.operableAt)).toBeLessThan(20);              // the line and the release, together
    expect(r.answerAt).toBeGreaterThan(r.operableAt);
    expect(r.inertCount).toBe(1);                                            // the late answer does not make it inert again
    expect(r.inertAtEnd).toBe(false);
  });

  test('a field the screen focused in its commit loses focus to the inert region and gets it back when it is operable', () => {
    const r = run('warm-focus');
    expect(r.restored.inGap).toEqual({ inert: true, focused: false });
    expect(r.restored.after).toEqual({ inert: false, focused: true });
    expect(r.moved.inGap).toEqual({ inert: true, focused: false });
    expect(r.moved.after).toEqual({ inert: false, focused: false });     // the person's own focus elsewhere wins
  });

  test('a never-kept read that never answers, with no line to say so: the region\'s own cap still frees it at EARLIER_AFTER_MS', () => {
    const r = run('warm-cap-unshown');
    expect((r.lines as { why: string | null }[]).filter((l) => l.why !== null)).toEqual([]);   // nothing said it
    expect(r.operableAt - r.commitAt).toBeGreaterThanOrEqual(1495);
    expect(r.operableAt - r.commitAt).toBeLessThan(1580);
    expect(r.inertAtEnd).toBe(false);
  });

  test('a newer visit, the tab hidden and the region detaching each leave nothing inert; a door with no read is never inert', () => {
    const r = run('warm-exits');
    expect(Object.keys(r.ways)).toEqual(['replaced', 'hidden', 'detached']);
    for (const [way, seen] of Object.entries(r.ways as Record<string, { inertBefore: boolean; inertAfter: boolean; inertLater: boolean }>)) {
      expect({ way, ...seen }).toEqual({ way, inertBefore: true, inertAfter: false, inertLater: false });
    }
    expect(r.noRead).toBe(false);
    expect(r.inertAtEnd).toBe(false);
  }, 15_000);

  test('a first answer that fails, is refused, or names another person ends it at once', () => {
    const r = run('warm-outcomes');
    const outcomes = r.outcomes as Record<string, { inertBefore: boolean; operableAfterAnswerMs: number | null; earlier: string | null; retiredInert?: boolean }>;
    expect(Object.keys(outcomes)).toEqual(['failed', 'refused', 'retired', 'failed, another read still out']);
    expect(outcomes['failed, another read still out']!.earlier).toBe('failed');
    for (const [name, o] of Object.entries(outcomes)) {
      expect({ name, inertBefore: o.inertBefore }).toEqual({ name, inertBefore: true });
      expect(o.operableAfterAnswerMs, name).not.toBeNull();
      expect(o.operableAfterAnswerMs!, name).toBeGreaterThanOrEqual(0);
      expect(o.operableAfterAnswerMs!, name).toBeLessThan(50);
    }
    expect(outcomes.failed!.earlier).toBe('failed');                        // and the page says so
    expect(outcomes.retired!.retiredInert).toBe(false);                      // already operable when the document retires
  });

  test('a poll and the refresh after a write, later in the visit, never make the page inert again', () => {
    const r = run('warm-reread');
    expect(r.inertsAfterFirst).toBe(1);
    expect(r.inertsAtEnd).toBe(1);
    expect((r.sent as string[]).length).toBeGreaterThanOrEqual(2);          // the re-reads really went out
    expect(r.writes).toEqual(['POST /api/m/grocery/items/i1/done']);
    for (const s of r.samples as Sample[]) expect(s.inert, `at ${s.at}`).toBe(false);
  });

  test('a partly kept visit: unpainted to the 300 ms cap as before, then painted and still inert until the answers render', () => {
    const r = run('partly-kept');
    expect(r.handed).toEqual([true]);
    expect(r.atCommit).toEqual({ warm: false, held: true, inert: true });
    expect(r.unheldAt - r.commitAt).toBeGreaterThanOrEqual(295);
    expect(r.unheldAt - r.commitAt).toBeLessThan(450);
    const lastRender = Math.max(...(r.renderedAt as number[]));
    const operable = lastAt(r.log as Entry[], 'operable')!;
    expect(operable).toBeGreaterThanOrEqual(lastRender);
    for (const s of r.samples as Sample[]) if (s.at < lastRender) expect(s.inert, `at ${s.at}`).toBe(true);
  });

  test('a warm Back held for its spot: when the hold lifts on the settlement, it stays inert until the answer renders', () => {
    const r = run('warm-back');
    expect(r.scrollY).toBe(2400);
    const operable = lastAt(r.log as Entry[], 'operable')!;
    expect(r.unheldAt).toBeLessThan(operable);
    expect(operable).toBeGreaterThanOrEqual(r.renderedAt);
    for (const s of r.samples as Sample[]) if (s.at < r.renderedAt) expect(s.inert, `at ${s.at}`).toBe(true);
  });
});

describe('when the store counts a read as settled (the shell builder\'s question)', () => {
  test('the store counts the last read settled before the screen has even been handed its answer', () => {
    // kept.ts `arrived()` settles the ticket (settle(t), then wakeSettled's microtask) inside `call`, before `call`'s
    // promise resolves to the screen; so settlement is readiness only, and the region waits for the render.
    const r = run('two-reads');
    const log = r.log as Entry[];
    const deliveries = log.filter((e) => e.what.startsWith('outstanding at delivery')).map((e) => e.what);
    expect(deliveries).toEqual(['outstanding at delivery 1', 'outstanding at delivery 0']);
    expect(at(log, '-data-settling')!).toBeGreaterThanOrEqual(log.filter((e) => e.what === 'rendered').pop()!.at);
  });
});
