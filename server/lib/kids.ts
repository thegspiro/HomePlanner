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
import { getUser } from '../actor.ts';
import { HttpError } from './http.ts';

export function kidsOff(db: DB): boolean {
  return houseSettings(db).kids === 'off';
}

/** Whether anyone at the wall may tick a task with no PIN: the house switched the PIN off, and kids are off too. */
export function wallPinOff(db: DB): boolean {
  const house = houseSettings(db);
  return house.kids === 'off' && house.pin === 'off';
}

/** Who the children's features are for right now. Reads the switch once, for use over a list of people. */
export function takesPart(db: DB): (person: { role: string }) => boolean {
  const off = kidsOff(db);
  return (person) => person.role === 'member' || (off && person.role === 'admin');
}

/** Whether this one person takes part right now, read live: never a guest, nobody disabled. */
export function partaker(db: DB, id: string): boolean {
  const live = getUser(db, id);
  return !!live && !live.disabled_at && takesPart(db)(live);
}

/** A refusal in the house's words: "for grown-ups" says nothing in a house of adults, so it names the Keepers. */
export function refusalWords(db: DB, err: unknown): unknown {
  if (!(err instanceof HttpError) || !/\bfor grown-ups\b/.test(err.message) || !kidsOff(db)) return err;
  return new HttpError(err.status, err.message.replace(/\bfor grown-ups\b/, 'for Keepers'), err.code);
}
