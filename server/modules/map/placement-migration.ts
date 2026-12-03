import type { DB } from '../../db.ts';
import { MAP_PLAN } from './plan.ts';
import { MAP_PLAN_V1 } from './plan-v1.ts';
import { MAP_PLAN_V2 } from './plan-v2.ts';
import { ROOM_CROPS as LEGACY_CROPS } from './legacy-roomart.ts';
import { clampToPolygon, pointInPolygon } from './geometry.ts';

// New exports carry this marker. Exports without it use the pre-house-plan
// coordinates and must be projected when restored into a migrated database.
export const MAP_LAYOUT_VERSION_V1 = 'house-plan-1067-v1';
export const MAP_LAYOUT_VERSION_V2 = 'house-plan-1067-v2';
export const MAP_LAYOUT_VERSION = 'house-plan-1067-v3';

export type LegacyPlacedEntity = { entity_id: string; room: string | null; floor?: number | null; x: number | null; y: number | null; room_x?: number | null; room_y?: number | null };

/** Project from the old floor crop to the accepted house crop, then keep pins inside the room. */
export function reprojectMapEntity<T extends LegacyPlacedEntity>(row: T): T {
  if (!row.room || row.x === null || row.y === null) return row;
  const old = LEGACY_CROPS[row.room];
  const next = MAP_PLAN_V1.rooms[row.room as keyof typeof MAP_PLAN_V1.rooms];
  if (!old || !next) return row;
  const relativeX = row.room_x ?? ((row.x * 10 - old.x) / old.w * 100);
  const relativeY = row.room_y ?? ((row.y * 6.4 - old.y) / old.h * 100);
  const projected = { x: next.crop.x + next.crop.w * relativeX / 100,
    y: next.crop.y + next.crop.h * relativeY / 100 };
  const clamped = clampToPolygon(projected, next.polygon, next.center);
  if (!pointInPolygon(clamped, next.polygon)) throw new Error(`Migration left ${row.entity_id} outside ${row.room}`);
  return { ...row, x: clamped.x / MAP_PLAN_V1.canvas.width * 100,
    y: clamped.y / MAP_PLAN_V1.canvas.height * 100 };
}

/** Move a pin from the frozen 1067-v1 room box to the frozen v2 room box. */
export function reprojectV1MapEntity<T extends LegacyPlacedEntity>(row: T): T {
  if (!row.room || row.x === null || row.y === null) return row;
  const old = MAP_PLAN_V1.rooms[row.room as keyof typeof MAP_PLAN_V1.rooms];
  const next = MAP_PLAN_V2.rooms[row.room as keyof typeof MAP_PLAN_V2.rooms];
  if (!old || !next) return row;
  const oldX = row.x * MAP_PLAN_V1.canvas.width / 100;
  const oldY = row.y * MAP_PLAN_V1.canvas.height / 100;
  const projected = { x: next.crop.x + (oldX - old.crop.x) / old.crop.w * next.crop.w,
    y: next.crop.y + (oldY - old.crop.y) / old.crop.h * next.crop.h };
  const clamped = clampToPolygon(projected, next.polygon, next.center);
  if (!pointInPolygon(clamped, next.polygon)) throw new Error(`Migration left ${row.entity_id} outside ${row.room}`);
  return { ...row, x: clamped.x / MAP_PLAN_V2.canvas.width * 100, y: clamped.y / MAP_PLAN_V2.canvas.height * 100 };
}

/** Preserve relative position in the v2 room box, then clamp into v3 geometry. */
export function reprojectV2MapEntity<T extends LegacyPlacedEntity>(row: T): T {
  if (!row.room || row.x === null || row.y === null || (row.floor !== undefined && row.floor !== 2)) return row;
  const old = MAP_PLAN_V2.rooms[row.room as keyof typeof MAP_PLAN_V2.rooms];
  const next = MAP_PLAN.rooms[row.room as keyof typeof MAP_PLAN.rooms];
  if (!old || !next || old.floor !== 2 || next.floor !== 2) return row;
  const oldX = row.x * MAP_PLAN_V2.canvas.width / 100;
  const oldY = row.y * MAP_PLAN_V2.canvas.height / 100;
  const projected = {
    x: next.crop.x + (oldX - old.crop.x) / old.crop.w * next.crop.w,
    y: next.crop.y + (oldY - old.crop.y) / old.crop.h * next.crop.h,
  };
  const clamped = clampToPolygon(projected, next.polygon, next.center);
  if (!pointInPolygon(clamped, next.polygon)) throw new Error(`Migration left ${row.entity_id} outside ${row.room}`);
  return { ...row, x: clamped.x / MAP_PLAN.canvas.width * 100, y: clamped.y / MAP_PLAN.canvas.height * 100 };
}

/** Called once by map/009 migration, inside the schema ledger transaction. */
export function migrateMapPlacements(db: DB): void {
  const columns = db.query<{ name: string }, []>('PRAGMA table_info(map_entities)').all();
  const hasRoomX = columns.some(column => column.name === 'room_x');
  const hasRoomY = columns.some(column => column.name === 'room_y');
  const rows = db.query<LegacyPlacedEntity, []>(
    `SELECT entity_id, room, x, y, ${hasRoomX ? 'room_x' : 'NULL AS room_x'}, ${hasRoomY ? 'room_y' : 'NULL AS room_y'} FROM map_entities WHERE room IS NOT NULL AND x IS NOT NULL AND y IS NOT NULL ORDER BY entity_id`,
  ).all();
  for (const row of rows) {
    const next = reprojectMapEntity(row);
    db.query('UPDATE map_entities SET x = ?, y = ? WHERE entity_id = ?').run(next.x, next.y, row.entity_id);
  }
}

/** Called once by map/010 after the unchanged v1 projection. */
export function migrateRoomierMapPlacements(db: DB): void {
  const rows = db.query<LegacyPlacedEntity, []>(
    'SELECT entity_id,room,x,y FROM map_entities WHERE room IS NOT NULL AND x IS NOT NULL AND y IS NOT NULL ORDER BY entity_id',
  ).all();
  for (const row of rows) {
    const next = reprojectV1MapEntity(row);
    db.query('UPDATE map_entities SET x = ?, y = ? WHERE entity_id = ?').run(next.x, next.y, row.entity_id);
  }
}

/** Called once by map/011 after v2, in the same schema-ledger transaction. */
export function migrateSameWallsMapPlacements(db: DB): void {
  const rows = db.query<LegacyPlacedEntity, []>(
    'SELECT entity_id,room,floor,x,y FROM map_entities WHERE floor = 2 AND room IS NOT NULL AND x IS NOT NULL AND y IS NOT NULL ORDER BY entity_id',
  ).all();
  for (const row of rows) {
    const next = reprojectV2MapEntity(row);
    if (next === row) continue;
    db.query('UPDATE map_entities SET x = ?, y = ? WHERE entity_id = ?').run(next.x, next.y, row.entity_id);
  }
}

/**
 * Frozen coordinates for map/012_wall_expansion across the generic 2-floor sample house.
 * Every point lies strictly inside its room's polygon and spaces >= 64 px apart on the 1920x1080 wall.
 */
export const WALL_EXPANSION_PLACEMENTS: readonly (readonly [string, string, 1 | 2, number, number])[] = [
  // Floor 1 individual bulbs
  ['light.starter_garage', 'garage', 1, 28, 70],
  ['light.starter_entry', 'entry', 1, 52, 65],
  ['light.starter_stairs_lower', 'stairs1', 1, 70, 59],
  ['light.starter_porch', 'porch', 1, 65, 91],
  ['light.starter_patio', 'dining', 1, 24, 20],
  // Floor 2 individual bulbs
  ['light.starter_hall_north', 'hallway', 2, 52, 48],
  ['light.starter_hall_south', 'hallway', 2, 52, 65],
  ['light.starter_stairs_upper', 'stairs2', 2, 74, 46],
  ['light.kids_room_2_1', 'kids-2', 2, 68, 65],
  ['light.kids_room_2_2', 'kids-2', 2, 80, 65],
  ['light.kids_room_1_1', 'kids-1', 2, 22, 48],
  ['light.kids_room_1_2', 'kids-1', 2, 33, 48],
  ['light.family_bath_1', 'bath', 2, 32, 64],
  ['light.family_bath_2', 'bath', 2, 38, 64],
  // Sonos speakers
  ['media_player.starter_kitchen', 'kitchen', 1, 48, 30],
  ['media_player.starter_living', 'living', 1, 74, 42],
  ['media_player.starter_primary_bedroom', 'master', 2, 35, 30],
  ['media_player.starter_primary_bath', 'master-bath', 2, 73, 26],
  ['media_player.starter_playroom', 'playroom', 2, 22, 80],
  ['media_player.starter_kids_2', 'kids-2', 2, 74, 78],
  ['media_player.starter_kids_1', 'kids-1', 2, 28, 53],
  // Common-area cameras
  ['camera.starter_entry', 'entry', 1, 52, 80],
  ['camera.starter_dining', 'dining', 1, 24, 32],
  ['camera.starter_stairs', 'stairs1', 1, 80, 59],
  ['camera.starter_hallway', 'hallway', 2, 52, 80],
  ['camera.playroom', 'playroom', 2, 34, 80],
];

/** Called once by map/012_wall_expansion, inside the schema ledger transaction. */
export function migrateWallExpansionPlacements(db: DB): void {
  const place = db.query(
    'UPDATE map_entities SET room = ?, floor = ?, x = ?, y = ?, hidden = 0 WHERE entity_id = ? AND room IS NULL',
  );
  for (const [entityId, room, floor, x, y] of WALL_EXPANSION_PLACEMENTS) {
    place.run(room, floor, x, y, entityId);
  }
}
