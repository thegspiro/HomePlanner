import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { collectExport, writeExport } from '../server/export.ts';
import { rid } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { seedFeeds } from '../server/modules/calendar/feeds.ts';
import { NOT_IN_THE_EXPORT, contentDifferences, countOf, restore } from '../server/restore-drill.ts';
import { seedContent, seedUsers } from '../server/seed.ts';

const NOW = Date.parse('2026-08-29T19:00:00Z');

/** A work title nobody should ever find in a git repository. */
const WORK_TITLE = 'ThreatLocker renewal — $220k';
const FAMILY_TITLE = 'Nora orthodontist';
const ACCOUNT = 'alex@example.com';

const ENV = [
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_CLIENT_ID',
  'BURROW_CAL_FAMILY_CLIENT_SECRET',
  'BURROW_CAL_WORK_CLIENT_ID',
  'BURROW_CAL_WORK_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_WORK_REFRESH_TOKEN',
  'BURROW_CAL_WORK_CALENDAR_ID',
  'BURROW_CAL_WORK_PERSON',
  'BURROW_CAL_WORK_LABEL',
] as const;

let tmp: string;

function freshDb(label: string): DB {
  return openDb(join(tmp, `${rid(label)}.sqlite`), allMigrations());
}

/** A live-looking mirror: two feeds, two events, one of them Alex's business. */
function populate(db: DB): void {
  seedUsers(db);
  seedFeeds(db, NOW);
  db.transaction(() => {
    db.query(
      "UPDATE calendar_feeds SET state = 'connected', account_email = ?, last_synced_at = ?",
    ).run(ACCOUNT, new Date(NOW).toISOString());
    db.query(
      `INSERT INTO calendar_events
         (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
       VALUES (?, 'family', ?, 'Oak Valley', 0, ?, ?, NULL, NULL, ?)`,
    ).run(
      'family:evt_ortho',
      FAMILY_TITLE,
      Date.parse('2026-08-29T15:00:00Z'),
      Date.parse('2026-08-29T16:00:00Z'),
      '2026-08-20T12:00:00.000Z',
    );
    db.query(
      `INSERT INTO calendar_events
         (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
       VALUES (?, 'work', ?, NULL, 1, NULL, NULL, '2026-08-29', '2026-08-30', ?)`,
    ).run('work:evt_renewal', WORK_TITLE, '2026-08-28T12:00:00.000Z');
  })();
}

/** One event the wall added, by id only (wall beats F7). */
const WALL_ID = `b0${'5'.repeat(32)}`;
function addWallRow(db: DB, id = WALL_ID): void {
  db.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) SELECT ?, id, 'wall', 'saved' FROM users WHERE name = 'Nora'").run(id);
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-export-'));
});

afterEach(() => {
  for (const name of ENV) delete process.env[name];
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('the mirror is transient, and stays out of the export', () => {
  test('with no wall rows it writes no file; with rows, exactly calendar/wall-events.json', () => {
    const db = freshDb('export-empty');
    populate(db);
    expect(calendar.exportContent(db)).toEqual([]);
    addWallRow(db);
    expect(calendar.exportContent(db).map(({ path }) => path)).toEqual(['calendar/wall-events.json']);
    db.close();
  });

  test('only calendar/wall-events.json under calendar/, and no calendar title, account or place anywhere', () => {
    const db = freshDb('export-sweep');
    populate(db);
    addWallRow(db);
    const exportDir = join(tmp, rid('export-dir'));
    writeExport(db, exportDir);

    // Audit the audit: the sweep must be looking at a real, populated export.
    const files = collectExport(db);
    expect(files.length).toBeGreaterThan(3);
    expect(files.map(({ path }) => path)).toContain('people.md');
    const dirs = readdirSync(exportDir);
    expect(dirs.length).toBeGreaterThan(2);
    expect(readdirSync(join(exportDir, 'calendar'))).toEqual(['wall-events.json']);
    expect(files.filter(({ path }) => path.startsWith('calendar/')).map(({ path }) => path)).toEqual(['calendar/wall-events.json']);

    // …and that the rows it is sweeping for genuinely exist in the database.
    expect(
      db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(2);

    const everything = files.map(({ content }) => content ?? '').join('\n');
    expect(everything.length).toBeGreaterThan(1000);
    for (const forbidden of [WORK_TITLE, FAMILY_TITLE, ACCOUNT, 'ThreatLocker', 'calendar_events']) {
      expect(everything).not.toContain(forbidden);
    }

    // On disk too, not merely in the collected list.
    const onDisk = readdirSync(exportDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    expect(onDisk.length).toBeGreaterThan(3);
    const bytes = onDisk.map((path) => readFileSync(path, 'utf8')).join('\n');
    expect(bytes).not.toContain(WORK_TITLE);
    expect(bytes).not.toContain(ACCOUNT);

    db.close();
  });

  test('the old secrets sweep still holds with the new tables present', () => {
    const db = freshDb('export-secrets');
    populate(db);
    db.query("UPDATE users SET secret_hash = '$argon2id$v=19$m=65536,t=2,p=1$abc$def'").run();
    db.query(
      `INSERT INTO agent_tokens (id, name, token_hash, scopes, created_at, user_id)
       VALUES ('agt_cal', 'calendar probe', 'CALENDAR_TOKEN_HASH_CANARY', 'calendar:read', ?, NULL)`,
    ).run(new Date(NOW).toISOString());

    const files = collectExport(db);
    expect(files).not.toHaveLength(0);
    const everything = files.map(({ content }) => content ?? '').join('\n');
    expect(everything).not.toContain('$argon2');
    expect(everything.toLowerCase()).not.toContain('secret_hash');
    expect(everything).not.toContain('token_hash');
    expect(everything).not.toContain('CALENDAR_TOKEN_HASH_CANARY');
    // Nor does a refresh token ever reach a row in the first place.
    const schema = db
      .query<{ sql: string }, []>(
        "SELECT group_concat(sql) AS sql FROM sqlite_master WHERE name LIKE 'calendar_%'",
      )
      .get()!.sql;
    expect(schema).not.toMatch(/refresh|token|secret/i);
    db.close();
  });
});

describe('the restore drill knows both tables are meant to be missing', () => {
  test('the transient list names them, with a reason', () => {
    expect(Object.keys(NOT_IN_THE_EXPORT)).toContain('calendar_feeds');
    expect(Object.keys(NOT_IN_THE_EXPORT)).toContain('calendar_events');
    expect(NOT_IN_THE_EXPORT.calendar_feeds).toMatch(/transient|rebuilt/i);
    expect(NOT_IN_THE_EXPORT.calendar_events).toMatch(/re-synced|read-only/i);
  });

  test('the drill counts every other table and passes with a populated mirror', () => {
    const live = freshDb('drill-live');
    populate(live);
    const exportDir = join(tmp, rid('drill-dir'));
    const target = join(tmp, `${rid('drill-restored')}.sqlite`);
    writeExport(live, exportDir);

    const before = countOf(live);
    // Neither calendar table is counted…
    expect(Object.keys(before)).not.toContain('calendar_feeds');
    expect(Object.keys(before)).not.toContain('calendar_events');
    // …while the drill is still genuinely counting the rest of the house.
    expect(Object.keys(before).length).toBeGreaterThan(15);
    expect(before.users).toBe(6);

    const after = restore(exportDir, target);
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    expect(keys).not.toHaveLength(0);
    const mismatches = keys.filter((key) => before[key] !== after[key]);
    expect(mismatches).toEqual([]);

    // The restored Burrow has the two tables — empty, waiting for a sync.
    const restored = openDb(target, allMigrations());
    expect(
      restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(0);
    expect(
      restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_feeds').get()!.n,
    ).toBe(0);
    expect(restored.query('PRAGMA foreign_key_check').all()).toEqual([]);

    // …and one seed brings them back, from the environment, with no export.
    seedFeeds(restored, NOW);
    expect(
      restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_feeds').get()!.n,
    ).toBe(2);

    restored.close();
    live.close();
  });
});

describe('the restore drill compares the wall\'s own events field by field (wall beats F7, ISC-118)', () => {
  test('saved, pending and removed rows and the switch come back exactly; one changed id with the same count fails', () => {
    const live = freshDb('drill-wall-live');
    populate(live);
    // The comparison needs a house with decks and notes, as any real one has.
    seedContent(live);
    for (const [digit, state] of [['1', 'saved'], ['2', 'pending'], ['3', 'removed']] as const) {
      live.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) SELECT ?, id, 'wall', ? FROM users WHERE name = 'Alex'")
        .run(`b0${digit.repeat(32)}`, state);
    }
    live.query('UPDATE calendar_wall_setting SET allow_adds = 1').run();
    const exportDir = join(tmp, rid('drill-wall-dir'));
    const target = join(tmp, `${rid('drill-wall-restored')}.sqlite`);
    writeExport(live, exportDir);
    expect(readdirSync(join(exportDir, 'calendar'))).toEqual(['wall-events.json']);
    restore(exportDir, target);
    const restored = openDb(target, allMigrations());
    expect(contentDifferences(live, restored)).toEqual([]);
    expect(restored.query('SELECT COUNT(*) AS n FROM calendar_wall_events').get()).toEqual({ n: 3 });
    // Audit the audit: the same count with one id changed is a difference.
    restored.query('UPDATE calendar_wall_events SET google_id = ? WHERE google_id = ?').run(`b0${'4'.repeat(32)}`, `b0${'1'.repeat(32)}`);
    expect(contentDifferences(live, restored).join('\n')).toContain('calendar_wall_events');
    restored.close();
    live.close();
  });
});
