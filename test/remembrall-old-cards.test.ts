// The old record stays out of the new study loop (P4b; ISC-122): in a house holding the
// old Remembrall's cards, schedules and answers, the new queue serves, answers, acts on, undoes and
// fits only the new store's live cards, and every old row stays exactly as it was.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { cardAction } from '../server/modules/scriptorium/study/actions.ts';
import { answer, answersOnLiveCards } from '../server/modules/scriptorium/study/answer.ts';
import { undoLast } from '../server/modules/scriptorium/study/undo.ts';
import { answerId, own, studyDeck, switchOn } from './fixtures/remembrall-answers.ts';
import { MAYA, at, later, makeDeck, makeVerse } from './fixtures/remembrall-study.ts';
import { populateEveryModule } from './fixtures/every-module.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OLD_TABLES = ['decks', 'deck_members', 'notes', 'cards', 'review_state', 'reviews', 'verse_state', 'scheduler_params', 'scheduler_prefs'];

/** Every row of every old Remembrall table, in rowid order, exactly as stored. */
function oldRecord(db: DB): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const table of OLD_TABLES) out[table] = db.query(`SELECT * FROM ${table} ORDER BY rowid`).values();
  return out;
}

describe('ISC-122 · every card studied after the switch is a new-store card; the old record is kept', () => {
  test('the queue, answers, actions, undo and the fit over a house with pre-switch answers', () => {
    const root = mkdtempSync(join(tmpdir(), 'burrow-remembrall-old-cards-'));
    roots.push(root);
    const db = openDb(join(root, 'house.sqlite'), allMigrations());
    populateEveryModule(db, join(root, 'export'));
    const oldCards = db.query<{ id: string }, []>('SELECT id FROM cards').all().map((r) => r.id);
    const oldAnswered = new Set(db.query<{ card_id: string }, []>('SELECT DISTINCT card_id FROM reviews').all().map((r) => r.card_id));
    expect(oldCards.length).toBeGreaterThan(0);
    expect(oldAnswered.size).toBeGreaterThan(0);
    const snapshot = oldRecord(db);
    expect(snapshot.reviews!.length).toBeGreaterThan(0);

    switchOn(db);
    const deckId = makeDeck(db, { name: 'After the switch', kind: 'verses', options: { newPerDay: 8 } });
    makeVerse(db, { deckId, reference: 'Psalm 23:1', position: 0, pile: { words: 3, whole: true, reversed: true } });
    makeVerse(db, { deckId, reference: 'Psalm 23:2', position: 1, pile: { words: 2, whole: true } });
    const noon = at('2026-02-10', '12:00:00');

    // Studied through the real answer path: no served card is an old card or has an old answer.
    const { served, clock } = studyDeck(db, MAYA, deckId, noon, (_, i) => (i % 5 === 0 ? 1 : 3), { stepMs: 30_000 });
    expect(served.length).toBeGreaterThan(8);
    for (const cardId of served) {
      expect(oldCards).not.toContain(cardId);
      expect(oldAnswered.has(cardId)).toBe(false);
      expect(db.query('SELECT 1 FROM scriptorium_cards WHERE id = ?').get(cardId)).not.toBeNull();
    }

    // An old card cannot be answered or acted on through the new loop, and nothing is written.
    const written = db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_answers').get()!.n;
    for (const old of oldCards.slice(0, 5)) {
      expect(() => answer(db, { answerId: answerId(), owner: MAYA, cardId: old, rating: 3, presser: own(MAYA), clock })).toThrow('no such card');
      expect(() => cardAction(db, { owner: MAYA, cardId: old, action: 'forget', presser: own(MAYA), clock })).toThrow('no such card');
    }
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM scriptorium_answers').get()!.n).toBe(written);

    // The fit's input: only answers on the new store's live cards, given after the switch.
    const live = answersOnLiveCards(db, MAYA, deckId);
    expect(live.length).toBe(served.length);
    for (const a of live) expect(oldCards).not.toContain(a.card_id);

    // Actions and undo, all the way down the stack: only new-store rows move.
    cardAction(db, { owner: MAYA, cardId: served[0]!, action: 'set_due', days: 3, presser: own(MAYA), clock });
    cardAction(db, { owner: MAYA, cardId: served[1]!, action: 'forget', presser: own(MAYA), clock: later(clock, 1000) });
    let undone = 0;
    while (undoLast(db, MAYA, later(clock, 2000))) undone += 1;
    // The stack holds the day's last thirty steps: the two actions and the last 28 answers.
    expect(undone).toBe(Math.min(served.length + 2, 30));
    const after = answersOnLiveCards(db, MAYA, deckId);
    expect(after.length).toBe(served.length - (undone - 2));
    for (const a of after) expect(a.undone_at).toBeNull();

    // The old record is exactly as it was.
    expect(oldRecord(db)).toEqual(snapshot);
    db.close();
  });
});
