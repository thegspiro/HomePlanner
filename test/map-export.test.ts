import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  mkdtempSync,
  existsSync,
  readFileSync,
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

let tmp: string;

function freshDb(): DB {
  return openDb(join(tmp, `${rid('map-export')}.sqlite`), allMigrations());
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-map-export-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("Marauder's Map export and restore", () => {
  test('mapping, curated spells, and dog sightings round-trip without an oath export', () => {
    const db = freshDb();
    seedUsers(db);
    const updatedAt = '2026-07-30T15:00:00.000Z';
    db.query(
      `INSERT INTO map_entities
         (entity_id, room, floor, x, y, kind, display_name, hidden,
          placed_by, updated_at, hero, room_x, room_y)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'light.kitchen_table',
      'kitchen',
      1,
      18.25,
      24.75,
      'light',
      'Kitchen Table',
      0,
      userId('Alex'),
      updatedAt,
      1,
      73.5,
      21.25,
    );
    db.query(
      `INSERT INTO map_entities
         (entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'camera.unsorted',
      null,
      null,
      null,
      null,
      'camera',
      'Unsorted Camera',
      1,
      null,
      updatedAt,
    );
    db.query(
      `INSERT INTO map_spells
         (entity_id, display_name, glyph, sort, cast_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).run('scene.kitchen_bright', 'Kitchen Bright', '✦', 0, 'all');
    db.query(
      'INSERT INTO map_dog_sightings (room, at) VALUES (?, ?)',
    ).run('kitchen', '2026-08-03T18:30:00.000Z');

    const entities = db
      .query<Record<string, unknown>, []>(
        'SELECT * FROM map_entities ORDER BY entity_id',
      )
      .all();
    const spells = db
      .query<Record<string, unknown>, []>(
        'SELECT * FROM map_spells ORDER BY sort, id',
      )
      .all();
    const dogSightings = db
      .query<Record<string, unknown>, []>(
        'SELECT * FROM map_dog_sightings ORDER BY room',
      )
      .all();
    expect(entities.length).toBeGreaterThan(0);
    expect(spells.length).toBeGreaterThan(0);
    expect(dogSightings.length).toBeGreaterThan(0);
    const exportDir = join(tmp, rid('map-export-dir'));
    writeExport(db, exportDir);

    expect(
      JSON.parse(
        readFileSync(join(exportDir, 'map', 'entities.json'), 'utf8'),
      ),
    ).toEqual({ coordinate_system: 'house-plan-1067-v3', entities });
    expect(existsSync(join(exportDir, 'map', 'oath.json'))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(exportDir, 'manifest.json'), 'utf8')) as { files: string[] };
    expect(manifest.files).not.toContain('map/oath.json');
    expect(
      JSON.parse(readFileSync(join(exportDir, 'map', 'spells.json'), 'utf8')),
    ).toEqual(spells);
    expect(
      JSON.parse(
        readFileSync(join(exportDir, 'map', 'dog-sightings.json'), 'utf8'),
      ),
    ).toEqual(dogSightings);

    const target = join(tmp, `${rid('map-restored')}.sqlite`);
    expect(restore(exportDir, target)).toEqual(countOf(db));
    const restored = openDb(target, allMigrations());
    expect(
      restored
        .query<Record<string, unknown>, []>(
          'SELECT * FROM map_entities ORDER BY entity_id',
        )
        .all(),
    ).toEqual(entities);
    expect(restored.query('PRAGMA table_info(map_oath)').all()).toEqual([]);
    expect(
      restored
        .query<Record<string, unknown>, []>(
          'SELECT * FROM map_spells ORDER BY sort, id',
        )
        .all(),
    ).toEqual(spells);
    expect(
      restored
        .query<Record<string, unknown>, []>(
          'SELECT * FROM map_dog_sightings ORDER BY room',
        )
        .all(),
    ).toEqual(dogSightings);
    restored.close();
    db.close();
  });

  test('restore rejects malformed map rows instead of silently accepting them', () => {
    const db = freshDb();
    seedUsers(db);
    db.query(
      `INSERT INTO map_entities
         (entity_id, kind, display_name, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run(
      'light.malformed_probe',
      'light',
      'Malformed Probe',
      '2026-07-30T15:00:00.000Z',
    );
    const malformed = [
      ['hidden', (row: Record<string, unknown>) => { row.hidden = 2; }],
      ['hero', (row: Record<string, unknown>) => { row.hero = 2; }],
      ['room_x below range', (row: Record<string, unknown>) => { row.room_x = -0.01; }],
      ['room_y above range', (row: Record<string, unknown>) => { row.room_y = 100.01; }],
      ['room_x non-finite', (row: Record<string, unknown>) => { row.room_x = 99; }, true],
    ] as const;
    expect(malformed.length).toBeGreaterThan(0);
    for (const [label, mutate, nonFinite = false] of malformed) {
      const exportDir = join(tmp, rid(`map-malformed-${label}`));
      writeExport(db, exportDir);
      const entitiesPath = join(exportDir, 'map', 'entities.json');
      const envelope = JSON.parse(readFileSync(entitiesPath, 'utf8')) as {
        coordinate_system: string; entities: Record<string, unknown>[];
      };
      const entities = envelope.entities;
      expect(entities.length).toBeGreaterThan(0);
      mutate(entities[0]!);
      let serialized = JSON.stringify(envelope, null, 2) + '\n';
      if (nonFinite) {
        serialized = serialized.replace('"room_x": 99', '"room_x": 1e309');
        expect(serialized).toContain('"room_x": 1e309');
      }
      writeFileSync(entitiesPath, serialized);
      expect(() =>
        restore(
          exportDir,
          join(tmp, `${rid('map-malformed-restored')}.sqlite`),
        ),
      ).toThrow(/map\/entities\.json row 0 is malformed/);
    }
    db.close();
  });

  test.each([
    ['unknown system', { coordinate_system: 'unknown-house' }, 'map/entities.json has an unknown coordinate system'],
    // The envelope arrived with v2: v2 and v3 exports may carry one, v1 never did.
    ['v1 envelope', { coordinate_system: 'house-plan-1067-v1' }, 'map/entities.json envelope requires a v2 or v3 coordinate system'],
    ['extra key', { extra: true }, 'map/entities.json must contain an array or a coordinate_system/entities object'],
    ['missing system', { coordinate_system: undefined }, 'map/entities.json must contain an array or a coordinate_system/entities object'],
    ['non-array entities', { entities: {} }, 'map/entities.json entities must contain an array'],
  ] as const)('restore refuses an invalid Map envelope (%s) before inserting any Map row', (_label, invalid, error) => {
    const db = freshDb();
    seedUsers(db);
    db.query(
      `INSERT INTO map_entities (entity_id, kind, display_name, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run('light.layout_probe', 'light', 'Layout probe', '2026-07-30T15:00:00.000Z');
    const exportDir = join(tmp, rid('map-unknown-layout'));
    writeExport(db, exportDir);
    const entitiesPath = join(exportDir, 'map', 'entities.json');
    const exported = JSON.parse(readFileSync(entitiesPath, 'utf8'));
    const entities = exported.entities;
    expect(entities.length).toBeGreaterThan(0);
    writeFileSync(entitiesPath,
      JSON.stringify({ coordinate_system: 'house-plan-1067-v3', entities, ...invalid }) + '\n');
    const target = join(tmp, `${rid('map-unknown-layout-restored')}.sqlite`);
    expect(() => restore(exportDir, target)).toThrow(error);
    const restored = openDb(target, allMigrations());
    for (const table of ['map_entities', 'map_spells', 'map_dog_sightings']) {
      expect(restored.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n).toBe(0);
    }
    restored.close();
    db.close();
  });

  test('restore rejects malformed spell rows and rolls the whole map import back', () => {
    const db = freshDb();
    seedUsers(db);
    db.query(
      `INSERT INTO map_entities
         (entity_id, kind, display_name, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run('light.rollback_probe', 'light', 'Rollback probe', '2026-08-03T12:00:00.000Z');
    db.query(
      `INSERT INTO map_spells
         (entity_id, display_name, glyph, sort, cast_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).run('automation.rollback_probe', 'Rollback spell', '✦', 0, 'all');

    const exportDir = join(tmp, rid('map-bad-spell-export'));
    writeExport(db, exportDir);
    const spellsPath = join(exportDir, 'map', 'spells.json');
    const spells = JSON.parse(readFileSync(spellsPath, 'utf8')) as Record<string, unknown>[];
    expect(spells.length).toBeGreaterThan(0);
    spells[0]!.cast_by = 'children';
    writeFileSync(spellsPath, JSON.stringify(spells, null, 2) + '\n');

    const target = join(tmp, `${rid('map-bad-spell-restored')}.sqlite`);
    expect(() => restore(exportDir, target)).toThrow(
      /map\/spells\.json row 0 is malformed/,
    );
    const rolledBack = openDb(target, allMigrations());
    expect(
      rolledBack.query<{ n: number }, []>(
        'SELECT COUNT(*) AS n FROM map_entities',
      ).get()?.n,
    ).toBe(0);
    expect(
      rolledBack.query<{ n: number }, []>(
        'SELECT COUNT(*) AS n FROM map_spells',
      ).get()?.n,
    ).toBe(0);
    rolledBack.close();
    db.close();
  });

  test('restore rejects malformed dog sightings and rolls every map insert back', () => {
    const db = freshDb();
    seedUsers(db);
    db.query(
      `INSERT INTO map_entities
         (entity_id, kind, display_name, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run('light.dog_rollback_probe', 'light', 'Dog rollback probe', '2026-08-03T12:00:00.000Z');
    db.query(
      `INSERT INTO map_spells
         (entity_id, display_name, glyph, sort, cast_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).run('scene.dog_rollback_probe', 'Dog rollback spell', '✦', 0, 'all');
    db.query(
      'INSERT INTO map_dog_sightings (room, at) VALUES (?, ?)',
    ).run('entry', '2026-08-03T12:30:00.000Z');

    const exportDir = join(tmp, rid('map-bad-dog-export'));
    writeExport(db, exportDir);
    const dogsPath = join(exportDir, 'map', 'dog-sightings.json');
    const dogs = JSON.parse(readFileSync(dogsPath, 'utf8')) as Record<string, unknown>[];
    expect(dogs.length).toBeGreaterThan(0);
    dogs[0]!.at = 'not-a-time';
    writeFileSync(dogsPath, JSON.stringify(dogs, null, 2) + '\n');

    const target = join(tmp, `${rid('map-bad-dog-restored')}.sqlite`);
    expect(() => restore(exportDir, target)).toThrow(
      /map\/dog-sightings\.json row 0 is malformed/,
    );
    const rolledBack = openDb(target, allMigrations());
    for (const table of ['map_entities', 'map_spells', 'map_dog_sightings']) {
      expect(
        rolledBack.query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM ${table}`,
        ).get()?.n,
      ).toBe(0);
    }
    rolledBack.close();
    db.close();
  });

  test('legacy exports may omit both map files, but a half-present map export fails closed', () => {
    const db = freshDb();
    seedUsers(db);

    const legacyDir = join(tmp, rid('map-legacy-export'));
    writeExport(db, legacyDir);
    rmSync(join(legacyDir, 'map'), { recursive: true });
    expect(() =>
      restore(legacyDir, join(tmp, `${rid('map-legacy-restored')}.sqlite`)),
    ).not.toThrow();

    const preSpellsDir = join(tmp, rid('map-pre-spells-export'));
    writeExport(db, preSpellsDir);
    rmSync(join(preSpellsDir, 'map', 'spells.json'));
    rmSync(join(preSpellsDir, 'map', 'dog-sightings.json'));
    expect(() =>
      restore(preSpellsDir, join(tmp, `${rid('map-pre-spells-restored')}.sqlite`)),
    ).not.toThrow();

    const preDogsDir = join(tmp, rid('map-pre-dogs-export'));
    writeExport(db, preDogsDir);
    rmSync(join(preDogsDir, 'map', 'dog-sightings.json'));
    expect(() =>
      restore(preDogsDir, join(tmp, `${rid('map-pre-dogs-restored')}.sqlite`)),
    ).not.toThrow();

    const dogsWithoutSpellsDir = join(tmp, rid('map-dogs-without-spells'));
    writeExport(db, dogsWithoutSpellsDir);
    rmSync(join(dogsWithoutSpellsDir, 'map', 'spells.json'));
    expect(() =>
      restore(
        dogsWithoutSpellsDir,
        join(tmp, `${rid('map-dogs-without-spells-restored')}.sqlite`),
      ),
    ).toThrow(/map export is incomplete/);

    for (const missing of ['entities.json']) {
      const incompleteDir = join(tmp, rid('map-incomplete-export'));
      writeExport(db, incompleteDir);
      rmSync(join(incompleteDir, 'map', missing));
      expect(() =>
        restore(
          incompleteDir,
          join(tmp, `${rid('map-incomplete-restored')}.sqlite`),
        ),
      ).toThrow(/map export is incomplete/);
    }
    db.close();
  });

  test('restore enforces canonical room floors and ignores legacy oath data', () => {
    const db = freshDb();
    seedUsers(db);
    db.query(
      `INSERT INTO map_entities
         (entity_id, room, floor, x, y, kind, display_name, hidden, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'light.canonical_probe',
      'kitchen',
      1,
      18,
      25,
      'light',
      'Canonical Probe',
      0,
      '2026-07-30T15:00:00.000Z',
    );

    const wrongFloorDir = join(tmp, rid('map-wrong-floor-export'));
    writeExport(db, wrongFloorDir);
    const wrongFloorPath = join(wrongFloorDir, 'map', 'entities.json');
    const wrongFloorEnvelope = JSON.parse(
      readFileSync(wrongFloorPath, 'utf8'),
    ) as { coordinate_system: string; entities: Record<string, unknown>[] };
    wrongFloorEnvelope.entities[0]!.floor = 2;
    writeFileSync(
      wrongFloorPath,
      JSON.stringify(wrongFloorEnvelope, null, 2) + '\n',
    );
    expect(() =>
      restore(
        wrongFloorDir,
        join(tmp, `${rid('map-wrong-floor-restored')}.sqlite`),
      ),
    ).toThrow(/map\/entities\.json row 0 is malformed/);

    const legacyDir = join(tmp, rid('map-main-export'));
    writeExport(db, legacyDir);
    // origin/main exports include this file and list it in the manifest.
    const oathPath = join(legacyDir, 'map', 'oath.json');
    writeFileSync(oathPath, '[{"user_id":"missing-user","day":"bad","sworn_at":"bad"}]\n');
    const manifestPath = join(legacyDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: string[] };
    manifest.files.push('map/oath.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    const target = join(tmp, `${rid('map-main-restored')}.sqlite`);
    expect(restore(legacyDir, target)).toEqual(countOf(db));
    const restored = openDb(target, allMigrations());
    expect(restored.query('PRAGMA table_info(map_oath)').all()).toEqual([]);
    restored.close();
    db.close();
  });
});
