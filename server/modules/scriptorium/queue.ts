import type { DB } from '../../db.ts';
import { requireOldScheduler, usesOldScheduler } from './anki-state.ts';
import { studySwitched } from './study/state.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { dayKey, weekday } from './day.ts';
import { parseVerseMasks, renderCard, type NoteRow } from './content.ts';
import { prefsFor, weightsFor } from './prefs.ts';
import { guidedPlan, latestGuidedAnswer, undoGuidedAnswer } from './guided/store.ts';
import {
  barNotRequired,
  bandOf,
  gateStatus,
  passageKey,
  type LadderBand,
  type LadderCard,
  type LadderNote,
} from './ladder.ts';
import {
  emptyState,
  grade as gradeState,
  isMastered,
  preview,
  Rating,
  type Grade,
  type ReviewStateRow,
} from './scheduler.ts';
import { balancedDue } from './load.ts';
import {
  planVerses,
  renderVerses,
  rederiveVerse,
  stuckVerses,
  masteredVerses,
  versesGradedToday,
  verseLadder,
  type LadderPassage,
  type VersePlanRow,
} from './verse-queue.ts';

export {
  actOnVerse,
  ensureVerseStates,
  gradeVerse,
  verseLadder,
  VERSE_ACTIONS,
  type LadderPassage,
  type LadderRung,
  type VerseAction,
  type VerseGradeResult,
} from './verse-queue.ts';
import { deckInUseSql, noteInUseSql } from './set-scope.ts';

/**
 * What a day's work is, and what answering a card does to it.
 *
 * This file exists because three things used to be decided in three places and
 * had to agree: what the queue serves, what the ring on the home screen counts,
 * and what a grade does next. They agree now because they are all this.
 *
 * Since tracked issue it schedules CARDS ONLY — the catechism, the Japanese deck,
 * an authored question. A verse is scheduled one level up, in `verse-queue.ts`,
 * and the two meet here: `planDay` serves both lists and the counts add.
 */

// ── who is a sibling, and which ones give the game away ──────────────────────

/**
 * Alex's call, 2026-07-27, and it is a teaching decision rather than an
 * engineering one: **an L3 card never shares a day with any other card of the
 * same passage, and L1/L2 cards may still cluster with each other.**
 *
 * Anki buries every sibling. We do not, because building a verse up blank by
 * blank in one sitting is how this family actually learns one — that is the
 * practice, not an accident. What is not practice is being shown the whole
 * verse and then asked to fill in a word from it.
 */
class SiblingGate {
  private l3 = new Set<string>();
  private any = new Set<string>();

  allows(passageKey: string, band: LadderBand): boolean {
    return band === 3 ? !this.any.has(passageKey) : !this.l3.has(passageKey);
  }

  take(passageKey: string, band: LadderBand): void {
    this.any.add(passageKey);
    if (band === 3) this.l3.add(passageKey);
  }
}

function presentableCount(candidates: Candidate[]): number {
  const gate = new SiblingGate();
  let count = 0;
  for (const candidate of candidates) {
    if (!gate.allows(candidate.passage_key, candidate.band)) continue;
    gate.take(candidate.passage_key, candidate.band);
    count++;
  }
  return count;
}

const AUTO_BURY_MARKER = '|auto:';

// Manual bury remains the plain family day key. An automatic sibling burial
// adds the review row that caused it, so undo can remove exactly its own work
// without erasing a manual hold or a hold caused by an earlier answer.
function automaticBurial(day: string, reviewId: number | bigint): string {
  return `${day}${AUTO_BURY_MARKER}${reviewId}`;
}

/** Both the legacy/manual day key and a causally tagged automatic key hide today. */
function isBuriedOn(value: string | null, day: string): boolean {
  if (value === day) return true;
  if (!value?.startsWith(`${day}${AUTO_BURY_MARKER}`)) return false;
  return /^[1-9]\d*$/.test(value.slice(day.length + AUTO_BURY_MARKER.length));
}

// ── the plan ─────────────────────────────────────────────────────────────────

export type PlannedCard = {
  card_id: string;
  note_id: string;
  template: string;
  state: number;
  leech: number;
  /**
   * Which scheduler owns this prompt.
   *
   * `card` is a row in `review_state`; `verse` is a row in `verse_state` and is
   * answered by NOTE. The screen needs to know because the two are answered
   * through different routes, and because only a verse has a ladder to show.
   */
  kind: 'card' | 'verse';
  /** The rung on screen, and the top of the ladder. Both 0 for a card. */
  level: number;
  max_level: number;
};

function plannedVerse(row: VersePlanRow): PlannedCard {
  return {
    card_id: row.card_id,
    note_id: row.note_id,
    template: row.template,
    state: row.state,
    leech: row.leech,
    kind: 'verse',
    level: row.level,
    max_level: row.max_level,
  };
}

export type DayPlan = {
  guided?: import('./guided/store.ts').GuidedView;
  cards: PlannedCard[];
  /** Already in circulation and served today. */
  review: number;
  /** Met for the first time today. */
  fresh: number;
  /** Due, but held back by the daily ceiling. Tomorrow's problem, on purpose. */
  backlog: number;
  /** Siblings deferred so a passage is not read to you and then tested on. */
  waiting: number;
  /** Due-new cards still growing behind an earlier ladder level. */
  growing: number;
  /** Cards flagged as stuck that are in today's work. */
  leeches: number;
  /** Whether this returned pool has reviews waiting beyond today's room. */
  catchingUp: boolean;
  /** This pool still has work, but the person's one global budget is spent. */
  budgetSpent: boolean;
};

type InventoryRow = ReviewStateRow & {
  card_id: string;
  note_id: string;
  deck_id: string;
  deck_name: string;
  template: string;
  ord: number;
  sort: number;
  kind: NoteRow['kind'];
  reference: string | null;
  text: string;
  masks: string | null;
  suspended: number;
  buried_on: string | null;
  leech: number;
};

type Candidate = InventoryRow & {
  note: LadderNote;
  passage_key: string;
  band: LadderBand;
  in_progress: boolean;
  gate_unlocked: boolean;
};

const PICK = `SELECT rs.*, c.id AS card_id, c.note_id, c.template, c.ord,
                    n.deck_id, d.name AS deck_name, n.kind, n.reference, n.text, n.masks, n.sort`;

/**
 * One complete shelf inventory for ladder decisions.
 *
 * Due/suspension/bury filters happen only after this is built: a future or
 * suspended lower rung still exists and must still hold the next level behind
 * its bar. Passage membership is derived with `passageKey` itself, including
 * authored question notes whose canonical reference matches a verse note.
 */
function inventoryFor(db: DB, userId: string, gateDays: number): Candidate[] {
  const rows = db
    .query<InventoryRow, [string]>(
      `${PICK}
         FROM review_state rs
         JOIN cards c ON c.id = rs.card_id
         JOIN notes n ON n.id = c.note_id
         JOIN decks d ON d.id = n.deck_id
         JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1
        WHERE rs.user_id = ?1 AND n.kind <> 'verse' AND c.ord >= 0 AND ${deckInUseSql(db, 'n.deck_id')}
        ORDER BY n.sort, c.ord`,
    )
    .all(userId);

  const rawNotes = new Map<string, LadderNote>();
  for (const row of rows) {
    rawNotes.set(row.note_id, {
      id: row.note_id,
      deck_id: row.deck_id,
      kind: row.kind,
      reference: row.reference,
      text: row.text,
      masks: row.masks,
      passage_has_verse: true,
    });
  }

  const verseKeys = new Set(
    [...rawNotes.values()]
      .filter((note) => note.kind === 'verse')
      .map((note) => passageKey(note)),
  );
  const notes = new Map<string, LadderNote>();
  for (const [noteId, raw] of rawNotes) {
    const hasReference = !!raw.reference?.trim();
    notes.set(noteId, {
      ...raw,
      passage_has_verse:
        raw.kind === 'verse' ||
        (hasReference && verseKeys.has(passageKey(raw))),
    });
  }

  const passages = new Map<string, { cards: LadderCard[]; states: ReviewStateRow[] }>();
  for (const row of rows) {
    const note = notes.get(row.note_id)!;
    const key = passageKey(note);
    const group = passages.get(key) ?? { cards: [], states: [] };
    group.cards.push({ card_id: row.card_id, template: row.template, note });
    group.states.push(row);
    passages.set(key, group);
  }

  const progress = new Map<string, boolean>();
  const gates = new Map<string, ReturnType<typeof gateStatus>>();
  for (const [key, group] of passages) {
    const isVersePassage = group.cards.some((card) => card.note.passage_has_verse);
    progress.set(
      key,
      isVersePassage &&
        group.states.some((state) => state.state !== 0) &&
        group.states.some((state) => state.state === 0),
    );
    if (isVersePassage) {
      gates.set(key, gateStatus(group.cards, group.states, gateDays));
    }
  }

  return rows.map((row) => {
    const note = notes.get(row.note_id)!;
    const key = passageKey(note);
    const band = bandOf({ template: row.template }, note);
    return {
      ...row,
      note,
      passage_key: key,
      band,
      in_progress: progress.get(key) ?? false,
      gate_unlocked:
        !note.passage_has_verse ||
        gates.get(key)!.levels[band - 1].unlocked,
    };
  });
}

/**
 * The full verse ladder for one enrolled person.
 *
 * Delegates, and is kept here only because half the app and most of the tests
 * ask `queue.ts` for it. The shape changed with tracked issue — a passage is one
 * verse with one level and a list of rungs, and there are no blockers and no
 * bars, because there is no longer a second card whose schedule a level could
 * be waiting behind. `verse-queue.ts` § verseLadder is the whole of it.
 */
export function ladderFor(db: DB, userId: string): LadderPassage[] {
  return verseLadder(db, userId);
}

export function hiddenWordCount(candidate: {
  template: string;
  note: Pick<LadderNote, 'kind' | 'masks'>;
}): number {
  if (candidate.note.kind !== 'verse' || !candidate.note.masks) return 0;
  const match = /^cloze:([1-9]\d*)$/.exec(candidate.template);
  if (!match) return 0;
  const ordinal = Number(match[1]);
  if (!Number.isSafeInteger(ordinal)) return 0;

  try {
    return parseVerseMasks(candidate.note.masks)[ordinal - 1]?.length ?? 0;
  } catch {
    return 0;
  }
}

function freshOrder(a: Candidate, b: Candidate): number {
  if (a.in_progress !== b.in_progress) return a.in_progress ? -1 : 1;
  if (a.in_progress && b.in_progress) {
    return (
      a.sort - b.sort ||
      a.band - b.band ||
      hiddenWordCount(a) - hiddenWordCount(b) ||
      a.ord - b.ord
    );
  }
  return (
    a.sort - b.sort ||
    a.band - b.band ||
    hiddenWordCount(a) - hiddenWordCount(b) ||
    a.ord - b.ord
  );
}

/**
 * Give this person a review row for every card in every deck they belong to.
 *
 * Lazy on purpose: adding a verse does not fan out eight writes, and a person
 * who has never opened the app still gets a correct due count the moment
 * anybody asks for it.
 */
export function ensureStates(db: DB, userId: string, at = new Date()): number {
  // After the switch the old record is frozen : a read of it writes nothing.
  if (!usesOldScheduler(db, userId) || studySwitched(db)) return 0;
  const st = emptyState('', userId, at);
  const res = db
    .query(
      `INSERT INTO review_state
         (card_id, user_id, due, stability, difficulty, elapsed_days,
          scheduled_days, learning_steps, reps, lapses, state, last_review)
       SELECT c.id, ?1, ?2, 0, 0, 0, 0, 0, 0, 0, 0, NULL
         FROM cards c
         JOIN notes n ON n.id = c.note_id
         JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1
        WHERE n.kind <> 'verse' AND c.ord >= 0
          AND NOT EXISTS (
          SELECT 1 FROM review_state rs WHERE rs.card_id = c.id AND rs.user_id = ?1
        )`,
    )
    .run(userId, st.due);
  return res.changes;
}

/** Distinct cards met for the first time today. Undone answers do not count. */
function introducedToday(db: DB, userId: string, at: Date): number {
  const since = new Date(at.getTime() - 48 * 3_600_000).toISOString();
  const rows = db
    .query<{ card_id: string; reviewed_at: string }, [string, string]>(
      // Verse rows are excluded: a verse's answers are counted as VERSES by
      // `versesGradedToday`, and counting them here too would charge one answer
      // to the day twice and halve the ceiling.
      `SELECT DISTINCT r.card_id, r.reviewed_at FROM reviews r
         JOIN cards c ON c.id = r.card_id
         JOIN notes n ON n.id = c.note_id
        WHERE r.user_id = ? AND r.state_before = 0 AND r.undone_at IS NULL
          AND r.reviewed_at >= ? AND n.kind <> 'verse'`,
    )
    .all(userId, since);
  const today = dayKey(at);
  return new Set(rows.filter((r) => dayKey(r.reviewed_at) === today).map((r) => r.card_id)).size;
}

/** Review cards already answered today — they count against the day's ceiling. */
function reviewedToday(db: DB, userId: string, at: Date): number {
  const since = new Date(at.getTime() - 48 * 3_600_000).toISOString();
  const rows = db
    .query<{ card_id: string; reviewed_at: string }, [string, string]>(
      `SELECT DISTINCT r.card_id, r.reviewed_at FROM reviews r
         JOIN cards c ON c.id = r.card_id
         JOIN notes n ON n.id = c.note_id
        WHERE r.user_id = ? AND r.state_before <> 0 AND r.undone_at IS NULL
          AND r.reviewed_at >= ? AND n.kind <> 'verse'`,
    )
    .all(userId, since);
  const today = dayKey(at);
  return new Set(rows.filter((r) => dayKey(r.reviewed_at) === today).map((r) => r.card_id)).size;
}

/**
 * Today's work, in order, for one person.
 *
 * Deliberately returns ids and nothing rendered, because the ring on the home
 * screen needs the *length* of this and rendering 300 verses to count them
 * would be absurd. `getQueue` hydrates the front of it. They cannot disagree,
 * which is the property ISC-67 pins.
 */
export function planDay(
  db: DB,
  userId: string,
  at = new Date(),
  deckId?: string,
): DayPlan {
  ensureStates(db, userId, at);
  const prefs = prefsFor(db, userId);
  const iso = at.toISOString();
  const today = dayKey(at);
  const inventory = inventoryFor(db, userId, prefs.gate_days);
  const due = inventory.filter(
    (candidate) =>
      candidate.suspended === 0 &&
      !isBuriedOn(candidate.buried_on, today) &&
      candidate.due <= iso,
  );
  const returningPool = due
    .filter((candidate) => candidate.state !== 0)
    .sort(
      (a, b) =>
        a.due.localeCompare(b.due) || a.sort - b.sort || a.ord - b.ord,
    );
  const returning = deckId
    ? returningPool.filter((candidate) => candidate.deck_id === deckId)
    : returningPool;

  const availablePool = due
    .filter((candidate) => candidate.state === 0)
    .sort(freshOrder);
  const scopedAvailable = deckId
    ? availablePool.filter((candidate) => candidate.deck_id === deckId)
    : availablePool;
  const growing = scopedAvailable.filter((candidate) => !candidate.gate_unlocked).length;
  const available = scopedAvailable.filter((candidate) => candidate.gate_unlocked);

  const gate = new SiblingGate();
  const cards: PlannedCard[] = [];
  let waiting = 0;
  let leeches = 0;

  // Everything already in circulation first — those are promises already made.
  // The ceiling counts what has been answered today as well, so a session
  // resumed after lunch does not start the allowance over.
  //
  // ONE budget for the whole day, shared by both schedulers. `max_reviews_per_day`
  // says how much work this person is handed, not how much of each kind; giving
  // the card path its own fresh sixty after a morning of scripture would double
  // the wall the dial exists to prevent. Verses spend first because they are
  // served first.
  const spentToday =
    reviewedToday(db, userId, at) + versesGradedToday(db, userId, at);
  const dayRoom = Math.max(0, prefs.max_reviews_per_day - spentToday);
  const guided = prefs.guided_learning ? guidedPlan(db, userId, at, deckId) : undefined;
  // Guided mode replaces verse presentation, not the ordinary-card allowance.
  // Preserve the legacy reservations/backlog for card decisions at the ceiling.
  const cardAllocation = planVerses(db, userId, at, prefs, deckId, dayRoom);
  const verses = guided
    ? { rows: [], used: 0, fresh: 0, review: 0, backlog: 0, leeches: 0, budgetSpent: false }
    : cardAllocation;
  const roomForReview = Math.max(0, dayRoom - cardAllocation.used);
  let served = 0;
  let passedGate = 0;

  for (const c of returning) {
    if (!gate.allows(c.passage_key, c.band)) {
      waiting++;
      continue;
    }
    passedGate++;
    if (served >= roomForReview) continue; // over the ceiling: it waits for tomorrow
    gate.take(c.passage_key, c.band);
    cards.push({
      card_id: c.card_id, note_id: c.note_id, template: c.template,
      state: c.state, leech: c.leech, kind: 'card', level: 0, max_level: 0,
    });
    if (c.leech) leeches++;
    served++;
  }

  const backlog = Math.max(0, passedGate - served);

  // Then today's small ration of new ones — unless there is catching up to do.
  //
  // Anki has a switch for whether new cards ignore the review limit. We do the
  // opposite of ignoring it, deliberately: if a person cannot clear what they
  // already owe, handing them fresh verses on top is the moment they close the
  // app for good. Catch up first; the new ones are not going anywhere.
  // A deck session is only a filtered view of the same day. Another deck's
  // review backlog still means "catch up first"; selecting a quiet deck must
  // not turn that rule into a fresh-card escape hatch.
  const globalBacklog = deckId
    ? Math.max(0, presentableCount(returningPool) - roomForReview)
    : backlog;
  // A verse backlog is the same sentence in the other half of the day: she is
  // behind, so she is not handed anything new until she is not.
  const withholdingFresh = globalBacklog > 0 || cardAllocation.backlog > 0;
  const catchingUp = backlog > 0;
  const allowance = withholdingFresh
    ? 0
    : Math.max(0, prefs.new_per_day - introducedToday(db, userId, at));

  let fresh = 0;
  let availableIndex = 0;
  for (; availableIndex < available.length; availableIndex++) {
    const c = available[availableIndex]!;
    if (fresh >= allowance) break;
    if (!gate.allows(c.passage_key, c.band)) {
      waiting++;
      continue;
    }
    gate.take(c.passage_key, c.band);
    cards.push({
      card_id: c.card_id, note_id: c.note_id, template: c.template,
      state: c.state, leech: c.leech, kind: 'card', level: 0, max_level: 0,
    });
    fresh++;
  }

  const freshHeldByRation =
    !withholdingFresh &&
    available
      .slice(availableIndex)
      .some((candidate) => gate.allows(candidate.passage_key, candidate.band));
  const freshHeldByCatchup =
    withholdingFresh &&
    available.some((candidate) =>
      gate.allows(candidate.passage_key, candidate.band),
    );

  return {
      // Verses come FIRST in the served order: they are the reason this module
    // exists, and a child who runs out of attention having done the catechism
    // and none of her scripture has had the wrong morning.
    cards: [...verses.rows.map(plannedVerse), ...cards],
    ...(guided ? { guided } : {}),
    review: served + verses.review + (guided?.workCount ?? 0),
    fresh: fresh + verses.fresh,
    backlog: backlog + verses.backlog,
    waiting,
    growing,
    leeches: leeches + verses.leeches,
    catchingUp: catchingUp || verses.backlog > 0,
    budgetSpent:
      backlog > 0 ||
      verses.budgetSpent ||
      freshHeldByRation ||
      (freshHeldByCatchup && roomForReview === 0),
  };
}

/** What the ring shows. The same plan the queue serves, counted. */
export function dueCount(db: DB, userId: string, at = new Date()): number {
  const plan = planDay(db, userId, at);
  return plan.cards.length + (plan.guided?.workCount ?? 0);
}

export type QueueCard = {
  card_id: string;
  note_id: string;
  template: string;
  deck: string;
  render: ReturnType<typeof renderCard>;
  previews: Record<string, string>;
  state: number;
  reps: number;
  leech: boolean;
  /** `verse` is answered by note and carries a ladder; `card` is answered by id. */
  kind: 'card' | 'verse';
  /** The rung on screen, and the top of the ladder. Both 0 for a card. */
  level: number;
  max_level: number;
};

export type QueueResult = {
  guided?: import('./guided/store.ts').GuidedView;
  cards: QueueCard[];
  /** Everything a person should be told about today, in numbers. */
  day: Omit<DayPlan, 'cards'> & { total: number };
};

type JoinedRow = ReviewStateRow & NoteRow & { template: string; deck_name: string; card_id: string };

/** The front of the plan, rendered and ready to answer. */
export function getQueueDetail(
  db: DB,
  userId: string,
  limit = 40,
  at = new Date(),
  deckId?: string,
): QueueResult {
  const plan = planDay(db, userId, at, deckId);
  const wanted = plan.cards.slice(0, Math.max(0, limit));
  const prefs = prefsFor(db, userId);
  const { weights } = weightsFor(db, userId);

  // A verse is rendered from its note and its rung, not from `review_state` —
  // it has no row there any more.
  const verses = renderVerses(
    db,
    userId,
    wanted.filter((p) => p.kind === 'verse').map((p) => p.note_id),
    at,
    prefs,
  );

  const byId = new Map<string, JoinedRow>();
  const cardIds = wanted.filter((p) => p.kind === 'card');
  if (cardIds.length) {
    const marks = cardIds.map(() => '?').join(',');
    const rows = db
      .query<JoinedRow, string[]>(
        `SELECT rs.*, c.template, c.id AS card_id,
                n.id, n.deck_id, n.kind, n.reference, n.text, n.prompt, n.masks,
                n.tags, n.media, n.source, n.sort,
                d.name AS deck_name
           FROM review_state rs
           JOIN cards c ON c.id = rs.card_id
           JOIN notes n ON n.id = c.note_id
           JOIN decks d ON d.id = n.deck_id
          WHERE rs.user_id = ? AND rs.card_id IN (${marks})`,
      )
      .all(userId, ...cardIds.map((c) => c.card_id));
    for (const r of rows) byId.set(r.card_id, r);
  }

  // Ordered by the plan, not by whatever the IN clause returned.
  const cards = wanted.flatMap((p): QueueCard[] => {
    if (p.kind === 'verse') {
      const v = verses.get(p.note_id);
      if (!v) return [];
      return [{
        card_id: p.card_id,
        note_id: p.note_id,
        template: p.template,
        deck: v.deck_name,
        render: renderCard(v.note, p.template),
        previews: v.previews,
        state: p.state,
        reps: v.reps,
        leech: !!p.leech,
        kind: 'verse',
        level: p.level,
        max_level: p.max_level,
      }];
    }
    const r = byId.get(p.card_id);
    if (!r) return [];
    const note: NoteRow = {
      id: r.id,
      deck_id: r.deck_id,
      kind: r.kind,
      reference: r.reference,
      text: r.text,
      prompt: r.prompt,
      masks: r.masks,
      tags: r.tags,
      media: r.media,
      source: r.source,
      sort: r.sort,
    };
    const p4 = preview(r, at, { retention: prefs.desired_retention, weights });
    return [
      {
        card_id: r.card_id,
        note_id: r.id,
        template: r.template,
        deck: r.deck_name,
        render: renderCard(note, r.template),
        previews: {
          again: p4[Rating.Again as Grade],
          hard: p4[Rating.Hard as Grade],
          good: p4[Rating.Good as Grade],
          easy: p4[Rating.Easy as Grade],
        },
        state: r.state,
        reps: r.reps,
        leech: !!p.leech,
        kind: 'card' as const,
        level: 0,
        max_level: 0,
      },
    ];
  });

  const { cards: _all, ...counts } = plan;
  return {
    cards,
    ...(plan.guided ? { guided: plan.guided } : {}),
    day: { ...counts, total: plan.cards.length + (plan.guided?.workCount ?? 0) },
  };
}

/** The old shape, kept because half the app and most of the tests speak it. */
export function getQueue(
  db: DB,
  userId: string,
  limit = 40,
  at = new Date(),
  deckId?: string,
): QueueCard[] {
  return getQueueDetail(db, userId, limit, at, deckId).cards;
}

// ── answering ────────────────────────────────────────────────────────────────

/**
 * No human answers the same card twice inside this window.
 *
 * A double-tap, a retried request, or two devices firing at once would
 * otherwise be recorded as two separate reviews — inflating `reps` and moving
 * the card twice for one answer.
 */
const DOUBLE_TAP_MS = 2000;

export function gradeCard(
  db: DB,
  userId: string,
  cardId: string,
  rating: Grade,
  // Optional because plenty of callers — the seed, a test, an agent — have no
  // stopwatch, and `null` is the honest value for "nobody timed this".
  durationMs: number | null = null,
  at = new Date(),
): { due: string; state: number; leech?: true; duplicate?: true } {
  requireOldScheduler(db, userId);
  const row = db
    .query<ReviewStateRow & { leech: number }, [string, string]>(
      'SELECT * FROM review_state WHERE card_id = ? AND user_id = ?',
    )
    .get(cardId, userId);
  if (!row) throw notFound('that card is not on your shelf');

  // Idempotent within the window: report the schedule the first answer set,
  // and write nothing. Deliberately not keyed on the rating — the failure this
  // guards against is one answer arriving twice, whatever it was.
  const recent = db
    .query<{ reviewed_at: string; due_after: string }, [string, string]>(
      `SELECT reviewed_at, due_after FROM reviews
        WHERE card_id = ? AND user_id = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1`,
    )
    .get(cardId, userId);
  // The window must be a small POSITIVE delta. A bare `< DOUBLE_TAP_MS` also
  // matches a NEGATIVE one, so a clock stepping backwards would have every
  // subsequent answer silently swallowed as a duplicate.
  const sinceLast = recent ? at.getTime() - new Date(recent.reviewed_at).getTime() : Infinity;
  if (sinceLast >= 0 && sinceLast < DOUBLE_TAP_MS) {
    return { due: recent!.due_after, state: row.state, duplicate: true };
  }

  const prefs = prefsFor(db, userId);
  const { id: paramsId, weights } = weightsFor(db, userId);
  const { next, dueBefore, stateBefore } = gradeState(row, rating, at, {
    retention: prefs.desired_retention,
    weights,
  });

  // FSRS said roughly when. Now decide which day — see `placeDue`.
  next.due = balancedDue(db, next.due, next.scheduled_days, prefs.easy_days);

  // Stuck, not suspended. Alex's call: a verse must never silently leave a
  // child's rotation — the grown-ups get told and sit down with her instead.
  const becameLeech = !row.leech && next.lapses >= prefs.leech_threshold;

  db.transaction(() => {
    db.query(
      `UPDATE review_state
          SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?,
              learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review = ?,
              leech = ?, leech_at = COALESCE(leech_at, ?)
        WHERE card_id = ? AND user_id = ?`,
    ).run(
      next.due,
      next.stability,
      next.difficulty,
      next.elapsed_days,
      next.scheduled_days,
      next.learning_steps,
      next.reps,
      next.lapses,
      next.state,
      next.last_review,
      becameLeech || row.leech ? 1 : 0,
      becameLeech ? at.toISOString() : null,
      cardId,
      userId,
    );
    const review = db.query(
      `INSERT INTO reviews (card_id, user_id, rating, state_before, due_before, due_after, reviewed_at, duration_ms, params_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      cardId,
      userId,
      rating,
      stateBefore,
      dueBefore,
      next.due,
      at.toISOString(),
      durationMs,
      paramsId,
    );
    burySiblings(db, userId, cardId, at, review.lastInsertRowid);
  })();

  return { due: next.due, state: next.state, ...(becameLeech ? { leech: true as const } : {}) };
}

/**
 * Hold back the cards that would now be a read-through rather than a test.
 *
 * The queue already filters these out of the session in front of you; this is
 * what makes a *reload* agree, and what makes a second sitting after supper
 * agree with the one before lunch.
 */
function burySiblings(
  db: DB,
  userId: string,
  cardId: string,
  at: Date,
  reviewId: number | bigint,
): void {
  const inventory = inventoryFor(db, userId, prefsFor(db, userId).gate_days);
  const me = inventory.find((candidate) => candidate.card_id === cardId);
  if (!me) return;
  const today = dayKey(at);
  const siblings = inventory.filter(
    (candidate) =>
      candidate.card_id !== cardId &&
      candidate.passage_key === me.passage_key &&
      (me.band === 3 || candidate.band === 3) &&
      !isBuriedOn(candidate.buried_on, today),
  );
  if (siblings.length === 0) return;
  const marks = siblings.map(() => '?').join(',');

  db.query(
    `UPDATE review_state SET buried_on = ?
      WHERE user_id = ? AND card_id IN (${marks})`,
  ).run(
    automaticBurial(today, reviewId),
    userId,
    ...siblings.map((candidate) => candidate.card_id),
  );
}

// ── undo ─────────────────────────────────────────────────────────────────────

/**
 * Take back the last answer.
 *
 * A seven-year-old will hit the wrong button, and until now that was permanent.
 *
 * The log is NOT rewritten. `reviews` is documented as the permanent record a
 * schedule rebuilds from, and a record you delete rows out of is not that — so
 * an undone answer is marked and skipped, and is still readable in 2036. The
 * card's state is then rebuilt by replaying what remains, which is exactly the
 * property ISC-81 already proved works.
 */
export function undoLast(
  db: DB,
  userId: string,
  at = new Date(),
): {
  card_id: string;
  note_id: string;
  template: string;
  reference: string | null;
  event_id?: number;
} | null {
  requireOldScheduler(db, userId);
  // Preserve legacy undo order by selecting its highest review id first.
  // Compare that candidate with the newest guided answer by time; ties prefer
  // guided. A recall's paired review is one answer.
  return db.transaction(() => {
    const guided = latestGuidedAnswer(db, userId);
    const review = db.query<{ id: number; card_id: string; reviewed_at: string }, [string]>(
      `SELECT id, card_id, reviewed_at FROM reviews r
        WHERE user_id = ? AND undone_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM guided_events e WHERE e.review_id = r.id AND e.kind = 'answer')
        ORDER BY id DESC LIMIT 1`,
    ).get(userId);
    if (guided && (!review || Date.parse(guided.answered_at) >= Date.parse(review.reviewed_at))) {
      return undoGuidedAnswer(db, userId, guided, at);
    }
    return review ? undoReview(db, userId, review, at) : null;
  }).immediate();
}

/** The legacy restoration path is unchanged; the caller selects its row. */
function undoReview(
  db: DB,
  userId: string,
  last: { id: number; card_id: string; reviewed_at: string },
  at: Date,
) {
  const prefs = prefsFor(db, userId);
  const { weights } = weightsFor(db, userId);

  const info = db
    .query<
      { note_id: string; template: string; reference: string | null; kind: string },
      [string]
    >(
      `SELECT c.note_id, c.template, n.reference, n.kind
         FROM cards c JOIN notes n ON n.id = c.note_id WHERE c.id = ?`,
    )
    .get(last.card_id);

  // A VERSE undoes one level up. Its schedule is a function of its whole log —
  // that is the property the grader was written to have — so taking back an
  // answer is: mark it undone, then ask the log what the truth is now. The
  // rung, the schedule and the same-day counters all follow from that, and
  // nothing here has to know how they were derived in the first place.
  if (info?.kind === 'verse') {
    const noteId = info.note_id;
    db.transaction(() => {
      db.query('UPDATE reviews SET undone_at = ? WHERE id = ?').run(at.toISOString(), last.id);
      rederiveVerse(db, noteId, userId, at);
    })();
    return {
      card_id: last.card_id,
      note_id: noteId,
      template: info.template,
      reference: info.reference,
    };
  }
  const inventory = inventoryFor(db, userId, prefs.gate_days);
  const undone = inventory.find((candidate) => candidate.card_id === last.card_id);
  const passageCardIds = undone
    ? inventory
        .filter((candidate) => candidate.passage_key === undone.passage_key)
        .map((candidate) => candidate.card_id)
    : [];

  db.transaction(() => {
    db.query('UPDATE reviews SET undone_at = ? WHERE id = ?').run(at.toISOString(), last.id);

    const log = db
      .query<{ rating: number; reviewed_at: string; due_after: string }, [string, string]>(
        `SELECT rating, reviewed_at, due_after FROM reviews
          WHERE card_id = ? AND user_id = ? AND undone_at IS NULL ORDER BY id`,
      )
      .all(last.card_id, userId);

    if (log.length === 0) {
      // Back to never-seen. The row stays so the card keeps its place on the
      // shelf; only its history goes.
      const blank = emptyState(last.card_id, userId, at);
      db.query(
        `UPDATE review_state
            SET due = ?, stability = 0, difficulty = 0, elapsed_days = 0, scheduled_days = 0,
                learning_steps = 0, reps = 0, lapses = 0, state = 0, last_review = NULL
          WHERE card_id = ? AND user_id = ?`,
      ).run(blank.due, last.card_id, userId);
    } else {
      let rebuilt = emptyState(last.card_id, userId, new Date(log[0]!.reviewed_at));
      for (const r of log) {
        rebuilt = gradeState(rebuilt, r.rating as Grade, new Date(r.reviewed_at), {
          retention: prefs.desired_retention,
          weights,
        }).next;
      }
      // The due date is a recorded fact, not a recomputation: easy days and the
      // household balancer both moved it, and neither is a function of this one
      // card's history. Everything else IS such a function, and rebuilds.
      rebuilt.due = log[log.length - 1]!.due_after;
      db.query(
        `UPDATE review_state
            SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?,
                learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review = ?
          WHERE card_id = ? AND user_id = ?`,
      ).run(
        rebuilt.due,
        rebuilt.stability,
        rebuilt.difficulty,
        rebuilt.elapsed_days,
        rebuilt.scheduled_days,
        rebuilt.learning_steps,
        rebuilt.reps,
        rebuilt.lapses,
        rebuilt.state,
        rebuilt.last_review,
        last.card_id,
        userId,
      );
    }

    // The answer buried this passage's other cards. Undoing the answer has to
    // let them back out, or the undo silently costs the rest of the session.
    if (passageCardIds.length > 0) {
      const marks = passageCardIds.map(() => '?').join(',');
      db.query(
        `UPDATE review_state SET buried_on = NULL
          WHERE user_id = ? AND buried_on = ?
            AND card_id IN (${marks})`,
      ).run(
        userId,
        automaticBurial(dayKey(last.reviewed_at), last.id),
        ...passageCardIds,
      );
    }
  })();

  return info
    ? {
        card_id: last.card_id,
        note_id: info.note_id,
        template: info.template,
        reference: info.reference,
      }
    : { card_id: last.card_id, note_id: '', template: '', reference: null };
}

// ── parking, postponing, and starting over ───────────────────────────────────

export type CardAction = 'suspend' | 'unsuspend' | 'bury' | 'due' | 'forget' | 'unleech';

/**
 * The things a grown-up wants to do to a card without deleting it.
 *
 * The `suspended` column has existed since the authoring phase and has never
 * had a way to be set; `set-due` is here because "we're doing this one at
 * devotions tonight" is a real sentence in this house.
 */
export function actOnCard(
  db: DB,
  userId: string,
  cardId: string,
  action: CardAction,
  arg?: string,
  at = new Date(),
): { ok: true; due?: string } {
  requireOldScheduler(db, userId);
  const verse = db
    .query<{ note_id: string }, [string]>(
      `SELECT c.note_id FROM cards c JOIN notes n ON n.id = c.note_id
        WHERE c.id = ? AND n.kind = 'verse'`,
    )
    .get(cardId);
  if (verse) {
    // A verse is parked, buried and forgotten as a WHOLE verse now — acting on
    // one of its rungs would move a schedule that no longer exists. Naming the
    // route rather than refusing blankly, because the caller is usually an
    // agent or a script that can simply be pointed at the right one.
    throw badRequest(
      `${cardId} is a rung of a verse — act on the verse itself: POST /verses/${verse.note_id}/act`,
    );
  }

  const row = db
    .query<ReviewStateRow, [string, string]>(
      'SELECT * FROM review_state WHERE card_id = ? AND user_id = ?',
    )
    .get(cardId, userId);
  if (!row) throw notFound('that card is not on your shelf');

  switch (action) {
    case 'suspend':
      db.query('UPDATE review_state SET suspended = 1 WHERE card_id = ? AND user_id = ?').run(cardId, userId);
      return { ok: true };
    case 'unsuspend':
      db.query('UPDATE review_state SET suspended = 0 WHERE card_id = ? AND user_id = ?').run(cardId, userId);
      return { ok: true };
    case 'bury':
      db.query('UPDATE review_state SET buried_on = ? WHERE card_id = ? AND user_id = ?').run(
        dayKey(at),
        cardId,
        userId,
      );
      return { ok: true };
    case 'unleech':
      db.query('UPDATE review_state SET leech = 0, leech_at = NULL WHERE card_id = ? AND user_id = ?').run(
        cardId,
        userId,
      );
      return { ok: true };
    case 'due': {
      // Move when it comes back WITHOUT touching what it knows. Anki keeps the
      // memory state for exactly this reason: a card you decide to see tonight
      // has not become harder or easier, it is just being seen tonight.
      const days = Math.max(0, Math.min(3650, Math.round(Number(arg ?? 0))));
      const due = new Date(at.getTime() + days * 86_400_000).toISOString();
      db.query(
        'UPDATE review_state SET due = ?, buried_on = NULL, suspended = 0 WHERE card_id = ? AND user_id = ?',
      ).run(due, cardId, userId);
      return { ok: true, due };
    }
    case 'forget': {
      // Start this card over for this person. The review log is untouched — the
      // history happened, and a statistic that quietly loses it is a lie.
      const blank = emptyState(cardId, userId, at);
      db.query(
        `UPDATE review_state
            SET due = ?, stability = 0, difficulty = 0, elapsed_days = 0, scheduled_days = 0,
                learning_steps = 0, reps = 0, lapses = 0, state = 0, last_review = NULL,
                leech = 0, leech_at = NULL, buried_on = NULL, suspended = 0
          WHERE card_id = ? AND user_id = ?`,
      ).run(blank.due, cardId, userId);
      return { ok: true, due: blank.due };
    }
  }
}

// ── who is stuck ─────────────────────────────────────────────────────────────

export type StuckCard = {
  user_id: string;
  person: string;
  card_id: string;
  /**
   * The note behind it, and which path schedules it.
   *
   * A grown-up reading this list wants to DO something — park it, reset it,
   * sit down with her — and the two paths take different routes: a card by id
   * at `/cards/:id/act`, a verse by note at `/verses/:noteId/act`. Sending a
   * verse to the card route now gets an honest 400, which is better than the
   * silence it used to get, but the row should not have needed the round trip.
   */
  note_id: string;
  kind: 'card' | 'verse';
  reference: string;
  template: string;
  lapses: number;
  since: string | null;
  days: number;
};

/**
 * Cards a child keeps failing, for the grown-ups.
 *
 * This is the whole of our answer to leeches, and it is deliberately not
 * Anki's. Anki suspends the card and tells nobody, which for a nine-year-old
 * means a verse quietly disappears. Here it keeps its place and a parent gets
 * told, because the right response to "Nora has been stuck on Romans 8 for
 * three weeks" is to sit down with Nora.
 */
export function stuckCards(db: DB, at = new Date(), userId?: string): StuckCard[] {
  const rows = db
    // guests: filtered by helper: the /stuck route names each person through nameFor
    .query<Omit<StuckCard, 'days' | 'kind'>, [string]>(
      `SELECT rs.user_id, u.name AS person, rs.card_id, c.note_id, rs.lapses,
              rs.leech_at AS since, c.template,
              COALESCE(n.reference, n.prompt, substr(n.text, 1, 50)) AS reference
         FROM review_state rs
         JOIN users u ON u.id = rs.user_id
         JOIN cards c ON c.id = rs.card_id
         JOIN notes n ON n.id = c.note_id
        WHERE u.role <> 'guest'
          AND rs.leech = 1 AND ${deckInUseSql(db, 'n.deck_id')}
          AND (?1 = '' OR rs.user_id = ?1)
        ORDER BY rs.lapses DESC, u.sort`,
    )
    .all(userId ?? '');
  // Verses live one level up and are stuck as VERSES, not as a fourth blank.
  const verses = stuckVerses(db, userId).map((v) => ({
    user_id: v.user_id,
    person: v.person,
    card_id: v.card_id,
    note_id: v.note_id,
    kind: 'verse' as const,
    reference: v.reference,
    template: v.template,
    lapses: v.lapses,
    since: v.since,
  }));
  return [...verses, ...rows.map((row) => ({ ...row, kind: 'card' as const }))]
    .sort((a, b) => b.lapses - a.lapses)
    .map((r) => ({
      ...r,
      days: r.since ? Math.floor((at.getTime() - new Date(r.since).getTime()) / 86_400_000) : 0,
    }));
}

export function masteredCount(db: DB, userId: string): number {
  const rows = db
    .query<ReviewStateRow & { note_id: string }, [string]>(
      `SELECT rs.*, c.note_id FROM review_state rs
         JOIN cards c ON c.id = rs.card_id
        WHERE rs.user_id = ? AND ${noteInUseSql(db, 'c.note_id')}`,
    )
    .all(userId);
  const byNote = new Set<string>();
  for (const r of rows) if (isMastered(r)) byNote.add(r.note_id);
  return byNote.size + masteredVerses(db, userId);
}
