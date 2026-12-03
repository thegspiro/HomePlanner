import type { DB } from '../../../db.ts';
import { badRequest, HttpError, notFound } from '../../../lib/http.ts';
import { requireSwitched } from './gate.ts';
import type { StoredFields } from './import.ts';
import { buildPile, pileNotes, readPile, verseText, type Pile } from './pile.ts';
import { clozeNumbers, isNodeList, nodesText, sanitizeField, type CardNode } from './sanitize.ts';
import {
  cardsOfNote,
  getNote,
  insertCard,
  insertNote,
  insertPileSave,
  insertVerse,
  notesOfVerse,
  referenceKey,
  setCardEmpty,
  setNoteMedia,
  setVerseStatus,
  setVerseText,
  updateNoteFields,
  verseByReference,
  type CardRow,
  type DeckRow,
  type NoteKind,
  type NoteRow,
  type VerseRow,
} from './store.ts';

/**
 * Adding to and changing the new Remembrall's shared cards (P7a).
 *
 * - **Add a verse** (ISC-58, ISC-59, ISC-60). The pile the editor shows at Save is written exactly:
 *   one note per item, in pile order, each card the item's. What the builder proposed and what was
 *   saved are both kept (`scriptorium_pile_saves`, ISC-62 and ISC-63 read it). A verse already
 *   waiting in Add a verse (one the deck file lacked, ISA ISC-51) turns live only on a parent's
 *   Save; before that no card of it exists.
 * - **Add a card** (ISC-64): Anki's three stock types, Basic, Basic (and reversed card) and Cloze,
 *   into a plain deck. Anyone who may write to the Remembrall may add (Alex's rule of 2026-10-11).
 * - **Edit and delete** (ISC-96, ISC-121): only Alex, which the route decides. An edit rewrites the
 *   note's fields and nothing else: a cloze number the edit removed marks its card empty (not
 *   served, not counted, every schedule kept) and comes back when the number does. A delete removes
 *   that note's cards and their schedules, and nothing else.
 *
 * Every writer here refuses before the switch marker exists (gate.ts). None reads a clock or decides
 * who may do it: the route passes the instant, the person and the permission in.
 */

// ── fields from the editor ───────────────────────────────────────────────────

const MAX_FIELD_CHARS = 20_000;
const MAX_CLOZES = 200;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');
}

function mediaIn(nodes: CardNode[], out: Set<string>): void {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    if (n.t === 'img' || n.t === 'sound') out.add(n.m);
    if ('c' in n) mediaIn(n.c, out);
  }
}

/**
 * One field from the editor: typed text (line breaks kept, Anki's `{{c1::...}}` read as a cloze, no
 * markup) or a node list as a card already holds it, every picture and recording one the Burrow has.
 */
function fieldNodes(db: DB, value: unknown, name: string, kind: NoteKind): CardNode[] {
  let nodes: CardNode[];
  if (value === undefined || value === null) nodes = [];
  else if (typeof value === 'string') {
    if (value.length > MAX_FIELD_CHARS) throw badRequest(`${name} is at most ${MAX_FIELD_CHARS} characters`);
    const read = sanitizeField(escapeHtml(value.normalize('NFC')), () => null);
    if (read.missing.length) throw badRequest(`${name} names a recording the Burrow does not have: ${read.missing.join(', ')}`);
    nodes = read.nodes;
  } else if (isNodeList(value)) {
    nodes = value;
  } else {
    throw badRequest(`${name} is text or a card's own field`);
  }
  if (nodesText(nodes).length > MAX_FIELD_CHARS) throw badRequest(`${name} is at most ${MAX_FIELD_CHARS} characters`);
  if (kind !== 'cloze' && clozeNumbers(nodes).length > 0) throw badRequest(`${name}: a {{c1::...}} blank belongs on a Cloze card`);
  const media = new Set<string>();
  mediaIn(nodes, media);
  for (const id of media) {
    const row = db.query<{ kind: string }, [string]>('SELECT kind FROM media WHERE id = ?').get(id);
    if (!row) throw badRequest(`${name} names a picture or recording the Burrow does not have`);
  }
  return nodes;
}

const hasContent = (nodes: CardNode[]) => nodesText(nodes).trim().length > 0;

/** A note's fields from the editor, for its kind: Front and Back, or Text and Extra (Anki's names). */
export function readFields(db: DB, kind: NoteKind, value: unknown): { fields: StoredFields; media: string[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('fields is an object');
  const o = value as Record<string, unknown>;
  const allowed = kind === 'cloze' ? ['extra', 'text'] : ['back', 'front'];
  const extra = Object.keys(o).filter((k) => !allowed.includes(k));
  if (extra.length) throw badRequest(`a ${kind} card has no field ${extra.join(', ')}`);
  let fields: StoredFields;
  if (kind === 'cloze') {
    const text = fieldNodes(db, o.text, 'Text', kind);
    const numbers = clozeNumbers(text);
    if (numbers.length === 0) throw badRequest('a Cloze card needs at least one {{c1::...}} blank in Text');
    if (numbers.length > MAX_CLOZES || numbers.at(-1)! > MAX_CLOZES) throw badRequest(`a Cloze card has at most ${MAX_CLOZES} blanks`);
    fields = { text, extra: fieldNodes(db, o.extra, 'Extra', kind) };
  } else {
    const front = fieldNodes(db, o.front, 'Front', kind);
    if (!hasContent(front)) throw badRequest('Front is empty');
    fields = { front, back: fieldNodes(db, o.back, 'Back', kind) };
  }
  const media = new Set<string>();
  for (const nodes of Object.values(fields)) mediaIn(nodes as CardNode[], media);
  return { fields, media: [...media] };
}

/** The card numbers (ords) a note's fields make: Anki's rule per stock type. */
export function ordsOf(kind: NoteKind, fields: StoredFields): number[] {
  if (kind === 'cloze') return clozeNumbers((fields as { text: CardNode[] }).text).map((n) => n - 1);
  return kind === 'basic_reversed' ? [0, 1] : [0];
}

// ── payloads ─────────────────────────────────────────────────────────────────

export function notePayload(db: DB, note: NoteRow) {
  return {
    id: note.id,
    deck_id: note.deck_id,
    verse_id: note.verse_id,
    kind: note.kind,
    fields: note.fields,
    pile_kind: note.pile_kind,
    place: note.place,
    cards: cardsOfNote(db, note.id).map((c: CardRow) => ({ id: c.id, ord: c.ord, empty: c.empty === 1 })),
  };
}

export function versePayload(v: VerseRow) {
  return { id: v.id, deck_id: v.deck_id, reference: v.reference, text: v.text, position: v.position, status: v.status };
}

// ── Add a verse ──────────────────────────────────────────────────────────────

export type SavedVerse = { verse: VerseRow; notes: NoteRow[]; waited: boolean };

/**
 * Saves a verse's pile exactly as the editor showed it (ISC-59). A new reference is added at the end
 * of the deck's verse order; one waiting in Add a verse is saved in its place, by a parent only
 * (`parent`), and turns live. A reference the deck already holds live is refused.
 */
export function saveVerse(
  db: DB,
  input: { deck: DeckRow; reference: string; text: string; pile: unknown; person: string | null; presser: string; parent: boolean; at: string },
): SavedVerse {
  requireSwitched(db);
  if (input.deck.kind !== 'verses') throw badRequest(`${input.deck.name} is not a verses deck; add a card to it instead`);
  const reference = input.reference.trim().replace(/\s+/g, ' ');
  const text = verseText(input.text);
  if (!reference || reference.length > 120) throw badRequest('a reference is one line of at most 120 characters');
  if (!referenceKey(reference)) throw badRequest('a reference is required');
  if (text.length > MAX_FIELD_CHARS) throw badRequest(`a verse is at most ${MAX_FIELD_CHARS} characters`);
  let pile: Pile;
  try {
    pile = readPile(input.pile, text);
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : 'the pile could not be read');
  }
  for (const item of pile) {
    if (item.pile !== 'whole' || !item.picture) continue;
    const row = db.query<{ kind: string }, [string]>('SELECT kind FROM media WHERE id = ?').get(item.picture);
    if (!row || row.kind !== 'image') throw badRequest('the whole-verse picture is not a picture the Burrow has');
  }
  // What the builder proposes for this verse, kept beside what was saved (ISC-62, ISC-63).
  const built = buildPile(reference, text).pile;

  return db.transaction((): SavedVerse => {
    const existing = verseByReference(db, input.deck.id, reference);
    let verse: VerseRow;
    let waited = false;
    if (existing) {
      if (existing.status === 'live') throw new HttpError(409, `${existing.reference} is already in ${input.deck.name}`, 'verse_exists');
      if (!input.parent) throw new HttpError(403, 'a verse waiting in Add a verse is saved by a parent', 'parents_only');
      if (notesOfVerse(db, existing.id).length > 0) throw new HttpError(409, `${existing.reference} already has cards`, 'verse_has_cards');
      setVerseText(db, existing.id, reference, text);
      setVerseStatus(db, existing.id, 'live');
      verse = { ...existing, reference, text, status: 'live' };
      waited = true;
    } else {
      const last = db
        .query<{ p: number | null }, [string]>('SELECT MAX(position) AS p FROM scriptorium_verses WHERE deck_id = ?')
        .get(input.deck.id)!.p;
      verse = insertVerse(db, {
        deckId: input.deck.id,
        reference,
        text,
        position: last === null ? 0 : last + 1,
        status: 'live',
        source: 'added',
        createdBy: input.person,
        at: input.at,
      });
    }
    const notes = pileNotes(reference, text, pile).map((n, place) => {
      const note = insertNote(db, {
        deckId: input.deck.id,
        verseId: verse.id,
        kind: n.kind,
        fields: n.fields,
        pileKind: n.pile,
        place,
        origin: 'built',
        createdBy: input.person,
        at: input.at,
      });
      setNoteMedia(db, note.id, n.media);
      for (const ord of ordsOf(n.kind, n.fields)) insertCard(db, { noteId: note.id, ord, at: input.at });
      return note;
    });
    insertPileSave(db, { verseId: verse.id, built, saved: pile, byUser: input.presser, at: input.at });
    return { verse, notes, waited };
  })();
}

// ── Add a card ───────────────────────────────────────────────────────────────

/** Anki's three stock note types, under Anki's names (ISC-64). */
export const NOTE_TYPES = [
  { kind: 'basic', label: 'Basic', fields: ['Front', 'Back'] },
  { kind: 'basic_reversed', label: 'Basic (and reversed card)', fields: ['Front', 'Back'] },
  { kind: 'cloze', label: 'Cloze', fields: ['Text', 'Extra'] },
] as const satisfies ReadonlyArray<{ kind: NoteKind; label: string; fields: readonly string[] }>;

const KINDS = new Set<string>(NOTE_TYPES.map((t) => t.kind));

/** One note added at the end of a plain deck, with every card its type makes. */
export function addNote(
  db: DB,
  input: { deck: DeckRow; kind: unknown; fields: unknown; person: string | null; at: string },
): NoteRow {
  requireSwitched(db);
  if (typeof input.kind !== 'string' || !KINDS.has(input.kind)) {
    throw badRequest(`a card type is one of ${NOTE_TYPES.map((t) => t.label).join(', ')}`);
  }
  if (input.deck.kind !== 'plain') throw badRequest(`${input.deck.name} takes its cards through Add a verse`);
  const kind = input.kind as NoteKind;
  const { fields, media } = readFields(db, kind, input.fields);
  return db.transaction(() => {
    const last = db
      .query<{ p: number | null }, [string]>('SELECT MAX(place) AS p FROM scriptorium_notes WHERE deck_id = ?')
      .get(input.deck.id)!.p;
    const note = insertNote(db, {
      deckId: input.deck.id,
      verseId: null,
      kind,
      fields,
      pileKind: null,
      place: last === null ? 0 : last + 1,
      origin: 'added',
      createdBy: input.person,
      at: input.at,
    });
    setNoteMedia(db, note.id, media);
    for (const ord of ordsOf(kind, fields)) insertCard(db, { noteId: note.id, ord, at: input.at });
    return note;
  })();
}

// ── Edit and delete (Alex's) ────────────────────────────────────────────────

/**
 * Rewrites one note's fields (ISC-121). Nothing else changes: no card is deleted and no schedule row
 * is touched. A cloze number the edit removed marks its card empty; one it brings back unmarks it;
 * a new number gets a new card, new for everyone.
 */
export function editNote(db: DB, input: { noteId: string; fields: unknown; person: string | null; at: string }): NoteRow {
  requireSwitched(db);
  const note = getNote(db, input.noteId);
  if (!note) throw notFound('no such card');
  const { fields, media } = readFields(db, note.kind, input.fields);
  return db.transaction(() => {
    updateNoteFields(db, note.id, fields, input.person, input.at);
    setNoteMedia(db, note.id, media);
    const wanted = new Set(ordsOf(note.kind, fields));
    const cards = cardsOfNote(db, note.id);
    for (const card of cards) {
      const empty = !wanted.has(card.ord);
      if (empty !== (card.empty === 1)) setCardEmpty(db, card.id, empty);
      wanted.delete(card.ord);
    }
    for (const ord of [...wanted].sort((a, b) => a - b)) insertCard(db, { noteId: note.id, ord, at: input.at });
    return getNote(db, note.id)!;
  })();
}

/**
 * Deletes one note and its cards, with every person's schedule for those cards (ISC-96: Alex only,
 * decided by the route). The answer and action records keep their rows, as the old record does. Any
 * undo step holding one of those cards' before-images goes too, so no undo can bring back a schedule
 * for a card that no longer exists.
 */
export function deleteNote(db: DB, noteId: string): { note: NoteRow; cards: string[] } {
  requireSwitched(db);
  const note = getNote(db, noteId);
  if (!note) throw notFound('no such card');
  return db.transaction(() => {
    const cards = cardsOfNote(db, note.id).map((c) => c.id);
    for (const cardId of cards) {
      db.query('DELETE FROM scriptorium_undo WHERE seq IN (SELECT seq FROM scriptorium_undo_state WHERE card_id = ?)').run(cardId);
      db.query('DELETE FROM scriptorium_card_state WHERE card_id = ?').run(cardId);
      db.query('DELETE FROM scriptorium_cards WHERE id = ?').run(cardId);
    }
    db.query('DELETE FROM scriptorium_notes WHERE id = ?').run(note.id);
    return { note, cards };
  })();
}

