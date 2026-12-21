import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { rid } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  READONLY_SCOPE,
  TOKEN_URL,
  resetCalendarFetch,
  resetCalendarTimeout,
  setCalendarFetch,
  setCalendarTimeout,
  type CalendarFetch,
} from '../server/modules/calendar/google.ts';
import {
  anyConfigured,
  feedRow,
  liveFeeds,
  seedFeeds,
  viewFeeds,
} from '../server/modules/calendar/feeds.ts';
import {
  dueFeeds,
  replaceWindow,
  syncFeed,
  dormantReason,
  startCalendar,
  syncWindow,
  tick,
  toRow,
  type SyncOutcome,
} from '../server/modules/calendar/sync.ts';
import { eventsBetween, dayView } from '../server/modules/calendar/view.ts';
import { seedUsers } from '../server/seed.ts';

const NOW = Date.parse('2026-08-29T19:00:00Z'); // Saturday, 2:00 PM CDT
const TODAY = '2026-08-29';

const ENV = [
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_CLIENT_ID',
  'BURROW_CAL_FAMILY_CLIENT_SECRET',
  'BURROW_CAL_WORK_CLIENT_ID',
  'BURROW_CAL_WORK_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_WORK_REFRESH_TOKEN',
  'BURROW_CAL_WORK_CALENDAR_ID',
  'BURROW_CAL_WORK_PERSON',
  'BURROW_CAL_WORK_LABEL',
  'BURROW_CAL_POLL_MS',
] as const;

function clearEnv(): void {
  for (const name of ENV) delete process.env[name];
}

/** Both feeds live, exactly as the systemd drop-in on the server would set them. */
function configureBoth(): void {
  process.env.BURROW_CAL_CLIENT_ID = 'client-id';
  process.env.BURROW_CAL_CLIENT_SECRET = 'client-secret';
  process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
  process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';
  process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
  process.env.BURROW_CAL_WORK_CALENDAR_ID = 'primary';
  process.env.BURROW_CAL_WORK_LABEL = 'Dad';
}

// ── fixtures, in Google's documented `events.list` shape ─────────────────────

type Item = Record<string, unknown>;

const soccer: Item = {
  kind: 'calendar#event',
  id: 'evt_soccer',
  status: 'confirmed',
  summary: 'Soccer practice',
  location: 'Field 3',
  updated: '2026-08-20T12:00:00.000Z',
  start: { dateTime: '2026-08-29T13:00:00-05:00', timeZone: 'America/Chicago' },
  end: { dateTime: '2026-08-29T14:30:00-05:00', timeZone: 'America/Chicago' },
};

const camp: Item = {
  kind: 'calendar#event',
  id: 'evt_camp',
  status: 'confirmed',
  summary: 'Church camp',
  updated: '2026-08-01T09:00:00.000Z',
  start: { date: '2026-08-29' },
  end: { date: '2026-09-01' }, // EXCLUSIVE: the 29th, 30th and 31st
};

/** Four weekly instances, as `singleEvents=true` expands them. */
const piano: Item[] = ['2026-08-25', '2026-09-01', '2026-09-08', '2026-09-15'].map((day) => ({
  kind: 'calendar#event',
  id: `evt_piano_${day.replaceAll('-', '')}T210000Z`,
  status: 'confirmed',
  summary: 'Piano lesson',
  recurringEventId: 'evt_piano',
  updated: '2026-07-01T09:00:00.000Z',
  start: { dateTime: `${day}T16:00:00-05:00`, timeZone: 'America/Chicago' },
  end: { dateTime: `${day}T16:45:00-05:00`, timeZone: 'America/Chicago' },
}));

const standup: Item = {
  kind: 'calendar#event',
  id: 'evt_standup',
  status: 'confirmed',
  summary: 'Morning standup',
  updated: '2026-08-28T09:00:00.000Z',
  // 1:30–2:30 PM CDT, so it covers NOW and the pill has something to say.
  start: { dateTime: '2026-08-29T13:30:00-05:00', timeZone: 'America/Chicago' },
  end: { dateTime: '2026-08-29T14:30:00-05:00', timeZone: 'America/Chicago' },
};

function page(items: Item[], nextPageToken?: string): Record<string, unknown> {
  return {
    kind: 'calendar#events',
    summary: 'The Reeds',
    timeZone: 'America/Chicago',
    updated: '2026-08-29T18:00:00.000Z',
    ...(nextPageToken ? { nextPageToken } : {}),
    items,
  };
}

type Reply = { status?: number; body: unknown };
type Plan = {
  token?: Reply;
  primary?: Reply;
  events?: Reply[];
};

/**
 * A fixture Google. Every request is answered from a plan; anything the plan
 * does not cover is a loud failure rather than a silent network call.
 */
function fixtureFetch(plans: Record<string, Plan>): { fetch: CalendarFetch; calls: string[] } {
  const calls: string[] = [];
  const pages = new Map<string, number>();
  const fetch: CalendarFetch = async (input, init) => {
    const url = String(input);
    calls.push(url);

    if (url === TOKEN_URL) {
      // Both feeds share the token endpoint, so the fixture tells them apart
      // by the refresh token in the body and hands back a per-feed access
      // token — which is exactly how the real endpoint distinguishes them.
      const which = String(init?.body ?? '').includes('family-refresh') ? 'family' : 'work';
      const reply = plans[which]?.token ?? {
        status: 200,
        body: { access_token: `at_${which}`, scope: READONLY_SCOPE, expires_in: 3599 },
      };
      return Response.json(reply.body, { status: reply.status ?? 200 });
    }

    // `calendars/primary` is byte-identical for both feeds; only the bearer
    // token says whose account it is.
    const bearer = String(
      (init?.headers as Record<string, string> | undefined)?.authorization ?? '',
    );
    const byBearer = bearer.includes('at_family') ? 'family' : 'work';
    if (url.endsWith('/calendars/primary')) {
      const reply = plans[byBearer]?.primary ?? {
        status: 200,
        body: { id: `${byBearer}@example.com` },
      };
      return Response.json(reply.body, { status: reply.status ?? 200 });
    }

    const which = url.includes('family%40group') ? 'family' : byBearer;
    const plan = plans[which];
    if (!plan?.events) throw new Error(`no fixture for ${url}`);
    const index = pages.get(which) ?? 0;
    const reply = plan.events[Math.min(index, plan.events.length - 1)]!;
    pages.set(which, index + 1);
    return Response.json(reply.body, { status: reply.status ?? 200 });
  };
  return { fetch, calls };
}

/** The happy path both feeds take unless a test says otherwise. */
function bothFeedsRespond(family: Item[], work: Item[]) {
  return fixtureFetch({
    family: { events: [{ body: page(family) }] },
    work: { events: [{ body: page(work) }] },
  });
}

let tmp: string;

function freshDb(label: string): DB {
  const db = openDb(join(tmp, `${rid(label)}.sqlite`), allMigrations());
  seedUsers(db);
  seedFeeds(db, NOW);
  return db;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-calendar-sync-'));
});

beforeEach(() => {
  clearEnv();
  configureBoth();
});

afterEach(() => {
  resetCalendarFetch();
  resetCalendarTimeout();
  clearEnv();
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('the window a sync asks for', () => {
  test('is thirty days back and sixty forward, in the family zone', () => {
    const window = syncWindow(NOW);
    expect(window.fromDay).toBe('2026-07-30');
    expect(window.toDay).toBe('2026-10-28');
    expect(window.timeMin).toBe('2026-07-30T05:00:00.000Z'); // midnight CDT
    // Exclusive: midnight that ENDS 10-28, so the whole of that day is in.
    expect(window.timeMax).toBe('2026-10-29T05:00:00.000Z');
  });
});

describe('one row per instance, and cancelled ones simply are not rows', () => {
  test('a timed event, an all-day event and a cancellation map as documented', () => {
    const timed = toRow('family', soccer)!;
    expect(timed).toEqual({
      id: 'family:evt_soccer',
      feed_id: 'family',
      title: 'Soccer practice',
      location: 'Field 3',
      all_day: 0,
      start_at: Date.parse('2026-08-29T18:00:00.000Z'),
      end_at: Date.parse('2026-08-29T19:30:00.000Z'),
      start_date: null,
      end_date: null,
      updated_at: '2026-08-20T12:00:00.000Z',
    });

    const allDay = toRow('family', camp)!;
    expect(allDay.all_day).toBe(1);
    expect(allDay.start_date).toBe('2026-08-29');
    expect(allDay.end_date).toBe('2026-09-01');
    expect(allDay.start_at).toBeNull();

    // An all-day event whose end is not after its start would fall out of its
    // OWN day, because the range query's overlap test is `end_date > from`.
    for (const bad of [undefined, '2026-08-29', '2026-08-28']) {
      const row = toRow('family', { ...camp, end: bad ? { date: bad } : undefined })!;
      expect({ bad, end: row.end_date }).toEqual({ bad, end: '2026-08-30' });
    }

    expect(toRow('family', { ...soccer, status: 'cancelled' })).toBeNull();
    expect(toRow('family', { id: undefined, summary: 'nameless' })).toBeNull();
    expect(toRow('family', { id: 'no_start', summary: 'when?' })).toBeNull();
    // A summary-less event is Google's own '(No title)', not a dropped row.
    expect(toRow('family', { ...soccer, summary: undefined })!.title).toBe('(No title)');
  });
});

describe('a sync replaces one feed\'s window, atomically', () => {
  test('events land, on the right days, from the right feeds', async () => {
    const db = freshDb('sync-land');
    const { fetch, calls } = bothFeedsRespond([soccer, camp, ...piano], [standup]);
    setCalendarFetch(fetch);

    const outcomes = await tick(db, NOW);
    expect(outcomes).toEqual([
      { feed: 'family', result: 'synced', events: 6 },
      { feed: 'work', result: 'synced', events: 1 },
    ]);
    expect(calls).toHaveLength(6); // token + primary + events, twice

    const today = eventsBetween(db, TODAY, TODAY);
    expect(today.map(({ id, title }) => [id, title])).toEqual([
      ['family:evt_camp', 'Church camp'], // all-day banners first
      ['family:evt_soccer', 'Soccer practice'], // 1:00 PM
      ['work:evt_standup', 'Morning standup'], // 1:30 PM
    ]);
    expect(today[1]!.start_label).toBe('1:00 PM');
    expect(today[1]!.end_label).toBe('2:30 PM');
    expect(today[2]!.start_label).toBe('1:30 PM');
    expect(today[0]!.days).toEqual(['2026-08-29', '2026-08-30', '2026-08-31']);

    // A weekly recurrence is one row per instance, each on its own day.
    const lessons = eventsBetween(db, '2026-08-24', '2026-09-20')
      .filter(({ title }) => title === 'Piano lesson');
    expect(lessons).toHaveLength(4);
    expect(lessons.flatMap(({ days }) => days)).toEqual([
      '2026-08-25',
      '2026-09-01',
      '2026-09-08',
      '2026-09-15',
    ]);

    const feeds = viewFeeds(db, NOW);
    expect(feeds.map(({ id, state, account_email, stale }) => ({ id, state, account_email, stale })))
      .toEqual([
        { id: 'family', state: 'connected', account_email: 'family@example.com', stale: false },
        { id: 'work', state: 'connected', account_email: 'work@example.com', stale: false },
      ]);
    db.close();
  });

  test('a deleted event is gone after one tick, and so is a silently dropped one', async () => {
    const db = freshDb('sync-delete');
    setCalendarFetch(bothFeedsRespond([soccer, camp], [standup]).fetch);
    await tick(db, NOW);
    expect(eventsBetween(db, TODAY, TODAY).map(({ id }) => id)).toContain('family:evt_soccer');

    // Google reports it cancelled (this is what `showDeleted=true` buys).
    setCalendarFetch(bothFeedsRespond([{ ...soccer, status: 'cancelled' }, camp], [standup]).fetch);
    await tick(db, NOW + 1000);
    expect(eventsBetween(db, TODAY, TODAY).map(({ id }) => id)).not.toContain('family:evt_soccer');

    // …and an event that simply stops appearing is gone too, because the
    // window is REPLACED rather than merged.
    setCalendarFetch(bothFeedsRespond([], [standup]).fetch);
    await tick(db, NOW + 2000);
    expect(eventsBetween(db, TODAY, TODAY).map(({ id }) => id)).toEqual(['work:evt_standup']);
    db.close();
  });

  test('a moved event moves, without leaving a copy behind', async () => {
    const db = freshDb('sync-move');
    setCalendarFetch(bothFeedsRespond([soccer], []).fetch);
    await tick(db, NOW);
    expect(eventsBetween(db, TODAY, TODAY)).toHaveLength(1);

    const moved = {
      ...soccer,
      updated: '2026-08-29T18:30:00.000Z',
      start: { dateTime: '2026-08-31T13:00:00-05:00', timeZone: 'America/Chicago' },
      end: { dateTime: '2026-08-31T14:30:00-05:00', timeZone: 'America/Chicago' },
    };
    setCalendarFetch(bothFeedsRespond([moved], []).fetch);
    await tick(db, NOW + 1000);

    expect(eventsBetween(db, TODAY, TODAY)).toEqual([]);
    const after = eventsBetween(db, '2026-08-31', '2026-08-31');
    expect(after.map(({ id }) => id)).toEqual(['family:evt_soccer']);
    expect(
      db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(1);
    db.close();
  });

  test('the window replacement is one transaction — a failed insert leaves the old one whole', async () => {
    const db = freshDb('sync-atomic');
    setCalendarFetch(bothFeedsRespond([soccer, camp], []).fetch);
    await tick(db, NOW);
    const before = db
      .query<Record<string, unknown>, []>('SELECT * FROM calendar_events ORDER BY id')
      .all();
    expect(before).toHaveLength(2);
    const syncedAt = feedRow(db, 'family')!.last_synced_at;
    expect(syncedAt).toBeTruthy();

    // A row the TABLE itself refuses: `all_day = 1` carrying a timed instant,
    // which is exactly what the schema's CHECK exists to reject. (A duplicate
    // id no longer serves as the injected failure — `INSERT OR REPLACE` folds
    // those on purpose — so the failure is injected where one is still real.)
    const good = toRow('family', standup)!;
    const impossible = {
      ...good,
      id: 'family:impossible',
      all_day: 1 as const,
      start_date: '2026-08-29',
      end_date: '2026-08-30',
    };
    expect(impossible.start_at).not.toBeNull(); // …which is what breaks the CHECK
    expect(() => replaceWindow(db, 'family', [good, impossible], NOW + 1000)).toThrow();

    // The DELETE that opens the transaction is rolled back with the rest: the
    // family's day is the one they had, not an empty one.
    const after = db
      .query<Record<string, unknown>, []>('SELECT * FROM calendar_events ORDER BY id')
      .all();
    expect(after).toEqual(before);
    expect(feedRow(db, 'family')!.last_synced_at).toBe(syncedAt);
    db.close();
  });

  /**
   * Google can send the same instance twice.
   *
   * `events.list` pages are a snapshot per page, not a snapshot of the whole
   * result: an event edited between page 1 and page 2 can appear on both, and
   * `singleEvents=true` expansion makes that likelier on a busy calendar. The
   * primary key then rejected the second copy, the whole transaction rolled
   * back, and ONE duplicated row cost the family every event on that feed —
   * with the retry hitting the same duplicate for as long as it lasted.
   */
  test('the same instance on two pages is one row, not a failed sync', async () => {
    const db = freshDb('sync-dup-id');
    const moved = { ...soccer, summary: 'Soccer practice (moved)', location: 'Field 1' };
    setCalendarFetch(
      fixtureFetch({
        family: {
          events: [
            { body: page([soccer, camp], 'page-2') },
            { body: page([moved]) },
          ],
        },
        work: { events: [{ body: page([]) }] },
      }).fetch,
    );

    const outcomes = await tick(db, NOW);
    expect(outcomes[0]).toMatchObject({ feed: 'family', result: 'synced' });

    const rows = eventsBetween(db, TODAY, TODAY);
    expect(rows.map(({ id, title }) => [id, title])).toEqual([
      ['family:evt_camp', 'Church camp'],
      // One row, carrying the LAST thing Google said about that instance.
      ['family:evt_soccer', 'Soccer practice (moved)'],
    ]);
    expect(rows[1]!.location).toBe('Field 1');
    expect(
      db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(2);

    // The feed is connected and clean — no backoff, no error left behind.
    const row = feedRow(db, 'family')!;
    expect(row.state).toBe('connected');
    expect(row.attempts).toBe(0);
    expect(row.last_error).toBeNull();
    db.close();
  });
});

/**
 * A pause is the Keeper's word, and a request already in the air must not undo it.
 *
 * `runSync` reads the feed's state ONCE, before it reaches for the network, and
 * a sync can be parked on Google for the whole 20-second timeout. Everything the
 * Keeper's pause does — empty the mirror, clear the clock, set `paused_at` — is
 * written during that window, and every write the sync makes when it lands is a
 * write onto a row the Keeper has since changed.
 */
/**
 * The timeout has to cover the BODY, not just the headers.
 *
 * A stalled connection answers `200` and then never finishes sending — which is
 * the ordinary shape of a half-open TCP connection, not an exotic one. The
 * abort timer only ever guarded the fetch itself, so `response.json()` waited
 * forever; `runSync` never settled, its entry in `inFlight` never cleared, and
 * every later tick, Keeper sync and resume for that feed joined the same dead
 * promise. One stalled read wedged the feed until the service was restarted.
 */
describe('a Google that answers and then goes quiet', () => {
  /** 200 OK, and a body that never arrives. */
  function neverFinishes(): Response {
    return {
      ok: true,
      status: 200,
      json: () => new Promise<never>(() => {}),
    } as unknown as Response;
  }

  test('times out inside the budget, and does not wedge the feed', async () => {
    const db = freshDb('sync-body-hang');
    setCalendarTimeout(50);

    let bodies = 0;
    setCalendarFetch(async (input) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        return Response.json({ access_token: 'at_work', scope: READONLY_SCOPE, expires_in: 3599 });
      }
      if (url.endsWith('/calendars/primary')) return Response.json({ id: 'work@example.com' });
      bodies += 1;
      return neverFinishes();
    });

    const started = Date.now();
    const wedged: SyncOutcome = { feed: 'work', result: 'synced', error: 'WEDGED' };
    const outcome = await Promise.race([
      syncFeed(db, 'work', NOW),
      new Promise<SyncOutcome>((resolve) => setTimeout(() => resolve(wedged), 3000)),
    ]);

    expect(outcome).not.toBe(wedged);
    expect(outcome.result).toBe('retrying');
    expect(outcome.error).toContain('in time');
    expect(Date.now() - started).toBeLessThan(3000);
    expect(bodies).toBe(1);

    // The feed took a normal retry: backoff written, mirror untouched, nothing
    // disconnected. A hang is Google being slow, not the grant being wrong.
    const row = feedRow(db, 'work')!;
    expect(row.state).toBe('not_connected');
    expect(row.attempts).toBe(1);
    expect(row.last_error).toContain('in time');

    // …and the NEXT sync genuinely reaches Google rather than joining a dead
    // promise still sitting in `inFlight`.
    setCalendarFetch(bothFeedsRespond([], [standup]).fetch);
    const second = await Promise.race([
      syncFeed(db, 'work', NOW + 1000),
      new Promise<SyncOutcome>((resolve) => setTimeout(() => resolve(wedged), 3000)),
    ]);
    expect(second).toEqual({ feed: 'work', result: 'synced', events: 1 });

    db.close();
  });
});

describe('a pause survives a sync that is already in the air', () => {
  /**
   * The same connection, with every statement that is actually RUN recorded.
   *
   * Prepared-but-never-run would be a false positive, so the recording happens
   * on `.run()` rather than on `query()`.
   */
  function recordingDb(db: DB): { db: DB; ran: string[] } {
    const ran: string[] = [];
    const wrap = (statement: unknown, sql: string): unknown =>
      new Proxy(statement as object, {
        get(target, prop) {
          const value = Reflect.get(target, prop) as unknown;
          if (typeof value !== 'function') return value;
          const bound = (value as (...args: unknown[]) => unknown).bind(target);
          if (prop !== 'run') return bound;
          return (...args: unknown[]) => {
            ran.push(sql);
            return bound(...args);
          };
        },
      });

    const proxy = new Proxy(db as object, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (typeof value !== 'function') return value;
        const bound = (value as (...args: unknown[]) => unknown).bind(target);
        if (prop !== 'query') return bound;
        return (sql: string) => wrap(bound(sql), sql);
      },
    });
    return { db: proxy as DB, ran };
  }

  /** A Google that answers the token and account calls, then parks on events. */
  function heldGoogle(reply: () => Response): {
    atEvents: Promise<void>;
    release: () => void;
  } {
    let reached!: () => void;
    let release!: () => void;
    const atEvents = new Promise<void>((res) => {
      reached = res;
    });
    const held = new Promise<void>((res) => {
      release = res;
    });
    setCalendarFetch(async (input) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        return Response.json({ access_token: 'at_work', scope: READONLY_SCOPE, expires_in: 3599 });
      }
      // A DIFFERENT address from the control sync's, so a write landing after
      // the pause would be visible rather than indistinguishable.
      if (url.endsWith('/calendars/primary')) return Response.json({ id: 'after@example.com' });
      reached();
      await held;
      return reply();
    });
    return { atEvents, release };
  }

  /** Exactly what the `/feeds/:id/pause` handler writes, at the same instant. */
  function pause(db: DB, feed: string, at: number): string {
    const stamp = new Date(at).toISOString();
    db.transaction(() => {
      db.query('DELETE FROM calendar_events WHERE feed_id = ?').run(feed);
      db.query(
        `UPDATE calendar_feeds
            SET state = 'paused', paused_at = ?, last_synced_at = NULL,
                attempts = 0, next_attempt_at = NULL, updated_at = ?
          WHERE id = ?`,
      ).run(stamp, stamp, feed);
    }).immediate();
    return stamp;
  }

  test('Google answering after the pause does not reconnect the feed', async () => {
    const raw = freshDb('sync-pause-race');
    const { db, ran } = recordingDb(raw);

    // A control sync first, through the SAME recorder: this is what a sync that
    // lands on an unpaused feed writes, so an empty tail after the pause below
    // is a refusal rather than a recorder that never saw anything.
    setCalendarFetch(bothFeedsRespond([], [standup]).fetch);
    expect((await syncFeed(db, 'work', NOW)).result).toBe('synced');
    const control = ran.join('\n');
    expect(control).toContain("'connected'");
    expect(control).toContain('INTO calendar_events');

    const { atEvents, release } = heldGoogle(() => Response.json(page([standup])));
    const flight = syncFeed(db, 'work', NOW + 500);
    await atEvents;

    // The Keeper pauses while the request is still out.
    const pausedAt = pause(raw, 'work', NOW + 1000);
    const writesBefore = ran.length;
    expect(feedRow(raw, 'work')!.state).toBe('paused');

    release();
    const outcome = await flight;

    const row = feedRow(raw, 'work')!;
    expect(row.state).toBe('paused');
    expect(row.paused_at).toBe(pausedAt);
    expect(row.last_synced_at).toBeNull();
    // Still the control sync's address: the answer that landed after the pause
    // wrote nothing at all, not even the account it came from.
    expect(row.account_email).toBe('work@example.com');
    expect(
      raw
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        )
        .get('work')!.n,
    ).toBe(0);
    expect(outcome.result).toBe('paused');

    expect(writesBefore).toBeGreaterThan(0);
    const after = ran.slice(writesBefore).join('\n');
    expect(after).not.toContain("'connected'");
    expect(after).not.toContain('INTO calendar_events');

    raw.close();
  });

  test('a failure landing after the pause writes neither a retry nor a disconnect', async () => {
    for (const [label, status, column] of [
      ['busy', 503, 'attempts'],
      ['refused', 403, 'state'],
    ] as const) {
      const db = freshDb(`sync-pause-${label}`);
      const { atEvents, release } = heldGoogle(() =>
        Response.json({ error: { message: label } }, { status }),
      );

      const flight = syncFeed(db, 'work', NOW);
      await atEvents;
      const pausedAt = pause(db, 'work', NOW + 1000);
      release();
      await flight;

      const row = feedRow(db, 'work')!;
      expect({ label, state: row.state, paused_at: row.paused_at }).toEqual({
        label,
        state: 'paused',
        paused_at: pausedAt,
      });
      expect({ label, attempts: row.attempts, next: row.next_attempt_at }).toEqual({
        label,
        attempts: 0,
        next: null,
      });
      expect({ label, error: row.last_error }).toEqual({ label, error: null });
      expect(column).toBeTruthy();
      db.close();
    }
  });

  test('replaceWindow refuses a paused feed outright, and says so', () => {
    const db = freshDb('sync-pause-replace');
    const rows = [toRow('work', standup)!];

    expect(replaceWindow(db, 'work', rows, NOW)).toBe(true);
    expect(feedRow(db, 'work')!.state).toBe('connected');

    pause(db, 'work', NOW + 1000);
    expect(replaceWindow(db, 'work', rows, NOW + 2000)).toBe(false);

    const row = feedRow(db, 'work')!;
    expect(row.state).toBe('paused');
    expect(row.last_synced_at).toBeNull();
    expect(
      db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM calendar_events WHERE feed_id = ?',
        )
        .get('work')!.n,
    ).toBe(0);
    db.close();
  });
});

describe('when Google says no', () => {
  test('a busy Google backs off, keeps the mirror, and retries when it is due', async () => {
    const db = freshDb('sync-backoff');
    setCalendarFetch(bothFeedsRespond([soccer], []).fetch);
    await tick(db, NOW);
    expect(eventsBetween(db, TODAY, TODAY)).toHaveLength(1);

    setCalendarFetch(
      fixtureFetch({
        family: { events: [{ status: 503, body: { error: { message: 'backend error' } } }] },
        work: { events: [{ body: page([]) }] },
      }).fetch,
    );
    const failed = await tick(db, NOW + 60_000);
    expect(failed[0]).toMatchObject({ feed: 'family', result: 'retrying' });

    const row = feedRow(db, 'family')!;
    // Still connected, still showing the last good mirror — a busy Google is
    // not a reason to blank the family's day.
    expect(row.state).toBe('connected');
    expect(row.attempts).toBe(1);
    expect(row.next_attempt_at).toBe(NOW + 60_000 + 120_000);
    expect(row.last_error).toContain('503');
    expect(eventsBetween(db, TODAY, TODAY)).toHaveLength(1);

    // Not due yet.
    expect(dueFeeds(db, NOW + 61_000)).toEqual(['work']);
    const waiting = await tick(db, NOW + 61_000);
    expect(waiting[0]).toEqual({ feed: 'family', result: 'waiting' });

    // Due, and the backoff doubles again when it fails again.
    const dueAt = row.next_attempt_at!;
    expect(dueFeeds(db, dueAt)).toEqual(['family', 'work']);
    await tick(db, dueAt);
    expect(feedRow(db, 'family')!.attempts).toBe(2);
    expect(feedRow(db, 'family')!.next_attempt_at).toBe(dueAt + 240_000);

    // …and a success clears the whole backoff.
    setCalendarFetch(bothFeedsRespond([soccer, camp], []).fetch);
    await tick(db, feedRow(db, 'family')!.next_attempt_at!);
    expect(feedRow(db, 'family')!.attempts).toBe(0);
    expect(feedRow(db, 'family')!.next_attempt_at).toBeNull();
    expect(feedRow(db, 'family')!.last_error).toBeNull();
    db.close();
  });

  test('backoff is capped at an hour, however long it goes wrong', async () => {
    const db = freshDb('sync-cap');
    db.query('UPDATE calendar_feeds SET attempts = 200 WHERE id = ?').run('family');
    setCalendarFetch(
      fixtureFetch({
        family: { events: [{ status: 500, body: {} }] },
        work: { events: [{ body: page([]) }] },
      }).fetch,
    );
    await tick(db, NOW);
    expect(feedRow(db, 'family')!.next_attempt_at).toBe(NOW + 60 * 60 * 1000);
    db.close();
  });

  test('invalid_grant disconnects ONE feed and leaves the other alone', async () => {
    const db = freshDb('sync-invalid-grant');
    // The token endpoint is shared, so a global refusal would hit both feeds.
    // The family feed is synced first, from a good token, to prove the two
    // fates are genuinely independent.
    setCalendarFetch(bothFeedsRespond([soccer, camp], [standup]).fetch);
    await tick(db, NOW);
    expect(feedRow(db, 'family')!.state).toBe('connected');
    expect(feedRow(db, 'work')!.state).toBe('connected');

    let seenTokenCalls = 0;
    setCalendarFetch(async (input, init) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        seenTokenCalls += 1;
        const body = String(init?.body ?? '');
        if (body.includes('work-refresh')) {
          return Response.json(
            { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' },
            { status: 400 },
          );
        }
        return Response.json({ access_token: 'at', scope: READONLY_SCOPE, expires_in: 3599 });
      }
      if (url.endsWith('/calendars/primary')) return Response.json({ id: 'family@example.com' });
      return Response.json(page([soccer, camp]));
    });

    const outcomes = await tick(db, NOW + 1000);
    expect(seenTokenCalls).toBe(2);
    expect(outcomes[0]).toMatchObject({ feed: 'family', result: 'synced' });
    expect(outcomes[1]!.result).toBe('disconnected');
    expect(outcomes[1]!.error).toContain('invalid_grant');

    const family = feedRow(db, 'family')!;
    const work = feedRow(db, 'work')!;
    expect(family.state).toBe('connected');
    expect(family.last_error).toBeNull();
    expect(work.state).toBe('disconnected');
    expect(work.last_error).toContain('invalid_grant');
    // The family's events are untouched; the work feed's last mirror stands
    // until somebody resumes it, and the pill is what says it is unsure.
    expect(eventsBetween(db, TODAY, TODAY).some(({ feed }) => feed === 'family')).toBe(true);
    expect(dayView(db, TODAY, NOW + 1000).pill.kind).toBe('unknown');

    // A disconnected feed is not retried.
    expect(dueFeeds(db, NOW + 10_000_000)).toEqual(['family']);
    db.close();
  });

  test('a write-capable grant disconnects the feed and says exactly why', async () => {
    const db = freshDb('sync-write-scope');
    setCalendarFetch(async (input) => {
      if (String(input) === TOKEN_URL) {
        return Response.json({
          access_token: 'at',
          scope: `${READONLY_SCOPE} https://www.googleapis.com/auth/calendar.events`,
          expires_in: 3599,
        });
      }
      throw new Error('a write-capable grant must never reach the calendar API');
    });

    const outcomes = await tick(db, NOW);
    expect(outcomes.map(({ result }) => result)).toEqual(['disconnected', 'disconnected']);
    expect(feedRow(db, 'family')!.last_error).toContain('read-only mirror');
    expect(
      db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM calendar_events').get()!.n,
    ).toBe(0);
    db.close();
  });
});

describe('the tick, over its whole life, touches nothing else', () => {
  test('connect → sync → 401 → disconnected → resume, with every other table byte-identical', async () => {
    const db = freshDb('sync-lifecycle');

    /** Every table but The Calendar's own, dumped in full. */
    const dumpOthers = (): string => {
      const tables = db
        .query<{ name: string }, []>(
          `SELECT name FROM sqlite_master
            WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'calendar_%'
            ORDER BY name`,
        )
        .all()
        .map(({ name }) => name);
      // Audit the audit: a dump of nothing is byte-identical to a dump of
      // nothing, forever.
      expect(tables.length).toBeGreaterThan(15);
      expect(tables).toContain('users');
      expect(tables).toContain('review_state');
      const rows = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM users').get()!.n;
      expect(rows).toBe(6);
      return JSON.stringify(
        tables.map((table) => [
          table,
          db.query<Record<string, unknown>, []>(`SELECT * FROM "${table}"`).all(),
        ]),
      );
    };

    const baseline = dumpOthers();
    expect(baseline.length).toBeGreaterThan(1000);

    // 1. connect + sync
    setCalendarFetch(bothFeedsRespond([soccer, camp], [standup]).fetch);
    let at = NOW;
    expect((await tick(db, at)).map(({ result }) => result)).toEqual(['synced', 'synced']);
    expect(dumpOthers()).toBe(baseline);
    expect(dayView(db, TODAY, at).pill).toMatchObject({ kind: 'busy', label: 'Dad' });

    // 2. the grant is revoked
    setCalendarFetch(async (input) =>
      String(input) === TOKEN_URL
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : Response.json(page([])),
    );
    at += 300_000;
    expect((await tick(db, at)).map(({ result }) => result)).toEqual([
      'disconnected',
      'disconnected',
    ]);
    expect(dumpOthers()).toBe(baseline);

    // 3. …so nothing is retried, at any clock
    at += 86_400_000;
    expect((await tick(db, at)).map(({ result }) => result)).toEqual([
      'disconnected',
      'disconnected',
    ]);
    expect(dumpOthers()).toBe(baseline);

    // 4. a restart re-seeds and gives the feeds one more chance
    seedFeeds(db, at);
    expect(feedRow(db, 'family')!.state).toBe('not_connected');
    setCalendarFetch(bothFeedsRespond([camp], [standup]).fetch);
    expect((await tick(db, at)).map(({ result }) => result)).toEqual(['synced', 'synced']);
    expect(feedRow(db, 'family')!.state).toBe('connected');
    expect(dumpOthers()).toBe(baseline);

    db.close();
  });

  test('a dormant Burrow reaches the network zero times', async () => {
    clearEnv();
    const db = freshDb('sync-dormant');
    let calls = 0;
    setCalendarFetch(async () => {
      calls += 1;
      throw new Error('a dormant Calendar must not call Google');
    });

    const outcomes = await tick(db, NOW);
    expect(outcomes).toEqual([
      { feed: 'family', result: 'dormant' },
      { feed: 'work', result: 'dormant' },
    ]);
    expect(calls).toBe(0);
    expect(viewFeeds(db, NOW).map(({ state }) => state)).toEqual([
      'not_connected',
      'not_connected',
    ]);
    db.close();
  });

  test('a second sync of the same feed joins the one in flight', async () => {
    const db = freshDb('sync-inflight');
    let eventCalls = 0;
    let release: (() => void) | null = null;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    setCalendarFetch(async (input) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        return Response.json({ access_token: 'at', scope: READONLY_SCOPE, expires_in: 3599 });
      }
      if (url.endsWith('/calendars/primary')) return Response.json({ id: 'x@example.com' });
      eventCalls += 1;
      await held;
      return Response.json(page([soccer]));
    });

    const first = tick(db, NOW);
    const second = tick(db, NOW);
    release!();
    const [a, b] = await Promise.all([first, second]);

    // Two ticks, but the family feed was fetched once — the second joined it.
    expect(a[0]!.result).toBe('synced');
    expect(b[0]!.result).toBe('synced');
    expect(eventCalls).toBe(2); // one per FEED, not one per tick
    db.close();
  });
});

/**
 * The two feeds may need DIFFERENT Google OAuth clients.
 *
 * Discovered while minting: a work domain's Workspace policy can block the
 * personal client the family token was minted with — the consent screen just
 * says "This app is blocked" — while a client the domain already allows works
 * for the work account. So the client is per-feed, with the shared pair as
 * the fallback for whichever feed does not carry its own.
 */
describe('each feed refreshes with its own OAuth client', () => {
  /** Records every token POST so the client_id per feed can be read back. */
  function recordingGoogle(): Array<{
    refresh: string;
    clientId: string;
    clientSecret: string;
  }> {
    const posts: Array<{ refresh: string; clientId: string; clientSecret: string }> = [];
    setCalendarFetch(async (input, init) => {
      const url = String(input);
      if (url === TOKEN_URL) {
        const body = new URLSearchParams(String(init?.body ?? ''));
        const refresh = body.get('refresh_token') ?? '';
        posts.push({
          refresh,
          clientId: body.get('client_id') ?? '',
          clientSecret: body.get('client_secret') ?? '',
        });
        const which = refresh === 'family-refresh' ? 'family' : 'work';
        return Response.json({
          access_token: `at_${which}`,
          scope: READONLY_SCOPE,
          expires_in: 3599,
        });
      }
      if (url.endsWith('/calendars/primary')) return Response.json({ id: 'x@example.com' });
      return Response.json(page([]));
    });
    return posts;
  }

  test('the work feed uses its own pair while the family falls back to the shared one', async () => {
    // configureBoth() has already set the shared pair; only work gets its own.
    process.env.BURROW_CAL_WORK_CLIENT_ID = 'work-client-id';
    process.env.BURROW_CAL_WORK_CLIENT_SECRET = 'work-client-secret';
    const db = freshDb('sync-per-feed-client');
    const posts = recordingGoogle();

    const outcomes = await tick(db, NOW);
    expect(outcomes.map(({ result }) => result)).toEqual(['synced', 'synced']);

    // Two refreshes, each against the client that feed is supposed to use.
    expect(posts).toEqual([
      { refresh: 'family-refresh', clientId: 'client-id', clientSecret: 'client-secret' },
      { refresh: 'work-refresh', clientId: 'work-client-id', clientSecret: 'work-client-secret' },
    ]);
    db.close();
  });

  test('both feeds may carry their own, and neither borrows the other\'s', async () => {
    process.env.BURROW_CAL_FAMILY_CLIENT_ID = 'family-client-id';
    process.env.BURROW_CAL_FAMILY_CLIENT_SECRET = 'family-client-secret';
    process.env.BURROW_CAL_WORK_CLIENT_ID = 'work-client-id';
    process.env.BURROW_CAL_WORK_CLIENT_SECRET = 'work-client-secret';
    const db = freshDb('sync-both-clients');
    const posts = recordingGoogle();

    await tick(db, NOW);
    expect(posts.map(({ refresh, clientId }) => [refresh, clientId])).toEqual([
      ['family-refresh', 'family-client-id'],
      ['work-refresh', 'work-client-id'],
    ]);
    db.close();
  });

  test('a feed with no client is disconnected and says which settings would fix it', async () => {
    clearEnv();
    // No shared pair at all. Work carries its own; the family carries a token
    // and a calendar id but has nowhere to exchange them.
    process.env.BURROW_CAL_WORK_CLIENT_ID = 'work-client-id';
    process.env.BURROW_CAL_WORK_CLIENT_SECRET = 'work-client-secret';
    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';
    process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
    process.env.BURROW_CAL_WORK_CALENDAR_ID = 'primary';

    const db = freshDb('sync-family-no-client');
    const posts = recordingGoogle();

    const outcomes = await tick(db, NOW);
    expect(outcomes[0]).toMatchObject({ feed: 'family', result: 'disconnected' });
    expect(outcomes[1]).toMatchObject({ feed: 'work', result: 'synced' });

    const family = feedRow(db, 'family')!;
    expect(family.state).toBe('disconnected');
    expect(family.last_error).toContain('BURROW_CAL_FAMILY_CLIENT_ID');
    expect(family.last_error).toContain('BURROW_CAL_FAMILY_CLIENT_SECRET');
    expect(family.last_error).toContain('HOUSE_CALENDAR_CLIENT_ID');
    // A message is not a place to print a secret.
    expect(family.last_error).not.toContain('work-client-secret');
    expect(family.last_error).not.toContain('family-refresh');

    // …and it never reached Google. The work feed did, with its own client.
    expect(posts.map(({ refresh, clientId }) => [refresh, clientId])).toEqual([
      ['work-refresh', 'work-client-id'],
    ]);
    expect(feedRow(db, 'work')!.state).toBe('connected');
    db.close();
  });

  /**
   * The Keeper's Resume is the path that reaches the sync guard.
   *
   * Seeding disconnects a clientless feed at boot, so a tick never gets near
   * it — but `resumeFeed` sets the row back to `not_connected` and calls
   * `syncFeed` straight away. Without its own check that sync would fall
   * through to `dormant`, leaving a feed the Keeper just resumed sitting silent
   * with no reason on the desk.
   */
  test('resuming a clientless feed disconnects it again rather than going quiet', async () => {
    clearEnv();
    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';

    const db = freshDb('sync-resume-no-client');
    let reached = 0;
    setCalendarFetch(async () => {
      reached += 1;
      throw new Error('a feed with no client must never reach Google');
    });

    // Exactly what `resumeFeed` writes before it calls syncFeed.
    db.query(
      `UPDATE calendar_feeds
          SET state = 'not_connected', paused_at = NULL, last_error = NULL,
              attempts = 0, next_attempt_at = NULL
        WHERE id = 'family'`,
    ).run();
    expect(feedRow(db, 'family')!.last_error).toBeNull();

    const outcome = await syncFeed(db, 'family', NOW);
    expect(outcome).toMatchObject({ feed: 'family', result: 'disconnected' });
    expect(outcome.error).toContain('BURROW_CAL_FAMILY_CLIENT_ID');

    const row = feedRow(db, 'family')!;
    expect(row.state).toBe('disconnected');
    expect(row.last_error).toContain('HOUSE_CALENDAR_CLIENT_ID');
    expect(reached).toBe(0);
    db.close();
  });
});

/**
 * `startCalendar` is dormant only when NO feed can actually sync — and the line
 * it prints is the only diagnosis an operator gets on a headless box, so it has
 * to name the half that is missing.
 */
describe('the dormant line names what is missing', () => {
  /** Capture console.log around a call. Only ever used on paths that return early. */
  function linesFrom(run: () => void): string[] {
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    };
    try {
      run();
    } finally {
      console.log = original;
    }
    return lines;
  }

  test('nothing configured at all is dormant, exactly as before', () => {
    clearEnv();
    const db = freshDb('start-dormant');
    const lines = linesFrom(() => startCalendar(db));
    expect(lines.join('\n')).toContain('The Calendar is dormant');
    expect(lines.join('\n')).toContain('neither feed has both a refresh token and a calendar id');
    // The early return is the proof no timer was started.
    expect(lines.join('\n')).not.toContain('mirroring');
    db.close();
  });

  test('feeds configured but no client anywhere is dormant, and says so', () => {
    clearEnv();
    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';
    process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
    const db = freshDb('start-no-client');
    const lines = linesFrom(() => startCalendar(db));
    const text = lines.join('\n');
    expect(text).toContain('The Calendar is dormant');
    expect(text).toContain('HOUSE_CALENDAR_CLIENT_ID');
    expect(text).not.toContain('mirroring');
    db.close();
  });

  /**
   * The decision, not the timer.
   *
   * `startCalendar` on a live configuration starts an interval, and this repo's
   * rules say a test does not start long-running things — so the LIVE case is
   * probed through the pure decision `startCalendar` itself asks, and only the
   * dormant cases (which return before any timer exists) are driven end to end.
   */
  test('ONE feed with a client and a token is enough to not be dormant', () => {
    clearEnv();
    // Only the work feed is live. The family has nothing at all.
    process.env.BURROW_CAL_WORK_CLIENT_ID = 'work-client-id';
    process.env.BURROW_CAL_WORK_CLIENT_SECRET = 'work-client-secret';
    process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';

    expect(dormantReason()).toBeNull();
    // The mirroring line lists the feeds that can actually sync, not merely
    // the ones that are configured.
    expect(liveFeeds().map(({ id }) => id)).toEqual(['work']);

    // …and a configured feed with no client is not among them.
    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';
    expect(anyConfigured()).toBe(true);
    expect(liveFeeds().map(({ id }) => id)).toEqual(['work']);
    expect(dormantReason()).toBeNull();
  });

  test('the two dormant reasons are different sentences', () => {
    clearEnv();
    const nothing = dormantReason();
    expect(nothing).toContain('neither feed has both a refresh token and a calendar id');

    process.env.BURROW_CAL_FAMILY_REFRESH_TOKEN = 'family-refresh';
    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'family@group.calendar.google.com';
    const noClient = dormantReason();
    expect(noClient).toContain('HOUSE_CALENDAR_CLIENT_ID');
    expect(noClient).not.toBe(nothing);
  });
});
