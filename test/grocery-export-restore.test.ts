import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { rid } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { countOf, restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';

const GROCERY_QUERIES = {
  grocery_items:
    'SELECT id, name, norm_name, qty_note, state, added_by, created_at, resolved_at FROM grocery_items ORDER BY id',
  grocery_item_requests:
    'SELECT item_id, user_id, created_at FROM grocery_item_requests ORDER BY item_id, user_id',
} as const;

let tmp: string;

function freshDb(label: string): DB {
  return openDb(join(tmp, `${rid(label)}.sqlite`), allMigrations());
}

function rows(db: DB, query: string): Record<string, unknown>[] {
  return db.query<Record<string, unknown>, []>(query).all();
}

function itemMarkers(list: string): Record<string, unknown>[] {
  return [...list.matchAll(/^<!-- grocery-item:([A-Za-z0-9_-]+) -->$/gm)].map(
    ([, encoded]) =>
      JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >,
  );
}

function populateGrocery(db: DB): void {
  seedUsers(db);
  const alex = userId('Alex');
  const sam = userId('Sam');
  const nora = userId('Nora');

  db.transaction(() => {
    db.query(
      `INSERT INTO grocery_items
         (id, name, norm_name, qty_note, state, added_by, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'item_active',
      'Coffee filters',
      'coffee filters',
      '2 boxes',
      'active',
      alex,
      '2026-08-23T16:00:00.000Z',
      null,
    );
    db.query(
      `INSERT INTO grocery_items
         (id, name, norm_name, qty_note, state, added_by, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'item_done',
      'Honeycrisp apples',
      'honeycrisp apples',
      null,
      'done',
      sam,
      '2026-08-22T16:00:00.000Z',
      '2026-08-23T15:00:00.000Z',
    );
    db.query(
      `INSERT INTO grocery_items
         (id, name, norm_name, qty_note, state, added_by, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'item_house',
      'Candy',
      'candy',
      null,
      'active',
      null,
      '2026-08-22T17:00:00.000Z',
      null,
    );
    db.query(
      `INSERT INTO grocery_item_requests (item_id, user_id, created_at)
       VALUES (?, ?, ?)`,
    ).run('item_active', sam, '2026-08-23T16:01:00.000Z');
    db.query(
      `INSERT INTO grocery_item_requests (item_id, user_id, created_at)
       VALUES (?, ?, ?)`,
    ).run('item_house', nora, '2026-08-22T17:00:00.000Z');
  }).immediate();
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-grocery-export-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('Grocery export and restore parity', () => {
  test('exports one readable file and restores both durable tables byte-for-byte', () => {
    const live = freshDb('grocery-export');
    populateGrocery(live);
    const exportDir = join(tmp, rid('grocery-export-dir'));
    const target = join(tmp, `${rid('grocery-restored')}.sqlite`);

    writeExport(live, exportDir);

    expect(readdirSync(join(exportDir, 'grocery')).sort()).toEqual(['list.md']);
    const list = readFileSync(join(exportDir, 'grocery', 'list.md'), 'utf8');
    expect(list).toContain('Coffee filters');
    expect(list).toContain('Honeycrisp apples');
    const markers = itemMarkers(list);
    expect(markers).toHaveLength(3);
    for (const row of markers) {
      expect(Object.keys(row).sort()).toEqual([
        'added_by',
        'created_at',
        'id',
        'name',
        'norm_name',
        'qty_note',
        'resolved_at',
        'state',
      ]);
    }

    const before = Object.fromEntries(
      Object.entries(GROCERY_QUERIES).map(([table, query]) => [
        table,
        rows(live, query),
      ]),
    );
    const counts = restore(exportDir, target);
    const restored = openDb(target, allMigrations());
    for (const [table, query] of Object.entries(GROCERY_QUERIES)) {
      expect(before[table]).not.toHaveLength(0);
      expect(counts[table]).toBe(before[table]!.length);
      expect(rows(restored, query)).toEqual(before[table]);
    }
    expect(restored.query('PRAGMA foreign_key_check').all()).toEqual([]);

    restored.close();
    live.close();
  });

  test('restores legacy item markers while ignoring four dead companion files', () => {
    const live = freshDb('grocery-legacy-export');
    populateGrocery(live);
    const exportDir = join(tmp, rid('grocery-legacy-dir'));
    const target = join(tmp, `${rid('grocery-legacy-restored')}.sqlite`);
    writeExport(live, exportDir);

    const groceryDir = join(exportDir, 'grocery');
    const listPath = join(groceryDir, 'list.md');
    const legacyList = readFileSync(listPath, 'utf8').replace(
      /^<!-- grocery-item:([A-Za-z0-9_-]+) -->$/gm,
      (_marker, encoded: string) => {
        const row = JSON.parse(
          Buffer.from(encoded, 'base64url').toString('utf8'),
        ) as Record<string, unknown>;
        const legacy = {
          ...row,
          store_id: 'legacy_store_sprouts',
          order_id: row.state === 'done' ? 'legacy_order_sunday' : null,
        };
        return `<!-- grocery-item:${Buffer.from(JSON.stringify(legacy), 'utf8').toString('base64url')} -->`;
      },
    );
    writeFileSync(listPath, legacyList);
    writeFileSync(join(groceryDir, 'orders.md'), '<!-- grocery-order:e30 -->\n');
    writeFileSync(join(groceryDir, 'staples.md'), '<!-- grocery-staple:e30 -->\n');
    writeFileSync(join(groceryDir, 'stores.md'), '<!-- grocery-store:e30 -->\n');
    writeFileSync(join(groceryDir, 'switches.json'), 'not valid JSON\n');

    expect(readdirSync(groceryDir).sort()).toEqual([
      'list.md',
      'orders.md',
      'staples.md',
      'stores.md',
      'switches.json',
    ]);
    const markers = itemMarkers(legacyList);
    expect(markers).toHaveLength(3);
    for (const row of markers) {
      expect(row.store_id).toBe('legacy_store_sprouts');
      expect(Object.hasOwn(row, 'order_id')).toBe(true);
    }

    const before = Object.fromEntries(
      Object.entries(GROCERY_QUERIES).map(([table, query]) => [
        table,
        rows(live, query),
      ]),
    );
    const counts = restore(exportDir, target);
    const restored = openDb(target, allMigrations());
    for (const [table, query] of Object.entries(GROCERY_QUERIES)) {
      expect(before[table]).not.toHaveLength(0);
      expect(counts[table]).toBe(before[table]!.length);
      expect(rows(restored, query)).toEqual(before[table]);
    }
    expect(restored.query('PRAGMA foreign_key_check').all()).toEqual([]);

    restored.close();
    live.close();
  });

  test('rejects a malformed indexed marker and rolls back every grocery table', () => {
    const live = freshDb('grocery-malformed-export');
    populateGrocery(live);
    const exportDir = join(tmp, rid('grocery-malformed-dir'));
    const target = join(tmp, `${rid('grocery-malformed-restored')}.sqlite`);
    writeExport(live, exportDir);

    const listPath = join(exportDir, 'grocery', 'list.md');
    const list = readFileSync(listPath, 'utf8');
    let itemMarkerIndex = -1;
    const malformed = list.replace(
      /<!-- grocery-item:[A-Za-z0-9_-]+ -->/g,
      (value) => {
        itemMarkerIndex += 1;
        return itemMarkerIndex === 1 ? '<!-- grocery-item:e30 -->' : value;
      },
    );
    expect(itemMarkerIndex).toBeGreaterThanOrEqual(1);
    writeFileSync(listPath, malformed);

    expect(() => restore(exportDir, target)).toThrow(
      'grocery item marker 1 is malformed',
    );
    const rejected = openDb(target, allMigrations());
    for (const table of Object.keys(GROCERY_QUERIES)) {
      expect(countOf(rejected)[table]).toBe(0);
    }
    expect(rejected.query('PRAGMA foreign_key_check').all()).toEqual([]);

    rejected.close();
    live.close();
  });
});
