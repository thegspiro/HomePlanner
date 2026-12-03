import type { DB } from '../../../db.ts';
import { dayOf, daySpan, shiftDay, tz } from '../../calendar/time.ts';
import {
  DeckFileError,
  PROGRESS_FILE,
  deckFileKey,
  fileCardKeys,
  importAddedNotes,
  importedNoteId,
  mapProblems,
  readProgressFile,
  writeDeckMedia,
  type DeckMedia,
  type ProgressFile,
  type ProgressReview,
  type ProgressSchedule,
  type VerseMap,
} from './import.ts';
import { DECK_OPTIONS_DEFAULTS, nextMemory, storedMemory, type Memory, type Rating } from './sched.ts';
import { studySwitched, switchRecord } from './state.ts';
import {
  deleteCardState,
  getDeckBySlug,
  getDeckOptions,
  insertAction,
  insertAnswer,
  insertVerse,
  listVerses,
  putCardState,
  referenceKey,
  setVerseStatus,
  studyCardId,
  verseByReference,
  type CardState,
  type CardType,
} from './store.ts';
import type { RehearsalRecord } from './switch.ts';

/**
 * ALEX'S ANKI PROGRESS COMES IN (tracked issue; run ISA remembrall-study F12, ISC-134 to
 * ISC-138). Alex, 2026-11-15: "How hard would it be for you to update mine to match my Anki
 * progress?" He exported Family Verses with its scheduling; on 2026-11-16 he chose to add the
 * verses his Anki has and the switched deck file lacked to Family Verses.
 *
 * `importProgress(db, input)` runs once, after the switch, for one person. Before its transaction
 * it refuses, changing nothing, when the Remembrall is not switched, the import already ran, (live)
 * there is no passing rehearsal of today's snapshot on this code, the runner is not a parent, the
 * person does not study Family Verses, the file is not the one the progress table pins, the file
 * does not hold every card of the switched deck file (or holds a card on one of its notes the Burrow
 * lacks), the two tables together are not sound, a card is in a state this importer does not bring
 * in (learning, relearning, a filtered deck, a review card with no memory or no review), a review
 * is dated at or after the switch, or a verse the export adds is already live in the Burrow. Then it
 * writes the file's pictures and recordings (content-addressed, as the switch does).
 *
 * Inside one BEGIN IMMEDIATE transaction:
 *   1. each verse of the progress table: a verse waiting in Add a verse with the same reference
 *      becomes live (its Burrow-built pile, never saved, is not used); any other gets a new live
 *      entry after the deck's last verse, in the table's order (ISC-136);
 *   2. the progress table's notes and cards join those verses (ISC-136);
 *   3. the person's schedule for every card the file holds, Anki's own: type, due day, interval,
 *      stability, difficulty, reps, lapses, last review. A card she answered in the Burrow after the
 *      switch keeps its Burrow schedule (ISC-134). Anki clears its undo queue on an import; so does
 *      this, for her;
 *   4. every review line a button made becomes one of her answers, marked imported by its
 *      `by_actor`, `import:anki` (ISC-135). A line no button made (Anki's manual and rescheduled
 *      lines, button 0) is not an answer: Anki's own statistics leave it out of answer counts, and
 *      the record's grade is 1 to 4;
 *   5. the marker: one `import_progress` action with the counts (ISC-138).
 * Any throw rolls everything back.
 *
 * Why imported answers count nowhere (ISC-135): every reader of "her own answers" requires
 * `by_actor = 'user:' || user_id` (answer.ts `OWN_ANSWER_SQL`, the wall, the parents' page, the
 * finished day), fits and the parents' page read only answers after the switch, and the daily
 * limits and the day's task read only today's answers, while every imported answer is dated
 * before the switch (refused otherwise). No finished-day row is written.
 *
 * Due days: Anki counts a review card's due as days from the collection's first day; the Burrow
 * stores the family day, so due day = the collection's first day (`collectionStart` in the family
 * zone) shifted by `due`. Answers are dated by the family day of their instant.
 *
 * The answers' stability and difficulty: Anki's review log keeps neither, so each answer's values
 * are the Burrow's FSRS on the deck's weights replayed over that card's history from its first
 * answer, restarting at Anki's reset lines. The schedule rows carry Anki's own values.
 */

export const IMPORTED_ACTOR = 'import:anki';
export const IMPORT_ACTION = 'import_progress';

/** Anki's review-line kinds, by number. */
const KIND = { learning: 0, review: 1, relearning: 2, filtered: 3, manual: 4, rescheduled: 5 } as const;
/** An answer time above an hour is not a time anyone spent on one card (answer.ts holds the same). */
const MAX_DURATION_MS = 3_600_000;

export type ProgressInput = {
  /** The instant of the import (ISO); its family day is read in `zone`. */
  at: string;
  zone?: string;
  /** The username of the parent who runs it. */
  by: string;
  /** The username whose progress the file holds. */
  person: string;
  codeCommit: string;
  /** sha256 of the snapshot `bun run snapshot` verified today. */
  snapshotSha256: string;
  fileBytes: Uint8Array;
  /** The switch's note-to-verse table (`data/remembrall/family-verses-map.json`). */
  map: VerseMap;
  /** The progress table (`data/remembrall/family-verses-progress-map.json`). */
  progressMap: VerseMap;
  mediaDir: string;
  mode: { kind: 'live'; rehearsal: RehearsalRecord | null } | { kind: 'rehearsal' };
  /** Test seam (ISC-138): throw after this step (1 to 5), inside the transaction. */
  failAfterStep?: number;
};

export type ProgressCounts = {
  person: string;
  deck_file_sha256: string;
  snapshot_sha256: string;
  code_commit: string;
  cards_in_file: number;
  /** Cards of the switched deck file the export also holds. */
  matched_cards: number;
  /** Schedule rows written from the file (review cards). */
  schedules: number;
  /** Cards new in the file: no row for her. */
  new_cards: number;
  /** Cards she answered in the Burrow after the switch: kept as the Burrow has them. */
  kept_burrow: string[];
  suspended: number;
  leeches: number;
  /** Review cards whose due day is not the last review's day plus the interval, give or take a day. */
  due_off_by_more_than_a_day: number;
  answers: number;
  history_lines: number;
  /** Lines no button made, by Anki's kind: not answers. */
  not_answers: Record<string, number>;
  first_answer_day: string | null;
  last_answer_day: string | null;
  verses_made_live: string[];
  verses_added: string[];
  notes_added: number;
  cards_added: number;
  media: number;
  undo_steps_cleared: number;
};

export type ProgressResult = { counts: ProgressCounts; day: string };

export class ProgressRefused extends Error {
  constructor(
    readonly code:
      | 'not_switched'
      | 'already_imported'
      | 'no_rehearsal'
      | 'rehearsal_failed'
      | 'rehearsal_other_snapshot'
      | 'rehearsal_not_today'
      | 'rehearsal_other_code'
      | 'by'
      | 'person'
      | 'deck'
      | 'deck_file'
      | 'table'
      | 'missing_cards'
      | 'extra_cards'
      | 'card_state'
      | 'history'
      | 'verse_live',
    message: string,
  ) {
    super(message);
  }
}

/** A forced failure from `failAfterStep` (test seam). */
export class ForcedProgressFailure extends Error {}

/** The marker, or null before the import ran. */
export function progressMarker(db: DB): { id: number; user_id: string; at: string; detail: ProgressCounts } | null {
  const row = db
    .query<{ id: number; user_id: string; at: string; detail: string }, [string]>(
      'SELECT id, user_id, at, detail FROM scriptorium_actions WHERE kind = ? ORDER BY id LIMIT 1',
    )
    .get(IMPORT_ACTION);
  return row ? { ...row, detail: JSON.parse(row.detail) as ProgressCounts } : null;
}

function checkRehearsal(input: ProgressInput, day: string): void {
  if (input.mode.kind !== 'live') return;
  const r = input.mode.rehearsal;
  if (!r) {
    throw new ProgressRefused('no_rehearsal', `no rehearsal record for snapshot ${input.snapshotSha256}: run \`bun tools/remembrall-import-progress.ts rehearse\` on today's verified snapshot first`);
  }
  if (r.snapshot_sha256 !== input.snapshotSha256) {
    throw new ProgressRefused('rehearsal_other_snapshot', `the rehearsal record is for snapshot ${r.snapshot_sha256}, not ${input.snapshotSha256}`);
  }
  if (r.passed !== true || !Array.isArray(r.checks) || r.checks.length === 0 || r.checks.some((c) => c.passed !== true)) {
    const failed = (r.checks ?? []).filter((c) => c.passed !== true).map((c) => c.name);
    throw new ProgressRefused('rehearsal_failed', `the rehearsal of snapshot ${input.snapshotSha256} did not pass${failed.length ? `: ${failed.join(', ')}` : ''}`);
  }
  if (r.day !== day) throw new ProgressRefused('rehearsal_not_today', `the rehearsal ran on ${r.day}; the import runs on ${day}, on a snapshot verified and rehearsed today`);
  if (r.code_commit !== input.codeCommit) throw new ProgressRefused('rehearsal_other_code', `the rehearsal ran on code ${r.code_commit}, not ${input.codeCommit}`);
}

/** The Burrow card a deck-file card is: the same function of its Anki note the switch used. */
function burrowCardId(nid: string, ord: number): string {
  return studyCardId(importedNoteId(`${deckFileKey('family-verses')}:${nid}`), ord);
}

type AnswerRowPlan = {
  line: ProgressReview;
  cardId: string;
  rating: Rating;
  typeBefore: CardType;
  typeAfter: CardType;
  intervalBefore: number;
  intervalAfter: number;
  memory: Memory;
  dueAfter: string;
  day: string;
};

/**
 * One card's review lines as answers, oldest first. A line no button made is skipped; a reset line
 * (manual, interval 0) starts the card over: its next answer is a new card's, and the replayed
 * memory starts again from nothing, as Anki's own does after Reset.
 */
function answersOf(cardId: string, lines: readonly ProgressReview[], weights: readonly number[], retention: number, zone: string): AnswerRowPlan[] {
  const out: AnswerRowPlan[] = [];
  let memory: Memory | null = null;
  let answered = false;
  let lastDay: string | null = null;
  for (const line of lines) {
    if (line.button === 0) {
      if (line.kind === KIND.manual && line.intervalAfter === 0) {
        memory = null;
        answered = false;
        lastDay = null;
      }
      continue;
    }
    const rating = line.button as Rating;
    const day = dayOf(line.at, zone);
    let typeBefore: CardType;
    if (line.kind === KIND.review) typeBefore = 2;
    else if (line.kind === KIND.relearning) typeBefore = 3;
    else if (line.kind === KIND.filtered && line.intervalBefore > 0) typeBefore = 2;
    else typeBefore = answered ? 1 : 0;
    const typeAfter: CardType = line.intervalAfter > 0 ? 2 : typeBefore === 2 || typeBefore === 3 ? 3 : 1;
    const days = lastDay === null ? 0 : Math.max(0, daySpan(lastDay, day) - 1);
    memory = storedMemory(nextMemory(memory, days, rating, weights, retention));
    out.push({
      line,
      cardId,
      rating,
      typeBefore,
      typeAfter,
      intervalBefore: Math.max(0, line.intervalBefore),
      intervalAfter: Math.max(0, line.intervalAfter),
      memory,
      dueAfter: line.intervalAfter > 0 ? shiftDay(day, line.intervalAfter) : new Date(line.at - line.intervalAfter * 1000).toISOString(),
      day,
    });
    answered = true;
    lastDay = day;
  }
  return out;
}

export function importProgress(db: DB, input: ProgressInput): ProgressResult {
  const zone = input.zone ?? tz();
  const atMs = Date.parse(input.at);
  if (!Number.isFinite(atMs)) throw new Error(`the import instant ${input.at} is not a time`);
  const day = dayOf(atMs, zone);

  // ── before the transaction: refusals that change nothing ──
  if (!studySwitched(db)) throw new ProgressRefused('not_switched', 'the Remembrall is not switched yet: the progress import runs after the switch');
  const marker = progressMarker(db);
  if (marker) throw new ProgressRefused('already_imported', `the progress import already ran at ${marker.at}: it runs once, and this run changed nothing`);
  checkRehearsal(input, day);
  const switchedAt = switchRecord(db)!.switched_at;
  // guests: export/restore/migration: the one import step checks who runs it is a parent; no name leaves it
  const by = db
    .query<{ id: string; role: string }, [string]>('SELECT id, role FROM users WHERE username = ? AND disabled_at IS NULL')
    .get(input.by);
  if (!by || by.role !== 'admin') throw new ProgressRefused('by', `the import is run by a parent; ${input.by} is not one`);
  // guests: export/restore/migration: the one import step resolves whose progress it is; no name leaves it
  const person = db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ? AND disabled_at IS NULL').get(input.person);
  if (!person) throw new ProgressRefused('person', `the Burrow has nobody called ${input.person}`);
  const family = getDeckBySlug(db, 'family-verses');
  if (!family || family.kind !== 'verses') throw new ProgressRefused('deck', 'the Burrow has no Family Verses deck');
  if (!db.query('SELECT 1 FROM scriptorium_deck_members WHERE deck_id = ? AND user_id = ?').get(family.id, person.id)) {
    throw new ProgressRefused('person', `${input.person} does not study Family Verses`);
  }

  let pf: ProgressFile;
  try {
    pf = readProgressFile(input.progressMap, input.fileBytes);
  } catch (e) {
    if (e instanceof DeckFileError) throw new ProgressRefused('deck_file', e.message);
    throw e;
  }
  const pin = input.progressMap.deck_files[PROGRESS_FILE]!;
  if (pf.file.notes.length !== pin.notes || pf.file.cards.length !== pin.cards) {
    throw new ProgressRefused('deck_file', `${pin.file} holds ${pf.file.notes.length} notes and ${pf.file.cards.length} cards; the progress table pins ${pin.notes} and ${pin.cards}`);
  }

  // The two tables together: one entry per reference, every note of the file in exactly one.
  const switchNotes = new Map(input.map.notes.map((n) => [n.nid, n]));
  const added = input.progressMap.notes;
  const twice = added.filter((n) => switchNotes.has(n.nid)).map((n) => n.nid);
  if (twice.length) throw new ProgressRefused('table', `the progress table maps note ${twice.join(', ')}, which the switch's table already maps`);
  const union: VerseMap = { deck_files: {}, verses: [...input.map.verses, ...input.progressMap.verses], notes: [...input.map.notes, ...added] };
  const problems = mapProblems(union);
  if (problems.length) throw new ProgressRefused('table', `the two note-to-verse tables together are not sound: ${problems.join('; ')}`);
  const addedIds = new Set(added.map((n) => n.nid));
  const unmapped = pf.file.notes.filter((n) => !switchNotes.has(n.id) && !addedIds.has(n.id)).map((n) => n.id);
  if (unmapped.length) throw new ProgressRefused('table', `neither table maps note ${unmapped.join(', ')}`);

  // The file holds every card of the switched deck file, and no card of those notes the Burrow lacks.
  const inFile = fileCardKeys(pf.file);
  const fileCardsOf = new Map<string, number[]>();
  for (const c of pf.file.cards) fileCardsOf.set(c.nid, [...(fileCardsOf.get(c.nid) ?? []), c.ord]);
  const origin = `${deckFileKey('family-verses')}:`;
  const burrowCards = db
    .query<{ id: string; ord: number; origin: string }, [string, string]>(
      `SELECT c.id, c.ord, n.origin FROM scriptorium_cards c JOIN scriptorium_notes n ON n.id = c.note_id
        WHERE n.deck_id = ?1 AND substr(n.origin, 1, length(?2)) = ?2`,
    )
    .all(family.id, origin);
  const switchPin = input.map.deck_files['family-verses'];
  const missing: string[] = [];
  for (const n of input.map.notes) if ((fileCardsOf.get(n.nid)?.length ?? 0) < n.cards) missing.push(`note ${n.nid} (${n.cards} cards, the file holds ${fileCardsOf.get(n.nid)?.length ?? 0})`);
  for (const c of burrowCards) if (!inFile.has(`${c.origin.slice(origin.length)}:${c.ord}`)) missing.push(`card ${c.origin.slice(origin.length)}:${c.ord}`);
  if (!switchPin || burrowCards.length !== switchPin.cards) missing.push(`the Burrow holds ${burrowCards.length} cards of the switched deck file, its table pins ${switchPin?.cards ?? 'none'}`);
  if (missing.length) throw new ProgressRefused('missing_cards', `the file does not hold every card of the switched deck file: ${missing.slice(0, 10).join('; ')}`);
  const burrowIds = new Set(burrowCards.map((c) => c.id));
  const extra = pf.file.cards.filter((c) => switchNotes.has(c.nid) && !burrowIds.has(burrowCardId(c.nid, c.ord))).map((c) => `${c.nid}:${c.ord}`);
  if (extra.length) throw new ProgressRefused('extra_cards', `the file holds cards on the switched notes the Burrow lacks: ${extra.join(', ')}`);

  // Every card in a state this importer brings in; every line on a card of the file, before the switch.
  const scheduled = new Set(pf.schedules.map((c) => c.id));
  const linesOf = new Map<string, ProgressReview[]>();
  for (const line of pf.history) {
    if (!scheduled.has(line.cardId)) {
      throw new ProgressRefused('history', `review ${line.id} is on card ${line.cardId}, which the file does not hold`);
    }
    if (line.at >= Date.parse(switchedAt)) {
      throw new ProgressRefused('history', `review ${line.id} was made at ${new Date(line.at).toISOString()}, at or after the switch (${switchedAt}): the Burrow cannot take Anki answers given after it`);
    }
    linesOf.set(line.cardId, [...(linesOf.get(line.cardId) ?? []), line]);
  }
  const unsupported: string[] = [];
  for (const c of pf.schedules) {
    if (c.inFilteredDeck) unsupported.push(`card ${c.id} is in a filtered deck`);
    else if (c.ankiType === 2) {
      if (!c.memory) unsupported.push(`review card ${c.id} carries no memory state`);
      else if (c.intervalDays < 1) unsupported.push(`review card ${c.id} has interval ${c.intervalDays}`);
      else if (!(linesOf.get(c.id) ?? []).some((l) => l.button > 0)) unsupported.push(`review card ${c.id} has no review in the log`);
      else if (![2, -1, -2, -3].includes(c.queue)) unsupported.push(`review card ${c.id} is in queue ${c.queue}`);
    } else if (c.ankiType !== 0) unsupported.push(`card ${c.id} is in a learning step (type ${c.ankiType})`);
  }
  if (unsupported.length) throw new ProgressRefused('card_state', `${unsupported.length} cards are in a state this import does not bring in: ${unsupported.slice(0, 10).join('; ')}`);

  // A verse the export adds must still be waiting, or absent.
  const live = input.progressMap.verses.filter((v) => verseByReference(db, family.id, v.reference)?.status === 'live').map((v) => v.reference);
  if (live.length) throw new ProgressRefused('verse_live', `already live in the Burrow (a parent saved it after the switch): ${live.join(', ')}`);

  const media: DeckMedia = writeDeckMedia(pf.file, input.mediaDir);
  const step = (n: number) => {
    if (input.failAfterStep === n) throw new ForcedProgressFailure(`forced failure after step ${n}`);
  };
  const options = getDeckOptions(db, family.id);
  const weights = options?.weights ?? DECK_OPTIONS_DEFAULTS.weights;
  const retention = options?.desiredRetention ?? DECK_OPTIONS_DEFAULTS.desiredRetention;
  const leechAt = options?.leechThreshold ?? DECK_OPTIONS_DEFAULTS.leechThreshold;
  const tags = new Map(pf.file.notes.map((n) => [n.id, n.tags.map((t) => t.toLowerCase())]));
  const startDay = dayOf(pf.collectionStart * 1000, zone);

  const run = db.transaction((): ProgressResult => {
    // 1. The progress table's verses: waiting ones go live, the rest are new entries.
    const verseIds = new Map<string, string>();
    const madeLive: string[] = [];
    const addedVerses: string[] = [];
    let position = Math.max(-1, ...listVerses(db, family.id).map((v) => v.position)) + 1;
    for (const v of input.progressMap.verses) {
      const existing = verseByReference(db, family.id, v.reference);
      if (existing) {
        setVerseStatus(db, existing.id, 'live');
        verseIds.set(referenceKey(v.reference), existing.id);
        madeLive.push(existing.reference);
      } else {
        const row = insertVerse(db, {
          deckId: family.id,
          reference: v.reference,
          text: v.text,
          position,
          status: 'live',
          source: deckFileKey('family-verses'),
          createdBy: null,
          at: input.at,
        });
        position += 1;
        verseIds.set(referenceKey(v.reference), row.id);
        addedVerses.push(v.reference);
      }
    }
    step(1);

    // 2. Their notes and cards.
    const notes = importAddedNotes(db, { file: pf.file, notes: added, deckId: family.id, verseIds, media, at: input.at });
    step(2);

    // 3. Her schedule, Anki's, except on the cards she answered here.
    const answeredHere = new Set(
      db
        .query<{ card_id: string }, [string, string]>(
          'SELECT DISTINCT card_id FROM scriptorium_answers WHERE user_id = ? AND answered_at >= ? AND undone_at IS NULL',
        )
        .all(person.id, switchedAt)
        .map((r) => r.card_id),
    );
    const kept: string[] = [];
    let schedules = 0;
    let fresh = 0;
    let suspended = 0;
    let leeches = 0;
    let dueOff = 0;
    for (const c of pf.schedules) {
      const cardId = burrowCardId(c.nid, c.ord);
      if (answeredHere.has(cardId)) {
        kept.push(cardId);
        continue;
      }
      if (c.ankiType === 0) {
        // Never studied: new for him. A new card he suspended in Anki stays suspended, the way the
        // Burrow's own Suspend Card keeps a new card (a type-0 row with suspended set).
        if (c.queue === -1) {
          putCardState(db, cardId, person.id, {
            type: 0, due_at: null, due_day: null, interval_days: 0, stability: null, difficulty: null, step: 0,
            reps: 0, lapses: 0, last_review_at: null, last_review_day: null, suspended: 1, buried_on: null, buried_kind: null, leech: 0,
          });
          suspended += 1;
        } else deleteCardState(db, cardId, person.id);
        fresh += 1;
        continue;
      }
      const lines = (linesOf.get(c.id) ?? []).filter((l) => l.button > 0);
      const last = lines[lines.length - 1]!;
      const lastDay = dayOf(last.at, zone);
      const dueDay = shiftDay(startDay, c.due);
      if (Math.abs(daySpan(shiftDay(lastDay, c.intervalDays), dueDay) - 1) > 1) dueOff += 1;
      const leech = (tags.get(c.nid) ?? []).includes('leech') && c.lapseCount >= leechAt ? 1 : 0;
      const state: CardState = {
        type: 2,
        due_at: null,
        due_day: dueDay,
        interval_days: c.intervalDays,
        stability: c.memory!.stability,
        difficulty: c.memory!.difficulty,
        step: 0,
        reps: c.repCount,
        lapses: c.lapseCount,
        last_review_at: new Date(last.at).toISOString(),
        last_review_day: lastDay,
        suspended: c.queue === -1 ? 1 : 0,
        buried_on: null,
        buried_kind: null,
        leech,
      };
      putCardState(db, cardId, person.id, state);
      schedules += 1;
      suspended += state.suspended;
      leeches += leech;
    }
    // Anki clears its undo queue on an import; her steps would otherwise restore a pre-import row.
    const undone = db.query('DELETE FROM scriptorium_undo WHERE user_id = ?').run(person.id).changes;
    step(3);

    // 4. Her review lines as imported answers, oldest first.
    const plans: AnswerRowPlan[] = [];
    const notAnswers: Record<string, number> = {};
    const kindName = Object.fromEntries(Object.entries(KIND).map(([k, v]) => [v, k]));
    for (const c of pf.schedules) {
      const lines = linesOf.get(c.id) ?? [];
      for (const l of lines) if (l.button === 0) notAnswers[kindName[l.kind]!] = (notAnswers[kindName[l.kind]!] ?? 0) + 1;
      plans.push(...answersOf(burrowCardId(c.nid, c.ord), lines, weights, retention, zone));
    }
    plans.sort((a, b) => a.line.at - b.line.at || Number(a.line.id) - Number(b.line.id));
    for (const p of plans) {
      const { inserted } = insertAnswer(db, {
        answerId: `${IMPORTED_ACTOR}:${p.line.id}`,
        cardId: p.cardId,
        userId: person.id,
        byUser: person.id,
        byActor: IMPORTED_ACTOR,
        rating: p.rating,
        typeBefore: p.typeBefore,
        typeAfter: p.typeAfter,
        intervalBefore: p.intervalBefore,
        intervalAfter: p.intervalAfter,
        stabilityAfter: p.memory.stability,
        difficultyAfter: p.memory.difficulty,
        dueAfter: p.dueAfter,
        answeredAt: new Date(p.line.at).toISOString(),
        day: p.day,
        durationMs: Math.min(p.line.durationMs, MAX_DURATION_MS),
        paramsId: null,
      });
      if (!inserted) throw new Error(`review ${p.line.id} is already an answer in the Burrow`);
    }
    step(4);

    // 5. The marker, with the counts.
    const counts: ProgressCounts = {
      person: input.person,
      deck_file_sha256: pin.sha256,
      snapshot_sha256: input.snapshotSha256,
      code_commit: input.codeCommit,
      cards_in_file: pf.schedules.length,
      matched_cards: burrowCards.length,
      schedules,
      new_cards: fresh,
      kept_burrow: kept.sort(),
      suspended,
      leeches,
      due_off_by_more_than_a_day: dueOff,
      answers: plans.length,
      history_lines: pf.history.length,
      not_answers: notAnswers,
      first_answer_day: plans[0]?.day ?? null,
      last_answer_day: plans.at(-1)?.day ?? null,
      verses_made_live: madeLive,
      verses_added: addedVerses,
      notes_added: notes.notes,
      cards_added: notes.cards,
      media: notes.media,
      undo_steps_cleared: undone,
    };
    insertAction(db, {
      userId: person.id,
      cardId: null,
      deckId: family.id,
      kind: IMPORT_ACTION,
      byUser: by.id,
      byActor: IMPORTED_ACTOR,
      day,
      at: input.at,
      detail: counts,
    });
    step(5);
    return { counts, day };
  });
  return run.immediate();
}
