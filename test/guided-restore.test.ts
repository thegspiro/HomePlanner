import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { contentDifferences, countOf, generationDifferences, NOT_IN_THE_EXPORT, restore, restoreModuleFrom } from '../server/restore-drill.ts';
import { addGuidedRecords, exportRecords, GUIDED_TABLES, RECORDS_PERSON } from './guided-records-fixture.ts';
import { exportDifferences } from '../server/lib/export-differences.ts';
import { saveNote } from '../server/modules/scriptorium/index.ts';
import { did } from '../server/lib/ids.ts';

const roots: string[] = [];
const dbs: DB[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'burrow-guided-records-'));
  roots.push(root);
  const sourcePath = join(root, 'source.sqlite');
  const source = openDb(sourcePath, allMigrations());
  dbs.push(source);
  const fixture = addGuidedRecords(source);
  const exported = join(root, 'export');
  exportRecords(source, exported);
  const rebuild = (dir: string, name: string) => {
    const path = join(root, `${name}.sqlite`);
    restore(dir, path);
    const db = openDb(path, allMigrations());
    dbs.push(db);
    return db;
  };
  return { root, source, sourcePath, exported, rebuild, ...fixture };
}

test('ISC-34/36 every guided column and nested reference survives two generations, including undo, barrier and orphan', () => {
  const f = setup();
  const session = f.source.query<any, []>('SELECT * FROM guided_sessions').get()!;
  expect(JSON.parse(session.current_json)).toMatchObject({ phase: 'answer', cue: true, showWords: true });
  const progress = f.source.query<{ progress_json: string }, []>('SELECT progress_json FROM guided_passages').all()
    .map(row => JSON.parse(row.progress_json));
  expect(progress.map(row => row.stage)).toEqual(expect.arrayContaining(['supported', 'recall', 'maintaining']));
  expect(progress.some(row => Object.values(row.targets).some((target: any) => target.carryCue && target.restedAt !== null))).toBe(true);
  expect(f.source.query("SELECT 1 FROM guided_events WHERE kind = 'undo'").get()).not.toBeNull();
  expect(f.source.query('SELECT 1 FROM guided_days WHERE spent_ms > 0').get()).not.toBeNull();
  const first = f.rebuild(f.exported, 'first');
  for (const table of GUIDED_TABLES) {
    expect(countOf(f.source)[table]).toBeGreaterThan(0);
    expect(countOf(first)[table]).toBe(countOf(f.source)[table]);
    expect(NOT_IN_THE_EXPORT[table]).toBeUndefined();
  }
  expect(contentDifferences(f.source, first)).toEqual([]);
  const restoredUser = first.query<{ id: string }, [string]>('SELECT id FROM users WHERE name = ?').get(RECORDS_PERSON)!.id;
  expect(restoredUser).not.toBe(f.user);
  const events = first.query<any, []>('SELECT * FROM guided_events ORDER BY id').all();
  const orphan = events.find(row => row.id === f.baseEvent + 3)!;
  expect(first.query('SELECT 1 FROM notes WHERE id = ?').get(orphan.note_id)).toBeNull();
  expect(orphan.note_id).not.toBe(f.notes[6]);
  expect(orphan.review_id).toBe(f.baseReview);
  expect(JSON.parse(orphan.receipt_json).reviewId).toBe(orphan.review_id);
  expect(JSON.parse(orphan.delta_json).effect.passageId).toBe(orphan.note_id);
  const json = GUIDED_TABLES.flatMap(table => first.query(`SELECT * FROM ${table}`).all()).map(row => JSON.stringify(row)).join('\n');
  for (const id of [f.user, f.notes[6]]) expect(json).not.toContain(id);
  for (const id of f.notes.slice(0, 6)) expect(json).toContain(id);
  const nextExport = join(f.root, 'next-export');
  exportRecords(first, nextExport);
  const second = f.rebuild(nextExport, 'second');
  expect(generationDifferences(first, second)).toEqual({ counts: [], content: [] });
  for (const table of GUIDED_TABLES) {
    expect(second.query(`SELECT * FROM ${table} ORDER BY rowid`).all())
      .toEqual(first.query(`SELECT * FROM ${table} ORDER BY rowid`).all());
  }
});

test('ISC-34 comparison catches a changed guided value and a dropped non-empty corpus', () => {
  const f = setup();
  const restored = f.rebuild(f.exported, 'changed');
  restored.query('UPDATE guided_days SET spent_ms = spent_ms + 1').run();
  expect(contentDifferences(f.source, restored).some(line => line.includes('guided_days') && line.includes('spent_ms'))).toBe(true);
  restored.query('DELETE FROM guided_passages').run();
  expect(contentDifferences(f.source, restored).some(line => line.includes('guided_passages') && line.includes('live only'))).toBe(true);
  rmSync(join(f.exported, 'scriptorium/guided.json'));
  const empty = f.rebuild(f.exported, 'empty');
  const differences = contentDifferences(f.source, empty);
  for (const table of GUIDED_TABLES) {
    expect(countOf(f.source)[table]).toBeGreaterThan(0);
    expect(differences.some(line => line.startsWith(table) && line.includes('live only'))).toBe(true);
  }
});

test('#132 app-created twins, sparse reviews and orphan history round-trip byte-identically twice', () => {
  const f = setup();
  const first = f.rebuild(f.exported, 'exact-first');
  const firstExport = join(f.root, 'exact-first-export');
  exportRecords(first, firstExport);
  expect(exportDifferences(f.exported, firstExport)).toEqual([]);
  const second = f.rebuild(firstExport, 'exact-second');
  const secondExport = join(f.root, 'exact-second-export');
  exportRecords(second, secondExport);
  expect(exportDifferences(firstExport, secondExport)).toEqual([]);
  const person = second.query<{ id: string }, [string]>('SELECT id FROM users WHERE name = ?').get(RECORDS_PERSON)!.id;
  const review = second.query(`INSERT INTO reviews (card_id,user_id,rating,state_before,due_after,reviewed_at)
    SELECT card_id,?,3,2,due_after,reviewed_at FROM reviews WHERE id=?`).run(person, f.baseReview);
  expect(Number(review.lastInsertRowid)).toBeGreaterThan(f.baseReview + 5);
  // Recreating the old note ID must not attach historical orphan events to it.
  saveNote(second, f.deck, { kind: 'verse', reference: 'Recreated', text: 'A newly created passage.' }, { id: f.notes[6] });
  expect(second.query('SELECT 1 FROM guided_events WHERE note_id=?').get(f.notes[6]!)).toBeNull();
});

for (const [name, corrupt] of Object.entries({
  'null envelope': () => null,
  'unknown version': (data: any) => ({ ...data, version: 999 }),
  'duplicate note id': (data: any) => { data.notes[1].id = data.notes[0].id; return data; },
  'duplicate note placement': (data: any) => { data.notes.push(data.notes[0]); return data; },
  'reserved note id': (data: any) => { data.notes[0].id = 'retired_note_invalid'; return data; },
  'missing note': (data: any) => { data.notes.pop(); return data; },
  'unresolved note': (data: any) => { data.notes[0].reference = 'no such note'; return data; },
  'guided note conflict': (data: any) => { data.notes[1].id = 'note_conflicting'; return data; },
  'duplicate review id': (data: any) => { data.reviews[1].id = data.reviews[0].id; return data; },
  'invalid review id': (data: any) => { data.reviews[0].id = -1; return data; },
  'missing review': (data: any) => { data.reviews.pop(); return data; },
  'unresolved review': (data: any) => { data.reviews[0].review_ord = 999; return data; },
})) {
  test(`#132 refuses ${name} without leaving partial Remembrall rows`, () => {
    const f = setup();
    const path = join(f.exported, 'scriptorium/identities.json');
    writeFileSync(path, JSON.stringify(corrupt(JSON.parse(readFileSync(path, 'utf8')))));
    expect(() => f.rebuild(f.exported, 'invalid')).toThrow(/identity|identities/i);
    const db = openDb(join(f.root, 'invalid.sqlite'), allMigrations());
    dbs.push(db);
    for (const table of ['notes', 'cards', 'reviews', 'verse_state', ...GUIDED_TABLES]) {
      expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });
}

test('#132 legacy guided mappings preserve the identities available without the new sidecar', () => {
  const f = setup();
  rmSync(join(f.exported, 'scriptorium/identities.json'));
  const first = f.rebuild(f.exported, 'legacy-identities');
  for (const id of f.notes.slice(0, 6)) expect(first.query('SELECT id FROM notes WHERE id=?').get(id!)).toEqual({ id });
  expect(first.query('SELECT id FROM reviews ORDER BY id').all()).toEqual([{ id: f.baseReview }, { id: f.baseReview + 5 }]);
  expect(contentDifferences(f.source, first)).toEqual([]);
});

test('#132 legacy fallback avoids a preserved survivor ID after deleting the first twin', () => {
  const f = setup();
  const reference = 'ZZZ legacy twin collision 9f41c28';
  const original = did('note', f.deck, reference);
  const survivor = did('note', f.deck, reference, 'dup:2');
  saveNote(f.source, f.deck, { kind: 'verse', reference, text: 'The original twin.', sort: 10 }, { id: original });
  saveNote(f.source, f.deck, { kind: 'verse', reference, text: 'The surviving twin.', sort: 11 }, { id: survivor });
  f.source.query('DELETE FROM notes WHERE id=?').run(original);
  saveNote(f.source, f.deck, { kind: 'verse', reference, text: 'The new twin.', sort: 12 });
  f.source.query('INSERT INTO guided_barriers (user_id,note_id,through_event_id) VALUES (?,?,?)')
    .run(f.user, survivor, f.baseEvent);
  exportRecords(f.source, f.exported);
  rmSync(join(f.exported, 'scriptorium/identities.json'));
  const first = f.rebuild(f.exported, 'legacy-twins');
  const twins = first.query<{ id: string; text: string }, [string]>('SELECT id,text FROM notes WHERE reference=? ORDER BY sort').all(reference);
  expect(twins).toHaveLength(2);
  expect(twins[0]).toEqual({ id: survivor, text: 'The surviving twin.' });
  expect(twins[1]!.id).not.toBe(survivor);
  expect(twins[1]!.text).toBe('The new twin.');
  expect(contentDifferences(f.source, first)).toEqual([]);
  const repeat = f.rebuild(f.exported, 'legacy-twins-repeat');
  expect(repeat.query('SELECT id FROM notes WHERE reference=? ORDER BY sort').all(reference))
    .toEqual(twins.map(({ id }) => ({ id })));
  const next = join(f.root, 'legacy-twins-next');
  exportRecords(first, next);
  const second = f.rebuild(next, 'legacy-twins-second');
  const last = join(f.root, 'legacy-twins-last');
  exportRecords(second, last);
  expect(exportDifferences(next, last)).toEqual([]);
});

test('#132 restoring into an occupied note identity refuses to overwrite its content', () => {
  const f = setup();
  // A target that already owns one exported ID must not be silently upserted.
  f.source.query('UPDATE notes SET text=? WHERE id=?').run('Content already in the target.', f.notes[0]!);
  const before = f.source.query('SELECT * FROM notes ORDER BY id').all();
  expect(() => restoreModuleFrom(f.source, f.exported, 'scriptorium')).toThrow(/existing note identity/);
  expect(f.source.query('SELECT * FROM notes ORDER BY id').all()).toEqual(before);
});

test('#132 partial legacy identities reserve room for timestamp ties before allocating unrelated reviews', () => {
  const f = setup();
  rmSync(join(f.exported, 'scriptorium/identities.json'));
  const reviewPath = join(f.exported, 'scriptorium/reviews.json');
  const row = JSON.parse(readFileSync(reviewPath, 'utf8'))[0];
  writeFileSync(reviewPath, JSON.stringify([
    { ...row, reviewed_at: '2026-01-01T00:00:00Z' },
    { ...row, reviewed_at: '2026-01-02T00:00:00Z' },
    { ...row, reviewed_at: '2026-01-02T00:00:00Z' },
  ]));
  const guidedPath = join(f.exported, 'scriptorium/guided.json');
  const guided = JSON.parse(readFileSync(guidedPath, 'utf8'));
  guided.notes = []; guided.people = []; guided.reviews = [{ id: 2, review_ord: 3 }];
  for (const table of GUIDED_TABLES) guided.tables[table] = [];
  writeFileSync(guidedPath, JSON.stringify(guided));
  const db = f.rebuild(f.exported, 'partial-ties');
  expect(db.query('SELECT id FROM reviews ORDER BY reviewed_at, id').all())
    .toEqual([{ id: 3 }, { id: 1 }, { id: 2 }]);
});

test('ISC-35 guided format version is required and an unknown version is refused clearly', () => {
  const f = setup();
  const path = join(f.exported, 'scriptorium/guided.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  expect(data.version).toBe(1);
  data.version = 999;
  writeFileSync(path, JSON.stringify(data));
  expect(() => f.rebuild(f.exported, 'wrong')).toThrow(/guided.*version/i);
  delete data.version;
  writeFileSync(path, JSON.stringify(data));
  expect(() => f.rebuild(f.exported, 'missing')).toThrow(/guided.*version/i);
});

test('ISC-34/35 missing tables and unmapped nested identities refuse a partial restore', () => {
  const f = setup();
  const path = join(f.exported, 'scriptorium/guided.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const incomplete = structuredClone(data);
  delete incomplete.tables.guided_events;
  writeFileSync(path, JSON.stringify(incomplete));
  expect(() => f.rebuild(f.exported, 'incomplete')).toThrow(/incomplete guided records/);
  const task = JSON.parse(data.tables.guided_sessions[0].current_json);
  task.navigation.passages['ZZZ-unmapped-note-9f41c28'] = Object.values(task.navigation.passages)[0];
  data.tables.guided_sessions[0].current_json = JSON.stringify(task);
  writeFileSync(path, JSON.stringify(data));
  expect(() => f.rebuild(f.exported, 'unmapped')).toThrow(/unmapped note reference/);
});

test('ISC-34 a concurrent answer cannot split the nightly Scriptorium export across revisions', () => {
  const f = setup();
  const before = f.rebuild(f.exported, 'before-answer');
  const writer = openDb(f.sourcePath, allMigrations());
  dbs.push(writer);
  const query = f.source.query.bind(f.source);
  let injected = false;
  f.source.query = ((sql: string) => {
    if (!injected && sql.includes('FROM guided_sessions ORDER BY rowid')) {
      injected = true;
      writer.transaction(() => {
        const review = writer.query(`INSERT INTO reviews
          (card_id,user_id,rating,state_before,due_before,due_after,reviewed_at,duration_ms,level_before,guided_recall)
          SELECT card_id,user_id,rating,state_before,due_before,due_after,?,1000,level_before,guided_recall
            FROM reviews WHERE id = ?`).run('2026-10-07T15:00:00.000Z', f.baseReview + 5);
        writer.query(`INSERT INTO guided_events
          (user_id,note_id,idempotency_key,answered_at,spent_ms,review_id,delta_json,receipt_json)
          VALUES (?,?,?, ?,1000,?,'{}',?)`).run(f.user, f.notes[3]!, 'ZZZ-concurrent-9f41c28',
            '2026-10-07T15:00:00.000Z', Number(review.lastInsertRowid),
            JSON.stringify({ reviewId: Number(review.lastInsertRowid), passageId: f.notes[3] }));
        writer.query('UPDATE guided_sessions SET revision = revision + 1').run();
        writer.query('UPDATE guided_days SET spent_ms = spent_ms + 1000').run();
      })();
    }
    return query(sql);
  }) as typeof f.source.query;
  const during = join(f.root, 'during-answer');
  try {
    exportRecords(f.source, during);
  } finally {
    f.source.query = query;
  }
  expect(injected).toBe(true);
  const restored = f.rebuild(during, 'during-restored');
  expect(generationDifferences(before, restored)).toEqual({ counts: [], content: [] });
  expect(countOf(f.source).guided_events).toBe(countOf(restored).guided_events! + 1);
});

test('ISC-35 an old export with no guided data restores additive defaults', () => {
  const f = setup();
  const legacy = join(f.root, 'legacy');
  // Use the synthetic content with no guided file/settings fields, exactly the pre-build format.
  for (const file of exportRecords(f.source, legacy)) {
    if (file.path === 'scriptorium/guided.json') rmSync(join(legacy, file.path));
  }
  const settings = join(legacy, 'scriptorium/settings.json');
  const rows = JSON.parse(readFileSync(settings, 'utf8')).map(({ guided_learning, guided_minutes, guided_activated_at, ...row }: any) => row);
  writeFileSync(settings, JSON.stringify(rows));
  const restored = f.rebuild(legacy, 'old');
  for (const table of GUIDED_TABLES) expect(countOf(restored)[table]).toBe(0);
  expect(restored.query('SELECT guided_learning,guided_minutes,guided_activated_at FROM scheduler_prefs').all())
    .toEqual([{ guided_learning: 0, guided_minutes: 10, guided_activated_at: null }]);
});
