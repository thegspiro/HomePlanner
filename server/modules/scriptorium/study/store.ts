import type { SQLQueryBindings } from 'bun:sqlite';
import type { DB } from '../../../db.ts';
import { did, rid } from '../../../lib/ids.ts';
import { deckIdentity } from '../deck-identity.ts';

/**
 * Typed reads and writes for the Remembrall's second card store (migration
 * 014). Storage only: no scheduling, no permission checks, no
 * clock. Callers decide who may do what and pass the instants and family days
 * in; every function here does exactly the statement its name says.
 *
 * Rows come back in their column names (snake_case); inputs are camelCase.
 * Deck options are the one parsed shape (steps and weights as arrays, burying
 * as booleans), because nobody should read a JSON string to know a step.
 */

// ── vocabulary ───────────────────────────────────────────────────────────────

export type DeckKind = 'verses' | 'plain';
export type NoteKind = 'basic' | 'basic_reversed' | 'cloze';
export type PileKind = 'words' | 'phrases' | 'whole' | 'reversed' | 'meaning';
export type VerseStatus = 'live' | 'waiting';
/** Anki's card types: 0 new, 1 learning, 2 review, 3 relearning. */
export type CardType = 0 | 1 | 2 | 3;
/** 1 Again, 2 Hard, 3 Good, 4 Easy. */
export type Rating = 1 | 2 | 3 | 4;
export type ActionKind =
  | 'bury'
  | 'suspend'
  | 'unsuspend'
  | 'forget'
  | 'set_due'
  | 'deck_start'
  | 'deck_stop'
  | 'options'
  | 'limit'
  | 'order'
  /** A parent approved a meaning draft; `by_actor` names the mouth (ISC-66). */
  | 'approve'
  /** A person's Anki progress was brought in, once (progress.ts, run ISA F12); the detail holds the counts. */
  | 'import_progress';
export type FinishedKind = 'finished' | 'nothing_due';
export type DraftStatus = 'draft' | 'approved' | 'deleted';

/** Inside a verse, cards come in this order (Alex, 2026-11-14 14:00). */
export const PILE_PLACE: Record<PileKind, number> = { words: 0, phrases: 1, whole: 2, reversed: 3, meaning: 4 };

// ── identities ───────────────────────────────────────────────────────────────

/**
 * A study deck's slug and id. The slug is the old deck's slug for the same
 * name; the id is salted with `study`, so it never equals an old deck id
 * (an old id hashes a slug, which never contains a space).
 */
export function studyDeckIdentity(name: string): { slug: string; id: string } {
  const { slug } = deckIdentity(name);
  return { slug, id: did('deck', 'study', slug) };
}

/** A card's id is its note and ord, so a cloze that comes back finds its card. */
export function studyCardId(noteId: string, ord: number): string {
  return did('card2', noteId, String(ord));
}

/** The reference a deck holds once: Psalms and Psalm, and every dash, agree. */
export function referenceKey(reference: string): string {
  return reference
    .normalize('NFC')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^Psalms\b/i, 'Psalm');
}

// ── decks ────────────────────────────────────────────────────────────────────

export type DeckRow = {
  id: string;
  slug: string;
  name: string;
  kind: DeckKind;
  sort: number;
  created_by: string | null;
  created_at: string;
};

export function insertDeck(
  db: DB,
  input: { name: string; kind: DeckKind; sort: number; createdBy: string | null; at: string },
): DeckRow {
  const { slug, id } = studyDeckIdentity(input.name);
  db.query(
    `INSERT INTO scriptorium_decks (id, slug, name, kind, sort, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, slug, input.name, input.kind, input.sort, input.createdBy, input.at);
  return getDeck(db, id)!;
}

export function getDeck(db: DB, id: string): DeckRow | null {
  return db.query<DeckRow, [string]>('SELECT * FROM scriptorium_decks WHERE id = ?').get(id) ?? null;
}

export function getDeckBySlug(db: DB, slug: string): DeckRow | null {
  return db.query<DeckRow, [string]>('SELECT * FROM scriptorium_decks WHERE slug = ?').get(slug) ?? null;
}

export function listDecks(db: DB): DeckRow[] {
  return db.query<DeckRow, []>('SELECT * FROM scriptorium_decks ORDER BY sort, name, id').all();
}

// ── deck options ─────────────────────────────────────────────────────────────

/** The option columns in table order, after `deck_id`. */
export const DECK_OPTIONS_COLUMNS = [
  'preset_name',
  'new_per_day',
  'reviews_per_day',
  'learning_steps',
  'relearning_steps',
  'leech_threshold',
  'leech_action',
  'desired_retention',
  'bury_new',
  'bury_reviews',
  'bury_interday',
  'max_interval_days',
  'weights',
  'updated_by',
  'updated_at',
] as const;

export type DeckOptions = {
  presetName: string;
  newPerDay: number;
  reviewsPerDay: number;
  /** Minutes. */
  learningSteps: number[];
  /** Minutes. */
  relearningSteps: number[];
  leechThreshold: number;
  leechAction: 'tag' | 'suspend';
  desiredRetention: number;
  buryNew: boolean;
  buryReviews: boolean;
  buryInterday: boolean;
  maxIntervalDays: number;
  weights: number[] | null;
  updatedBy: string | null;
  updatedAt: string;
};

type DeckOptionsRow = {
  deck_id: string;
  preset_name: string;
  new_per_day: number;
  reviews_per_day: number;
  learning_steps: string;
  relearning_steps: string;
  leech_threshold: number;
  leech_action: 'tag' | 'suspend';
  desired_retention: number;
  bury_new: number;
  bury_reviews: number;
  bury_interday: number;
  max_interval_days: number;
  weights: string | null;
  updated_by: string | null;
  updated_at: string;
};

/** Writes the deck's whole options row, replacing any earlier one. */
export function setDeckOptions(db: DB, deckId: string, o: DeckOptions): void {
  const values: SQLQueryBindings[] = [
    deckId,
    o.presetName,
    o.newPerDay,
    o.reviewsPerDay,
    JSON.stringify(o.learningSteps),
    JSON.stringify(o.relearningSteps),
    o.leechThreshold,
    o.leechAction,
    o.desiredRetention,
    o.buryNew ? 1 : 0,
    o.buryReviews ? 1 : 0,
    o.buryInterday ? 1 : 0,
    o.maxIntervalDays,
    o.weights === null ? null : JSON.stringify(o.weights),
    o.updatedBy,
    o.updatedAt,
  ];
  db.query(
    `INSERT INTO scriptorium_deck_options (deck_id, ${DECK_OPTIONS_COLUMNS.join(', ')})
     VALUES (${values.map(() => '?').join(', ')})
     ON CONFLICT(deck_id) DO UPDATE SET ${DECK_OPTIONS_COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}`,
  ).run(...values);
}

export function getDeckOptions(db: DB, deckId: string): DeckOptions | null {
  const row = db
    .query<DeckOptionsRow, [string]>('SELECT * FROM scriptorium_deck_options WHERE deck_id = ?')
    .get(deckId);
  if (!row) return null;
  return {
    presetName: row.preset_name,
    newPerDay: row.new_per_day,
    reviewsPerDay: row.reviews_per_day,
    learningSteps: JSON.parse(row.learning_steps) as number[],
    relearningSteps: JSON.parse(row.relearning_steps) as number[],
    leechThreshold: row.leech_threshold,
    leechAction: row.leech_action,
    desiredRetention: row.desired_retention,
    buryNew: row.bury_new === 1,
    buryReviews: row.bury_reviews === 1,
    buryInterday: row.bury_interday === 1,
    maxIntervalDays: row.max_interval_days,
    weights: row.weights === null ? null : (JSON.parse(row.weights) as number[]),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

/** The options row exactly as stored: each column's storage class and value. */
export function deckOptionsRaw(db: DB, deckId: string): RawRow | null {
  return rawRow(db, 'scriptorium_deck_options', ['deck_id', ...DECK_OPTIONS_COLUMNS], 'deck_id = ?', [deckId]);
}

// ── members and per-person numbers ───────────────────────────────────────────

export type DeckMemberRow = { deck_id: string; user_id: string; added_by: string | null; added_at: string };

export function addDeckMember(db: DB, deckId: string, userId: string, addedBy: string | null, at: string): void {
  db.query(
    `INSERT INTO scriptorium_deck_members (deck_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(deck_id, user_id) DO NOTHING`,
  ).run(deckId, userId, addedBy, at);
}

export function removeDeckMember(db: DB, deckId: string, userId: string): void {
  db.query('DELETE FROM scriptorium_deck_members WHERE deck_id = ? AND user_id = ?').run(deckId, userId);
}

export function deckMembers(db: DB, deckId: string): DeckMemberRow[] {
  return db
    .query<DeckMemberRow, [string]>('SELECT * FROM scriptorium_deck_members WHERE deck_id = ? ORDER BY user_id')
    .all(deckId);
}

/** The decks a person studies, in deck-list order. */
export function decksFor(db: DB, userId: string): DeckRow[] {
  return db
    .query<DeckRow, [string]>(
      `SELECT d.* FROM scriptorium_decks d JOIN scriptorium_deck_members m ON m.deck_id = d.id
        WHERE m.user_id = ? ORDER BY d.sort, d.name, d.id`,
    )
    .all(userId);
}

export type PersonLimitRow = {
  deck_id: string;
  user_id: string;
  new_per_day: number;
  set_by: string | null;
  set_at: string;
};

export function setPersonLimit(
  db: DB,
  input: { deckId: string; userId: string; newPerDay: number; setBy: string | null; at: string },
): void {
  db.query(
    `INSERT INTO scriptorium_person_limits (deck_id, user_id, new_per_day, set_by, set_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(deck_id, user_id) DO UPDATE SET new_per_day = excluded.new_per_day, set_by = excluded.set_by, set_at = excluded.set_at`,
  ).run(input.deckId, input.userId, input.newPerDay, input.setBy, input.at);
}

export function clearPersonLimit(db: DB, deckId: string, userId: string): void {
  db.query('DELETE FROM scriptorium_person_limits WHERE deck_id = ? AND user_id = ?').run(deckId, userId);
}

export function getPersonLimit(db: DB, deckId: string, userId: string): PersonLimitRow | null {
  return (
    db
      .query<PersonLimitRow, [string, string]>(
        'SELECT * FROM scriptorium_person_limits WHERE deck_id = ? AND user_id = ?',
      )
      .get(deckId, userId) ?? null
  );
}

// ── verses ───────────────────────────────────────────────────────────────────

export type VerseRow = {
  id: string;
  deck_id: string;
  reference: string;
  reference_key: string;
  text: string;
  position: number;
  status: VerseStatus;
  source: string | null;
  created_by: string | null;
  created_at: string;
};

/** The id defaults to the deck and the reference key, so the same verse is the same row. */
export function insertVerse(
  db: DB,
  input: {
    id?: string;
    deckId: string;
    reference: string;
    text: string;
    position: number;
    status: VerseStatus;
    source: string | null;
    createdBy: string | null;
    at: string;
  },
): VerseRow {
  const key = referenceKey(input.reference);
  const id = input.id ?? did('sverse', input.deckId, key);
  db.query(
    `INSERT INTO scriptorium_verses (id, deck_id, reference, reference_key, text, position, status, source, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.deckId, input.reference, key, input.text, input.position, input.status, input.source, input.createdBy, input.at);
  return getVerse(db, id)!;
}

export function getVerse(db: DB, id: string): VerseRow | null {
  return db.query<VerseRow, [string]>('SELECT * FROM scriptorium_verses WHERE id = ?').get(id) ?? null;
}

export function verseByReference(db: DB, deckId: string, reference: string): VerseRow | null {
  return (
    db
      .query<VerseRow, [string, string]>('SELECT * FROM scriptorium_verses WHERE deck_id = ? AND reference_key = ?')
      .get(deckId, referenceKey(reference)) ?? null
  );
}

/** A deck's verses in verse order. */
export function listVerses(db: DB, deckId: string): VerseRow[] {
  return db
    .query<VerseRow, [string]>('SELECT * FROM scriptorium_verses WHERE deck_id = ? ORDER BY position, id')
    .all(deckId);
}

export function setVersePosition(db: DB, verseId: string, position: number): void {
  db.query('UPDATE scriptorium_verses SET position = ? WHERE id = ?').run(position, verseId);
}

export function setVerseStatus(db: DB, verseId: string, status: VerseStatus): void {
  db.query('UPDATE scriptorium_verses SET status = ? WHERE id = ?').run(status, verseId);
}

/** A verse's reference and text as written; its key, position and status stay. */
export function setVerseText(db: DB, verseId: string, reference: string, text: string): void {
  db.query('UPDATE scriptorium_verses SET reference = ?, text = ? WHERE id = ?').run(reference, text, verseId);
}

// ── notes, their media, cards ────────────────────────────────────────────────

export type NoteRow = {
  id: string;
  deck_id: string;
  verse_id: string | null;
  kind: NoteKind;
  fields: unknown;
  pile_kind: PileKind | null;
  place: number;
  origin: string;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
};
type StoredNote = Omit<NoteRow, 'fields'> & { fields: string };

function parseNote(row: StoredNote): NoteRow {
  return { ...row, fields: JSON.parse(row.fields) as unknown };
}

export function insertNote(
  db: DB,
  input: {
    id?: string;
    deckId: string;
    verseId: string | null;
    kind: NoteKind;
    fields: unknown;
    pileKind: PileKind | null;
    place: number;
    origin: string;
    createdBy: string | null;
    at: string;
  },
): NoteRow {
  const id = input.id ?? rid('snote');
  db.query(
    `INSERT INTO scriptorium_notes
       (id, deck_id, verse_id, kind, fields, pile_kind, place, origin, created_by, created_at, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.deckId,
    input.verseId,
    input.kind,
    JSON.stringify(input.fields),
    input.pileKind,
    input.place,
    input.origin,
    input.createdBy,
    input.at,
    input.createdBy,
    input.at,
  );
  return getNote(db, id)!;
}

export function getNote(db: DB, id: string): NoteRow | null {
  const row = db.query<StoredNote, [string]>('SELECT * FROM scriptorium_notes WHERE id = ?').get(id);
  return row ? parseNote(row) : null;
}

/** A deck's notes in new-card order: verse position, then pile place. */
export function listNotes(db: DB, deckId: string): NoteRow[] {
  return db
    .query<StoredNote, [string]>(
      `SELECT n.* FROM scriptorium_notes n LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
        WHERE n.deck_id = ? ORDER BY v.position, n.place, n.id`,
    )
    .all(deckId)
    .map(parseNote);
}

export function notesOfVerse(db: DB, verseId: string): NoteRow[] {
  return db
    .query<StoredNote, [string]>('SELECT * FROM scriptorium_notes WHERE verse_id = ? ORDER BY place, id')
    .all(verseId)
    .map(parseNote);
}

export function updateNoteFields(db: DB, noteId: string, fields: unknown, by: string | null, at: string): void {
  db.query('UPDATE scriptorium_notes SET fields = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(fields),
    by,
    at,
    noteId,
  );
}

/** Replaces the note's media list with exactly these ids. */
export function setNoteMedia(db: DB, noteId: string, mediaIds: string[]): void {
  db.query('DELETE FROM scriptorium_note_media WHERE note_id = ?').run(noteId);
  const insert = db.query('INSERT OR IGNORE INTO scriptorium_note_media (note_id, media_id) VALUES (?, ?)');
  for (const mediaId of mediaIds) insert.run(noteId, mediaId);
}

export function noteMedia(db: DB, noteId: string): string[] {
  return db
    .query<{ media_id: string }, [string]>(
      'SELECT media_id FROM scriptorium_note_media WHERE note_id = ? ORDER BY media_id',
    )
    .all(noteId)
    .map((r) => r.media_id);
}

export type CardRow = { id: string; note_id: string; ord: number; empty: 0 | 1; created_at: string };

export function insertCard(db: DB, input: { noteId: string; ord: number; at: string }): CardRow {
  const id = studyCardId(input.noteId, input.ord);
  db.query('INSERT INTO scriptorium_cards (id, note_id, ord, empty, created_at) VALUES (?, ?, ?, 0, ?)').run(
    id,
    input.noteId,
    input.ord,
    input.at,
  );
  return getCard(db, id)!;
}

export function getCard(db: DB, id: string): CardRow | null {
  return db.query<CardRow, [string]>('SELECT * FROM scriptorium_cards WHERE id = ?').get(id) ?? null;
}

export function cardsOfNote(db: DB, noteId: string): CardRow[] {
  return db.query<CardRow, [string]>('SELECT * FROM scriptorium_cards WHERE note_id = ? ORDER BY ord').all(noteId);
}

/** A cloze number an edit removed is empty, not deleted: its schedules stay. */
export function setCardEmpty(db: DB, cardId: string, empty: boolean): void {
  db.query('UPDATE scriptorium_cards SET empty = ? WHERE id = ?').run(empty ? 1 : 0, cardId);
}

// ── per-person schedules ─────────────────────────────────────────────────────

/** The schedule columns in table order, after `card_id, user_id`. */
export const CARD_STATE_COLUMNS = [
  'type',
  'due_at',
  'due_day',
  'interval_days',
  'stability',
  'difficulty',
  'step',
  'reps',
  'lapses',
  'last_review_at',
  'last_review_day',
  'suspended',
  'buried_on',
  'buried_kind',
  'leech',
] as const;

export type CardState = {
  type: CardType;
  /** Learning and relearning: the instant it is due. */
  due_at: string | null;
  /** Review: the family day it is due. */
  due_day: string | null;
  interval_days: number;
  stability: number | null;
  difficulty: number | null;
  step: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  last_review_day: string | null;
  suspended: 0 | 1;
  buried_on: string | null;
  buried_kind: 'manual' | 'sibling' | null;
  leech: 0 | 1;
};

/** No row means the card is new for this person. */
export function getCardState(db: DB, cardId: string, userId: string): CardState | null {
  return (
    db
      .query<CardState, [string, string]>(
        `SELECT ${CARD_STATE_COLUMNS.join(', ')} FROM scriptorium_card_state WHERE card_id = ? AND user_id = ?`,
      )
      .get(cardId, userId) ?? null
  );
}

export function putCardState(db: DB, cardId: string, userId: string, s: CardState): void {
  const values: SQLQueryBindings[] = [cardId, userId, ...CARD_STATE_COLUMNS.map((c) => s[c])];
  db.query(
    `INSERT INTO scriptorium_card_state (card_id, user_id, ${CARD_STATE_COLUMNS.join(', ')})
     VALUES (${values.map(() => '?').join(', ')})
     ON CONFLICT(card_id, user_id) DO UPDATE SET ${CARD_STATE_COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}`,
  ).run(...values);
}

export function deleteCardState(db: DB, cardId: string, userId: string): void {
  db.query('DELETE FROM scriptorium_card_state WHERE card_id = ? AND user_id = ?').run(cardId, userId);
}

/** The schedule row exactly as stored: each column's storage class and value. */
export function cardStateRaw(db: DB, cardId: string, userId: string): RawRow | null {
  return rawRow(
    db,
    'scriptorium_card_state',
    ['card_id', 'user_id', ...CARD_STATE_COLUMNS],
    'card_id = ? AND user_id = ?',
    [cardId, userId],
  );
}

// ── answers: the permanent record ────────────────────────────────────────────

export type AnswerRow = {
  id: number;
  answer_id: string;
  card_id: string;
  user_id: string;
  by_user: string;
  by_actor: string;
  rating: Rating;
  type_before: CardType;
  type_after: CardType;
  interval_before: number;
  interval_after: number;
  stability_after: number;
  difficulty_after: number;
  due_after: string;
  answered_at: string;
  day: string;
  duration_ms: number | null;
  undone_at: string | null;
  params_id: string | null;
};

export type AnswerInput = {
  /** Made by the screen (ISC-125): the same id twice is one answer. */
  answerId: string;
  cardId: string;
  /** Whose card. */
  userId: string;
  /** Who pressed the button (ISC-110). */
  byUser: string;
  /** actorRef of the caller: user, keeper or agent token. */
  byActor: string;
  rating: Rating;
  typeBefore: CardType;
  typeAfter: CardType;
  intervalBefore: number;
  intervalAfter: number;
  stabilityAfter: number;
  difficultyAfter: number;
  dueAfter: string;
  answeredAt: string;
  day: string;
  durationMs: number | null;
  paramsId: string | null;
};

/**
 * Appends an answer. An answer id already recorded is not a second answer:
 * the stored row comes back with `inserted: false` and nothing is written.
 */
export function insertAnswer(db: DB, a: AnswerInput): { row: AnswerRow; inserted: boolean } {
  return db.transaction(() => {
    const existing = getAnswer(db, a.answerId);
    if (existing) return { row: existing, inserted: false };
    db.query(
      `INSERT INTO scriptorium_answers
         (answer_id, card_id, user_id, by_user, by_actor, rating, type_before, type_after, interval_before,
          interval_after, stability_after, difficulty_after, due_after, answered_at, day, duration_ms, params_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      a.answerId,
      a.cardId,
      a.userId,
      a.byUser,
      a.byActor,
      a.rating,
      a.typeBefore,
      a.typeAfter,
      a.intervalBefore,
      a.intervalAfter,
      a.stabilityAfter,
      a.difficultyAfter,
      a.dueAfter,
      a.answeredAt,
      a.day,
      a.durationMs,
      a.paramsId,
    );
    return { row: getAnswer(db, a.answerId)!, inserted: true };
  })();
}

export function getAnswer(db: DB, answerId: string): AnswerRow | null {
  return (
    db.query<AnswerRow, [string]>('SELECT * FROM scriptorium_answers WHERE answer_id = ?').get(answerId) ?? null
  );
}

export function getAnswerRow(db: DB, id: number): AnswerRow | null {
  return db.query<AnswerRow, [number]>('SELECT * FROM scriptorium_answers WHERE id = ?').get(id) ?? null;
}

/** A person's answers on one family day, oldest first. */
export function answersOn(db: DB, userId: string, day: string): AnswerRow[] {
  return db
    .query<AnswerRow, [string, string]>('SELECT * FROM scriptorium_answers WHERE user_id = ? AND day = ? ORDER BY id')
    .all(userId, day);
}

/** The one change an answer row ever takes. Refused by the guard if already set. */
export function markAnswerUndone(db: DB, id: number, at: string): void {
  db.query('UPDATE scriptorium_answers SET undone_at = ? WHERE id = ?').run(at, id);
}

// ── actions ──────────────────────────────────────────────────────────────────

export type ActionRow = {
  id: number;
  user_id: string;
  card_id: string | null;
  deck_id: string | null;
  kind: ActionKind;
  by_user: string;
  by_actor: string;
  day: string;
  at: string;
  detail: unknown;
  undone_at: string | null;
};
type StoredAction = Omit<ActionRow, 'detail'> & { detail: string | null };

function parseAction(row: StoredAction): ActionRow {
  return { ...row, detail: row.detail === null ? null : (JSON.parse(row.detail) as unknown) };
}

export function insertAction(
  db: DB,
  a: {
    userId: string;
    cardId: string | null;
    deckId: string | null;
    kind: ActionKind;
    byUser: string;
    byActor: string;
    day: string;
    at: string;
    detail: unknown;
  },
): ActionRow {
  const result = db
    .query(
      `INSERT INTO scriptorium_actions (user_id, card_id, deck_id, kind, by_user, by_actor, day, at, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      a.userId,
      a.cardId,
      a.deckId,
      a.kind,
      a.byUser,
      a.byActor,
      a.day,
      a.at,
      a.detail === undefined || a.detail === null ? null : JSON.stringify(a.detail),
    );
  return getAction(db, Number(result.lastInsertRowid))!;
}

export function getAction(db: DB, id: number): ActionRow | null {
  const row = db.query<StoredAction, [number]>('SELECT * FROM scriptorium_actions WHERE id = ?').get(id);
  return row ? parseAction(row) : null;
}

export function actionsOn(db: DB, userId: string, day: string): ActionRow[] {
  return db
    .query<StoredAction, [string, string]>('SELECT * FROM scriptorium_actions WHERE user_id = ? AND day = ? ORDER BY id')
    .all(userId, day)
    .map(parseAction);
}

export function markActionUndone(db: DB, id: number, at: string): void {
  db.query('UPDATE scriptorium_actions SET undone_at = ? WHERE id = ? AND undone_at IS NULL').run(at, id);
}

// ── the undo stack and its before-images ─────────────────────────────────────

export type UndoRow = {
  seq: number;
  user_id: string;
  day: string;
  kind: 'answer' | 'action';
  answer_row: number | null;
  action_row: number | null;
  at: string;
};

export function pushUndo(
  db: DB,
  u: { userId: string; day: string; kind: 'answer' | 'action'; answerRow: number | null; actionRow: number | null; at: string },
): number {
  const result = db
    .query('INSERT INTO scriptorium_undo (user_id, day, kind, answer_row, action_row, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(u.userId, u.day, u.kind, u.answerRow, u.actionRow, u.at);
  return Number(result.lastInsertRowid);
}

/** A person's undo steps for one day, newest first. */
export function undoSteps(db: DB, userId: string, day: string): UndoRow[] {
  return db
    .query<UndoRow, [string, string]>('SELECT * FROM scriptorium_undo WHERE user_id = ? AND day = ? ORDER BY seq DESC')
    .all(userId, day);
}

/** Removes one step and its before-images (they cascade). */
export function dropUndo(db: DB, seq: number): void {
  db.query('DELETE FROM scriptorium_undo WHERE seq = ?').run(seq);
}

/** The day turn-over: every step not of `today` goes, with its before-images. */
export function sweepUndo(db: DB, today: string): void {
  db.query('DELETE FROM scriptorium_undo WHERE day <> ?').run(today);
}

export type StateImage = { seq: number; card_id: string; user_id: string; present: 0 | 1 };

/**
 * Stores the schedule row as it stands now, as a copy made inside SQLite so
 * every column keeps its storage class and value exactly; or `present = 0`
 * when the person has no row for the card yet.
 */
export function saveStateImage(db: DB, seq: number, cardId: string, userId: string): void {
  const cols = CARD_STATE_COLUMNS.join(', ');
  db.transaction(() => {
    const copied = db
      .query(
        `INSERT INTO scriptorium_undo_state (seq, card_id, user_id, present, ${cols})
         SELECT ?, card_id, user_id, 1, ${cols} FROM scriptorium_card_state WHERE card_id = ? AND user_id = ?`,
      )
      .run(seq, cardId, userId);
    if (copied.changes === 0) {
      db.query('INSERT INTO scriptorium_undo_state (seq, card_id, user_id, present) VALUES (?, ?, ?, 0)').run(
        seq,
        cardId,
        userId,
      );
    }
  })();
}

export function readStateImages(db: DB, seq: number): StateImage[] {
  return db
    .query<StateImage, [number]>(
      'SELECT seq, card_id, user_id, present FROM scriptorium_undo_state WHERE seq = ? ORDER BY card_id, user_id',
    )
    .all(seq);
}

/** Puts the schedule row back column for column, or removes it if there was none. */
export function restoreStateImage(db: DB, image: StateImage): void {
  if (image.present === 0) {
    deleteCardState(db, image.card_id, image.user_id);
    return;
  }
  const cols = CARD_STATE_COLUMNS.join(', ');
  db.query(
    `INSERT INTO scriptorium_card_state (card_id, user_id, ${cols})
     SELECT card_id, user_id, ${cols} FROM scriptorium_undo_state WHERE seq = ? AND card_id = ? AND user_id = ?
     ON CONFLICT(card_id, user_id) DO UPDATE SET ${CARD_STATE_COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}`,
  ).run(image.seq, image.card_id, image.user_id);
}

export type OptionsImage = { seq: number; deck_id: string; present: 0 | 1 };

export function saveOptionsImage(db: DB, seq: number, deckId: string): void {
  const cols = DECK_OPTIONS_COLUMNS.join(', ');
  db.transaction(() => {
    const copied = db
      .query(
        `INSERT INTO scriptorium_undo_options (seq, deck_id, present, ${cols})
         SELECT ?, deck_id, 1, ${cols} FROM scriptorium_deck_options WHERE deck_id = ?`,
      )
      .run(seq, deckId);
    if (copied.changes === 0) {
      db.query('INSERT INTO scriptorium_undo_options (seq, deck_id, present) VALUES (?, ?, 0)').run(seq, deckId);
    }
  })();
}

export function readOptionsImage(db: DB, seq: number): OptionsImage | null {
  return (
    db
      .query<OptionsImage, [number]>('SELECT seq, deck_id, present FROM scriptorium_undo_options WHERE seq = ?')
      .get(seq) ?? null
  );
}

export function restoreOptionsImage(db: DB, image: OptionsImage): void {
  if (image.present === 0) {
    db.query('DELETE FROM scriptorium_deck_options WHERE deck_id = ?').run(image.deck_id);
    return;
  }
  const cols = DECK_OPTIONS_COLUMNS.join(', ');
  db.query(
    `INSERT INTO scriptorium_deck_options (deck_id, ${cols})
     SELECT deck_id, ${cols} FROM scriptorium_undo_options WHERE seq = ? AND deck_id = ?
     ON CONFLICT(deck_id) DO UPDATE SET ${DECK_OPTIONS_COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}`,
  ).run(image.seq, image.deck_id);
}

// ── finished days ────────────────────────────────────────────────────────────

export type FinishedDayRow = {
  user_id: string;
  day: string;
  kind: FinishedKind;
  answer_row: number | null;
  at: string;
};

/** Written once: a day already recorded keeps its first row (ISC-74). */
export function recordFinishedDay(
  db: DB,
  f: { userId: string; day: string; kind: FinishedKind; answerRow: number | null; at: string },
): { row: FinishedDayRow; inserted: boolean } {
  const result = db
    .query(
      `INSERT INTO scriptorium_finished_days (user_id, day, kind, answer_row, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, day) DO NOTHING`,
    )
    .run(f.userId, f.day, f.kind, f.answerRow, f.at);
  return { row: getFinishedDay(db, f.userId, f.day)!, inserted: result.changes === 1 };
}

export function getFinishedDay(db: DB, userId: string, day: string): FinishedDayRow | null {
  return (
    db
      .query<FinishedDayRow, [string, string]>('SELECT * FROM scriptorium_finished_days WHERE user_id = ? AND day = ?')
      .get(userId, day) ?? null
  );
}

// ── meaning drafts, pile saves, fitted weights ───────────────────────────────

export type MeaningDraftRow = {
  id: string;
  verse_id: string;
  question: string;
  answer: string;
  status: DraftStatus;
  origin: string;
  drafted_at: string;
  edited_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  note_id: string | null;
};

export function insertMeaningDraft(
  db: DB,
  d: { id?: string; verseId: string; question: string; answer: string; origin: string; at: string },
): MeaningDraftRow {
  const id = d.id ?? rid('mdraft');
  db.query(
    `INSERT INTO scriptorium_meaning_drafts (id, verse_id, question, answer, status, origin, drafted_at)
     VALUES (?, ?, ?, ?, 'draft', ?, ?)`,
  ).run(id, d.verseId, d.question, d.answer, d.origin, d.at);
  return getMeaningDraft(db, id)!;
}

export function getMeaningDraft(db: DB, id: string): MeaningDraftRow | null {
  return db.query<MeaningDraftRow, [string]>('SELECT * FROM scriptorium_meaning_drafts WHERE id = ?').get(id) ?? null;
}

export function meaningDrafts(db: DB, verseId: string): MeaningDraftRow[] {
  return db
    .query<MeaningDraftRow, [string]>(
      'SELECT * FROM scriptorium_meaning_drafts WHERE verse_id = ? ORDER BY drafted_at, id',
    )
    .all(verseId);
}

export type PileSaveRow = { id: number; verse_id: string; built: unknown; saved: unknown; by_user: string; at: string };

export function insertPileSave(
  db: DB,
  p: { verseId: string; built: unknown; saved: unknown; byUser: string; at: string },
): number {
  const result = db
    .query('INSERT INTO scriptorium_pile_saves (verse_id, built, saved, by_user, at) VALUES (?, ?, ?, ?, ?)')
    .run(p.verseId, JSON.stringify(p.built), JSON.stringify(p.saved), p.byUser, p.at);
  return Number(result.lastInsertRowid);
}

export function pileSaves(db: DB, verseId: string): PileSaveRow[] {
  return db
    .query<Omit<PileSaveRow, 'built' | 'saved'> & { built: string; saved: string }, [string]>(
      'SELECT * FROM scriptorium_pile_saves WHERE verse_id = ? ORDER BY id',
    )
    .all(verseId)
    .map((r) => ({ ...r, built: JSON.parse(r.built) as unknown, saved: JSON.parse(r.saved) as unknown }));
}

export type ParamsRow = {
  id: string;
  user_id: string;
  deck_id: string;
  weights: number[];
  first_answer_row: number;
  fitted_at: string;
};

export function insertParams(
  db: DB,
  p: { userId: string; deckId: string; weights: number[]; firstAnswerRow: number; at: string },
): string {
  const id = rid('sparams');
  db.query(
    'INSERT INTO scriptorium_params (id, user_id, deck_id, weights, first_answer_row, fitted_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, p.userId, p.deckId, JSON.stringify(p.weights), p.firstAnswerRow, p.at);
  return id;
}

/** The newest fit for a person and deck, or null (starting weights). */
export function latestParams(db: DB, userId: string, deckId: string): ParamsRow | null {
  const row = db
    .query<Omit<ParamsRow, 'weights'> & { weights: string }, [string, string]>(
      'SELECT * FROM scriptorium_params WHERE user_id = ? AND deck_id = ? ORDER BY fitted_at DESC, id DESC LIMIT 1',
    )
    .get(userId, deckId);
  return row ? { ...row, weights: JSON.parse(row.weights) as number[] } : null;
}

// ── exact rows ───────────────────────────────────────────────────────────────

/**
 * Column name -> [storage class, value]. Integers come back as their exact
 * decimal text (no 53-bit rounding), reals as IEEE doubles, which are exact.
 */
export type RawRow = Record<string, [string, unknown]>;

/** Trusted code supplies the table and columns; only the values are bound. */
function rawRow(db: DB, table: string, columns: readonly string[], where: string, params: string[]): RawRow | null {
  const select = columns
    .map((c) => `typeof(${c}), CASE WHEN typeof(${c}) = 'integer' THEN CAST(${c} AS TEXT) ELSE ${c} END`)
    .join(', ');
  const values = db.query(`SELECT ${select} FROM ${table} WHERE ${where}`).values(...params) as unknown[][];
  if (values.length === 0) return null;
  const row = values[0]!;
  const out: RawRow = {};
  columns.forEach((c, i) => {
    out[c] = [String(row[i * 2]), row[i * 2 + 1]];
  });
  return out;
}
