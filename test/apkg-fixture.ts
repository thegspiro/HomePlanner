import { Database } from 'bun:sqlite';
import { deflateRawSync } from 'node:zlib';

/**
 * Builds small Anki deck files (`.apkg`) in memory for the Remembrall's deck
 * file tests , in either of the two formats the family's files
 * use. Only the columns `study/apkg.ts` reads are filled. Nothing is written
 * to disk unless a test writes the returned bytes itself.
 */

export type FixtureNoteType = {
  id: string;
  name: string;
  cloze: boolean;
  fields: string[];
  templates: { name: string; qfmt: string; afmt: string }[];
};

export type FixtureNote = { id: string; mid: string; fields: string[]; tags?: string[] };
/**
 * A card's schedule in Anki's own columns. Without one the card is new (type 0, queue 0) and `due`
 * is its position, as before.
 */
export type FixtureSchedule = {
  type: number;
  queue: number;
  due: number;
  ivl: number;
  factor?: number;
  reps: number;
  lapses: number;
  odid?: number;
  /** The card's `data` JSON, where Anki keeps FSRS's memory state (`{"s":…,"d":…,"dr":…}`). */
  data?: string;
};
export type FixtureCard = { id: string; nid: string; ord: number; due?: number; schedule?: FixtureSchedule };
/** One review-log line, in Anki's own columns. */
export type FixtureReview = { id: number; cid: string; ease: number; ivl: number; lastIvl: number; factor?: number; time: number; type: number };

export type FixtureDeck = {
  format?: 'newer' | 'older';
  noteTypes: FixtureNoteType[];
  notes: FixtureNote[];
  cards: FixtureCard[];
  media?: Record<string, Uint8Array>;
  /** Extra zip entries, stored as given (for odd names). */
  extra?: Record<string, Uint8Array>;
  /** Corrupt the newer media map's checksum of this name. */
  wrongSha1?: string;
  /** The collection's first day as Anki stores it (`col.crt`, seconds); 2015-01-17 04:00 Central by default. */
  crt?: number;
  /** The review log (`revlog`), empty by default. */
  reviews?: FixtureReview[];
};

/** Alex's own collection's `crt`: 2015-01-17 04:00 America/Chicago. */
export const FIXTURE_CRT = 1421488800;

export const STOCK_BASIC: FixtureNoteType = {
  id: '1421522205106',
  name: 'Basic',
  cloze: false,
  fields: ['Front', 'Back'],
  templates: [{ name: 'Card 1', qfmt: '{{Front}}\n', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' }],
};

export const STOCK_REVERSED: FixtureNoteType = {
  id: '1421522205102',
  name: 'Basic (optional reversed card)',
  cloze: false,
  fields: ['Front', 'Back', 'Add Reverse'],
  templates: [
    { name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}' },
    { name: 'Card 2', qfmt: '{{#Add Reverse}}{{Back}}{{/Add Reverse}}', afmt: '{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}' },
  ],
};

export const STOCK_CLOZE: FixtureNoteType = {
  id: '1421522205101',
  name: 'Cloze',
  cloze: true,
  fields: ['Text', 'Extra'],
  templates: [{ name: 'Cloze', qfmt: '{{cloze:Text}}', afmt: '{{cloze:Text}}<br>\n{{Extra}}' }],
};

// ── protobuf, by hand ────────────────────────────────────────────────────────

function varint(n: number): number[] {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
  return out;
}
const enc = new TextEncoder();
function pbVarint(field: number, n: number): number[] {
  return [...varint(field * 8), ...varint(n)];
}
function pbBytes(field: number, b: Uint8Array | number[]): number[] {
  return [...varint(field * 8 + 2), ...varint(b.length), ...b];
}
function pbString(field: number, s: string): number[] {
  return pbBytes(field, enc.encode(s));
}
function pbFloats(field: number, xs: number[]): number[] {
  const b = new Uint8Array(xs.length * 4);
  const v = new DataView(b.buffer);
  xs.forEach((x, i) => v.setFloat32(i * 4, x, true));
  return pbBytes(field, b);
}

// ── the zip ──────────────────────────────────────────────────────────────────

export function zip(entries: [string, Uint8Array][], method: 0 | 8 = 8): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const body = method === 8 ? new Uint8Array(deflateRawSync(data)) : data;
    const crc = Bun.hash.crc32(data) >>> 0;
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    parts.push(local, body);
    central.push(cd);
    offset += local.length + body.length;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ── the collection ───────────────────────────────────────────────────────────

function collection(deck: FixtureDeck): Uint8Array {
  const db = new Database(':memory:');
  const newer = (deck.format ?? 'newer') === 'newer';
  // Anki's own columns for the collection row, the cards and the review log.
  db.exec(`
    CREATE TABLE notes (id INTEGER PRIMARY KEY, mid INTEGER, tags TEXT, flds TEXT);
    CREATE TABLE cards (id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL, ord integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL, queue integer NOT NULL, due integer NOT NULL, ivl integer NOT NULL, factor integer NOT NULL, reps integer NOT NULL, lapses integer NOT NULL, left integer NOT NULL, odue integer NOT NULL, odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
    CREATE TABLE revlog (id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL, ease integer NOT NULL, ivl integer NOT NULL, lastIvl integer NOT NULL, factor integer NOT NULL, time integer NOT NULL, type integer NOT NULL);
    CREATE TABLE col (id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL, models text NOT NULL, decks text NOT NULL, dconf text NOT NULL);
  `);
  if (newer) {
    // Anki's own schema for these tables (as in a real Anki 23+ export): fields and templates are
    // WITHOUT ROWID, and the name columns use Anki's `unicase` collation, which no SQLite outside
    // Anki defines. The tables are made with `COLLATE  NOCASE` and the schema text is then changed to
    // `unicase`, exactly as the real file stores it (a reader must cope with the missing collation).
    db.exec(`
      CREATE TABLE notetypes (id integer NOT NULL PRIMARY KEY, name text NOT NULL COLLATE  NOCASE, mtime_secs integer NOT NULL DEFAULT 0, usn integer NOT NULL DEFAULT 0, config blob NOT NULL);
      CREATE UNIQUE INDEX idx_notetypes_name ON notetypes (name);
      CREATE TABLE fields (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL COLLATE  NOCASE, config blob NOT NULL, PRIMARY KEY (ntid, ord)) without rowid;
      CREATE UNIQUE INDEX idx_fields_name_ntid ON fields (name, ntid);
      CREATE TABLE templates (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL COLLATE  NOCASE, mtime_secs integer NOT NULL DEFAULT 0, usn integer NOT NULL DEFAULT 0, config blob NOT NULL, PRIMARY KEY (ntid, ord)) without rowid;
      CREATE UNIQUE INDEX idx_templates_name_ntid ON templates (name, ntid);
      CREATE TABLE decks (id integer PRIMARY KEY NOT NULL, name text NOT NULL COLLATE  NOCASE, mtime_secs integer NOT NULL DEFAULT 0, usn integer NOT NULL DEFAULT 0, kind blob NOT NULL);
      CREATE UNIQUE INDEX idx_decks_name ON decks (name);
      CREATE TABLE deck_config (id integer PRIMARY KEY NOT NULL, name text NOT NULL COLLATE  NOCASE, config blob NOT NULL);
    `);
    for (const t of deck.noteTypes) {
      db.query('INSERT INTO notetypes (id, name, config) VALUES (?, ?, ?)').run(t.id, t.name, new Uint8Array(pbVarint(1, t.cloze ? 1 : 0)));
      t.fields.forEach((f, ord) => db.query('INSERT INTO fields (ntid, ord, name, config) VALUES (?, ?, ?, ?)').run(t.id, ord, f, new Uint8Array()));
      t.templates.forEach((x, ord) =>
        db.query('INSERT INTO templates (ntid, ord, name, config) VALUES (?, ?, ?, ?)').run(t.id, ord, x.name, new Uint8Array([...pbString(1, x.qfmt), ...pbString(2, x.afmt)])),
      );
    }
    db.query('INSERT INTO decks (id, name, kind) VALUES (?, ?, ?)').run(1700000000000, 'Fixture', new Uint8Array(pbBytes(1, pbVarint(1, 1700000000001))));
    db.query('INSERT INTO deck_config (id, name, config) VALUES (?, ?, ?)').run(
      1700000000001,
      'Fixture options',
      new Uint8Array([...pbFloats(1, [1, 10]), ...pbFloats(2, [10]), ...pbVarint(9, 5), ...pbVarint(10, 200), ...pbVarint(22, 8)]),
    );
    db.query("INSERT INTO col (id, crt, mod, models, decks, dconf) VALUES (1, ?, 0, '', '', '')").run(deck.crt ?? FIXTURE_CRT);
  } else {
    const models = Object.fromEntries(
      deck.noteTypes.map((t) => [
        t.id,
        {
          id: Number(t.id),
          name: t.name,
          type: t.cloze ? 1 : 0,
          flds: t.fields.map((name, ord) => ({ name, ord })),
          tmpls: t.templates.map((x, ord) => ({ ...x, ord })),
        },
      ]),
    );
    db.query('INSERT INTO col (id, crt, mod, models, decks, dconf) VALUES (1, ?, 0, ?, ?, ?)').run(
      deck.crt ?? FIXTURE_CRT,
      JSON.stringify(models),
      JSON.stringify({ 1: { id: 1, name: 'Default', conf: 1 } }),
      JSON.stringify({ 1: { id: 1, name: 'Default', new: { perDay: 20, delays: [1, 10] }, rev: { perDay: 200 }, lapse: { delays: [10], leechFails: 8 } } }),
    );
  }
  for (const n of deck.notes) db.query('INSERT INTO notes VALUES (?, ?, ?, ?)').run(n.id, n.mid, ` ${(n.tags ?? []).join(' ')} `, n.fields.join('\x1f'));
  deck.cards.forEach((c, i) => {
    const s = c.schedule ?? { type: 0, queue: 0, due: c.due ?? i + 1, ivl: 0, factor: 0, reps: 0, lapses: 0, data: '' };
    db.query(
      `INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data)
       VALUES (?, ?, 1700000000000, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0, ?)`,
    ).run(c.id, c.nid, c.ord, s.type, s.queue, s.due, s.ivl, s.factor ?? 2500, s.reps, s.lapses, s.odid ?? 0, s.data ?? '');
  });
  for (const r of deck.reviews ?? []) {
    db.query('INSERT INTO revlog (id, cid, usn, ease, ivl, lastIvl, factor, time, type) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)').run(
      r.id,
      r.cid,
      r.ease,
      r.ivl,
      r.lastIvl,
      r.factor ?? 0,
      r.time,
      r.type,
    );
  }
  const bytes = new Uint8Array(db.serialize());
  if (newer) {
    // `COLLATE  NOCASE` (two spaces) and `COLLATE unicase` are the same length, so the schema text
    // is changed in place, byte for byte (SQLite forbids writable_schema in defensive mode). The
    // fixture's whole schema is on page 1, and only page 1 is touched: a card may say either phrase.
    const from = new TextEncoder().encode('COLLATE  NOCASE');
    const to = new TextEncoder().encode('COLLATE unicase');
    const pageSize = (bytes[16]! << 8) | bytes[17]!;
    let swapped = 0;
    for (let i = bytes.indexOf(from[0]!); i !== -1 && i < pageSize - from.length; i = bytes.indexOf(from[0]!, i + 1)) {
      if (from.every((b, j) => bytes[i + j] === b)) { bytes.set(to, i); swapped += 1; }
    }
    if (swapped !== 5) throw new Error(`the fixture wrote unicase ${swapped} times, not 5`);
  }
  db.close();
  // Anki writes its collections in WAL mode; so does this fixture.
  bytes[18] = 2;
  bytes[19] = 2;
  return bytes;
}

/** A whole deck file. */
export function makeApkg(deck: FixtureDeck): Uint8Array {
  const newer = (deck.format ?? 'newer') === 'newer';
  const entries: [string, Uint8Array][] = [];
  const media = Object.entries(deck.media ?? {});
  if (newer) {
    entries.push(['collection.anki21b', new Uint8Array(Bun.zstdCompressSync(collection(deck)))]);
    entries.push(['collection.anki2', new Uint8Array(16)]);
    const map: number[] = [];
    media.forEach(([name, bytes], i) => {
      let sha1 = new Uint8Array(Buffer.from(new Bun.CryptoHasher('sha1').update(bytes).digest('hex'), 'hex'));
      if (deck.wrongSha1 === name) sha1 = sha1.map((b) => b ^ 0xff);
      map.push(...pbBytes(1, [...pbString(1, name), ...pbVarint(2, bytes.length), ...pbBytes(3, sha1)]));
      entries.push([String(i), new Uint8Array(Bun.zstdCompressSync(bytes))]);
    });
    entries.push(['media', new Uint8Array(Bun.zstdCompressSync(new Uint8Array(map)))]);
    entries.push(['meta', new Uint8Array([8, 3])]);
  } else {
    entries.push(['collection.anki21', collection(deck)]);
    const map: Record<string, string> = {};
    media.forEach(([name, bytes], i) => {
      map[String(i)] = name;
      entries.push([String(i), bytes]);
    });
    entries.push(['media', enc.encode(JSON.stringify(map))]);
  }
  for (const [name, bytes] of Object.entries(deck.extra ?? {})) entries.push([name, bytes]);
  return zip(entries);
}

/** The smallest files the Burrow accepts as a picture (PNG) and a recording (MP3, ID3). */
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
export const MP3 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 9, 8, 7]);
