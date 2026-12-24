import type { DB } from '../../../db.ts';
import { requireOldScheduler } from '../anki-state.ts';
import { badRequest, HttpError } from '../../../lib/http.ts';
import { buildPassagePlan } from '../../../../shared/guided-passage.ts';
import { dayKey } from '../day.ts';
import { prefsFor } from '../prefs.ts';
import { gradeVerse, rederiveVerse, verseCandidatesFor, type WaitingFor } from '../verse-queue.ts';
import type { NoteRow } from '../content.ts';
import {
  answerTask,
  createPractice,
  promoteCompletedPassages,
  revealTask,
  serveTask,
  servablePassages,
  undoAnswer,
  waitingForAdmission,
  type Answer,
  type AnswerEvent,
  type DayProgress,
  type PassageDefinition,
  type PassageProgress,
  type PracticeState,
  type Stop,
  type Task,
} from './rules.ts';
import { deckInUseSql } from '../set-scope.ts';

type Session = {
  revision: number;
  last_answer_revision: number | null;
  attempt_ordinal: number;
  last_attempt_json: string | null;
  current_json: string | null;
  finished: number;
};
type CatalogRow = NoteRow & {
  extras: string | null;
  level: number | null;
  read_at: string | null;
  last_review: string | null;
  due: string | null;
  suspended: number | null;
  buried_on: string | null;
  member: number;
  learn_in_order: number;
};
type Loaded = ReturnType<typeof loadGuided>;

/** Read only. Absent progress derives from the authoritative legacy row. */
export function loadGuided(db: DB, user: string, at: Date) {
  const prefs = prefsFor(db, user);
  const activation = db
    .query<{ guided_activated_at: string | null }, [string]>(
      'SELECT guided_activated_at FROM scheduler_prefs WHERE user_id = ?',
    )
    .get(user)?.guided_activated_at;
  const notes = db
    .query<CatalogRow, [string]>(
      `SELECT n.*, vs.level, vs.read_at, vs.last_review, vs.due, vs.suspended, vs.buried_on,
              dm.user_id IS NOT NULL AS member, d.learn_in_order
         FROM notes n
         JOIN decks d ON d.id = n.deck_id
         LEFT JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1 AND ${deckInUseSql(db, 'n.deck_id')}
         LEFT JOIN verse_state vs ON vs.note_id = n.id AND vs.user_id = ?1
        WHERE n.kind = 'verse' AND (dm.user_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM guided_passages gp WHERE gp.note_id = n.id AND gp.user_id = ?1
        )) ORDER BY n.sort, n.id`,
    )
    .all(user);
  const candidates = new Map(verseCandidatesFor(db, user).map(row => [row.note_id, row]));
  const firstReviews = new Map(db
    .query<{ note_id: string; first_at: string }, [string]>(
      `SELECT c.note_id, MIN(r.reviewed_at) AS first_at
         FROM reviews r JOIN cards c ON c.id = r.card_id
        WHERE r.user_id = ? AND r.undone_at IS NULL
        GROUP BY c.note_id`,
    )
    .all(user)
    .map(row => [row.note_id, row.first_at]));
  const previous = new Map<string, string>();
  const definitions: PassageDefinition[] = notes.map(note => {
    // Use the grader's candidate and the ladder view's level clamp. Computing
    // a separate ladder here could disagree after an omission or collapse.
    const candidate = candidates.get(note.id);
    const level = candidate ? Math.max(0, Math.min(candidate.level, candidate.max_level)) : 0;
    const previousId = note.learn_in_order ? previous.get(note.deck_id) : undefined;
    // Keep the existing ordered-deck convention: suspended duplicate parts
    // are parked, while a buried predecessor still controls admission.
    if (note.member && !note.suspended) previous.set(note.deck_id, note.id);
    return {
      id: note.id,
      deckId: note.deck_id,
      plan: buildPassagePlan(note.text),
      // Pre-ladder histories need not contain a rating-0 read or read_at.
      // Placement eligibility and readiness for gradeVerse are separate facts.
      startedBeforeActivation: !!activation && [note.read_at, firstReviews.get(note.id), note.last_review]
        .some(stamp => !!stamp && stamp <= activation),
      hasRead: level > 0,
      atFinalRung: !!candidate && level === candidate.max_level,
      lastStudiedAt: note.last_review ? Date.parse(note.last_review)
        : note.read_at ? Date.parse(note.read_at) : null,
      dueAt: note.due ? Date.parse(note.due) : null,
      previousId,
    };
  });
  const state = createPractice(definitions, prefs.guided_minutes * 60000);
  for (const row of db
    .query<{ note_id: string; progress_json: string }, [string]>(
      'SELECT note_id, progress_json FROM guided_passages WHERE user_id = ?',
    )
    .all(user)) {
    if (state.passages[row.note_id]) state.passages[row.note_id] = JSON.parse(row.progress_json) as PassageProgress;
  }
  for (const row of db
    .query<{ day: string; spent_ms: number; recall_ms: number; new_passages_json: string }, [string]>(
      'SELECT * FROM guided_days WHERE user_id = ?',
    )
    .all(user)) {
    state.days[row.day] = {
      spentMs: row.spent_ms,
      recallMs: row.recall_ms,
      newPassages: JSON.parse(row.new_passages_json),
    };
  }
  const session = db.query<Session, [string]>(
    'SELECT * FROM guided_sessions WHERE user_id = ?',
  ).get(user);
  if (session) {
    Object.assign(state, {
      revision: session.revision,
      lastAnswerRevision: session.last_answer_revision,
      attemptOrdinal: session.attempt_ordinal,
      lastAttempt: session.last_attempt_json ? JSON.parse(session.last_attempt_json) : null,
      current: session.current_json ? JSON.parse(session.current_json) : null,
    });
  }
  const eligible = new Set(notes.filter(note => note.member && !note.suspended && note.buried_on !== dayKey(at)).map(note => note.id));
  const defs = definitions.filter(def => eligible.has(def.id));
  // Today's answers that still stand, per passage: an in-order deck picked on
  // its own counts its own minutes from these (scopeFor).
  const today = dayKey(at);
  const since = new Date(at.getTime() - 2 * 86_400_000).toISOString();
  const answeredToday = db
    .query<{ note_id: string; spent_ms: number; answered_at: string; receipt_json: string }, [string, string]>(
      `SELECT e.note_id, e.spent_ms, e.answered_at, e.receipt_json FROM guided_events e
        WHERE e.user_id = ? AND e.kind = 'answer' AND e.answered_at >= ?
          AND NOT EXISTS (SELECT 1 FROM guided_events u WHERE u.kind = 'undo' AND u.undo_of = e.id)`,
    )
    .all(user, since)
    .filter(row => dayKey(row.answered_at) === today)
    .map(row => ({ noteId: row.note_id, spentMs: row.spent_ms,
      recall: (JSON.parse(row.receipt_json) as { kind?: string }).kind === 'recall' }));
  return { state, defs, definitions, notes, answeredToday, finished: session?.finished === 1 };
}

function save(db: DB, user: string, loaded: Loaded, state: PracticeState, finished: boolean): boolean {
  requireOldScheduler(db, user);
  state = promoteCompletedPassages(state, loaded.definitions);
  if (JSON.stringify(loaded.state) === JSON.stringify(state) && loaded.finished === finished) return false;
  db.query(
    `INSERT INTO guided_sessions
       (user_id, revision, last_answer_revision, attempt_ordinal, last_attempt_json, current_json, finished)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       revision = excluded.revision,
       last_answer_revision = excluded.last_answer_revision,
       attempt_ordinal = excluded.attempt_ordinal,
       last_attempt_json = excluded.last_attempt_json,
       current_json = excluded.current_json,
       finished = excluded.finished`,
  ).run(
    user,
    state.revision,
    state.lastAnswerRevision,
    state.attemptOrdinal,
    state.lastAttempt ? JSON.stringify(state.lastAttempt) : null,
    state.current ? JSON.stringify(state.current) : null,
    Number(finished),
  );
  for (const [id, progress] of Object.entries(state.passages)) {
    if (JSON.stringify(progress) === JSON.stringify(loaded.state.passages[id])) continue;
    const def = loaded.definitions.find(def => def.id === id);
    if (!def) throw new Error('cannot save unavailable passage');
    db.query(
      `INSERT INTO guided_passages (user_id, note_id, word_sequence, progress_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, note_id) DO UPDATE SET
         word_sequence = excluded.word_sequence,
         progress_json = excluded.progress_json`,
    ).run(user, id, def.plan.wordSequence, JSON.stringify(progress));
  }
  for (const [day, progress] of Object.entries(state.days)) {
    if (JSON.stringify(progress) === JSON.stringify(loaded.state.days[day])) continue;
    db.query(
      `INSERT INTO guided_days (user_id, day, spent_ms, recall_ms, new_passages_json)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, day) DO UPDATE SET
         spent_ms = excluded.spent_ms,
         recall_ms = excluded.recall_ms,
         new_passages_json = excluded.new_passages_json`,
    ).run(user, day, progress.spentMs, progress.recallMs, JSON.stringify(progress.newPassages));
  }
  for (const day of Object.keys(loaded.state.days)) {
    if (!state.days[day]) db.query('DELETE FROM guided_days WHERE user_id = ? AND day = ?').run(user, day);
  }
  return true;
}

function availableTask(loaded: Loaded, state = loaded.state): boolean {
  const task = state.current;
  const def = loaded.defs.find(def => def.id === task?.passageId);
  return !!task && !!def && (!task.targetKey || def.plan.targets.some(target => target.key === task.targetKey));
}

function availableState(loaded: Loaded): PracticeState {
  const state = promoteCompletedPassages(loaded.state, loaded.definitions);
  if (!state.current || availableTask(loaded, state)) return state;
  return { ...state, current: null, revision: state.revision + 1 };
}

/** What the rules see for one session, and how its result folds back. */
type Scope = {
  state: PracticeState;
  /** Passages this session may serve. */
  defs: readonly PassageDefinition[];
  /** Passages the limits count: three unfinished, one new a day. */
  activeDefs: readonly PassageDefinition[];
  /** Back to the one saved state: the person's real day, plus what this session admitted. */
  merge: (next: PracticeState) => PracticeState;
};

/** A deck she studies whose parts open in order (a recitation). */
function inOrderDeck(loaded: Loaded, deckId: string): boolean {
  return loaded.notes.some(note => note.deck_id === deckId && !!note.member && !!note.learn_in_order);
}

/**
 * The deck filter. An ordinary deck is a filtered view of the one day
 * (ISC-244): the same three unfinished slots, the same one new passage, the
 * same minutes. An in-order deck is an assignment with a date on it, so when
 * she picks it she studies it against its own limits, counted inside that
 * deck alone; the rest of the shelf can no longer hold every slot and starve
 * it (2026-11-12: Maya's recitation had not opened one part in six
 * weeks because Family Verses held all three slots). Minutes she spends still
 * count toward her day everywhere else.
 */
function scopeFor(loaded: Loaded, state: PracticeState, at: Date, deckId?: string): Scope {
  if (!deckId) return { state, defs: loaded.defs, activeDefs: loaded.defs, merge: s => s };
  const defs = loaded.defs.filter(def => def.deckId === deckId);
  if (!inOrderDeck(loaded, deckId)) return { state, defs, activeDefs: loaded.defs, merge: s => s };
  const day = dayKey(at);
  // Every part of the deck, servable or not: a part suspended or buried after
  // she spent time on it still counts toward the deck's day (Review.ts).
  const ids = new Set(loaded.notes.filter(note => note.deck_id === deckId).map(note => note.id));
  const had = state.days[day];
  const real = had ?? { spentMs: 0, recallMs: 0, newPassages: [] };
  // The deck's own minutes today: what she has spent on its parts, nothing else.
  const mine = loaded.answeredToday.filter(answer => ids.has(answer.noteId));
  const local = {
    spentMs: mine.reduce((sum, answer) => sum + answer.spentMs, 0),
    recallMs: mine.reduce((sum, answer) => sum + (answer.recall ? answer.spentMs : 0), 0),
    newPassages: real.newPassages.filter(id => ids.has(id)),
  };
  return {
    state: { ...state, days: { ...state.days, [day]: local } },
    defs,
    activeDefs: defs,
    merge: (next) => {
      /** A deck-local day back on the person's real day: only the change carries. */
      const toReal = (seen: DayProgress | null | undefined): DayProgress | null => {
        const d = seen ?? local;
        const added = d.newPassages.filter(id => !real.newPassages.includes(id));
        const spent = d.spentMs - local.spentMs, recall = d.recallMs - local.recallMs;
        if (!had && !added.length && !spent && !recall) return null;
        return {
          spentMs: real.spentMs + spent,
          recallMs: real.recallMs + recall,
          newPassages: [...real.newPassages, ...added],
        };
      };
      const days = { ...next.days };
      const after = toReal(next.days[day]);
      if (after) days[day] = after; else delete days[day];
      let current = next.current;
      // A task served in this session captured its undo before-image from the
      // deck-local day. Undo restores admissions from that image, so it must be
      // the real day, or undoing would drop another deck's admission from the
      // ledger (Review.ts blocker, 2026-11-12). A resumed task kept its own.
      if (current && next.revision !== state.revision && Object.hasOwn(current.navigation.days, day)) {
        current = { ...current, navigation: { ...current.navigation,
          days: { ...current.navigation.days, [day]: toReal(current.navigation.days[day]) } } };
      }
      return { ...next, days, current };
    },
  };
}

export function guidedWaitingForParts(db: DB, user: string, at: Date): Map<string, WaitingFor> {
  const loaded = loadGuided(db, user, at);
  const state = promoteCompletedPassages(loaded.state, loaded.definitions);
  const waiting = new Map<string, WaitingFor>();
  for (const def of loaded.definitions) {
    const note = loaded.notes.find(note => note.id === def.id)!;
    if (!note.member || !note.learn_in_order) continue;
    const blocked = waitingForAdmission(state, def, at.getTime());
    if (!blocked) continue;
    const prior = loaded.notes.find(note => note.id === blocked.passageId);
    waiting.set(def.id, {
      note_id: blocked.passageId,
      reference: prior?.reference ?? null,
      level: prior?.level ?? 0,
      needs: 0,
      reason: blocked.reason,
    });
  }
  return waiting;
}

export type TargetResult = 'none' | 'rested_successes' | 'rested_misses' | 'learned' | 'placed';

/** Saved progress also supplies feedback for sessions opened before this field
 * existed. Capture it in each new receipt before the current task can change. */
function targetResult(state: PracticeState): TargetResult {
  const task = state.current;
  if (task?.phase !== 'feedback' || task.kind !== 'target' || !task.targetKey) return 'none';
  const target = state.passages[task.passageId]?.targets[task.targetKey];
  if (!target) return 'none';
  if (target.learnedAt !== null) return task.firstEver ? 'placed' : 'learned';
  if (target.restedAt !== null) {
    if (target.successes >= 2) return 'rested_successes';
    if (target.misses >= 2) return 'rested_misses';
  }
  return 'none';
}

export type TaskView = Omit<Task, 'navigation'> & {
  reference: string;
  targetResult: TargetResult;
  tokens: ReturnType<typeof buildPassagePlan>['tokens'];
  positions: Array<'visible' | 'blank' | 'first-letter'>;
};
export type GuidedView = {
  revision: number | null;
  task: TaskView | null;
  /** Unserved projection: no clock and no answerable revision. */
  preview?: Omit<TaskView, 'servedAt'>;
  stop: Stop | null;
  workCount: number;
  spentMs: number;
  minutesLeft: number;
  finished: boolean;
};

function view(
  loaded: Loaded,
  state: PracticeState,
  at: Date,
  deckId?: string,
  finished = loaded.finished,
): GuidedView {
  state = promoteCompletedPassages(state, loaded.definitions);
  // An ordinary deck filters the SAME global admission projection: admitting
  // anew per deck would promise several new passages against a one/day cap.
  // An in-order deck counts its own (scopeFor).
  const usable = availableTask(loaded, state) || !state.current ? state : { ...state, current: null };
  const scope = scopeFor(loaded, usable, at, deckId);
  const defs = scope.defs;
  const next = serveTask(scope.state, defs, at.getTime(), scope.activeDefs);
  const offered = new Set(servablePassages(scope.state, scope.activeDefs, at.getTime()));
  const workCount = defs.filter(def => offered.has(def.id)).length;
  const current = state.current;
  const task = current?.day === dayKey(at) && availableTask(loaded, state)
    ? current : null;
  // A projection is not a served task and must not carry an answerable
  // revision. Serving writes first; feedback survives until explicit Continue.
  let rendered: TaskView | null = null;
  const display = task ?? next.task;
  if (display && (display.phase === 'feedback' || !next.stop)) {
    const def = loaded.defs.find(def => def.id === display.passageId)!;
    const { navigation, ...publicTask } = display;
    const target = def.plan.targets.find(target => target.key === display.targetKey);
    rendered = {
      ...publicTask,
      targetResult: targetResult(state),
      reference: loaded.notes.find(note => note.id === def.id)?.reference ?? '',
      tokens: def.plan.tokens,
      positions: def.plan.words.map((_, i) =>
        display.showWords || (display.kind === 'target' && (!target || i < target.start || i >= target.end))
          ? 'visible' : display.cue ? 'first-letter' : 'blank'),
    };
  }
  // The minutes the session is held to: the deck's own for an in-order deck.
  const spentMs = scope.state.days[dayKey(at)]?.spentMs ?? 0;
  const { servedAt, ...preview } = rendered ?? {};
  return {
    revision: task && rendered ? state.revision : null,
    task: task ? rendered : null,
    ...(!task && rendered ? { preview: preview as Omit<TaskView, 'servedAt'> } : {}),
    stop: next.stop,
    workCount,
    spentMs,
    minutesLeft: Math.max(0, (state.allowanceMs - spentMs) / 60000),
    finished,
  };
}

/** Planner projection only; no serve, admission, clocks or counters are saved. */
export function guidedPlan(db: DB, user: string, at: Date, deckId?: string): GuidedView {
  const loaded = loadGuided(db, user, at);
  return view(loaded, loaded.state, at, deckId);
}

/** Permanent answer feedback, independent of the current task or passage text. */
export type AnswerReceipt = {
  eventId: number;
  reviewId: number | null;
  passageId: string;
  targetKey: string | null;
  kind: Task['kind'];
  outcome: Answer;
  /** Absent only on older, immutable receipts. */
  targetResult?: TargetResult;
  revisionAfter: number;
  spentMs: number;
  answeredAt: number;
};
export type GuidedResult = {
  status: number;
  body: GuidedView & { eventId?: number; reviewId?: number | null; receipt?: AnswerReceipt };
  changed: boolean;
};

function enabled(db: DB, user: string) {
  if (!prefsFor(db, user).guided_learning) {
    throw new HttpError(409, 'guided learning is off', 'guided_off');
  }
}

function stale(loaded: Loaded, at: Date): GuidedResult {
  // Kept out of the normal typed body: route serializes this conflict envelope.
  return {
    status: 409,
    changed: false,
    body: { error: 'stale_task', current: view(loaded, loaded.state, at) } as unknown as GuidedView,
  };
}

function matches(loaded: Loaded, revision: unknown, at: Date) {
  return Number.isSafeInteger(revision) && revision === loaded.state.revision &&
    availableTask(loaded) && loaded.state.current!.day === dayKey(at) && !loaded.finished;
}

export function guidedCurrent(db: DB, user: string, deckId?: string): GuidedResult {
  enabled(db, user);
  return { status: 200, body: guidedPlan(db, user, new Date(), deckId), changed: false };
}

/** Serving is a write: called only by explicit start/resume or Continue. */
export function guidedStart(db: DB, user: string, deckId?: string, advance = false): GuidedResult {
  return db.transaction(() => {
    enabled(db, user);
    const at = new Date();
    const loaded = loadGuided(db, user, at);
    // One open task belongs to the person, across devices and deck switches:
    // an unanswered one is resumed whatever the filter. After its feedback the
    // next task comes from the deck she picked (it used to come from every
    // deck, which ended a deck session after its first answer).
    const state = availableState(loaded);
    const current = state.current;
    const scope = scopeFor(loaded, state, at, deckId);
    const served = current?.day === dayKey(at) && current.phase === 'feedback' && !advance
      ? { state } : (() => {
        const out = serveTask(scope.state, scope.defs, at.getTime(), scope.activeDefs);
        return { ...out, state: scope.merge(out.state) };
      })();
    if (advance && 'stop' in served && served.stop && served.state.current) {
      served.state = { ...served.state, current: null, revision: served.state.revision + 1 };
    }
    const changed = save(db, user, loaded, served.state, false);
    return { status: 200, body: view(loaded, served.state, at, deckId, false), changed };
  }).immediate();
}

/** Continue is explicit so reload/another device retains saved feedback/help. */
export function guidedContinue(db: DB, user: string, revision: unknown, deckId?: string): GuidedResult {
  return db.transaction(() => {
    enabled(db, user);
    const at = new Date();
    const loaded = loadGuided(db, user, at);
    if (!matches(loaded, revision, at)) return stale(loaded, at);
    if (loaded.state.current?.phase !== 'feedback') throw badRequest('answer before continuing');
    return guidedStart(db, user, deckId, true);
  }).immediate();
}

export function guidedReveal(db: DB, user: string, revision: unknown, deckId?: string): GuidedResult {
  return db.transaction(() => {
    enabled(db, user);
    const at = new Date();
    const loaded = loadGuided(db, user, at);
    if (!matches(loaded, revision, at)) return stale(loaded, at);
    if (loaded.state.current?.phase === 'answer') {
      return { status: 200, body: view(loaded, loaded.state, at, deckId), changed: false };
    }
    let state: PracticeState;
    try {
      state = revealTask(loaded.state);
    } catch (e) {
      throw badRequest((e as Error).message);
    }
    const changed = save(db, user, loaded, state, false);
    return { status: 200, body: view(loaded, state, at, deckId), changed };
  }).immediate();
}

export function guidedAnswer(
  db: DB,
  user: string,
  input: { revision?: unknown; key?: unknown; outcome?: unknown },
  deckId?: string,
): GuidedResult {
  requireOldScheduler(db, user);
  return db.transaction(() => {
    const first = db.query<{ receipt_json: string }, [string, string]>(
      "SELECT receipt_json FROM guided_events WHERE user_id = ? AND idempotency_key = ? AND kind = 'answer'",
    ).get(user, typeof input.key === 'string' ? input.key : '');
    const at = new Date();
    if (first) {
      // A retry acknowledges the original answer, but never resurrects its old
      // task, allowance or revision. Rebuilding this view writes nothing.
      const receipt = JSON.parse(first.receipt_json) as AnswerReceipt;
      const loaded = loadGuided(db, user, at);
      return {
        status: 200,
        body: { ...view(loaded, loaded.state, at, deckId), eventId: receipt.eventId, reviewId: receipt.reviewId, receipt },
        changed: false,
      };
    }
    enabled(db, user);
    if (typeof input.key !== 'string' || !input.key.trim() || input.key.length > 128) {
      throw badRequest('an idempotency key of 1–128 characters is required');
    }
    const loaded = loadGuided(db, user, at);
    if (!matches(loaded, input.revision, at)) return stale(loaded, at);
    if (!['ready', 'success', 'miss', 'help'].includes(input.outcome as string)) {
      throw badRequest('unknown guided answer');
    }
    let accepted: ReturnType<typeof answerTask>;
    try {
      accepted = answerTask(loaded.state, loaded.defs, input.outcome as Answer, at.getTime());
    } catch (e) {
      throw badRequest((e as Error).message);
    }
    const { state, event } = accepted;
    let reviewId: number | null = null;
    if (event.effect) {
      const effect = event.effect;
      try {
        // A rejected legacy grade rolls back even partial writes before we
        // invalidate the task. No answer, receipt or elapsed time is accepted.
        reviewId = db.transaction(() => {
          const out = gradeVerse(db, user, effect.passageId, effect.rating, event.spentMs, at, effect.kind === 'recall');
          if (out.duplicate) throw new HttpError(409, 'that verse was just answered', 'recent_review');
          return db.query<{ id: number }, []>('SELECT last_insert_rowid() AS id').get()!.id;
        })();
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        const invalidated = { ...loaded.state, current: null, revision: loaded.state.revision + 1 };
        const changed = save(db, user, loaded, invalidated, false);
        return { ...stale({ ...loaded, state: invalidated }, at), changed };
      }
    }
    save(db, user, loaded, state, false);
    // Allocate and append in the same immediate transaction. The receipt is
    // compact; the renderable passage belongs in the response, not the ledger.
    const eventId = db.query<{ id: number }, []>('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM guided_events').get()!.id;
    const receipt: AnswerReceipt = {
      eventId,
      reviewId,
      passageId: event.before.passageId,
      targetKey: event.before.current.targetKey,
      kind: event.before.current.kind,
      outcome: event.outcome,
      targetResult: targetResult(state),
      revisionAfter: event.afterRevision,
      spentMs: event.spentMs,
      answeredAt: event.answeredAt,
    };
    db.query(
      `INSERT INTO guided_events
         (id, user_id, note_id, idempotency_key, answered_at, spent_ms, review_id, delta_json, receipt_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      eventId, user, event.before.passageId, input.key, at.toISOString(), event.spentMs,
      reviewId, JSON.stringify(event), JSON.stringify(receipt),
    );
    // The deck's minutes in this response include the answer just saved.
    const counted = { ...loaded, answeredToday: [...loaded.answeredToday,
      { noteId: event.before.passageId, spentMs: event.spentMs, recall: event.before.current.kind === 'recall' }] };
    const body = { ...view(counted, state, at, deckId, false), eventId, reviewId, receipt };
    return { status: 200, body, changed: true };
  }).immediate();
}

export function guidedFinish(db: DB, user: string): GuidedResult {
  return db.transaction(() => {
    enabled(db, user);
    const at = new Date();
    const loaded = loadGuided(db, user, at);
    const state = structuredClone(loaded.state);
    if (!loaded.finished) state.revision++;
    const changed = save(db, user, loaded, state, true);
    return { status: 200, body: view(loaded, state, at, undefined, true), changed };
  }).immediate();
}

type StoredAnswer = {
  id: number;
  note_id: string;
  answered_at: string;
  review_id: number | null;
  delta_json: string;
};

/** Paired reviews never compete independently, even after forget or deletion. */
export function latestGuidedAnswer(db: DB, user: string): StoredAnswer | null {
  return db.query<StoredAnswer, [string]>(
    `SELECT e.id, e.note_id, e.answered_at, e.review_id, e.delta_json FROM guided_events e
       LEFT JOIN guided_barriers b ON b.user_id = e.user_id AND b.note_id = e.note_id
      WHERE e.user_id = ? AND e.kind = 'answer'
        AND NOT EXISTS (SELECT 1 FROM guided_events u WHERE u.undo_of = e.id AND u.kind = 'undo')
        AND e.id > COALESCE(b.through_event_id, 0)
      ORDER BY e.answered_at DESC, e.id DESC LIMIT 1`,
  ).get(user);
}

/** Called by undoLast's immediate transaction after cross-source arbitration. */
export function undoGuidedAnswer(db: DB, user: string, answer: StoredAnswer, at: Date) {
  const loaded = loadGuided(db, user, at);
  const event = JSON.parse(answer.delta_json) as AnswerEvent;
  const working = structuredClone(loaded.state);
  const boundaries = db.query<{ note_id: string; through_event_id: number; content_through_event_id: number }, [string]>(
    'SELECT * FROM guided_barriers WHERE user_id = ?',
  ).all(user);
  const barriers = new Map(boundaries.map(row => [row.note_id, Math.max(row.through_event_id, row.content_through_event_id)]));
  const obsoleteContent = (boundaries.find(row => row.note_id === answer.note_id)?.content_through_event_id ?? 0) >= answer.id;
  // The arbiter is authoritative after a reset skipped a newer, ineligible
  // event. Phase 1's guard still runs against the selected answer identity.
  working.lastAnswerRevision = event.afterRevision;
  const exists = !!working.passages[answer.note_id];
  if (!exists) {
    // A deleted note still has an undoable answer and budget charge, but its
    // temporary before-image must never recreate durable passage progress.
    working.passages[answer.note_id] = { ...event.before.passage.fields, targets: {} };
  }
  if (working.current && working.current.phase !== 'feedback') {
    for (const id of Object.keys(working.current.navigation.passages)) {
      if (!working.passages[id] || (barriers.get(id) ?? 0) >= answer.id) {
        delete working.current.navigation.passages[id];
      }
    }
  }
  const state = undoAnswer(working, event);
  // Answers change only these two day totals. Subtract that exact charge:
  // a later forgotten answer may still contribute time to the same day.
  const day = loaded.state.days[event.before.day];
  if (day) {
    const navigation = working.current?.phase !== 'feedback' ? working.current?.navigation : undefined;
    const admissions = navigation && Object.hasOwn(navigation.days, event.before.day)
      ? navigation.days[event.before.day]?.newPassages ?? [] : day.newPassages;
    const restored = {
      ...structuredClone(day),
      newPassages: structuredClone(admissions),
      spentMs: day.spentMs - event.spentMs,
      recallMs: day.recallMs - (event.effect?.kind === 'recall' ? event.spentMs : 0),
    };
    if (!event.before.dayProgress && !restored.spentMs && !restored.recallMs && !restored.newPassages.length) {
      delete state.days[event.before.day];
    } else state.days[event.before.day] = restored;
  }
  if (!exists) {
    delete state.passages[answer.note_id];
    state.current = null;
  } else if (obsoleteContent) {
    // Undo still selects this answer and refunds it, but an edit owns the new
    // passage plan. Matching targets retain their ordinary undo; old before-
    // images cannot restore removed keys or an obsolete passage stage.
    state.passages[answer.note_id] = structuredClone(loaded.state.passages[answer.note_id]);
    const progress = state.passages[answer.note_id];
    const keys = new Set(loaded.definitions.find(def => def.id === answer.note_id)!.plan.targets.map(target => target.key));
    for (const before of Object.values(event.before.passage.targets)) {
      const carried = Object.entries(progress.targets).find(([key, target]) => keys.has(key) &&
        target?.lastAttemptAt === event.answeredAt && target.lastAttemptOrdinal === event.before.attemptOrdinal + 1);
      // A key may disappear and return across edits. Only a target still
      // carrying THIS attempt survived the edits; a fresh one stays fresh.
      // An unchanged repeated span may now have a different occurrence key.
      if (!carried) continue;
      const [key] = carried;
      if (before === null) delete progress.targets[key];
      else progress.targets[key] = structuredClone(before);
      progress.lastAttemptOrdinal = event.before.passage.fields.lastAttemptOrdinal;
    }
    state.current = null;
  }
  // Never restore navigation that can undo a subsequent forget or word edit.
  const last = state.lastAttempt;
  if (last?.targetKey && (barriers.get(last.passageId) ?? 0) >= answer.id) {
    const keys = new Set(loaded.definitions.find(def => def.id === last.passageId)?.plan.targets.map(target => target.key));
    const carried = Object.entries(state.passages[last.passageId]?.targets ?? {}).find(([key, target]) =>
      keys.has(key) && target?.lastAttemptOrdinal === state.attemptOrdinal && target.lastAttemptAt !== null);
    state.lastAttempt = carried ? { ...last, targetKey: carried[0] } : null;
  }
  if (state.current) {
    for (const id of Object.keys(state.current.navigation.passages)) {
      if (!state.passages[id] || (barriers.get(id) ?? 0) >= answer.id) {
        delete state.current.navigation.passages[id];
      }
    }
    if (!availableTask(loaded, state)) state.current = null;
  }
  const review = answer.review_id === null ? null : db.query<{ card_id: string }, [number]>(
    'SELECT card_id FROM reviews WHERE id = ?',
  ).get(answer.review_id);
  if (review) {
    db.query('UPDATE reviews SET undone_at = ? WHERE id = ?').run(at.toISOString(), answer.review_id);
    if (db.query("SELECT 1 FROM notes WHERE id = ? AND kind = 'verse'").get(answer.note_id)) {
      rederiveVerse(db, answer.note_id, user, at);
    }
  }
  save(db, user, loaded, state, false);
  db.query(
    `INSERT INTO guided_events
       (user_id, note_id, idempotency_key, kind, undo_of, answered_at, spent_ms, review_id, delta_json, receipt_json)
     VALUES (?, ?, ?, 'undo', ?, ?, 0, ?, '{}', ?)`,
  ).run(user, answer.note_id, `undo:${crypto.randomUUID()}`, answer.id, at.toISOString(), answer.review_id,
    JSON.stringify({ undoOf: answer.id }));
  const note = loaded.notes.find(note => note.id === answer.note_id);
  return {
    card_id: review?.card_id ?? '',
    note_id: answer.note_id,
    template: 'guided',
    reference: note?.reference ?? null,
    event_id: answer.id,
  };
}
