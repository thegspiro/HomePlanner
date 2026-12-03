/**
 * Footprints on the wall's Map (run ISA burrow-wall-map ISC-6, ISC-7).
 *
 * Which rooms someone is in right now, with no name: a motion sensor on the Map
 * that reads on, or a camera whose person count is above 0. It reads the house's
 * cached states, one read at a time, and remembers nothing between reads. Nothing
 * here goes to a table, an audit, a log or the export, and only the two login-free
 * panel reads call it (`anonymousPanelState` in index.ts): the signed-in Map, agent
 * tokens, the Keeper desk and the export never carry it.
 *
 * An off never counts (ISC-7 as amended 2026-11-23 16:20): one house state cannot
 * tell on to off from unavailable to off, and a motion sensor holds on by itself
 * for its own cooldown, so on is the whole rule.
 */
import type { HAState, HASync } from '../../ha.ts';

/**
 * Camera slug (as in `sensor.<camera>_person_active_count`) to the Map room it
 * watches, or null for a camera that looks outside any room. The slugs are the
 * dogs' cameras (`DOG_SENSOR_ROOMS`), kept as a separate table so where people
 * are can differ from where the dogs are: the front door camera sees the porch
 * step, so a visitor there is on the porch, never inside the house. This table
 * is never sent to a client.
 */
export const PERSON_SENSOR_ROOMS = {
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

export type PresenceHouse = {
  /** Absent on a stand-in house: a house that cannot say it is fresh draws none. */
  getSync?(): Pick<HASync, 'fresh'>;
  getState(entityId: string): HAState | undefined;
};

type MotionRow = { entity_id: string; room: string | null };

function motionSeesSomeone(state: HAState | undefined): boolean {
  // off, unavailable, unknown and a sensor the house no longer reports all draw nothing.
  return state?.state === 'on';
}

function cameraSeesSomeone(state: HAState | undefined): boolean {
  if (!state || state.state.trim() === '') return false;
  const count = Number(state.state);
  return Number.isFinite(count) && count > 0;
}

/**
 * The rooms with someone in them now. `motion` is the Map's visible motion rows.
 * A house the Burrow is not in fresh touch with answers no rooms: its cached
 * states may be minutes old and would draw footprints nobody made.
 */
export function roomsWithSomeone(
  motion: readonly MotionRow[],
  house: PresenceHouse | undefined,
): Set<string> {
  const rooms = new Set<string>();
  if (!house || typeof house.getSync !== 'function') return rooms;
  if (house.getSync().fresh !== true) return rooms;
  for (const row of motion) {
    if (row.room !== null && motionSeesSomeone(house.getState(row.entity_id))) rooms.add(row.room);
  }
  for (const [camera, room] of Object.entries(PERSON_SENSOR_ROOMS)) {
    if (room !== null && cameraSeesSomeone(house.getState(`sensor.${camera}_person_active_count`))) {
      rooms.add(room);
    }
  }
  return rooms;
}
