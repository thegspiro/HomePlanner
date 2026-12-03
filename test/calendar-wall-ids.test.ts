/**
 * The wall's id shape, held by the real migration's CHECK, the payload-id
 * reader, and the restore (run ISA wall-kit ISC-143; plan v3
 * section 5, whose in-memory probe found NULL and a NUL suffix getting past
 * the v2 CHECK).
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUser } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { HttpError } from '../server/lib/http.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { allMigrations } from '../server/modules/index.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { WALL_EVENTS_FILE, exportWallEvents } from '../server/modules/calendar/wall-events.ts';
import { WALL_ID, isWallId, rawWallId, wallIdFor } from '../server/modules/calendar/write/ids.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';

const GOOD = wallIdFor('sheet-key-00000001');
const dbs: ReturnType<typeof openDb>[] = [];
afterEach(() => dbs.splice(0).forEach((db) => db.close()));
const house = () => {
  const db = openDb(':memory:', allMigrations());
  seedUsers(db);
  dbs.push(db);
  return db;
};

describe('an id is b0 and 32 lowercase hex, and nothing else', () => {
  test('derived ids have the shape, are stable per key, and differ between keys', () => {
    expect(GOOD).toMatch(WALL_ID);
    expect(wallIdFor('sheet-key-00000001')).toBe(GOOD);
    expect(wallIdFor('sheet-key-00000002')).not.toBe(GOOD);
    for (const bad of [`${GOOD}\n`, `${GOOD}x`, GOOD.toUpperCase(), GOOD.slice(0, 33), `b1${GOOD.slice(2)}`, 'phoneevent123', null, 42]) {
      expect(isWallId(bad)).toBe(false);
    }
  });

  test('both tables refuse NULL, a NUL anywhere, uppercase, the wrong length, a blob and a number; they take the good id', () => {
    const db = house();
    const alex = userId('Alex');
    const tries: [string, unknown][] = [
      ['null', null], ['nul suffix', `${GOOD}\u0000x`], ['nul middle', `${GOOD.slice(0, 10)}\u0000${GOOD.slice(11)}`],
      ['uppercase', GOOD.toUpperCase()], ['33', GOOD.slice(0, 33)], ['35', `${GOOD}a`], ['not hex', `b0${'g'.repeat(32)}`],
      ['blob', new TextEncoder().encode(GOOD)], ['integer', 1234],
    ];
    const events = db.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', 'saved')");
    const writes = db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, outcome) VALUES (?, 'add', 'wall', 0, 'done')");
    for (const [name, value] of tries) {
      expect(() => events.run(value as string, alex), `events: ${name}`).toThrow();
      expect(() => writes.run(value as string), `writes: ${name}`).toThrow();
    }
    events.run(GOOD, alex);
    writes.run(GOOD);
    expect(db.query('SELECT google_id FROM calendar_wall_events').all()).toEqual([{ google_id: GOOD }]);
    expect(() => db.query("UPDATE calendar_wall_events SET state = 'deleted'").run()).toThrow();
    expect(() => db.query("UPDATE calendar_wall_events SET via = 'phone'").run()).toThrow();
  });

  test('a payload id is family:<wall id>; a work id, another prefix or another shape is a 403', () => {
    expect(rawWallId(`family:${GOOD}`)).toBe(GOOD);
    for (const bad of [`work:${GOOD}`, GOOD, `family:${GOOD.toUpperCase()}`, 'family:phoneevent123', `family:${GOOD}/x`, undefined]) {
      let error: unknown;
      try {
        rawWallId(bad);
      } catch (e) {
        error = e;
      }
      expect(error instanceof HttpError && error.status === 403, String(bad)).toBe(true);
    }
  });
});

describe('the export and restore carry ids, people, vias, states and the switch, and nothing else (ISC-118)', () => {
  const restoreInto = (content: string) => {
    const db = house();
    calendar.restore!(db, [{ path: WALL_EVENTS_FILE, content }], peopleInDb(db), new TextNormalization());
    return db;
  };

  test('a round trip brings back every row and the switch exactly', () => {
    const db = house();
    const ids = ['a', 'b', 'c'].map((k) => wallIdFor(`sheet-key-0000000${k}`));
    const add = db.query('INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, ?, ?)');
    add.run(ids[0]!, userId('Nora'), 'wall', 'saved');
    add.run(ids[1]!, userId('Alex'), 'voice', 'pending');
    add.run(ids[2]!, userId('Sam'), 'wall', 'removed');
    db.query('UPDATE calendar_wall_setting SET allow_adds = 1').run();
    const [file] = exportWallEvents(db);
    expect(file!.path).toBe(WALL_EVENTS_FILE);
    expect(Object.keys(JSON.parse(file!.content!))).toEqual(['version', 'allow_adds', 'events']);
    const back = restoreInto(file!.content!);
    const read = (d: typeof db) => d.query('SELECT w.google_id, u.name, w.via, w.state FROM calendar_wall_events w JOIN users u ON u.id = w.added_by ORDER BY 1').all();
    expect(read(back)).toEqual(read(db));
    expect(back.query('SELECT allow_adds FROM calendar_wall_setting').get()).toEqual({ allow_adds: 1 });
  });

  test("a voice add by Pat's guest account comes back through the whole export and restore, still hers (review T8)", () => {
    // The voice door writes rows only for a guest account; people.md carries guests, and the restore finds her by name.
    const dir = mkdtempSync(join(tmpdir(), 'burrow-wall-voice-restore-'));
    try {
      const live = openDb(join(dir, 'live.sqlite'), allMigrations());
      dbs.push(live);
      seedUsers(live);
      const pat = createUser(live, { name: 'Pat Fixture', username: 'pat.fixture', role: 'guest', auth_kind: 'password', glyph: 'P' });
      const id = wallIdFor('sheet-key-0000000v');
      live.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'voice', 'saved')").run(id, pat.id);
      writeExport(live, join(dir, 'export'));
      restore(join(dir, 'export'), join(dir, 'back.sqlite'));
      const back = openDb(join(dir, 'back.sqlite'), allMigrations());
      dbs.push(back);
      const read = (d: typeof live) => d.query('SELECT w.google_id, u.name, u.username, u.role, w.via, w.state FROM calendar_wall_events w JOIN users u ON u.id = w.added_by').all();
      expect(read(back)).toEqual([{ google_id: id, name: 'Pat Fixture', username: 'pat.fixture', role: 'guest', via: 'voice', state: 'saved' }]);
      expect(read(back)).toEqual(read(live));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a house with no wall rows and the switch off writes no file; an old export restores none', () => {
    expect(exportWallEvents(house())).toEqual([]);
    const db = house();
    calendar.restore!(db, [], peopleInDb(db), new TextNormalization());
    expect(db.query('SELECT COUNT(*) AS n FROM calendar_wall_events').get()).toEqual({ n: 0 });
    expect(db.query('SELECT allow_adds FROM calendar_wall_setting').get()).toEqual({ allow_adds: 0 });
  });

  test('anything malformed is refused, naming the file, and writes no row', () => {
    const one = (row: Record<string, unknown>, top: Record<string, unknown> = {}) =>
      JSON.stringify({ version: 1, allow_adds: false, events: [row], ...top });
    const ok = { id: GOOD, added_by: 'Nora', via: 'wall', state: 'saved' };
    for (const bad of [
      'not json', one(ok, { version: 2 }), one(ok, { allow_adds: 'no' }), one(ok, { extra: 1 }),
      one({ ...ok, id: GOOD.toUpperCase() }), one({ ...ok, id: 'phoneevent123' }), one({ ...ok, added_by: 'Nobody' }),
      one({ ...ok, via: 'phone' }), one({ ...ok, state: 'deleted' }), one({ ...ok, title: 'Pancake picnic' }),
      JSON.stringify({ version: 1, allow_adds: true, events: [ok, ok] }),
    ]) {
      const db = house();
      expect(() => calendar.restore!(db, [{ path: WALL_EVENTS_FILE, content: bad }], peopleInDb(db), new TextNormalization()))
        .toThrow(/calendar\/wall-events\.json/);
      expect(db.query('SELECT COUNT(*) AS n FROM calendar_wall_events').get()).toEqual({ n: 0 });
    }
  });
});
