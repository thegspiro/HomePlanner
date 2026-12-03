import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { countOf, NOT_IN_THE_EXPORT } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { studySwitched, switchRecord } from '../server/modules/scriptorium/study/state.ts';
import { deckIdentity } from '../server/modules/scriptorium/deck-identity.ts';
import {
  CARD_STATE_COLUMNS,
  DECK_OPTIONS_COLUMNS,
  PILE_PLACE,
  actionsOn,
  addDeckMember,
  answersOn,
  cardStateRaw,
  cardsOfNote,
  clearPersonLimit,
  deckMembers,
  deckOptionsRaw,
  decksFor,
  dropUndo,
  getAction,
  getAnswer,
  getAnswerRow,
  getCardState,
  getDeckBySlug,
  getDeckOptions,
  getFinishedDay,
  getMeaningDraft,
  getNote,
  getPersonLimit,
  insertAction,
  insertAnswer,
  insertCard,
  insertDeck,
  insertMeaningDraft,
  insertNote,
  insertParams,
  insertPileSave,
  insertVerse,
  latestParams,
  listDecks,
  listNotes,
  listVerses,
  markActionUndone,
  markAnswerUndone,
  meaningDrafts,
  noteMedia,
  notesOfVerse,
  pileSaves,
  pushUndo,
  putCardState,
  readOptionsImage,
  readStateImages,
  recordFinishedDay,
  referenceKey,
  removeDeckMember,
  restoreOptionsImage,
  restoreStateImage,
  saveOptionsImage,
  saveStateImage,
  setCardEmpty,
  setDeckOptions,
  setNoteMedia,
  setPersonLimit,
  setVersePosition,
  setVerseStatus,
  studyCardId,
  studyDeckIdentity,
  sweepUndo,
  undoSteps,
  updateNoteFields,
  verseByReference,
  type AnswerInput,
  type CardState,
  type DeckOptions,
} from '../server/modules/scriptorium/study/store.ts';
import { populateEveryModule } from './fixtures/every-module.ts';

// P3 of the Remembrall rebuilt to behave like Anki: the second card store's schema, dormant until
// the switch marker exists. The migration adds tables and alters nothing.

const MIGRATION = 'scriptorium/014_study.sql';

/** Every table 014 creates, in sqlite_master's BINARY name order. */
const NEW_TABLES = [
  'scriptorium_actions',
  'scriptorium_answers',
  'scriptorium_card_state',
  'scriptorium_cards',
  'scriptorium_deck_members',
  'scriptorium_deck_options',
  'scriptorium_decks',
  'scriptorium_finished_days',
  'scriptorium_meaning_drafts',
  'scriptorium_note_media',
  'scriptorium_notes',
  'scriptorium_params',
  'scriptorium_person_limits',
  'scriptorium_pile_saves',
  'scriptorium_switch',
  'scriptorium_undo',
  'scriptorium_undo_options',
  'scriptorium_undo_state',
  'scriptorium_verses',
];
const TRANSIENT = ['scriptorium_params', 'scriptorium_undo', 'scriptorium_undo_options', 'scriptorium_undo_state'];

const roots: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'burrow-remembrall-schema-'));
  roots.push(root);
  return root;
}

function keep<T extends Database>(db: T): T {
  dbs.push(db);
  return db;
}

type Master = { type: string; name: string; tbl_name: string; sql: string | null };
function master(db: Database): Master[] {
  return db
    .query<Master, []>("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
    .all();
}

function tableNames(db: Database): string[] {
  return db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
}

/**
 * Every row of a table as its storage class and exact value: integers as
 * their exact decimal text, reals as IEEE doubles, text as text, blobs as hex.
 * A changed byte, a changed storage class or a lost row all show.
 */
function dumpTable(db: Database, table: string): string[] {
  const columns = db
    .query<{ name: string }, []>(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => row.name);
  expect(columns.length).toBeGreaterThan(0);
  const select = columns
    .map((c) => `typeof("${c}"), CASE WHEN typeof("${c}") = 'integer' THEN CAST("${c}" AS TEXT) ELSE "${c}" END`)
    .join(', ');
  return (db.query(`SELECT ${select} FROM "${table}"`).values() as unknown[][])
    .map((row) =>
      JSON.stringify(row, (_key, value: unknown) =>
        value instanceof Uint8Array ? `blob:${Buffer.from(value).toString('hex')}` : value,
      ),
    )
    .sort();
}

function exportHashes(db: DB, dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of collectExport(db, MODULES, dir)) {
    let bytes: Uint8Array = file.bytes ?? Buffer.from(file.content ?? '', 'utf8');
    if (file.path === 'manifest.json') {
      const manifest = JSON.parse(Buffer.from(bytes).toString('utf8')) as Record<string, unknown>;
      manifest.exported_at = 'normalised';
      bytes = Buffer.from(JSON.stringify(manifest));
    }
    out[file.path] = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  }
  return out;
}

describe('014_study: the second card store, added beside the old record', () => {
  test('on a copy of a house holding old data, every new table is empty and every old row is byte-equal', () => {
    const root = scratch();
    const original = join(root, 'before-014.sqlite');
    const exportDir = join(root, 'export');

    // The house as it stands today: every module populated, 014 not applied.
    const old = openDb(original, allMigrations().filter((m) => m.name !== MIGRATION));
    populateEveryModule(old, exportDir);
    expect(old.query('SELECT COUNT(*) AS n FROM reviews').get()).not.toEqual({ n: 0 });
    expect(old.query('SELECT COUNT(*) AS n FROM notes').get()).not.toEqual({ n: 0 });
    const exportBefore = exportHashes(old, exportDir);
    old.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    old.close();

    const copy = join(root, 'copy.sqlite');
    copyFileSync(original, copy);

    // The original, untouched, read without running any migration.
    const before = keep(new Database(original, { readonly: true }));
    const oldTables = tableNames(before);
    // Audit the audit: a dump over no tables would pass looking at nothing.
    expect(oldTables.length).toBeGreaterThan(50);
    for (const t of NEW_TABLES) expect(oldTables).not.toContain(t);

    const migrated = keep(openDb(copy, allMigrations()));
    const afterTables = tableNames(migrated);

    // Exactly the planned tables were added, and each is empty.
    expect(afterTables.filter((t) => !oldTables.includes(t))).toEqual(NEW_TABLES);
    for (const t of NEW_TABLES) {
      expect(migrated.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM "${t}"`).get()!.n).toBe(0);
    }

    // Every old table: same rows, byte for byte. The ledger gains one line.
    let compared = 0;
    for (const t of oldTables) {
      if (t === '_migrations') continue;
      expect(dumpTable(migrated, t), t).toEqual(dumpTable(before, t));
      compared++;
    }
    expect(compared).toBe(oldTables.length - 1);
    const ledgerBefore = dumpTable(before, '_migrations');
    const ledgerAfter = dumpTable(migrated, '_migrations');
    expect(ledgerAfter.filter((row) => !ledgerBefore.includes(row))).toHaveLength(1);
    expect(ledgerBefore.every((row) => ledgerAfter.includes(row))).toBe(true);
    expect(migrated.query('SELECT name FROM _migrations WHERE name = ?').get(MIGRATION)).toEqual({ name: MIGRATION });

    // No existing schema object changed; every new one is the study store's.
    const oldMaster = master(before);
    const newMaster = master(migrated);
    for (const entry of oldMaster) expect(newMaster).toContainEqual(entry);
    const added = newMaster.filter((e) => !oldMaster.some((o) => o.type === e.type && o.name === e.name));
    expect(added.length).toBeGreaterThan(NEW_TABLES.length);
    for (const entry of added) {
      expect(entry.tbl_name.startsWith('scriptorium_'), entry.name).toBe(true);
      expect(NEW_TABLES).toContain(entry.tbl_name);
    }

    // The nightly export is byte-identical before the switch.
    const exportAfter = exportHashes(migrated, exportDir);
    expect(Object.keys(exportBefore).length).toBeGreaterThan(10);
    expect(exportAfter).toEqual(exportBefore);
    expect(studySwitched(migrated)).toBe(false);
  }, 120_000);

  test('opening twice applies 014 once and changes nothing the second time', () => {
    const path = join(scratch(), 'twice.sqlite');
    const first = openDb(path, allMigrations());
    const ledger = dumpTable(first, '_migrations');
    const schema = master(first);
    first.close();
    const second = keep(openDb(path, allMigrations()));
    expect(dumpTable(second, '_migrations')).toEqual(ledger);
    expect(master(second)).toEqual(schema);
  });
});

function answer(overrides: Partial<AnswerInput> = {}): AnswerInput {
  return {
    answerId: 'answer-1',
    cardId: 'card2_probe',
    userId: userId('Nora'),
    byUser: userId('Nora'),
    byActor: `user:${userId('Nora')}`,
    rating: 3,
    typeBefore: 0,
    typeAfter: 1,
    intervalBefore: 0,
    intervalAfter: 0,
    stabilityAfter: 2.3065,
    difficultyAfter: 5.1,
    dueAfter: '2026-11-14T15:10:00.000Z',
    answeredAt: '2026-11-14T15:00:00.000Z',
    day: '2026-11-14',
    durationMs: 4200,
    paramsId: null,
    ...overrides,
  };
}

function freshDb(): DB {
  const db = keep(openDb(':memory:', allMigrations()));
  seedUsers(db);
  return db;
}

describe('scriptorium_answers is append-only', () => {
  test('a DELETE is refused', () => {
    const db = freshDb();
    insertAnswer(db, answer());
    expect(() => db.query('DELETE FROM scriptorium_answers').run()).toThrow(/append-only/);
    expect(() => db.query("DELETE FROM scriptorium_answers WHERE answer_id = 'answer-1'").run()).toThrow(/append-only/);
    expect(db.query('SELECT COUNT(*) AS n FROM scriptorium_answers').get()).toEqual({ n: 1 });
  });

  test('every column but undone_at refuses an UPDATE, and undone_at moves only from NULL to a value, once', () => {
    const db = freshDb();
    const row = insertAnswer(db, answer()).row;
    const columns = db
      .query<{ name: string; type: string }, []>('PRAGMA table_info(scriptorium_answers)')
      .all();
    expect(columns.length).toBe(19);
    const original = dumpTable(db, 'scriptorium_answers');
    for (const { name, type } of columns) {
      if (name === 'undone_at') continue;
      const value = type.startsWith('INTEGER') || type === 'REAL' ? 999 : "'changed'";
      expect(() => db.query(`UPDATE scriptorium_answers SET "${name}" = ${value}`).run(), name).toThrow(/append-only/);
      expect(() => db.query(`UPDATE scriptorium_answers SET "${name}" = NULL`).run(), name).toThrow();
    }
    // Setting undone_at does not carry another change in with it.
    expect(() =>
      db.query("UPDATE scriptorium_answers SET rating = 4, undone_at = '2026-11-14T15:01:00.000Z'").run(),
    ).toThrow(/append-only/);
    expect(dumpTable(db, 'scriptorium_answers')).toEqual(original);

    db.query("UPDATE scriptorium_answers SET undone_at = '2026-11-14T15:01:00.000Z' WHERE id = ?").run(row.id);
    expect(getAnswer(db, 'answer-1')!.undone_at).toBe('2026-11-14T15:01:00.000Z');
    expect(() => db.query("UPDATE scriptorium_answers SET undone_at = '2026-11-14T15:02:00.000Z'").run()).toThrow(/append-only/);
    expect(() => db.query('UPDATE scriptorium_answers SET undone_at = NULL').run()).toThrow(/append-only/);
    expect(getAnswer(db, 'answer-1')!.undone_at).toBe('2026-11-14T15:01:00.000Z');
  });

  test('the update guard names every column, so a column added later cannot slip past it', () => {
    const db = freshDb();
    const sql = db
      .query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'scriptorium_answers_no_update'")
      .get()!.sql;
    const columns = db
      .query<{ name: string }, []>('PRAGMA table_info(scriptorium_answers)')
      .all()
      .map((c) => c.name)
      .filter((c) => c !== 'undone_at');
    expect(columns.length).toBe(18);
    for (const c of columns) expect(sql, c).toContain(`NEW.${c} IS OLD.${c}`);
  });

  test('INSERT OR REPLACE cannot overwrite an answer through its id or its answer id', () => {
    const db = freshDb();
    const row = insertAnswer(db, answer()).row;
    const original = dumpTable(db, 'scriptorium_answers');
    const replace = (id: number | null, answerId: string) =>
      db
        .query(
          `INSERT OR REPLACE INTO scriptorium_answers (id, answer_id, card_id, user_id, by_user, by_actor, rating,
             type_before, type_after, interval_before, interval_after, stability_after, difficulty_after, due_after,
             answered_at, day) VALUES (?, ?, 'other', 'other', 'other', 'other', 1, 0, 1, 0, 0, 1, 1, 'x', 'x', 'x')`,
        )
        .run(id, answerId);
    expect(() => replace(null, 'answer-1')).toThrow(/append-only/);
    expect(() => replace(row.id, 'answer-2')).toThrow(/append-only/);
    expect(() =>
      db.query("INSERT INTO scriptorium_answers (answer_id, card_id, user_id, by_user, by_actor, rating, type_before, type_after, interval_before, interval_after, stability_after, difficulty_after, due_after, answered_at, day) VALUES ('answer-1','c','u','u','a',1,0,1,0,0,1,1,'x','x','x') ON CONFLICT(answer_id) DO UPDATE SET rating = 1").run(),
    ).toThrow(/append-only/);
    expect(dumpTable(db, 'scriptorium_answers')).toEqual(original);
  });

  test('the same answer id twice is one row; two ids are two rows however close together', () => {
    const db = freshDb();
    const first = insertAnswer(db, answer());
    const again = insertAnswer(db, answer({ answeredAt: '2026-11-14T15:00:00.500Z' }));
    expect(first.inserted).toBe(true);
    expect(again.inserted).toBe(false);
    expect(again.row).toEqual(first.row);
    const second = insertAnswer(db, answer({ answerId: 'answer-2', answeredAt: '2026-11-14T15:00:00.400Z' }));
    expect(second.inserted).toBe(true);
    expect(db.query('SELECT COUNT(*) AS n FROM scriptorium_answers').get()).toEqual({ n: 2 });
  });

  test('who pressed the button is stored apart from whose card it was', () => {
    const db = freshDb();
    const row = insertAnswer(
      db,
      answer({ byUser: userId('Alex'), byActor: 'agent:tok_probe' }),
    ).row;
    expect(row.user_id).toBe(userId('Nora'));
    expect(row.by_user).toBe(userId('Alex'));
    expect(row.by_actor).toBe('agent:tok_probe');
  });
});

describe('the switch marker', () => {
  test('studySwitched reads the marker live: absent table, no row, then the row', () => {
    const old = keep(openDb(':memory:', allMigrations().filter((m) => m.name !== MIGRATION)));
    expect(studySwitched(old)).toBe(false);
    expect(switchRecord(old)).toBeNull();

    const db = freshDb();
    expect(studySwitched(db)).toBe(false);
    db.query(
      `INSERT INTO scriptorium_switch (id, switched_at, switched_by, code_commit, snapshot_sha256, counts)
       VALUES (1, '2026-11-15T09:00:00.000Z', ?, 'abc1234', ?, '{"decks":4}')`,
    ).run(userId('Alex'), 'f'.repeat(64));
    expect(studySwitched(db)).toBe(true);
    expect(switchRecord(db)).toEqual({
      switched_at: '2026-11-15T09:00:00.000Z',
      switched_by: userId('Alex'),
      code_commit: 'abc1234',
      snapshot_sha256: 'f'.repeat(64),
      counts: { decks: 4 },
    });
    expect(() =>
      db.query(
        `INSERT INTO scriptorium_switch (id, switched_at, switched_by, code_commit, snapshot_sha256, counts)
         VALUES (2, 'x', 'x', 'x', 'x', '{}')`,
      ).run(),
    ).toThrow();
  });
});

describe('the store', () => {
  function deckWithCard(db: DB) {
    const alex = userId('Alex');
    const deck = insertDeck(db, { name: 'Family Verses', kind: 'verses', sort: 0, createdBy: alex, at: '2026-11-14T09:00:00.000Z' });
    expect(deck.id.startsWith('deck_')).toBe(true);
    const verse = insertVerse(db, {
      deckId: deck.id, reference: 'Psalms 46:10', text: 'Be still, and know that I am God.',
      position: 0, status: 'live', source: 'family-verses.apkg', createdBy: alex, at: '2026-11-14T09:00:00.000Z',
    });
    expect(verse.reference_key).toBe('Psalm 46:10');
    const note = insertNote(db, {
      id: 'note_probe', deckId: deck.id, verseId: verse.id, kind: 'cloze', fields: { text: [{ t: 'Be still' }] },
      pileKind: 'words', place: 0, origin: 'family-verses.apkg:1', createdBy: alex, at: '2026-11-14T09:00:00.000Z',
    });
    const card = insertCard(db, { noteId: note.id, ord: 0, at: '2026-11-14T09:00:00.000Z' });
    addDeckMember(db, deck.id, userId('Nora'), alex, '2026-11-14T09:00:00.000Z');
    return { deck, verse, note, card };
  }

  test('a verse reference is one per deck, by its normalised key', () => {
    const db = freshDb();
    const { deck } = deckWithCard(db);
    expect(() =>
      insertVerse(db, {
        deckId: deck.id, reference: 'Psalm 46:10', text: 'again', position: 1, status: 'waiting',
        source: null, createdBy: userId('Alex'), at: '2026-11-14T09:00:00.000Z',
      }),
    ).toThrow(/UNIQUE/);
  });

  test('a schedule before-image restores column for column, including "no row yet"', () => {
    const db = freshDb();
    const { card } = deckWithCard(db);
    const nora = userId('Nora');

    // First answer on a new card: the before-image is "no row".
    const seq1 = pushUndo(db, { userId: nora, day: '2026-11-14', kind: 'answer', answerRow: 1, actionRow: null, at: 'x' });
    saveStateImage(db, seq1, card.id, nora);
    const state: CardState = {
      type: 2, due_at: null, due_day: '2026-11-22', interval_days: 8, stability: 8.2956, difficulty: 4.9312,
      step: 0, reps: 3, lapses: 0, last_review_at: '2026-11-14T15:00:00.000Z', last_review_day: '2026-11-14',
      suspended: 0, buried_on: null, buried_kind: null, leech: 0,
    };
    putCardState(db, card.id, nora, state);
    const written = cardStateRaw(db, card.id, nora);
    expect(written).not.toBeNull();

    // A second change: the before-image is the row byte for byte.
    const seq2 = pushUndo(db, { userId: nora, day: '2026-11-14', kind: 'action', answerRow: null, actionRow: 1, at: 'x' });
    saveStateImage(db, seq2, card.id, nora);
    putCardState(db, card.id, nora, { ...state, type: 0, due_day: null, interval_days: 0, stability: null, difficulty: null, reps: 0 });
    expect(cardStateRaw(db, card.id, nora)).not.toEqual(written);

    for (const image of readStateImages(db, seq2)) restoreStateImage(db, image);
    expect(cardStateRaw(db, card.id, nora)).toEqual(written);
    expect(getCardState(db, card.id, nora)).toEqual(state);

    for (const image of readStateImages(db, seq1)) restoreStateImage(db, image);
    expect(cardStateRaw(db, card.id, nora)).toBeNull();
    expect(getCardState(db, card.id, nora)).toBeNull();

    // The typed copy carries every schedule column and nothing else.
    const live = db.query<{ name: string }, []>('PRAGMA table_info(scriptorium_card_state)').all().map((c) => c.name);
    const copy = db.query<{ name: string }, []>('PRAGMA table_info(scriptorium_undo_state)').all().map((c) => c.name);
    expect(live.filter((c) => c !== 'card_id' && c !== 'user_id')).toEqual([...CARD_STATE_COLUMNS]);
    expect(copy).toEqual(['seq', 'card_id', 'user_id', 'present', ...CARD_STATE_COLUMNS]);
  });

  test('a deck options before-image restores column for column', () => {
    const db = freshDb();
    const { deck } = deckWithCard(db);
    const options: DeckOptions = {
      presetName: 'Family Verses', newPerDay: 5, reviewsPerDay: 200, learningSteps: [1, 10], relearningSteps: [10],
      leechThreshold: 8, leechAction: 'tag', desiredRetention: 0.9, buryNew: false, buryReviews: false,
      buryInterday: false, maxIntervalDays: 36500, weights: null, updatedBy: userId('Alex'), updatedAt: '2026-11-14T09:00:00.000Z',
    };
    setDeckOptions(db, deck.id, options);
    expect(getDeckOptions(db, deck.id)).toEqual(options);
    const written = deckOptionsRaw(db, deck.id);
    const seq = pushUndo(db, { userId: userId('Alex'), day: '2026-11-14', kind: 'action', answerRow: null, actionRow: 1, at: 'x' });
    saveOptionsImage(db, seq, deck.id);
    setDeckOptions(db, deck.id, { ...options, newPerDay: 10, learningSteps: [1, 10, 60] });
    expect(deckOptionsRaw(db, deck.id)).not.toEqual(written);
    restoreOptionsImage(db, readOptionsImage(db, seq)!);
    expect(deckOptionsRaw(db, deck.id)).toEqual(written);

    const live = db.query<{ name: string }, []>('PRAGMA table_info(scriptorium_deck_options)').all().map((c) => c.name);
    const copy = db.query<{ name: string }, []>('PRAGMA table_info(scriptorium_undo_options)').all().map((c) => c.name);
    expect(live.filter((c) => c !== 'deck_id')).toEqual([...DECK_OPTIONS_COLUMNS]);
    expect(copy).toEqual(['seq', 'deck_id', 'present', ...DECK_OPTIONS_COLUMNS]);
  });

  test('every table takes its typed write and reads it back', () => {
    const db = freshDb();
    const { deck, verse, note, card } = deckWithCard(db);
    const alex = userId('Alex');
    const nora = userId('Nora');
    const at = '2026-11-14T10:00:00.000Z';

    expect(getDeckBySlug(db, 'family-verses')!.id).toBe(deck.id);
    expect(studyDeckIdentity('Family Verses').id).not.toBe(deckIdentity('Family Verses').id);
    expect(listDecks(db).map((d) => d.id)).toEqual([deck.id]);
    expect(decksFor(db, nora).map((d) => d.id)).toEqual([deck.id]);
    expect(decksFor(db, alex)).toEqual([]);
    addDeckMember(db, deck.id, nora, alex, at); // a second add is not a second row
    expect(deckMembers(db, deck.id)).toHaveLength(1);
    removeDeckMember(db, deck.id, nora);
    expect(deckMembers(db, deck.id)).toEqual([]);

    setPersonLimit(db, { deckId: deck.id, userId: nora, newPerDay: 3, setBy: alex, at });
    setPersonLimit(db, { deckId: deck.id, userId: nora, newPerDay: 4, setBy: alex, at });
    expect(getPersonLimit(db, deck.id, nora)!.new_per_day).toBe(4);
    clearPersonLimit(db, deck.id, nora);
    expect(getPersonLimit(db, deck.id, nora)).toBeNull();

    expect(verseByReference(db, deck.id, 'Psalm 46:10')!.id).toBe(verse.id);
    expect(referenceKey('Psalms 46 : 10')).toBe('Psalm 46 : 10');
    expect(referenceKey('Romans 8:1 – 2')).toBe('Romans 8:1-2');
    const later = insertVerse(db, {
      deckId: deck.id, reference: 'John 1:12', text: 'But as many as received him…', position: 1,
      status: 'waiting', source: null, createdBy: alex, at,
    });
    setVersePosition(db, later.id, -1);
    setVerseStatus(db, later.id, 'live');
    expect(listVerses(db, deck.id).map((v) => [v.id, v.status])).toEqual([[later.id, 'live'], [verse.id, 'live']]);

    const whole = insertNote(db, {
      deckId: deck.id, verseId: later.id, kind: 'basic', fields: { front: 'John 1:12' }, pileKind: 'whole',
      place: PILE_PLACE.whole, origin: 'built', createdBy: alex, at,
    });
    expect(listNotes(db, deck.id).map((n) => n.id)).toEqual([whole.id, note.id]);
    expect(notesOfVerse(db, verse.id).map((n) => n.id)).toEqual([note.id]);
    updateNoteFields(db, note.id, { text: [{ t: 'Be still, and know' }] }, alex, at);
    expect(getNote(db, note.id)!.fields).toEqual({ text: [{ t: 'Be still, and know' }] });
    setNoteMedia(db, note.id, ['b'.repeat(64), 'a'.repeat(64)]);
    setNoteMedia(db, note.id, ['a'.repeat(64)]);
    expect(noteMedia(db, note.id)).toEqual(['a'.repeat(64)]);

    expect(card.id).toBe(studyCardId(note.id, 0));
    insertCard(db, { noteId: note.id, ord: 1, at });
    expect(() => insertCard(db, { noteId: note.id, ord: 1, at })).toThrow(/UNIQUE/);
    setCardEmpty(db, studyCardId(note.id, 1), true);
    expect(cardsOfNote(db, note.id).map((c) => [c.ord, c.empty])).toEqual([[0, 0], [1, 1]]);

    expect(() =>
      putCardState(db, card.id, nora, {
        type: 1, due_at: null, due_day: null, interval_days: 0, stability: null, difficulty: null, step: 0, reps: 0,
        lapses: 0, last_review_at: null, last_review_day: null, suspended: 0, buried_on: null, buried_kind: null, leech: 0,
      }),
    ).toThrow(/CHECK/);

    const answered = insertAnswer(db, answer({ cardId: card.id })).row;
    expect(getAnswerRow(db, answered.id)).toEqual(answered);
    expect(answersOn(db, nora, '2026-11-14')).toEqual([answered]);
    markAnswerUndone(db, answered.id, at);
    expect(() => markAnswerUndone(db, answered.id, at)).toThrow(/append-only/);

    const action = insertAction(db, {
      userId: nora, cardId: card.id, deckId: deck.id, kind: 'bury', byUser: nora, byActor: `user:${nora}`,
      day: '2026-11-14', at, detail: { kind: 'manual' },
    });
    expect(actionsOn(db, nora, '2026-11-14')).toEqual([action]);
    markActionUndone(db, action.id, at);
    expect(getAction(db, action.id)!.undone_at).toBe(at);

    const step = pushUndo(db, { userId: nora, day: '2026-11-13', kind: 'action', answerRow: null, actionRow: action.id, at });
    saveStateImage(db, step, card.id, nora);
    const today = pushUndo(db, { userId: nora, day: '2026-11-14', kind: 'answer', answerRow: answered.id, actionRow: null, at });
    expect(undoSteps(db, nora, '2026-11-14').map((u) => u.seq)).toEqual([today]);
    sweepUndo(db, '2026-11-14');
    expect(undoSteps(db, nora, '2026-11-13')).toEqual([]);
    expect(readStateImages(db, step)).toEqual([]);
    dropUndo(db, today);
    expect(undoSteps(db, nora, '2026-11-14')).toEqual([]);

    const first = recordFinishedDay(db, { userId: nora, day: '2026-11-14', kind: 'finished', answerRow: answered.id, at });
    const second = recordFinishedDay(db, { userId: nora, day: '2026-11-14', kind: 'nothing_due', answerRow: null, at: 'later' });
    expect(first.inserted).toBe(true);
    expect(second).toEqual({ row: first.row, inserted: false });
    expect(getFinishedDay(db, nora, '2026-11-14')!.kind).toBe('finished');

    const draft = insertMeaningDraft(db, { verseId: later.id, question: 'Who receives him?', answer: 'All who believe.', origin: 'drafted', at });
    expect(meaningDrafts(db, later.id)).toEqual([draft]);
    expect(getMeaningDraft(db, draft.id)!.status).toBe('draft');

    insertPileSave(db, { verseId: later.id, built: { cards: 3 }, saved: { cards: 2 }, byUser: alex, at });
    expect(pileSaves(db, later.id).map((p) => [p.built, p.saved])).toEqual([[{ cards: 3 }, { cards: 2 }]]);

    expect(latestParams(db, nora, deck.id)).toBeNull();
    insertParams(db, { userId: nora, deckId: deck.id, weights: [0.2, 1.2], firstAnswerRow: answered.id, at: '2026-11-20T00:00:00.000Z' });
    const newest = insertParams(db, { userId: nora, deckId: deck.id, weights: [0.3, 1.1], firstAnswerRow: answered.id, at: '2026-11-21T00:00:00.000Z' });
    expect(latestParams(db, nora, deck.id)).toMatchObject({ id: newest, weights: [0.3, 1.1] });
  });

  test('deleting a card, note or verse does not cascade through the shared content', () => {
    const db = freshDb();
    const { verse, note, card } = deckWithCard(db);
    expect(() => db.query('DELETE FROM scriptorium_verses WHERE id = ?').run(verse.id)).toThrow(/FOREIGN KEY/);
    expect(() => db.query('DELETE FROM scriptorium_notes WHERE id = ?').run(note.id)).toThrow(/FOREIGN KEY/);
    expect(db.query('SELECT COUNT(*) AS n FROM scriptorium_cards WHERE id = ?').get(card.id)).toEqual({ n: 1 });
  });
});

describe('the export inventory', () => {
  test('undo before-images and fitted weights are named with their reasons; every other new table is counted', () => {
    const db = freshDb();
    for (const t of TRANSIENT) expect(NOT_IN_THE_EXPORT[t]!.length, t).toBeGreaterThan(40);
    expect(NOT_IN_THE_EXPORT.scriptorium_undo_state).toMatch(/today/i);
    expect(NOT_IN_THE_EXPORT.scriptorium_params).toMatch(/derived/i);
    const counted = countOf(db);
    const durable = NEW_TABLES.filter((t) => !TRANSIENT.includes(t));
    expect(durable).toHaveLength(15);
    for (const t of durable) {
      expect(counted, t).toHaveProperty(t);
      expect(NOT_IN_THE_EXPORT).not.toHaveProperty(t);
    }
    for (const t of TRANSIENT) expect(counted).not.toHaveProperty(t);
  });
});
