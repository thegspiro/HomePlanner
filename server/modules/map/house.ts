/**
 * THE HOUSE PACK: everything about one particular house that the Map's code
 * reads, apart from its geometry. A house pack is these files, and only these:
 *
 *   server/modules/map/house.ts      this file: names, areas, Home Assistant
 *                                    room maps, special rooms, label hints,
 *                                    scribbles, camera spots
 *   server/modules/map/plan.ts       room polygons, openings, furniture (MAP_PLAN)
 *   client/src/wall/map/plan-ink.ts  the wall Map's ink strokes (PLAN_INK)
 *   client/public/map/**             floor images, plan SVGs, one SVG per room
 *
 * The repo ships the sample house. A household's own house lives in the
 * gitignored `local/overlay/`, mirroring these paths, and is copied over them
 * when the Docker image is built (Dockerfile; docs/HOUSE-PACK.md), so a real
 * floorplan never reaches git. Pure data: imported by both server and client.
 */

/** A spell's zone bigger than one room and smaller than the house; ids share ROOMS' namespace. */
export type MapArea = { id: string; label: string };

/** Every room, as [id, label], in the order the Map lists them. Each id needs MAP_PLAN geometry and a room SVG. */
export const HOUSE_ROOM_LABELS: readonly (readonly [string, string])[] = [
  ['kitchen', 'Kitchen'], ['living', 'Living Room'], ['dining', 'Dining Room'],
  ['entry', 'Entry'], ['study', 'Study'], ['pantry', 'Pantry'],
  ['guest-bath', 'Guest Bath'], ['porch', 'Front Porch'], ['garage', 'Garage'],
  ['stairs1', 'Stairs'],
  ['hallway', 'Upstairs Hall'], ['master', 'Primary Bedroom'], ['master-bath', 'Primary Bath'],
  ['kids-1', 'Kids Room 1'], ['kids-2', 'Kids Room 2'], ['bath', 'Family Bath'],
  ['laundry', 'Laundry'], ['playroom', 'Playroom'], ['stairs2', 'Stairs'],
];

export const HOUSE_AREAS = [
  { id: 'downstairs', label: 'Downstairs' },
  { id: 'upstairs', label: 'Upstairs' },
  { id: 'outside', label: 'Outside' },
] as const satisfies readonly MapArea[];

/** Home Assistant area id → Map room id, for devices placed by their HA area. */
export const HOUSE_HA_AREA_ROOMS: Readonly<Record<string, string>> = {
  kitchen: 'kitchen',
  living_room: 'living',
  dining_room: 'dining',
  entry: 'entry',
  guest_bathroom: 'guest-bath',
  pantry: 'pantry',
  study: 'study',
  porch: 'porch',
  front_porch: 'porch',
  garage: 'garage',
  stairs: 'stairs1',
  hallway: 'hallway',
  upstairs_hall: 'hallway',
  master_bedroom: 'master',
  primary_bedroom: 'master',
  master_bathroom: 'master-bath',
  primary_bath: 'master-bath',
  kids_room_1: 'kids-1',
  kids_room_2: 'kids-2',
  family_bath: 'bath',
  kid_bathroom: 'bath',
  laundry: 'laundry',
  playroom: 'playroom',
  g: 'master',
};

/** Motion sensor (object id stem) → room the dogs were seen in; null is outside the house. */
export const HOUSE_DOG_SENSOR_ROOMS = {
  dining: 'dining',
  dining2: 'dining',
  front_door: 'entry',
  backyard: null,
  stairs: 'stairs1',
  hallway_1: 'hallway',
  hallway_2: 'hallway',
  littles_room: 'kids-1',
  kids_room_1: 'kids-1',
  kids_room_2: 'kids-2',
  kitchen: 'kitchen',
  playroom: 'playroom',
  study: 'study',
} as const satisfies Record<string, string | null>;

/** Motion sensor → room a person was seen in. The front-door sensor sees the porch step, not the entry. */
export const HOUSE_PERSON_SENSOR_ROOMS = {
  dining: 'dining',
  dining2: 'dining',
  front_door: 'porch',
  backyard: null,
  stairs: 'stairs1',
  hallway_1: 'hallway',
  hallway_2: 'hallway',
  littles_room: 'kids-1',
  kids_room_1: 'kids-1',
  kids_room_2: 'kids-2',
  kitchen: 'kitchen',
  playroom: 'playroom',
  study: 'study',
} as const satisfies Record<string, string | null>;

/** Where the dogs settle when no sensor has seen them lately ('den' mode). */
export const HOUSE_DEN_ROOM = 'living';

/** The children's rooms: the wall Map marks them as theirs. */
export const HOUSE_KIDS_ROOMS: readonly string[] = ['kids-1', 'kids-2', 'playroom'];

/** Where a camera sits, by its entity's object id: the first rule that matches wins. */
export type HouseCameraRule = {
  /** Object ids matched exactly. */
  exact?: readonly string[];
  /** Object id prefixes. */
  prefix?: readonly string[];
  at: { room: string; floor: 1 | 2; x: number; y: number };
};
export const HOUSE_CAMERA_PLACEMENTS: readonly HouseCameraRule[] = [
  { exact: ['starter_porch'], prefix: ['starter_porch_'], at: { room: 'porch', floor: 1, x: 52, y: 91 } },
  { exact: ['backyard'], prefix: ['backyard_'], at: { room: 'porch', floor: 1, x: 80, y: 91 } },
  { exact: ['starter_kitchen'], prefix: ['starter_kitchen_'], at: { room: 'kitchen', floor: 1, x: 38, y: 16 } },
  { prefix: ['starter_dining', 'dining'], at: { room: 'dining', floor: 1, x: 24, y: 32 } },
  { exact: ['starter_stairs'], prefix: ['starter_stairs_'], at: { room: 'stairs1', floor: 1, x: 80, y: 59 } },
  { exact: ['starter_entry'], prefix: ['starter_entry_'], at: { room: 'entry', floor: 1, x: 52, y: 80 } },
  { exact: ['starter_hallway'], prefix: ['starter_hallway_'], at: { room: 'hallway', floor: 2, x: 52, y: 80 } },
  { exact: ['kids_room_1'], prefix: ['kids_room_1_'], at: { room: 'kids-1', floor: 2, x: 28, y: 48 } },
  { exact: ['playroom', 'study'], prefix: ['playroom_', 'study_'], at: { room: 'playroom', floor: 2, x: 34, y: 80 } },
];

/** Where on the plan a label or scribble sits, in metres on the plan's own axes. */
export type HouseSpot =
  | { room: string; dx?: number; dz?: number }
  | { floor: 1 | 2; furniture: string; corner?: 'centre' | 'far'; dx?: number; dz?: number }
  | { floor: 1 | 2; opening: string; dx?: number; dz?: number };

/**
 * Painted-floor room names (the /map screen). A room without a hint is named
 * at its centre; a hint can move it, shrink it or break it onto lines. These
 * move only the printed names: polygons, devices and touch regions stay put.
 */
export const HOUSE_LABEL_HINTS: Readonly<Record<string, { at?: HouseSpot; size?: 'tight' | 'tiny'; lines?: readonly string[]; rotate?: number }>> = {
  dining: { at: { floor: 1, furniture: 'dining' }, size: 'tight' },
  kitchen: {},
  living: {},
  study: {},
  pantry: { size: 'tight' },
  'guest-bath': { size: 'tiny' },
  stairs1: { size: 'tight' },
  master: {},
  'master-bath': {},
  'kids-1': { size: 'tight' },
  laundry: { size: 'tiny' },
  bath: { size: 'tiny', lines: ['Family', 'Bath'] },
  playroom: { size: 'tight' },
  'kids-2': {},
  stairs2: { size: 'tight' },
};

/** Handwritten notes on the /map screen's floors. */
export const HOUSE_SCRIBBLES: Readonly<Record<1 | 2, readonly { text: string; at: HouseSpot; rotate?: number; onParch?: boolean }[]>> = {
  1: [
    { text: 'Sony TV', at: { floor: 1, furniture: 'bookcase' }, rotate: -90 },
    { text: 'coffee', at: { floor: 1, furniture: 'kitchen-l-counter', corner: 'far', dx: -0.225, dz: -0.4 } },
    { text: 'front door', at: { floor: 1, opening: 'front_door', dz: -0.45 } },
    { text: 'back door', at: { floor: 1, opening: 'bay_door', dz: 0.45 } },
    { text: 'garage door', at: { floor: 1, opening: 'garage_doorway', dx: -0.45, dz: 0.4 }, onParch: true },
    { text: 'entry', at: { room: 'entry', dx: -0.55, dz: -0.15 }, rotate: -3 },
  ],
  2: [{ text: 'hallway', at: { room: 'hallway', dx: -0.6, dz: -0.15 }, rotate: -2 }],
};
