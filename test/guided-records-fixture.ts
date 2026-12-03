import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DB } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { createUser } from '../server/auth.ts';
import { addMember, ensureStates, ensureVerseStates, saveNote, setPrefs, upsertDeck } from '../server/modules/scriptorium/index.ts';
import { createPractice, definePassage, serveTask, answerTask, revealTask } from '../server/modules/scriptorium/guided/rules.ts';

export const RECORDS_PERSON = 'ZZZ guided records person 9f41c28';
export const RECORDS_DECK = 'ZZZ guided records deck 9f41c28';
export const RECORDS_AT = new Date('2026-10-06T15:00:00.000Z');
export const GUIDED_TABLES = ['guided_sessions', 'guided_passages', 'guided_days', 'guided_events', 'guided_barriers'] as const;

/** Only synthetic rows; safe to add to a disposable restore of any nightly export. */
export function addGuidedRecords(db: DB) {
  const user = createUser(db, { name: `${RECORDS_PERSON} before rename`, username: 'zzz.guided.records.x9f41c28',
    role: 'member', auth_kind: 'password', glyph: 'x' }).id;
  db.query('UPDATE users SET name = ? WHERE id = ?').run(RECORDS_PERSON, user);
  const deck = upsertDeck(db, RECORDS_DECK);
  addMember(db, deck, user);
  const text = 'Silver branches shelter quiet gardens; morning sunlight warms the winding pathway.';
  const notes = Array.from({ length: 7 }, (_, sort) => saveNote(db, deck,
    { kind: 'verse', reference: 'ZZZ duplicate reference 9f41c28', text, sort },
    { prepared: { masks: [[0], [0, 1]], extras: null } }));
  // A non-verse sharing the mirror key catches accidental use of verse-only ordinals.
  const cardNote = saveNote(db, deck, { kind: 'basic', prompt: 'ZZZ duplicate reference 9f41c28', text: 'ZZZ answer', sort: -1 });
  ensureStates(db, user, RECORDS_AT);
  ensureVerseStates(db, user, RECORDS_AT);
  setPrefs(db, user, { guided_learning: true, guided_minutes: 13 });
  const defs = notes.map(id => definePassage({ id, deckId: deck, text }));
  let state = serveTask(createPractice(defs), defs, RECORDS_AT.getTime()).state;
  const read = answerTask(state, defs, 'ready', RECORDS_AT.getTime() + 10000);
  state = serveTask(read.state, defs, RECORDS_AT.getTime() + 20000).state;
  const help = answerTask(state, defs, 'help', RECORDS_AT.getTime() + 50000);
  state = serveTask(help.state, defs, RECORDS_AT.getTime() + 60000).state;
  state = revealTask(state);
  const undone = answerTask(state, defs, 'success', RECORDS_AT.getTime() + 80000);
  // Persist an in-flight revealed question alongside help, a cue and a rest.
  const progress = state.passages[notes[0]!];
  const target = Object.values(progress.targets)[0]!;
  target.cueDay = '2026-10-06';
  target.carryCue = true;
  target.restedAt = RECORDS_AT.getTime() + 50000;
  target.misses = 2;
  state.current!.cue = true;
  for (const [index, stage] of ['supported', 'recall', 'maintaining', 'waiting', 'new'].entries()) {
    Object.assign(state.passages[notes[index + 1]!], { stage,
      admittedAt: index < 3 ? RECORDS_AT.getTime() - 86400000 : null,
      supportedSuccessAt: index === 1 ? RECORDS_AT.getTime() - 86400000 : null });
  }
  for (const id of notes) {
    db.query('INSERT INTO guided_passages (user_id,note_id,word_sequence,progress_json) VALUES (?,?,?,?)')
      .run(user, id, defs[0]!.plan.wordSequence, JSON.stringify(state.passages[id]));
  }
  db.query(`INSERT INTO guided_sessions
    (user_id,revision,last_answer_revision,attempt_ordinal,last_attempt_json,current_json,finished) VALUES (?,?,?,?,?,?,?)`)
    .run(user, state.revision, state.lastAnswerRevision, state.attemptOrdinal,
      JSON.stringify(state.lastAttempt), JSON.stringify(state.current), 0);
  db.query('INSERT INTO guided_days (user_id,day,spent_ms,recall_ms,new_passages_json) VALUES (?,?,?,?,?)')
    .run(user, '2026-10-06', 123000, 33000, JSON.stringify([notes[0], notes[6]]));

  // Sparse and out-of-time-order review ids must survive without changing replay order.
  const baseReview = db.query<{ id: number }, []>('SELECT COALESCE(MAX(id),0) + 100 AS id FROM reviews').get()!.id;
  const review = (id: number, note: string, stamp: string, undoneAt: string | null) => {
    const card = db.query<{ id: string }, [string]>('SELECT id FROM cards WHERE note_id = ? ORDER BY ord LIMIT 1').get(note)!.id;
    db.query(`INSERT INTO reviews (id,card_id,user_id,rating,state_before,due_before,due_after,reviewed_at,duration_ms,level_before,guided_recall,undone_at)
      VALUES (?,?,?,3,2,?,?,?,33000,1,1,?)`)
      .run(id, card, user, RECORDS_AT.toISOString(), '2026-10-09T15:00:00.000Z', stamp, undoneAt);
  };
  review(baseReview + 5, notes[3]!, '2026-10-05T15:00:00.000Z', null);
  review(baseReview, notes[6]!, '2026-10-06T15:01:00.000Z', '2026-10-06T15:02:00.000Z');
  const baseEvent = db.query<{ id: number }, []>('SELECT COALESCE(MAX(id),0) + 10 AS id FROM guided_events').get()!.id;
  const event = (id: number, note: string, delta: unknown, reviewId: number | null, kind = 'answer', undoOf: number | null = null) => {
    db.query(`INSERT INTO guided_events (id,user_id,note_id,idempotency_key,kind,undo_of,answered_at,spent_ms,review_id,delta_json,receipt_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, user, note, `zzz-record-${id}`, kind, undoOf,
      '2026-10-06T15:01:20.000Z', kind === 'undo' ? 0 : 20000, reviewId, JSON.stringify(delta),
      JSON.stringify(kind === 'undo' ? { undoOf } : { eventId: id, reviewId, passageId: note, outcome: 'help', spentMs: 20000 }));
  };
  event(baseEvent, notes[0]!, help.event, null);
  event(baseEvent + 1, notes[0]!, undone.event, null);
  event(baseEvent + 2, notes[0]!, {}, null, 'undo', baseEvent + 1);
  const orphanDelta = structuredClone(read.event);
  orphanDelta.before.passageId = notes[6]!;
  orphanDelta.before.current.passageId = notes[6]!;
  orphanDelta.effect!.passageId = notes[6]!;
  event(baseEvent + 3, notes[6]!, orphanDelta, baseReview);
  event(baseEvent + 4, notes[3]!, { ...read.event, effect: { kind: 'recall', passageId: notes[3], rating: 3 } }, baseReview + 5);
  db.query('INSERT INTO guided_barriers (user_id,note_id,through_event_id,content_through_event_id) VALUES (?,?,?,?)')
    .run(user, notes[5]!, baseEvent + 2, baseEvent + 1);
  db.query('INSERT INTO guided_barriers (user_id,note_id,through_event_id) VALUES (?,?,?)')
    .run(user, notes[6]!, baseEvent + 3);
  db.query('DELETE FROM notes WHERE id = ?').run(notes[6]!);
  return { user, deck, notes, cardNote, baseReview, baseEvent };
}

export function exportRecords(db: DB, dir: string) {
  const files = collectExport(db);
  for (const file of files) {
    const path = join(dir, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content ?? '');
  }
  return files;
}
