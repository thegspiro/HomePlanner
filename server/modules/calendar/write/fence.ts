/**
 * The wall's network fence (ISC-125).
 *
 * Every wall route that writes answers only an address inside
 * `BURROW_WALL_NETS`, through the one helper `server/lib/nets.ts`. Unset, empty
 * or malformed means closed. A PIN learned or guessed from outside the wall's
 * networks therefore opens no calendar write.
 */

import { inNets } from '../../../lib/nets.ts';

export function wallNetsOnly(ip: string): boolean {
  return inNets(ip, process.env.BURROW_WALL_NETS);
}
