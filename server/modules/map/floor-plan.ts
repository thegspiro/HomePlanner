/**
 * A house's own floor plan, uploaded in the Keeper's Desk instead of built into
 * the image as a house pack (house.ts).
 *
 * Each floor holds one picture, kept twice: `picture` as it was uploaded, for
 * the Keeper's editor, and `ink`, the same drawing as ink lines on nothing,
 * laid over the parchment on the family Map and the wall. The Keeper boxes the
 * rooms on it. As soon as one floor has a picture the Map's rooms are those
 * boxes and nothing else; with none it is the house pack, untouched.
 */
import type { DB } from '../../db.ts';
import type { ExportFile } from '../../module.ts';
import { hasScope, type Actor } from '../../auth.ts';
import type { HAState, HomeAreas } from '../../ha.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { now, rid } from '../../lib/ids.ts';
import { exactKeys, fileText, validIso } from '../../lib/restore.ts';
import { classifyMedia, discardUnreferencedMediaRow, storeMedia } from '../../media.ts';
import { MAP_PLAN } from './plan.ts';
import type { RoomArt } from './roomart.ts';
import type { MapRoom } from './rooms.ts';
import { deriveMapKind, houseDisplayName } from './seed.ts';

export type Floor = 1 | 2;
export type FloorPlanRow = {
  floor: Floor;
  picture_media_id: string;
  ink_media_id: string;
  added_by: string | null;
  updated_at: string;
};
export type PlanRoomRow = {
  id: string;
  floor: Floor;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  ha_area: string | null;
  updated_at: string;
};
export type FloorPlanHouse = {
  plans: FloorPlanRow[];
  boxes: PlanRoomRow[];
  rooms: MapRoom[];
};

const CANVAS = MAP_PLAN.canvas;
/** A room smaller than this cannot hold a finger-sized mark. */
const MIN_ROOM = 24;
const MAX_ROOMS = 80;
const MAX_LABEL = 40;
const MAX_INK_SIDE = 4096;
const ROOM_ID = /^r-[a-z0-9-]{4,64}$/;
const MEDIA_ID = /^[0-9a-f]{64}$/;
const PLAN_FILE = 'map/plan.json';

const plansOf = (db: DB) => db
  .query<FloorPlanRow, []>('SELECT floor, picture_media_id, ink_media_id, added_by, updated_at FROM map_plans ORDER BY floor')
  .all();
const boxesOf = (db: DB) => db
  .query<PlanRoomRow, []>('SELECT id, floor, label, x, y, w, h, ha_area, updated_at FROM map_rooms ORDER BY floor, label, id')
  .all();

/** The uploaded house, or null while the Map shows the house pack. A floor without a picture has no rooms. */
export function floorPlanHouse(db: DB): FloorPlanHouse | null {
  const plans = plansOf(db);
  if (!plans.length) return null;
  const drawn = new Set(plans.map((plan) => plan.floor));
  const boxes = boxesOf(db).filter((room) => drawn.has(room.floor));
  return {
    plans,
    boxes,
    rooms: boxes.map((room) => ({
      id: room.id,
      label: room.label,
      floor: room.floor,
      cx: (room.x + room.w / 2) / CANVAS.width * 100,
      cy: (room.y + room.h / 2) / CANVAS.height * 100,
    })),
  };
}

export function floorPlanUrls(house: FloorPlanHouse, url: (inkId: string) => string): Record<Floor, string | null> {
  const of = (floor: Floor) => {
    const plan = house.plans.find((candidate) => candidate.floor === floor);
    return plan ? url(plan.ink_media_id) : null;
  };
  return { 1: of(1), 2: of(2) };
}

/** Each room's close-up is its own box of the whole floor's ink. */
export function floorPlanArt(house: FloorPlanHouse, url: (inkId: string) => string): Record<string, RoomArt> {
  const urls = floorPlanUrls(house, url);
  return Object.fromEntries(house.boxes.map(({ id, floor, x, y, w, h }) => [
    id, { crop: { x, y, w, h }, art: urls[floor]!, wholeFloor: true as const },
  ]));
}

export function isFloorPlanInk(db: DB, mediaId: string): boolean {
  return db.query('SELECT 1 FROM map_plans WHERE ink_media_id = ? LIMIT 1').get(mediaId) !== null;
}

/** The media door's verdict: the plan of the house is for whoever may open the Map. */
export function maySeeFloorPlan(db: DB, actor: Actor, mediaId: string): boolean | null {
  const ours = db
    .query('SELECT 1 FROM map_plans WHERE picture_media_id = ?1 OR ink_media_id = ?1 LIMIT 1')
    .get(mediaId);
  return ours === null ? null : hasScope(actor, 'map:read');
}

// ------------------------------------------------------------------ pictures

export function planFloor(value: unknown): Floor {
  if (value === '1' || value === 1) return 1;
  if (value === '2' || value === 2) return 2;
  throw badRequest('floor must be 1 or 2');
}

async function planImage(value: unknown, field: string, kinds: readonly string[]): Promise<File> {
  if (!(value instanceof File)) throw badRequest(`${field} is missing from the upload`);
  const header = new Uint8Array(await value.slice(0, 32).arrayBuffer());
  const type = classifyMedia(header);
  if (!type || !kinds.includes(type.mime)) throw badRequest('a floor plan must be a PNG, JPG or WebP picture');
  if (field === 'ink') {
    // A PNG's IHDR is always its first chunk: width and height at bytes 16 and 20.
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const [width, height] = header.byteLength >= 24 ? [view.getUint32(16), view.getUint32(20)] : [0, 0];
    if (!width || width !== height || width > MAX_INK_SIDE) throw badRequest('the inked plan must be a square picture');
  }
  return value;
}

export async function saveFloorPlan(db: DB, floor: Floor, form: FormData, person: string | null, by: string | null): Promise<void> {
  // Both are checked before either is stored, so a refused upload leaves nothing behind.
  const picture = await planImage(form.get('picture'), 'picture', ['image/png', 'image/jpeg', 'image/webp']);
  const ink = await planImage(form.get('ink'), 'ink', ['image/png']);
  const pictureRow = await storeMedia(db, picture, person);
  const inkRow = await storeMedia(db, ink, person);
  db.transaction(() => {
    const before = planMedia(db, floor);
    db.query(
      `INSERT INTO map_plans (floor, picture_media_id, ink_media_id, added_by, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(floor) DO UPDATE SET
         picture_media_id = excluded.picture_media_id, ink_media_id = excluded.ink_media_id,
         added_by = excluded.added_by, updated_at = excluded.updated_at`,
    ).run(floor, pictureRow.id, inkRow.id, by, now());
    for (const id of before) discardUnreferencedMediaRow(db, id);
  }).immediate();
}

function planMedia(db: DB, floor: Floor): string[] {
  const row = db
    .query<{ picture_media_id: string; ink_media_id: string }, [number]>('SELECT picture_media_id, ink_media_id FROM map_plans WHERE floor = ?')
    .get(floor);
  return row ? [row.picture_media_id, row.ink_media_id] : [];
}

/** Takes the picture off the Map. The room boxes and every device's spot stay, for when one is added again. */
export function removeFloorPlan(db: DB, floor: Floor): void {
  db.transaction(() => {
    const before = planMedia(db, floor);
    if (!db.query('DELETE FROM map_plans WHERE floor = ?').run(floor).changes) throw notFound('that floor has no plan');
    // A media row nothing points at is not exported, so the restore drill would miss it.
    for (const id of before) discardUnreferencedMediaRow(db, id);
  }).immediate();
}

// ------------------------------------------------------------------ rooms

const round = (value: number) => Math.round(value * 100) / 100;

function roomLabel(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw badRequest('give the room a name');
  const label = value.trim().replace(/\s+/g, ' ');
  if ([...label].length > MAX_LABEL) throw badRequest(`a room name can be ${MAX_LABEL} letters at most`);
  return label;
}

function areaId(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 255 || !value.trim()) throw badRequest('that is not a Home Assistant area');
  return value;
}

function roomBox(input: Record<string, unknown>): Pick<PlanRoomRow, 'x' | 'y' | 'w' | 'h'> {
  const [x, y, w, h] = (['x', 'y', 'w', 'h'] as const).map((key) => {
    const value = input[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw badRequest(`${key} must be a number`);
    return round(value);
  }) as [number, number, number, number];
  if (w < MIN_ROOM || h < MIN_ROOM) throw badRequest('that room is too small, draw a bigger box');
  if (x < 0 || y < 0 || x + w > CANVAS.width + .01 || y + h > CANVAS.height + .01) throw badRequest('that box leaves the plan');
  return { x, y, w, h };
}

function roomInput(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('expected a room');
  const unknown = Object.keys(input).find((key) => !allowed.includes(key));
  if (unknown) throw badRequest(`${unknown} cannot be changed here`);
  return input as Record<string, unknown>;
}

function room(db: DB, id: unknown): PlanRoomRow {
  const row = typeof id === 'string' ? boxesOf(db).find((candidate) => candidate.id === id) : undefined;
  if (!row) throw notFound('no such room');
  return row;
}

function refuseTakenArea(db: DB, area: string | null, self: string | null): void {
  if (area === null) return;
  const taken = db.query<{ id: string; label: string }, [string]>('SELECT id, label FROM map_rooms WHERE ha_area = ?').get(area);
  if (taken && taken.id !== self) throw badRequest(`${taken.label} already uses that Home Assistant area`);
}

export function addPlanRoom(db: DB, input: unknown): PlanRoomRow {
  const body = roomInput(input, ['floor', 'label', 'x', 'y', 'w', 'h', 'ha_area']);
  const floor = planFloor(body.floor);
  const label = roomLabel(body.label);
  const box = roomBox(body);
  const area = areaId(body.ha_area ?? null);
  return db.transaction(() => {
    if (!db.query('SELECT 1 FROM map_plans WHERE floor = ?').get(floor)) throw badRequest('add a picture of that floor first');
    if (boxesOf(db).length >= MAX_ROOMS) throw badRequest(`a house can have ${MAX_ROOMS} rooms at most`);
    refuseTakenArea(db, area, null);
    const id = rid('r').toLowerCase().replaceAll('_', '-');
    db.query(
      'INSERT INTO map_rooms (id, floor, label, x, y, w, h, ha_area, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, floor, label, box.x, box.y, box.w, box.h, area, now());
    return room(db, id);
  }).immediate();
}

export function editPlanRoom(db: DB, id: unknown, input: unknown): { room: PlanRoomRow; changed: Record<string, unknown> } {
  const body = roomInput(input, ['label', 'x', 'y', 'w', 'h', 'ha_area']);
  if (!Object.keys(body).length) throw badRequest('say what should change');
  return db.transaction(() => {
    const current = room(db, id);
    const next = {
      label: 'label' in body ? roomLabel(body.label) : current.label,
      ha_area: 'ha_area' in body ? areaId(body.ha_area) : current.ha_area,
      ...roomBox({ ...current, ...body }),
    };
    refuseTakenArea(db, next.ha_area, current.id);
    const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => current[key as keyof typeof next] !== value));
    if (Object.keys(changed).length) {
      db.query('UPDATE map_rooms SET label = ?, x = ?, y = ?, w = ?, h = ?, ha_area = ?, updated_at = ? WHERE id = ?')
        .run(next.label, next.x, next.y, next.w, next.h, next.ha_area, now(), current.id);
      if (['x', 'y', 'w', 'h'].some((key) => key in changed)) {
        // A close-up nudge is a share of the old box and means nothing in the new one.
        db.query('UPDATE map_entities SET room_x = NULL, room_y = NULL WHERE room = ? AND (room_x IS NOT NULL OR room_y IS NOT NULL)')
          .run(current.id);
      }
    }
    return { room: room(db, current.id), changed };
  }).immediate();
}

/** The room goes; its devices wait for a spot again and its spells belong to the whole house. */
export function removePlanRoom(db: DB, id: unknown): PlanRoomRow {
  return db.transaction(() => {
    const current = room(db, id);
    db.query(
      `UPDATE map_entities
          SET room = NULL, floor = NULL, x = NULL, y = NULL, room_x = NULL, room_y = NULL,
              placed_by = NULL, updated_at = ?
        WHERE room = ?`,
    ).run(now(), current.id);
    db.query('UPDATE map_spells SET zone = NULL WHERE zone = ?').run(current.id);
    db.query('DELETE FROM map_rooms WHERE id = ?').run(current.id);
    return current;
  }).immediate();
}

// ------------------------------------------------------------------ Home Assistant areas

type Spot = { x: number; y: number };

/** Free spots in a room, each as far as it can stand from the room's name and every device already there. */
export function roomSpots(box: Pick<PlanRoomRow, 'x' | 'y' | 'w' | 'h'>, taken: readonly Spot[], count: number): Spot[] {
  const steps = Math.max(5, Math.ceil(Math.sqrt(count + taken.length)) * 2 + 1);
  const free: Spot[] = [];
  for (let row = 0; row < steps; row += 1) {
    for (let column = 0; column < steps; column += 1) {
      free.push({ x: box.x + box.w * (.12 + .76 * column / (steps - 1)), y: box.y + box.h * (.12 + .76 * row / (steps - 1)) });
    }
  }
  const held: Spot[] = [{ x: box.x + box.w / 2, y: box.y + box.h / 2 }, ...taken];
  return Array.from({ length: count }, () => {
    const nearest = (spot: Spot) => Math.min(...held.map((other) => Math.hypot(other.x - spot.x, other.y - spot.y)));
    const best = free.reduce((a, b) => (nearest(b) > nearest(a) + .01 ? b : a));
    held.push(best);
    return best;
  });
}

export type AreaPlacement = { placed: number; kept: number };

const PRESSED_KINDS = new Set(['light', 'switch', 'media', 'camera', 'lock', 'garage', 'fan', 'climate']);

/**
 * Puts each device whose Home Assistant area has a room on this plan into that
 * room, importing it first if the Map has never seen it. Only a device nobody
 * has put anywhere moves: one a Keeper placed, hid or sent to the drawer stays.
 * That holds for a spot in the house drawn before this plan too, so taking the
 * plan away brings it back; `kept` counts those, which wait for a new spot.
 */
export function placeByArea(db: DB, states: readonly HAState[], areas: HomeAreas, onlyRoom?: string): AreaPlacement {
  return db.transaction(() => {
    const house = floorPlanHouse(db);
    if (!house) return { placed: 0, kept: 0 };
    const active = new Set(house.boxes.map(({ id }) => id));
    let placed = 0;
    let kept = 0;
    for (const box of house.boxes) {
      if (box.ha_area === null || (onlyRoom !== undefined && box.id !== onlyRoom)) continue;
      const waiting: { state: HAState; kind: string }[] = [];
      for (const state of states) {
        if (areas.entities.get(state.entity_id) !== box.ha_area) continue;
        const kind = deriveMapKind(state);
        if (!kind) continue;
        const row = db
          .query<{ room: string | null; hidden: number; placed_by: string | null }, [string]>(
            'SELECT room, hidden, placed_by FROM map_entities WHERE entity_id = ?',
          )
          .get(state.entity_id);
        const elsewhere = row !== null && row.room !== null && !active.has(row.room);
        if (row && row.hidden === 0 && elsewhere && row.placed_by !== null) kept += 1;
        const settled = row && (row.hidden === 1 || row.placed_by !== null || (row.room !== null && !elsewhere));
        if (!settled) waiting.push({ state, kind });
      }
      if (!waiting.length) continue;
      const taken = db
        .query<Spot, [string]>('SELECT x, y FROM map_entities WHERE room = ? AND x IS NOT NULL AND y IS NOT NULL')
        .all(box.id)
        .map(({ x, y }) => ({ x: x / 100 * CANVAS.width, y: y / 100 * CANVAS.height }));
      const spots = roomSpots(box, taken, waiting.length);
      waiting.forEach(({ state, kind }, index) => {
        const spot = spots[index]!;
        db.query(
          `INSERT INTO map_entities
             (entity_id, room, floor, x, y, kind, display_name, hidden, placed_by, updated_at, hero)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)
           ON CONFLICT(entity_id) DO UPDATE SET
             room = excluded.room, floor = excluded.floor, x = excluded.x, y = excluded.y,
             room_x = NULL, room_y = NULL, placed_by = NULL, updated_at = excluded.updated_at,
             hero = MAX(hero, excluded.hero)`,
        ).run(
          state.entity_id, box.id, box.floor,
          round(spot.x / CANVAS.width * 100), round(spot.y / CANVAS.height * 100),
          kind, houseDisplayName(state), now(), PRESSED_KINDS.has(kind) ? 1 : 0,
        );
        placed += 1;
      });
    }
    return { placed, kept };
  }).immediate();
}

/** Home Assistant's areas for the room form, each with how many of its devices the Map can show. */
export function areaChoices(states: readonly HAState[], areas: HomeAreas): { id: string; name: string; devices: number }[] {
  const counts = new Map<string, number>();
  for (const state of states) {
    const area = areas.entities.get(state.entity_id);
    if (area && deriveMapKind(state)) counts.set(area, (counts.get(area) ?? 0) + 1);
  }
  return areas.areas
    .map(({ id, name }) => ({ id, name, devices: counts.get(id) ?? 0 }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

// ------------------------------------------------------------------ export and restore

export function exportFloorPlan(db: DB): ExportFile {
  return { path: PLAN_FILE, content: JSON.stringify({ plans: plansOf(db), rooms: boxesOf(db) }, null, 2) + '\n' };
}

/** Every room id an export's devices and spells may name, or an empty list for an export from before floor plans. */
export function restoreFloorPlan(db: DB, files: readonly ExportFile[]): PlanRoomRow[] {
  if (!files.some((file) => file.path === PLAN_FILE)) return [];
  const content = fileText(files, PLAN_FILE);
  if (content === undefined) throw new Error(`${PLAN_FILE} is not a plain file`);
  const parsed = JSON.parse(content) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !exactKeys(parsed, ['plans', 'rooms'])
    || !Array.isArray(parsed.plans) || !Array.isArray(parsed.rooms)) {
    throw new Error(`${PLAN_FILE} must contain plans and rooms`);
  }
  const isFloor = (value: unknown) => value === 1 || value === 2;
  const record = (value: unknown, keys: string[]): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value) && exactKeys(value as Record<string, unknown>, keys);
  for (const [i, row] of parsed.plans.entries()) {
    if (!record(row, ['floor', 'picture_media_id', 'ink_media_id', 'added_by', 'updated_at'])
      || !isFloor(row.floor)
      || typeof row.picture_media_id !== 'string' || !MEDIA_ID.test(row.picture_media_id)
      || typeof row.ink_media_id !== 'string' || !MEDIA_ID.test(row.ink_media_id)
      || (row.added_by !== null && (typeof row.added_by !== 'string' || !row.added_by))
      || !validIso(row.updated_at)) {
      throw new Error(`${PLAN_FILE} plan ${i} is malformed`);
    }
    const plan = row as FloorPlanRow;
    db.query('INSERT INTO map_plans (floor, picture_media_id, ink_media_id, added_by, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(plan.floor, plan.picture_media_id, plan.ink_media_id, plan.added_by, plan.updated_at);
  }
  for (const [i, row] of parsed.rooms.entries()) {
    const malformed = `${PLAN_FILE} room ${i} is malformed`;
    if (!record(row, ['id', 'floor', 'label', 'x', 'y', 'w', 'h', 'ha_area', 'updated_at'])
      || typeof row.id !== 'string' || !ROOM_ID.test(row.id) || !isFloor(row.floor) || !validIso(row.updated_at)) {
      throw new Error(malformed);
    }
    try {
      roomBox(row);
      if (roomLabel(row.label) !== row.label || areaId(row.ha_area) !== row.ha_area) throw badRequest('changed');
    } catch {
      throw new Error(malformed);
    }
    const box = row as PlanRoomRow;
    db.query('INSERT INTO map_rooms (id, floor, label, x, y, w, h, ha_area, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(box.id, box.floor, box.label, box.x, box.y, box.w, box.h, box.ha_area, box.updated_at);
  }
  return parsed.rooms as PlanRoomRow[];
}
