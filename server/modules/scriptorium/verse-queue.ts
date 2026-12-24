import type { DB } from '../../db.ts';
import { requireOldScheduler, usesOldScheduler } from './anki-state.ts';
import { studySwitched } from './study/state.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { READ_TEMPLATE, renderCard, type NoteRow } from './content.ts';
import { dayKey } from './day.ts';
import {
  maxLevelFor,
  rungsFor,
  type LadderOrderCard,
  type Rung,
} from './ladder-order.ts';
import { balancedDue } from './load.ts';
import { passageKey } from './ladder.ts';
import { prefsFor, weightsFor, type SchedulerPrefs } from './prefs.ts';
import { emptyState, MASTERED_DAYS, preview, Rating, type Grade } from './scheduler.ts';
import {
  emptyVerseState,
  MAX_SHOWS_PER_DAY,
  stepVerse,
  type VerseState,
} from './verse-grade.ts';
import { deriveVerseState } from './verse-derive.ts';
import { forgetGuidedPassage, invalidateGuidedTask } from './guided/lifecycle.ts';
import { guidedWaitingForParts } from './guided/store.ts';
import { deckInUseSql, noteInUseSql } from './set-scope.ts';

/**
 * THE VERSE PATH: what a day's scripture is, and what answering it does.
 *
 * `queue.ts` schedules CARDS and still does, for the catechism and the Japanese
 * deck. This file schedules VERSES, which is the whole of tracked issue: one FSRS
 * schedule per (verse, person), a `level` saying how hard the next prompt is,
 * and a round-robin that never asks the same verse twice in a row while another
 * verse is waiting.
 *
 * Kept beside `queue.ts` rather than inside it because the two now answer
 * different questions with different tables, and a reader chasing "why did
 * Leo get this prompt" should not have to work out which half of a two
 * thousand line file is talking to her.
 *
 * The card path's ladder gate (`gate_days`, the L1/L2/L3 bands, the sibling
 * burial) does NOT run here and cannot: a verse is one row now, so there are no
 * siblings to hold back and no bar for a level to wait behind. `gate_days`
 * survives in the schema and on the Keeper's desk because the card path's
 * `basic_reversed` twins still use it; nothing in this file reads it.
 */

/** A verse is answered at a rung; this is the pair the queue serves. */
export type VersePlanRow = {
  note_id: string;
  /**
   * The card whose template renders this rung.
   *
   * The read-through has no card of its own, so it borrows the note's
   * `ref2text` — the same card the log writes its rating-0 row against. Only a
   * verse with no cards at all has none, and such a verse has no ladder either.
   */
  card_id: string;
  /** The rung's card template, or `read` for the bottom rung. */
  template: string;
  level: number;
  max_level: number;
  state: number;
  leech: number;
  deck_id: string;
};

export type VersePlan = {
  rows: VersePlanRow[];
  /**
   * Verses admitted that had NOT already been graded today.
   *
   * The day's ceiling is ONE budget across both schedulers — the dial says how
   * much work this person is handed today, not how much of each kind — so the
   * card path is told what is left rather than starting over.
   */
  used: number;
  /** Verses met for the first time today — a read served. */
  fresh: number;
  /** Verses already in circulation and served today. */
  review: number;
  /** Due verses held back by the day's ceiling. */
  backlog: number;
  /** Served verses flagged stuck. */
  leeches: number;
  /** This pool still has verse work, but the day's budget is spent. */
  budgetSpent: boolean;
};

type VerseRow = VerseState & {
  deck_id: string;
  deck_name: string;
  learn_in_order: number;
  kind: NoteRow['kind'];
  reference: string | null;
  text: string;
  prompt: string | null;
  masks: string | null;
  media: string | null;
  source: string | null;
  tags: string | null;
  extras: string | null;
  sort: number;
};

type Candidate = VerseRow & { rungs: Rung[]; max_level: number };

/** Everything the ladder and the render need, for one person, in one query. */
const candidateSql = (db: DB) => `SELECT vs.*, n.deck_id, d.name AS deck_name, d.learn_in_order, n.kind, n.reference,
                              n.text, n.prompt, n.masks, n.media, n.source, n.tags,
                              n.extras, n.sort
                         FROM verse_state vs
                         JOIN notes n ON n.id = vs.note_id
                         JOIN decks d ON d.id = n.deck_id
                         JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1
                        WHERE vs.user_id = ?1 AND n.kind = 'verse' AND ${deckInUseSql(db, 'n.deck_id')}
                        ORDER BY n.sort, n.id`;

/**
 * The note as the RENDERER may see it.
 *
 * `extras` is deliberately dropped even though the query selected it: the
 * ladder needs the omission list, and `content.ts` treats an ABSENT `extras` as
 * permission to rebuild the payload canonically from the passage — which is the
 * behaviour `queue.ts` has always had and the one its tests pin.
 */
function renderableNote(row: VerseRow): NoteRow {
  return {
    id: row.note_id,
    deck_id: row.deck_id,
    kind: row.kind,
    reference: row.reference,
    text: row.text,
    prompt: row.prompt,
    masks: row.masks,
    tags: row.tags,
    media: row.media,
    source: row.source,
    sort: row.sort,
  };
}

function cardsByNote(db: DB, noteIds: readonly string[]): Map<string, LadderOrderCard[]> {
  const out = new Map<string, LadderOrderCard[]>();
  if (noteIds.length === 0) return out;
  const marks = noteIds.map(() => '?').join(',');
  for (const row of db
    .query<{ note_id: string; card_id: string; template: string }, string[]>(
      `SELECT note_id, id AS card_id, template FROM cards
        WHERE note_id IN (${marks}) ORDER BY ord, template`,
    )
    .all(...noteIds)) {
    const list = out.get(row.note_id) ?? [];
    list.push({ card_id: row.card_id, template: row.template });
    out.set(row.note_id, list);
  }
  return out;
}

/** Shared read-only ladder source for grading, the ladder view and guided activation. */
export function verseCandidatesFor(db: DB, userId: string): Candidate[] {
  const rows = db.query<VerseRow, [string]>(candidateSql(db)).all(userId);
  const cards = cardsByNote(db, rows.map((row) => row.note_id));
  return rows.map((row) => {
    const rungs = rungsFor(row, cards.get(row.note_id) ?? []);
    return { ...row, rungs, max_level: maxLevelFor(rungs) };
  });
}

export type WaitingFor = {
  note_id: string;
  reference: string | null;
  level: number;
  needs: number;
  reason: 'halfway' | 'supported' | 'tomorrow';
};

/**
 * One decision for queue admission and the ladder's explanation. The input is
 * the person's FULL candidate list, in sort/id order: a buried or shows-capped
 * predecessor still matters, and even a suspended part's first read spends
 * this deck's one new part for the family day.
 */
function waitingForParts(candidates: readonly Candidate[], at: Date): Map<string, WaitingFor> {
  const waiting = new Map<string, WaitingFor>();
  const previous = new Map<string, Candidate>();
  const readToday = new Map<string, Candidate>();
  const today = dayKey(at);
  const met = (part: Candidate) => part.state !== 0 || part.read_at !== null;
  const needs = (part: Candidate) => {
    const halfHidden = part.rungs.find(rung => rung.fraction >= 0.5);
    // A Keeper can omit the recital and every cloze, leaving only scrambles.
    // Alex's 2026-09-28 decision: use the highest remaining rung in that case.
    // A read-only/empty ladder consequently needs level zero, plus being met.
    return halfHidden ? Math.min(halfHidden.index + 1, part.max_level) : part.max_level;
  };
  const explanation = (part: Candidate, reason: WaitingFor['reason']): WaitingFor => ({
    note_id: part.note_id, reference: part.reference,
    level: Math.min(part.level, part.max_level), needs: needs(part), reason,
  });
  for (const part of candidates) {
    if (part.learn_in_order && part.read_at !== null && dayKey(part.read_at) === today) {
      if (!readToday.has(part.deck_id)) readToday.set(part.deck_id, part);
    }
  }
  for (const part of candidates) {
    if (!part.learn_in_order) continue;
    const predecessor = previous.get(part.deck_id);
    if (!met(part)) {
      if (predecessor && (!met(predecessor) ||
        Math.min(predecessor.level, predecessor.max_level) < needs(predecessor))) {
        waiting.set(part.note_id, explanation(predecessor, 'halfway'));
      } else {
        const firstRead = readToday.get(part.deck_id);
        if (firstRead) waiting.set(part.note_id, explanation(predecessor ?? firstRead, 'tomorrow'));
      }
    }
    if (!part.suspended) previous.set(part.deck_id, part);
  }
  return waiting;
}

/**
 * Give this person a verse schedule for every verse on every deck they study.
 *
 * The mirror of `ensureStates`, and lazy for the same reason: adding a verse
 * does not fan out eight writes, and a person who has never opened the app
 * still gets a correct count the moment anybody asks for one. It is also what
 * makes the verse path STRUCTURAL — a verse note created tomorrow by the
 * Illuminator gets its row on the next queue build rather than falling back to
 * a card path that no longer knows how to teach it.
 */
export function ensureVerseStates(db: DB, userId: string, at = new Date()): number {
  // After the switch the old record is frozen : a read of it writes nothing.
  if (!usesOldScheduler(db, userId) || studySwitched(db)) return 0;
  const blank = emptyState('', userId, at);
  return db
    .query(
      `INSERT INTO verse_state
         (note_id, user_id, level, due, stability, difficulty, elapsed_days,
          scheduled_days, learning_steps, reps, lapses, state, last_review)
       SELECT n.id, ?1, 0, ?2, 0, 0, 0, 0, 0, 0, 0, 0, NULL
         FROM notes n
         JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1
        WHERE n.kind = 'verse'
          AND NOT EXISTS (
            SELECT 1 FROM verse_state vs WHERE vs.note_id = n.id AND vs.user_id = ?1
          )`,
    )
    .run(userId, blank.due).changes;
}

// ── what happened today ──────────────────────────────────────────────────────

type TodayRow = { note_id: string; rating: number; reviewed_at: string };

/**
 * Every verse answer this person gave today, newest first.
 *
 * One query feeding three questions — how many verses she has met, how many she
 * has graded, and which three she answered last — because they are three
 * readings of the same fact and asking three times invites them to disagree.
 * The 48-hour floor is `queue.ts`'s, for the same reason: a family day key is
 * not a UTC day, so the window has to be wider than the day it selects.
 */
function answersToday(db: DB, userId: string, at: Date): TodayRow[] {
  const since = new Date(at.getTime() - 48 * 3_600_000).toISOString();
  const today = dayKey(at);
  return db
    .query<TodayRow, [string, string]>(
      `SELECT c.note_id, r.rating, r.reviewed_at
         FROM reviews r
         JOIN cards c ON c.id = r.card_id
         JOIN notes n ON n.id = c.note_id
        WHERE r.user_id = ? AND r.undone_at IS NULL AND n.kind = 'verse'
          AND r.reviewed_at >= ?
        ORDER BY r.reviewed_at DESC, r.id DESC`,
    )
    .all(userId, since)
    .filter((row) => dayKey(row.reviewed_at) === today);
}

/** Answers this many deep count as "just asked" for the gap rule. */
export const GAP_ANSWERS = 3;

/**
 * A verse answered in the last three answers sinks below every other verse.
 *
 * This is the finding the whole design is built on. Three massed recalls of one
 * item scored the same as one (25% vs 26%); spaced across other items the same
 * three scored 49–75% (Karpicke & Bauernschmidt 2011). Maya met 2 Corinthians
 * 5:17 at one, two, three, four, five and seven blanks inside ninety seconds,
 * and the measurable value of the last five of those was nothing.
 *
 * A stable partition rather than a sort: everything not recently answered keeps
 * the order the ceiling and the allowance put it in, and the sunk verses come
 * back least-recently-answered first, so the one she has waited longest for is
 * the one she meets again first.
 */
function applyGapRule<T extends { note_id: string }>(
  ordered: readonly T[],
  today: readonly TodayRow[],
): T[] {
  const lastAnswered = new Map<string, string>();
  for (const row of today) {
    if (!lastAnswered.has(row.note_id)) lastAnswered.set(row.note_id, row.reviewed_at);
  }
  const recent = new Set(today.slice(0, GAP_ANSWERS).map((row) => row.note_id));
  if (recent.size === 0) return [...ordered];

  const keep = ordered.filter((row) => !recent.has(row.note_id));
  const sink = ordered
    .filter((row) => recent.has(row.note_id))
    .sort((a, b) =>
      (lastAnswered.get(a.note_id) ?? '').localeCompare(lastAnswered.get(b.note_id) ?? ''),
    );
  return [...keep, ...sink];
}

/**
 * The card a rung's review row is written against.
 *
 * Every rung but the read-through has its own. The READ has none — it is
 * virtual, shows the passage whole and asks nothing — so by the design's own
 * rule it borrows the note's `ref2text`, the card that also means "the whole
 * passage". Anything else would file a rating-0 row against a blank that was
 * never on screen, and a log that says the wrong thing is worse than a log
 * that says less. Only a verse whose ladder has no `ref2text` falls back
 * further, and then to the top of the ladder rather than the bottom.
 */
function cardForRung(rungs: readonly Rung[], rung: Rung): string | null {
  if (rung.card_id) return rung.card_id;
  const recital = rungs.find((other) => other.template === 'ref2text');
  if (recital?.card_id) return recital.card_id;
  return [...rungs].reverse().find((other) => other.card_id)?.card_id ?? null;
}

function servedRow(candidate: Candidate): VersePlanRow | null {
  const level = Math.max(0, Math.min(candidate.level, candidate.max_level));
  const rung = candidate.rungs[level];
  // No ladder at all means no cards: nothing to render and nothing to log
  // against, so the verse is not served rather than served as a blank screen.
  if (!rung) return null;
  const cardId = cardForRung(candidate.rungs, rung);
  if (!cardId) return null;
  return {
    note_id: candidate.note_id,
    card_id: cardId,
    template: rung.template ?? READ_TEMPLATE,
    level,
    max_level: candidate.max_level,
    state: candidate.state,
    leech: candidate.leech,
    deck_id: candidate.deck_id,
  };
}

/**
 * Today's scripture, in order, for one person.
 *
 * Returning verses first — promises already made — then verses she has met but
 * not finished, then her ration of new ones, and the gap rule over all of it.
 */
export function planVerses(
  db: DB,
  userId: string,
  at: Date,
  prefs: SchedulerPrefs,
  deckId: string | undefined,
  /** What is left of the day's shared ceiling. */
  room: number,
): VersePlan {
  ensureVerseStates(db, userId, at);
  const iso = at.toISOString();
  const today = dayKey(at);

  const candidates = verseCandidatesFor(db, userId);
  const waiting = waitingForParts(candidates, at);
  const all = candidates.filter(
    (candidate) =>
      candidate.suspended === 0 &&
      candidate.buried_on !== today &&
      // Six prompts is the sitting's whole ration for one verse; past that the
      // reps are spent and the honest thing is to let it wait for its due date.
      !(candidate.session_day === today && candidate.shows >= MAX_SHOWS_PER_DAY),
  );
  const scoped = deckId ? all.filter((candidate) => candidate.deck_id === deckId) : all;

  const isReturning = (candidate: Candidate) =>
    candidate.state !== 0 &&
    (candidate.due <= iso ||
      (candidate.pending === 1 && candidate.session_day === today));

  const returning = scoped
    .filter(isReturning)
    .sort((a, b) => a.due.localeCompare(b.due) || a.sort - b.sort);

  // A verse she has read but never graded is still `state = 0`. It is not new —
  // she has met it — so it does not spend the day's allowance a second time; it
  // is simply unfinished, and unfinished work is served.
  const unfinished = scoped.filter(
    (candidate) => candidate.state === 0 && candidate.read_at !== null,
  );
  const unmet = scoped.filter(
    (candidate) => candidate.state === 0 && candidate.read_at === null &&
      !waiting.has(candidate.note_id),
  ).sort((a, b) => Number(!!b.learn_in_order) - Number(!!a.learn_in_order));
  // Stable partition: candidatesFor already ordered each group by sort/id.

  const history = answersToday(db, userId, at);
  const readsToday = new Set(
    history.filter((row) => row.rating === 0).map((row) => row.note_id),
  ).size;
  const gradedToday = new Set(
    history.filter((row) => row.rating >= 1).map((row) => row.note_id),
  );
  // Catch up first, and across EVERY deck. A deck session is a filtered view of
  // one day, so choosing the quiet deck must not turn "you are behind" into a
  // fresh-verse escape hatch — the same rule, and the same reason, as the card
  // path's `withholdingFresh`: handing a child new scripture on top of a wall
  // she has not cleared is the morning she closes the app.
  const behind = Math.max(0, all.filter(isReturning).length - Math.max(0, room));
  const allowance = behind > 0
    ? 0
    : Math.max(0, prefs.new_verses_per_day - readsToday);

  const ordered = applyGapRule(
    [...returning, ...unfinished, ...unmet.slice(0, allowance)],
    history,
  );

  // The ceiling counts VERSES, not prompts. A verse already graded today has
  // been counted once and keeps coming back inside the sitting for free — that
  // is the same-day climb, and charging for it would end every sitting early.
  let left = Math.max(0, room);
  let used = 0;
  const returningIds = new Set(returning.map((candidate) => candidate.note_id));
  const rows: VersePlanRow[] = [];
  let fresh = 0;
  let review = 0;
  let backlog = 0;
  let leeches = 0;

  for (const candidate of ordered) {
    if (!gradedToday.has(candidate.note_id)) {
      if (left <= 0) {
        if (returningIds.has(candidate.note_id)) backlog++;
        continue;
      }
      left--;
      used++;
    }
    const row = servedRow(candidate);
    if (!row) continue;
    rows.push(row);
    if (row.template === READ_TEMPLATE) fresh++;
    if (returningIds.has(candidate.note_id)) review++;
    if (row.leech) leeches++;
  }

  // The same sentence the card path says about itself: there is more here, and
  // she has run out of day. `behind` with room left is not spent — it is why
  // the new verses are being withheld, and she can still clear the backlog.
  const heldByCatchup = behind > 0 && unmet.length > 0;
  const heldByRation = behind === 0 && unmet.length > allowance;

  return {
    rows, fresh, review, backlog, leeches, used,
    budgetSpent: backlog > 0 || heldByRation || (heldByCatchup && room <= 0),
  };
}

/**
 * Verses this person has already graded today.
 *
 * `planDay` asks BEFORE it plans either half, because the ceiling is one
 * budget: a morning spent on scripture is a morning spent, and the catechism
 * does not get its own fresh sixty in the afternoon.
 */
export function versesGradedToday(db: DB, userId: string, at: Date): number {
  return new Set(
    answersToday(db, userId, at)
      .filter((row) => row.rating >= 1)
      .map((row) => row.note_id),
  ).size;
}

// ── rendering ────────────────────────────────────────────────────────────────

export type RenderedVerse = {
  note: NoteRow;
  render: ReturnType<typeof renderCard>;
  previews: Record<string, string>;
  reps: number;
  deck_name: string;
};

/** The front of the verse plan, rendered and ready to answer. */
export function renderVerses(
  db: DB,
  userId: string,
  noteIds: readonly string[],
  at: Date,
  prefs: SchedulerPrefs,
): Map<string, RenderedVerse> {
  const out = new Map<string, RenderedVerse>();
  if (noteIds.length === 0) return out;
  const wanted = new Set(noteIds);
  const { weights } = weightsFor(db, userId);
  for (const row of db.query<VerseRow, [string]>(candidateSql(db)).all(userId)) {
    if (!wanted.has(row.note_id)) continue;
    const p4 = preview(
      { ...row, card_id: row.note_id },
      at,
      { retention: prefs.desired_retention, weights },
    );
    out.set(row.note_id, {
      note: renderableNote(row),
      render: renderCard(renderableNote(row), READ_TEMPLATE),
      previews: {
        again: p4[Rating.Again as Grade],
        hard: p4[Rating.Hard as Grade],
        good: p4[Rating.Good as Grade],
        easy: p4[Rating.Easy as Grade],
      },
      reps: row.reps,
      deck_name: row.deck_name,
    });
  }
  return out;
}

// ── answering ────────────────────────────────────────────────────────────────

/** No human answers the same verse twice inside this window. See `gradeCard`. */
const DOUBLE_TAP_MS = 2000;

export type VerseGradeResult = {
  level: number;
  max_level: number;
  due: string;
  state: number;
  /** Comes back later in this same sitting. */
  again_later: boolean;
  leech?: true;
  duplicate?: true;
};

const UPSERT = `INSERT INTO verse_state
    (note_id, user_id, level, due, stability, difficulty, elapsed_days, scheduled_days,
     learning_steps, reps, lapses, state, last_review, read_at, graded_on, session_day,
     climbs, shows, pending, suspended, buried_on, leech, leech_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(note_id, user_id) DO UPDATE SET
    level = excluded.level, due = excluded.due, stability = excluded.stability,
    difficulty = excluded.difficulty, elapsed_days = excluded.elapsed_days,
    scheduled_days = excluded.scheduled_days, learning_steps = excluded.learning_steps,
    reps = excluded.reps, lapses = excluded.lapses, state = excluded.state,
    last_review = excluded.last_review, read_at = excluded.read_at,
    graded_on = excluded.graded_on, session_day = excluded.session_day,
    climbs = excluded.climbs, shows = excluded.shows, pending = excluded.pending,
    suspended = excluded.suspended, buried_on = excluded.buried_on,
    leech = excluded.leech, leech_at = excluded.leech_at`;

export function writeVerseState(db: DB, state: VerseState): void {
  requireOldScheduler(db, state.user_id);
  db.query(UPSERT).run(
    state.note_id, state.user_id, state.level, state.due, state.stability,
    state.difficulty, state.elapsed_days, state.scheduled_days, state.learning_steps,
    state.reps, state.lapses, state.state, state.last_review, state.read_at,
    state.graded_on, state.session_day, state.climbs, state.shows, state.pending,
    state.suspended, state.buried_on, state.leech, state.leech_at,
  );
}

function candidateFor(db: DB, userId: string, noteId: string): Candidate {
  ensureVerseStates(db, userId);
  const found = verseCandidatesFor(db, userId).find((c) => c.note_id === noteId);
  if (!found) throw notFound('that verse is not on your shelf');
  return found;
}

/**
 * Answer one verse.
 *
 * The rung is NOT taken from the request. The client says which verse and how
 * it went; the server already knows which prompt it served, and a level chosen
 * by the caller is a level a stale tab can rewind.
 */
export function gradeVerse(
  db: DB,
  userId: string,
  noteId: string,
  rating: number,
  durationMs: number | null = null,
  at = new Date(),
  guidedRecall = false,
): VerseGradeResult {
  requireOldScheduler(db, userId);
  if (!Number.isInteger(rating) || rating < 0 || rating > 4) {
    throw badRequest('rating must be 0 for a read-through or 1–4 for an answer');
  }
  const candidate = candidateFor(db, userId, noteId);
  const level = Math.max(0, Math.min(candidate.level, candidate.max_level));
  const rung = candidate.rungs[level];
  if (!rung) throw badRequest('that verse has no ladder yet');
  if (rating === 0 && level !== 0) {
    throw badRequest('a read-through is only the first time you meet a verse');
  }
  if (rating >= 1 && level === 0) {
    throw badRequest('read the verse through before answering it');
  }
  // Six prompts is the sitting's whole ration for one verse. `planVerses`
  // already stops offering it, so reaching here means a stale tab, a retried
  // request or an agent answering a question nobody asked — and absorbing
  // those silently is how a cap becomes a suggestion.
  if (
    candidate.session_day === dayKey(at) &&
    candidate.shows >= MAX_SHOWS_PER_DAY
  ) {
    throw badRequest('that verse is done for today');
  }

  const cardId = cardForRung(candidate.rungs, rung);
  if (!cardId) throw badRequest('that verse has no cards to record against');

  // Idempotent within the window, and keyed on the VERSE rather than the card,
  // because two rungs of one verse a second apart is the double tap this
  // guards: the same answer arriving twice, whatever rung it landed on.
  const recent = db
    .query<{ reviewed_at: string; due_after: string }, [string, string]>(
      `SELECT r.reviewed_at, r.due_after FROM reviews r
         JOIN cards c ON c.id = r.card_id
        WHERE c.note_id = ? AND r.user_id = ? AND r.undone_at IS NULL
        ORDER BY r.id DESC LIMIT 1`,
    )
    .get(noteId, userId);
  const sinceLast = recent ? at.getTime() - new Date(recent.reviewed_at).getTime() : Infinity;
  if (sinceLast >= 0 && sinceLast < DOUBLE_TAP_MS) {
    return {
      level: candidate.level,
      max_level: candidate.max_level,
      due: candidate.due,
      state: candidate.state,
      again_later: candidate.pending === 1,
      duplicate: true,
    };
  }

  const prefs = prefsFor(db, userId);
  const { id: paramsId, weights } = weightsFor(db, userId);
  const before: VerseState = { ...candidate };
  const next = stepVerse(
    before,
    { rating, reviewed_at: at.toISOString(), card_id: cardId, level_before: level,
      state_before: candidate.state },
    candidate.rungs,
    {
      note_id: noteId,
      user_id: userId,
      retention: prefs.desired_retention,
      weights,
      leech_threshold: prefs.leech_threshold,
      at,
    },
  );

  // Only an answer that actually moved the schedule gets placed; a later climb
  // in the same sitting leaves the due date exactly where the first one put it.
  const gradedNow = next.graded_on !== before.graded_on;
  if (gradedNow) {
    next.due = balancedDue(db, next.due, next.scheduled_days, prefs.easy_days);
  }
  const becameLeech = !before.leech && next.leech === 1;

  db.transaction(() => {
    writeVerseState(db, next);
    db.query(
      `INSERT INTO reviews
         (card_id, user_id, rating, state_before, due_before, due_after, reviewed_at,
          duration_ms, params_id, level_before, guided_recall)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      cardId,
      userId,
      rating,
      before.state,
      before.due,
      next.due,
      at.toISOString(),
      durationMs,
      paramsId,
      level,
      guidedRecall ? 1 : null,
    );
  })();

  return {
    level: next.level,
    max_level: candidate.max_level,
    due: next.due,
    state: next.state,
    again_later: next.pending === 1,
    ...(becameLeech ? { leech: true as const } : {}),
  };
}

// ── parking, postponing, and starting over ───────────────────────────────────

export type VerseAction = 'suspend' | 'unsuspend' | 'bury' | 'due' | 'forget' | 'unleech';

export const VERSE_ACTIONS: VerseAction[] = [
  'suspend', 'unsuspend', 'bury', 'due', 'forget', 'unleech',
];

/**
 * The things a grown-up wants to do to a verse without deleting it.
 *
 * `forget` starts the ladder over and leaves `reviews` alone — the history
 * happened, and a statistic that quietly loses it is a lie. It is therefore
 * NOT the inverse of the derivation: re-deriving this verse (which is what undo
 * does) rebuilds the level from the log and undoes the forget. The card path
 * has behaved exactly this way since it shipped.
 */
export function actOnVerse(
  db: DB,
  userId: string,
  noteId: string,
  action: VerseAction,
  arg?: string,
  at = new Date(),
): { ok: true; due?: string } {
  requireOldScheduler(db, userId);
  return db.transaction(() => actOnVerseState(db, userId, noteId, action, arg, at)).immediate();
}

function actOnVerseState(
  db: DB,
  userId: string,
  noteId: string,
  action: VerseAction,
  arg: string | undefined,
  at: Date,
): { ok: true; due?: string } {
  const candidate = candidateFor(db, userId, noteId);
  const set = (sql: string, ...params: (string | number | null)[]) => {
    db.query(`UPDATE verse_state SET ${sql} WHERE note_id = ? AND user_id = ?`).run(
      ...params,
      noteId,
      userId,
    );
  };

  switch (action) {
    case 'suspend':
      set('suspended = 1');
      invalidateGuidedTask(db, noteId, userId);
      return { ok: true };
    case 'unsuspend':
      set('suspended = 0');
      return { ok: true };
    case 'bury':
      set('buried_on = ?', dayKey(at));
      invalidateGuidedTask(db, noteId, userId);
      return { ok: true };
    case 'unleech':
      set('leech = 0, leech_at = NULL');
      return { ok: true };
    case 'due': {
      const days = Math.max(0, Math.min(3650, Math.round(Number(arg ?? 0))));
      const due = new Date(at.getTime() + days * 86_400_000).toISOString();
      set(prefsFor(db, userId).guided_learning ? 'due = ?' : 'due = ?, buried_on = NULL, suspended = 0', due);
      return { ok: true, due };
    }
    case 'forget': {
      const blank = emptyVerseState(noteId, userId, at);
      writeVerseState(db, { ...blank, suspended: candidate.suspended });
      forgetGuidedPassage(db, userId, noteId, candidate.text);
      return { ok: true, due: blank.due };
    }
  }
}

/** Undo's other half: the level is whatever the log now says it is. */
export function rederiveVerse(db: DB, noteId: string, userId: string, at = new Date()): void {
  deriveVerseState(db, noteId, userId, at);
}

// ── the ladder, the stuck list, and what counts as learned ───────────────────

export type LadderRung = {
  index: number;
  /** The rung's card template, or `read` for the bottom rung. */
  template: string;
  label: string;
  fraction: number;
  status: 'done' | 'current' | 'ahead';
};

export type LadderPassage = {
  user: { id: string; name: string; glyph: string };
  passage_key: string;
  deck: { id: string; name: string };
  reference: string;
  note_id: string;
  level: number;
  max_level: number;
  rungs: LadderRung[];
  /** Met at all — read through, or answered. */
  started: boolean;
  leech: boolean;
  due: string;
  state: number;
  waiting_for?: WaitingFor;
};

/**
 * Every verse this person carries, and how far up each one she is.
 *
 * Rung status is a pure function of level. In-order decks can additionally
 * hold an unmet part behind its predecessor or the deck's first read today.
 */
export function verseLadder(db: DB, userId: string): LadderPassage[] {
  const at = new Date();
  ensureVerseStates(db, userId, at);
  const user = db
    .query<{ id: string; name: string; glyph: string }, [string]>(
      'SELECT id, name, glyph FROM users WHERE id = ?',
    )
    .get(userId);
  if (!user) return [];

  const candidates = verseCandidatesFor(db, userId);
  const waiting = prefsFor(db, userId).guided_learning
    ? guidedWaitingForParts(db, userId, at) : waitingForParts(candidates, at);
  return candidates.flatMap((candidate) => {
    const reference = candidate.reference?.trim();
    if (!reference || candidate.rungs.length === 0) return [];
    const level = Math.max(0, Math.min(candidate.level, candidate.max_level));
    return [{
      user,
      passage_key: passageKey({
        id: candidate.note_id,
        deck_id: candidate.deck_id,
        kind: candidate.kind,
        reference: candidate.reference,
        text: candidate.text,
        masks: candidate.masks,
        passage_has_verse: true,
      }),
      deck: { id: candidate.deck_id, name: candidate.deck_name },
      reference,
      note_id: candidate.note_id,
      level,
      max_level: candidate.max_level,
      rungs: candidate.rungs.map((rung) => ({
        index: rung.index,
        template: rung.template ?? READ_TEMPLATE,
        label: rung.label,
        fraction: rung.fraction,
        status:
          rung.index < level ? 'done' : rung.index === level ? 'current' : 'ahead',
      } satisfies LadderRung)),
      started: candidate.read_at !== null || candidate.state !== 0,
      leech: !!candidate.leech,
      due: candidate.due,
      state: candidate.state,
      ...(waiting.has(candidate.note_id) ? { waiting_for: waiting.get(candidate.note_id)! } : {}),
    }];
  });
}

export type StuckVerse = {
  user_id: string;
  person: string;
  card_id: string;
  note_id: string;
  reference: string;
  template: string;
  lapses: number;
  since: string | null;
};

/**
 * Verses a child keeps failing, for the grown-ups.
 *
 * `template` is the literal string `verse` rather than a card template, because
 * that is now the truth: she is not stuck on the fourth blank of Romans 8, she
 * is stuck on Romans 8, and telling Alex about a card template would send him
 * to look at the wrong thing.
 */
export function stuckVerses(db: DB, userId?: string): StuckVerse[] {
  return db
    // guests: filtered by helper: the /stuck route names each person through nameFor
    .query<StuckVerse, [string]>(
      `SELECT vs.user_id, u.name AS person, vs.note_id, vs.note_id AS card_id,
              vs.lapses, vs.leech_at AS since, 'verse' AS template,
              COALESCE(n.reference, substr(n.text, 1, 50)) AS reference
         FROM verse_state vs
         JOIN users u ON u.id = vs.user_id
         JOIN notes n ON n.id = vs.note_id
        WHERE u.role <> 'guest' AND vs.leech = 1 AND ${deckInUseSql(db, 'n.deck_id')} AND (?1 = '' OR vs.user_id = ?1)
        ORDER BY vs.lapses DESC, u.sort`,
    )
    .all(userId ?? '');
}

/** Verses this person has held for three weeks or more. */
export function masteredVerses(db: DB, userId: string): number {
  return (
    db
      .query<{ n: number }, [string, number]>(
        `SELECT COUNT(*) AS n FROM verse_state
          WHERE user_id = ? AND state = 2 AND scheduled_days >= ? AND ${noteInUseSql(db, 'note_id')}`,
      )
      .get(userId, MASTERED_DAYS)?.n ?? 0
  );
}
