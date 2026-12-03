import type { Person } from '../../api.ts';
import { remembrallRoute } from './paths.ts';

/**
 * Which Remembrall a path opens (P10b; ISC-83, ISC-108, ISC-124).
 *
 * After the switch the session says `remembrall: 'decks'` for every family member, and then every
 * Remembrall path opens the new screens: the nine of paths.ts as themselves, and every other path
 * the old Remembrall had (`/review`, `/decks/<slug>`, `/remembrall/shelf`, an old `/remembrall/…`,
 * the Illuminator) as the deck list, its address rewritten to `/remembrall` so a reload or a saved
 * bookmark lands there too. No stored October Anki mark can send anyone to the Anki door then.
 *
 * Before the switch it answers null for every path, and App.tsx routes exactly as it always has.
 */
export type RemembrallDoor = { path: string; search: string; replace: string | null };

/** The paths of the old Remembrall that the switch sends to the deck list. */
export function oldRemembrallPath(path: string): boolean {
  return path === '/review'
    || path === '/remembrall' || path.startsWith('/remembrall/')
    || path.startsWith('/decks/')
    || path === '/illuminator';
}

export function switchedRemembrall(me: Pick<Person, 'role' | 'remembrall'> | null | undefined): boolean {
  return !!me && me.role !== 'guest' && me.remembrall === 'decks';
}

export function remembrallDoor(path: string, search: string, me: Pick<Person, 'role' | 'remembrall'> | null | undefined): RemembrallDoor | null {
  if (!switchedRemembrall(me) || !oldRemembrallPath(path)) return null;
  if (remembrallRoute(path, search)) return { path, search, replace: null };
  return { path: '/remembrall', search: '', replace: '/remembrall' };
}
