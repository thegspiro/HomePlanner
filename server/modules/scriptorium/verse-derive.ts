import type { DB } from '../../db.ts';
import { usesOldScheduler, requireOldScheduler, oldSchedulerSql } from './anki-state.ts';
import {
  collapsedRungs,
  rungsFor,
  type LadderOrderCard,
  type LadderOrderNote,
} from './ladder-order.ts';
import { prefsFor } from './prefs.ts';
import {
  emptyVerseState,
  replayVerse,
  type VerseAnswer,
  type VerseState,
} from './verse-grade.ts';

/**
 * Turn months of card history into verse ladders, without losing a day of it.
 *
 * Nothing is invented here and nothing is thrown away: every `verse_state` row
 * is `replayVerse` over that person's own `reviews` for that note, which is the
 * same function the live path and undo use. The review log is never rewritten —
 * it stays the permanent record, and these rows are derived from it, which is
 * why running this twice is a no-op and why a bad derivation is fixable by
 * running it again rather than by restoring a backup.
 *
 * The verse notes' `review_state` rows go afterwards, deliberately in this file
 * rather than in the migration SQL: the DELETE should only happen once the code
 * that can prove the rebuild worked has actually run.
 */

type NoteRowForDerive = LadderOrderNote & { id: string; deck_id: string };

export type DeriveCounts = {
  /** Verse notes seen. */
  verses: number;
  /** People carrying at least one of them. */
  members: number;
  /** `verse_state` rows written. */
  rows: number;
  /** `review_state` rows removed because their card belongs to a verse note. */
  deletedReviewStates: number;
};

const UPSERT = `INSERT INTO verse_state
    (note_id, user_id, level, due, stability, difficulty, elapsed_days, scheduled_days,
     learning_steps, reps, lapses, state, last_review, read_at, graded_on, session_day,
     climbs, shows, pending, suspended, buried_on, leech, leech_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(note_id, user_id) DO UPDATE SET
    level = excluded.level,
    due = excluded.due,
    stability = excluded.stability,
    difficulty = excluded.difficulty,
    elapsed_days = excluded.elapsed_days,
    scheduled_days = excluded.scheduled_days,
    learning_steps = excluded.learning_steps,
    reps = excluded.reps,
    lapses = excluded.lapses,
    state = excluded.state,
    last_review = excluded.last_review,
    read_at = excluded.read_at,
    graded_on = excluded.graded_on,
    session_day = excluded.session_day,
    climbs = excluded.climbs,
    shows = excluded.shows,
    pending = excluded.pending,
    suspended = excluded.suspended,
    buried_on = excluded.buried_on,
    leech = excluded.leech,
    leech_at = excluded.leech_at`;

function writeState(db: DB, state: VerseState): void {
  requireOldScheduler(db, state.user_id);
  db.query(UPSERT).run(
    state.note_id,
    state.user_id,
    state.level,
    state.due,
    state.stability,
    state.difficulty,
    state.elapsed_days,
    state.scheduled_days,
    state.learning_steps,
    state.reps,
    state.lapses,
    state.state,
    state.last_review,
    state.read_at,
    state.graded_on,
    state.session_day,
    state.climbs,
    state.shows,
    state.pending,
    state.suspended,
    state.buried_on,
    state.leech,
    state.leech_at,
  );
}

type Held = {
  suspended: number;
  buried_on: string | null;
  due: string;
  leech: number;
  leech_at: string | null;
};

/**
 * The weights a given answer was given under, resolved from its own row.
 *
 * `scheduler_params` is exactly this table: a fitted set, kept by id. One
 * lookup per distinct id per derivation, cached, because a fold over six
 * children's history asks the same question thousands of times.
 */
function weightsResolver(db: DB): (paramsId: string | null) => number[] | null {
  const cache = new Map<string, number[] | null>();
  return (paramsId) => {
    if (!paramsId) return null;
    const hit = cache.get(paramsId);
    if (hit !== undefined) return hit;
    const row = db
      .query<{ weights: string }, [string]>(
        'SELECT weights FROM scheduler_params WHERE id = ?',
      )
      .get(paramsId);
    let weights: number[] | null = null;
    if (row) {
      try {
        const parsed = JSON.parse(row.weights) as unknown;
        if (Array.isArray(parsed) && parsed.length >= 17) weights = parsed as number[];
      } catch {
        weights = null;
      }
    }
    cache.set(paramsId, weights);
    return weights;
  };
}

/**
 * A verse whose every card was parked stays parked.
 *
 * The family's shelf carries 56 legacy twins that were retired on 8/24 by
 * suspending every one of their cards for everybody. Suspension lived on
 * `review_state`, and the derivation reads `reviews`, so without this each of
 * those twins would come back on the day of the migration as a brand-new verse
 * in the children's queues — 56 verses nobody asked for, in the one module
 * where a wrong queue costs the family real mornings.
 *
 * The test is ALL, not ANY: a person part-way through parking a single fat rung
 * has not retired the verse, and reading that as a retirement would park a
 * verse she is still learning. A person with no `review_state` rows at all —
 * she never met the verse — is not parked either.
 *
 * Read BEFORE `deriveVerseStates` deletes those rows, which is why the map is
 * built outside the transaction rather than asked for per pair.
 */
function retiredPairs(db: DB): Set<string> {
  const rows = db
    .query<{ user_id: string; note_id: string; cards: number; parked: number }, []>(
      `SELECT rs.user_id, c.note_id,
              COUNT(*) AS cards,
              SUM(CASE WHEN rs.suspended = 1 THEN 1 ELSE 0 END) AS parked
         FROM review_state rs
         JOIN cards c ON c.id = rs.card_id
         JOIN notes n ON n.id = c.note_id
        WHERE n.kind = 'verse'
        GROUP BY rs.user_id, c.note_id`,
    )
    .all();
  return new Set(
    rows
      .filter((row) => row.cards > 0 && row.parked === row.cards)
      .map((row) => `${row.user_id}|${row.note_id}`),
  );
}

/**
 * What a re-derivation must NOT invent.
 *
 * Parking is a person's decision rather than a consequence of the log, so
 * `suspended` and `buried_on` survive — otherwise an undo would quietly
 * un-park a verse a grown-up parked.
 *
 * `due` is the subtler one, and it is only held for a verse with NO history.
 * An empty state's due date is just "whenever this was minted", so deriving it
 * twice produced two different millisecond stamps and the pass stopped being
 * idempotent — measured, not reasoned about. Once there is a single answer the
 * due date IS derived, and the log wins.
 */
function heldFor(
  existing: Partial<Held> | null | undefined,
  derived: VerseState,
  hasHistory: boolean,
  retired = false,
): Held {
  return {
    // An existing row's flag wins in BOTH directions: a grown-up who parked
    // this verse keeps it parked, and one who un-parked a retired twin does not
    // have the migration park it again behind her.
    suspended: existing?.suspended ?? (retired ? 1 : 0),
    buried_on: existing?.buried_on ?? null,
    due: !hasHistory && existing?.due ? existing.due : derived.due,
    // `leech` is the same class of fact: a grown-up who cleared the flag has
    // said "we have sat down with her, this one is fine now", and re-deriving
    // — which an undo does on every tap — must not raise it again from a
    // lapse count that has not changed since. Only a NEW row takes the flag
    // the log implies.
    leech: existing?.leech ?? derived.leech,
    leech_at: existing?.leech === undefined ? derived.leech_at : existing.leech_at ?? null,
  };
}

function schedulingFor(db: DB, userId: string, weights: ReturnType<typeof weightsResolver>) {
  const prefs = prefsFor(db, userId);
  return {
    retention: prefs.desired_retention,
    // Per ROW, from each answer's own `params_id` — not this person's current
    // set. A refit must not rewrite what already happened.
    weights,
    leech_threshold: prefs.leech_threshold,
  };
}

function cardsFor(db: DB, noteId: string): LadderOrderCard[] {
  return db
    .query<{ card_id: string; template: string }, [string]>(
      'SELECT id AS card_id, template FROM cards WHERE note_id = ? ORDER BY ord, template',
    )
    .all(noteId);
}

function noteFor(db: DB, noteId: string): NoteRowForDerive | null {
  return (
    db
      .query<NoteRowForDerive, [string]>(
        `SELECT id, deck_id, kind, reference, text, masks, extras
           FROM notes WHERE id = ? AND kind = 'verse'`,
      )
      .get(noteId) ?? null
  );
}

/**
 * One person's ladder on one verse, rebuilt from her own answers.
 *
 * This is what undo calls: mark the answer undone, then ask this for the truth.
 * Returns the empty state for a note that is not a verse or a person who is not
 * on its deck, so a caller never has to special-case those.
 */
export function deriveVerseState(
  db: DB,
  noteId: string,
  userId: string,
  at = new Date(),
): VerseState {
  const note = noteFor(db, noteId);
  if (!note) return emptyVerseState(noteId, userId, at);

  const log = db
    .query<VerseAnswer & { note_id: string }, [string, string]>(
      `SELECT r.card_id, r.rating, r.reviewed_at, r.level_before, r.state_before,
              r.due_after, r.params_id, c.note_id
         FROM reviews r
         JOIN cards c ON c.id = r.card_id
        WHERE c.note_id = ? AND r.user_id = ? AND r.undone_at IS NULL
        ORDER BY r.reviewed_at, r.id`,
    )
    .all(noteId, userId);

  const existing = db
    .query<Held, [string, string]>(
      `SELECT suspended, buried_on, due, leech, leech_at
         FROM verse_state WHERE note_id = ? AND user_id = ?`,
    )
    .get(noteId, userId);

  const noteCards = cardsFor(db, noteId);
  const derived = replayVerse(log, rungsFor(note, noteCards), {
    note_id: noteId,
    user_id: userId,
    at,
    collapsed: collapsedRungs(note, noteCards),
    ...schedulingFor(db, userId, weightsResolver(db)),
  });
  const state = {
    ...derived,
    ...heldFor(
      existing,
      derived,
      log.length > 0,
      retiredPairs(db).has(`${userId}|${noteId}`),
    ),
  };
  writeState(db, state);
  return state;
}

/**
 * The three questions the DELETE is allowed to run behind.
 *
 * Thrown, not logged, and called inside the transaction: a failure rolls the
 * whole derivation back and the per-card schedules stay exactly where they
 * were. Each one has a shape of wrongness attached to it that would otherwise
 * be silent until a child opened the app.
 */
function assertDerivationSound(
  db: DB,
  expected: { expectedRows: number; reviewsBefore: number },
): void {
  // 1. One ladder per (verse note, member). Fewer means somebody's history was
  //    dropped on the floor; more means a stale pair survived a deck change.
  const written = db
    .query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM verse_state WHERE ${oldSchedulerSql(db, 'verse_state.user_id')}`)
    .get()!.n;
  const pairs = db
    .query<{ n: number }, []>(
      `SELECT COUNT(*) AS n FROM notes n
         JOIN deck_members dm ON dm.deck_id = n.deck_id
        WHERE n.kind = 'verse' AND ${oldSchedulerSql(db, 'dm.user_id')}`,
    )
    .get()!.n;
  if (written !== pairs || written !== expected.expectedRows) {
    throw new Error(
      `verse ladders: wrote ${expected.expectedRows}, found ${written}, expected ` +
        `${pairs} (verse notes × members) — refusing to delete the card schedules`,
    );
  }

  // 2. No level past the top of its own ladder. `level` INDEXES the rung list,
  //    so a level above it renders nothing at all — a blank screen for a child
  //    whose history was the whole point of this pass.
  const cards = new Map<string, LadderOrderCard[]>();
  for (const row of db
    .query<{ note_id: string; card_id: string; template: string }, []>(
      `SELECT c.note_id, c.id AS card_id, c.template
         FROM cards c JOIN notes n ON n.id = c.note_id
        WHERE n.kind = 'verse' ORDER BY c.ord, c.template`,
    )
    .all()) {
    const list = cards.get(row.note_id) ?? [];
    list.push({ card_id: row.card_id, template: row.template });
    cards.set(row.note_id, list);
  }
  const ceilings = new Map<string, number>();
  for (const note of db
    .query<NoteRowForDerive, []>(
      `SELECT id, deck_id, kind, reference, text, masks, extras
         FROM notes WHERE kind = 'verse'`,
    )
    .all()) {
    ceilings.set(note.id, rungsFor(note, cards.get(note.id) ?? []).length - 1);
  }
  for (const row of db
    .query<{ note_id: string; user_id: string; level: number }, []>(
      `SELECT note_id, user_id, level FROM verse_state WHERE ${oldSchedulerSql(db, 'verse_state.user_id')}`,
    )
    .all()) {
    const ceiling = ceilings.get(row.note_id);
    if (ceiling === undefined || row.level > Math.max(0, ceiling)) {
      throw new Error(
        `verse ladders: ${row.user_id} is on rung ${row.level} of ${row.note_id}, ` +
          `whose ladder ends at ${ceiling} — refusing to delete the card schedules`,
      );
    }
  }

  // 3. The review log did not move. It is the permanent record every one of
  //    these ladders was derived from, and a pass that edited it has rewritten
  //    its own evidence.
  const reviewsAfter = db
    .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews')
    .get()!.n;
  if (reviewsAfter !== expected.reviewsBefore) {
    throw new Error(
      `verse ladders: the review log changed (${expected.reviewsBefore} → ${reviewsAfter}) ` +
        '— refusing to delete the card schedules',
    );
  }
}

/**
 * Every verse, every person on its deck, in one pass.
 *
 * Then — and only then — the verse notes' `review_state` rows go. Their history
 * is not in those rows; it is in `reviews`, which is exactly why this is safe
 * and why it is reversible by re-running the derivation.
 */
export function deriveVerseStates(
  db: DB,
  opts: { at?: Date } = {},
): DeriveCounts {
  const at = opts.at ?? new Date();

  const notes = db
    .query<NoteRowForDerive, []>(
      `SELECT id, deck_id, kind, reference, text, masks, extras
         FROM notes WHERE kind = 'verse' ORDER BY sort, id`,
    )
    .all();

  const membersByDeck = new Map<string, string[]>();
  for (const row of db
    // guests: returns no other person's name: ids only; users join orders deck members for derivation
    .query<{ deck_id: string; user_id: string }, []>(
      `SELECT dm.deck_id, dm.user_id
         FROM deck_members dm
         JOIN users u ON u.id = dm.user_id
        ORDER BY u.sort, dm.user_id`,
    )
    .all()) {
    const list = membersByDeck.get(row.deck_id) ?? [];
    list.push(row.user_id);
    membersByDeck.set(row.deck_id, list);
  }

  const cards = new Map<string, LadderOrderCard[]>();
  for (const row of db
    .query<{ note_id: string; card_id: string; template: string }, []>(
      `SELECT c.note_id, c.id AS card_id, c.template
         FROM cards c JOIN notes n ON n.id = c.note_id
        WHERE n.kind = 'verse'
        ORDER BY c.ord, c.template`,
    )
    .all()) {
    const list = cards.get(row.note_id) ?? [];
    list.push({ card_id: row.card_id, template: row.template });
    cards.set(row.note_id, list);
  }

  // The whole log for every verse note, once, grouped in memory. One query per
  // (note, person) would be ~2,000 queries on the family's own shelf.
  const logs = new Map<string, VerseAnswer[]>();
  for (const row of db
    .query<VerseAnswer & { note_id: string; user_id: string }, []>(
      `SELECT r.user_id, c.note_id, r.card_id, r.rating, r.reviewed_at,
              r.level_before, r.state_before, r.due_after, r.params_id
         FROM reviews r
         JOIN cards c ON c.id = r.card_id
         JOIN notes n ON n.id = c.note_id
        WHERE n.kind = 'verse' AND r.undone_at IS NULL
        ORDER BY r.reviewed_at, r.id`,
    )
    .all()) {
    const key = `${row.user_id}|${row.note_id}`;
    const list = logs.get(key) ?? [];
    list.push(row);
    logs.set(key, list);
  }

  const existing = new Map<string, Held>();
  for (const row of db
    .query<Held & { note_id: string; user_id: string }, []>(
      `SELECT note_id, user_id, suspended, buried_on, due, leech, leech_at
         FROM verse_state`,
    )
    .all()) {
    existing.set(`${row.user_id}|${row.note_id}`, row);
  }

  // Read while the card rows are still here; the DELETE below is what makes it
  // unanswerable afterwards.
  const retired = retiredPairs(db);

  const weights = weightsResolver(db);
  const scheduling = new Map<string, ReturnType<typeof schedulingFor>>();
  const people = new Set<string>();
  let rows = 0;
  let deletedReviewStates = 0;
  // The permanent record, counted before a single row is written. `reviews` is
  // what every ladder is derived FROM, so a derivation that changed it has
  // rewritten its own evidence.
  const reviewsBefore = db
    .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews')
    .get()!.n;

  db.transaction(() => {
    for (const note of notes) {
      const noteCards = cards.get(note.id) ?? [];
      const rungs = rungsFor(note, noteCards);
      const collapsed = collapsedRungs(note, noteCards);
      for (const userId of membersByDeck.get(note.deck_id) ?? []) {
        if (!usesOldScheduler(db, userId)) continue;
        people.add(userId);
        let dials = scheduling.get(userId);
        if (!dials) {
          dials = schedulingFor(db, userId, weights);
          scheduling.set(userId, dials);
        }
        const key = `${userId}|${note.id}`;
        const log = logs.get(key) ?? [];
        const derived = replayVerse(log, rungs, {
          note_id: note.id,
          user_id: userId,
          at,
          collapsed,
          ...dials,
        });
        writeState(db, {
          ...derived,
          ...heldFor(existing.get(key), derived, log.length > 0, retired.has(key)),
        });
        rows++;
      }
    }

    // ── prove it before deleting anything ───────────────────────────────────
    //
    // This DELETE is the irreversible half of the migration: the children's
    // per-card schedules, gone, on the strength of rows written a few lines
    // above. It runs INSIDE the transaction and after these three questions,
    // so a wrong derivation rolls back and the family keeps what it had. The
    // repo's own rule — audit the audit — says a sweep must first prove it
    // looked at something, which is why each of these throws rather than logs.
    assertDerivationSound(db, { expectedRows: rows, reviewsBefore });

    // A verse's schedule now lives on the verse. Leaving the per-card rows
    // behind would leave a second, disagreeing schedule for the same material —
    // and `planDay` would happily serve from it.
    deletedReviewStates = db
      .query(
        `DELETE FROM review_state
           WHERE ${oldSchedulerSql(db, 'review_state.user_id')} AND card_id IN (
             SELECT c.id FROM cards c JOIN notes n ON n.id = c.note_id
              WHERE n.kind = 'verse'
           )`,
      )
      .run().changes;
  })();

  return { verses: notes.length, members: people.size, rows, deletedReviewStates };
}

/** Code-owned checkpoint: SQL cannot safely replay the family's answer history. */
export const SCRAMBLE_REPLAY_CHECKPOINT = 'scriptorium/007_scramble_ladder_replay';

/**
 * Translate an already-migrated ladder once, without rescheduling a single
 * verse or overruling an explicit forget/due/parking decision. The checkpoint
 * and the translated rows commit together; a failed replay leaves neither.
 */
export function migrateScrambleLadders(db: DB, at = new Date()): boolean {
  return db.transaction(() => {
    if (db.query('SELECT 1 FROM _migrations WHERE name = ?').get(SCRAMBLE_REPLAY_CHECKPOINT)) {
      return false;
    }
    const before = db.query<VerseState, []>('SELECT * FROM verse_state').all().filter(row => usesOldScheduler(db, row.user_id));
    const reviews = JSON.stringify(db.query('SELECT * FROM reviews ORDER BY id').all());
    for (const held of before) {
      const blank = held.level === 0 && held.state === 0 && held.reps === 0 && held.read_at === null;
      if (!blank && !db.query(`SELECT 1 FROM reviews r JOIN cards c ON c.id = r.card_id
        WHERE c.note_id = ? AND r.user_id = ? AND r.undone_at IS NULL LIMIT 1`)
        .get(held.note_id, held.user_id)) {
        throw new Error(`scramble replay: established verse state ${held.note_id}/${held.user_id} ` +
          'has no active linked review history — refusing to translate progress');
      }
    }
    for (const held of before) {
      // Deck opt-out intentionally retains a person's history and schedule.
      // Translate existing pairs, including inactive members; the original
      // #84 all-current-members derivation has a different count invariant.
      const translated = deriveVerseState(db, held.note_id, held.user_id, at);
      // Only the level coordinate changes. All session facts and FSRS fields
      // stay as they were: inserting a prompt cannot spend extra daily ration.
      // A forgotten verse may already have been read again before this boot;
      // replaying its old Goods would revive progress that was explicitly reset.
      const restarted = held.state === 0 && held.reps === 0 && held.level <= 1;
      if (!restarted && (translated.level < held.level || translated.reps < held.reps)) {
        throw new Error(`scramble replay: linked history cannot support established progress for ` +
          `${held.note_id}/${held.user_id} — refusing to lower progress`);
      }
      writeState(db, {
        ...held,
        level: restarted ? held.level : translated.level,
      });
    }
    if (JSON.stringify(db.query('SELECT * FROM reviews ORDER BY id').all()) !== reviews) {
      throw new Error('scramble replay changed the permanent review log');
    }
    db.query('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
      .run(SCRAMBLE_REPLAY_CHECKPOINT, at.toISOString());
    return true;
  })();
}
