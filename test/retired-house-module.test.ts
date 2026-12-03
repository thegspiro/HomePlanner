import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { collectExport, writeExport } from '../server/export.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { countOf, restore } from '../server/restore-drill.ts';
import { seed, userId } from '../server/seed.ts';

const RETIRED_TABLES = [
  'zones_away', 'zones_cover', 'zones_keepers', 'zones_lines',
  'zones_rooms', 'zones_settings', 'zones_today', 'zones_zones',
];
const RETIRE_MIGRATION = 'core/011_retire_house_zones.sql';
let tmp: string;

function tableNames(db: DB): string[] {
  return db.query<{ name: string }, []>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map(({ name }) => name);
}

function retainedRows(db: DB): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const name of tableNames(db).filter((table) => table !== '_migrations' && !table.startsWith('zones_'))) {
    const rows = db.query<Record<string, unknown>, []>(`SELECT * FROM "${name}"`).all();
    result[name] = rows.map((row) => JSON.stringify(row, (_key, value) =>
      value instanceof Uint8Array ? Buffer.from(value).toString('hex') : value,
    )).sort();
  }
  return result;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-retired-house-module-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('retiring the former house Zones module', () => {
  test('the redesigned Home and grouped menu have no retired module call, link, or plan item', () => {
    const root = join(import.meta.dir, '..');
    const files = [
      'client/src/screens/Home.tsx', 'client/src/home-plan.ts',
      'client/src/nav.ts', 'client/src/api.ts',
    ];
    for (const file of files) {
      const source = readFileSync(join(root, file), 'utf8');
      expect(source.length, file).toBeGreaterThan(100);
      expect(source, file).not.toMatch(/zonesMe|zonesHouse|zonesKeeper|roomsLine|houseRooms|awayToday|\/zones/);
    }
  });

  test('one core migration removes all eight populated tables and preserves every other table row', () => {
    const path = join(tmp, 'old-family.sqlite');
    const before = openDb(path, allMigrations());
    seed(before);
    const maya = userId('Maya');
    before.exec(`
      CREATE TABLE zones_zones (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE zones_rooms (zone_id TEXT REFERENCES zones_zones(id), room TEXT);
      CREATE TABLE zones_keepers (zone_id TEXT REFERENCES zones_zones(id), user_id TEXT REFERENCES users(id));
      CREATE TABLE zones_lines (id TEXT PRIMARY KEY, zone_id TEXT REFERENCES zones_zones(id), body TEXT);
      CREATE TABLE zones_today (zone_id TEXT REFERENCES zones_zones(id), day TEXT);
      CREATE TABLE zones_away (user_id TEXT REFERENCES users(id), from_day TEXT);
      CREATE TABLE zones_cover (zone_id TEXT REFERENCES zones_zones(id), user_id TEXT REFERENCES users(id));
      CREATE TABLE zones_settings (id INTEGER PRIMARY KEY, evening_open TEXT);
      INSERT INTO zones_zones VALUES ('kitchen', 'Kitchen');
      INSERT INTO zones_rooms VALUES ('kitchen', 'kitchen');
      INSERT INTO zones_lines VALUES ('line-1', 'kitchen', 'Wipe table');
      INSERT INTO zones_today VALUES ('kitchen', '2026-09-25');
      INSERT INTO zones_settings VALUES (1, '18:00');
    `);
    before.query('INSERT INTO zones_keepers VALUES (?, ?)').run('kitchen', maya);
    before.query('INSERT INTO zones_away VALUES (?, ?)').run(maya, '2026-09-25');
    before.query('INSERT INTO zones_cover VALUES (?, ?)').run('kitchen', maya);
    expect(tableNames(before).filter((name) => name.startsWith('zones_'))).toEqual(RETIRED_TABLES);
    for (const table of RETIRED_TABLES) {
      expect(before.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM "${table}"`).get()?.n).toBe(1);
    }
    before.query('DELETE FROM _migrations WHERE name = ?').run(RETIRE_MIGRATION);
    const preserved = retainedRows(before);
    const priorMigrations = before.query<{ name: string; applied_at: string }, []>(
      'SELECT name, applied_at FROM _migrations ORDER BY name',
    ).all();
    expect(preserved.users.length).toBeGreaterThan(0);
    before.close();

    const migrated = openDb(path, allMigrations());
    expect(tableNames(migrated).filter((name) => name.startsWith('zones_'))).toEqual([]);
    expect(retainedRows(migrated)).toEqual(preserved);
    expect(migrated.query('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(migrated.query<{ name: string; applied_at: string }, [string]>(
      'SELECT name, applied_at FROM _migrations WHERE name <> ? ORDER BY name',
    ).all(RETIRE_MIGRATION)).toEqual(priorMigrations);
    expect(migrated.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM _migrations WHERE name = ?').get(RETIRE_MIGRATION)?.n).toBe(1);
    migrated.close();

    const reopened = openDb(path, allMigrations());
    expect(retainedRows(reopened)).toEqual(preserved);
    expect(reopened.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM _migrations WHERE name = ?').get(RETIRE_MIGRATION)?.n).toBe(1);
    reopened.close();
  });

  test('new exports omit Zones, and a legacy export directory and manifest entry are ignored on restore', () => {
    const live = openDb(join(tmp, 'export-source.sqlite'), allMigrations());
    seed(live);
    const exportDir = join(tmp, 'old-export');
    writeExport(live, exportDir);
    expect(MODULES.map(({ id }) => id)).not.toContain('zones');
    expect(collectExport(live).map(({ path }) => path).filter((path) => path.startsWith('zones/'))).toEqual([]);
    expect(readdirSync(exportDir)).not.toContain('zones');

    mkdirSync(join(exportDir, 'zones'));
    writeFileSync(join(exportDir, 'zones', 'settings.json'), '{"evening_open":"18:00"}\n');
    writeFileSync(join(exportDir, 'zones', 'zones.md'), '# Old family Zones\n');
    const manifestPath = join(exportDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { modules: string[]; files: string[] };
    manifest.modules.push('zones');
    manifest.files.push('zones/settings.json', 'zones/zones.md');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    const target = join(tmp, 'restored.sqlite');
    expect(restore(exportDir, target)).toEqual(countOf(live));
    const restored = openDb(target, allMigrations());
    expect(tableNames(restored).filter((name) => name.startsWith('zones_'))).toEqual([]);
    expect(restored.query('PRAGMA foreign_key_check').all()).toEqual([]);
    writeExport(live, exportDir);
    expect(existsSync(join(exportDir, 'zones'))).toBe(false);
    restored.close();
    live.close();
  });
});
