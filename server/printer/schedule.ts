/**
 * When each person's daily sheet is queued. Every PRINT_TICK_MS the house
 * clock is read; for each enabled person, their time is their Home Assistant
 * input_datetime helper when it answers, else their fallback time. Once the
 * time is reached (and not more than DAILY_GRACE_MS ago), the day's sheet is
 * queued, at most once a day. The server starts this (server/index.ts); tests
 * call `printTick` with their own clock and helper reader.
 */
import type { DB } from '../db.ts';
import { dayOf, tz } from '../modules/calendar/time.ts';
import { sharedMapHomeAssistant } from '../demo/index.ts';
import { dailyDue, enqueue, helperTime, printPeople, sweepJobs, type PersonJob } from './store.ts';

export const PRINT_TICK_MS = 30_000;

/** Reads a helper entity's state, or undefined when Home Assistant cannot say. */
export type HelperReader = (entityId: string) => Promise<string | undefined>;

/** The house clock as HH:MM (24-hour). */
export function houseClock(at: Date, zone = tz()): string {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${part('hour')}:${part('minute')}`;
}

/** Each enabled person's print time right now: their helper's, else their fallback. */
export async function printTimes(db: DB, readHelper: HelperReader): Promise<Map<string, { time: string; from: 'home-assistant' | 'fallback' }>> {
  const out = new Map<string, { time: string; from: 'home-assistant' | 'fallback' }>();
  for (const person of printPeople(db)) {
    if (!person.enabled) continue;
    const fromHelper = person.ha_entity ? helperTime(await readHelper(person.ha_entity).catch(() => undefined)) : null;
    out.set(person.user_id, fromHelper ? { time: fromHelper, from: 'home-assistant' } : { time: person.fallback_time, from: 'fallback' });
  }
  return out;
}

/** Queue whatever daily sheets are due at `at`, and sweep old jobs. Returns the jobs it queued. */
export async function printTick(db: DB, at: Date, readHelper: HelperReader): Promise<PersonJob[]> {
  const day = dayOf(at.getTime());
  const now = houseClock(at);
  const queued: PersonJob[] = [];
  for (const [userId, { time }] of await printTimes(db, readHelper)) {
    if (!dailyDue(time, now)) continue;
    const made = enqueue(db, userId, 'daily', day, at);
    if (made) queued.push(made);
  }
  sweepJobs(db, at);
  return queued;
}

/** Home Assistant's answer for a helper, read fresh; undefined when the house is not connected. */
export const homeAssistantHelper: HelperReader = async (entityId) => {
  const client = await sharedMapHomeAssistant();
  return (await client?.readEntityState(entityId))?.state;
};

let timer: ReturnType<typeof setInterval> | undefined;

/** Start the tick (once), and with it the summaries', which never waits on or holds up the printing. The server calls this; createApp does not, so tests acquire no timer. */
export function startPrinter(db: DB, summaries: (db: DB, at: Date, readHelper: HelperReader) => Promise<void>): void {
  if (timer) return;
  const tick = () => {
    summaries(db, new Date(), homeAssistantHelper).catch((error) => console.error('[printer] summary failed', error));
    printTick(db, new Date(), homeAssistantHelper).catch((error) => console.error('[printer] tick failed', error));
  };
  timer = setInterval(tick, PRINT_TICK_MS);
  tick();
}
