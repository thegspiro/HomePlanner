// Editing keeps every schedule (P7a; ISC-121): editing a verse's text or a card, reordering
// verses, or restoring an export deletes no card and changes no (card, person) schedule row, except a
// card the editor explicitly deleted. The old store's `saveNote` deleted the cards outside the new mask
// set, and the old restore ran through it (`scriptorium/index.ts:371-378`, `:3299-3308`); the new store
// marks a vanished cloze number empty instead and never deletes on an edit.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { SAM, LEO, MAYA, ALEX, NORA, routeHouse } from './fixtures/remembrall-routes.ts';
import { allStates, changedRows, grade } from './fixtures/remembrall-answers.ts';
import { makeDeck } from './fixtures/remembrall-study.ts';
import { buildPile } from '../server/modules/scriptorium/study/pile.ts';
import { deckQueue } from '../server/modules/scriptorium/study/queue.ts';
import { todayOf, type Rating, type SchedClock } from '../server/modules/scriptorium/study/sched.ts';
import { cardsOfNote, listVerses, notesOfVerse, putCardState, setVersePosition, type CardState } from '../server/modules/scriptorium/study/store.ts';
import { undoLast } from '../server/modules/scriptorium/study/undo.ts';
import { tz } from '../server/modules/calendar/time.ts';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const PEOPLE = [ALEX, SAM, MAYA, LEO, NORA];
const VERSES = [
  { reference: 'Psalm 9:1', text: 'I will praise the Lord with my whole heart; I will shew forth all thy marvellous works.' },
  { reference: 'Romans 3:23', text: 'For all have sinned, and come short of the glory of God;' },
];

/** Every card row, as stored. */
const cardRows = (db: ReturnType<typeof routeHouse>['db']) =>
  db.query<{ id: string; note_id: string; ord: number; empty: number }, []>('SELECT id, note_id, ord, empty FROM scriptorium_cards ORDER BY id').all();

/**
 * A house where everyone has studied: two verses saved through Add a verse, a plain deck of Basic,
 * reversed and Cloze cards, and a schedule row of every type for every person on every card.
 */
async function studiedHouse() {
  const h = routeHouse();
  const verses = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: PEOPLE, options: { newPerDay: 500 } });
  const plain = makeDeck(h.db, { name: 'Catechism', members: PEOPLE, options: { newPerDay: 500 } });
  for (const v of VERSES) {
    const saved = await h.call(ALEX, 'POST', '/study/decks/family-verses/verses', { ...v, pile: buildPile(v.reference, v.text).pile });
    expect(saved.status).toBe(200);
  }
  const notes = {
    basic: (await h.call(MAYA, 'POST', '/study/decks/catechism/notes', { kind: 'basic', fields: { front: 'Who made you?', back: 'God made me.' } })).body,
    reversed: (await h.call(SAM, 'POST', '/study/decks/catechism/notes', { kind: 'basic_reversed', fields: { front: 'Grace', back: 'Favour not earned' } })).body,
    cloze: (await h.call(ALEX, 'POST', '/study/decks/catechism/notes', { kind: 'cloze', fields: { text: 'What is the chief end of man? Man\'s chief end is to {{c1::glorify God}} and to {{c2::enjoy him}} {{c3::for ever}}.', extra: 'Q1' } })).body,
  };
  const today = todayOf({ now: Date.now() });
  const at = new Date().toISOString();
  const types: CardState[] = [
    { type: 1, due_at: at, due_day: null, interval_days: 0, stability: 1.25, difficulty: 6.5, step: 1, reps: 1, lapses: 0, last_review_at: at, last_review_day: today, suspended: 0, buried_on: null, buried_kind: null, leech: 0 },
    { type: 2, due_at: null, due_day: today, interval_days: 9, stability: 11.125, difficulty: 4.75, step: 0, reps: 4, lapses: 1, last_review_at: at, last_review_day: today, suspended: 0, buried_on: null, buried_kind: null, leech: 0 },
    { type: 3, due_at: at, due_day: null, interval_days: 2, stability: 0.5, difficulty: 8.25, step: 0, reps: 9, lapses: 8, last_review_at: at, last_review_day: today, suspended: 1, buried_on: today, buried_kind: 'manual', leech: 1 },
  ];
  const cards = cardRows(h.db);
  cards.forEach((c, i) => PEOPLE.forEach((p, j) => {
    if ((i + j) % 4 !== 3) putCardState(h.db, c.id, p, types[(i + j) % 3]!);
  }));
  return { ...h, decks: { verses, plain }, notes };
}

describe('ISC-121 · edits, reorders and restores delete no card and change no schedule row', () => {
  test('editing a card: a cloze number removed empties its card, brought back unempties it; no schedule moves', async () => {
    const h = await studiedHouse();
    const states = allStates(h.db);
    // Audit the audit: every person has rows, of every type, across both decks.
    expect(states.size).toBeGreaterThan(100);
    const cards = cardRows(h.db);
    const id = h.notes.cloze.id as string;
    const c2 = h.notes.cloze.cards.find((c: { ord: number }) => c.ord === 1).id as string;

    // c2 removed: its card stays, marked empty; nobody's schedule changes.
    const without = await h.call(ALEX, 'PATCH', `/study/notes/${id}`, { fields: { text: 'Man\'s chief end is to {{c1::glorify God}} and to enjoy him {{c3::for ever}}.', extra: 'Q1' } });
    expect(without.status).toBe(200);
    expect(without.body.cards.map((c: { ord: number; empty: boolean }) => [c.ord, c.empty])).toEqual([[0, false], [1, true], [2, false]]);
    expect(changedRows(states, allStates(h.db))).toEqual([]);
    expect(cardRows(h.db).map((c) => c.id)).toEqual(cards.map((c) => c.id));
    // An empty card is neither counted nor served, for anyone.
    for (const p of PEOPLE) expect(deckQueue(h.db, p, h.decks.plain, { now: Date.now(), zone: tz() }).cards.map((c) => c.cardId)).not.toContain(c2);

    // c2 back and a c4 added: the same card for c2, every schedule as it was, one new card.
    const back = await h.call(ALEX, 'PATCH', `/study/notes/${id}`, { fields: { text: 'Man\'s chief end is to {{c1::glorify God}} and to {{c2::enjoy him}} {{c3::for ever}}. {{c4::Amen}}.', extra: 'Q1' } });
    expect(back.body.cards.map((c: { id: string; ord: number; empty: boolean }) => [c.ord, c.empty])).toEqual([[0, false], [1, false], [2, false], [3, false]]);
    expect(back.body.cards.find((c: { ord: number }) => c.ord === 1).id).toBe(c2);
    expect(changedRows(states, allStates(h.db))).toEqual([]);

    // A Basic and a reversed card edited: their cards and schedules stay.
    for (const [note, fields] of [
      [h.notes.basic, { front: 'Who made you?', back: 'God made me, and all things.' }],
      [h.notes.reversed, { front: 'Grace', back: 'God\'s favour, not earned' }],
    ] as const) {
      expect((await h.call(ALEX, 'PATCH', `/study/notes/${note.id}`, { fields })).status).toBe(200);
    }
    expect(changedRows(states, allStates(h.db))).toEqual([]);
    expect(cardRows(h.db).length).toBe(cards.length + 1);
  });

  test('editing a verse\'s text: every card of its pile edited, no card or schedule lost', async () => {
    const h = await studiedHouse();
    const states = allStates(h.db);
    const cards = cardRows(h.db);
    const verse = listVerses(h.db, h.decks.verses)[0]!;
    const notes = notesOfVerse(h.db, verse.id);
    expect(notes.length).toBeGreaterThanOrEqual(5);
    // A typo fixed in the verse: "Lord" becomes "LORD" on every card of its pile, as Anki edits note by note.
    for (const note of notes) {
      const fields = JSON.parse(JSON.stringify(note.fields).replaceAll('the Lord', 'the LORD'));
      const reply = await h.call(ALEX, 'PATCH', `/study/notes/${note.id}`, { fields });
      expect(reply.status).toBe(200);
      expect(reply.body.cards.every((c: { empty: boolean }) => !c.empty)).toBe(true);
    }
    expect(JSON.stringify(notesOfVerse(h.db, verse.id).map((n) => n.fields))).toContain('the LORD');
    expect(changedRows(states, allStates(h.db))).toEqual([]);
    expect(cardRows(h.db)).toEqual(cards);
  });

  test('reordering verses moves no schedule', async () => {
    const h = await studiedHouse();
    const states = allStates(h.db);
    const cards = cardRows(h.db);
    const [first, second] = listVerses(h.db, h.decks.verses);
    // The order is the verse's position alone (P7b's Verse order writes it); no card or schedule row is touched.
    setVersePosition(h.db, first!.id, second!.position + 1);
    expect(listVerses(h.db, h.decks.verses).map((v) => v.id)).toEqual([second!.id, first!.id]);
    expect(changedRows(states, allStates(h.db))).toEqual([]);
    expect(cardRows(h.db)).toEqual(cards);
  });

  test('restoring an export brings back every card and every schedule row, the edited ones included', async () => {
    const h = await studiedHouse();
    const id = h.notes.cloze.id as string;
    await h.call(ALEX, 'PATCH', `/study/notes/${id}`, { fields: { text: 'Man\'s chief end is to {{c1::glorify God}} and to enjoy him for ever.', extra: '' } });
    const states = allStates(h.db);
    const cards = cardRows(h.db);
    expect(cards.filter((c) => c.empty === 1).length).toBe(2);
    const root = mkdtempSync(join(tmpdir(), 'burrow-edit-keeps-'));
    roots.push(root);
    writeExport(h.db, join(root, 'export'));
    restore(join(root, 'export'), join(root, 'restored.sqlite'), join(root, 'media'));
    const restored = openDb(join(root, 'restored.sqlite'), allMigrations());
    try {
      expect(changedRows(states, allStates(restored))).toEqual([]);
      expect(cardRows(restored)).toEqual(cards);
    } finally {
      restored.close();
    }
  });

  test('an explicit delete removes that note\'s cards and their schedules, and nothing else', async () => {
    const h = await studiedHouse();
    const clock: SchedClock = { now: Date.now(), zone: tz() };
    // Today's undo stack holds one step for the card about to go, and one for a card that stays.
    const doomed = h.notes.reversed.cards[0].id as string;
    const kept = h.notes.basic.cards[0].id as string;
    for (const card of [kept, doomed]) {
      h.db.query('DELETE FROM scriptorium_card_state WHERE card_id = ? AND user_id = ?').run(card, NORA);
      grade(h.db, NORA, card, 3 as Rating, clock);
    }
    const states = allStates(h.db);
    const cards = cardRows(h.db);
    const gone = await h.call(ALEX, 'DELETE', `/study/notes/${h.notes.reversed.id}`);
    expect(gone.status).toBe(200);
    const removed = cardsOfNote(h.db, h.notes.reversed.id);
    expect(removed).toEqual([]);
    const doomedCards = new Set(gone.body.cards as string[]);
    expect(doomedCards.size).toBe(2);
    // Exactly the deleted cards' rows are missing; every other row is byte for byte as it was.
    expect(changedRows(states, allStates(h.db))).toEqual([...states.keys()].filter((k) => doomedCards.has(k.split('/')[0]!)).sort());
    expect(cardRows(h.db)).toEqual(cards.filter((c) => !doomedCards.has(c.id)));
    // Nora's undo skips the deleted card's step and undoes her answer on the card that stays.
    const undone = undoLast(h.db, NORA, clock, { changeSharedOptions: false });
    expect(undone?.cardId).toBe(kept);
    expect(h.db.query('SELECT 1 FROM scriptorium_card_state WHERE card_id = ? AND user_id = ?').get(kept, NORA)).toBeNull();
    // The answer record keeps its rows, as the old record does.
    expect(h.db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM scriptorium_answers WHERE card_id = ?').get(doomed)!.n).toBe(1);
  });
});
