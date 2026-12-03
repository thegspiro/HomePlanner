import { describe, expect, test } from 'bun:test';
import {
  allDayDays,
  clockLabel,
  dayOf,
  daysFromTo,
  shiftDay,
  startOfDay,
  timedDays,
  tz,
} from '../server/modules/calendar/time.ts';
import { toEvent } from '../server/modules/calendar/view.ts';

/**
 * The two days a year the arithmetic can be wrong without anybody noticing
 * until a child is at the wrong place at the wrong time.
 *
 * America/Chicago 2026: DST ENDS 2026-11-01 (2:00 CDT → 1:00 CST, the day is
 * 25 hours long) and BEGINS 2026-03-08 (2:00 CST → 3:00 CDT, 23 hours).
 */
const FALL_BACK = '2026-11-01';
const SPRING_FORWARD = '2026-03-08';

const iso = (value: string) => Date.parse(value);

function timedRow(id: string, start: string, end: string) {
  return {
    id,
    feed_id: 'family' as const,
    title: id,
    location: null,
    all_day: 0,
    start_at: iso(start),
    end_at: iso(end),
    start_date: null,
    end_date: null,
  };
}

function allDayRow(id: string, startDate: string, endDate: string) {
  return {
    id,
    feed_id: 'family' as const,
    title: id,
    location: null,
    all_day: 1,
    start_at: null,
    end_at: null,
    start_date: startDate,
    end_date: endDate,
  };
}

describe('the family clock survives both DST boundaries', () => {
  test('the zone is the house zone, and its default is not a coincidence', () => {
    expect(tz()).toBe('America/Chicago');
  });

  test('midnight moves with the offset on both boundary days', () => {
    // The day DST ends starts on CDT (UTC-5) and the next one starts on CST (UTC-6).
    expect(new Date(startOfDay(FALL_BACK)).toISOString()).toBe('2026-11-01T05:00:00.000Z');
    expect(new Date(startOfDay('2026-11-02')).toISOString()).toBe('2026-11-02T06:00:00.000Z');
    // And the mirror image in March.
    expect(new Date(startOfDay(SPRING_FORWARD)).toISOString()).toBe('2026-03-08T06:00:00.000Z');
    expect(new Date(startOfDay('2026-03-09')).toISOString()).toBe('2026-03-09T05:00:00.000Z');
  });

  test('a 2pm event reads 2:00 PM on both boundary days, in ASCII', () => {
    const fall = clockLabel(iso('2026-11-01T20:00:00Z')); // 2pm CST
    const spring = clockLabel(iso('2026-03-08T19:00:00Z')); // 2pm CDT
    expect(fall).toBe('2:00 PM');
    expect(spring).toBe('2:00 PM');
    // ICU puts U+202F before the meridiem in recent versions. A label that
    // LOOKS right and compares unequal is the drift this normalisation exists
    // for, so the bytes are asserted, not just the appearance.
    expect([...fall].map((c) => c.codePointAt(0))).toEqual([50, 58, 48, 48, 32, 80, 77]);
    expect(fall).not.toContain(' ');
    expect(fall).not.toContain(' ');
    // 18:05Z is after the 07:00Z switch, so it is CST: 12:05 PM.
    expect(clockLabel(iso('2026-11-01T18:05:00Z'))).toBe('12:05 PM');
    // Midnight that STARTS the fall-back day is still CDT, at 05:00Z. (06:00Z
    // on that date is 1:00 AM, not midnight — the hour has not repeated yet.)
    expect(clockLabel(iso('2026-11-01T05:00:00Z'))).toBe('12:00 AM');
    expect(clockLabel(iso('2026-11-01T06:00:00Z'))).toBe('1:00 AM');
    // …and the same wall-clock hour again, an hour later, now on CST.
    expect(clockLabel(iso('2026-11-01T07:00:00Z'))).toBe('1:00 AM');
  });

  test('an all-day event lands on the date Google shows, end_date being EXCLUSIVE', () => {
    // Google sends a one-day event as start 11-01 / end 11-02.
    expect(allDayDays(FALL_BACK, '2026-11-02')).toEqual([FALL_BACK]);
    const event = toEvent(allDayRow('one', FALL_BACK, '2026-11-02'));
    expect(event.days).toEqual([FALL_BACK]);
    expect(event.all_day).toBe(true);
    expect(event.start).toBeNull();
    expect(event.start_label).toBeNull();
    expect(event.start_date).toBe(FALL_BACK);
    expect(event.end_date).toBe('2026-11-02');

    // A span straddling the spring-forward day covers four days, not three.
    expect(allDayDays('2026-03-06', '2026-03-10')).toEqual([
      '2026-03-06',
      '2026-03-07',
      SPRING_FORWARD,
      '2026-03-09',
    ]);
  });

  test('a timed event crossing midnight lists both days; one ending at midnight lists one', () => {
    // 11:30 PM CST on the 1st through 12:30 AM on the 2nd.
    expect(timedDays(iso('2026-11-02T05:30:00Z'), iso('2026-11-02T06:30:00Z'))).toEqual([
      FALL_BACK,
      '2026-11-02',
    ]);
    // 5:00 PM through exactly midnight belongs to the day it was in.
    expect(timedDays(iso('2026-11-01T23:00:00Z'), iso('2026-11-02T06:00:00Z'))).toEqual([
      FALL_BACK,
    ]);
    // A zero-length event still occupies its own day.
    const instant = iso('2026-11-01T20:00:00Z');
    expect(timedDays(instant, instant)).toEqual([FALL_BACK]);
  });

  test('the 25-hour day really is 25 hours, and the 23-hour day really is 23', () => {
    const fallLength = startOfDay('2026-11-02') - startOfDay(FALL_BACK);
    const springLength = startOfDay('2026-03-09') - startOfDay(SPRING_FORWARD);
    expect(fallLength).toBe(25 * 3_600_000);
    expect(springLength).toBe(23 * 3_600_000);
  });

  test('an event that runs through the repeated hour still spans one day', () => {
    // 12:30 AM CDT to 1:30 AM CST on 2026-11-01 — two hours of wall clock in
    // one hour of calendar, entirely inside the same local day.
    const event = toEvent(timedRow('repeated', '2026-11-01T05:30:00Z', '2026-11-01T07:30:00Z'));
    expect(event.days).toEqual([FALL_BACK]);
    expect(event.start_label).toBe('12:30 AM');
    expect(event.end_label).toBe('1:30 AM');
  });

  test('calendar-date arithmetic is pure, and day enumeration is capped', () => {
    expect(shiftDay(FALL_BACK, 1)).toBe('2026-11-02');
    expect(shiftDay(SPRING_FORWARD, -1)).toBe('2026-03-07');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysFromTo('2026-03-07', '2026-03-09')).toEqual([
      '2026-03-07',
      SPRING_FORWARD,
      '2026-03-09',
    ]);
    // A runaway row cannot enumerate forever.
    expect(daysFromTo('2026-01-01', '2099-01-01', 5)).toHaveLength(5);
  });

  test('dayOf agrees with startOfDay at every hour of both boundary days', () => {
    const checked: string[] = [];
    for (const day of [FALL_BACK, SPRING_FORWARD]) {
      const from = startOfDay(day);
      const to = startOfDay(shiftDay(day, 1));
      for (let at = from; at < to; at += 3_600_000) {
        expect(dayOf(at)).toBe(day);
        checked.push(day);
      }
    }
    // Audit the audit: 25 + 23 hours, actually looked at.
    expect(checked).toHaveLength(48);
  });
});
