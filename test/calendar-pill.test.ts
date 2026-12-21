import { describe, expect, test } from 'bun:test';
import { STALE_AFTER_MS, buildPill } from '../server/modules/calendar/pill.ts';
import type {
  CalendarEvent,
  CalendarFeed,
  CalendarFeedState,
} from '../server/modules/calendar/types.ts';

const NOW = Date.parse('2026-08-29T19:00:00Z'); // 2:00 PM CDT

function feed(overrides: Partial<CalendarFeed> = {}): CalendarFeed {
  return {
    id: 'work',
    label: 'Dad · work',
    person: { id: 'usr_alex', name: 'Alex' },
    kind: 'work',
    color: null,
    people: [{ id: 'usr_alex', name: 'Alex' }],
    state: 'connected',
    account_email: 'alex@example.com',
    last_synced_at: new Date(NOW - 60_000).toISOString(),
    last_error: null,
    stale: false,
    ...overrides,
  };
}

function timed(id: string, start: string, end: string, feedId: 'work' | 'family' = 'work'): CalendarEvent {
  return {
    id: `${feedId}:${id}`,
    feed: feedId,
    title: id,
    location: null,
    all_day: false,
    start,
    end,
    start_date: null,
    end_date: null,
    days: ['2026-08-29'],
    start_label: null,
    end_label: null,
  };
}

function banner(id: string): CalendarEvent {
  return {
    id: `work:${id}`,
    feed: 'work',
    title: id,
    location: null,
    all_day: true,
    start: null,
    end: null,
    start_date: '2026-08-24',
    end_date: '2026-08-31',
    days: ['2026-08-29'],
    start_label: null,
    end_label: null,
  };
}

const pill = (events: CalendarEvent[], f: CalendarFeed | null = feed(), now = NOW) =>
  buildPill({ label: 'Dad', feed: f, events, now });

describe('the pill answers "is Dad busy?" — or says it does not know', () => {
  test('a timed event covering now makes him busy until it ends', () => {
    const result = pill([timed('standup', '2026-08-29T18:30:00Z', '2026-08-29T19:30:00Z')]);
    expect(result).toEqual({
      kind: 'busy',
      label: 'Dad',
      until: '2026-08-29T19:30:00.000Z',
      until_label: '2:30 PM',
      text: 'Dad is busy until 2:30 PM',
    });
  });

  test('overlapping meetings run until the LATEST end, not the first', () => {
    const result = pill([
      timed('short', '2026-08-29T18:30:00Z', '2026-08-29T19:15:00Z'),
      timed('long', '2026-08-29T18:45:00Z', '2026-08-29T20:45:00Z'),
      // Later today, but not covering now — it must not extend the stretch.
      timed('evening', '2026-08-29T22:00:00Z', '2026-08-29T23:00:00Z'),
    ]);
    expect(result.kind).toBe('busy');
    expect(result.until).toBe('2026-08-29T20:45:00.000Z');
    expect(result.text).toBe('Dad is busy until 3:45 PM');
  });

  test('nothing covering now is free, even with a full day around it', () => {
    const result = pill([
      timed('earlier', '2026-08-29T16:00:00Z', '2026-08-29T17:00:00Z'),
      timed('later', '2026-08-29T20:00:00Z', '2026-08-29T21:00:00Z'),
    ]);
    expect(result).toEqual({
      kind: 'free',
      label: 'Dad',
      until: null,
      until_label: null,
      text: 'Dad is free',
    });
  });

  test('an event ending exactly now does not hold him', () => {
    expect(pill([timed('ending', '2026-08-29T18:00:00Z', '2026-08-29T19:00:00Z')]).kind)
      .toBe('free');
    // …and one starting exactly now does.
    expect(pill([timed('starting', '2026-08-29T19:00:00Z', '2026-08-29T20:00:00Z')]).kind)
      .toBe('busy');
  });

  test('an ALL-DAY work event never makes him busy', () => {
    // 'Q3 planning week' is a banner on the day, not a reason to tell a child
    // her father is unavailable from Monday to Friday.
    expect(pill([banner('Q3 planning week')])).toEqual({
      kind: 'free',
      label: 'Dad',
      until: null,
      until_label: null,
      text: 'Dad is free',
    });
    // With a real meeting alongside it, the meeting alone decides the end.
    const both = pill([
      banner('Q3 planning week'),
      timed('review', '2026-08-29T18:30:00Z', '2026-08-29T19:30:00Z'),
    ]);
    expect(both.until).toBe('2026-08-29T19:30:00.000Z');
  });

  test('a FAMILY event never drives the pill', () => {
    const result = pill([timed('swim lesson', '2026-08-29T18:00:00Z', '2026-08-29T20:00:00Z', 'family')]);
    expect(result.kind).toBe('free');
  });

  test('every not-connected state is unknown, and says when it last knew', () => {
    const states: CalendarFeedState[] = ['not_connected', 'disconnected', 'paused'];
    expect(states).not.toHaveLength(0);
    for (const state of states) {
      const result = pill(
        [timed('meeting', '2026-08-29T18:30:00Z', '2026-08-29T19:30:00Z')],
        feed({ state }),
      );
      expect({ state, kind: result.kind }).toEqual({ state, kind: 'unknown' });
      expect(result.until).toBeNull();
      expect(result.text).toBe('Not sure about Dad — last checked 1:59 PM');
    }
  });

  test('a feed that never synced says so plainly', () => {
    const result = pill([], feed({ state: 'not_connected', last_synced_at: null }));
    expect(result).toEqual({
      kind: 'unknown',
      label: 'Dad',
      until: null,
      until_label: null,
      text: 'Not sure about Dad — not connected',
    });
    // And so does a Burrow with no work feed row at all.
    expect(pill([], null).text).toBe('Not sure about Dad — not connected');
  });

  test('a CONNECTED but stale feed is unknown, never a confident "free"', () => {
    // The failure this exists to prevent: a mirror that stopped at 9:40 and
    // cheerfully reports 'Dad is free' at 3pm is worse than no pill at all.
    const justInside = feed({
      last_synced_at: new Date(NOW - STALE_AFTER_MS + 1000).toISOString(),
    });
    const justOutside = feed({
      last_synced_at: new Date(NOW - STALE_AFTER_MS - 1000).toISOString(),
    });
    expect(STALE_AFTER_MS).toBe(2 * 60 * 60 * 1000);
    expect(pill([], justInside).kind).toBe('free');
    expect(pill([], justOutside).kind).toBe('unknown');
    expect(pill([], justOutside).text).toBe('Not sure about Dad — last checked 11:59 AM');
  });

  test('a garbled instant is unknown-shaped rather than a crash', () => {
    const broken = { ...timed('bad', 'not-a-time', 'also-not'), start: 'nope', end: 'nope' };
    expect(pill([broken]).kind).toBe('free');
    // `Intl.format` throws on a non-finite date rather than saying 'Invalid
    // Date', so an unreadable stamp on one feed row used to take the whole day
    // view down. It now reads exactly like never having synced.
    const garbled = pill([], feed({ last_synced_at: 'not-a-date' }));
    expect(garbled.kind).toBe('unknown');
    expect(garbled.text).toBe('Not sure about Dad — not connected');
  });
});
