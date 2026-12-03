import type { DB } from '../../db.ts';
import { now, rid } from '../../lib/ids.ts';
import { setPrefs, weightsFor } from './prefs.ts';

// ── public contract ──────────────────────────────────────────────────────────

/**
 * Measured in fsrs-rs: below eight items the fitter returns stock parameters
 * without attempting a fit. This only avoids work known to be fruitless; the
 * evaluator, not this count, decides whether there is enough evidence.
 */
export const MIN_ITEMS = 8;

/**
 * A judgement rather than a measured boundary. Measured improvements have been
 * around 0.07 log-loss, so this small margin has not been load-bearing.
 */
export const IMPROVEMENT_MARGIN = 0.001;

const STOCK_TOLERANCE = 1e-6;
const DAY_MS = 86_400_000;

export type FitOptions = {
  dryRun?: boolean;
};

export type FitOutcome =
  | 'adopted'
  | 'not_better'
  | 'stock_verbatim'
  | 'not_enough_history'
  | 'skipped';

export type FitResult = {
  outcome: FitOutcome;
  adopted: boolean;
  reviewCount: number;
  itemCount: number;
  cardCount: number;
  logLoss: number | null;
  logLossStock: number | null;
  rmse: number | null;
  rmseStock: number | null;
  weights: number[] | null;
  id: string | null;
  reason: string;
};

export type FitRow = {
  id: string;
  user_id: string;
  weights: string;
  reviews: number;
  log_loss: number | null;
  log_loss_stock: number | null;
  rmse: number | null;
  rmse_stock: number | null;
  adopted: number;
  note: string | null;
  created_at: string;
};

type ReviewRow = {
  id: string;
  card_id: string;
  rating: number;
  reviewed_at: string;
};

type PreparedReview = {
  rating: 1 | 2 | 3 | 4;
  deltaT: number;
};

type BindingModule = typeof import('@open-spaced-repetition/binding');

type Scores = {
  logLoss: number;
  rmseBins: number;
};

// ── history preparation ──────────────────────────────────────────────────────

function prepareHistory(rows: ReviewRow[]): {
  cards: PreparedReview[][];
  reviewCount: number;
  cardCount: number;
} {
  const byCard = new Map<string, ReviewRow[]>();

  for (const row of rows) {
    if (row.rating < 1 || row.rating > 4 || !Number.isInteger(row.rating)) continue;
    const card = byCard.get(row.card_id);
    if (card) card.push(row);
    else byCard.set(row.card_id, [row]);
  }

  const cards: PreparedReview[][] = [];
  let reviewCount = 0;

  for (const cardRows of byCard.values()) {
    cardRows.sort(
      (a, b) =>
        new Date(a.reviewed_at).getTime() - new Date(b.reviewed_at).getTime() ||
        a.id.localeCompare(b.id),
    );

    const prepared: PreparedReview[] = [];
    let previous: number | null = null;

    for (const row of cardRows) {
      const reviewedAt = new Date(row.reviewed_at).getTime();
      if (!Number.isFinite(reviewedAt)) {
        throw new Error(`cannot fit scheduler parameters: review ${row.id} has an invalid time`);
      }

      const deltaT = previous === null ? 0 : Math.max(0, Math.floor((reviewedAt - previous) / DAY_MS));
      prepared.push({ rating: row.rating as 1 | 2 | 3 | 4, deltaT });
      previous = reviewedAt;
      reviewCount++;
    }

    // Never empty: a card only enters the map when a valid row is pushed into it.
    cards.push(prepared);
  }

  return { cards, reviewCount, cardCount: cards.length };
}

function makeItems(binding: BindingModule, cards: PreparedReview[][]): InstanceType<BindingModule['FSRSBindingItem']>[] {
  const items: InstanceType<BindingModule['FSRSBindingItem']>[] = [];

  for (const card of cards) {
    const prefix: InstanceType<BindingModule['FSRSBindingReview']>[] = [];
    let hasPositiveGap = false;

    for (const review of card) {
      prefix.push(new binding.FSRSBindingReview(review.rating, review.deltaT));
      hasPositiveGap ||= review.deltaT > 0;

      // An all-zero item does not throw: the native library aborts the process
      // before JavaScript can catch it. Preventing that shape is mandatory.
      if (hasPositiveGap) items.push(new binding.FSRSBindingItem([...prefix]));
    }
  }

  return items;
}

function usableItemCount(cards: PreparedReview[][]): number {
  let count = 0;
  for (const card of cards) {
    let hasPositiveGap = false;
    for (const review of card) {
      hasPositiveGap ||= review.deltaT > 0;
      if (hasPositiveGap) count++;
    }
  }
  return count;
}

// ── fitting and measurement ──────────────────────────────────────────────────

let stockParametersPromise: Promise<number[]> | null = null;

function validWeights(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === 21 &&
    value.every((weight) => typeof weight === 'number' && Number.isFinite(weight))
  );
}

function checkedWeights(value: unknown, source: string): number[] {
  if (!validWeights(value)) {
    throw new Error(`${source} returned invalid FSRS-6 parameters; expected 21 finite numbers`);
  }
  return [...value];
}

function stockParameters(binding: BindingModule): Promise<number[]> {
  if (!stockParametersPromise) {
    const tiny = [1, 2, 3].map(
      () =>
        new binding.FSRSBindingItem([
          new binding.FSRSBindingReview(3, 0),
          new binding.FSRSBindingReview(3, 1),
        ]),
    );
    stockParametersPromise = binding
      .computeParameters(tiny, { enableShortTerm: true })
      .then((weights) => checkedWeights(weights, 'the stock-parameter probe'))
      .catch((error) => {
        // A cached rejected promise would poison every later fit in this
        // process, turning one transient failure into a permanent one.
        stockParametersPromise = null;
        throw error;
      });
  }
  return stockParametersPromise;
}

function sameWeights(left: number[], right: number[]): boolean {
  return (
    left.length === right.length &&
    left.every((weight, index) => Math.abs(weight - right[index]!) <= STOCK_TOLERANCE)
  );
}

function checkedScores(value: Scores, source: string): Scores {
  if (!Number.isFinite(value.logLoss) || !Number.isFinite(value.rmseBins)) {
    throw new Error(`${source} returned non-finite evaluation scores`);
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotEnoughData(error: unknown): boolean {
  return errorMessage(error).includes('NotEnoughData');
}

type RecordFit = {
  userId: string;
  weights: number[];
  reviews: number;
  fitted: Scores | null;
  stock: Scores | null;
  adopted: boolean;
  note: string | null;
  dryRun: boolean;
};

function recordFit(db: DB, fit: RecordFit): string | null {
  if (fit.dryRun) return null;

  const id = rid('sp');
  db.transaction(() => {
    db.query(
      `INSERT INTO scheduler_params
         (id, user_id, weights, reviews, log_loss, log_loss_stock, rmse,
          rmse_stock, adopted, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      fit.userId,
      JSON.stringify(fit.weights),
      fit.reviews,
      fit.fitted?.logLoss ?? null,
      fit.stock?.logLoss ?? null,
      fit.fitted?.rmseBins ?? null,
      fit.stock?.rmseBins ?? null,
      fit.adopted ? 1 : 0,
      fit.note,
      now(),
    );

    // A losing fit is still worth keeping as evidence, but must not be pointed
    // at — which is exactly the difference between the row and the preference.
    if (fit.adopted) setPrefs(db, fit.userId, { params_id: id });
  })();
  return id;
}

function result(
  base: Pick<FitResult, 'reviewCount' | 'itemCount' | 'cardCount'>,
  outcome: FitOutcome,
  reason: string,
  weights: number[] | null,
  id: string | null,
  fitted: Scores | null = null,
  stock: Scores | null = null,
): FitResult {
  return {
    outcome,
    adopted: outcome === 'adopted',
    ...base,
    logLoss: fitted?.logLoss ?? null,
    logLossStock: stock?.logLoss ?? null,
    rmse: fitted?.rmseBins ?? null,
    rmseStock: stock?.rmseBins ?? null,
    weights,
    id,
    reason,
  };
}

export async function fitParameters(
  db: DB,
  userId: string,
  opts: FitOptions = {},
): Promise<FitResult> {
  const rows = db
    .query<ReviewRow, [string]>(
      `SELECT id, card_id, rating, reviewed_at
       FROM reviews
       WHERE user_id = ? AND undone_at IS NULL`,
    )
    .all(userId);
  const prepared = prepareHistory(rows);
  const itemCount = usableItemCount(prepared.cards);
  const base = {
    reviewCount: rows.length,
    itemCount,
    cardCount: prepared.cardCount,
  };

  if (itemCount < MIN_ITEMS) {
    return result(
      base,
      'skipped',
      `Skipped before fitting: ${itemCount} usable items is below the measured ${MIN_ITEMS}-item fitting floor.`,
      null,
      null,
    );
  }

  // The native binding is deliberately loaded only on the fitting path. The
  // scheduling path may import this module for activeWeights and must not pay
  // for, or depend on loading, a native .node module while grading a card.
  const binding = await import('@open-spaced-repetition/binding');
  const items = makeItems(binding, prepared.cards);
  const stockWeights = await stockParameters(binding);
  const fittedWeights = checkedWeights(
    await binding.computeParameters(items, { enableShortTerm: true }),
    'computeParameters',
  );

  if (sameWeights(fittedWeights, stockWeights)) {
    const reason =
      'The binding returned stock parameters within 1e-6, so no personal parameters were fitted.';
    const id = recordFit(db, {
      userId,
      weights: fittedWeights,
      reviews: prepared.reviewCount,
      fitted: null,
      stock: null,
      adopted: false,
      note: reason,
      dryRun: opts.dryRun === true,
    });
    return result(base, 'stock_verbatim', reason, fittedWeights, id);
  }

  let fitted: Scores;
  let stock: Scores;
  try {
    fitted = checkedScores(
      await binding.evaluateWithTimeSeriesSplits(items, { enableShortTerm: true }),
      'evaluateWithTimeSeriesSplits',
    );
    // This asymmetry is intentional. The fitted model needs time-series splits
    // because it learned from this history; stock never saw it, so evaluating
    // stock on the whole same set is already held-out. The raw binding does not
    // apply this adoption gate for us.
    stock = checkedScores(new binding.FSRSBinding(stockWeights).evaluate(items), 'stock evaluate');
  } catch (error) {
    if (!isNotEnoughData(error)) {
      throw new Error(`cannot evaluate fitted scheduler parameters: ${errorMessage(error)}`);
    }

    const reason = `The binding could not measure this history yet: ${errorMessage(error)}`;
    const id = recordFit(db, {
      userId,
      weights: fittedWeights,
      reviews: prepared.reviewCount,
      fitted: null,
      stock: null,
      adopted: false,
      note: reason,
      dryRun: opts.dryRun === true,
    });
    return result(base, 'not_enough_history', reason, fittedWeights, id);
  }

  const adopted = fitted.logLoss + IMPROVEMENT_MARGIN < stock.logLoss;
  const reason = adopted
    ? `Held-out log-loss improved from ${stock.logLoss.toFixed(5)} to ${fitted.logLoss.toFixed(5)}.`
    : `Held-out log-loss ${fitted.logLoss.toFixed(5)} did not beat stock ${stock.logLoss.toFixed(5)} by the ${IMPROVEMENT_MARGIN} adoption margin.`;
  const id = recordFit(db, {
    userId,
    weights: fittedWeights,
    reviews: prepared.reviewCount,
    fitted,
    stock,
    adopted,
    note: adopted ? null : reason,
    dryRun: opts.dryRun === true,
  });

  return result(base, adopted ? 'adopted' : 'not_better', reason, fittedWeights, id, fitted, stock);
}

// ── read-back ────────────────────────────────────────────────────────────────

export function activeWeights(db: DB, userId: string): number[] | null {
  try {
    return weightsFor(db, userId).weights;
  } catch {
    // Null deliberately means stock. A missing or malformed weights blob must
    // not turn a child's review screen into a server error.
    return null;
  }
}

export function fitHistory(db: DB, userId: string): FitRow[] {
  return db
    .query<FitRow, [string]>(
      `SELECT id, user_id, weights, reviews, log_loss, log_loss_stock, rmse,
              rmse_stock, adopted, note, created_at
       FROM scheduler_params
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC`,
    )
    .all(userId);
}
