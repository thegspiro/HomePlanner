import type { CalendarDayView, CalendarEvent, CalendarFeed } from '../../api.ts';
import { HOUSE_TZ, houseDay } from './header.ts';

/**
 * Which of today's events the wall's Today card shows, and what it says about
 * the calendar's own health (run ISA burrow-wall-command-center, ISC-14 to
 * ISC-16, ISC-90, ISC-91).
 *
 * Order on the card: all-day events first (never struck as past), then the
 * timed ones in time order: past ones struck and smaller, the next one marked
 * in words, the later ones after it. When the card cannot hold them all, the
 * next and the later ones are kept first, then the all-day ones, then the most
 * recent past ones, and a "+N more" line counts what is left out. The card
 * never scrolls.
 */

export type TodayRowKind = 'allday' | 'past' | 'next' | 'later';
export type TodayRow = {
  id: string;
  kind: TodayRowKind;
  /** "All day", or the event's clock label ("6:30 PM"); empty when the server sent none. */
  time: string;
  title: string;
  /** The words that mark a current or upcoming row: "Next up", "Now", or "Happening now". */
  flag: string | null;
};
export type TodayView = {
  rows: TodayRow[];
  /** Events left off the card. */
  hidden: number;
  /** "+3 more" (with how many are earlier), or null when everything fits. */
  more: string | null;
  /** The card's small label: "3 things". */
  count: string;
  /** Set only when there are no events: what the day is, in words. */
  empty: string | null;
  /** The calendar's health in words: a feed not connected, paused or stale. */
  notices: string[];
  /** The rows' and lines' heights against TODAY_BUDGET, for the fit claim. */
  usedPx: number;
};

/**
 * Height in CSS px each kind of line takes inside the 700 by 400 card, from the
 * mockup's type (line-height 1.12, 15 px padding above and below, a 1.5 px
 * rule), rounded up, so the Pi's P052 face fits too: measured in Chrome with
 * P052 on 2026-11-21.
 */
export const TODAY_ROW_PX: Record<TodayRowKind, number> = { allday: 84, past: 69, next: 114, later: 84 };
export const TODAY_MORE_PX = 44;
export const TODAY_NOTICE_PX = 34;
/** The notices' own top padding, once. */
export const TODAY_NOTICES_PAD_PX = 8;
/** The card's height less its padding and its label: 400 - 2 x 26 - 26. */
export const TODAY_BUDGET = 322;

const CLOCK = new Intl.DateTimeFormat('en-US', { timeZone: HOUSE_TZ, hour: 'numeric', minute: '2-digit' });

function instant(value: string | null): number | null {
  if (!value) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at;
}

/** An event is past once it has ended; one with no end is past once it has begun. */
function isPast(event: CalendarEvent, now: number): boolean {
  const end = instant(event.end) ?? instant(event.start);
  return end !== null && end <= now;
}

function feedNotice(feed: CalendarFeed): string | null {
  if (feed.state === 'not_connected') return null;
  if (feed.state === 'disconnected') return `${feed.label} calendar is not connected`;
  if (feed.state === 'paused') return `${feed.label} calendar is paused`;
  if (!feed.stale) return null;
  const at = instant(feed.last_synced_at);
  return at === null ? `${feed.label} calendar has not synced yet` : `${feed.label} calendar last checked ${CLOCK.format(at)}`;
}

function fresh(feed: CalendarFeed): boolean {
  return feed.state === 'connected' && !feed.stale;
}

/** What an empty day says, which is never "nothing" for a calendar the wall cannot vouch for (ISC-90). */
function emptyLine(feeds: readonly CalendarFeed[]): string {
  const wired = feeds.filter((feed) => feed.state !== 'not_connected');
  const good = wired.filter(fresh);
  if (good.length === 0) return 'Not sure what is on today';
  if (good.length === wired.length) return 'Nothing on the calendar today';
  return `Nothing on the ${good.map((feed) => feed.label).join(' or ')} calendar today`;
}

/**
 * `budget` and `rowPx` are the card's room and each row's height: TODAY_BUDGET
 * and TODAY_ROW_PX today, smaller room and taller rows once the dinner and the
 * faces have places on the card (places.ts).
 */
export function todayCard(
  view: CalendarDayView,
  now: Date,
  budget: number = TODAY_BUDGET,
  rowPx: Readonly<Record<TodayRowKind, number>> = TODAY_ROW_PX,
): TodayView {
  const at = now.getTime();
  const feeds = view.feeds ?? [];
  const notices = feeds.some((feed) => feed.state !== 'not_connected')
    ? feeds.map(feedNotice).filter((line): line is string => line !== null)
    : ['The calendar is not connected yet'];
  const noticePx = notices.length === 0 ? 0 : TODAY_NOTICES_PAD_PX + notices.length * TODAY_NOTICE_PX;

  // A calendar held from another house day (the wall lost the house overnight)
  // never lists that day's events under the header's date.
  if (view.date !== houseDay(now)) {
    return { rows: [], hidden: 0, more: null, count: '', empty: 'Not sure what is on today', notices, usedPx: noticePx };
  }

  const allDay = view.events.filter((event) => event.all_day);
  const timed = view.events
    .filter((event) => !event.all_day)
    .map((event, order) => ({ event, order, start: instant(event.start) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.start - b.start || a.order - b.order)
    .map((entry) => entry.event);

  const futureIndex = timed.findIndex((event) => !isPast(event, at) && (instant(event.start) ?? Number.MAX_SAFE_INTEGER) > at);
  const nextIndex = futureIndex >= 0 ? futureIndex : timed.findIndex((event) => !isPast(event, at));
  const row = (event: CalendarEvent, kind: TodayRowKind): TodayRow => {
    const started = (instant(event.start) ?? at) <= at;
    const flag = kind === 'next' ? (started ? 'Happening now' : 'Next up') : null;
    return {
      id: event.id,
      kind,
      time: kind === 'allday' ? 'All day' : kind === 'later' && started ? 'Now' : event.start_label ?? '',
      title: event.title,
      flag,
    };
  };
  const timedRows = timed.map((event, index) => row(event, isPast(event, at) ? 'past' : index === nextIndex ? 'next' : 'later'));
  const aheadRows = timedRows.filter((entry) => entry.kind !== 'past');
  const allDayRows = allDay.map((event) => row(event, 'allday'));
  const pastRows = timedRows.filter((entry) => entry.kind === 'past');

  // Keep the most useful rows while they fit; whatever is left is counted on one line.
  const total = view.events.length;
  const room = budget - noticePx;
  const priority = [
    ...aheadRows.filter((entry) => entry.kind === 'next'),
    ...aheadRows.filter((entry) => entry.kind !== 'next'),
    ...allDayRows,
    ...[...pastRows].reverse(),
  ];
  const kept = new Set<TodayRow>();
  let used = 0;
  for (const candidate of priority) {
    const cost = rowPx[candidate.kind];
    const leftAfter = total - kept.size - 1;
    const reserve = leftAfter > 0 ? TODAY_MORE_PX : 0;
    // The next event is always on the card.
    if (used + cost + reserve > room && candidate.kind !== 'next') continue;
    kept.add(candidate);
    used += cost;
  }
  const hiddenEarlier = pastRows.filter((entry) => !kept.has(entry)).length;
  const hidden = total - kept.size;
  if (hidden > 0) used += TODAY_MORE_PX;
  const more = hidden === 0 ? null : hiddenEarlier > 0 && hiddenEarlier < hidden
    ? `+${hidden} more (${hiddenEarlier} earlier)`
    : hiddenEarlier === hidden ? `+${hidden} earlier` : `+${hidden} more`;
  const rows = [...allDayRows, ...timedRows].filter((entry) => kept.has(entry));

  return {
    rows,
    hidden,
    more,
    count: total === 0 ? '' : total === 1 ? '1 thing' : `${total} things`,
    empty: total === 0 ? emptyLine(feeds) : null,
    notices,
    usedPx: used + noticePx,
  };
}
