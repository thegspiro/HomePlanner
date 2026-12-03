import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { fixture, rows, START, type Fixture } from './guided-harness.ts';
import { ensureStates, gradeVerse, prefsFor, saveNote, setPrefs } from '../server/modules/scriptorium/index.ts';
import { loadGuided } from '../server/modules/scriptorium/guided/store.ts';
import { deriveVerseState } from '../server/modules/scriptorium/verse-derive.ts';

let f: Fixture;
beforeEach(() => {
  setSystemTime(new Date(START));
  f = fixture(1);
});
afterEach(() => {
  f.close();
  setSystemTime();
});
function advance(ms = 5000) {
  setSystemTime(new Date(Date.now() + ms));
}
async function current() {
  let result = await f.call('/guided/start', 'POST', {});
  if (result.body.task?.phase === 'feedback') {
    result = await f.call('/guided/continue', 'POST', { revision: result.body.revision });
  }
  expect(result.status).toBe(200);
  return result.body;
}
async function answer(outcome: string) {
  let task = await current();
  if (outcome === 'success' || outcome === 'miss') {
    task = (await f.call('/guided/reveal', 'POST', { revision: task.revision })).body;
  }
  const before = loadGuided(f.db, f.me, new Date()).state;
  advance();
  const result = await f.call('/guided/answer', 'POST', {
    revision: task.revision, key: crypto.randomUUID(), outcome,
  });
  expect(result.status).toBe(200);
  return { before, result: result.body };
}
async function cardAnswer() {
  const note = saveNote(f.db, f.deck, { kind: 'basic', prompt: crypto.randomUUID(), text: 'Answer' });
  ensureStates(f.db, f.me);
  const card = f.db.query<{ id: string }, [string]>('SELECT id FROM cards WHERE note_id = ?').get(note)!;
  const result = await f.call('/review', 'POST', { card_id: card.id, rating: 3 });
  expect(result.status).toBe(200);
  return card.id;
}
function verse() {
  return f.db.query('SELECT * FROM verse_state WHERE note_id = ? AND user_id = ?').get(f.notes[0], f.me);
}
function activeReviews() {
  return f.db.query<{ id: number }, []>('SELECT id FROM reviews WHERE undone_at IS NULL ORDER BY id').all();
}

test('ISC-29 newest answer wins across cards and guided practice, even with mode off', async () => {
  f.enable();
  await answer('ready');
  const practiced = await answer('help');
  advance();
  const card = await cardAnswer();
  const guidedBefore = rows(f, 'guided_passages');
  expect((await f.call('/undo', 'POST')).body.undone.card_id).toBe(card);
  expect(rows(f, 'guided_passages')).toEqual(guidedBefore);
  setPrefs(f.db, f.me, { guided_learning: false });
  expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(practiced.result.eventId);
  const restored = loadGuided(f.db, f.me, new Date()).state;
  expect(restored.passages).toEqual(practiced.before.passages);
  expect(restored.days).toEqual(practiced.before.days);
  expect(restored.current).toEqual(practiced.before.current);
  expect(restored.attemptOrdinal).toBe(practiced.before.attemptOrdinal);
  expect(restored.revision).toBeGreaterThan(practiced.result.revision);
  expect(rows(f, 'guided_events').at(-1)).toMatchObject({ kind: 'undo', undo_of: practiced.result.eventId });
});

test('ISC-29 legacy-only undo selects the highest review id even when its timestamp is older', async () => {
  const newer = await cardAnswer();
  advance();
  const olderWithLargerId = await cardAnswer();
  f.db.query('UPDATE reviews SET reviewed_at = ? WHERE card_id = ? AND user_id = ?')
    .run(new Date(Date.parse(START) - 60000).toISOString(), olderWithLargerId, f.me);
  const reviews = f.db.query<{ id: number; reviewed_at: string }, [string]>(
    'SELECT id, reviewed_at FROM reviews WHERE user_id = ? ORDER BY id',
  ).all(f.me);
  expect(reviews).toHaveLength(2);
  expect(reviews[1]!.id).toBeGreaterThan(reviews[0]!.id);
  expect(Date.parse(reviews[1]!.reviewed_at)).toBeLessThan(Date.parse(reviews[0]!.reviewed_at));
  expect(prefsFor(f.db, f.me).guided_learning).toBe(false);
  expect(rows(f, 'guided_events')).toEqual([]);

  const undone = await f.call('/undo', 'POST');
  expect(undone.status).toBe(200);
  expect(undone.body.undone.card_id).toBe(olderWithLargerId);
  expect(f.db.query('SELECT undone_at FROM reviews WHERE id = ?').get(reviews[1]!.id))
    .toEqual({ undone_at: new Date().toISOString() });
  expect(f.db.query('SELECT undone_at FROM reviews WHERE id = ?').get(reviews[0]!.id))
    .toEqual({ undone_at: null });
  expect((await f.call('/undo', 'POST')).body.undone.card_id).toBe(newer);
});

test('ISC-29 cross-log time comparison uses the highest-id legacy candidate', async () => {
  f.enable();
  await answer('ready');
  const practiced = await answer('help');
  advance();
  const newer = await cardAnswer();
  advance();
  const olderWithLargerId = await cardAnswer();
  f.db.query('UPDATE reviews SET reviewed_at = ? WHERE card_id = ? AND user_id = ?')
    .run(START, olderWithLargerId, f.me);

  expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(practiced.result.eventId);
  expect(f.db.query('SELECT undone_at FROM reviews WHERE card_id = ? AND user_id = ?').get(newer, f.me))
    .toEqual({ undone_at: null });
  expect(f.db.query('SELECT undone_at FROM reviews WHERE card_id = ? AND user_id = ?').get(olderWithLargerId, f.me))
    .toEqual({ undone_at: null });
});

test('ISC-29 equal candidate timestamps prefer guided; legacy reviews retain id order', async () => {
  f.enable();
  await answer('ready');
  const practiced = await answer('help');
  const card = await cardAnswer();
  // Both sources answered at the same instant. Their ids are separate sequences.
  expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(practiced.result.eventId);
  expect((await f.call('/undo', 'POST')).body.undone.card_id).toBe(card);
  advance();
  const newer = await cardAnswer();
  setSystemTime(new Date(Date.now() - 1000));
  const olderWithLargerId = await cardAnswer();
  expect((await f.call('/undo', 'POST')).body.undone.card_id).toBe(olderWithLargerId);
  expect((await f.call('/undo', 'POST')).body.undone.card_id).toBe(newer);
});

test('ISC-29 restores rests, cue, day totals and later unanswered navigation exactly', async () => {
  f.enable();
  await answer('ready');
  let rested = false;
  for (let i = 0; i < 12; i++) {
    const attempt = await answer('help');
    const state = loadGuided(f.db, f.me, new Date()).state;
    const key = attempt.result.task.targetKey;
    if (state.passages[f.notes[0]].targets[key]?.restedAt === null) continue;
    rested = true;
    await current();
    expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(attempt.result.eventId);
    const restored = loadGuided(f.db, f.me, new Date()).state;
    expect(restored.passages).toEqual(attempt.before.passages);
    expect(restored.days).toEqual(attempt.before.days);
    expect(restored.lastAttempt).toEqual(attempt.before.lastAttempt);
    expect(restored.current).toEqual(attempt.before.current);
    break;
  }
  expect(rested).toBe(true);
});

for (const kind of ['read', 'recall'] as const) {
  test(`ISC-29 ${kind} undo marks its review and re-derives the verse atomically`, async () => {
    if (kind === 'recall') {
      gradeVerse(f.db, f.me, f.notes[0], 0);
      f.db.query('UPDATE verse_state SET level = 99 WHERE user_id = ?').run(f.me);
      advance(86400000);
    }
    f.enable();
    const attempt = await answer(kind === 'read' ? 'ready' : 'miss');
    const reviewsBefore = rows(f, 'reviews');
    const passagesBefore = rows(f, 'guided_passages');
    // A ledger write failure must roll back BOTH schedulers, not leave a half undo.
    f.db.exec("CREATE TRIGGER reject_guided_undo BEFORE INSERT ON guided_events WHEN NEW.kind = 'undo' BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
    expect((await f.call('/undo', 'POST')).status).toBe(500);
    expect(rows(f, 'reviews')).toEqual(reviewsBefore);
    expect(rows(f, 'guided_passages')).toEqual(passagesBefore);
    f.db.exec('DROP TRIGGER reject_guided_undo');
    expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(attempt.result.eventId);
    expect(f.db.query('SELECT undone_at FROM reviews WHERE id = ?').get(attempt.result.reviewId)).toEqual({ undone_at: new Date().toISOString() });
    const live = verse();
    expect(live).toEqual(deriveVerseState(f.db, f.notes[0], f.me));
    expect(loadGuided(f.db, f.me, new Date()).state.passages).toEqual(attempt.before.passages);
    expect(() => f.db.query('UPDATE guided_events SET spent_ms = 0').run()).toThrow('append-only');
    expect(() => f.db.query('DELETE FROM guided_events').run()).toThrow('append-only');
  });
}

test('ISC-29 forget is a barrier for guided answers and their paired reviews', async () => {
  const card = await cardAnswer();
  advance();
  f.enable();
  await answer('ready');
  await answer('help');
  const events = rows(f, 'guided_events');
  expect((await f.call(`/verses/${f.notes[0]}/act`, 'POST', { action: 'forget' })).status).toBe(200);
  expect((await f.call('/undo', 'POST')).body.undone.card_id).toBe(card);
  expect((await f.call('/undo', 'POST')).body.undone).toBeNull();
  expect(rows(f, 'guided_events')).toEqual(events);
  expect(activeReviews()).toHaveLength(1);
  expect(verse()).toMatchObject({ level: 0, read_at: null, reps: 0 });
  advance(86400000);
  const fresh = await answer('ready');
  expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(fresh.result.eventId);
  // The existing verse fold includes pre-forget reviews. This intentionally
  // preserves that legacy contract; the barrier governs answer eligibility.
  const afterUndo = verse();
  expect(afterUndo).toEqual(deriveVerseState(f.db, f.notes[0], f.me));
  expect((await f.call('/undo', 'POST')).body.undone).toBeNull();
});

test('ISC-29 undo rolls back a subsequent unanswered admission and its day counter', async () => {
  f.close();
  f = fixture(2);
  gradeVerse(f.db, f.me, f.notes[0], 0);
  f.db.query('UPDATE verse_state SET level = 99 WHERE user_id = ? AND note_id = ?').run(f.me, f.notes[0]);
  advance(86400000);
  f.enable();
  const recalled = await answer('success');
  expect((await current()).task).toMatchObject({ passageId: f.notes[1], kind: 'read' });
  expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(recalled.result.eventId);
  const restored = loadGuided(f.db, f.me, new Date()).state;
  expect(restored.days).toEqual(recalled.before.days);
  expect(restored.passages).toEqual(recalled.before.passages);
});

test('ISC-29 forget barrier survives note deletion and cannot expose older guided reviews', async () => {
  f.enable();
  await answer('ready');
  await answer('help');
  await f.call(`/verses/${f.notes[0]}/act`, 'POST', { action: 'forget' });
  expect((await f.call(`/notes/${f.notes[0]}`, 'DELETE', undefined, f.adult)).status).toBe(200);
  expect((await f.call('/undo', 'POST')).body.undone).toBeNull();
  expect(rows(f, 'guided_events')).toHaveLength(2);
  expect(activeReviews()).toHaveLength(1);
});

test('ISC-29 undo of another passage preserves forgotten answers time and reset state', async () => {
  f.close();
  f = fixture(2);
  for (const note of f.notes) {
    gradeVerse(f.db, f.me, note, 0);
    advance();
  }
  f.enable();
  const first = await answer('ready');
  const firstNote = first.result.task.passageId;
  await f.call(`/verses/${firstNote}/act`, 'POST', { action: 'bury' });
  const second = await answer('ready');
  const secondNote = second.result.task.passageId;
  expect(secondNote).not.toBe(firstNote);
  await f.call(`/verses/${secondNote}/act`, 'POST', { action: 'forget' });
  const reset = loadGuided(f.db, f.me, new Date()).state.passages[secondNote];
  expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(first.result.eventId);
  const restored = loadGuided(f.db, f.me, new Date()).state;
  expect(Object.values(restored.days).reduce((sum, day) => sum + day.spentMs, 0)).toBe(5000);
  expect(restored.passages[secondNote]).toEqual(reset);
});

for (const lane of ['member', 'member-agent', 'keeper', 'keeper-agent'] as const) {
  test(`ISC-29 ${lane} undo obeys targetUser and records attribution`, async () => {
    f.enable();
    const attempt = await answer('ready');
    const auth = lane === 'member' ? f.member : lane === 'keeper' ? f.adult
      : f.token(lane === 'member-agent' ? f.me : f.keeper, lane === 'keeper-agent');
    const route = lane.startsWith('keeper') ? `/undo?user=${f.me}` : '/undo';
    const response = await f.call(route, 'POST', undefined, auth as typeof f.member);
    expect(response.status).toBe(200);
    expect(response.body.undone.event_id).toBe(attempt.result.eventId);
    const audit = f.db.query<{ actor: string; meta: string; via: string | null }, []>(
      "SELECT actor, meta, via FROM audit_log WHERE action = 'scriptorium.undo' ORDER BY id DESC LIMIT 1",
    ).get()!;
    expect(audit).toBeDefined();
    expect(JSON.parse(audit.meta)).toEqual({ user: f.me });
    if (lane.endsWith('agent')) {
      const bound = f.db.query<{ user_id: string }, [string]>('SELECT user_id FROM agent_tokens WHERE id = ?')
        .get(audit.actor.slice('agent:'.length));
      expect(bound?.user_id).toBe(lane.startsWith('keeper') ? f.keeper : f.me);
    } else expect(audit.actor).toBe(`user:${lane === 'keeper' ? f.keeper : f.me}`);
    expect(audit.via).toBeNull();
    if (!lane.startsWith('keeper')) {
      expect((await f.call(`/undo?user=${f.other}`, 'POST', undefined, auth as typeof f.member)).status).toBe(403);
    }
  });
}
