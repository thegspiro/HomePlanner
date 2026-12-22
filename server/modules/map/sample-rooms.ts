/**
 * The sample house's room names in a house with the kids switch off.
 *
 * The shipped sample house has two kids' rooms and a playroom. While it is
 * still the house on the Map, a household with no children reads them as a
 * guest room, an office and a hobby room. A household's own house pack
 * (docs/HOUSE-PACK.md) replaces house.ts, its list no longer matches the one
 * below, and every name it wrote stays as written. This file is not part of the
 * pack, so a pack made before it existed still builds.
 *
 * Only what is shown changes: ids, geometry and Home Assistant areas never do.
 */
import { HOUSE_ROOM_LABELS } from './house.ts';

/** The sample house's list, exactly as shipped (test/map-kids-off.test.ts holds it to house.ts). */
export const SAMPLE_ROOMS = 'kitchen=Kitchen|living=Living Room|dining=Dining Room|entry=Entry|study=Study|pantry=Pantry|guest-bath=Guest Bath|porch=Front Porch|garage=Garage|stairs1=Stairs|hallway=Upstairs Hall|master=Primary Bedroom|master-bath=Primary Bath|kids-1=Kids Room 1|kids-2=Kids Room 2|bath=Family Bath|laundry=Laundry|playroom=Playroom|stairs2=Stairs';

const ADULT_NAMES: readonly (readonly [string, string])[] = [
  ['Kids Room 1', 'Guest Room'],
  ['Kids Room 2', 'Office'],
  ['Playroom', 'Hobby Room'],
];

/** Whether this list of rooms is the shipped sample house, untouched. */
export function isSampleHouse(labels: readonly (readonly [string, string])[] = HOUSE_ROOM_LABELS): boolean {
  return labels.map(([id, label]) => `${id}=${label}`).join('|') === SAMPLE_ROOMS;
}

/** A sample room's name, or a sample device named after its room ("Playroom Camera"), without the children. */
export function adultName(name: string): string {
  const found = ADULT_NAMES.find(([kids]) => name === kids || name.startsWith(`${kids} `));
  return found ? found[1] + name.slice(found[0].length) : name;
}
