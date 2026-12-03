import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations } from '../server/modules/index.ts';
import { addMember, saveNote, upsertDeck } from '../server/modules/scriptorium/index.ts';
import { ensureStates } from '../server/modules/scriptorium/queue.ts';
import { ensureVerseStates } from '../server/modules/scriptorium/verse-queue.ts';
import { seedContent, seedUsers } from '../server/seed.ts';

// The seam is the `bun run roundtrip` command itself: an export folder in,
// the differing paths and an exit code out (#115).
const REPO = join(import.meta.dir, '..');
const roots: string[] = [];
const dbs: DB[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'burrow-roundtrip-'));
  roots.push(root);
  return root;
}

function seededExport(setup: (db: DB, dir: string) => void = () => {}): { db: DB; dir: string } {
  const root = temp();
  const db = openDb(join(root, 'seeded.sqlite'), allMigrations());
  dbs.push(db);
  seedUsers(db);
  seedContent(db);
  const dir = join(root, 'export');
  setup(db, dir);
  writeExport(db, dir);
  return { db, dir };
}

function roundtrip(dir: string): { exitCode: number; out: string } {
  const run = Bun.spawnSync([process.execPath, join(REPO, 'server', 'roundtrip.ts'), dir], {
    cwd: REPO,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 120_000,
  });
  return { exitCode: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

/** The lines naming a differing path. */
function differing(out: string): string[] {
  return out.split('\n').filter((line) => line.startsWith('✗'));
}

test('a file the restore cannot bring back is named, and the round trip fails', () => {
  const { dir } = seededExport();
  writeFileSync(join(dir, 'zzz-left-behind.txt'), 'no module owns this\n');

  const { exitCode, out } = roundtrip(dir);

  expect(exitCode).not.toBe(0);
  expect(out).toContain('zzz-left-behind.txt');
});

test('a seeded export comes back byte-identical, the manifest timestamp aside', () => {
  const { dir } = seededExport();

  const { exitCode, out } = roundtrip(dir);

  expect(differing(out)).toEqual([]);
  expect(out).toContain('ROUND TRIP PASSED');
  expect(exitCode).toBe(0);
});

test('every person\'s Remembrall schedules come back in the order they went out', () => {
  // A second card deck and a second verse deck, placed after a gap, then what
  // opening the Remembrall does for each person: a schedule per card and per
  // verse. A restore numbers each deck's notes from 0 again, so an order that
  // follows note positions across decks cannot come back the same.
  const { dir } = seededExport((db) => {
    const people = db.query<{ id: string }, []>('SELECT id FROM users').all();
    const cards = upsertDeck(db, 'ZZZ RT Second Questions');
    const verses = upsertDeck(db, 'ZZZ RT Second Verses');
    for (let i = 0; i < 6; i++) {
      saveNote(db, cards, { kind: 'basic', prompt: `ZZZ RT question ${i}`, text: `ZZZ RT answer ${i}`, sort: 100 + i });
      saveNote(db, verses, { kind: 'verse', reference: `ZZZ RT 1:${i + 1}`, text: `ZZZ RT verse text number ${i}.`, sort: 100 + i });
    }
    for (const { id } of people) {
      for (const deck of db.query<{ id: string }, []>('SELECT id FROM decks').all()) addMember(db, deck.id, id);
      ensureStates(db, id);
      ensureVerseStates(db, id);
    }
  });
  const rows = (file: string) => JSON.parse(readFileSync(join(dir, 'scriptorium', file), 'utf8')) as { reference: string }[];
  expect(rows('progress.json').filter(({ reference }) => reference.startsWith('ZZZ RT')).length).toBe(6 * 6);
  expect(rows('progress.json').length).toBeGreaterThan(6 * 6);
  expect(rows('verses.json').filter(({ reference }) => reference.startsWith('ZZZ RT')).length).toBe(6 * 6);
  expect(rows('verses.json').length).toBeGreaterThan(6 * 6);

  const { exitCode, out } = roundtrip(dir);

  expect(differing(out)).toEqual([]);
  expect(exitCode).toBe(0);
});

test('the manifest lists the pictures in the same order after a restore', () => {
  // Two pictured verses, the second written above the first. The export reads
  // the pictures in the order the notes were stored; a restore stores them in
  // the order the deck file lists them.
  const { dir } = seededExport((db, dir) => {
    const deck = upsertDeck(db, 'ZZZ RT Pictured Verses');
    for (const [i, sort] of [[0, 101], [1, 100]] as const) {
      // A PNG by its magic bytes; the tail makes each one its own sha256.
      const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`ZZZ RT picture ${i}`)]);
      const id = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
      db.query(`INSERT INTO media (id, kind, mime, ext, bytes, created_at) VALUES (?, 'image', 'image/png', 'png', ?, ?)`)
        .run(id, bytes.length, '2026-10-07T00:00:00.000Z');
      // Bytes a prior export already holds, which the export re-adopts:
      // nothing here writes into the app's own media folder.
      mkdirSync(join(dir, 'media'), { recursive: true });
      writeFileSync(join(dir, 'media', `${id}.png`), bytes);
      saveNote(db, deck, { kind: 'verse', reference: `ZZZ RT 2:${i + 1}`, text: `ZZZ RT pictured verse ${i}.`,
        media: { front: { image: id } }, sort });
    }
  });
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { media: string[] };
  expect(manifest.media.length).toBe(2);

  const { exitCode, out } = roundtrip(dir);

  expect(differing(out)).toEqual([]);
  expect(exitCode).toBe(0);
});
