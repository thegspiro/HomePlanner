import { afterEach, expect, test } from 'bun:test';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { effort, forecast, retention, shelf } from '../server/modules/scriptorium/stats.ts';
import { setPrefs } from '../server/modules/scriptorium/prefs.ts';
import { addGuidedRecords, RECORDS_AT } from './guided-records-fixture.ts';

const dbs: DB[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });
function setup() {
  const db = openDb(':memory:', allMigrations());
  dbs.push(db);
  const f = addGuidedRecords(db);
  db.query(`UPDATE verse_state SET state = 2, level = 1, due = ?, scheduled_days = 5, read_at = ? WHERE user_id = ?`)
    .run(RECORDS_AT.toISOString(), '2026-10-01T15:00:00.000Z', f.user);
  db.query('UPDATE review_state SET state = 2, due = ?, scheduled_days = 5 WHERE user_id = ?')
    .run(RECORDS_AT.toISOString(), f.user);
  return { db, ...f };
}

test('ISC-37 legacy forecast, shelf and widget include verses; retention is unchanged', () => {
  const f = setup();
  setPrefs(f.db, f.user, { guided_learning: false });
  const before = retention(f.db, f.user, 365, RECORDS_AT);
  expect(forecast(f.db, f.user, 7, RECORDS_AT)[0]!.due).toBe(7);
  expect(forecast(f.db, f.user, 7, RECORDS_AT)[0]!.household).toBe(7);
  expect(shelf(f.db, f.user).review).toBe(7);
  const widget = MODULES.find(module => module.id === 'scriptorium')!.widget!({ db: f.db, userId: f.user, today: RECORDS_AT } as any) as any;
  expect(widget.verses).toBe(6);
  expect(retention(f.db, f.user, 365, RECORDS_AT)).toEqual(before);
  expect(before.all).toMatchObject({ reviewed: 1, passed: 1 });
});

test('ISC-37 guided forecast schedules only recall and maintaining, shelf reports waiting separately', () => {
  const f = setup();
  expect(forecast(f.db, f.user, 7, RECORDS_AT)[0]).toMatchObject({ due: 3, household: 3 });
  expect(shelf(f.db, f.user)).toMatchObject({ review: 3, waiting: 1, learning: 2, new: 1 });
  // The stage is also derived correctly when no guided progress has ever been saved.
  f.db.query('DELETE FROM guided_passages WHERE user_id = ? AND note_id = ?').run(f.user, f.notes[4]!);
  expect(shelf(f.db, f.user)).toMatchObject({ waiting: 1 });
  f.db.query('UPDATE verse_state SET suspended = 1 WHERE user_id = ? AND note_id = ?').run(f.user, f.notes[3]!);
  expect(forecast(f.db, f.user, 7, RECORDS_AT)[0]!.due).toBe(2);
  f.db.query('DELETE FROM deck_members WHERE user_id = ?').run(f.user);
  expect(forecast(f.db, f.user, 7, RECORDS_AT)[0]!.due).toBe(0);
  expect(shelf(f.db, f.user).waiting).toBe(0);
});

test('ISC-37 guided practice adds effort minutes, never retention or duplicate recall minutes', () => {
  const f = setup();
  const before = retention(f.db, f.user, 365, RECORDS_AT);
  const today = effort(f.db, f.user, 7, RECORDS_AT).at(-1)!;
  expect(today.minutes).toBe(2.05);
  expect(today.reviews).toBe(0);
  f.db.query('UPDATE guided_days SET spent_ms = spent_ms + 60000, recall_ms = recall_ms + 30000').run();
  expect(effort(f.db, f.user, 7, RECORDS_AT).at(-1)!.minutes).toBe(3.05);
  expect(retention(f.db, f.user, 365, RECORDS_AT)).toEqual(before);
  // Recall already has a review. Adding its duration must not add it twice.
  f.db.query('UPDATE reviews SET undone_at = NULL WHERE id = ?').run(f.baseReview);
  expect(effort(f.db, f.user, 7, RECORDS_AT).at(-1)).toMatchObject({ minutes: 3.05, reviews: 1 });
});

test('ISC-37 guided recall retention counts the first daily verse grade across cards; ordinary history is unchanged', () => {
  const f = setup();
  const cards = f.db.query<{ id: string }, [string]>('SELECT id FROM cards WHERE note_id = ? ORDER BY ord').all(f.notes[3]!);
  expect(cards.length).toBeGreaterThan(1);
  const add = (card: string, when: string, guided: number | null) => f.db.query(`INSERT INTO reviews
    (card_id,user_id,rating,state_before,due_before,due_after,reviewed_at,duration_ms,level_before,guided_recall)
    VALUES (?,?,1,2,?,?,?,10000,1,?)`).run(card, f.user, when, when, when, guided);
  const before = retention(f.db, f.user, 365, RECORDS_AT);
  add(cards[1]!.id, '2026-10-05T16:00:00.000Z', 1);
  expect(retention(f.db, f.user, 365, RECORDS_AT)).toEqual(before);
  add(cards[1]!.id, '2026-10-06T15:00:00.000Z', 1);
  expect(retention(f.db, f.user, 365, RECORDS_AT).all).toMatchObject({ reviewed: 2, passed: 1 });
  // Unmarked old-style grades retain the exact existing card-based accounting.
  setPrefs(f.db, f.user, { guided_learning: false });
  add(cards[1]!.id, '2026-10-06T16:00:00.000Z', null);
  expect(retention(f.db, f.user, 365, RECORDS_AT).all).toMatchObject({ reviewed: 3, passed: 1 });
});

test('ISC-37 guided mature intervals follow the verse across templates and retired cards', () => {
  const f = setup();
  const card = f.db.query<{ id: string }, [string]>('SELECT id FROM cards WHERE note_id = ? ORDER BY ord DESC LIMIT 1').get(f.notes[3]!)!.id;
  f.db.query(`INSERT INTO reviews
    (card_id,user_id,rating,state_before,due_before,due_after,reviewed_at,duration_ms,level_before,guided_recall)
    VALUES (?,?,3,2,?,?,?,10000,1,1)`).run(card, f.user,
      '2026-11-01T15:00:00.000Z', '2026-12-01T15:00:00.000Z', '2026-11-01T15:00:00.000Z');
  const at = new Date('2026-11-02T15:00:00.000Z');
  expect(retention(f.db, f.user, 365, at).mature).toMatchObject({ reviewed: 1, passed: 1 });
  // The earlier recall's evidence keeps its verse identity after a mask edit retires its card.
  const prior = f.db.query<{ card_id: string }, [number]>('SELECT card_id FROM reviews WHERE id = ?').get(f.baseReview + 5)!;
  f.db.query('DELETE FROM cards WHERE id = ?').run(prior.card_id);
  expect(retention(f.db, f.user, 365, at).mature).toMatchObject({ reviewed: 1, passed: 1 });
});
