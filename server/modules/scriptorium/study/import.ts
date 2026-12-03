import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from '../../../db.ts';
import { classifyMedia, type MediaType } from '../../../media.ts';
import { did } from '../../../lib/ids.ts';
import {
  DeckFileError,
  readApkg,
  readApkgProgress,
  type Apkg,
  type ApkgCardSchedule,
  type ApkgNote,
  type ApkgNoteType,
  type ApkgProgress,
  type ApkgReview,
} from './apkg.ts';
import { clozeNumbers, isNodeList, nodesText, sanitizeField, type CardNode } from './sanitize.ts';
import {
  PILE_PLACE,
  insertCard,
  insertNote,
  insertVerse,
  referenceKey,
  setNoteMedia,
  type NoteKind,
  type PileKind,
} from './store.ts';

export { DeckFileError };

/**
 * A deck file plus the checked-in note-to-verse table, turned into rows of the
 * new card store (ISC-47 to ISC-50, ISC-128). Used by the switch,
 * inside its one transaction; nothing here opens a transaction, reads a clock
 * or decides who may do it.
 *
 * Two steps, because the switch writes files before its transaction:
 * `writeDeckMedia` puts the deck file's pictures and recordings in the media
 * folder (content-addressed, so a failure afterwards leaves only unreferenced
 * files), and `importVerseDeck` / `importPlainDeck` write the rows, the media
 * rows included.
 */

// ── the table ────────────────────────────────────────────────────────────────

export type MapVerse = { reference: string; text: string };
export type MapNote = {
  nid: string;
  verse: string;
  pile: PileKind;
  place: number;
  cards: number;
  seen?: string;
  why?: string;
};
export type DeckFilePin = { file: string; sha256: string; notes: number; cards: number };
export type VerseMap = {
  deck_files: Record<string, DeckFilePin>;
  verses: MapVerse[];
  notes: MapNote[];
};

const PILES = new Set<PileKind>(['words', 'phrases', 'whole', 'reversed', 'meaning']);

/**
 * Checks a table against itself: every note names a listed verse, a known pile
 * and a place unique inside its verse; places inside a verse follow the pile
 * order (words, phrases, whole, reversed, meaning); every verse has a note and
 * one reference key. Returns the problems, empty when the table is sound.
 */
export function mapProblems(map: VerseMap): string[] {
  const out: string[] = [];
  const keys = new Map<string, string>();
  for (const v of map.verses) {
    const k = referenceKey(v.reference);
    if (keys.has(k)) out.push(`verse ${v.reference} is listed twice (as ${keys.get(k)})`);
    keys.set(k, v.reference);
    if (!v.text.trim()) out.push(`verse ${v.reference} has no text`);
  }
  const seen = new Set<string>();
  const byVerse = new Map<string, MapNote[]>();
  for (const n of map.notes) {
    if (seen.has(n.nid)) out.push(`note ${n.nid} is listed twice`);
    seen.add(n.nid);
    if (!PILES.has(n.pile)) out.push(`note ${n.nid} has pile ${n.pile}`);
    if (!Number.isInteger(n.place) || n.place < 0) out.push(`note ${n.nid} has place ${n.place}`);
    if (!Number.isInteger(n.cards) || n.cards < 1) out.push(`note ${n.nid} has ${n.cards} cards`);
    const k = referenceKey(n.verse);
    if (!keys.has(k)) out.push(`note ${n.nid} names ${n.verse}, which is not a listed verse`);
    if (keys.get(k) !== undefined && keys.get(k) !== n.verse) out.push(`note ${n.nid} spells ${n.verse} as the table does not (${keys.get(k)})`);
    byVerse.set(k, [...(byVerse.get(k) ?? []), n]);
  }
  for (const [k, ref] of keys) {
    const notes = (byVerse.get(k) ?? []).sort((a, b) => a.place - b.place);
    if (notes.length === 0) out.push(`verse ${ref} has no notes`);
    notes.forEach((n, i) => {
      if (n.place !== i) out.push(`verse ${ref}: places are not 0..${notes.length - 1} (note ${n.nid} has ${n.place})`);
      const prev = notes[i - 1];
      if (prev && PILE_PLACE[prev.pile] > PILE_PLACE[n.pile]) {
        out.push(`verse ${ref}: ${prev.pile} note ${prev.nid} sits before ${n.pile} note ${n.nid}`);
      }
    });
  }
  return out;
}

/** The sha256 of a deck file's bytes, the form the table pins. */
export function deckFileSha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

/** Refuses a deck file whose bytes are not the ones the table pins. */
export function checkPinned(map: VerseMap, which: string, bytes: Uint8Array): void {
  const pin = map.deck_files[which];
  if (!pin) throw new DeckFileError(`the table pins no deck file called ${which}`);
  const got = deckFileSha256(bytes);
  if (got !== pin.sha256) throw new DeckFileError(`${pin.file} is not the file the table was made from (sha256 ${got}, pinned ${pin.sha256})`);
}

/**
 * A deck file the table pins, read and ready to import. The switch (`switch.ts`) holds one of these
 * and never names the file format: this file and `apkg.ts` are the only two that do (the ISC-78
 * sweep in `test/burrow.test.ts`).
 */
export type DeckFile = Apkg;

/** Checks the bytes against the table's pin for `which`, then reads them. */
export function readPinnedDeckFile(map: VerseMap, which: string, bytes: Uint8Array): DeckFile {
  checkPinned(map, which, bytes);
  return readApkg(bytes);
}

// ── one person's progress (run ISA remembrall-study F12) ───────────

/**
 * A deck file exported with its scheduling, read for the progress importer (`progress.ts`), which
 * never names the file format. `notes` and `media` are as `readApkg` reads them; `schedules` and
 * `history` are the person's own Anki state and review log.
 */
export type ProgressFile = { file: DeckFile; schedules: ApkgCardSchedule[]; history: ApkgReview[]; collectionStart: number };
export type ProgressSchedule = ApkgCardSchedule;
export type ProgressReview = ApkgReview;

/**
 * The progress table's pin for the exported file is `progressFileKey`; the bytes must be the ones
 * it pins. The only caller of `readApkgProgress`, and called only by the progress importer.
 */
export function readProgressFile(progressMap: VerseMap, bytes: Uint8Array): ProgressFile {
  checkPinned(progressMap, PROGRESS_FILE, bytes);
  const file = readApkg(bytes);
  const progress: ApkgProgress = readApkgProgress(bytes);
  return { file, schedules: progress.cards, history: progress.reviews, collectionStart: progress.collectionStart };
}

/** The progress table's name for Alex's exported Family Verses (`data/remembrall/family-verses-progress-map.json`). */
export const PROGRESS_FILE = 'family-verses-export';

/**
 * The notes of the exported file the switch's table does not hold, into Family Verses with their
 * piles and places from the progress table (ISC-136). Each joins the verse named by `verseIds`
 * (reference key to verse id), which the caller made live or created. Their origin is the Reed
 * Verses note id, `family-verses.apkg:<nid>`, the same as the switch's notes: one collection, one
 * id space, so a card's id is the same function of its Anki note however it came in.
 */
export function importAddedNotes(
  db: DB,
  input: { file: DeckFile; notes: readonly MapNote[]; deckId: string; verseIds: Map<string, string>; media: DeckMedia; at: string },
): ImportResult {
  const byId = new Map(fileNotes(input.file).map((fn) => [fn.note.id, fn]));
  const fileKey = deckFileKey('family-verses');
  const used = new Set<string>();
  let cards = 0;
  for (const row of input.notes) {
    const fn = byId.get(row.nid);
    if (!fn) throw new DeckFileError(`the progress table maps note ${row.nid}, which the exported file does not hold`);
    if (row.cards !== fn.ords.length) throw new DeckFileError(`note ${row.nid} has ${fn.ords.length} cards; the progress table says ${row.cards}`);
    const verseId = input.verseIds.get(referenceKey(row.verse));
    if (!verseId) throw new DeckFileError(`note ${row.nid} names ${row.verse}, which has no verse to join`);
    cards += writeNote(db, fn, {
      deckId: input.deckId,
      verseId,
      pile: row.pile,
      place: row.place,
      origin: `${fileKey}:${row.nid}`,
      media: input.media,
      used,
      at: input.at,
    }).cards;
  }
  insertMediaRows(db, input.media, used, input.at, fileKey);
  return { verses: input.verseIds.size, notes: input.notes.length, cards, media: used.size };
}

/** Every (note, card number) the file holds, as `<nid>:<ord>`. */
export function fileCardKeys(file: DeckFile): Set<string> {
  return new Set(file.cards.map((c) => `${c.nid}:${c.ord}`));
}

/** The origin prefix a deck file's notes carry (`family-verses.apkg:<nid>`, `catechism.apkg:<nid>`). */
export function deckFileKey(which: string): string {
  return `${which}.apkg`;
}

/**
 * One pinned deck file into one deck, for the switch: a verses deck through the table
 * (`importVerseDeck`), a plain deck in the order its notes were added (`importPlainDeck`). The
 * origin prefix is `deckFileKey(which)`.
 */
export function importDeckFile(
  db: DB,
  input: { file: DeckFile; which: string; kind: 'verses' | 'plain'; map: VerseMap; deckId: string; media: DeckMedia; at: string },
): ImportResult {
  const base = { apkg: input.file, deckId: input.deckId, fileKey: deckFileKey(input.which), media: input.media, at: input.at };
  return input.kind === 'verses' ? importVerseDeck(db, { ...base, map: input.map }) : importPlainDeck(db, base);
}

// ── media ────────────────────────────────────────────────────────────────────

export type DeckMedia = Map<string, { id: string; type: MediaType; bytes: number }>;

/**
 * Writes every picture and recording the deck file carries into the media
 * folder as `<sha256>.<ext>` (never under its own name, so a name is only ever
 * a label) and returns them by the name the cards use. The bytes decide the
 * type; a file the Burrow does not accept as a picture or a sound aborts.
 */
export function writeDeckMedia(apkg: Apkg, mediaDir: string): DeckMedia {
  const out: DeckMedia = new Map();
  for (const [name, bytes] of apkg.media) {
    const type = classifyMedia(bytes);
    if (!type) throw new DeckFileError(`the deck file's ${name} is not a picture or a sound the Burrow accepts`);
    const id = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    mkdirSync(mediaDir, { recursive: true });
    const path = join(mediaDir, `${id}.${type.ext}`);
    if (!existsSync(path)) writeFileSync(path, bytes);
    out.set(name, { id, type, bytes: bytes.length });
  }
  return out;
}

function insertMediaRows(db: DB, media: DeckMedia, used: Set<string>, at: string, file: string): void {
  const insert = db.query(
    `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?) ON CONFLICT(id) DO NOTHING`,
  );
  for (const [name, m] of media) {
    if (!used.has(m.id)) continue;
    insert.run(m.id, m.type.kind, m.type.mime, m.type.ext, m.bytes, `${file}: ${name}`.slice(0, 120), at);
  }
}

// ── note types the family's files use ────────────────────────────────────────

const flat = (s: string) => s.replace(/\s+/g, '');

/**
 * The Burrow renders a stored note by its kind, not by the deck file's
 * templates, so only Anki's stock templates are accepted: a file whose note
 * type does something else is refused, never imported looking different.
 */
function noteKind(t: ApkgNoteType, cardCount: number): NoteKind {
  const tmpl = t.templates.map((x) => ({ q: flat(x.qfmt), a: flat(x.afmt) }));
  const [f0, f1] = t.fields;
  if (t.cloze) {
    const ok =
      tmpl.length === 1 &&
      tmpl[0]!.q === `{{cloze:${f0}}}` &&
      tmpl[0]!.a === `{{cloze:${f0}}}<br>{{${f1}}}`;
    if (!ok) throw new DeckFileError(`note type ${t.name} is not Anki's stock Cloze`);
    return 'cloze';
  }
  const card1 = tmpl[0]?.q === `{{${f0}}}` && tmpl[0]?.a === `{{FrontSide}}<hrid=answer>{{${f1}}}`;
  const card2 =
    tmpl.length < 2 ||
    ((tmpl[1]!.q === `{{${f1}}}` || /^\{\{#[^}]+\}\}\{\{/.test(tmpl[1]!.q) && tmpl[1]!.q.includes(`{{${f1}}}`)) &&
      tmpl[1]!.a === `{{FrontSide}}<hrid=answer>{{${f0}}}`);
  if (!card1 || !card2 || tmpl.length > 2) throw new DeckFileError(`note type ${t.name} is not one of Anki's stock Basic types`);
  if (cardCount === 2 && tmpl.length === 2) return 'basic_reversed';
  if (cardCount === 1) return 'basic';
  throw new DeckFileError(`a ${t.name} note has ${cardCount} cards`);
}

export type StoredFields =
  | { front: CardNode[]; back: CardNode[] }
  | { text: CardNode[]; extra: CardNode[] };

function fieldsOf(
  note: ApkgNote,
  kind: NoteKind,
  media: DeckMedia,
): { fields: StoredFields; media: string[] } {
  const resolve = (name: string) => media.get(name)?.id ?? null;
  const [a, b] = [sanitizeField(note.fields[0] ?? '', resolve), sanitizeField(note.fields[1] ?? '', resolve)];
  const missing = [...a.missing, ...b.missing];
  if (missing.length) throw new DeckFileError(`note ${note.id} uses ${missing.join(', ')}, which the deck file does not carry`);
  const fields: StoredFields = kind === 'cloze' ? { text: a.nodes, extra: b.nodes } : { front: a.nodes, back: b.nodes };
  for (const v of Object.values(fields)) if (!isNodeList(v)) throw new DeckFileError(`note ${note.id} did not sanitise`);
  return { fields, media: [...new Set([...a.media, ...b.media])] };
}

/** A new note's id: the same deck file note is the same row. */
export function importedNoteId(origin: string): string {
  return did('snote', origin);
}

type FileNote = { note: ApkgNote; type: ApkgNoteType; ords: number[] };

function fileNotes(apkg: Apkg): FileNote[] {
  const ords = new Map<string, number[]>();
  for (const c of apkg.cards) ords.set(c.nid, [...(ords.get(c.nid) ?? []), c.ord].sort((x, y) => x - y));
  return apkg.notes.map((note) => {
    const type = apkg.noteTypes.get(note.mid);
    if (!type) throw new DeckFileError(`note ${note.id} has no note type`);
    const o = ords.get(note.id) ?? [];
    if (o.length === 0) throw new DeckFileError(`note ${note.id} has no cards`);
    return { note, type, ords: o };
  });
}

function writeNote(
  db: DB,
  fn: FileNote,
  opts: {
    deckId: string;
    verseId: string | null;
    pile: PileKind | null;
    place: number;
    origin: string;
    media: DeckMedia;
    used: Set<string>;
    at: string;
  },
): { cards: number } {
  const kind = noteKind(fn.type, fn.ords.length);
  const { fields, media } = fieldsOf(fn.note, kind, opts.media);
  if (kind === 'cloze') {
    // Anki makes one card per cloze number, ord = number - 1.
    const want = clozeNumbers((fields as { text: CardNode[] }).text).map((n) => n - 1);
    if (want.join(',') !== fn.ords.join(',')) {
      throw new DeckFileError(`cloze note ${fn.note.id} has cards ${fn.ords.join(',')} but clozes for ${want.join(',')}`);
    }
  } else if (fn.ords.join(',') !== (kind === 'basic_reversed' ? '0,1' : '0')) {
    throw new DeckFileError(`note ${fn.note.id} has cards ${fn.ords.join(',')}`);
  }
  const id = importedNoteId(opts.origin);
  insertNote(db, {
    id,
    deckId: opts.deckId,
    verseId: opts.verseId,
    kind,
    fields,
    pileKind: opts.pile,
    place: opts.place,
    origin: opts.origin,
    createdBy: null,
    at: opts.at,
  });
  setNoteMedia(db, id, media);
  for (const m of media) opts.used.add(m);
  for (const ord of fn.ords) insertCard(db, { noteId: id, ord, at: opts.at });
  return { cards: fn.ords.length };
}

export type ImportResult = { verses: number; notes: number; cards: number; media: number };

/**
 * A verses deck from its deck file and the table. Every note in the file must
 * be in the table and every table row in the file, with the card count the
 * table says; an unmapped note aborts the import (ISC-128). Verses are written
 * in the table's order (their verse order) as `live`; each note gets its pile
 * and place from the table.
 */
export function importVerseDeck(
  db: DB,
  input: { apkg: Apkg; map: VerseMap; deckId: string; fileKey: string; media: DeckMedia; at: string },
): ImportResult {
  const { apkg, map } = input;
  const rows = new Map(map.notes.map((n) => [n.nid, n]));
  const notes = fileNotes(apkg);
  const unmapped = notes.filter((fn) => !rows.has(fn.note.id)).map((fn) => fn.note.id);
  if (unmapped.length) throw new DeckFileError(`the table does not map note ${unmapped.join(', ')}`);
  const inFile = new Set(notes.map((fn) => fn.note.id));
  const extra = map.notes.filter((n) => !inFile.has(n.nid)).map((n) => n.nid);
  if (extra.length) throw new DeckFileError(`the table maps note ${extra.join(', ')}, which the deck file does not hold`);
  const problems = mapProblems(map);
  if (problems.length) throw new DeckFileError(`the note-to-verse table is not sound: ${problems.join('; ')}`);

  const verseIds = new Map<string, string>();
  map.verses.forEach((v, position) => {
    const row = insertVerse(db, {
      deckId: input.deckId,
      reference: v.reference,
      text: v.text,
      position,
      status: 'live',
      source: input.fileKey,
      createdBy: null,
      at: input.at,
    });
    verseIds.set(referenceKey(v.reference), row.id);
  });

  const used = new Set<string>();
  let cards = 0;
  for (const fn of notes) {
    const row = rows.get(fn.note.id)!;
    if (row.cards !== fn.ords.length) throw new DeckFileError(`note ${fn.note.id} has ${fn.ords.length} cards; the table says ${row.cards}`);
    cards += writeNote(db, fn, {
      deckId: input.deckId,
      verseId: verseIds.get(referenceKey(row.verse))!,
      pile: row.pile,
      place: row.place,
      origin: `${input.fileKey}:${fn.note.id}`,
      media: input.media,
      used,
      at: input.at,
    }).cards;
  }
  insertMediaRows(db, input.media, used, input.at, input.fileKey);
  return { verses: map.verses.length, notes: notes.length, cards, media: used.size };
}

/**
 * A plain deck (the Catechism) from its deck file: every note in the order it
 * was added (Anki's note id is its creation instant), as its place. That is
 * the order the verses deck uses for its verses too. The file's own new-card
 * positions are not used: some of them were scattered by Anki's random
 * insertion option (Question 6 would come first), and a parent can reorder.
 */
export function importPlainDeck(
  db: DB,
  input: { apkg: Apkg; deckId: string; fileKey: string; media: DeckMedia; at: string },
): ImportResult {
  const notes = fileNotes(input.apkg).sort((a, b) => Number(a.note.id) - Number(b.note.id));
  const used = new Set<string>();
  let cards = 0;
  notes.forEach((fn, place) => {
    cards += writeNote(db, fn, {
      deckId: input.deckId,
      verseId: null,
      pile: null,
      place,
      origin: `${input.fileKey}:${fn.note.id}`,
      media: input.media,
      used,
      at: input.at,
    }).cards;
  });
  insertMediaRows(db, input.media, used, input.at, input.fileKey);
  return { verses: 0, notes: notes.length, cards, media: used.size };
}

// ── what a stored card shows ─────────────────────────────────────────────────

/**
 * The text of one stored card's two sides, as Anki's stock templates lay them
 * out: Basic shows Front, then Front over Back; its reversed card the other
 * way round; a cloze card blanks its own cloze as `[...]` (or `[hint]`) on the
 * front and fills it on the back, with Extra beneath. Media show as
 * `[img:id]` / `[sound:id]`. `tools/remembrall-deckfile.ts compare` checks
 * this against the deck file rendered through its own templates.
 */
export function faceText(kind: NoteKind, fields: StoredFields, ord: number): { front: string; back: string } {
  if (kind === 'cloze') {
    const f = fields as { text: CardNode[]; extra: CardNode[] };
    const active = ord + 1;
    return {
      front: nodesText(f.text, { active, side: 'front' }),
      back: `${nodesText(f.text, { active, side: 'back' })}\n${nodesText(f.extra)}`,
    };
  }
  const f = fields as { front: CardNode[]; back: CardNode[] };
  const [q, a] = ord === 1 ? [f.back, f.front] : [f.front, f.back];
  const front = nodesText(q);
  return { front, back: `${front}\n${nodesText(a)}` };
}
