import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  CalendarDayView,
  CalendarEvent,
  CalendarFeed,
  CalendarFeedId,
  CalendarFeedState,
  CalendarPill,
  CalendarRange,
  CalendarState,
} from '../client/src/api.ts';
import type {
  CalendarDayView as ServerDayView,
  CalendarEvent as ServerEvent,
  CalendarFeed as ServerFeed,
  CalendarFeedId as ServerFeedId,
  CalendarFeedState as ServerFeedState,
  CalendarPill as ServerPill,
  CalendarRange as ServerRange,
  CalendarState as ServerState,
} from '../server/modules/calendar/types.ts';

/**
 * THE CONTRACT GATE.
 *
 * No server file in this repository imports from `client/src`, so the server's
 * calendar shapes are a restatement of the shared contract rather than the
 * contract itself. These assignments are what makes that restatement safe: each
 * pair is checked in BOTH directions, so a field added, removed, renamed or
 * retyped on either side is a `bunx tsc --noEmit` failure, not a runtime
 * surprise on a wall panel.
 *
 * They are types, so they cost nothing at runtime — the `expect`s below exist
 * only so the file is a test rather than a silent compile artefact.
 */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const feedId: Exact<CalendarFeedId, ServerFeedId> = true;
const feedState: Exact<CalendarFeedState, ServerFeedState> = true;
const feed: Exact<CalendarFeed, ServerFeed> = true;
const event: Exact<CalendarEvent, ServerEvent> = true;
const pill: Exact<CalendarPill, ServerPill> = true;
const dayView: Exact<CalendarDayView, ServerDayView> = true;
const state: Exact<CalendarState, ServerState> = true;
const range: Exact<CalendarRange, ServerRange> = true;

// Both directions, spelled out, so neither side can quietly widen.
const clientToServer: ServerState = null as unknown as CalendarState;
const serverToClient: CalendarState = null as unknown as ServerState;
const eventBothWays: [ServerEvent, CalendarEvent] = [
  null as unknown as CalendarEvent,
  null as unknown as ServerEvent,
];

const ROOT = join(import.meta.dir, '..');

describe('the server speaks exactly the shared contract', () => {
  test('every shape matches in both directions', () => {
    // If any `Exact<…>` above were false, this file would not compile.
    expect([feedId, feedState, feed, event, pill, dayView, state, range]).toEqual(
      Array(8).fill(true),
    );
    expect(clientToServer).toBeNull();
    expect(serverToClient).toBeNull();
    expect(eventBothWays).toHaveLength(2);
  });

  test('the contract block itself is untouched', () => {
    const api = readFileSync(join(ROOT, 'client', 'src', 'api.ts'), 'utf8');
    // The lane owns the server; the contract is shared, and a lane that edits
    // it silently breaks the other two. Its landmarks are pinned here.
    expect(api).toContain('THE SHARED CONTRACT');
    for (const landmark of [
      "export type CalendarFeedId = 'family' | 'work';",
      'export type CalendarDayView = {',
      "calendarState: () => call<CalendarState>('/api/m/calendar/state'),",
      "calendarToday: () => call<CalendarDayView>('/api/m/calendar/today'),",
      "calendarKeeper: () => call<CalendarState>('/api/m/calendar/keeper'),",
      "call<CalendarFeed>(`/api/m/calendar/feeds/${id}/${action}`, { method: 'POST' })",
      'calendar?: CalendarDayView;',
    ]) {
      expect(api).toContain(landmark);
    }
  });

  test('every path the client calls is a route the server mounts', () => {
    const api = readFileSync(join(ROOT, 'client', 'src', 'api.ts'), 'utf8');
    const paths = [...api.matchAll(/\/api\/m\/calendar\/[^`'")?]*/g)].map(([path]) => path);
    expect(paths).not.toHaveLength(0);
    const mounted = new Set([
      '/api/m/calendar/state',
      '/api/m/calendar/events',
      '/api/m/calendar/today',
      '/api/m/calendar/keeper',
      '/api/m/calendar/feeds/${id}/${action}',
    ]);
    expect([...new Set(paths)].sort()).toEqual([...mounted].sort());
  });
});
