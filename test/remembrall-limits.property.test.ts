// ISC-42, ISC-43: Anki's daily limits on the new Remembrall's queue, as properties over seeded
// random decks, people, limits, grades and study times (P4a). A run is the same run
// every time: every case is drawn from a fixed seed.
import { describe, expect, test } from 'bun:test';
import {
  MAYA,
  at,
  between,
  drain,
  later,
  randomDeck,
  random,
  someRating,
  studyDb,
  type Served,
} from './fixtures/remembrall-study.ts';
import { deckCounts } from '../server/modules/scriptorium/study/queue.ts';
import { dayOf } from '../server/modules/calendar/time.ts';
import { setPersonLimit } from '../server/modules/scriptorium/study/store.ts';
import type { DB } from '../server/db.ts';

const CASES = 24;
const DAY = 86_400_000;
const ZONE = 'America/Chicago';

type DayLog = { day: string; served: Served[] };

/** Learning cards whose step had crossed midnight when served: Anki's day-learning cards. */
function crossedMidnight(s: Served): boolean {
  if (s.kind !== 'learning' || !s.state?.due_at || !s.state.last_review_day) return false;
  return dayOf(Date.parse(s.state.due_at), ZONE) > s.state.last_review_day;
}

/**
 * Study a deck over several family days with random grades, some days missed, some sittings late
 * enough that learning steps cross midnight. Returns what was served, grouped by the day served.
 */
function studyDays(db: DB, deckId: string, rnd: () => number, days: number): DayLog[] {
  const byDay = new Map<string, Served[]>();
  for (let d = 0; d < days; d += 1) {
    if (rnd() < 0.2) continue;
    const late = rnd() < 0.3;
    const start = later(at('2026-03-02', late ? '23:48:00' : '16:30:00'), d * DAY);
    const { served } = drain(db, MAYA, deckId, start, () => someRating(rnd), { stepMs: between(rnd, 5, 60) * 1000 });
    for (const s of served) {
      const list = byDay.get(s.day) ?? [];
      list.push(s);
      byDay.set(s.day, list);
    }
  }
  return [...byDay].map(([day, served]) => ({ day, served }));
}

function randomCase(seed: number) {
  const rnd = random(seed);
  const db = studyDb();
  const tightReviews = rnd() < 0.5;
  const options = {
    newPerDay: between(rnd, 0, 8),
    reviewsPerDay: tightReviews ? between(rnd, 1, 8) : 200,
  };
  const deck = randomDeck(db, rnd, { name: `case ${seed}`, options });
  // Her own number when a parent set one, else the deck's (worked out here, not by the queue).
  let limit = options.newPerDay;
  if (rnd() < 0.4) {
    limit = between(rnd, 0, 8);
    setPersonLimit(db, { deckId: deck.deckId, userId: MAYA, newPerDay: limit, setBy: null, at: '2026-03-01T00:00:00.000Z' });
  }
  return { rnd, db, deck, options, limit };
}

describe('ISC-42 · new cards in a day', () => {
  test("never serves more new cards in a day than the person's number", () => {
    let newServed = 0;
    let verseDecks = 0;
    for (let seed = 1; seed <= CASES; seed += 1) {
      const { rnd, db, deck, limit } = randomCase(seed);
      if (deck.kind === 'verses') verseDecks += 1;
      for (const { served } of studyDays(db, deck.deckId, rnd, between(rnd, 4, 9))) {
        const fresh = served.filter((s) => s.kind === 'new');
        expect(fresh.length).toBeLessThanOrEqual(limit);
        expect(new Set(fresh.map((s) => s.cardId)).size).toBe(fresh.length);
        newServed += fresh.length;
      }
      db.close();
    }
    // The corpus is not empty: new cards were served, from verse decks among others.
    expect(newServed).toBeGreaterThan(20);
    expect(verseDecks).toBeGreaterThan(5);
  });

  test('a verse card counts like any other: with room for reviews, the day serves exactly the number', () => {
    let checkedDays = 0;
    for (let seed = 101; seed <= 100 + CASES; seed += 1) {
      const rnd = random(seed);
      const db = studyDb();
      const limit = between(rnd, 1, 6);
      const deck = randomDeck(db, rnd, { name: `room ${seed}`, options: { newPerDay: limit, reviewsPerDay: 9999 } });
      let start = at('2026-03-02', '16:30:00');
      for (let d = 0; d < 5; d += 1) {
        const available = deckCounts(db, MAYA, deck.deckId, start).new;
        const { served } = drain(db, MAYA, deck.deckId, start, () => someRating(rnd), { stepMs: 30_000 });
        const fresh = served.filter((s) => s.kind === 'new').length;
        expect(fresh).toBe(available);
        expect(available).toBeLessThanOrEqual(limit);
        if (available === limit && limit > 0) checkedDays += 1;
        start = later(start, DAY);
      }
      db.close();
    }
    expect(checkedDays).toBeGreaterThan(20);
  });
});

describe('ISC-43 · reviews in a day', () => {
  test("never serves more reviews in a day than the deck's number", () => {
    let reviewsServed = 0;
    let cappedDays = 0;
    let dayLearning = 0;
    for (let seed = 201; seed <= 200 + CASES; seed += 1) {
      const { rnd, db, deck, options } = randomCase(seed);
      for (const { served } of studyDays(db, deck.deckId, rnd, between(rnd, 6, 12))) {
        const reviews = served.filter((s) => s.kind === 'review');
        const crossed = served.filter(crossedMidnight);
        const fresh = served.filter((s) => s.kind === 'new');
        // A review is served once a day, and no more of them than the number.
        expect(new Set(reviews.map((s) => s.cardId)).size).toBe(reviews.length);
        expect(reviews.length).toBeLessThanOrEqual(options.reviewsPerDay);
        // As in Anki's v3 queue, new cards and day-learning cards are held under the same number.
        expect(reviews.length + crossed.length + fresh.length).toBeLessThanOrEqual(options.reviewsPerDay);
        reviewsServed += reviews.length;
        dayLearning += crossed.length;
        if (reviews.length + crossed.length + fresh.length === options.reviewsPerDay && options.reviewsPerDay < 200) cappedDays += 1;
      }
      db.close();
    }
    expect(reviewsServed).toBeGreaterThan(20);
    expect(cappedDays).toBeGreaterThan(3);
    expect(dayLearning).toBeGreaterThan(0);
  });
});
