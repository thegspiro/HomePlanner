import type { DB } from '../../../db.ts';
import { HttpError } from '../../../lib/http.ts';
import { studySwitched } from './state.ts';

/**
 * Every writer of the new card store (answers, card actions, deck options, undo) refuses before the
 * switch marker exists, so nothing it does can reach a stored row on the live Burrow until the one
 * explicit switch step has run. The routes (P5) answer 409 `not_switched` first; this is the same
 * refusal one layer down, so a caller that forgets the route gate still writes nothing.
 */
export function requireSwitched(db: DB): void {
  if (!studySwitched(db)) throw new HttpError(409, 'the new Remembrall is not switched on yet', 'not_switched');
}
