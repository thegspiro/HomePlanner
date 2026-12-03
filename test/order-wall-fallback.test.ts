import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { saveNote, upsertDeck, verseOfTheWeek } from '../server/modules/scriptorium/index.ts';

const tempDirs: string[] = [];
const openDbs: DB[] = [];
afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'burrow-order-wall-'));
  tempDirs.push(dir);
  const db = openDb(join(dir, 'fixture.sqlite'), allMigrations());
  openDbs.push(db);
  const ordinary = upsertDeck(db, 'Wall ordinary fixture');
  const ordered = upsertDeck(db, 'Wall ordered fixture');
  saveNote(db, ordinary, { kind: 'verse', text: 'Ordinary fixture verse.', reference: 'Fixture ordinary', sort: 0 });
  saveNote(db, ordered, { kind: 'verse', text: 'Ordered fixture verse.', reference: 'Fixture ordered', sort: 1 });
  db.query('UPDATE decks SET learn_in_order = 1 WHERE id = ?').run(ordered);
  return { db, ordinary };
}

const firstWeek = new Date('2026-09-28T17:00:00.000Z');
const nextWeek = new Date('2026-10-05T17:00:00.000Z');

test('an ordinary verse deck always supplies the wall before an in-order deck', () => {
  const { db } = fixture();
  for (const day of [firstWeek, nextWeek]) {
    expect(verseOfTheWeek(db, day)).toEqual({ reference: 'Fixture ordinary', text: 'Ordinary fixture verse.' });
  }
});

test('the wall falls back to all verses when every verse deck is in order', () => {
  const { db, ordinary } = fixture();
  db.query('UPDATE decks SET learn_in_order = 1 WHERE id = ?').run(ordinary);
  const picked = [firstWeek, nextWeek].map((day) => verseOfTheWeek(db, day));
  expect(picked.every((verse) => verse !== null)).toBe(true);
  expect(new Set(picked.map((verse) => verse!.reference))).toEqual(
    new Set(['Fixture ordinary', 'Fixture ordered']),
  );
});

test('no verse note still leaves the wall empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'burrow-order-wall-empty-'));
  tempDirs.push(dir);
  const db = openDb(join(dir, 'fixture.sqlite'), allMigrations());
  openDbs.push(db);
  expect(verseOfTheWeek(db, firstWeek)).toBeNull();
});
