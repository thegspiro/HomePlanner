/**
 * What a calendar chosen on the Connections page gives its events: the color
 * and the name a parent picked. A calendar set in .env has no color, so every
 * surface draws its events exactly as before.
 *
 * The color goes on the event's element as `data-cal-color`; app.css turns
 * that into the calendar inks every calendar stylesheet already paints with.
 */
import type { CalendarColor } from './api.ts';

type FeedLike = { id: string; label: string; color: CalendarColor | null };
type Feeds = readonly FeedLike[] | null | undefined;

/** The feed an event came from: an event id is `${feed}:${googleEventId}`. */
export function feedOf(eventId: string): string {
  const cut = eventId.indexOf(':');
  return cut < 0 ? eventId : eventId.slice(0, cut);
}

/** The `data-cal-color` of a feed, or undefined (no attribute) when it has none. */
export function feedColor(feeds: Feeds, id: string): CalendarColor | undefined {
  return feeds?.find((feed) => feed.id === id)?.color ?? undefined;
}

/** The name of a calendar beside the house's, to say on its events; null for the house's own, work and .env calendars. */
export function besideHouse(feeds: Feeds, id: string): string | null {
  if (id === 'family') return null;
  const feed = feeds?.find((one) => one.id === id);
  return feed?.color ? feed.label : null;
}
