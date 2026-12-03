import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { fixture, rows, START, type Fixture } from './guided-harness.ts';
import { addMember, ensureVerseStates, gradeVerse, removeMember, saveNote, setPrefs, upsertDeck } from '../server/modules/scriptorium/index.ts';
import { verseLadder } from '../server/modules/scriptorium/verse-queue.ts';
import { guidedAnswer, guidedContinue, guidedStart, guidedReveal, loadGuided } from '../server/modules/scriptorium/guided/store.ts';
import { buildPassagePlan } from '../shared/guided-passage.ts';
import { waitingLine } from '../client/src/api.ts';

let f: Fixture;
beforeEach(() => {
  setSystemTime(new Date(START));
  f = fixture(3);
});
afterEach(() => {
  f.close();
  setSystemTime();
});
function advance(ms = 5000) {
  setSystemTime(new Date(Date.now() + ms));
}
function current() {
  let response = guidedStart(f.db, f.me);
  if (response.body.task?.phase === 'feedback') response = guidedContinue(f.db, f.me, response.body.revision);
  expect(response.status).toBe(200);
  return response.body;
}
function answer(outcome: 'ready' | 'success' | 'help') {
  let task = current();
  if (outcome === 'success') task = guidedReveal(f.db, f.me, task.revision).body;
  advance();
  const result = guidedAnswer(f.db, f.me, { revision: task.revision, key: crypto.randomUUID(), outcome });
  expect(result.status).toBe(200);
  return result.body;
}
async function act(note: string, action: string, days?: number) {
  const response = await f.call(`/verses/${note}/act`, 'POST', { action, days });
  expect(response.status).toBe(200);
  return response.body;
}
function state() {
  return loadGuided(f.db, f.me, new Date()).state;
}
function progress(note: string) {
  return f.db.query('SELECT * FROM guided_passages WHERE user_id = ? AND note_id = ?').get(f.me, note);
}
function guidedRows() {
  return ['guided_sessions', 'guided_passages', 'guided_days', 'guided_events', 'guided_barriers'].map(table => rows(f, table));
}

for (const action of ['suspend', 'bury']) {
  test(`ISC-30 ${action} hides an open task, rejects its stale answer and resumes progress`, async () => {
    f.enable();
    answer('ready');
    const open = current();
    const note = open.task!.passageId;
    const before = progress(note);
    await act(note, action);
    const parked = guidedRows();
    const stale = await f.call('/guided/answer', 'POST', { revision: open.revision, key: 'parked', outcome: 'help' });
    expect(stale.status).toBe(409);
    expect(guidedRows()).toEqual(parked);
    expect(current().task?.passageId).not.toBe(note);
    expect(progress(note)).toEqual(before);
    if (action === 'suspend') await act(note, 'unsuspend');
    else advance(86400000);
    expect(current().task?.passageId).toBe(note);
    expect(state().passages[note].stage).toBe('learning');
  });
}

test('ISC-30 due changes only due, and a maintaining passage becomes a due recall', async () => {
  gradeVerse(f.db, f.me, f.notes[0], 0);
  f.db.query('UPDATE verse_state SET level = 99, due = ? WHERE user_id = ? AND note_id = ?')
    .run('2027-01-01T00:00:00.000Z', f.me, f.notes[0]);
  f.enable();
  await act(f.notes[0], 'suspend');
  await act(f.notes[0], 'bury');
  const before = f.db.query<Record<string, unknown>, [string, string]>('SELECT * FROM verse_state WHERE user_id = ? AND note_id = ?').get(f.me, f.notes[0]);
  const guided = guidedRows();
  await act(f.notes[0], 'due');
  expect(f.db.query('SELECT * FROM verse_state WHERE user_id = ? AND note_id = ?').get(f.me, f.notes[0]))
    .toEqual({ ...before, due: new Date().toISOString() });
  expect(guidedRows()).toEqual(guided);
  await act(f.notes[0], 'unsuspend');
  advance(86400000);
  expect(current().task).toMatchObject({ passageId: f.notes[0], kind: 'recall' });
});

for (const bulk of [false, true]) {
  test(`ISC-30 ${bulk ? 'bulk forget is per-passage forget' : 'forget resets progress and keeps events'}`, async () => {
    f.enable();
    answer('ready');
    answer('help');
    const old = current();
    const events = rows(f, 'guided_events');
    const days = rows(f, 'guided_days');
    if (bulk) {
      const result = await f.call('/bulk', 'POST', { user: f.me, action: 'forget-deck', deck: 'guided-fixture' }, f.adult);
      expect(result.status).toBe(200);
    } else await act(f.notes[0], 'forget');
    const reset = state().passages[f.notes[0]];
    expect(reset).toMatchObject({ stage: 'new', placement: false, targets: {}, admittedAt: null });
    expect(rows(f, 'guided_events')).toEqual(events);
    expect(rows(f, 'guided_days')).toEqual(days);
    expect((await f.call('/guided/answer', 'POST', { revision: old.revision, key: 'forgotten', outcome: 'help' })).status).toBe(409);
    expect((await f.call('/undo', 'POST')).body.undone).toBeNull();
  });
}

test('ISC-30 leaving keeps progress, frees active slots and rejects the old task; rejoining resumes', async () => {
  for (const note of f.notes) {
    gradeVerse(f.db, f.me, note, 0);
    advance();
  }
  f.enable();
  // Persist three unfinished passages, then leave all three behind.
  for (let i = 0; i < 3; i++) {
    if (i > 0) advance(86400000);
    let attempts = 0;
    while (Object.values(state().passages).filter(p => p.admittedAt !== null).length <= i) {
      const task = current();
      expect(task.task).not.toBeNull();
      answer(task.task!.kind === 'read' ? 'ready' : 'help');
      expect(++attempts).toBeLessThan(30);
    }
  }
  const old = current();
  const before = rows(f, 'guided_passages');
  const deck = upsertDeck(f.db, 'Phase2b independent fixture');
  addMember(f.db, deck, f.me);
  const other = saveNote(f.db, deck, { kind: 'verse', reference: 'Independent 1:1', text: 'Remember these good and lovely words today.' });
  ensureVerseStates(f.db, f.me);
  removeMember(f.db, f.deck, f.me);
  expect((await f.call('/guided/answer', 'POST', { revision: old.revision, key: 'left', outcome: 'help' })).status).toBe(409);
  expect(current().task?.passageId).toBe(other);
  expect(rows(f, 'guided_passages').filter((row: any) => row.note_id !== other)).toEqual(before);
  removeMember(f.db, deck, f.me);
  addMember(f.db, f.deck, f.me);
  advance(86400000);
  expect(f.notes).toContain(current().task!.passageId);
});

test('ISC-30 mode off and on changes no guided row', () => {
  f.enable();
  answer('ready');
  answer('help');
  const before = guidedRows();
  setPrefs(f.db, f.me, { guided_learning: false });
  setPrefs(f.db, f.me, { guided_learning: true });
  expect(guidedRows()).toEqual(before);
});

test('ISC-30 a deck filter cannot bypass three globally active passages', () => {
  f.enable();
  const loaded = loadGuided(f.db, f.me, new Date());
  for (const note of f.notes) {
    const passage = loaded.state.passages[note];
    passage.stage = 'learning';
    passage.admittedAt = Date.now();
    f.db.query('INSERT INTO guided_passages (user_id, note_id, word_sequence, progress_json) VALUES (?, ?, ?, ?)')
      .run(f.me, note, loaded.defs.find(def => def.id === note)!.plan.wordSequence, JSON.stringify(passage));
  }
  const deck = upsertDeck(f.db, 'Phase2b fourth slot fixture');
  addMember(f.db, deck, f.me);
  const fourth = saveNote(f.db, deck, { kind: 'verse', reference: 'Fourth 1:1', text: 'These words must wait for their own turn.' });
  ensureVerseStates(f.db, f.me);
  expect(guidedStart(f.db, f.me, deck).body.task).toBeNull();
  expect(state().passages[fourth].stage).toBe('new');
});

for (const maintaining of [false, true]) {
  test(`ISC-31 ordered admission and waiting explanation share supported gate (${maintaining ? 'initial maintaining' : 'learning to supported'})`, () => {
    f.db.query('UPDATE decks SET learn_in_order = 1 WHERE id = ?').run(f.deck);
    gradeVerse(f.db, f.me, f.notes[0], 0);
    if (maintaining) f.db.query('UPDATE verse_state SET level = 99, due = ? WHERE user_id = ? AND note_id = ?')
      .run('2027-01-01T00:00:00Z', f.me, f.notes[0]);
    f.enable();
    if (!maintaining) {
      answer('ready');
      const loaded = state();
      expect(loaded.passages[f.notes[0]].stage).toBe('learning');
      const waiting = verseLadder(f.db, f.me).find(p => p.note_id === f.notes[1])!.waiting_for!;
      expect(waiting).toMatchObject({ note_id: f.notes[0], reason: 'supported' });
      expect(waitingLine(waiting)).toContain('with first letters');
      // Exhaust today's targets without learning them. Tomorrow is still gated.
      for (let i = 0; i < 20 && current().task; i++) answer('help');
      expect(state().passages[f.notes[1]].stage).toBe('new');
      advance(86400000);
      expect(verseLadder(f.db, f.me).find(p => p.note_id === f.notes[1])!.waiting_for?.reason).toBe('supported');
      const first = state().passages[f.notes[0]];
      first.stage = 'supported';
      first.supportedAttemptAt = Date.now();
      f.db.query('UPDATE guided_passages SET progress_json = ? WHERE user_id = ? AND note_id = ?')
        .run(JSON.stringify(first), f.me, f.notes[0]);
      f.db.query('UPDATE guided_sessions SET current_json = NULL WHERE user_id = ?').run(f.me);
    }
    expect(verseLadder(f.db, f.me).find(p => p.note_id === f.notes[1])!.waiting_for).toBeUndefined();
    expect(current().task).toMatchObject({ passageId: f.notes[1], kind: 'read' });
    answer('ready');
    const second = state().passages[f.notes[1]];
    second.stage = 'supported';
    second.supportedAttemptAt = Date.now();
    f.db.query('UPDATE guided_passages SET progress_json = ? WHERE user_id = ? AND note_id = ?')
      .run(JSON.stringify(second), f.me, f.notes[1]);
    expect(verseLadder(f.db, f.me).find(p => p.note_id === f.notes[2])!.waiting_for?.reason).toBe('tomorrow');
    expect(state().days[Object.keys(state().days).at(-1)!].newPassages).toEqual([f.notes[1]]);
  });
}

test('ISC-32 replacing all words resets targets but keeps the stage and rejects old tasks without earnings', async () => {
  f.enable();
  answer('ready');
  answer('help');
  const open = current();
  const beforeEvents = rows(f, 'guided_events');
  const days = rows(f, 'guided_days');
  const response = await f.call(`/notes/${f.notes[0]}`, 'PATCH', { text: 'Let these completely different words be remembered forever.' }, f.adult);
  expect(response.status).toBe(200);
  expect(state().passages[f.notes[0]].targets).toEqual({});
  expect((await f.call('/guided/answer', 'POST', { revision: open.revision, key: 'old-words', outcome: 'help' })).status).toBe(409);
  expect(rows(f, 'guided_events')).toEqual(beforeEvents);
  expect(rows(f, 'guided_days')).toEqual(days);
  expect(current().task?.kind).toBe('target');
});

test('ISC-32 punctuation-only edits preserve matching target keys and their progress', async () => {
  f.enable();
  answer('ready');
  answer('help');
  const before = state().passages[f.notes[0]];
  const text = f.db.query<{ text: string }, [string]>('SELECT text FROM notes WHERE id = ?').get(f.notes[0])!.text;
  const edited = text.replace(/\.$/, '!');
  expect(edited).not.toBe(text);
  expect(buildPassagePlan(edited).targets.map(t => t.key)).toEqual(buildPassagePlan(text).targets.map(t => t.key));
  expect((await f.call(`/notes/${f.notes[0]}`, 'PATCH', { text: edited }, f.adult)).status).toBe(200);
  expect(state().passages[f.notes[0]]).toEqual(before);
  expect(current().task).not.toBeNull();
});

for (const words of [false, true]) {
  test(`ISC-32 undo after ${words ? 'word replacement' : 'punctuation rechunking'} keeps current curriculum and undoes the newest answer`, async () => {
    const text = 'Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
    saveNote(f.db, f.deck, { kind: 'verse', reference: 'Fixture 0:1', text }, { id: f.notes[0] });
    f.enable();
    answer('ready');
    const passage = state().passages[f.notes[0]];
    passage.stage = 'supported';
    f.db.query('UPDATE guided_passages SET progress_json = ? WHERE user_id = ? AND note_id = ?')
      .run(JSON.stringify(passage), f.me, f.notes[0]);
    const accepted = answer('success');
    expect(accepted.task!.kind).toBe('supported');
    const edited = words ? text.replace('Alpha', 'Changed') : text.replace('charlie', 'charlie;');
    const oldKeys = buildPassagePlan(text).targets.map(target => target.key);
    expect(buildPassagePlan(edited).targets.map(target => target.key)).not.toEqual(oldKeys);
    expect((await f.call(`/notes/${f.notes[0]}`, 'PATCH', { text: edited }, f.adult)).status).toBe(200);
    const beforeUndo = state().passages[f.notes[0]];
    expect(beforeUndo.stage).toBe('recall');
    const undone = await f.call('/undo', 'POST');
    expect(undone.status).toBe(200);
    expect(undone.body.undone.event_id).toBe(accepted.eventId);
    expect(state().passages[f.notes[0]]).toEqual(beforeUndo);
  });
}

test('ISC-32 undo after rechunking restores a surviving target delta without restoring removed chunks', async () => {
  const text = 'Alpha bravo charlie delta echo foxtrot; golf hotel india juliet kilo lima';
  saveNote(f.db, f.deck, { kind: 'verse', reference: 'Fixture 0:1', text }, { id: f.notes[0] });
  f.enable();
  answer('ready');
  const open = current();
  const key = open.task!.targetKey!;
  const before = structuredClone(state().passages[f.notes[0]].targets[key]);
  const accepted = answer('help');
  const edited = text.replace('india', 'india;');
  expect(buildPassagePlan(edited).targets.map(target => target.key)).toContain(key);
  expect((await f.call(`/notes/${f.notes[0]}`, 'PATCH', { text: edited }, f.adult)).status).toBe(200);
  expect(state().passages[f.notes[0]].targets[key]!.misses).toBe(1);
  expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(accepted.eventId);
  expect(state().passages[f.notes[0]].targets[key]).toEqual(before);
  const keys = new Set(buildPassagePlan(edited).targets.map(target => target.key));
  expect(Object.keys(state().passages[f.notes[0]].targets).every(key => keys.has(key))).toBe(true);
});

for (const serveFresh of [false, true]) {
  test(`ISC-32 undo after a word round trip cannot resurrect reset targets (${serveFresh ? 'fresh task served' : 'no fresh task'})`, async () => {
    f.enable();
    answer('ready');
    const accepted = answer('help');
    const text = f.db.query<{ text: string }, [string]>('SELECT text FROM notes WHERE id = ?').get(f.notes[0])!.text;
    await f.call(`/notes/${f.notes[0]}`, 'PATCH', { text: 'Completely different words replace every former phrase.' }, f.adult);
    await f.call(`/notes/${f.notes[0]}`, 'PATCH', { text }, f.adult);
    if (serveFresh) {
      answer('help');
      current();
      expect((await f.call('/undo', 'POST')).status).toBe(200);
    }
    const fresh = structuredClone(state().passages[f.notes[0]]);
    expect(Object.keys(fresh.targets)).toHaveLength(serveFresh ? 1 : 0);
    for (const target of Object.values(fresh.targets)) {
      expect(target).toMatchObject({ totalShows: 1, successes: 0, misses: 0, learnedAt: null, lastAttemptAt: null });
    }
    expect((await f.call('/undo', 'POST')).body.undone.event_id).toBe(accepted.eventId);
    expect(state().passages[f.notes[0]]).toEqual(fresh);
  });
}

test('ISC-33 deleted note retains events; queue, undo and stats survive the orphan', async () => {
  f.enable();
  answer('ready');
  const accepted = answer('help');
  const events = rows(f, 'guided_events');
  expect((await f.call(`/notes/${f.notes[0]}`, 'DELETE', undefined, f.adult)).status).toBe(200);
  expect(rows(f, 'guided_events')).toEqual(events);
  expect(progress(f.notes[0])).toBeNull();
  expect((await f.call('/queue')).status).toBe(200);
  expect((await f.call('/stats')).status).toBe(200);
  const undone = await f.call('/undo', 'POST');
  expect(undone.status).toBe(200);
  expect(undone.body.undone.event_id).toBe(accepted.eventId);
  expect((await f.call('/undo', 'POST')).status).toBe(200);
  expect((await f.call('/undo', 'POST')).body.undone).toBeNull();
  expect(progress(f.notes[0])).toBeNull();
  expect(current().task?.passageId).not.toBe(f.notes[0]);
});
