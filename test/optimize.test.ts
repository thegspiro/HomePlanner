import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as nativeBinding from '@open-spaced-repetition/binding';
import { openDb, type DB } from '../server/db.ts';
import { rid } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  activeWeights,
  fitParameters,
  type FitRow,
} from '../server/modules/scriptorium/optimize.ts';
import { prefsFor, setPrefs } from '../server/modules/scriptorium/prefs.ts';

type ReviewShape = { rating: number; deltaT: number };
const computedBatches: ReviewShape[][][] = [];
const computeParametersNative = nativeBinding.computeParameters;

mock.module('@open-spaced-repetition/binding', () => ({
  ...nativeBinding,
  computeParameters: async (
    items: nativeBinding.FSRSBindingItem[],
    options?: nativeBinding.ComputeParametersOptions,
  ): Promise<number[]> => {
    computedBatches.push(
      items.map((item) =>
        item.reviews.map((review) => ({
          rating: review.rating,
          deltaT: review.deltaT,
        })),
      ),
    );
    return computeParametersNative(items, options);
  },
}));

let tmp: string;

function freshDb(): DB {
  return openDb(join(tmp, `${rid('db')}.sqlite`), allMigrations());
}

function insertUser(db: DB, userId = 'user_test', name = 'Test Person'): void {
  db.query(
    `INSERT INTO users
       (id, slug, name, role, auth_kind, glyph, sort, created_at)
     VALUES (?, ?, ?, 'member', 'pin', '🧪', 0, ?)`,
  ).run(userId, userId, name, '2024-01-01T00:00:00.000Z');
}

type HistoryOptions = {
  cards: number;
  reviews: number;
  gaps?: number[];
  ratings?: number[];
  userId?: string;
  undone?: (card: number, review: number) => boolean;
  cardPrefix?: string;
};

function seedHistory(db: DB, options: HistoryOptions): void {
  const userId = options.userId ?? 'user_test';
  const gaps = options.gaps ?? [1];
  const ratings = options.ratings ?? [3];
  const cardPrefix = options.cardPrefix ?? 'card';
  const start = Date.UTC(2024, 0, 1);

  for (let card = 0; card < options.cards; card++) {
    let elapsedDays = 0;
    for (let review = 0; review < options.reviews; review++) {
      if (review > 0) elapsedDays += gaps[(review - 1) % gaps.length]!;
      const reviewedAt = new Date(start + elapsedDays * 86_400_000 + review * 3_600_000).toISOString();
      const undoneAt = options.undone?.(card, review)
        ? new Date(start + 30 * 86_400_000).toISOString()
        : null;
      db.query(
        `INSERT INTO reviews
           (card_id, user_id, rating, state_before, due_before, due_after,
            reviewed_at, duration_ms, undone_at)
         VALUES (?, ?, ?, 0, NULL, ?, ?, 1000, ?)`,
      ).run(
        `${cardPrefix}_${card}`,
        userId,
        ratings[review % ratings.length]!,
        reviewedAt,
        reviewedAt,
        undoneAt,
      );
    }
  }
}

function parameterCount(db: DB): number {
  return db
    .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM scheduler_params')
    .get()!.n;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-optimize-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

test('history prefixes retain the first zero-day review and exact elapsed days', async () => {
  const db = freshDb();
  insertUser(db);
  seedHistory(db, {
    cards: 1,
    reviews: 3,
    gaps: [2, 3],
    ratings: [1, 2, 4],
    cardPrefix: 'known',
  });
  seedHistory(db, {
    cards: 3,
    reviews: 3,
    gaps: [1, 1],
    ratings: [3, 3, 3],
    cardPrefix: 'padding',
  });
  computedBatches.length = 0;

  const result = await fitParameters(db, 'user_test', { dryRun: true });
  expect(result.itemCount).toBe(8);

  const fittedBatch = computedBatches.find((batch) =>
    batch.some((item) => item.some((review) => review.rating === 1)),
  );
  const knownItems = fittedBatch?.filter((item) => item[0]?.rating === 1);
  expect(knownItems).toEqual([
    [
      { rating: 1, deltaT: 0 },
      { rating: 2, deltaT: 2 },
    ],
    [
      { rating: 1, deltaT: 0 },
      { rating: 2, deltaT: 2 },
      { rating: 4, deltaT: 3 },
    ],
  ]);
});

test('undone reviews are excluded from usable item and review counts', async () => {
  const db = freshDb();
  insertUser(db);
  seedHistory(db, { cards: 4, reviews: 3, gaps: [1, 2] });

  const complete = await fitParameters(db, 'user_test', { dryRun: true });
  db.query(
    `UPDATE reviews
     SET undone_at = '2024-02-01T00:00:00.000Z'
     WHERE card_id = 'card_0' AND reviewed_at = '2024-01-02T01:00:00.000Z'`,
  ).run();
  const withoutUndone = await fitParameters(db, 'user_test', { dryRun: true });

  expect(complete.reviewCount).toBe(12);
  expect(complete.itemCount).toBe(8);
  expect(withoutUndone.reviewCount).toBe(11);
  expect(withoutUndone.itemCount).toBe(7);
});

test('a card reviewed only on one day contributes no usable items', async () => {
  const db = freshDb();
  insertUser(db);
  seedHistory(db, { cards: 1, reviews: 4, gaps: [0], ratings: [3, 1, 3, 4] });

  const result = await fitParameters(db, 'user_test', { dryRun: true });

  // This cannot be an expect-to-throw test: the native panic aborts the process
  // before JavaScript can catch it, so the item must never reach the binding.
  expect(result.reviewCount).toBe(4);
  expect(result.itemCount).toBe(0);
  expect(result.outcome).toBe('skipped');
});

test('a small fit reports insufficient history or stock parameters without rejecting', async () => {
  const db = freshDb();
  insertUser(db);
  seedHistory(db, { cards: 6, reviews: 3, gaps: [1, 3], ratings: [3, 1, 3] });

  const result = await fitParameters(db, 'user_test', { dryRun: true });

  expect(['not_enough_history', 'stock_verbatim']).toContain(result.outcome);
  expect(result.adopted).toBe(false);
  expect(result.itemCount).toBe(12);
});

test('a non-adopted fit is recorded without moving the active preference', async () => {
  const db = freshDb();
  insertUser(db);
  seedHistory(db, { cards: 6, reviews: 3, gaps: [1, 3], ratings: [3, 1, 3] });

  const result = await fitParameters(db, 'user_test');
  const row = db
    .query<Pick<FitRow, 'adopted' | 'note'>, []>(
      'SELECT adopted, note FROM scheduler_params LIMIT 1',
    )
    .get();

  expect(result.adopted).toBe(false);
  expect(result.id).not.toBeNull();
  expect(row?.adopted).toBe(0);
  expect(row?.note).toBeTruthy();
  expect(prefsFor(db, 'user_test').params_id).toBeNull();
});

test('active weights are null before a fit and read back the adopted row', () => {
  const db = freshDb();
  insertUser(db);
  const weights = Array.from({ length: 21 }, (_, index) => index + 0.25);

  expect(activeWeights(db, 'user_test')).toBeNull();

  db.query(
    `INSERT INTO scheduler_params
       (id, user_id, weights, reviews, adopted, note, created_at)
     VALUES ('sp_adopted', 'user_test', ?, 200, 1, NULL, ?)`,
  ).run(JSON.stringify(weights), '2024-02-01T00:00:00.000Z');
  setPrefs(db, 'user_test', { params_id: 'sp_adopted' });

  expect(activeWeights(db, 'user_test')).toEqual(weights);
});

test('active weights return null for a corrupted weights blob', () => {
  const db = freshDb();
  insertUser(db);
  db.query(
    `INSERT INTO scheduler_params
       (id, user_id, weights, reviews, adopted, note, created_at)
     VALUES ('sp_broken', 'user_test', 'not-json', 200, 1, NULL, ?)`,
  ).run('2024-02-01T00:00:00.000Z');
  setPrefs(db, 'user_test', { params_id: 'sp_broken' });

  expect(activeWeights(db, 'user_test')).toBeNull();
});

test('dry-run fitting writes no parameter rows', async () => {
  const db = freshDb();
  insertUser(db);
  seedHistory(db, { cards: 6, reviews: 3, gaps: [1, 3], ratings: [3, 1, 3] });
  const before = parameterCount(db);

  const result = await fitParameters(db, 'user_test', { dryRun: true });

  expect(result.id).toBeNull();
  expect(parameterCount(db)).toBe(before);
});
