/**
 * The house's kids switch (server/house-settings.ts), as every feature asks it.
 *
 * On, the default, the children's features are the household members' (role
 * `member`), as they have always been. Off, a house with no children: everyone
 * in the household takes part, Keepers included. A guest never does. The switch
 * only says who takes part; it never gives anyone a Keeper's rights.
 */
import type { DB } from '../db.ts';
import { houseSettings } from '../house-settings.ts';

export function kidsOff(db: DB): boolean {
  return houseSettings(db).kids === 'off';
}

/** Who the children's features are for right now. Reads the switch once, for use over a list of people. */
export function takesPart(db: DB): (person: { role: string }) => boolean {
  const off = kidsOff(db);
  return (person) => person.role === 'member' || (off && person.role === 'admin');
}
