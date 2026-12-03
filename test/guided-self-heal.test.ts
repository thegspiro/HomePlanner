import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { fixture, rows, START, type Fixture } from './guided-harness.ts';
import { loadGuided, guidedStart } from '../server/modules/scriptorium/guided/store.ts';
import { createPractice, definePassage, openTargets, servablePassages, serveTask, type PassageProgress } from '../server/modules/scriptorium/guided/rules.ts';
import { ONE_CORINTHIANS_10_31 } from './fixtures/family-verses.ts';

let f: Fixture;
afterEach(() => { f?.close(); setSystemTime(); });
const SHORTENED = 'Whether therefore ye eat or drink, or whatsoever ye do';
const learned = () => ({ day: '2026-10-05', shows: 1, totalShows: 4, successes: 1, misses: 0,
  firstSuccessDay: '2026-10-04', cueDay: null, carryCue: false, restedAt: null,
  learnedAt: Date.parse('2026-10-05T15:00:00Z'), lastAttemptAt: Date.parse('2026-10-05T15:00:00Z'), lastAttemptOrdinal: 1 });
function setup(count = 1) {
  setSystemTime(new Date(START)); f = fixture(count); f.enable();
  const loaded = loadGuided(f.db, f.me, new Date());
  const p = loaded.state.passages[f.notes[0]];
  p.stage = 'learning'; p.admittedAt = Date.now() - 86400000;
  p.targets = Object.fromEntries(loaded.defs[0].plan.targets.filter(t => t.kind === 'phrase' && t.chunk < 2)
    .map(t => [t.key, learned()]));
  f.db.query('INSERT INTO guided_passages (user_id, note_id, word_sequence, progress_json) VALUES (?, ?, ?, ?)')
    .run(f.me, f.notes[0], loaded.defs[0].plan.wordSequence, JSON.stringify(p));
  return p;
}

test('W4 / ISC-32: Dad removes the unlearned last clause; learned phrases advance to a servable first-letter task', async () => {
  const before = setup();
  const events = rows(f, 'guided_events'), days = rows(f, 'guided_days');
  expect(loadGuided(f.db, f.me, new Date()).defs[0].plan.chunks).toHaveLength(3);
  expect(guidedStart(f.db, f.me).body.task?.kind).toBe('target');
  const edit = await f.call(`/notes/${f.notes[0]}`, 'PATCH', { text: SHORTENED }, f.adult);
  expect(edit.status).toBe(200);
  const loaded = loadGuided(f.db, f.me, new Date());
  expect(loaded.defs[0].plan.chunks).toHaveLength(2);
  expect(loaded.state.passages[f.notes[0]]).toEqual({ ...before, stage: 'supported' });
  expect(loaded.state.current).toBeNull();
  expect(servablePassages(loaded.state, loaded.defs, Date.now())).toEqual(f.notes);
  const started = guidedStart(f.db, f.me).body;
  expect(started.workCount).toBe(1); expect(started.task?.kind).toBe('supported');
  expect(started.task?.positions).toEqual(loaded.defs[0].plan.words.map(() => 'first-letter'));
  expect(rows(f, 'guided_events')).toEqual(events); expect(rows(f, 'guided_days')).toEqual(days);
});

for (const action of ['start', 'finish']) test(`W4 / ISC-45: stored completed learning rows project as supported without GET writes and heal on ${action}`, async () => {
  setup();
  // Reproduce a row written before the fix, bypassing the edit hook itself.
  f.db.query('UPDATE notes SET text = ? WHERE id = ?').run(SHORTENED, f.notes[0]);
  const tables = ['guided_sessions', 'guided_days', 'guided_passages', 'guided_events'];
  const before = tables.map(table => JSON.stringify(rows(f, table)));
  for (const path of ['/guided/current', '/queue', '/queue?cards=1']) {
    const response = await f.call(path);
    expect(response.status).toBe(200);
    const view = path.startsWith('/queue') ? response.body.guided : response.body;
    expect(view.workCount).toBe(1); expect(view.task).toBeNull(); expect(view.revision).toBeNull();
    expect(view.preview.kind).toBe('supported');
    expect(tables.map(table => JSON.stringify(rows(f, table)))).toEqual(before);
  }
  const saved = await f.call(`/guided/${action}`, 'POST', {});
  expect(saved.status).toBe(200);
  expect(loadGuided(f.db, f.me, new Date()).state.passages[f.notes[0]].stage).toBe('supported');
  expect(JSON.stringify(rows(f, 'guided_events'))).toBe(before[3]);
  expect(JSON.stringify(rows(f, 'guided_days'))).toBe(before[1]);
  if (action === 'start') expect(saved.body.task.kind).toBe('supported');
});

test('W4: completion self-heals in pure serving and counting, keeps its occupied slot, and opens the next ordered part', () => {
  const now = Date.parse(START);
  const defs = Array.from({ length: 5 }, (_, i) => definePassage({ id: `${i}`, text: SHORTENED,
    startedBeforeActivation: true, ...(i === 1 ? { previousId: '0' } : {}) }));
  const state = createPractice(defs);
  state.passages['0'].stage = 'learning';
  state.passages['0'].targets = Object.fromEntries(defs[0].plan.targets.filter(t => t.kind === 'phrase').map(t => [t.key, learned()]));
  const before = structuredClone(state);
  expect(openTargets(state, defs[0])).toEqual([]);
  expect(servablePassages(state, defs, now)).toEqual(['0', '1', '2']);
  const served = serveTask(state, defs, now);
  expect(served.task?.kind).toBe('supported'); expect(served.task?.passageId).toBe('0');
  expect(served.state.passages['0'].stage).toBe('supported');
  expect(state).toEqual(before);
});

test('W4: a buried completed predecessor still opens the next ordered part consistently in GET and POST', async () => {
  setup(2);
  f.db.query('UPDATE notes SET text = ? WHERE id = ?').run(SHORTENED, f.notes[0]);
  f.db.query('UPDATE decks SET learn_in_order = 1 WHERE id = ?').run(f.deck);
  f.db.query('UPDATE verse_state SET buried_on = ? WHERE note_id = ? AND user_id = ?').run('2026-10-06', f.notes[0], f.me);
  const before = JSON.stringify(rows(f, 'guided_passages'));
  const queue = (await f.call('/queue')).body;
  expect(queue.guided.workCount).toBe(1);
  expect(queue.guided.preview.passageId).toBe(f.notes[1]);
  expect(JSON.stringify(rows(f, 'guided_passages'))).toBe(before);
  const started = guidedStart(f.db, f.me).body;
  expect(started.task?.passageId).toBe(f.notes[1]); expect(started.task?.kind).toBe('read');
  expect(loadGuided(f.db, f.me, new Date()).state.passages[f.notes[0]].stage).toBe('supported');
});

test('W4 / ISC-32: self-healing never promotes unfinished or empty plans and never demotes later stages', () => {
  const now = Date.parse(START);
  const def = definePassage({ id: 'verse', text: ONE_CORINTHIANS_10_31.text });
  const state = createPractice([def]);
  const p = state.passages.verse;
  p.targets = Object.fromEntries(def.plan.targets.filter(t => t.kind === 'phrase' && t.chunk < 2).map(t => [t.key, learned()]));
  for (const stage of ['learning', 'supported', 'recall', 'maintaining'] as PassageProgress['stage'][]) {
    p.stage = stage;
    const served = serveTask(state, [def], now);
    expect(served.state.passages.verse.stage).toBe(stage);
    if (stage === 'learning') expect(served.task?.kind).toBe('target');
  }
  const empty = definePassage({ id: 'empty', text: '' });
  const emptyState = createPractice([empty]); emptyState.passages.empty.stage = 'learning';
  expect(serveTask(emptyState, [empty], now).state.passages.empty.stage).toBe('learning');
  expect(servablePassages(emptyState, [empty], now)).toEqual([]);
});
