import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB, type Migration } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { scriptorium } from '../server/modules/scriptorium/index.ts';
import { seed, userId } from '../server/seed.ts';

let tmp: string;

type MigrationRow = { name: string; applied_at: string };
type LegacyLocation = { pathname: string; search: string; hash: string };
type AppModule = {
  remembrallRedirect?: (location: LegacyLocation) => string | null;
};

const SCRIPTORIUM_MIGRATIONS = [
  'scriptorium/001_schema.sql',
  'scriptorium/002_authoring.sql',
  'scriptorium/003_scheduler.sql',
  'scriptorium/004_illuminator.sql',
  'scriptorium/005_ladder.sql',
  'scriptorium/006_verse_state.sql',
  'scriptorium/007_learn_in_order.sql',
  'scriptorium/008_guided.sql',
  'scriptorium/009_guided_barriers.sql',
  'scriptorium/010_guided_indexes.sql',
  'scriptorium/011_anki_switch.sql',
  'scriptorium/012_anki_publication.sql',
  'scriptorium/013_anki_deleted_notes.sql',
  'scriptorium/014_study.sql',
  'scriptorium/015_memory_sets.sql',
];

function scriptoriumMigrations(db: DB): MigrationRow[] {
  return db
    .query<MigrationRow, []>(
      "SELECT name, applied_at FROM _migrations WHERE name LIKE 'scriptorium/%' ORDER BY name",
    )
    .all();
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-rename-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('The Remembrall rename', () => {
  test('reader-facing module metadata changes while machine identity stays frozen', () => {
    expect(scriptorium.title).toBe('The Remembrall');
    expect(scriptorium.nav).toMatchObject({
      label: 'Remembrall',
      href: '/remembrall',
    });
    expect(scriptorium.id).toBe('scriptorium');
    expect(scriptorium.migrations.map((migration) => migration.name)).toEqual(
      SCRIPTORIUM_MIGRATIONS,
    );
    expect(
      scriptorium.migrations.every((migration) => migration.name.startsWith('scriptorium/')),
    ).toBe(true);
  });

  test('opening the renamed code twice neither replays nor renames its migration ledger', () => {
    const path = join(tmp, 'rename.sqlite');
    const firstDb = openDb(path, allMigrations());
    const first = scriptoriumMigrations(firstDb);
    firstDb.close();

    expect(first).toHaveLength(15);
    expect(first.map((migration) => migration.name)).toEqual(SCRIPTORIUM_MIGRATIONS);

    const reopenedDb = openDb(path, allMigrations());
    const reopened = scriptoriumMigrations(reopenedDb);
    reopenedDb.close();

    expect(reopened).toHaveLength(15);
    expect(reopened).toEqual(first);
  });

  test('migration 005 adds the ladder gate dial without rewriting the frozen history', () => {
    const path = join(tmp, 'ladder-dial.sqlite');
    const before005: Migration[] = allMigrations().filter(
      (migration) => migration.name !== 'scriptorium/005_ladder.sql',
    );
    expect(before005.length).toBeGreaterThan(0);

    const pre = openDb(path, before005);
    seed(pre);
    pre.query(
      `INSERT INTO scheduler_prefs
         (user_id, desired_retention, new_per_day, max_reviews_per_day,
          easy_days, leech_threshold, params_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run(
      userId('Nora'),
      0.93,
      7,
      41,
      '[1,0,0,0,0,0,2]',
      6,
      '2026-08-01T12:00:00.000Z',
    );
    const snapshots = {
      notes: JSON.stringify(pre.query('SELECT * FROM notes ORDER BY id').all()),
      cards: JSON.stringify(pre.query('SELECT * FROM cards ORDER BY id').all()),
      review_state: JSON.stringify(
        pre.query('SELECT * FROM review_state ORDER BY card_id, user_id').all(),
      ),
    };
    for (const snapshot of Object.values(snapshots)) {
      expect(snapshot).not.toBe('[]');
    }
    pre.close();

    const post = openDb(path, allMigrations());
    const column = post
      .query<{ name: string; type: string; notnull: number; dflt_value: string | null }, []>(
        "SELECT name, type, `notnull`, dflt_value FROM pragma_table_info('scheduler_prefs') WHERE name = 'gate_days'",
      )
      .get();
    expect(column).toEqual({
      name: 'gate_days',
      type: 'INTEGER',
      notnull: 1,
      dflt_value: '5',
    });
    expect(JSON.stringify(post.query('SELECT * FROM notes ORDER BY id').all())).toBe(
      snapshots.notes,
    );
    expect(JSON.stringify(post.query('SELECT * FROM cards ORDER BY id').all())).toBe(
      snapshots.cards,
    );
    expect(
      JSON.stringify(post.query('SELECT * FROM review_state ORDER BY card_id, user_id').all()),
    ).toBe(snapshots.review_state);
    expect(
      post.query<
        {
          desired_retention: number;
          new_per_day: number;
          max_reviews_per_day: number;
          easy_days: string;
          leech_threshold: number;
          params_id: string | null;
          updated_at: string;
          gate_days: number;
        },
        [string]
      >(
        `SELECT desired_retention, new_per_day, max_reviews_per_day, easy_days,
                leech_threshold, params_id, updated_at, gate_days
           FROM scheduler_prefs WHERE user_id = ?`,
      ).get(userId('Nora')),
    ).toEqual({
      desired_retention: 0.93,
      new_per_day: 7,
      max_reviews_per_day: 41,
      easy_days: '[1,0,0,0,0,0,2]',
      leech_threshold: 6,
      params_id: null,
      updated_at: '2026-08-01T12:00:00.000Z',
      gate_days: 5,
    });
    post.close();
  });

  test('legacy bookmarks map to the new route without swallowing similarly named paths', async () => {
    const app = (await import('../client/src/App.tsx')) as AppModule;
    expect(typeof app.remembrallRedirect).toBe('function');

    const redirect = app.remembrallRedirect;
    expect(redirect?.({ pathname: '/scriptorium', search: '', hash: '' })).toBe(
      '/remembrall',
    );
    expect(redirect?.({ pathname: '/scriptorium/stats', search: '?user=nora', hash: '#week' }))
      .toBe('/remembrall/stats?user=nora#week');
    expect(redirect?.({ pathname: '/scriptorium/decks/family', search: '?q=hope', hash: '' }))
      .toBe('/remembrall/decks/family?q=hope');
    expect(redirect?.({ pathname: '/scriptoriumish', search: '?q=hope', hash: '#no' })).toBeNull();
  });
});
