import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { collectExport, writeExport } from '../server/export.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { classifyMedia } from '../server/media.ts';
import { NOT_IN_THE_EXPORT, restore } from '../server/restore-drill.ts';
import { seedContent, seedUsers, userId } from '../server/seed.ts';
import { studySwitched } from '../server/modules/scriptorium/study/state.ts';
import { IMPLIED, STUDY_COLUMNS, type StudyTable } from '../server/modules/scriptorium/study/export.ts';
import {
  addDeckMember,
  insertAction,
  insertAnswer,
  insertCard,
  insertDeck,
  insertMeaningDraft,
  insertNote,
  insertParams,
  insertPileSave,
  insertVerse,
  markActionUndone,
  markAnswerUndone,
  pushUndo,
  putCardState,
  recordFinishedDay,
  saveOptionsImage,
  saveStateImage,
  setCardEmpty,
  setDeckOptions,
  setNoteMedia,
  setPersonLimit,
  type CardState,
  type DeckOptions,
} from '../server/modules/scriptorium/study/store.ts';
import { populateEveryModule } from './fixtures/every-module.ts';

// P11 of the Remembrall rebuilt to behave like Anki: the second
// card store goes out in the nightly export once the switch marker exists, and
// comes back from it by its own ids. Every database here is scratch; the
// family's `var/` and the committed `export/` are never opened.

const REPO = join(import.meta.dir, '..');
const roots: string[] = [];
const dbs: DB[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'burrow-remembrall-export-'));
  roots.push(root);
  return root;
}
function keep(db: DB): DB {
  dbs.push(db);
  return db;
}

const TODAY = '2026-11-20';
const AT = '2026-11-20T15:00:00.000Z';
const END_OF_TODAY = '2026-11-21T06:00:00.000Z';
/** A grown-up added through the Desk: an id that is not the restore's own did('user', slug). */
const GRANDMA = 'u_grandma_desk_7f3a';
const GONE = 'user_long_gone_c0ffee';

const png = (tail: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.from(tail)]);
const wav = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
  // 16 kHz, so its bytes (and id) differ from the every-module fixture's recording.
  0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x80, 0x3e, 0x00, 0x00, 0x80, 0x3e, 0x00, 0x00,
  0x01, 0x00, 0x08, 0x00, 0x64, 0x61, 0x74, 0x61, 0x00, 0x00, 0x00, 0x00,
]);

/** A media row with its bytes placed in the export folder, which `writeExport` adopts as the prior copy. */
function addMedia(db: DB, exportDir: string, bytes: Uint8Array): string {
  const type = classifyMedia(bytes)!;
  const id = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  db.query(
    `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(id, type.kind, type.mime, type.ext, bytes.byteLength, AT);
  mkdirSync(join(exportDir, 'media'), { recursive: true });
  writeFileSync(join(exportDir, 'media', `${id}.${type.ext}`), bytes);
  return id;
}

const OPTIONS = (over: Partial<DeckOptions> = {}): DeckOptions => ({
  presetName: 'Default',
  newPerDay: 5,
  reviewsPerDay: 200,
  learningSteps: [1, 10],
  relearningSteps: [10],
  leechThreshold: 8,
  leechAction: 'tag',
  desiredRetention: 0.9,
  buryNew: false,
  buryReviews: false,
  buryInterday: false,
  maxIntervalDays: 36500,
  weights: null,
  updatedBy: userId('Alex'),
  updatedAt: AT,
  ...over,
});

const NEW_STATE: CardState = {
  type: 0, due_at: null, due_day: null, interval_days: 0, stability: null, difficulty: null, step: 0,
  reps: 0, lapses: 0, last_review_at: null, last_review_day: null, suspended: 0, buried_on: null, buried_kind: null, leech: 0,
};

type Study = { picture: string; voice: string; cards: Record<string, string> };

function addGrandma(db: DB): void {
  db.query(
    `INSERT INTO users (id, slug, username, name, role, auth_kind, secret_hash, glyph, birthday, blurb, sort, created_at)
     VALUES (?, 'grandma', 'grandma.local', 'Grandma', 'member', 'password', NULL, '🧶', NULL, NULL, 70, ?)
     ON CONFLICT(id) DO NOTHING`,
  ).run(GRANDMA, AT);
}

/**
 * A switched house: the three decks, every new table holding rows (the two
 * transient ones too), people by their own ids and one by a Desk id, an answer
 * from someone since removed, an agent's answer, an undone answer and action.
 */
function populateStudy(db: DB, exportDir: string, { marker = true } = {}): Study {
  const alex = userId('Alex');
  const sam = userId('Sam');
  const maya = userId('Maya');
  const leo = userId('Leo');
  const nora = userId('Nora');
  addGrandma(db);
  const picture = addMedia(db, exportDir, png('a study verse picture'));
  const voice = addMedia(db, exportDir, wav);

  const verses = insertDeck(db, { name: 'Family Verses', kind: 'verses', sort: 0, createdBy: alex, at: AT });
  const catechism = insertDeck(db, { name: 'Catechism', kind: 'plain', sort: 1, createdBy: alex, at: AT });
  const recitation = insertDeck(db, { name: 'Recitation', kind: 'plain', sort: 2, createdBy: null, at: AT });
  setDeckOptions(db, verses.id, OPTIONS({ weights: [0.212, 1.2931, 2.3065, 8.2956, 6.4133] }));
  setDeckOptions(db, catechism.id, OPTIONS({ newPerDay: 3, buryNew: true, updatedBy: sam }));
  setDeckOptions(db, recitation.id, OPTIONS({ leechAction: 'suspend', desiredRetention: 0.85, updatedBy: null }));
  for (const person of [alex, sam, maya, leo, nora, GRANDMA]) addDeckMember(db, verses.id, person, alex, AT);
  for (const person of [alex, maya]) addDeckMember(db, catechism.id, person, sam, AT);
  addDeckMember(db, recitation.id, maya, null, AT);
  setPersonLimit(db, { deckId: verses.id, userId: nora, newPerDay: 2, setBy: sam, at: AT });
  setPersonLimit(db, { deckId: verses.id, userId: GRANDMA, newPerDay: 1, setBy: alex, at: AT });

  const psalm = insertVerse(db, {
    deckId: verses.id, reference: 'Psalms 23:1', text: 'The LORD is my shepherd; I shall not want.',
    position: 0, status: 'live', source: 'family-verses.apkg', createdBy: alex, at: AT,
  });
  const john = insertVerse(db, {
    deckId: verses.id, reference: 'John 3:16', text: 'For God so loved the world…',
    position: 1, status: 'live', source: null, createdBy: null, at: AT,
  });
  insertVerse(db, {
    deckId: verses.id, reference: 'Romans 8:1', text: 'There is therefore now no condemnation…',
    position: 2, status: 'waiting', source: 'burrow', createdBy: sam, at: AT,
  });

  const words = insertNote(db, {
    deckId: verses.id, verseId: psalm.id, kind: 'cloze', pileKind: 'words', place: 0, origin: 'family-verses.apkg:1001',
    fields: { Text: [{ t: 'The LORD is my ' }, { c: 1, t: 'shepherd' }, { t: '; I ' }, { c: 2, t: 'shall' }, { br: true }] },
    createdBy: alex, at: AT,
  });
  const whole = insertNote(db, {
    deckId: verses.id, verseId: psalm.id, kind: 'basic', pileKind: 'whole', place: 2, origin: 'family-verses.apkg:1002',
    fields: { Front: [{ t: 'Psalm 23:1' }, { img: picture }], Back: [{ b: [{ t: 'The LORD is my shepherd' }] }] },
    createdBy: alex, at: AT,
  });
  const reversed = insertNote(db, {
    deckId: verses.id, verseId: psalm.id, kind: 'basic_reversed', pileKind: 'reversed', place: 3, origin: 'built',
    fields: { Front: [{ t: 'Psalm 23:1' }], Back: [{ sound: voice }, { t: 'shepherd "quoted"\nsecond line' }] },
    createdBy: sam, at: AT,
  });
  const meaning = insertNote(db, {
    deckId: verses.id, verseId: psalm.id, kind: 'basic', pileKind: 'meaning', place: 4, origin: 'meaning-draft:md_1',
    fields: { Front: [{ t: 'Who is the shepherd?' }], Back: [{ t: 'The LORD' }] }, createdBy: alex, at: AT,
  });
  const johnWhole = insertNote(db, {
    deckId: verses.id, verseId: john.id, kind: 'basic', pileKind: 'whole', place: 2, origin: 'added',
    fields: { Front: [{ t: 'John 3:16' }], Back: [{ t: 'For God so loved the world' }] }, createdBy: GRANDMA, at: AT,
  });
  const q1 = insertNote(db, {
    deckId: catechism.id, verseId: null, kind: 'basic', pileKind: null, place: 0, origin: 'catechism.apkg:7',
    fields: { Front: [{ t: 'What is the chief end of man?' }], Back: [{ t: 'To glorify God.' }] }, createdBy: null, at: AT,
  });
  const q2 = insertNote(db, {
    deckId: catechism.id, verseId: null, kind: 'basic', pileKind: null, place: 1, origin: 'catechism.apkg:8',
    fields: { Front: [{ t: 'Who made you?' }], Back: [{ t: 'God.' }] }, createdBy: null, at: AT,
  });
  const part = insertNote(db, {
    deckId: recitation.id, verseId: null, kind: 'basic', pileKind: null, place: 0, origin: 'burrow:note_rec_1',
    fields: { Front: [{ t: 'Part 1' }], Back: [{ t: 'In the beginning…' }] }, createdBy: alex, at: AT,
  });
  db.query("UPDATE scriptorium_notes SET updated_by = ?, updated_at = '2026-11-20T16:00:00.000Z' WHERE id = ?").run(alex, whole.id);
  setNoteMedia(db, whole.id, [picture]);
  setNoteMedia(db, reversed.id, [voice]);

  const cards: Record<string, string> = {};
  for (const ord of [0, 1, 2]) cards[`words${ord}`] = insertCard(db, { noteId: words.id, ord, at: AT }).id;
  setCardEmpty(db, cards.words2!, true);
  cards.whole = insertCard(db, { noteId: whole.id, ord: 0, at: AT }).id;
  cards.rev0 = insertCard(db, { noteId: reversed.id, ord: 0, at: AT }).id;
  cards.rev1 = insertCard(db, { noteId: reversed.id, ord: 1, at: AT }).id;
  cards.meaning = insertCard(db, { noteId: meaning.id, ord: 0, at: AT }).id;
  cards.john = insertCard(db, { noteId: johnWhole.id, ord: 0, at: AT }).id;
  cards.q1 = insertCard(db, { noteId: q1.id, ord: 0, at: AT }).id;
  cards.q2 = insertCard(db, { noteId: q2.id, ord: 0, at: AT }).id;
  cards.part = insertCard(db, { noteId: part.id, ord: 0, at: AT }).id;

  const review = (due_day: string, interval_days: number, extra: Partial<CardState> = {}): CardState => ({
    ...NEW_STATE, type: 2, due_day, interval_days, stability: 3.1734, difficulty: 5.2, reps: 3,
    last_review_at: '2026-11-17T15:00:00.000Z', last_review_day: '2026-11-17', ...extra,
  });
  const learning = (due_at: string, step: number, type: 1 | 3 = 1): CardState => ({
    ...NEW_STATE, type, due_at, step, stability: 2.3065, difficulty: 2.118, reps: 1, lapses: type === 3 ? 1 : 0,
    last_review_at: AT, last_review_day: TODAY,
  });
  putCardState(db, cards.words0!, alex, review(TODAY, 3));
  putCardState(db, cards.words1!, alex, learning('2026-11-20T15:10:00.000Z', 1));
  putCardState(db, cards.whole!, alex, review('2026-11-19', 2, { stability: 2 }));
  putCardState(db, cards.words0!, maya, learning('2026-11-20T15:05:00.000Z', 0, 3));
  putCardState(db, cards.whole!, maya, review('2026-11-21', 1));
  putCardState(db, cards.q1!, maya, review(TODAY, 4, { leech: 1, lapses: 8 }));
  putCardState(db, cards.words0!, nora, review(TODAY, 6, { suspended: 1 }));
  putCardState(db, cards.words0!, leo, review(TODAY, 2, { buried_on: TODAY, buried_kind: 'manual' }));
  putCardState(db, cards.rev0!, leo, learning('2026-11-22T09:00:00.000Z', 1));
  putCardState(db, cards.words0!, GRANDMA, review('2026-11-18', 2));
  putCardState(db, cards.part!, maya, review(TODAY, 1));

  const answer = (n: number, card: string, user: string, by: string, actor: string, typeBefore: 0 | 1 | 2 | 3, day = TODAY) =>
    insertAnswer(db, {
      answerId: `ans-${n}`, cardId: card, userId: user, byUser: by, byActor: actor, rating: ((n % 4) + 1) as 1 | 2 | 3 | 4,
      typeBefore, typeAfter: 2, intervalBefore: 0, intervalAfter: n, stabilityAfter: 2.3065 + n / 1000,
      difficultyAfter: 2.118, dueAfter: `2026-11-${21 + n}`, answeredAt: `2026-11-20T14:0${n}:00.000Z`, day,
      durationMs: n % 2 ? 4200 + n : null, paramsId: n === 3 ? 'sparams_x' : null,
    }).row;
  answer(1, cards.words0!, alex, alex, `user:${alex}`, 0);
  answer(2, cards.words1!, alex, alex, `user:${alex}`, 0);
  const finishing = answer(3, cards.whole!, maya, maya, `user:${maya}`, 0);
  const undone = answer(4, cards.q1!, maya, sam, `user:${sam}`, 2);
  markAnswerUndone(db, undone.id, '2026-11-20T14:30:00.000Z');
  answer(5, cards.words0!, nora, alex, 'agent:tok_butler', 0);
  answer(6, cards.words0!, GRANDMA, GRANDMA, `user:${GRANDMA}`, 0, '2026-11-18');
  answer(7, cards.words0!, GONE, GONE, `user:${GONE}`, 2, '2026-11-19');
  answer(8, cards.rev0!, leo, leo, 'anon', 0);

  insertAction(db, {
    userId: leo, cardId: cards.words0!, deckId: null, kind: 'bury', byUser: leo, byActor: `user:${leo}`,
    day: TODAY, at: AT, detail: { siblings: false },
  });
  const changed = insertAction(db, {
    userId: sam, cardId: null, deckId: catechism.id, kind: 'options', byUser: sam, byActor: `user:${sam}`,
    day: TODAY, at: AT, detail: { newPerDay: [5, 3] },
  });
  markActionUndone(db, changed.id, '2026-11-20T15:30:00.000Z');
  insertAction(db, {
    userId: maya, cardId: null, deckId: recitation.id, kind: 'deck_start', byUser: alex, byActor: 'agent:tok_keeper',
    day: '2026-11-19', at: '2026-11-19T10:00:00.000Z', detail: null,
  });

  recordFinishedDay(db, { userId: maya, day: TODAY, kind: 'finished', answerRow: finishing.id, at: AT });
  recordFinishedDay(db, { userId: nora, day: '2026-11-19', kind: 'nothing_due', answerRow: null, at: '2026-11-19T07:00:00.000Z' });

  insertMeaningDraft(db, { id: 'md_waiting', verseId: john.id, question: 'Whom did God love?', answer: 'The world', origin: 'drafted', at: AT });
  insertMeaningDraft(db, { id: 'md_1', verseId: psalm.id, question: 'Who is the shepherd?', answer: 'The LORD', origin: 'burrow:note_q_1', at: AT });
  db.query(
    "UPDATE scriptorium_meaning_drafts SET status = 'approved', edited_by = ?, approved_by = ?, approved_at = ?, note_id = ? WHERE id = 'md_1'",
  ).run(sam, alex, AT, meaning.id);
  insertPileSave(db, { verseId: psalm.id, built: { words: [1, 2] }, saved: { words: [1] }, byUser: alex, at: AT });

  // The two transient kinds hold rows too: the export must leave them behind.
  insertParams(db, { userId: alex, deckId: verses.id, weights: [1, 2, 3], firstAnswerRow: 1, at: AT });
  const seq = pushUndo(db, { userId: alex, day: TODAY, kind: 'answer', answerRow: 1, actionRow: null, at: AT });
  saveStateImage(db, seq, cards.words0!, alex);
  saveOptionsImage(db, seq, verses.id);

  if (marker) {
    db.query(
      `INSERT INTO scriptorium_switch (id, switched_at, switched_by, code_commit, snapshot_sha256, counts)
       VALUES (1, '2026-11-15T09:00:00.000Z', ?, 'abc1234', ?, '{"decks":3,"notes":8}')`,
    ).run(alex, 'f'.repeat(64));
  }
  return { picture, voice, cards };
}

/** A fresh house with the old Remembrall seeded, then the switched study store. */
function switchedHouse(): { db: DB; dir: string; root: string; study: Study } {
  const root = scratch();
  const db = keep(openDb(join(root, 'live.sqlite'), allMigrations()));
  seedUsers(db);
  seedContent(db);
  const dir = join(root, 'export');
  const study = populateStudy(db, dir);
  return { db, dir, root, study };
}

/** Every table 014 adds that the export carries: asked of the database, never listed by hand. */
function durableStudyTables(db: DB): string[] {
  const all = db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'scriptorium\\_%' ESCAPE '\\' ORDER BY name")
    .all()
    .map((r) => r.name);
  return all.filter((t) => !(t in NOT_IN_THE_EXPORT));
}

/**
 * Every row of every durable study table, each value with its storage class,
 * person ids written as the person's name (a restore gives people its own ids),
 * in one order: a row compared whole, by what it says.
 */
function studyRows(db: DB): Record<string, string[]> {
  const names = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
  const person = (v: unknown) => {
    if (typeof v !== 'string') return v;
    if (names.has(v)) return `person:${names.get(v)}`;
    if (v.startsWith('user:') && names.has(v.slice(5))) return `actor:person:${names.get(v.slice(5))}`;
    return v;
  };
  const out: Record<string, string[]> = {};
  for (const table of durableStudyTables(db)) {
    const columns = db.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name);
    const select = columns.map((c) => `typeof("${c}") AS "t:${c}", "${c}" AS "v:${c}"`).join(', ');
    out[table] = db
      .query<Record<string, unknown>, []>(`SELECT ${select} FROM "${table}"`)
      .all()
      .map((row) => JSON.stringify(columns.map((c) => [c, row[`t:${c}`], person(row[`v:${c}`])])))
      .sort();
  }
  return out;
}

/**
 * The deck list's three numbers per (person, deck), read the way Anki's deck
 * list counts them: new cards the person has not met, under her new number
 * less the new cards she met today; learning cards due before the day ends;
 * review cards due today or before, under the reviews number. This is the
 * test's own reading; it reads every row those numbers are made of.
 */
function deckListNumbers(db: DB): Map<string, { new: number; learn: number; review: number }> {
  const members = db
    .query<{ deck_id: string; slug: string; user_id: string; name: string }, []>(
      `SELECT m.deck_id, d.slug, m.user_id, u.name FROM scriptorium_deck_members m
         JOIN scriptorium_decks d ON d.id = m.deck_id JOIN users u ON u.id = m.user_id`,
    )
    .all();
  const out = new Map<string, { new: number; learn: number; review: number }>();
  for (const m of members) {
    const options = db
      .query<{ new_per_day: number; reviews_per_day: number }, [string]>('SELECT new_per_day, reviews_per_day FROM scriptorium_deck_options WHERE deck_id = ?')
      .get(m.deck_id)!;
    const limit = db
      .query<{ new_per_day: number }, [string, string]>('SELECT new_per_day FROM scriptorium_person_limits WHERE deck_id = ? AND user_id = ?')
      .get(m.deck_id, m.user_id)?.new_per_day ?? options.new_per_day;
    const live = `FROM scriptorium_cards c JOIN scriptorium_notes n ON n.id = c.note_id
      LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
      LEFT JOIN scriptorium_card_state s ON s.card_id = c.id AND s.user_id = ?
      WHERE n.deck_id = ? AND c.empty = 0 AND (v.id IS NULL OR v.status = 'live')`;
    const count = (where: string) =>
      db.query<{ n: number }, [string, string]>(`SELECT COUNT(*) AS n ${live} AND ${where}`).get(m.user_id, m.deck_id)!.n;
    const answeredToday = (typeBefore: number) =>
      db
        .query<{ n: number }, [string, string, number]>(
          `SELECT COUNT(*) AS n FROM scriptorium_answers a JOIN scriptorium_cards c ON c.id = a.card_id
             JOIN scriptorium_notes n ON n.id = c.note_id
            WHERE a.user_id = ? AND n.deck_id = ? AND a.day = '${TODAY}' AND a.undone_at IS NULL AND a.type_before = ?`,
        )
        .get(m.user_id, m.deck_id, typeBefore)!.n;
    const usable = `s.suspended = 0 AND (s.buried_on IS NULL OR s.buried_on <> '${TODAY}')`;
    const unseen = count('s.card_id IS NULL');
    const learn = count(`s.type IN (1, 3) AND s.due_at <= '${END_OF_TODAY}' AND ${usable}`);
    const dueReviews = count(`s.type = 2 AND s.due_day <= '${TODAY}' AND ${usable}`);
    out.set(`${m.name} ${m.slug}`, {
      new: Math.min(unseen, Math.max(0, limit - answeredToday(0))),
      learn,
      review: Math.min(dueReviews, Math.max(0, options.reviews_per_day - answeredToday(2))),
    });
  }
  return out;
}

function exportedPaths(dir: string, under = ''): string[] {
  const root = join(dir, under);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? exportedPaths(dir, join(under, e.name)) : [join(under, e.name)],
  );
}

test('a nightly export restored to an empty Burrow gives every person the same deck list numbers', () => {
  const { db, dir, root } = switchedHouse();
  const live = deckListNumbers(db);
  // Audit the audit: the reading covers people on every deck, and each number is non-zero somewhere.
  expect(live.size).toBe(9);
  for (const k of ['new', 'learn', 'review'] as const) expect([...live.values()].some((n) => n[k] > 0), k).toBe(true);

  writeExport(db, dir);
  const target = join(root, 'restored.sqlite');
  restore(dir, target, join(root, 'restored-media'));
  const restored = keep(openDb(target, allMigrations()));

  expect(studySwitched(restored)).toBe(true);
  expect(Object.fromEntries(deckListNumbers(restored))).toEqual(Object.fromEntries(live));
});

test('every study row comes back by its own id, every value with its storage class', () => {
  const { db, dir, root } = switchedHouse();
  const before = studyRows(db);
  const tables = Object.keys(before);
  // 15 durable tables, and the fixture puts rows in every one of them.
  expect(tables).toHaveLength(15);
  for (const t of tables) expect(before[t]!.length, t).toBeGreaterThan(0);

  writeExport(db, dir);
  const target = join(root, 'restored.sqlite');
  restore(dir, target, join(root, 'restored-media'));
  const restored = keep(openDb(target, allMigrations()));

  expect(studyRows(restored)).toEqual(before);
  // A restore gives Grandma the restore's own id; her rows follow her by name.
  const grandma = restored.query<{ id: string }, []>("SELECT id FROM users WHERE name = 'Grandma'").get()!.id;
  expect(grandma).not.toBe(GRANDMA);
  expect(restored.query('SELECT 1 FROM scriptorium_deck_members WHERE user_id = ?').get(grandma)).not.toBeNull();
  expect(restored.query("SELECT by_actor FROM scriptorium_answers WHERE answer_id = 'ans-6'").get()).toEqual({ by_actor: `user:${grandma}` });
  // Someone no longer in the house keeps her answer, under the id it was written with.
  expect(restored.query("SELECT user_id, by_actor FROM scriptorium_answers WHERE answer_id = 'ans-7'").get()).toEqual({
    user_id: GONE,
    by_actor: `user:${GONE}`,
  });
  // The transient tables start empty, as Anki starts with nothing to undo.
  for (const t of ['scriptorium_undo', 'scriptorium_undo_state', 'scriptorium_undo_options', 'scriptorium_params']) {
    expect(restored.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n, t).toBe(0);
  }
  // The answer log keeps its numbering going: the next answer follows the last restored one.
  const last = restored.query<{ id: number }, []>('SELECT MAX(id) AS id FROM scriptorium_answers').get()!.id;
  const next = insertAnswer(restored, {
    answerId: 'ans-after', cardId: 'c', userId: grandma, byUser: grandma, byActor: `user:${grandma}`, rating: 3,
    typeBefore: 0, typeAfter: 1, intervalBefore: 0, intervalAfter: 0, stabilityAfter: 1, difficultyAfter: 1,
    dueAfter: AT, answeredAt: AT, day: TODAY, durationMs: null, paramsId: null,
  });
  expect(next.row.id).toBe(last + 1);
});

test("each girl's finished days and every schedule come back unchanged after a restore", () => {
  const { db, dir, root } = switchedHouse();
  const days = (d: DB) =>
    d.query(
      `SELECT u.name, f.day, f.kind, a.answer_id, f.at FROM scriptorium_finished_days f JOIN users u ON u.id = f.user_id
         LEFT JOIN scriptorium_answers a ON a.id = f.answer_row ORDER BY u.name, f.day`,
    ).all();
  const schedules = (d: DB) =>
    d.query(
      `SELECT u.name, s.* FROM scriptorium_card_state s JOIN users u ON u.id = s.user_id ORDER BY u.name, s.card_id`,
    ).all().map((r) => ({ ...(r as Record<string, unknown>), user_id: undefined }));
  const beforeDays = days(db);
  const beforeSchedules = schedules(db);
  expect(beforeDays).toHaveLength(2);
  expect(beforeSchedules).toHaveLength(11);

  writeExport(db, dir);
  const target = join(root, 'restored.sqlite');
  restore(dir, target, join(root, 'restored-media'));
  const restored = keep(openDb(target, allMigrations()));
  expect(days(restored)).toEqual(beforeDays);
  expect(schedules(restored)).toEqual(beforeSchedules);
  expect(restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM scriptorium_cards WHERE empty = 1').get()!.n).toBe(1);
});

test("the pictures and recordings the study notes name are in the export and load after a restore", () => {
  const { db, dir, root, study } = switchedHouse();
  writeExport(db, dir);
  const media = readdirSync(join(dir, 'media'));
  expect(media).toContain(`${study.picture}.png`);
  expect(media).toContain(`${study.voice}.wav`);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { media: string[] };
  expect(manifest.media).toContain(`media/${study.picture}.png`);
  expect(manifest.media).toContain(`media/${study.voice}.wav`);

  const target = join(root, 'restored.sqlite');
  const mediaDir = join(root, 'restored-media');
  restore(dir, target, mediaDir);
  const restored = keep(openDb(target, allMigrations()));
  for (const [id, ext] of [[study.picture, 'png'], [study.voice, 'wav']] as const) {
    expect(restored.query('SELECT ext FROM media WHERE id = ?').get(id)).toEqual({ ext });
    const bytes = readFileSync(join(mediaDir, `${id}.${ext}`));
    expect(new Bun.CryptoHasher('sha256').update(bytes).digest('hex')).toBe(id);
  }
});

test('before the switch the nightly export is byte-identical and writes no scriptorium/study file', () => {
  const root = scratch();
  const db = keep(openDb(join(root, 'live.sqlite'), allMigrations()));
  seedUsers(db);
  seedContent(db);
  addGrandma(db);
  const files = (d: DB, prior: string) =>
    Object.fromEntries(
      collectExport(d, MODULES, prior).map((f) => {
        let text = f.content ?? Buffer.from(f.bytes!).toString('base64');
        if (f.path === 'manifest.json') text = text.replace(/"exported_at": "[^"]*"/, '"exported_at": "-"');
        return [f.path, text];
      }),
    );
  const dir = join(root, 'export');
  const empty = files(db, dir);
  // The store fully built, as the switch's transaction leaves it, but no marker.
  populateStudy(db, dir, { marker: false });
  expect(studySwitched(db)).toBe(false);
  const built = files(db, dir);

  expect(Object.keys(built).filter((p) => p.startsWith('scriptorium/study/'))).toEqual([]);
  expect(Object.keys(built).filter((p) => p.startsWith('media/'))).toEqual(Object.keys(empty).filter((p) => p.startsWith('media/')));
  expect(built).toEqual(empty);
});

test('the study export holds exactly its named files, one deck file per deck, and a human page per deck', () => {
  const { db, dir } = switchedHouse();
  writeExport(db, dir);
  expect(exportedPaths(dir, 'scriptorium/study').sort()).toEqual([
    'scriptorium/study/actions.json',
    'scriptorium/study/answers.json',
    'scriptorium/study/catechism.md',
    'scriptorium/study/catechism.notes.json',
    'scriptorium/study/decks.json',
    'scriptorium/study/family-verses.md',
    'scriptorium/study/family-verses.notes.json',
    'scriptorium/study/family-verses.verses.json',
    'scriptorium/study/finished-days.json',
    'scriptorium/study/meaning-drafts.json',
    'scriptorium/study/pile-saves.json',
    'scriptorium/study/recitation.md',
    'scriptorium/study/recitation.notes.json',
    'scriptorium/study/schedules.json',
    'scriptorium/study/switch.json',
  ]);
  const page = readFileSync(join(dir, 'scriptorium/study/family-verses.md'), 'utf8');
  expect(page).toContain('# Family Verses');
  expect(page).toContain('## Psalms 23:1');
  expect(page).toContain('The LORD is my shepherd; I shall not want.');
  expect(page).toContain('shepherd "quoted" second line');
  // People go out by name, never by id, and nothing secret goes out at all.
  const answers = readFileSync(join(dir, 'scriptorium/study/answers.json'), 'utf8');
  expect(answers).toContain('"person:Grandma"');
  expect(answers).not.toContain(GRANDMA);
  for (const path of exportedPaths(dir, 'scriptorium/study')) {
    const text = readFileSync(join(dir, path), 'utf8');
    expect(text, path).not.toMatch(/\$(argon2|pbkdf2)/);
    expect(text, path).not.toContain(userId('Maya'));
  }
});

test('the restore installs the switch marker last, after the old record and every study row', () => {
  const { db, dir, root } = switchedHouse();
  writeExport(db, dir);
  // A stand-in for the record freeze (P10a): writes to the old record or the
  // new store refuse once the marker exists. A restore that wrote the marker
  // any earlier than last would be refused here.
  const guarded = ['notes', 'cards', 'review_state', 'reviews', 'scriptorium_decks', 'scriptorium_notes', 'scriptorium_cards',
    'scriptorium_card_state', 'scriptorium_answers', 'scriptorium_actions', 'scriptorium_finished_days', 'scriptorium_meaning_drafts'];
  const freeze = {
    name: 'zz_test/after_marker.sql',
    afterTables: true as const,
    sql: guarded
      .map((t) => `CREATE TRIGGER zz_after_marker_${t} BEFORE INSERT ON ${t}
         WHEN EXISTS (SELECT 1 FROM scriptorium_switch) BEGIN SELECT RAISE(ABORT, 'written after the marker: ${t}'); END;`)
      .join('\n'),
  };
  const target = join(root, 'restored.sqlite');
  restore(dir, target, join(root, 'restored-media'), [...allMigrations(), freeze]);
  const restored = keep(openDb(target, [...allMigrations(), freeze]));
  expect(studySwitched(restored)).toBe(true);
  expect(restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM scriptorium_answers').get()!.n).toBe(8);
});

test('a damaged study export refuses the restore and leaves no Remembrall row', () => {
  const cases: [string, (dir: string) => void][] = [
    ['a missing file', (dir) => rmSync(join(dir, 'scriptorium/study/schedules.json'))],
    ['an unknown file', (dir) => writeFileSync(join(dir, 'scriptorium/study/extra.json'), '[]\n')],
    ['a person nobody is', (dir) => {
      const path = join(dir, 'scriptorium/study/finished-days.json');
      writeFileSync(path, readFileSync(path, 'utf8').replace('"person:Maya"', '"person:Nobody"'));
    }],
    ['a row with a field too many', (dir) => {
      const path = join(dir, 'scriptorium/study/pile-saves.json');
      const rows = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>[];
      rows[0]!.extra = 1;
      writeFileSync(path, JSON.stringify(rows, null, 2) + '\n');
    }],
    ['a number written as text', (dir) => {
      const path = join(dir, 'scriptorium/study/schedules.json');
      const rows = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>[];
      rows[0]!.reps = '3';
      writeFileSync(path, JSON.stringify(rows, null, 2) + '\n');
    }],
    ['no switch file beside the rest', (dir) => rmSync(join(dir, 'scriptorium/study/switch.json'))],
  ];
  for (const [label, damage] of cases) {
    const { db, dir, root } = switchedHouse();
    writeExport(db, dir);
    damage(dir);
    const target = join(root, 'restored.sqlite');
    expect(() => restore(dir, target, join(root, 'restored-media')), label).toThrow(/scriptorium\/study/);
    const restored = keep(openDb(target, allMigrations()));
    for (const t of ['notes', 'scriptorium_decks', 'scriptorium_switch']) {
      expect(restored.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n, `${label}: ${t}`).toBe(0);
    }
  }
});

test('the export names every column of every table it carries, and no table it leaves out', () => {
  const db = keep(openDb(':memory:', allMigrations()));
  const carried = durableStudyTables(db);
  expect(carried.length).toBe(15);
  expect(Object.keys(STUDY_COLUMNS).sort()).toEqual(carried);
  for (const table of carried) {
    const columns = db.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name);
    const named = [...(IMPLIED[table as StudyTable] ?? []), ...STUDY_COLUMNS[table as StudyTable].map((c) => c.name)];
    expect(named.sort(), table).toEqual(columns.sort());
  }
});

function spawn(script: string, dir: string, env: Record<string, string> = {}): { exitCode: number; out: string } {
  const run = Bun.spawnSync([process.execPath, join(REPO, 'server', script), dir], {
    cwd: REPO,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 180_000,
  });
  return { exitCode: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

test('a switched house with every module comes back byte-identical through the round trip and passes the restore drill', () => {
  const root = scratch();
  const live = join(root, 'live.sqlite');
  const dir = join(root, 'export');
  const db = openDb(live, allMigrations());
  try {
    populateEveryModule(db, dir);
    populateStudy(db, dir);
    writeExport(db, dir);
  } finally {
    db.close();
  }
  expect(exportedPaths(dir, 'scriptorium/study').length).toBe(15);

  const round = spawn('roundtrip.ts', dir);
  expect(round.out.split('\n').filter((l) => l.startsWith('✗'))).toEqual([]);
  expect(round.out).toContain('ROUND TRIP PASSED');
  expect(round.exitCode).toBe(0);

  const drill = spawn('restore-drill.ts', dir, { BURROW_DB: live, BURROW_MEDIA: join(root, 'live-media') });
  for (const t of ['scriptorium_answers', 'scriptorium_card_state', 'scriptorium_finished_days', 'scriptorium_switch']) {
    expect(drill.out, t).toMatch(new RegExp(`^\\s*${t}\\b.*✓`, 'm'));
  }
  expect(drill.out).toContain('RESTORE DRILL PASSED');
  expect(drill.exitCode).toBe(0);
}, 300_000);
