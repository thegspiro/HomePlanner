import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createUser,
  listGrants,
  setDisabled,
  setGrants,
} from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { rid } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  assertPeopleSetEqual,
  countOf,
  restore,
} from '../server/restore-drill.ts';
import { seed } from '../server/seed.ts';

let tmp: string;

function freshDb(): DB {
  return openDb(join(tmp, `${rid('guest-export-db')}.sqlite`), allMigrations());
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-guest-export-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('ISC-378 guest export and restore', () => {
  test('a disabled guest carries standing, sorted access, disabled_at and grants through the drill', () => {
    const live = freshDb();
    seed(live);
    const guest = createUser(live, {
      name: 'Nana Guest',
      username: 'nana.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
      birthday: '1950-04-03',
      sort: 90,
    });
    const noAccessGuest = createUser(live, {
      name: 'Unassigned Guest',
      username: 'unassigned.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '·',
      sort: 91,
    });
    setGrants(live, guest.id, ['owlery', 'map']);
    const disabledAt = setDisabled(live, guest.id, true).disabled_at;
    expect(disabledAt).not.toBeNull();

    const exportDir = join(tmp, rid('guest-export'));
    const target = join(tmp, `${rid('guest-restored')}.sqlite`);
    writeExport(live, exportDir);

    const people = readFileSync(join(exportDir, 'people.md'), 'utf8');
    const nanaBlock = people.match(/## Nana Guest\n\n([\s\S]*?)(?=\n## |$)/)?.[1];
    const unassignedBlock = people.match(
      /## Unassigned Guest\n\n([\s\S]*?)(?=\n## |$)/,
    )?.[1];
    expect(nanaBlock).toContain('- role: guest');
    expect(nanaBlock).toContain('- standing: guest');
    expect(nanaBlock).toContain('- access: map, owlery');
    expect(nanaBlock).toContain(`- disabled: ${disabledAt}`);
    expect(unassignedBlock).toContain('- standing: guest');
    expect(unassignedBlock).toContain('- access: —');

    const before = countOf(live);
    expect(before.module_grants).toBe(2);
    expect(restore(exportDir, target)).toEqual(before);

    const restored = openDb(target, allMigrations());
    expect(
      restored
        .query<
          {
            name: string;
            role: string;
            username: string | null;
            birthday: string | null;
            disabled_at: string | null;
          },
          [string]
        >(
          `SELECT name, role, username, birthday, disabled_at
             FROM users
            WHERE id = ?`,
        )
        .get(guest.id),
    ).toEqual({
      name: guest.name,
      role: 'guest',
      username: guest.username,
      birthday: guest.birthday,
      disabled_at: disabledAt,
    });
    expect(listGrants(restored, guest.id)).toEqual(['map', 'owlery']);
    expect(listGrants(restored, noAccessGuest.id)).toEqual([]);
    expect(
      restored
        .query<{ user_id: string; module_id: string }, []>(
          'SELECT user_id, module_id FROM module_grants ORDER BY user_id, module_id',
        )
        .all(),
    ).toEqual([
      { user_id: guest.id, module_id: 'map' },
      { user_id: guest.id, module_id: 'owlery' },
    ]);
    expect(restored.query('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(() => assertPeopleSetEqual(live, restored)).not.toThrow();

    restored.close();
    live.close();
  });

  test('a legacy family-only people.md without guest fields still restores', () => {
    const live = freshDb();
    seed(live);
    const exportDir = join(tmp, rid('legacy-family-export'));
    const target = join(tmp, `${rid('legacy-family-restored')}.sqlite`);
    writeExport(live, exportDir);

    const people = readFileSync(join(exportDir, 'people.md'), 'utf8');
    expect(people).not.toContain('- standing:');
    expect(people).not.toContain('- access:');
    expect(people).not.toContain('- disabled:');
    expect(restore(exportDir, target)).toEqual(countOf(live));

    live.close();
  });
});
