import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUser } from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { parsePeople as parseBeforeDeploy } from './fixtures/people-parser-pre-export-completeness.ts';

const dirs: string[] = [];
const dbs: DB[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test.each([null, 'ZZZ rollback fixture biography 29ac'])(
  'F1 new identity fields are invisible to the archived pre-deploy parser (blurb=%s)', (blurb) => {
  const dir = mkdtempSync(join(tmpdir(), 'burrow-people-rollback-'));
  dirs.push(dir);
  const db = openDb(':memory:', allMigrations());
  dbs.push(db);
  createUser(db, { name: 'ZZZ rollback person 29ac', username: 'zzz.rollback.person', role: 'member', auth_kind: 'password', glyph: '🦉', sort: 0 });
  db.query("UPDATE users SET auth_kind = 'pin', blurb = ?").run(blurb);
  const exports = join(dir, 'export');
  writeExport(db, exports);
  const people = readFileSync(join(exports, 'people.md'), 'utf8');
  const old = parseBeforeDeploy(people, new TextNormalization());
  expect(old).toHaveLength(1);
  expect(old[0]!.blurb).toBe(blurb);
  expect(old[0]!.name).toBe('ZZZ rollback person 29ac');
  expect(old[0]!.username).toBe('zzz.rollback.person');
  // The new reader still restores the fields the old reader cannot see.
  const target = join(dir, 'restored.sqlite');
  restore(exports, target);
  const restored = openDb(target, allMigrations());
  dbs.push(restored);
  expect(restored.query('SELECT glyph, auth_kind, blurb FROM users').all()).toEqual([{ glyph: '🦉', auth_kind: 'pin', blurb }]);
});
