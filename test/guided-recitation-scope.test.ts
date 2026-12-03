import { fixture, START, type Fixture } from './guided-harness.ts';
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { addMember, ensureStates, ensureVerseStates, saveNote, upsertDeck } from '../server/modules/scriptorium/index.ts';
import { guidedPlan, loadGuided } from '../server/modules/scriptorium/guided/store.ts';
import { dayKey } from '../server/modules/scriptorium/day.ts';
import { ONE_CORINTHIANS_10_31 } from './fixtures/family-verses.ts';

// 2026-11-12: Maya picked her Recitation deck and could not study it. Her
// other deck held all three unfinished slots, so the shared limits never let
// the in-order deck open a part, and Continue dropped the deck filter anyway.
// An in-order deck picked on its own now counts its own limits; an ordinary
// deck stays a filtered view of the one day (ISC-244).

let f: Fixture;
let rec: string;
let parts: string[];
beforeEach(() => {
  setSystemTime(new Date(START));
  f = fixture(4);
  // A name the family will never create, so its id never collides with a real deck.
  rec = upsertDeck(f.db, 'Scope probe in order');
  f.db.query('UPDATE decks SET learn_in_order = 1 WHERE id = ?').run(rec);
  addMember(f.db, rec, f.me);
  const v = ONE_CORINTHIANS_10_31;
  parts = [0, 1].map(i => saveNote(f.db, rec, { kind: 'verse', reference: `Probe part ${i}`, text: v.text, sort: i },
    { prepared: { masks: v.masks, extras: v.extras } }));
  ensureStates(f.db, f.me); ensureVerseStates(f.db, f.me);
  f.enable();
});
afterEach(() => { f.close(); setSystemTime(); });

const day = 86_400_000;
const q = (deck?: string) => (deck ? `?deck=${encodeURIComponent(deck)}` : '');

/** Practise the ordinary deck day by day (misses keep it unfinished) until it holds three unfinished passages. */
async function fillSlotsFromOrdinaryDeck() {
  for (let d = 0; d < 6; d++) {
    let v = (await f.call(`/guided/start${q(f.deck)}`, 'POST', {})).body;
    for (let step = 0; step < 40 && v.task; step++) {
      if (v.task.phase === 'feedback') {
        v = (await f.call(`/guided/continue${q(f.deck)}`, 'POST', { revision: v.revision })).body;
        continue;
      }
      const read = v.task.kind === 'read';
      if (!read && v.task.phase === 'question') v = (await f.call(`/guided/reveal${q(f.deck)}`, 'POST', { revision: v.revision })).body;
      setSystemTime(new Date(Date.now() + 5000));
      v = (await f.call(`/guided/answer${q(f.deck)}`, 'POST', { revision: v.revision, key: crypto.randomUUID(), outcome: read ? 'ready' : 'miss' })).body;
      if (read) break;
    }
    const { state, defs } = loadGuided(f.db, f.me, new Date());
    setSystemTime(new Date(Date.now() + day));
    if (defs.filter(x => x.deckId === f.deck && state.passages[x.id]!.stage !== 'new').length >= 3) break;
  }
  const { state, defs } = loadGuided(f.db, f.me, new Date());
  const unfinished = defs.filter(d => d.deckId === f.deck && ['read', 'learning', 'supported'].includes(state.passages[d.id]!.stage));
  expect(unfinished).toHaveLength(3);
}

test('an in-order deck opens its first part even when another deck holds every shared slot', async () => {
  await fillSlotsFromOrdinaryDeck();
  // The shared view still says no room: the everything session is unchanged.
  const everything = guidedPlan(f.db, f.me, new Date());
  expect(everything.preview?.passageId === parts[0] && everything.preview.kind === 'read').toBe(false);
  // Picked on its own, the recitation has work: its first part.
  const scoped = guidedPlan(f.db, f.me, new Date(), rec);
  expect(scoped.workCount).toBeGreaterThan(0);
  expect(scoped.preview?.passageId).toBe(parts[0]);
  expect(scoped.preview?.kind).toBe('read');
});

test('a recitation session stays on its deck through answer and Continue, and the day records the admission', async () => {
  await fillSlotsFromOrdinaryDeck();
  const before = loadGuided(f.db, f.me, new Date()).state.days[dayKey(new Date())];
  let v = (await f.call(`/guided/start${q(rec)}`, 'POST', {})).body;
  expect(v.task?.passageId).toBe(parts[0]);
  expect(v.task?.kind).toBe('read');
  setSystemTime(new Date(Date.now() + 5000));
  v = (await f.call(`/guided/answer${q(rec)}`, 'POST', { revision: v.revision, key: crypto.randomUUID(), outcome: 'ready' })).body;
  // Several steps on: every task served comes from the recitation, never the other deck.
  for (let step = 0; step < 4; step++) {
    const next = await f.call(`/guided/continue${q(rec)}`, 'POST', { revision: v.revision });
    expect(next.status).toBe(200);
    v = next.body;
    if (!v.task) break;
    expect(parts).toContain(v.task.passageId);
    if (v.task.kind !== 'read') {
      v = (await f.call(`/guided/reveal${q(rec)}`, 'POST', { revision: v.revision })).body;
    }
    setSystemTime(new Date(Date.now() + 5000));
    v = (await f.call(`/guided/answer${q(rec)}`, 'POST', { revision: v.revision, key: crypto.randomUUID(), outcome: v.task.kind === 'read' ? 'ready' : 'success' })).body;
  }
  const after = loadGuided(f.db, f.me, new Date()).state.days[dayKey(new Date())]!;
  // The person's real day: the recitation's admission added, the minutes counted.
  expect(after.newPassages).toEqual([...(before?.newPassages ?? []), parts[0]]);
  expect(after.spentMs).toBeGreaterThan(before?.spentMs ?? 0);
});

test('an ordinary deck is still a filtered view: picking it never opens a new passage past the shared slots', async () => {
  await fillSlotsFromOrdinaryDeck();
  const scoped = guidedPlan(f.db, f.me, new Date(), f.deck);
  expect(scoped.preview?.passageId === f.notes[3] && scoped.preview.kind === 'read').toBe(false);
});

test('a recitation picked on its own stops at its own minutes, not the other deck\'s', () => {
  const spend = (note: string, n: number) => {
    for (let i = 0; i < n; i++) {
      f.db.query(`INSERT INTO guided_events (user_id, note_id, idempotency_key, kind, answered_at, spent_ms, delta_json, receipt_json)
        VALUES (?, ?, ?, 'answer', ?, 90000, '{}', '{"kind":"target"}')`).run(f.me, note, crypto.randomUUID(), new Date().toISOString());
    }
  };
  // Ten minutes on the ordinary deck leave the recitation's own minutes untouched.
  spend(f.notes[0]!, 7);
  expect(guidedPlan(f.db, f.me, new Date(), rec).stop?.reason).not.toBe('ten minutes done');
  // Ten minutes on the recitation itself end its day.
  spend(parts[0]!, 7);
  expect(guidedPlan(f.db, f.me, new Date(), rec).stop?.reason).toBe('ten minutes done');
});

test('the recitation screen shows its own minutes used', () => {
  f.db.query(`INSERT INTO guided_events (user_id, note_id, idempotency_key, kind, answered_at, spent_ms, delta_json, receipt_json)
    VALUES (?, ?, ?, 'answer', ?, 90000, '{}', '{"kind":"target"}')`).run(f.me, f.notes[0]!, crypto.randomUUID(), new Date().toISOString());
  f.db.query('INSERT OR REPLACE INTO guided_days (user_id, day, spent_ms, recall_ms, new_passages_json) VALUES (?, ?, 90000, 0, ?)')
    .run(f.me, dayKey(new Date()), '[]');
  expect(guidedPlan(f.db, f.me, new Date()).spentMs).toBe(90000);
  expect(guidedPlan(f.db, f.me, new Date(), rec).spentMs).toBe(0);
});

test('undo after a recitation part opens keeps the other deck\'s admission in the day (review blocker)', async () => {
  const { undoLast } = await import('../server/modules/scriptorium/queue.ts');
  // Today the ordinary deck admits a passage and she reads it.
  let v = (await f.call(`/guided/start${q(f.deck)}`, 'POST', {})).body;
  expect(v.task?.kind).toBe('read');
  const ordinary = v.task.passageId as string;
  setSystemTime(new Date(Date.now() + 5000));
  v = (await f.call(`/guided/answer${q(f.deck)}`, 'POST', { revision: v.revision, key: crypto.randomUUID(), outcome: 'ready' })).body;
  // Continue inside the recitation: its first part opens.
  v = (await f.call(`/guided/continue${q(rec)}`, 'POST', { revision: v.revision })).body;
  expect(v.task?.passageId).toBe(parts[0]);
  const today = () => loadGuided(f.db, f.me, new Date()).state.days[dayKey(new Date())]!;
  expect(today().newPassages).toEqual([ordinary, parts[0]]);
  // Undo the ordinary read: the recitation's opening rolls back, the ordinary admission stays.
  setSystemTime(new Date(Date.now() + 1000));
  undoLast(f.db, f.me);
  expect(today().newPassages).toEqual([ordinary]);
});

test('minutes on a recitation part still count after that part is suspended', () => {
  for (let i = 0; i < 7; i++) {
    f.db.query(`INSERT INTO guided_events (user_id, note_id, idempotency_key, kind, answered_at, spent_ms, delta_json, receipt_json)
      VALUES (?, ?, ?, 'answer', ?, 90000, '{}', '{"kind":"target"}')`).run(f.me, parts[0]!, crypto.randomUUID(), new Date().toISOString());
  }
  f.db.query('UPDATE verse_state SET suspended = 1 WHERE note_id = ? AND user_id = ?').run(parts[0]!, f.me);
  expect(guidedPlan(f.db, f.me, new Date(), rec).stop?.reason).toBe('ten minutes done');
});

test('the answer response already counts the minutes of the answer it saved', async () => {
  let v = (await f.call(`/guided/start${q(rec)}`, 'POST', {})).body;
  expect(v.task?.passageId).toBe(parts[0]);
  setSystemTime(new Date(Date.now() + 30_000));
  v = (await f.call(`/guided/answer${q(rec)}`, 'POST', { revision: v.revision, key: crypto.randomUUID(), outcome: 'ready' })).body;
  expect(v.spentMs).toBe(30_000);
});
