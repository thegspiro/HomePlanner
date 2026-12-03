/**
 * The family's day, not UTC's.
 *
 * Lives in its own file because both the queue and the scheduler need it and
 * neither should have to import the other to get it.
 */
import { houseTimeZone } from '../calendar/time.ts';

/** `2026-07-27`. A 9pm review counts as today; a 1am one does not count as tomorrow. */
export function dayKey(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleDateString('en-CA', { timeZone: houseTimeZone() });
}

/** Which day of the week a date falls on in the family's timezone, Sunday = 0. */
export function weekday(d: Date): number {
  const name = d.toLocaleDateString('en-US', { timeZone: houseTimeZone(), weekday: 'short' });
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}
