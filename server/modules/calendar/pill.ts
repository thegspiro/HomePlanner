/**
 * "Is Dad busy?" — one sentence, and it is allowed to say it doesn't know.
 *
 * This is the whole reason the work feed exists, and it is a pure function of
 * (feed, events, now) so it can be argued with in a unit test rather than
 * squinted at on a wall panel.
 *
 * Two rules that are easy to get wrong and matter every day:
 *
 *   • An ALL-DAY work event never makes Dad busy. 'Q3 planning week' is a
 *     banner on the day, not a reason to tell a seven-year-old her father is
 *     unavailable from Monday to Friday.
 *   • A feed that is merely OLD says `unknown`, not `free`. A mirror that
 *     stopped syncing at 9:40 and cheerfully reports 'Dad is free' at 3pm is
 *     worse than no pill at all, because it is confidently wrong.
 */

import { isStale } from './feeds.ts';
import { clockLabel, clockLabelOf } from './time.ts';
import type { CalendarEvent, CalendarFeed, CalendarPill } from './types.ts';

export { STALE_AFTER_MS } from './feeds.ts';

export type PillInput = {
  /** The family's word for the person, e.g. 'Dad'. */
  label: string;
  /** The work feed. The family feed never drives the pill. */
  feed: CalendarFeed | null;
  /** Candidate events; anything not timed, and anything not on the work feed, is ignored. */
  events: CalendarEvent[];
  now: number;
};

function unknown(label: string, feed: CalendarFeed | null, zone?: string): CalendarPill {
  const lastSynced = feed?.last_synced_at ?? null;
  // An unreadable stamp is treated exactly like no stamp: 'last checked
  // Invalid Date' on a kitchen wall helps nobody.
  const checked = lastSynced ? clockLabelOf(lastSynced, zone) : null;
  const tail = checked ? `last checked ${checked}` : 'not connected';
  return {
    kind: 'unknown',
    label,
    until: null,
    until_label: null,
    text: `Not sure about ${label} — ${tail}`,
  };
}

export function buildPill(input: PillInput, zone?: string): CalendarPill {
  const { label, feed, now } = input;

  if (!feed || feed.state !== 'connected' || isStale(feed.last_synced_at, now)) {
    return unknown(label, feed, zone);
  }

  const covering = input.events.filter((event) => {
    if (event.feed !== 'work' || event.all_day) return false;
    if (!event.start || !event.end) return false;
    const start = Date.parse(event.start);
    const end = Date.parse(event.end);
    if (Number.isNaN(start) || Number.isNaN(end)) return false;
    // Half-open: an event that ends at 3:00 does not make 3:00 busy.
    return start <= now && now < end;
  });

  if (covering.length === 0) {
    return { kind: 'free', label, until: null, until_label: null, text: `${label} is free` };
  }

  const untilMs = Math.max(...covering.map((event) => Date.parse(event.end!)));
  const untilLabel = clockLabel(untilMs, zone);
  return {
    kind: 'busy',
    label,
    until: new Date(untilMs).toISOString(),
    until_label: untilLabel,
    text: `${label} is busy until ${untilLabel}`,
  };
}
