import { Database } from 'bun:sqlite';
import { inflateRawSync } from 'node:zlib';

/**
 * Reads an Anki deck file (`.apkg`) without a package and without running
 * anything inside it (ISC-126).
 *
 * An `.apkg` is a zip. This reads the zip's central directory by hand, inflates
 * each entry in memory (nothing is ever extracted to disk, so an entry's name is
 * never a path), decompresses the collection and the media with
 * `Bun.zstdDecompressSync` when the file is in Anki's newer format, opens the
 * collection with `bun:sqlite` on an in-memory copy (never the caller's file),
 * and decodes the newer media map's protobuf with the small varint reader at the
 * bottom of this file. The result is plain data: notes, cards, note types, deck
 * options, media bytes by name. Nothing here interprets HTML; `sanitize.ts`
 * does that, and it keeps nothing executable.
 *
 * Two formats are read, because the family has one of each:
 * - newer (`Family Verses.apkg`, 2024): `collection.anki21b` (zstd), note types,
 *   fields and templates as tables with protobuf configs, a zstd protobuf
 *   `media` map, every media entry zstd-compressed;
 * - older (`Catechism.apkg`, 2023): `collection.anki21` plain, note types as
 *   JSON in `col.models`, a JSON `media` map, media stored raw.
 */

// ── the zip ──────────────────────────────────────────────────────────────────

/** No entry may inflate beyond this; a deck file is tens of MB at most. */
const MAX_ENTRY_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

export type ZipEntry = { name: string; method: number; compressed: number; size: number; offset: number };

export class DeckFileError extends Error {}

function u16(b: Uint8Array, at: number): number {
  return b[at]! | (b[at + 1]! << 8);
}
function u32(b: Uint8Array, at: number): number {
  return (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16)) + b[at + 3]! * 0x1000000;
}

/** The zip's entries, read from its central directory. Refuses zip64, encryption and odd names. */
export function zipEntries(zip: Uint8Array): ZipEntry[] {
  // The end-of-central-directory record sits in the last 22 + 65535 bytes.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (u32(zip, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new DeckFileError('not a deck file: no zip directory');
  const count = u16(zip, eocd + 10);
  const dirSize = u32(zip, eocd + 12);
  const dirOffset = u32(zip, eocd + 16);
  if (count === 0xffff || dirOffset === 0xffffffff || dirSize === 0xffffffff) {
    throw new DeckFileError('not a deck file this reader knows: zip64');
  }
  if (count > MAX_ENTRIES) throw new DeckFileError('not a deck file: too many entries');
  if (dirOffset + dirSize > zip.length) throw new DeckFileError('not a deck file: directory out of bounds');

  const out: ZipEntry[] = [];
  let at = dirOffset;
  for (let k = 0; k < count; k++) {
    if (at + 46 > zip.length || u32(zip, at) !== 0x02014b50) throw new DeckFileError('not a deck file: broken directory');
    const flags = u16(zip, at + 8);
    const method = u16(zip, at + 10);
    const compressed = u32(zip, at + 20);
    const size = u32(zip, at + 24);
    const nameLen = u16(zip, at + 28);
    const extraLen = u16(zip, at + 30);
    const commentLen = u16(zip, at + 32);
    const offset = u32(zip, at + 42);
    const name = new TextDecoder('utf-8', { fatal: true }).decode(zip.subarray(at + 46, at + 46 + nameLen));
    if (flags & 1) throw new DeckFileError(`deck file entry ${name} is encrypted`);
    if (method !== 0 && method !== 8) throw new DeckFileError(`deck file entry ${name} uses compression ${method}`);
    if (compressed === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) {
      throw new DeckFileError('not a deck file this reader knows: zip64');
    }
    if (size > MAX_ENTRY_BYTES) throw new DeckFileError(`deck file entry ${name} is too big`);
    out.push({ name, method, compressed, size, offset });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** One entry's bytes, inflated in memory. */
export function zipRead(zip: Uint8Array, e: ZipEntry): Uint8Array {
  if (e.offset + 30 > zip.length || u32(zip, e.offset) !== 0x04034b50) {
    throw new DeckFileError(`deck file entry ${e.name}: no local header`);
  }
  const start = e.offset + 30 + u16(zip, e.offset + 26) + u16(zip, e.offset + 28);
  if (start + e.compressed > zip.length) throw new DeckFileError(`deck file entry ${e.name} runs past the end`);
  const raw = zip.subarray(start, start + e.compressed);
  const bytes = e.method === 0 ? new Uint8Array(raw) : new Uint8Array(inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES }));
  if (bytes.length !== e.size) throw new DeckFileError(`deck file entry ${e.name} is not the size its directory says`);
  return bytes;
}

function zstd(bytes: Uint8Array, what: string): Uint8Array {
  // zstd frames start 28 B5 2F FD.
  if (!(bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd)) {
    throw new DeckFileError(`${what} is not zstd-compressed`);
  }
  const out = new Uint8Array(Bun.zstdDecompressSync(bytes));
  if (out.length > MAX_ENTRY_BYTES) throw new DeckFileError(`${what} is too big`);
  return out;
}

// ── what a deck file holds ───────────────────────────────────────────────────

export type ApkgNoteType = {
  id: string;
  name: string;
  /** Anki's kind: cloze note types make one card per cloze number. */
  cloze: boolean;
  fields: string[];
  templates: { ord: number; name: string; qfmt: string; afmt: string }[];
};

export type ApkgNote = {
  /** Anki's note id, as a string: it is a millisecond instant and above 2^53 never, but kept exact. */
  id: string;
  mid: string;
  fields: string[];
  tags: string[];
};

/**
 * A card's identity and its new-card position (`due`, which for a new card is
 * its place in Anki's order). `readApkg` reads nothing of a card's schedule or
 * history: at the switch every card is new for everyone (ISC-53, Alex's fresh
 * start). `readApkgProgress` is the one reader of them, for Alex's own import.
 */
export type ApkgCard = { id: string; nid: string; ord: number; did: string; due: number };

export type ApkgDeckConfig = {
  id: string;
  name: string;
  newPerDay: number | null;
  reviewsPerDay: number | null;
  learnSteps: number[];
  relearnSteps: number[];
  leechThreshold: number | null;
  fsrsParams: number[];
};

export type ApkgDeck = { id: string; name: string; configId: string | null };

export type Apkg = {
  format: 'newer' | 'older';
  noteTypes: Map<string, ApkgNoteType>;
  notes: ApkgNote[];
  cards: ApkgCard[];
  decks: ApkgDeck[];
  deckConfigs: ApkgDeckConfig[];
  /** Media by the name the cards use, with the bytes as stored in the file (decompressed). */
  media: Map<string, Uint8Array>;
};

type OpenedFile = { db: Database; newer: boolean; get: (name: string) => Uint8Array | null };

/** The deck file's zip read and its collection opened on a private in-memory copy. The caller closes it. */
function openDeckFile(file: Uint8Array): OpenedFile {
  const entries = zipEntries(file);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const get = (name: string) => {
    const e = byName.get(name);
    return e ? zipRead(file, e) : null;
  };

  const newer = byName.has('collection.anki21b');
  let colBytes: Uint8Array | null;
  if (newer) colBytes = zstd(get('collection.anki21b')!, 'the collection');
  else colBytes = get('collection.anki21') ?? get('collection.anki2');
  if (!colBytes) throw new DeckFileError('not a deck file: no collection');
  return { db: openCopy(colBytes), newer, get };
}

/** Reads a deck file's bytes. Throws DeckFileError on anything it does not recognise. */
export function readApkg(file: Uint8Array): Apkg {
  const { db, newer, get } = openDeckFile(file);
  try {
    const noteTypes = newer ? noteTypesNewer(db) : noteTypesOlder(db);
    const notes = db
      .query<{ id: number | bigint; mid: number | bigint; flds: string; tags: string }, []>(
        'SELECT CAST(id AS TEXT) AS id, CAST(mid AS TEXT) AS mid, flds, tags FROM notes ORDER BY id',
      )
      .all()
      .map((n) => ({
        id: String(n.id),
        mid: String(n.mid),
        fields: String(n.flds).split('\x1f'),
        tags: String(n.tags).trim().split(/\s+/).filter(Boolean),
      }));
    const cards = db
      .query<ApkgCard, []>(
        `SELECT CAST(id AS TEXT) AS id, CAST(nid AS TEXT) AS nid, ord, CAST(did AS TEXT) AS did, due
           FROM cards ORDER BY nid, ord`,
      )
      .all()
      .map((c) => ({ ...c }));
    const { decks, deckConfigs } = newer ? decksNewer(db) : decksOlder(db);
    const media = newer ? mediaNewer(get) : mediaOlder(get);
    return { format: newer ? 'newer' : 'older', noteTypes, notes, cards, decks, deckConfigs, media };
  } finally {
    db.close();
  }
}

// ── one person's progress (run ISA F12) ──────────────────────────

/**
 * One card's schedule as the deck file holds it, in the deck file's own terms. `ankiType` is Anki's
 * card type (0 new, 1 learning, 2 review, 3 relearning) and `queue` its queue (-1 suspended, -2 and
 * -3 buried); `due` is, for a review card, a day number counted from `collectionStart`'s day.
 * `memory` is the FSRS state Anki keeps on the card, or null when it keeps none.
 */
export type ApkgCardSchedule = {
  id: string;
  nid: string;
  ord: number;
  ankiType: number;
  queue: number;
  due: number;
  intervalDays: number;
  repCount: number;
  lapseCount: number;
  /** In a filtered deck its home deck's schedule is parked elsewhere; the importer refuses it. */
  inFilteredDeck: boolean;
  memory: { stability: number; difficulty: number } | null;
};

/**
 * One line of the deck file's review history. `button` is Anki's 1 to 4, or 0 for a line no button
 * made (a reset, a set due date, a reschedule); `kind` is Anki's 0 learning, 1 review, 2
 * relearning, 3 filtered, 4 manual, 5 rescheduled. The intervals are Anki's: positive days, or
 * negative seconds for a learning step.
 */
export type ApkgReview = {
  id: string;
  at: number;
  cardId: string;
  button: number;
  intervalAfter: number;
  intervalBefore: number;
  durationMs: number;
  kind: number;
};

/** A collection's schedules and review history, plus the instant (seconds) its day numbers count from. */
export type ApkgProgress = { collectionStart: number; cards: ApkgCardSchedule[]; reviews: ApkgReview[] };

/**
 * The scheduling and review history of a deck file, read for one purpose only: bringing one
 * person's own Anki progress into the Burrow (its one caller is the progress-file read in `study/import.ts`; run ISA
 * remembrall-study F12, Alex 2026-11-15). The switch never calls this: `readApkg`
 * above stays the switch's reader and reads no history. The ISC-78 and ISC-30 successors in
 * `test/burrow.test.ts` hold Anki's history column names to this one function.
 */
export function readApkgProgress(file: Uint8Array): ApkgProgress {
  const { db } = openDeckFile(file);
  try {
    const col = db.query<{ crt: number }, []>('SELECT crt FROM col').get();
    if (!col || !Number.isInteger(col.crt) || col.crt <= 0) throw new DeckFileError('the collection has no creation day');
    type Row = { id: string; nid: string; ord: number; type: number; queue: number; due: number; ivl: number; reps: number; lapses: number; odid: string; data: string };
    const cards = db
      .query<Row, []>(
        `SELECT CAST(id AS TEXT) AS id, CAST(nid AS TEXT) AS nid, ord, type, queue, due, ivl, reps, lapses,
                CAST(odid AS TEXT) AS odid, data
           FROM cards ORDER BY nid, ord`,
      )
      .all()
      .map((c): ApkgCardSchedule => {
        for (const v of [c.ord, c.type, c.queue, c.due, c.ivl, c.reps, c.lapses]) {
          if (!Number.isInteger(v)) throw new DeckFileError(`card ${c.id} holds a schedule number that is not a whole number`);
        }
        return {
          id: c.id,
          nid: c.nid,
          ord: c.ord,
          ankiType: c.type,
          queue: c.queue,
          due: c.due,
          intervalDays: c.ivl,
          repCount: c.reps,
          lapseCount: c.lapses,
          inFilteredDeck: c.odid !== '0',
          memory: cardMemory(c.id, c.data),
        };
      });
    type Line = { id: string; cid: string; ease: number; ivl: number; lastIvl: number; time: number; type: number };
    const reviews = db
      .query<Line, []>('SELECT CAST(id AS TEXT) AS id, CAST(cid AS TEXT) AS cid, ease, ivl, lastIvl, time, type FROM revlog ORDER BY id')
      .all()
      .map((r): ApkgReview => {
        const at = Number(r.id);
        if (!Number.isSafeInteger(at) || at <= 0) throw new DeckFileError(`review ${r.id} has no instant`);
        if (![0, 1, 2, 3, 4].includes(r.ease)) throw new DeckFileError(`review ${r.id} has button ${r.ease}`);
        if (![0, 1, 2, 3, 4, 5].includes(r.type)) throw new DeckFileError(`review ${r.id} is of kind ${r.type}`);
        if (!Number.isInteger(r.ivl) || !Number.isInteger(r.lastIvl) || !Number.isInteger(r.time) || r.time < 0) {
          throw new DeckFileError(`review ${r.id} has an interval or a time that is not a whole number`);
        }
        return { id: r.id, at, cardId: r.cid, button: r.ease, intervalAfter: r.ivl, intervalBefore: r.lastIvl, durationMs: r.time, kind: r.type };
      });
    return { collectionStart: col.crt, cards, reviews };
  } finally {
    db.close();
  }
}

/** The FSRS state in a card's `data` JSON (`{"s":…,"d":…}`), or null when it holds none. */
function cardMemory(cardId: string, data: string): { stability: number; difficulty: number } | null {
  if (!data) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    throw new DeckFileError(`card ${cardId} carries data that is not JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new DeckFileError(`card ${cardId} carries data that is not an object`);
  const { s, d } = parsed as { s?: unknown; d?: unknown };
  if (s === undefined && d === undefined) return null;
  if (typeof s !== 'number' || typeof d !== 'number' || !Number.isFinite(s) || !Number.isFinite(d) || s <= 0 || d < 1 || d > 10) {
    throw new DeckFileError(`card ${cardId} carries a memory state that is not FSRS's (stability ${String(s)}, difficulty ${String(d)})`);
  }
  return { stability: s, difficulty: d };
}

/**
 * The collection opened on an in-memory copy. Anki writes collections in WAL
 * mode, which an in-memory database cannot take, so the copy's header is set
 * to the rollback journal first (bytes 18 and 19); the caller's bytes are
 * never touched.
 */
function openCopy(bytes: Uint8Array): Database {
  const copy = new Uint8Array(bytes);
  const magic = new TextDecoder().decode(copy.subarray(0, 15));
  if (magic !== 'SQLite format 3') throw new DeckFileError('the collection is not a SQLite file');
  copy[18] = 1;
  copy[19] = 1;
  const db = Database.deserialize(withoutUnicase(copy));
  db.exec('PRAGMA query_only = 1');
  return db;
}

const UNICASE = new TextEncoder().encode('COLLATE unicase');
/** Same length as UNICASE, so the swap moves no byte: NOCASE is a collation every SQLite has. */
const STAND_IN = new TextEncoder().encode('COLLATE  NOCASE');

function positionsOf(haystack: Uint8Array, needle: Uint8Array): number[] {
  const out: number[] = [];
  outer: for (let i = haystack.indexOf(needle[0]!); i !== -1 && i <= haystack.length - needle.length; i = haystack.indexOf(needle[0]!, i + 1)) {
    for (let j = 1; j < needle.length; j += 1) if (haystack[i + j] !== needle[j]) continue outer;
    out.push(i);
  }
  return out;
}

/**
 * Anki declares its name columns `COLLATE unicase`, a collation only Anki defines. Some SQLite
 * builds (3.53, the one Bun ships on Linux) then cannot plan any read of the WITHOUT ROWID
 * `fields` and `templates` tables ("no query solution", "no such collation sequence: unicase"),
 * and a connection cannot register a collation here, nor rewrite its schema (defensive mode
 * forbids writable_schema). So on this private copy the schema text's `COLLATE unicase` becomes
 * `COLLATE  NOCASE`, byte for byte the same length, and only inside the pages of the schema table
 * itself (sqlite_master's b-tree, walked from page 1): a note, a card, a name or a template that
 * says either phrase sits on a data page and is never touched. Every live occurrence in
 * sqlite_master's text must be among those swapped, or the file is refused. Every read here is a scan in rowid or
 * primary-key order and none looks a row up by name, so the indexes' unicase order is never relied on.
 */
function withoutUnicase(copy: Uint8Array): Uint8Array {
  if (positionsOf(copy, UNICASE).length === 0) return copy;
  const probe = Database.deserialize(new Uint8Array(copy));
  let inSchema = 0;
  try {
    for (const r of probe.query<{ sql: string }, []>('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL').all()) {
      inSchema += r.sql.split('COLLATE unicase').length - 1;
    }
  } finally {
    probe.close();
  }
  let swapped = 0;
  const size = pageSize(copy);
  for (const page of schemaPages(copy)) {
    const start = (page - 1) * size;
    for (const i of positionsOf(copy.subarray(start, start + size), UNICASE)) {
      copy.set(STAND_IN, start + i);
      swapped += 1;
    }
  }
  // Schema pages hold only schema records and their own dead space (old copies of the schema), so
  // every occurrence there may change; each live one must be among them.
  if (swapped < inSchema) throw new DeckFileError(`the collection's schema names its unicase collation ${inSchema} times, ${swapped} found on its pages`);
  return copy;
}

function pageSize(db: Uint8Array): number {
  const n = (db[16]! << 8) | db[17]!;
  return n === 1 ? 65536 : n;
}

/** The pages of sqlite_master's b-tree: page 1 and, for a big schema, the pages its interior cells point to. */
function schemaPages(db: Uint8Array): number[] {
  const size = pageSize(db);
  const pages = Math.floor(db.length / size);
  const out: number[] = [];
  const u16 = (at: number) => (db[at]! << 8) | db[at + 1]!;
  const u32 = (at: number) => ((db[at]! << 24) >>> 0) + (db[at + 1]! << 16) + (db[at + 2]! << 8) + db[at + 3]!;
  const walk = (page: number, depth: number) => {
    if (page < 1 || page > pages || depth > 20 || out.includes(page)) throw new DeckFileError('the collection\'s schema pages are not a b-tree');
    out.push(page);
    const base = (page - 1) * size;
    const head = base + (page === 1 ? 100 : 0);
    const kind = db[head];
    if (kind === 0x0d) return;
    if (kind !== 0x05) throw new DeckFileError('the collection\'s schema pages are not a b-tree');
    const cells = u16(head + 3);
    for (let c = 0; c < cells; c += 1) walk(u32(base + u16(head + 12 + 2 * c)), depth + 1);
    walk(u32(head + 8), depth + 1);
  };
  walk(1, 0);
  return out;
}

function hasTable(db: Database, name: string): boolean {
  return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) != null;
}

function noteTypesNewer(db: Database): Map<string, ApkgNoteType> {
  const out = new Map<string, ApkgNoteType>();
  for (const r of db
    .query<{ id: string; name: string; config: Uint8Array }, []>('SELECT CAST(id AS TEXT) AS id, name, config FROM notetypes')
    .all()) {
    // NotetypeConfig field 1 is the kind: 0 normal, 1 cloze.
    const kind = pbFirst(pbFields(r.config), 1);
    out.set(r.id, { id: r.id, name: r.name, cloze: kind?.value === 1, fields: [], templates: [] });
  }
  for (const f of db
    .query<{ ntid: string; ord: number; name: string }, []>(
      'SELECT CAST(ntid AS TEXT) AS ntid, ord, name FROM fields ORDER BY ntid, ord',
    )
    .all()) {
    const t = out.get(f.ntid);
    if (t) t.fields[f.ord] = f.name;
  }
  for (const t of db
    .query<{ ntid: string; ord: number; name: string; config: Uint8Array }, []>(
      'SELECT CAST(ntid AS TEXT) AS ntid, ord, name, config FROM templates ORDER BY ntid, ord',
    )
    .all()) {
    // CardTemplateConfig field 1 is the question format, 2 the answer format.
    const pb = pbFields(t.config);
    const nt = out.get(t.ntid);
    if (nt) nt.templates.push({ ord: t.ord, name: t.name, qfmt: pbString(pb, 1), afmt: pbString(pb, 2) });
  }
  return out;
}

function noteTypesOlder(db: Database): Map<string, ApkgNoteType> {
  const row = db.query<{ models: string }, []>('SELECT models FROM col').get();
  if (!row) throw new DeckFileError('the collection has no note types');
  const models = JSON.parse(row.models) as Record<
    string,
    { id: number | string; name: string; type: number; flds: { name: string; ord: number }[]; tmpls: { ord: number; name: string; qfmt: string; afmt: string }[] }
  >;
  const out = new Map<string, ApkgNoteType>();
  for (const [id, m] of Object.entries(models)) {
    out.set(id, {
      id,
      name: m.name,
      cloze: m.type === 1,
      fields: [...m.flds].sort((a, b) => a.ord - b.ord).map((f) => f.name),
      templates: [...m.tmpls].sort((a, b) => a.ord - b.ord).map((t) => ({ ord: t.ord, name: t.name, qfmt: t.qfmt, afmt: t.afmt })),
    });
  }
  return out;
}

function decksNewer(db: Database): { decks: ApkgDeck[]; deckConfigs: ApkgDeckConfig[] } {
  const decks: ApkgDeck[] = [];
  for (const d of db
    .query<{ id: string; name: string; kind: Uint8Array }, []>('SELECT CAST(id AS TEXT) AS id, name, kind FROM decks')
    .all()) {
    // DeckKind field 1 is a normal deck, whose field 1 is the options id.
    const normal = pbFirst(pbFields(d.kind), 1);
    const configId = normal?.bytes ? pbFirst(pbFields(normal.bytes), 1)?.value : undefined;
    decks.push({ id: d.id, name: d.name.replaceAll('\x1f', '::'), configId: configId == null ? null : String(configId) });
  }
  const deckConfigs: ApkgDeckConfig[] = [];
  if (hasTable(db, 'deck_config')) {
    for (const c of db
      .query<{ id: string; name: string; config: Uint8Array }, []>(
        'SELECT CAST(id AS TEXT) AS id, name, config FROM deck_config',
      )
      .all()) {
      const pb = pbFields(c.config);
      deckConfigs.push({
        id: c.id,
        name: c.name,
        learnSteps: pbFloats(pb, 1),
        relearnSteps: pbFloats(pb, 2),
        fsrsParams: pbFloats(pb, 3),
        newPerDay: pbFirst(pb, 9)?.value ?? null,
        reviewsPerDay: pbFirst(pb, 10)?.value ?? null,
        leechThreshold: pbFirst(pb, 22)?.value ?? null,
      });
    }
  }
  return { decks, deckConfigs };
}

function decksOlder(db: Database): { decks: ApkgDeck[]; deckConfigs: ApkgDeckConfig[] } {
  const row = db.query<{ decks: string; dconf: string }, []>('SELECT decks, dconf FROM col').get();
  if (!row) return { decks: [], deckConfigs: [] };
  const decks = Object.values(JSON.parse(row.decks) as Record<string, { id: number; name: string; conf?: number }>).map(
    (d) => ({ id: String(d.id), name: d.name, configId: d.conf == null ? null : String(d.conf) }),
  );
  const deckConfigs = Object.values(
    JSON.parse(row.dconf) as Record<
      string,
      { id: number; name: string; new?: { perDay?: number; delays?: number[] }; rev?: { perDay?: number }; lapse?: { delays?: number[]; leechFails?: number } }
    >,
  ).map((c) => ({
    id: String(c.id),
    name: c.name,
    newPerDay: c.new?.perDay ?? null,
    reviewsPerDay: c.rev?.perDay ?? null,
    learnSteps: c.new?.delays ?? [],
    relearnSteps: c.lapse?.delays ?? [],
    leechThreshold: c.lapse?.leechFails ?? null,
    fsrsParams: [],
  }));
  return { decks, deckConfigs };
}

/**
 * The newer media map: zstd protobuf `MediaEntries { repeated MediaEntry entries = 1 }`,
 * `MediaEntry { string name = 1; uint32 size = 2; bytes sha1 = 3; optional uint32
 * legacy_zip_filename = 255 }`. An entry's zip name is its index unless the legacy
 * field says otherwise; every media entry is itself zstd-compressed, and its
 * size and sha1 are checked here.
 */
function mediaNewer(get: (name: string) => Uint8Array | null): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const raw = get('media');
  if (!raw) return out;
  const entries = pbFields(zstd(raw, 'the media map')).filter((f) => f.field === 1 && f.bytes);
  entries.forEach((entry, index) => {
    const pb = pbFields(entry.bytes!);
    const name = pbString(pb, 1);
    const size = pbFirst(pb, 2)?.value;
    const sha1 = pbFirst(pb, 3)?.bytes;
    const zipName = String(pbFirst(pb, 255)?.value ?? index);
    const stored = get(zipName);
    if (!name || !stored) throw new DeckFileError(`the media map names ${name || '(no name)'} but the file is missing`);
    const bytes = zstd(stored, `media ${name}`);
    if (size != null && bytes.length !== size) throw new DeckFileError(`media ${name} is not the size the map says`);
    if (sha1) {
      const got = new Bun.CryptoHasher('sha1').update(bytes).digest('hex');
      if (got !== Buffer.from(sha1).toString('hex')) throw new DeckFileError(`media ${name} does not match its checksum`);
    }
    out.set(name, bytes);
  });
  return out;
}

/** The older media map: JSON `{"0": "name.jpg"}`, files stored raw. */
function mediaOlder(get: (name: string) => Uint8Array | null): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const raw = get('media');
  if (!raw) return out;
  const map = JSON.parse(new TextDecoder().decode(raw)) as Record<string, string>;
  for (const [zipName, name] of Object.entries(map)) {
    const bytes = get(zipName);
    if (!bytes) throw new DeckFileError(`the media map names ${name} but the file is missing`);
    out.set(name, bytes);
  }
  return out;
}

// ── a hand-written protobuf reader (varints, lengths, fixed32) ───────────────

export type PbField = { field: number; wire: number; value?: number; bytes?: Uint8Array };

/** Reads one protobuf message into its fields, in order. Unknown wire types throw. */
export function pbFields(buf: Uint8Array | null | undefined): PbField[] {
  const out: PbField[] = [];
  if (!buf) return out;
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let at = 0;
  const varint = (): number => {
    let result = 0;
    let scale = 1;
    for (let i = 0; i < 10; i++) {
      if (at >= b.length) throw new DeckFileError('protobuf: varint runs past the end');
      const byte = b[at++]!;
      result += (byte & 0x7f) * scale;
      if ((byte & 0x80) === 0) return result;
      scale *= 128;
    }
    throw new DeckFileError('protobuf: varint too long');
  };
  while (at < b.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) out.push({ field, wire, value: varint() });
    else if (wire === 2) {
      const len = varint();
      if (at + len > b.length) throw new DeckFileError('protobuf: field runs past the end');
      out.push({ field, wire, bytes: b.subarray(at, at + len) });
      at += len;
    } else if (wire === 5) {
      if (at + 4 > b.length) throw new DeckFileError('protobuf: fixed32 runs past the end');
      out.push({ field, wire, bytes: b.subarray(at, at + 4) });
      at += 4;
    } else if (wire === 1) {
      if (at + 8 > b.length) throw new DeckFileError('protobuf: fixed64 runs past the end');
      out.push({ field, wire, bytes: b.subarray(at, at + 8) });
      at += 8;
    } else throw new DeckFileError(`protobuf: wire type ${wire}`);
  }
  return out;
}

function pbFirst(pb: PbField[], field: number): PbField | undefined {
  return pb.find((f) => f.field === field);
}

function pbString(pb: PbField[], field: number): string {
  const f = pbFirst(pb, field);
  return f?.bytes ? new TextDecoder().decode(f.bytes) : '';
}

/** Repeated floats, packed (one length field) or not (fixed32 fields). */
function pbFloats(pb: PbField[], field: number): number[] {
  const out: number[] = [];
  for (const f of pb) {
    if (f.field !== field || !f.bytes) continue;
    const view = new DataView(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength);
    for (let i = 0; i + 4 <= f.bytes.byteLength; i += 4) out.push(view.getFloat32(i, true));
  }
  return out;
}
