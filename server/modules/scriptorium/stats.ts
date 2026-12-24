import type { DB } from '../../db.ts';
import { dayKey } from './day.ts';
import { MASTERED_DAYS } from './scheduler.ts';
import { prefsFor } from './prefs.ts';
import { loadGuided } from './guided/store.ts';
import type { Stage } from './guided/rules.ts';
import { deckInUseSql, noteInUseSql } from './set-scope.ts';

/**
 * Is this actually working?
 *
 * Every other change in this phase is an opinion until something measures it.
 * The two numbers that matter are **true retention** — of the cards that came
 * back, how many were actually remembered — and the **forecast**, which is the
 * only warning anyone gets before a wall of reviews arrives.
 *
 * Deliberately computed in TypeScript rather than SQL. The interval a card was
 * on at the moment it was answered is not a stored column, it has to be
 * reconstructed from the previous answer, and doing that with window functions
 * buys nothing at family scale except a dialect to get wrong.
 */

type ReviewRow = {
  id: number;
  card_id: string;
  note_id: string | null;
  guided_recall: number | null;
  user_id: string;
  rating: number;
  state_before: number;
  due_before: string | null;
  reviewed_at: string;
  duration_ms: number | null;
};

/** ts-fsrs State, spelled out because a bare 2 in a filter means nothing. */
const NEW = 0;
const LEARNING = 1;
const REVIEW = 2;
const RELEARNING = 3;

export type RetentionBucket = { reviewed: number; passed: number; retention: number | null };

export type Retention = {
  /** Anki's headline number: cards in Review state only, which is the one FSRS is predicting. */
  mature: RetentionBucket;
  young: RetentionBucket;
  all: RetentionBucket;
  /** Kept separate because same-day learning steps are not what retention means. */
  learning: RetentionBucket;
  relearning: RetentionBucket;
};

const bucket = (): { reviewed: number; passed: number } => ({ reviewed: 0, passed: 0 });
const done = (b: { reviewed: number; passed: number }): RetentionBucket => ({
  ...b,
  retention: b.reviewed ? b.passed / b.reviewed : null,
});

/**
 * Of the cards that came back, how many were actually remembered.
 *
 * `Again` is the only failure — Hard is a pass that hurt, which is exactly what
 * Hard is for. Cards still in learning steps are counted separately: answering
 * a card correctly ten minutes after first seeing it says nothing about whether
 * it will be there in a month, and folding those in is how a retention number
 * flatters itself into uselessness.
 *
 * Young and mature split at three weeks — the same bar the family already uses
 * for "known", so a number here means the same thing as a number on the home
 * screen.
 */
export function retention(db: DB, userId?: string, sinceDays = 365, at = new Date()): Retention {
  const since = new Date(at.getTime() - sinceDays * 86_400_000).toISOString();
  const rows = db
    .query<ReviewRow, [string, string]>(
      `SELECT r.id, r.card_id, r.user_id, r.rating, r.state_before, r.due_before, r.reviewed_at, r.duration_ms,
              r.guided_recall, COALESCE(c.note_id,
                (SELECT e.note_id FROM guided_events e WHERE e.review_id = r.id AND e.kind = 'answer' LIMIT 1)) AS note_id
         FROM reviews r LEFT JOIN cards c ON c.id = r.card_id
        WHERE r.undone_at IS NULL AND r.reviewed_at >= ?2 AND (?1 = '' OR r.user_id = ?1)
        ORDER BY r.card_id, r.user_id, r.id`,
    )
    .all(userId ?? '', since);

  const out = {
    mature: bucket(),
    young: bucket(),
    all: bucket(),
    learning: bucket(),
    relearning: bucket(),
  };

  // The interval a card was on when it was answered is `due_before` minus the
  // moment it was last answered — neither of which is the interval column, and
  // both of which we have.
  const lastSeen = new Map<string, string>();
  const firstDaily = new Map<string, number>();
  const previousDaily = new Map<number, string | undefined>();
  const lastVerseGrade = new Map<string, string>();
  const verseKey = (r: ReviewRow) => JSON.stringify([r.user_id, r.note_id ?? r.card_id]);
  const dailyKey = (r: ReviewRow) => JSON.stringify([verseKey(r), dayKey(r.reviewed_at)]);
  for (const r of rows.toSorted((a, b) => a.reviewed_at.localeCompare(b.reviewed_at) || a.id - b.id)) {
    if (r.rating < 1 || firstDaily.has(dailyKey(r))) continue;
    firstDaily.set(dailyKey(r), r.id);
    previousDaily.set(r.id, lastVerseGrade.get(verseKey(r)));
    lastVerseGrade.set(verseKey(r), r.reviewed_at);
  }
  for (const r of rows) {
    const key = `${r.card_id} ${r.user_id}`;
    const prev = r.guided_recall === 1 ? previousDaily.get(r.id) : lastSeen.get(key);
    lastSeen.set(key, r.reviewed_at);

    // A guided recall is already a review, never an event-based second vote.
    // Only its first daily grade can measure retention. Legacy rows keep their
    // previous treatment, including history for a person who never opts in.
    if (r.guided_recall === 1 && firstDaily.get(dailyKey(r)) !== r.id) continue;

    const passed = r.rating !== 1;
    // A rating of 0 is a READ-THROUGH: the verse shown whole, nothing asked. It
    // cannot be passed or failed, so folding it in gives a retention that can
    // only go up.
    if (r.rating === 0) continue;
    if (r.state_before === NEW) continue; // a first meeting cannot be "retained"
    if (r.state_before === LEARNING) {
      out.learning.reviewed++;
      if (passed) out.learning.passed++;
      continue;
    }
    if (r.state_before === RELEARNING) {
      out.relearning.reviewed++;
      if (passed) out.relearning.passed++;
      continue;
    }
    if (r.state_before !== REVIEW) continue;

    out.all.reviewed++;
    if (passed) out.all.passed++;

    const days =
      prev && r.due_before
        ? (new Date(r.due_before).getTime() - new Date(prev).getTime()) / 86_400_000
        : null;
    // No previous answer recorded means the interval is unknowable, not zero —
    // count it in the total and leave it out of the split rather than quietly
    // calling it young.
    if (days === null) continue;
    const b = days >= MASTERED_DAYS ? out.mature : out.young;
    b.reviewed++;
    if (passed) b.passed++;
  }

  return {
    mature: done(out.mature),
    young: done(out.young),
    all: done(out.all),
    learning: done(out.learning),
    relearning: done(out.relearning),
  };
}

export type ForecastDay = { day: string; due: number; household: number };

type VerseSchedule = {
  user_id: string;
  note_id: string;
  due: string;
  state: number;
  scheduled_days: number;
  suspended: number;
  leech: number;
  stage?: Stage;
};

/** Same read-only stage derivation as the planner, including untouched legacy passages. */
function verseSchedules(db: DB, userId?: string, at = new Date()): VerseSchedule[] {
  const rows = db.query<VerseSchedule, [string]>(
    `SELECT vs.user_id, vs.note_id, vs.due, vs.state, vs.scheduled_days, vs.suspended, vs.leech
       FROM verse_state vs JOIN notes n ON n.id = vs.note_id AND n.kind = 'verse'
       JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = vs.user_id
      WHERE (?1 = '' OR vs.user_id = ?1) AND ${deckInUseSql(db, 'n.deck_id')}`,
  ).all(userId ?? '');
  for (const user of new Set(rows.map(row => row.user_id))) {
    if (!prefsFor(db, user).guided_learning) continue;
    const { state } = loadGuided(db, user, at);
    for (const row of rows) if (row.user_id === user) row.stage = state.passages[row.note_id]!.stage;
  }
  return rows;
}

const scheduledVerse = (row: VerseSchedule) => row.stage
  ? row.stage === 'recall' || row.stage === 'maintaining'
  : row.state !== NEW;

/**
 * What the next few weeks look like.
 *
 * Anything already overdue lands on the first day, because that is where it
 * actually is — a forecast that draws a backlog as evenly spread history is the
 * one thing a forecast must not do.
 */
export function forecast(db: DB, userId: string, days = 21, at = new Date()): ForecastDay[] {
  const until = new Date(at.getTime() + days * 86_400_000).toISOString();
  const mine = db
    .query<{ due: string }, [string, string]>(
      `SELECT rs.due FROM review_state rs
         JOIN cards c ON c.id = rs.card_id
         JOIN notes n ON n.id = c.note_id
         JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1
        WHERE rs.user_id = ?1 AND rs.suspended = 0 AND rs.state <> 0 AND rs.due <= ?2 AND ${deckInUseSql(db, 'n.deck_id')}`,
    )
    .all(userId, until);
  const house = db
    .query<{ due: string }, [string]>(
      `SELECT rs.due FROM review_state rs JOIN cards c ON c.id = rs.card_id
        WHERE rs.suspended = 0 AND rs.state <> 0 AND rs.due <= ? AND ${noteInUseSql(db, 'c.note_id')}`,
    )
    .all(until);
  const verses = verseSchedules(db, undefined, at).filter(row =>
    !row.suspended && scheduledVerse(row) && row.due <= until);
  mine.push(...verses.filter(row => row.user_id === userId));
  house.push(...verses);

  const today = dayKey(at);
  const tally = (rows: { due: string }[]) => {
    const m = new Map<string, number>();
    for (const r of rows) {
      const k = r.due < at.toISOString() ? today : dayKey(r.due);
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const a = tally(mine);
  const b = tally(house);

  const out: ForecastDay[] = [];
  for (let i = 0; i < days; i++) {
    const d = dayKey(new Date(at.getTime() + i * 86_400_000));
    out.push({ day: d, due: a.get(d) ?? 0, household: b.get(d) ?? 0 });
  }
  return out;
}

export type DailyEffort = { day: string; reviews: number; minutes: number };

/** What the last few weeks actually cost, in cards and in minutes. */
export function effort(db: DB, userId: string, days = 28, at = new Date()): DailyEffort[] {
  const since = new Date(at.getTime() - days * 86_400_000).toISOString();
  const rows = db
    .query<{ reviewed_at: string; duration_ms: number | null }, [string, string]>(
      // Reads excluded: the minutes she spent being read TO are not the
      // minutes she spent recalling, and a day of taps is not a day of work.
      `SELECT r.reviewed_at,
              CASE WHEN EXISTS (SELECT 1 FROM guided_events e WHERE e.review_id = r.id AND e.kind = 'answer')
                   THEN 0 ELSE r.duration_ms END AS duration_ms
         FROM reviews r
        WHERE r.user_id = ? AND r.undone_at IS NULL AND r.rating >= 1 AND r.reviewed_at >= ?`,
    )
    .all(userId, since);

  const m = new Map<string, { reviews: number; ms: number }>();
  for (const r of rows) {
    const k = dayKey(r.reviewed_at);
    const cur = m.get(k) ?? { reviews: 0, ms: 0 };
    cur.reviews++;
    // A card left open while somebody answers the door is not twenty minutes of
    // study. Anki caps the same way; without it one abandoned tab owns the mean.
    cur.ms += Math.min(r.duration_ms ?? 0, 120_000);
    m.set(k, cur);
  }
  // Server-measured accepted time already includes guided recalls and their
  // read-throughs. Undos refund these totals; do not re-sum the permanent log.
  const practice = db.query<{ day: string; spent_ms: number }, [string, string]>(
    'SELECT day, spent_ms FROM guided_days WHERE user_id = ? AND day >= ?',
  ).all(userId, dayKey(since));
  for (const row of practice) {
    const cur = m.get(row.day) ?? { reviews: 0, ms: 0 };
    cur.ms += row.spent_ms;
    m.set(row.day, cur);
  }

  const out: DailyEffort[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = dayKey(new Date(at.getTime() - i * 86_400_000));
    const v = m.get(d);
    out.push({ day: d, reviews: v?.reviews ?? 0, minutes: v ? Math.round(v.ms / 600) / 100 : 0 });
  }
  return out;
}

export type Shelf = { new: number; learning: number; review: number; mastered: number; suspended: number; leech: number; waiting?: number };

/** Where this person's cards actually stand. */
export function shelf(db: DB, userId: string): Shelf {
  const rows = db
    .query<{ state: number; scheduled_days: number; suspended: number; leech: number }, [string]>(
      `SELECT rs.state, rs.scheduled_days, rs.suspended, rs.leech
         FROM review_state rs
         JOIN cards c ON c.id = rs.card_id
         JOIN notes n ON n.id = c.note_id
         JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1
        WHERE rs.user_id = ?1 AND ${deckInUseSql(db, 'n.deck_id')}`,
    )
    .all(userId);

  const out: Shelf = { new: 0, learning: 0, review: 0, mastered: 0, suspended: 0, leech: 0 };
  if (prefsFor(db, userId).guided_learning) out.waiting = 0;
  for (const r of rows) {
    if (r.suspended) out.suspended++;
    if (r.leech) out.leech++;
    if (r.state === NEW) out.new++;
    else if (r.state === LEARNING || r.state === RELEARNING) out.learning++;
    else if (r.scheduled_days >= MASTERED_DAYS) out.mastered++;
    else out.review++;
  }
  for (const r of verseSchedules(db, userId)) {
    if (r.suspended) out.suspended++;
    if (r.leech) out.leech++;
    if (r.stage === 'waiting') out.waiting!++;
    else if (r.stage === 'new' || (!r.stage && r.state === NEW)) out.new++;
    else if (r.stage && !scheduledVerse(r)) out.learning++;
    else if (!r.stage && (r.state === LEARNING || r.state === RELEARNING)) out.learning++;
    else if (r.scheduled_days >= MASTERED_DAYS) out.mastered++;
    else out.review++;
  }
  return out;
}

/**
 * Everything the statistics screen needs, in one call.
 *
 * `target` is on here so the screen can say whether the measured retention is
 * anywhere near what this person asked for — a retention of 0.82 is a problem
 * against a target of 0.9 and a triumph against 0.8, and the number alone
 * cannot tell you which.
 */
export function statsFor(db: DB, userId: string, at = new Date()) {
  return {
    target: prefsFor(db, userId).desired_retention,
    retention: retention(db, userId, 365, at),
    forecast: forecast(db, userId, 21, at),
    effort: effort(db, userId, 28, at),
    shelf: shelf(db, userId),
  };
}
