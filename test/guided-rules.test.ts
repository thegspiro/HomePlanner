import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { dayKey } from '../server/modules/scriptorium/day.ts';
import {
  admitPassage, answerTask, createPractice, definePassage, openTargets,
  revealTask, serveTask, undoAnswer,
  type Answer, type PassageDefinition, type PracticeState,
} from '../server/modules/scriptorium/guided/rules.ts';

const ROMANS = 'Now the God of hope fill you with all joy and peace in believing, so that ye may abound in hope through the power of the Holy Ghost.';
const at = (s: string) => new Date(s).getTime();
const DAY1 = at('2026-10-06T10:00:00-05:00');
const DAY2 = at('2026-10-07T10:00:00-05:00');
const DAY3 = at('2026-10-08T10:00:00-05:00');
const definition = (id = 'p', extra: Partial<PassageDefinition> = {}) => ({ ...definePassage({ id, text: ROMANS }), ...extra });
const p = definition();
const catalog = [p];
const key = (s: PracticeState) => s.current!.targetKey!;
const progress = (s: PracticeState, targetKey: string, id = 'p') => s.passages[id].targets[targetKey]!;
function answer(s: PracticeState, defs: PassageDefinition[], outcome: Answer = 'success', now = DAY1 + 1000) {
  const revealed = outcome === 'help' || outcome === 'ready' ? s : revealTask(s);
  return answerTask(revealed, defs, outcome, now);
}
function learning(defs = catalog, now = DAY1) {
  let s = createPractice(defs);
  s = admitPassage(s, defs, defs[0].id, now);
  s = serveTask(s, defs, now).state;
  expect(s.current!.kind).toBe('read');
  s = answer(s, defs, 'ready', now).state;
  return s;
}
function sixSuccesses(now = DAY1) {
  let s = learning(catalog, now);
  for (let i = 0; i < 6; i++) {
    const served = serveTask(s, catalog, now + i * 2000);
    expect(served.stop).toBeNull();
    s = answer(served.state, catalog, 'success', now + i * 2000 + 1000).state;
  }
  return s;
}
afterEach(() => setSystemTime());

describe('guided practice rules', () => {
  test('ISC-10: one admitted 28-word passage permits at least six day-one attempts', () => {
    expect(p.plan.words.length).toBe(28);
    const s = sixSuccesses();
    expect(s.attemptOrdinal).toBe(6);
    expect(Object.values(s.passages).filter(p => p.stage === 'learning')).toHaveLength(1);
    expect(Object.values(s.passages.p.targets).filter(t => t!.successes === 2)).toHaveLength(3);
    expect(serveTask(s, catalog, DAY1 + 15000).stop?.reason).toBe('nothing ready');
  });

  test('ISC-11: rotation persists ordinals and never repeats the last attempted target', () => {
    let s = learning();
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      s = serveTask(JSON.parse(JSON.stringify(s)), catalog, DAY1 + i * 2000).state;
      seen.push(key(s));
      if (i) expect(seen[i]).not.toBe(seen[i - 1]);
      s = answer(s, catalog, 'success', DAY1 + i * 2000 + 1000).state;
      expect(progress(s, seen[i]).lastAttemptOrdinal).toBe(i + 1);
    }
    expect(seen.slice(0, 3)).toEqual(seen.slice(3));
  });

  test('ISC-11: one remaining target stops instead of repeating, even on another day', () => {
    const defs = [definition('p', { plan: definePassage({ id: 'p', text: 'Jesus wept.' }).plan })];
    let s = serveTask(learning(defs), defs, DAY1).state;
    s = answer(s, defs).state;
    expect(serveTask(s, defs, DAY1 + 2000).stop?.reason).toBe('nothing ready');
    expect(serveTask(s, defs, DAY2).stop?.reason).toBe('nothing ready');
  });

  test('ISC-12: success preserves target and difficulty; the second daily success rests it', () => {
    let s = serveTask(learning(), catalog, DAY1).state;
    const first = structuredClone(s.current!);
    s = answer(s, catalog).state;
    expect(progress(s, first.targetKey!).learnedAt).toBeNull();
    expect(progress(s, first.targetKey!).restedAt).toBeNull();
    for (let i = 0; i < 2; i++) {
      s = serveTask(s, catalog, DAY1 + 2000 + i * 2000).state;
      s = answer(s, catalog, 'success', DAY1 + 3000 + i * 2000).state;
    }
    s = serveTask(s, catalog, DAY1 + 6000).state;
    expect(s.current!.targetKey).toBe(first.targetKey);
    expect(s.current!.cue).toBe(false);
    expect(s.current!.kind).toBe(first.kind);
    s = answer(s, catalog, 'success', DAY1 + 7000).state;
    expect(progress(s, first.targetKey!).successes).toBe(2);
    expect(progress(s, first.targetKey!).restedAt).toBe(DAY1 + 7000);
    expect(openTargets(s, p).map(t => t.key)).toContain(first.targetKey!);
  });

  for (const miss of ['miss', 'help'] as const) {
    test(`ISC-13: ${miss} reveals words, keeps the cue all day, and two misses carry it to the next showing`, () => {
      let s = serveTask(learning(), catalog, DAY1).state;
      const first = key(s);
      s = answer(s, catalog, miss).state;
      expect(s.current!.phase).toBe('feedback');
      expect(s.current!.showWords).toBe(true);
      for (let i = 0; i < 2; i++) {
        s = serveTask(s, catalog, DAY1 + 2000 + i * 2000).state;
        s = answer(s, catalog, 'success', DAY1 + 3000 + i * 2000).state;
      }
      s = serveTask(s, catalog, DAY1 + 6000).state;
      expect(key(s)).toBe(first);
      expect(s.current!.cue).toBe(true);
      s = answer(s, catalog, 'success', DAY1 + 7000).state;
      // First target has miss + success: neither alone rests it.
      expect(progress(s, first).restedAt).toBeNull();
      for (let i = 0; i < 2; i++) {
        s = serveTask(s, catalog, DAY1 + 8000 + i * 2000).state;
        s = answer(s, catalog, 'success', DAY1 + 9000 + i * 2000).state;
      }
      s = serveTask(s, catalog, DAY1 + 12000).state;
      expect(key(s)).toBe(first);
      expect(s.current!.cue).toBe(true);
      s = answer(s, catalog, miss, DAY1 + 13000).state;
      expect(progress(s, first).misses).toBe(2);
      expect(progress(s, first).restedAt).not.toBeNull();
      // Another target on day two satisfies rotation before the cued target.
      for (let i = 0; i < 30; i++) {
        s = serveTask(s, catalog, DAY2 + i * 2000).state;
        expect(s.current!.phase).toBe('question');
        if (key(s) === first) break;
        s = answer(s, catalog, 'success', DAY2 + i * 2000 + 1000).state;
      }
      expect(key(s)).toBe(first);
      expect(s.current!.cue).toBe(true);
      s = answer(s, catalog, 'success', DAY2 + 60000).state;
      expect(progress(s, first).learnedAt).toBeNull();
    });
  }

  test('ISC-14: a 23:59 rest is ineligible at 00:01 and 07:00, eligible at 08:00', () => {
    const start = at('2026-10-06T23:58:49-05:00');
    const s = sixSuccesses(start); // last answer is exactly 23:59:00
    expect(Math.max(...Object.values(s.passages.p.targets).map(t => t!.lastAttemptAt ?? 0)))
      .toBe(at('2026-10-06T23:59:00-05:00'));
    for (const clock of ['2026-10-07T00:01:00-05:00', '2026-10-07T07:00:00-05:00']) {
      setSystemTime(new Date(clock));
      expect(serveTask(s, catalog, Date.now()).stop?.reason).toBe('nothing ready');
    }
    setSystemTime(new Date('2026-10-07T08:00:00-05:00'));
    expect(serveTask(s, catalog, Date.now()).task?.kind).toBe('target');
    expect(serveTask(s, catalog, Date.now()).stop).toBeNull();
  });

  test('ISC-14: both a later family day and eight elapsed hours are required, including DST', () => {
    const s = sixSuccesses();
    expect(serveTask(s, catalog, DAY1 + 9 * 3600000).stop?.reason).toBe('nothing ready');
    const dst = sixSuccesses(at('2026-11-01T00:29:49-05:00'));
    // A 25-hour family day still cannot unlock a rest on the same date.
    expect(serveTask(dst, catalog, at('2026-11-01T22:00:00-06:00')).stop?.reason).toBe('nothing ready');
    expect(serveTask(dst, catalog, at('2026-11-02T00:01:00-06:00')).task).not.toBeNull();
  });

  test('ISC-15: first uncued later-day success learns and opens only that chunk’s next target', () => {
    let s = sixSuccesses();
    s = serveTask(s, catalog, DAY2).state;
    const target = p.plan.targets.find(t => t.key === key(s))!;
    const before = openTargets(s, p);
    expect(s.current!.firstOfDay).toBe(true);
    expect(s.current!.cue).toBe(false);
    s = answer(s, catalog, 'success', DAY2 + 1000).state;
    expect(progress(s, target.key).learnedAt).toBe(DAY2 + 1000);
    const after = openTargets(s, p);
    expect(after.find(t => t.chunk === target.chunk)!.key).not.toBe(target.key);
    expect(after.filter(t => t.chunk !== target.chunk)).toEqual(before.filter(t => t.chunk !== target.chunk));
  });

  test('ISC-15: a same-day success, a cued success, and a second showing cannot learn', () => {
    let s = sixSuccesses();
    expect(Object.values(s.passages.p.targets).every(t => t!.learnedAt === null)).toBe(true);
    s = serveTask(s, catalog, DAY2).state;
    const first = key(s);
    s = answer(s, catalog, 'miss', DAY2 + 1000).state;
    for (let i = 0; i < 30; i++) {
      s = serveTask(s, catalog, DAY2 + 2000 + i * 2000).state;
      if (key(s) === first) break;
      s = answer(s, catalog, 'success', DAY2 + 3000 + i * 2000).state;
    }
    expect(key(s)).toBe(first);
    expect(s.current!.firstOfDay).toBe(false);
    expect(s.current!.cue).toBe(true);
    s = answer(s, catalog, 'success', DAY2 + 70000).state;
    expect(progress(s, first).learnedAt).toBeNull();
  });

  test('ISC-15: second uncued showing cannot learn even with prior-day success', () => {
    let s = sixSuccesses();
    s = serveTask(s, catalog, DAY2).state;
    const first = key(s);
    // Persist a served but unanswered task across a family-day change. It is
    // replaced, never accepted against yesterday's first-showing evidence.
    s.current = null;
    s = serveTask(s, catalog, DAY2 + 1000).state;
    expect(key(s)).toBe(first);
    expect(s.current!.firstOfDay).toBe(false);
    expect(s.current!.cue).toBe(false);
    s = answer(s, catalog, 'success', DAY2 + 2000).state;
    expect(progress(s, first).learnedAt).toBeNull();
  });

  test('ISC-15: placement learns on first-ever uncued success only for previously started passages', () => {
    const defs = [definition('p', { startedBeforeActivation: true })];
    let s = serveTask(learning(defs), defs, DAY1).state;
    const first = key(s);
    expect(s.current!.firstEver).toBe(true);
    s = answer(s, defs).state;
    expect(progress(s, first).learnedAt).toBe(DAY1 + 1000);
    s = serveTask(s, defs, DAY1 + 2000).state;
    const missed = key(s);
    s = answer(s, defs, 'help', DAY1 + 3000).state;
    expect(progress(s, missed).learnedAt).toBeNull();
  });

  test('ISC-16: three unfinished passages include read, learning, supported and recall reservations', () => {
    const defs = Array.from({ length: 5 }, (_, i) => definition(`p${i}`, { startedBeforeActivation: true }));
    let s = createPractice(defs);
    for (const d of defs.slice(0, 3)) s = admitPassage(s, defs, d.id, DAY1);
    expect(() => admitPassage(s, defs, 'p3', DAY1)).toThrow('unfinished');
    for (const stage of ['learning', 'supported', 'recall'] as const) {
      s.passages.p0.stage = stage;
      expect(() => admitPassage(s, defs, 'p3', DAY1)).toThrow('unfinished');
    }
    s.passages.p0.stage = 'maintaining';
    expect(admitPassage(s, defs, 'p3', DAY1).passages.p3.stage).toBe('read');
  });

  test('ISC-16: one open target per first three unacquired chunks; acquired chunks release slots', () => {
    const s = learning();
    expect(openTargets(s, p).map(t => t.chunk)).toEqual([0, 1, 2]);
    const shown = serveTask(s, catalog, DAY1).state;
    for (const t of p.plan.targets.filter(t => t.chunk === 0)) {
      s.passages.p.targets[t.key] = { ...progress(shown, key(shown)), learnedAt: DAY1 };
    }
    expect(openTargets(s, p).map(t => t.chunk)).toEqual([1, 2, 3]);
    expect(openTargets(s, p)).toHaveLength(3);
  });

  test('ISC-16: one new passage per family day across decks and none after the allowance', () => {
    const defs = [definition('a', { deckId: 'one' }), definition('b', { deckId: 'two' }), definition('c', { startedBeforeActivation: true })];
    let s = admitPassage(createPractice(defs), defs, 'a', DAY1);
    expect(() => admitPassage(s, defs, 'b', DAY1)).toThrow('new passage');
    expect(admitPassage(s, defs, 'b', DAY2).passages.b.stage).toBe('read');
    s.days[dayKey(new Date(DAY1))].spentMs = s.allowanceMs;
    expect(() => admitPassage(s, defs, 'c', DAY1)).toThrow('allowance');
    expect(serveTask(s, defs, DAY1).stop?.reason).toBe('ten minutes done');
  });

  test('Review 1: pending maintaining recalls do not reserve an admission slot', () => {
    const defs = [definition('p', { startedBeforeActivation: true }),
      definition('second', { startedBeforeActivation: true }),
      definition('waiting', { startedBeforeActivation: true }),
      ...Array.from({ length: 4 }, (_, i) => definition(`due${i}`, {
        startedBeforeActivation: true, atFinalRung: true, dueAt: DAY1,
      }))];
    let s = createPractice(defs);
    s = admitPassage(s, defs, 'p', DAY1);
    s = admitPassage(s, defs, 'second', DAY1);
    s = serveTask(s, defs, DAY1).state;
    expect(s.current!.kind).toBe('recall');
    s = admitPassage(s, defs, 'waiting', DAY1 + 2000);
    s = answer(s, defs, 'miss', DAY1 + 3000).state;
    expect(Object.values(s.passages).filter(p => ['read', 'learning', 'supported', 'recall'].includes(p.stage))).toHaveLength(4);
    const next = serveTask(s, defs, DAY1 + 4000);
    expect(next.task!.kind).toBe('recall');
  });

  test('Review 1: three learning passages never starve twenty due recalls; failures exceed the admission cap', () => {
    const defs = [...Array.from({ length: 3 }, (_, i) => definition(`learning${i}`, { startedBeforeActivation: true })),
      definition('waiting', { startedBeforeActivation: true }), definition('new'),
      ...Array.from({ length: 20 }, (_, i) => definition(`due${i}`, {
        startedBeforeActivation: true, atFinalRung: true, dueAt: DAY1,
      }))];
    let s = createPractice(defs);
    for (const d of defs.slice(0, 3)) {
      s = admitPassage(s, defs, d.id, DAY1);
      s.passages[d.id].stage = 'learning';
    }
    for (let i = 0; i < 4; i++) {
      s = serveTask(s, defs, DAY1 + i * 90000).state;
      expect(s.current!.kind).toBe('recall');
      const id = s.current!.passageId;
      s = answer(s, defs, 'miss', DAY1 + (i + 1) * 90000).state;
      expect(s.passages[id].stage).toBe('supported');
      expect(Object.values(s.passages).filter(p => ['learning', 'supported', 'recall'].includes(p.stage))).toHaveLength(4 + i);
      expect(() => admitPassage(s, defs, 'waiting', DAY1 + (i + 1) * 90000)).toThrow('unfinished');
      expect(() => admitPassage(s, defs, 'new', DAY1 + (i + 1) * 90000)).toThrow('unfinished');
    }
    expect(serveTask(s, defs, DAY1 + 360000).task!.kind).toBe('target');
    s.days[dayKey(new Date(DAY1))].spentMs = s.allowanceMs;
    expect(serveTask(s, defs, DAY1 + 600000).stop).toEqual({ reason: 'ten minutes done', unservedDueRecalls: 16 });
  });

  test('Review 2: one unrested success at 23:50 cannot be learned at 00:05 or 07:45, but can at 07:51', () => {
    const night = at('2026-10-06T23:50:00-05:00');
    let s = learning(catalog, night - 1000);
    let first = '';
    for (let i = 0; i < 3; i++) {
      s = serveTask(s, catalog, night - 1000 + i * 2000).state;
      if (!i) first = key(s);
      s = answer(s, catalog, 'success', night + i * 2000).state;
    }
    expect(progress(s, first).successes).toBe(1);
    expect(progress(s, first).restedAt).toBeNull();
    expect(progress(s, first).lastAttemptAt).toBe(night);
    for (const clock of ['2026-10-07T00:05:00-05:00', '2026-10-07T07:45:00-05:00']) {
      expect(serveTask(s, catalog, at(clock)).stop?.reason).toBe('nothing ready');
    }
    const morning = at('2026-10-07T07:51:00-05:00');
    s = serveTask(s, catalog, morning).state;
    expect(key(s)).toBe(first);
    expect(s.current!.firstOfDay).toBe(true);
    expect(s.current!.cue).toBe(false);
    s = answer(s, catalog, 'success', morning + 1000).state;
    expect(progress(s, first).learnedAt).toBe(morning + 1000);
  });

  test('Review 2: supported and maintaining attempts also require eight hours across midnight', () => {
    const night = at('2026-10-06T23:50:00-05:00');
    for (const kind of ['supported', 'recall'] as const) {
      const defs = [definition('p', kind === 'recall' ? { startedBeforeActivation: true, atFinalRung: true, dueAt: night - 1000 } : {})];
      let s = kind === 'supported' ? learning(defs, night - 1000) : createPractice(defs);
      if (kind === 'supported') s.passages.p.stage = 'supported';
      s = serveTask(s, defs, night - 1000).state;
      expect(s.current!.kind).toBe(kind);
      s = answer(s, defs, kind === 'supported' ? 'miss' : 'success', night).state;
      for (const clock of ['2026-10-07T00:05:00-05:00', '2026-10-07T07:45:00-05:00']) {
        expect(serveTask(s, defs, at(clock)).task).toBeNull();
      }
      expect(serveTask(s, defs, at('2026-10-07T07:51:00-05:00')).task!.kind).toBe(kind);
    }
  });

  test('Review 3: target state is sparse and answer deltas do not grow with a 120-passage library', () => {
    const defs = [p, ...Array.from({ length: 119 }, (_, i) => definition(`unrelated${i}`))];
    const initial = createPractice(defs);
    expect(Object.values(initial.passages).every(p => Object.keys(p.targets).length === 0)).toBe(true);
    const before = revealTask(serveTask(learning(defs), defs, DAY1).state);
    expect(Object.keys(before.passages.p.targets)).toEqual([key(before)]);
    const result = answerTask(before, defs, 'success', DAY1 + 1000);
    const small = answerTask(revealTask(serveTask(learning(), catalog, DAY1).state), catalog, 'success', DAY1 + 1000);
    expect(JSON.stringify(result.event).length).toBe(JSON.stringify(small.event).length);
    expect(JSON.stringify(result.event).length).toBeLessThan(4096);
    expect(result.event.before).not.toHaveProperty('passages');
    expect(result.event.before).not.toHaveProperty('allowanceMs');
    expect(Object.keys(result.event.before.passage.targets)).toEqual([key(before)]);
    const restored = undoAnswer(JSON.parse(JSON.stringify(result.state)), JSON.parse(JSON.stringify(result.event)));
    expect({ ...restored, revision: before.revision }).toEqual(before);
  });

  test('Review 3: every answer kind undoes exactly using a passage delta and preserves unrelated state', () => {
    for (const kind of ['read', 'word', 'phrase', 'supported', 'recall'] as const) {
      for (const outcome of (kind === 'read' ? ['ready'] : ['success', 'miss', 'help']) as Answer[]) {
        const focus = definition('p', kind === 'phrase' ? { plan: definePassage({ id: 'p', text: 'Jesus wept.' }).plan }
          : kind === 'recall' ? { startedBeforeActivation: true, atFinalRung: true, dueAt: DAY1 } : {});
        const defs = [focus, definition('untouched')];
        let s = kind === 'read' || kind === 'recall' ? createPractice(defs) : learning(defs);
        if (kind === 'supported') s.passages.p.stage = 'supported';
        s = serveTask(s, defs, DAY1).state;
        if (outcome !== 'ready' && outcome !== 'help') s = revealTask(s);
        const before = structuredClone(s);
        const result = answerTask(s, defs, outcome, DAY1 + 1000);
        expect(result.event.before).not.toHaveProperty('passages');
        const restored = undoAnswer(JSON.parse(JSON.stringify(result.state)), JSON.parse(JSON.stringify(result.event)));
        expect({ ...restored, revision: before.revision }).toEqual(before);
        // A delta must not rewind a different passage or another day's totals.
        result.state.passages.untouched.stage = 'waiting';
        result.state.days['2026-10-05'] = { spentMs: 123, recallMs: 23, newPassages: [] };
        const separate = undoAnswer(result.state, result.event);
        expect(separate.passages.untouched.stage).toBe('waiting');
        expect(separate.days['2026-10-05'].spentMs).toBe(123);
      }
    }
  });

  test('Review 3: undo rolls back sparse unanswered navigation and auto-admission without copying the library', () => {
    for (const scenario of ['expired', 'admitted'] as const) {
      const defs = scenario === 'expired' ? catalog : [definition('p', {
        plan: definePassage({ id: 'p', text: 'Jesus wept.' }).plan,
      }), definition('waiting', { startedBeforeActivation: true })];
      const before = revealTask(serveTask(learning(defs), defs, DAY1).state);
      const accepted = answerTask(before, defs, 'success', DAY1 + 1000);
      let after = serveTask(accepted.state, defs, DAY1 + 2000).state;
      if (scenario === 'expired') {
        after = serveTask(after, defs, DAY2).state;
        after = serveTask(after, defs, DAY3).state;
      } else expect(after.passages.waiting.stage).toBe('read');
      const restored = undoAnswer(JSON.parse(JSON.stringify(after)), JSON.parse(JSON.stringify(accepted.event)));
      expect({ ...restored, revision: before.revision }).toEqual(before);
    }
  });

  test('activation stages and waiting admission use actual prior study, most recent first', () => {
    const defs = [definition('old', { startedBeforeActivation: true, lastStudiedAt: DAY1 - 10000 }),
      definition('recent', { startedBeforeActivation: true, lastStudiedAt: DAY1 - 1000 }),
      definition('new'), definition('learned', { startedBeforeActivation: true, atFinalRung: true, dueAt: DAY3 })];
    const s = createPractice(defs);
    expect(Object.values(s.passages).map(p => p.stage)).toEqual(['waiting', 'waiting', 'new', 'maintaining']);
    expect(serveTask(s, defs, DAY1).task?.passageId).toBe('recent');
    expect(s.passages.recent.stage).toBe('waiting');
  });

  test('all chunks acquired → supported; supported once daily → delayed recall → maintaining; failures return to support', () => {
    const defs = [definition('p', { startedBeforeActivation: true })];
    let s = learning(defs);
    let attempts = 0;
    while (s.passages.p.stage === 'learning' && attempts < 100) {
      s = serveTask(s, defs, DAY1 + attempts * 2000).state;
      s = answer(s, defs, 'success', DAY1 + attempts * 2000 + 1000).state;
      attempts++;
    }
    expect(attempts).toBe(defs[0].plan.targets.length);
    expect(s.passages.p.stage).toBe('supported');
    s = serveTask(s, defs, DAY1 + 300000).state;
    expect(s.current!.kind).toBe('supported');
    s = answer(s, defs, 'miss', DAY1 + 301000).state;
    expect(serveTask(s, defs, DAY1 + 302000).stop?.reason).toBe('nothing ready');
    s = serveTask(s, defs, DAY2).state;
    s = answer(s, defs, 'success', DAY2 + 1000).state;
    expect(s.passages.p.stage).toBe('recall');
    expect(serveTask(s, defs, DAY2 + 9 * 3600000).task).toBeNull();
    s = serveTask(s, defs, DAY3).state;
    expect(s.current!.kind).toBe('recall');
    const recall = answer(s, defs, 'success', DAY3 + 1000);
    expect(recall.state.passages.p.stage).toBe('maintaining');
    expect(recall.event.effect).toEqual({ kind: 'recall', passageId: 'p', rating: 3 });
    const due = [{ ...defs[0], dueAt: DAY3 + 86400000 }];
    expect(serveTask(recall.state, due, DAY3 + 10000).task).toBeNull();
    s = serveTask(recall.state, due, DAY3 + 86400000).state;
    expect(s.current!.kind).toBe('recall');
    const failed = answer(s, due, 'miss', DAY3 + 86401000);
    expect(failed.state.passages.p.stage).toBe('supported');
    expect(failed.event.effect).toEqual({ kind: 'recall', passageId: 'p', rating: 1 });
  });

  test('supported success at 23:59 gates recall through 07:00, then failed recall must earn support again', () => {
    const now = at('2026-10-06T23:58:59-05:00');
    let s = learning(catalog, now);
    s.passages.p.stage = 'supported';
    s = serveTask(s, catalog, now).state;
    s = answer(s, catalog, 'success', now + 1000).state;
    expect(serveTask(s, catalog, at('2026-10-07T07:00:00-05:00')).task).toBeNull();
    s = serveTask(s, catalog, at('2026-10-07T08:00:00-05:00')).state;
    expect(s.current!.kind).toBe('recall');
    s = answer(s, catalog, 'help', at('2026-10-07T08:00:01-05:00')).state;
    expect(s.passages.p.stage).toBe('supported');
    s = serveTask(s, catalog, at('2026-10-07T08:00:02-05:00')).state;
    expect(s.current!.kind).toBe('supported');
    s = answer(s, catalog, 'success', at('2026-10-07T08:00:03-05:00')).state;
    expect(serveTask(s, catalog, at('2026-10-07T20:00:00-05:00')).task).toBeNull();
  });

  test('due recalls lead up to 60%; learning gets the rest; stop reports unserved due recalls', () => {
    const defs = [...Array.from({ length: 20 }, (_, i) => definition(`due${i}`, {
      startedBeforeActivation: true, atFinalRung: true, dueAt: DAY1 - 1000,
    })), p];
    let s = createPractice(defs);
    let now = DAY1;
    for (let i = 0; i < 4; i++) {
      s = serveTask(s, defs, now).state;
      expect(s.current!.kind).toBe('recall');
      now += 90000;
      s = answer(s, defs, 'success', now).state;
    }
    s = serveTask(s, defs, now).state;
    expect(s.current!.kind).toBe('read');
    s = answer(s, defs, 'ready', now).state;
    for (let i = 0; i < 3; i++) {
      s = serveTask(s, defs, now).state;
      expect(s.current!.kind).toBe('target');
      now += 90000;
      s = answer(s, defs, 'success', now).state;
    }
    expect(serveTask(s, defs, now).stop).toEqual({ reason: 'ten minutes done', unservedDueRecalls: 16 });
  });

  test('either side borrows the allowance when the other has no eligible work', () => {
    const defs = Array.from({ length: 10 }, (_, i) => definition(`due${i}`, {
      startedBeforeActivation: true, atFinalRung: true, dueAt: DAY1 - 1000,
    }));
    let s = createPractice(defs);
    for (let i = 0; i < 7; i++) {
      s = serveTask(s, defs, DAY1 + i * 90000).state;
      expect(s.current!.kind).toBe('recall');
      s = answer(s, defs, 'success', DAY1 + (i + 1) * 90000).state;
    }
    expect(serveTask(s, defs, DAY1 + 630000).stop?.reason).toBe('ten minutes done');
    let lone = learning();
    lone.days[dayKey(new Date(DAY1))].spentMs = 400000;
    expect(serveTask(lone, catalog, DAY1).task?.kind).toBe('target');
  });

  test('answers charge min(90s, elapsed), reject invalid actions, and undo restores exact serializable state', () => {
    for (const outcome of ['success', 'miss', 'help'] as const) {
      let s = serveTask(learning(), catalog, DAY1).state;
      if (outcome !== 'help') s = revealTask(s);
      const before = JSON.stringify(s);
      const result = answerTask(s, catalog, outcome, DAY1 + 120000);
      expect(JSON.stringify(s)).toBe(before);
      expect(result.event.spentMs).toBe(90000);
      expect(result.state.days[dayKey(new Date(DAY1))].spentMs).toBe(90000);
      expect(result.event.effect).toBeNull();
      const restored = undoAnswer(JSON.parse(JSON.stringify(result.state)), JSON.parse(JSON.stringify(result.event)));
      expect(JSON.stringify({ ...restored, revision: s.revision })).toBe(before);
      expect(restored.revision).toBeGreaterThan(result.state.revision);
    }
    const s = serveTask(learning(), catalog, DAY1).state;
    expect(() => answerTask(s, catalog, 'success', DAY1 + 1000)).toThrow('reveal');
    expect(() => answerTask(s, catalog, 'ready', DAY1 + 1000)).toThrow('answer');
    expect(() => answerTask(s, catalog, 'help', DAY1 - 1)).toThrow('time');
    expect(() => answerTask(s, catalog, 'help', DAY2)).toThrow('day');
    expect(serveTask(s, catalog, DAY1 + 1000).state).toEqual(s);
    expect(serveTask(s, catalog, DAY2).task!.servedAt).toBe(DAY2);
  });

  test('read-through and recall effect intents undo exactly, with no persistence side effects', () => {
    for (const kind of ['read', 'recall'] as const) {
      const defs = [definition('p', kind === 'recall' ? { startedBeforeActivation: true, atFinalRung: true, dueAt: DAY1 } : {})];
      let s = serveTask(createPractice(defs), defs, DAY1).state;
      if (kind === 'recall') s = revealTask(s);
      const result = answerTask(s, defs, kind === 'read' ? 'ready' : 'success', DAY1 + 4500);
      expect(result.event.effect).toEqual({ kind: kind === 'read' ? 'read' : 'recall', passageId: 'p', rating: kind === 'read' ? 0 : 3 });
      const restored = undoAnswer(result.state, result.event);
      expect({ ...restored, revision: s.revision }).toEqual(s);
      expect(restored.revision).toBeGreaterThan(result.state.revision);
    }
  });

  test('undo after serving and revealing the next task restores the last answer’s exact domain state', () => {
    const before = revealTask(serveTask(learning(), catalog, DAY1).state);
    const accepted = answerTask(before, catalog, 'success', DAY1 + 1000);
    const advanced = revealTask(serveTask(accepted.state, catalog, DAY1 + 2000).state);
    const restored = undoAnswer(advanced, accepted.event);
    expect({ ...restored, revision: before.revision }).toEqual(before);
    expect(restored.revision).toBeGreaterThan(advanced.revision);
  });

  test('undo cannot mistake a replaced answer or an older answer for the newest one', () => {
    const before = revealTask(serveTask(learning(), catalog, DAY1).state);
    const first = answerTask(before, catalog, 'success', DAY1 + 1000);
    const restored = undoAnswer(first.state, first.event);
    const replacement = answerTask(restored, catalog, 'miss', DAY1 + 1000);
    expect(() => undoAnswer(replacement.state, first.event)).toThrow('newest');
    const next = revealTask(serveTask(replacement.state, catalog, DAY1 + 2000).state);
    const second = answerTask(next, catalog, 'success', DAY1 + 3000);
    expect(() => undoAnswer(second.state, replacement.event)).toThrow('newest');
    const back = undoAnswer(second.state, second.event);
    expect(() => undoAnswer(back, replacement.event)).not.toThrow();
  });
});
