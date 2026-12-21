import {
  type CalendarDayView,
  type CalendarEvent,
  type CalendarFeed,
  type CalendarPill,
} from '../api.ts';
import { feedColor } from '../calendar-feed.ts';
import '../calendar-today.css';

/**
 * TODAY, in three places: the house card on every family login's home page,
 * the pill line inside it, and the same day shaped for the kitchen wall.
 *
 * The Calendar is a read-only mirror. Nothing here writes, and nothing here
 * invents: the pill's sentence and the work feed's label are composed by the
 * server and rendered verbatim, because the house calls Alex "Dad" and that
 * naming is the server's job, not this file's.
 *
 * Ink: the house card paints cream, so everything inside it takes the
 * --ink* scale. The panel section sits directly on the jewel ground, so it
 * takes --on-*. Getting that backwards makes text invisible, not merely dim.
 */

/** A clock the family reads: 9:40 AM, in the browser's own timezone. */
const CLOCK = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * A feed nobody has connected is not an error and never gets an error's tone.
 * Connected, paused and disconnected all mean "someone wired this up", so the
 * surface has something honest to say about the day.
 */
export function calendarIsConnected(feeds: readonly CalendarFeed[]): boolean {
  return feeds.some((feed) => feed.state !== 'not_connected');
}

/**
 * All-day events first, then the timed ones in the order the server sent them.
 * The contract already promises this order; the partition is a stable one, so
 * running it again costs nothing and the claim holds whoever is upstream.
 */
export function calendarDayEvents(
  events: readonly CalendarEvent[],
): CalendarEvent[] {
  return [
    ...events.filter((event) => event.all_day),
    ...events.filter((event) => !event.all_day),
  ];
}

/**
 * What the surface may claim about its own freshness.
 *
 * Stale data never gets a live-looking line. "synced 4 min ago" reads as a
 * promise that the day below it is current; the moment the server says stale,
 * the wording changes to the plain fact of when we last managed to look.
 */
export function calendarSyncLine(
  view: { synced_at: string | null; stale: boolean },
  now: Date = new Date(),
): string {
  if (!view.synced_at) return 'never synced';
  const at = new Date(view.synced_at);
  if (Number.isNaN(at.getTime())) return 'never synced';
  if (view.stale) return `last checked ${CLOCK.format(at)}`;
  const minutes = Math.max(
    0,
    Math.floor((now.getTime() - at.getTime()) / 60_000),
  );
  if (minutes < 1) return 'synced just now';
  return `synced ${minutes} min ago`;
}

/** The work feed's label, verbatim from the server, or nothing at all. */
export function calendarFeedLabel(
  feeds: readonly CalendarFeed[],
  id: CalendarEvent['feed'],
): string | null {
  return feeds.find((feed) => feed.id === id)?.label ?? null;
}

/**
 * "Dad is busy until 3:00 PM" — the one line the house actually walks past and
 * reads. The sentence is the server's; this only decides how loud it is.
 */
export function CalendarPillLine({
  pill,
  surface = 'card',
}: {
  pill: CalendarPill;
  surface?: 'card' | 'ground';
}) {
  return (
    <span
      className={`cal-pill cal-pill-${surface}`}
      data-cal-pill={pill.kind}
      data-cal-surface={surface}
    >
      {pill.text}
    </span>
  );
}

function CalendarEventLine({
  event,
  feeds,
  surface,
}: {
  event: CalendarEvent;
  feeds: readonly CalendarFeed[];
  surface: 'card' | 'ground';
}) {
  // A timed event that arrived without a clock label gets no clock: calling it
  // "all day" would be a claim about the day nobody made.
  const when = event.all_day ? 'all day' : event.start_label;
  const label = event.feed !== 'family' ? calendarFeedLabel(feeds, event.feed) : null;
  return (
    <span
      className={`cal-event cal-event-${surface}`}
      data-cal-feed={event.feed}
      data-cal-color={feedColor(feeds, event.feed)}
      data-cal-event={event.id}
    >
      {when ? <span className="cal-when">{when}</span> : null}
      <span className="cal-title">{event.title}</span>
      {label ? <span className="cal-feed-label">{label}</span> : null}
    </span>
  );
}

/**
 * The day itself: the pill, then the events, then how fresh they are. The home
 * page's house card and the kitchen wall both draw exactly this.
 */
export function CalendarDayBody({
  view,
  surface,
  now,
}: {
  view: CalendarDayView;
  surface: 'card' | 'ground';
  now: Date;
}) {
  // Nobody has connected a calendar yet. That is a setup step, not a fault, so
  // it gets one quiet line and none of the day's furniture.
  if (!calendarIsConnected(view.feeds)) {
    return (
      <span className={`cal-quiet cal-quiet-${surface}`} data-cal-state="not_connected">
        The Calendar isn&apos;t connected yet
      </span>
    );
  }
  const events = calendarDayEvents(view.events);
  return (
    <>
      {/* The line is about the work feed's person; a house whose calendars were chosen on the page may have none. */}
      {view.feeds.some((feed) => feed.kind === 'work') ? <CalendarPillLine pill={view.pill} surface={surface} /> : null}
      {events.length > 0 ? (
        <span className="cal-events">
          {events.map((event) => (
            <CalendarEventLine
              key={event.id}
              event={event}
              feeds={view.feeds}
              surface={surface}
            />
          ))}
        </span>
      ) : (
        <span className={`cal-empty cal-empty-${surface}`}>
          Nothing on the calendar today
        </span>
      )}
      <span className={`cal-sync cal-sync-${surface}`} data-cal-stale={view.stale ? 'true' : 'false'}>
        {calendarSyncLine(view, now)}
      </span>
    </>
  );
}

/**
 * The same day on the kitchen wall. Display only: this surface has no login,
 * guests read it, and The Calendar is a mirror — so there is nothing here to
 * press even if a hand reaches for it.
 */
export function CalendarPanelSection({
  block,
  now = new Date(),
}: {
  block: CalendarDayView | null;
  now?: Date;
}) {
  if (!block) return null;
  return (
    <section className="cal-panel" aria-label="The Calendar">
      <p className="label">Today</p>
      <CalendarDayBody view={block} surface="ground" now={now} />
    </section>
  );
}
