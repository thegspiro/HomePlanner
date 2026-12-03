import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { populateEveryModule } from './fixtures/every-module.ts';

// The seam is the registry (#131): every module whose export writes a file
// must read that file back itself. The restore drill holds no module's
// reader, so a module without one would export rows that no restore returns.
const roots: string[] = [];
const dbs: DB[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * The ids of the modules whose export writes at least one file, asked of an
 * empty house and of one with something in every module: a module that
 * writes files only once it holds rows still counts.
 */
function exportingModules(): Set<string> {
  const empty = openDb(':memory:', allMigrations());
  dbs.push(empty);
  const root = mkdtempSync(join(tmpdir(), 'burrow-restore-required-'));
  roots.push(root);
  const full = openDb(join(root, 'house.sqlite'), allMigrations());
  dbs.push(full);
  populateEveryModule(full, join(root, 'export'));
  return new Set(
    MODULES.filter((m) => [empty, full].some((db) => m.exportContent(db, new TextNormalization()).length > 0))
      .map((m) => m.id),
  );
}

test('every module whose export writes files declares its own restore', () => {
  // Audit the audit: a sweep over no modules would pass looking at nothing.
  expect(MODULES.length).toBeGreaterThan(0);
  const exporting = exportingModules();
  expect(exporting.size).toBeGreaterThan(0);

  expect(MODULES.filter((m) => exporting.has(m.id) && typeof m.restore !== 'function').map((m) => m.id)).toEqual([]);
});

test('the Calendar exports calendar/wall-events.json once a wall row exists, and declares its restore', () => {
  const calendar = MODULES.find((m) => m.id === 'calendar');
  expect(calendar).toBeDefined();
  expect(exportingModules().has('calendar')).toBe(true);
  expect(typeof calendar!.restore).toBe('function');
});
