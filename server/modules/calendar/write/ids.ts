/**
 * The wall's event ids (ISC-117, ISC-143).
 *
 * An id the wall makes is `b0` and 32 lowercase hex characters, derived from
 * the Add sheet's own key, so a retry of the same save asks Google for the same
 * id and can never make a second event. Google allows base32hex (a-v, 0-9) and
 * 5 to 1024 characters (events.insert); hex is inside that. The same shape is
 * checked here, in the table's CHECK, by the restore, and before every request.
 */

import { forbidden } from '../../../lib/http.ts';
import { sha256 } from '../../../lib/ids.ts';

export const WALL_ID = /^b0[0-9a-f]{32}$/;
/** The key an Add sheet makes once and sends with every try of one save. */
export const WALL_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export function isWallId(value: unknown): value is string {
  return typeof value === 'string' && WALL_ID.test(value);
}

export function wallIdFor(key: string): string {
  return `b0${sha256(key).slice(0, 32)}`;
}

/** `family:<id>` as every payload names an event; anything else is refused before Google is asked. */
export function rawWallId(payloadId: unknown): string {
  if (typeof payloadId !== 'string' || !payloadId.startsWith('family:')) {
    throw forbidden('the wall changes only events it added to the family calendar');
  }
  const id = payloadId.slice('family:'.length);
  if (!isWallId(id)) throw forbidden('the wall changes only events it added');
  return id;
}

/**
 * The mark on every event the wall adds. Google's events page says `source`
 * "Can only be seen or modified by the creator of the event", so the wall's
 * key reading it back is the proof the event is the wall's own.
 */
export const WALL_SOURCE_TITLE = 'The Burrow wall';
export function wallSourceUrl(id: string): string {
  return `https://burrow.invalid/wall/${id}`;
}
