// ISC-45, ISC-71 (and the order half of ISC-14, ISC-70): the order the new Remembrall's queue
// serves cards in, as properties over seeded random decks, grades and study times (P4a).
// Every case is drawn from a fixed seed, so a run is the same run every time.
import { describe, expect, test } from 'bun:test';
import {
  LEO,
  MAYA,
  ZONE,
  at,
  between,
  drain,
  later,
  makeDeck,
  makeNote,
  press,
  randomDeck,
  random,
  someRating,
  studyDb,
} from './fixtures/remembrall-study.ts';
import { dayOf, shiftDay } from '../server/modules/calendar/time.ts';
import { deckQueue, nextCard } from '../server/modules/scriptorium/study/queue.ts';
import { todayOf, type SchedClock } from '../server/modules/scriptorium/study/sched.ts';
import { listVerses, putCardState, setVersePosition, type CardState } from '../server/modules/scriptorium/study/store.ts';
import type { DB } from '../server/db.ts';

const CASES = 24;
const DAY = 86_400_000;

/** Every card of a deck still new for a person, keyed by deck order: verse position, pile place, card number. */
function remainingNew(db: DB, user: string, deckId: string, today: string) {
  return db
    .query<{ id: string; position: number | null; place: number; ord: number }, [string, string, string]>(
      `SELECT c.id, v.position, n.place, c.ord
         FROM scriptorium_cards c JOIN scriptorium_notes n ON n.id = c.note_id
         LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
         LEFT JOIN scriptorium_card_state s ON s.card_id = c.id AND s.user_id = ?
        WHERE n.deck_id = ? AND c.empty = 0 AND (n.verse_id IS NULL OR v.status = 'live')
          AND (s.card_id IS NULL OR (s.type = 0 AND s.suspended = 0 AND (s.buried_on IS NULL OR s.buried_on < ?)))`,
    )
    .all(user, deckId, today);
}

/** A person's learning and relearning rows on a deck's cards, straight from the table. */
function learningRows(db: DB, user: string, deckId: string) {
  return db
    .query<{ card_id: string; due_at: string; last_review_day: string }, [string, string]>(
      `SELECT s.card_id, s.due_at, s.last_review_day
         FROM scriptorium_card_state s JOIN scriptorium_cards c ON c.id = s.card_id
         JOIN scriptorium_notes n ON n.id = c.note_id
        WHERE s.user_id = ? AND n.deck_id = ? AND s.type IN (1, 3) AND s.suspended = 0`,
    )
    .all(user, deckId);
}

const key = (r:{ position: number | null; place: number; ord: number }) => [r.position ?? -1, r.place, r.ord];
const before = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
};

function review(dueDay: string, today: string): CardState {
  return {
    type: 2,
    due_at: null,
    due_day: dueDay,
    interval_days: 3,
    stability: 3,
    difficulty: 5,
    step: 0,
    reps: 2,
    lapses: 0,
    last_review_at: null,
    last_review_day: shiftDay(today, -10),
    suspended: 0,
    buried_on: null,
    buried_kind: null,
    leech: 0,
  };
}

describe('ISC-45 · new cards arrive in the deck\'s order', () => {
  test('new cards arrive in deck order with no inversion', () => {
    let checked = 0;
    let moves = 0;
    for (let seed = 1; seed <= CASES; seed += 1) {
      const rnd = random(seed);
      const db = studyDb();
      const { deckId, kind } = randomDeck(db, rnd, { name: `order ${seed}`, options: { newPerDay: between(rnd, 1, 8) } });
      let start = at('2026-03-02', '16:30:00');
      for (let d = 0; d < 8; d += 1) {
        // A parent sometimes moves a verse between days (ISC-70: the next new cards come from it).
        if (kind === 'verses' && rnd() < 0.4) {
          const verses = listVerses(db, deckId);
          setVersePosition(db, verses[between(rnd, 0, verses.length - 1)]!.id, between(rnd, -5, 70));
          moves += 1;
        }
        let now = start;
        for (let i = 0; i < 3000; i += 1) {
          const next = nextCard(db, MAYA, deckId, now);
          if (!next.card) break;
          if (next.card.kind === 'new') {
            const remaining = remainingNew(db, MAYA, deckId, todayOf(now));
            const mine = remaining.find((r) => r.id === next.card!.cardId)!;
            expect(mine).toBeDefined();
            for (const other of remaining) expect(before(key(other), key(mine))).toBe(false);
            checked += 1;
          }
          press(db, MAYA, deckId, next.card.cardId, someRating(rnd), now);
          now = later(now, 20_000);
        }
        start = later(start, DAY);
      }
      db.close();
    }
    expect(checked).toBeGreaterThan(100);
    expect(moves).toBeGreaterThan(5);
  });

  test('new cards are spread among the reviews', () => {
    // Anki 26.09.3, newMix 0: 3 new among 6 reviews came out R N R R N R R N R.
    const db = studyDb();
    const deckId = makeDeck(db, { name: 'Mix', options: { newPerDay: 3 } });
    const now = at('2026-03-10', '12:00:00');
    const today = todayOf(now);
    for (let i = 0; i < 6; i += 1) {
      const { cards } = makeNote(db, { deckId, kind: 'basic', place: i });
      putCardState(db, cards[0]!, MAYA, review(shiftDay(today, -i), today));
    }
    for (let i = 0; i < 3; i += 1) makeNote(db, { deckId, kind: 'basic', place: 10 + i });
    const kinds = deckQueue(db, MAYA, deckId, now).cards.map((c) => (c.kind === 'new' ? 'N' : 'R'));
    expect(kinds.join(' ')).toBe('R N R R N R R N R');

    // And for any mix: the k-th new card comes after exactly floor(k · (reviews+1)/(new+1)) reviews
    // (in 32-bit floats, Anki's Intersperser), so new cards are neither bunched first nor last.
    let cases = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const rnd = random(1000 + seed);
      const db2 = studyDb();
      const r = between(rnd, 0, 12);
      const n = between(rnd, 0, 9);
      const deck = makeDeck(db2, { name: `mix ${seed}`, options: { newPerDay: n } });
      for (let i = 0; i < r; i += 1) {
        const { cards } = makeNote(db2, { deckId: deck, kind: 'basic', place: i });
        putCardState(db2, cards[0]!, MAYA, review(shiftDay(today, -between(rnd, 0, 9)), today));
      }
      for (let i = 0; i < n; i += 1) makeNote(db2, { deckId: deck, kind: 'basic', place: 100 + i });
      const queue = deckQueue(db2, MAYA, deck, now).cards;
      const ratio = Math.fround(Math.fround(r + 1) / Math.fround(n + 1));
      let reviewsSeen = 0;
      let k = 0;
      for (const card of queue) {
        if (card.kind === 'review') reviewsSeen += 1;
        else {
          k += 1;
          expect(reviewsSeen).toBe(Math.min(r, Math.floor(Math.fround(k * ratio))));
        }
      }
      expect(k).toBe(n);
      if (r > 0 && n > 0) cases += 1;
      db2.close();
    }
    expect(cases).toBeGreaterThan(30);
  });

  test('reviews are served by due day then a fixed shuffle', () => {
    let shuffled = 0;
    let groups = 0;
    for (let seed = 1; seed <= CASES; seed += 1) {
      const rnd = random(2000 + seed);
      const db = studyDb();
      const deckId = makeDeck(db, { name: `reviews ${seed}`, members: [MAYA, LEO] });
      const now = at('2026-03-10', '12:00:00');
      const today = todayOf(now);
      const reviews = between(rnd, 3, 25);
      for (let i = 0; i < reviews; i += 1) {
        const { cards } = makeNote(db, { deckId, kind: 'basic', place: i });
        const state = review(shiftDay(today, -between(rnd, 0, 3)), today);
        putCardState(db, cards[0]!, MAYA, state);
        putCardState(db, cards[0]!, LEO, state);
      }
      const order = (user: string, clock: SchedClock) =>
        deckQueue(db, user, deckId, clock).cards.filter((c) => c.kind === 'review');
      const mine = order(MAYA, now);
      expect(mine.length).toBe(reviews);
      // Due day first, oldest first.
      const days = mine.map((c) => c.state!.due_day!);
      expect([...days].sort()).toEqual(days);
      // Inside a day the shuffle is fixed: the same again, and the same for anyone with those cards.
      expect(order(MAYA, later(now, 3_600_000)).map((c) => c.cardId)).toEqual(mine.map((c) => c.cardId));
      expect(order(LEO, now).map((c) => c.cardId)).toEqual(mine.map((c) => c.cardId));
      // ... and it is a shuffle, not the card ids in order.
      for (const day of new Set(days)) {
        const ids = mine.filter((c) => c.state!.due_day === day).map((c) => c.cardId);
        if (ids.length < 3) continue;
        groups += 1;
        if (ids.join() !== [...ids].sort().join()) shuffled += 1;
      }
      db.close();
    }
    expect(groups).toBeGreaterThan(10);
    expect(shuffled).toBeGreaterThan(groups / 2);
  });

  test('a learning card is served as soon as its step is up', () => {
    let checked = 0;
    for (let seed = 1; seed <= CASES; seed += 1) {
      const rnd = random(3000 + seed);
      const db = studyDb();
      const { deckId } = randomDeck(db, rnd, { name: `learning ${seed}`, options: { newPerDay: between(rnd, 2, 8) } });
      let start = at('2026-03-02', '16:30:00');
      for (let d = 0; d < 5; d += 1) {
        let now = start;
        for (let i = 0; i < 3000; i += 1) {
          const next = nextCard(db, MAYA, deckId, now);
          if (!next.card) break;
          // Every learning card whose step is up and did not cross midnight, read from the stored rows.
          const up = learningRows(db, MAYA, deckId)
            .filter((s) => Date.parse(s.due_at) <= now.now)
            .filter((s) => dayOf(Date.parse(s.due_at), ZONE) <= s.last_review_day);
          if (up.length > 0) {
            expect(next.card.kind).toBe('learning');
            const earliest = Math.min(...up.map((s) => Date.parse(s.due_at)));
            expect(Date.parse(next.card.state!.due_at!)).toBe(earliest);
            checked += 1;
          }
          press(db, MAYA, deckId, next.card.cardId, someRating(rnd), now);
          now = later(now, between(rnd, 10, 90) * 1000);
        }
        start = later(start, DAY);
      }
      db.close();
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('ISC-71 · two people on one number', () => {
  test('two people on one number are served the same new cards each day', () => {
    let days = 0;
    for (let seed = 1; seed <= CASES; seed += 1) {
      const rnd = random(4000 + seed);
      const db = studyDb();
      const { deckId } = randomDeck(db, rnd, {
        name: `pair ${seed}`,
        options: { newPerDay: between(rnd, 1, 6) },
        members: [MAYA, LEO],
      });
      let start = at('2026-03-02', '17:00:00');
      for (let d = 0; d < 8; d += 1) {
        // Each finishes the day with her own grades; neither uses a card action.
        const maya = drain(db, MAYA, deckId, start, () => someRating(rnd), { stepMs: 25_000 });
        const leo = drain(db, LEO, deckId, later(start, 3_600_000), () => someRating(rnd), { stepMs: 40_000 });
        const fresh = (served: typeof maya.served) => served.filter((s) => s.kind === 'new').map((s) => s.cardId);
        expect(fresh(leo.served)).toEqual(fresh(maya.served));
        if (fresh(maya.served).length > 0) days += 1;
        start = later(start, DAY);
      }
      db.close();
    }
    expect(days).toBeGreaterThan(40);
  });
});
