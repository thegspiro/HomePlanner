/**
 * An export the Burrow itself wrote must restore (fix round before the beats
 * release, digest #7, #9, #12, #15). The beats' new rows name a person who was a
 * parent or a family member when they were written; a parent may later change
 * that person's role. The export keeps every such row, so each module's restore
 * must take it back as written, whatever the person's role is now. And a dinner
 * line typed to look like the export's own marker is refused when it is typed,
 * so it can never be read back as one.
 *
 * The seed's made-up house only; people are picked by role, never by name.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations } from '../server/modules/index.ts';
import { contentDifferences, restore as drillRestore } from '../server/restore-drill.ts';
import { dishText, exportDinners, readDinners } from '../server/modules/grocery/dinner.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { seedContent, seedUsers } from '../server/seed.ts';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function house(): { db: DB; dir: string; parents: string[]; members: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'beats-roles-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDb(join(dir, 'live.sqlite'), allMigrations());
  cleanups.push(() => db.close());
  seedUsers(db);
  seedContent(db);
  const ids = (role: string) => (db.query('SELECT id FROM users WHERE role = ? AND disabled_at IS NULL ORDER BY id').all(role) as { id: string }[]).map((row) => row.id);
  return { db, dir, parents: ids('admin'), members: ids('member') };
}

function drill(db: DB, dir: string): string[] {
  const out = join(dir, 'export');
  writeExport(db, out);
  const target = join(dir, 'restored.sqlite');
  drillRestore(out, target);
  const restored = openDb(target, allMigrations());
  cleanups.push(() => restored.close());
  return contentDifferences(db, restored);
}

describe('a beats row whose person changed role since it was written restores as written', () => {
  test('a face and nicknames for a member later made a guest (#9)', () => {
    const h = house();
    const member = h.members[0]!;
    h.db.query('INSERT INTO pensieve_faces (user_id, person_id, names) VALUES (?, NULL, ?)').run(member, JSON.stringify(['Bean']));
    h.db.query("UPDATE users SET role = 'guest' WHERE id = ?").run(member);
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_faces').get(), 'the corpus holds the row').toEqual({ n: 1 });
    expect(drill(h.db, h.dir)).toEqual([]);
  });

  test('countdowns and hides by a parent later made a member, and a hidden birthday of a member later made a guest (#12)', () => {
    const h = house();
    const [parent, other] = h.parents as [string, string];
    const member = h.members[0]!;
    const add = h.db.query('INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES (?, ?, ?, ?, ?, ?, ?)');
    add.run(`cd_${'a'.repeat(20)}`, 'date', null, 'The fair', '2026-12-05', parent, 'phone');
    add.run(`cd_${'b'.repeat(20)}`, 'event', 'family:abc123', null, '2026-12-06', parent, 'voice');
    const hide = h.db.query('INSERT INTO calendar_countdown_hidden (kind, person_id, day, hidden_by) VALUES (?, ?, ?, ?)');
    hide.run('christmas', null, '2026-12-25', parent);
    hide.run('birthday', member, '2027-03-01', other);
    h.db.query("UPDATE users SET role = 'member' WHERE id = ?").run(parent);
    h.db.query("UPDATE users SET role = 'guest' WHERE id = ?").run(member);
    expect(h.db.query('SELECT (SELECT COUNT(*) FROM calendar_countdowns) + (SELECT COUNT(*) FROM calendar_countdown_hidden) AS n').get(), 'the corpus holds the rows').toEqual({ n: 4 });
    expect(drill(h.db, h.dir)).toEqual([]);
  });

  test('night hours set by a parent later made a member (#15)', () => {
    const h = house();
    const parent = h.parents[0]!;
    h.db.query("INSERT INTO pensieve_front (id, rest_from, wake_at, set_by, set_at) VALUES (1, '22:00', '05:45', ?, '2026-11-22T03:00:00.000Z')").run(parent);
    h.db.query("UPDATE users SET role = 'member' WHERE id = ?").run(parent);
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_front').get(), 'the corpus holds the row').toEqual({ n: 1 });
    expect(drill(h.db, h.dir)).toEqual([]);
  });
});

describe("a dinner line can never be read back as the export's own marker (#7)", () => {
  test('a dish holding "<!--" is refused when it is typed or said, in words', () => {
    for (const dish of ['<!-- grocery-dinner:abc -->', '<!--', 'Soup <!-- and bread']) {
      expect(() => dishText(dish), dish).toThrow(/words only/);
    }
    expect(dishText('Soup < bread -- and !')).toBe('Soup < bread -- and !');
  });

  test('every dish the export writes is read back as that dish', () => {
    const h = house();
    const parent = h.parents[0]!;
    h.db.query("INSERT INTO grocery_dinners (day, dish, via, set_by, set_at) VALUES ('2026-11-24', ?, 'phone', ?, '2026-11-23T15:00:00.000Z')").run(dishText('Tacos <-- the good ones'), parent);
    const file = exportDinners(h.db)[0]!;
    expect(readDinners(file.content as string, peopleInDb(h.db)).map((row) => row.dish)).toEqual(['Tacos <-- the good ones']);
  });
});
