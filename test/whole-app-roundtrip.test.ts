import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { NOT_IN_THE_EXPORT } from '../server/restore-drill.ts';
import { populateEveryModule } from './fixtures/every-module.ts';

// The seam is the whole app's round trip (#113, #116): export everything,
// restore it into a fresh database, export again, and every file must come
// back byte-identical (the manifest's timestamp aside). `bun run roundtrip`
// does the restore and the second export in a child process whose media path
// points at its own scratch folder; this test feeds it seeded data, never the
// family's export.
const REPO = join(import.meta.dir, '..');
const roots: string[] = [];
const dbs: DB[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tables(db: DB): Set<string> {
  return new Set(
    db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
  );
}

/** Each module's durable tables: the ones its own migrations create, minus those the export deliberately leaves out. */
function durableTablesByModule(): Map<string, string[]> {
  const byModule = new Map<string, string[]>();
  const before = openDb(':memory:', []);
  let seen = tables(before);
  before.close();
  for (const [index, m] of MODULES.entries()) {
    const db = openDb(':memory:', allMigrations(MODULES.slice(0, index + 1)));
    const now = tables(db);
    db.close();
    const own = [...now].filter((name) => !seen.has(name) && !Object.hasOwn(NOT_IN_THE_EXPORT, name));
    if (own.length > 0) byModule.set(m.id, own.sort());
    seen = now;
  }
  return byModule;
}

/** A fresh house with something in every exporting module, not yet exported. */
function everyModuleHouse(): { db: DB; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'burrow-whole-roundtrip-'));
  roots.push(root);
  const db = openDb(join(root, 'seeded.sqlite'), allMigrations());
  dbs.push(db);
  const dir = join(root, 'export');
  populateEveryModule(db, dir);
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

test('an export of every module comes back byte-identical after a restore, the manifest timestamp aside', () => {
  const exporting = durableTablesByModule();
  // Audit the audit: a sweep over no modules would pass looking at nothing.
  expect(exporting.size).toBeGreaterThan(0);

  const { db, dir } = everyModuleHouse();

  // The seeded data touches every exporting module: a module with nothing in
  // any of its tables would round-trip trivially and prove nothing.
  const untouched = [...exporting]
    .filter(([, own]) => own.every((table) =>
      db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM "${table}"`).get()!.n === 0))
    .map(([id]) => id);
  expect(untouched).toEqual([]);

  writeExport(db, dir);
  // And media: pictures and sound go through the core media step, not a module.
  expect(existsSync(join(dir, 'media')) ? readdirSync(join(dir, 'media')).length : 0).toBeGreaterThan(0);

  const { exitCode, out } = roundtrip(dir);
  // On a failure this names every differing file, so the module that broke shows.
  expect(differing(out)).toEqual([]);
  expect(out).toContain('ROUND TRIP PASSED');
  expect(exitCode).toBe(0);
});

// Training, the Quill and School once re-rendered their own restored rows and
// refused an export whose words disagreed with its hidden markers. The round
// trip is that check now, for every module at once (#131): such an export
// restores from its markers, and the file that was edited is named.
test('words edited by hand around untouched markers are named by the round trip', () => {
  const { db, dir } = everyModuleHouse();
  writeExport(db, dir);
  const edited = ['grocery/list.md', 'owlery/letters.md', 'tasks/list.md'];
  for (const path of edited) appendFileSync(join(dir, path), '\nA line someone typed into the archive by hand.\n');

  const { exitCode, out } = roundtrip(dir);
  expect(differing(out)).toEqual([
    '✗ grocery/list.md  differs',
    '✗ owlery/letters.md  differs',
    '✗ tasks/list.md  differs',
  ]);
  expect(out).toContain('ROUND TRIP FAILED');
  expect(exitCode).toBe(1);
});
