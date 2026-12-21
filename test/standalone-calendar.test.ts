import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { replaceWindow, startCalendar, syncWindow, type EventRow } from '../server/modules/calendar/sync.ts';
import { allMigrations } from '../server/modules/index.ts';
import { seed, seedUsers, userId } from '../server/seed.ts';

const ENV_VARS = [
  'BURROW_DEMO_MODE',
  'BURROW_WALL_NETS',
  'BURROW_CAL_CLIENT_ID',
  'BURROW_CAL_CLIENT_SECRET',
  'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID',
  'BURROW_CAL_WORK_REFRESH_TOKEN',
  'BURROW_CAL_WALL_REFRESH_TOKEN',
] as const;

let tmp: string;
const savedEnv = new Map<string, string | undefined>();
const openDbs: ReturnType<typeof openDb>[] = [];

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-standalone-cal-'));
});

beforeEach(() => {
  for (const k of ENV_VARS) {
    savedEnv.set(k, process.env[k]);
    delete process.env[k];
  }
  process.env.BURROW_DEMO_MODE = 'on';
});

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  for (const [k, v] of savedEnv.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function freshApp(label: string) {
  const app = createApp(join(tmp, `${rid(label)}.sqlite`));
  openDbs.push(app.db);
  seed(app.db);
  return app;
}

function wallPinSession(app: ReturnType<typeof createApp>, name: string, parent = false): string {
  const token = crypto.randomUUID() + crypto.randomUUID();
  app.db
    .query('INSERT INTO tasks_wall_sessions (token_hash, user_id, by_person, parent, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(token), userId(name), userId(name), parent ? 1 : 0, Date.now() + 60_000);
  return token;
}

describe('Standalone Calendar Durability, Wall Add Button & Local Edit/Delete (ISC-51, F01, F03)', () => {
  test('GET /api/panel in demo-on and BURROW_DEMO_MODE=off (with no Google env vars) includes blocks.calendar.adds with allowed: true', async () => {
    const app = freshApp('panel-adds');

    process.env.BURROW_DEMO_MODE = 'on';
    const demoOnRes = await app.fetch(new Request('http://burrow.local/api/panel'), '127.0.0.1');
    expect(demoOnRes.status).toBe(200);
    const demoOnBody = (await demoOnRes.json()) as {
      blocks: { calendar: { adds?: { allowed: boolean; left_this_hour: number }; voice_add?: unknown } };
    };
    expect(demoOnBody.blocks.calendar.adds).toBeDefined();
    expect(demoOnBody.blocks.calendar.adds?.allowed).toBe(true);
    expect('voice_add' in demoOnBody.blocks.calendar).toBe(true);

    process.env.BURROW_DEMO_MODE = 'off';
    const demoOffRes = await app.fetch(new Request('http://burrow.local/api/panel'), '127.0.0.1');
    expect(demoOffRes.status).toBe(200);
    const demoOffBody = (await demoOffRes.json()) as {
      blocks: { calendar: { adds?: { allowed: boolean; left_this_hour: number }; voice_add?: unknown } };
    };
    expect(demoOffBody.blocks.calendar.adds).toBeDefined();
    expect(demoOffBody.blocks.calendar.adds?.allowed).toBe(true);
    expect('voice_add' in demoOffBody.blocks.calendar).toBe(true);
  });

  test('an event kept in The Burrow survives a restart, and a Google copy left behind does not', async () => {
    process.env.BURROW_DEMO_MODE = 'off';
    const app = freshApp('restart');
    startCalendar(app.db);
    const panel = await app.fetch(new Request('http://burrow.local/api/panel'), '127.0.0.1');
    const day = ((await panel.json()) as { blocks: { calendar: { date: string } } }).blocks.calendar.date;
    const res = await app.fetch(new Request('http://burrow.local/api/panel/m/calendar/wall/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-burrow-wall-session': wallPinSession(app, 'Nora', false) },
      body: JSON.stringify({ key: 'standalone-restart-0001', title: 'Library Day', day, all_day: true }),
    }), '127.0.0.1');
    expect(((await res.json()) as { state: string }).state).toBe('saved');
    app.db.query(
      `INSERT INTO calendar_events (id, feed_id, title, all_day, start_date, end_date, updated_at)
       VALUES ('family:from-google', 'family', 'Old copy', 1, ?, ?, '2026-12-01T00:00:00.000Z')`,
    ).run(day, '2099-01-01');

    startCalendar(app.db);
    startCalendar(app.db);
    expect(app.db.query<{ title: string }, []>('SELECT title FROM calendar_events').all()).toEqual([{ title: 'Library Day' }]);
  });

  test('creating a standalone event via POST /api/panel/m/calendar/wall/events, exporting via collectExport(db), and restoring into a fresh DB via calendar.restore preserves full title, dates/times, and added_by in calendar_events', async () => {
    process.env.BURROW_DEMO_MODE = 'off';
    const app = freshApp('export-restore-src');
    const panelRes = await app.fetch(new Request('http://burrow.local/api/panel'), '127.0.0.1');
    const todayDate = ((await panelRes.json()) as { blocks: { calendar: { date: string } } }).blocks.calendar.date;

    const noraSession = wallPinSession(app, 'Nora', false);
    const addTimedRes = await app.fetch(
      new Request('http://burrow.local/api/panel/m/calendar/wall/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-burrow-wall-session': noraSession,
        },
        body: JSON.stringify({
          key: 'standalone-export-timed-0001',
          title: 'Backyard Telescope Party',
          day: todayDate,
          all_day: false,
          start: '18:00',
          end: '19:30',
        }),
      }),
      '127.0.0.1',
    );
    expect(addTimedRes.status).toBe(200);
    const timedCreated = (await addTimedRes.json()) as {
      state: string;
      id: string;
      event?: { title: string; added_by?: { name: string } };
    };
    expect(timedCreated.state).toBe('saved');
    expect(timedCreated.event?.title).toBe('Backyard Telescope Party');
    expect(timedCreated.event?.added_by).toEqual({ name: 'Nora' });

    const addAllDayRes = await app.fetch(
      new Request('http://burrow.local/api/panel/m/calendar/wall/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-burrow-wall-session': noraSession,
        },
        body: JSON.stringify({
          key: 'standalone-export-allday-0002',
          title: 'Campout Weekend',
          day: todayDate,
          all_day: true,
          days: 2,
        }),
      }),
      '127.0.0.1',
    );
    expect(addAllDayRes.status).toBe(200);
    const allDayCreated = (await addAllDayRes.json()) as { state: string; id: string };
    expect(allDayCreated.state).toBe('saved');

    const srcEvents = app.db
      .query<EventRow, []>('SELECT * FROM calendar_events ORDER BY id')
      .all();
    expect(srcEvents).toHaveLength(2);
    for (const row of srcEvents) {
      expect(row.updated_at.endsWith('+00:00')).toBe(true);
    }

    const exportedFiles = collectExport(app.db);
    const calFiles = exportedFiles.filter((f) => f.path.startsWith('calendar/'));
    expect(calFiles.map((f) => f.path)).toEqual(['calendar/wall-events.json']);

    const targetDb = openDb(join(tmp, `${rid('restored')}.sqlite`), allMigrations());
    openDbs.push(targetDb);
    seedUsers(targetDb);
    calendar.restore!(targetDb, calFiles, peopleInDb(targetDb), new TextNormalization());

    const restoredEvents = targetDb
      .query<EventRow, []>('SELECT * FROM calendar_events ORDER BY id')
      .all();
    expect(restoredEvents).toEqual(srcEvents);

    const restoredWallRows = targetDb
      .query<{ google_id: string; name: string; state: string }, []>(
        'SELECT w.google_id, u.name, w.state FROM calendar_wall_events w JOIN users u ON u.id = w.added_by ORDER BY w.google_id',
      )
      .all();
    expect(restoredWallRows).toHaveLength(2);
    expect(restoredWallRows.every((r) => r.name === 'Nora' && r.state === 'saved')).toBe(true);
  });

  test('running replaceWindow with an empty Google list and missing lookup preserves the standalone event in calendar_events', async () => {
    process.env.BURROW_DEMO_MODE = 'off';
    const app = freshApp('preserve-sync');
    const panelRes = await app.fetch(new Request('http://burrow.local/api/panel'), '127.0.0.1');
    const todayDate = ((await panelRes.json()) as { blocks: { calendar: { date: string } } }).blocks.calendar.date;

    const session = wallPinSession(app, 'Nora', false);
    const createRes = await app.fetch(
      new Request('http://burrow.local/api/panel/m/calendar/wall/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-burrow-wall-session': session,
        },
        body: JSON.stringify({
          key: 'standalone-sync-keep-0001',
          title: 'Local Family Board Game Night',
          day: todayDate,
          all_day: false,
          start: '17:00',
          end: '18:30',
        }),
      }),
      '127.0.0.1',
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { state: string; id: string };
    const rawId = created.id.slice('family:'.length);

    // Age the write so it is older than sync startedAt and must rely on decide() / replaceWindow() preservation.
    const now = Date.now();
    app.db.query('UPDATE calendar_wall_writes SET started_at = ?, answered_at = ?').run(now - 60_000, now - 60_000);

    // Case 1: replaceWindow with keep and missing lookup
    const window = syncWindow(now);
    const replacedWithKeep = replaceWindow(app.db, 'family', [], now, {
      listed: [],
      startedAt: now,
      window,
      fetched: new Map([[rawId, { kind: 'missing' }]]),
    });
    expect(replacedWithKeep).toBe(true);
    expect(
      app.db.query<{ title: string }, [string]>('SELECT title FROM calendar_events WHERE id = ?').get(created.id)?.title,
    ).toBe('Local Family Board Game Night');

    // Case 2: replaceWindow without keep
    const replacedWithoutKeep = replaceWindow(app.db, 'family', [], now);
    expect(replacedWithoutKeep).toBe(true);
    expect(
      app.db.query<{ title: string }, [string]>('SELECT title FROM calendar_events WHERE id = ?').get(created.id)?.title,
    ).toBe('Local Family Board Game Night');
  });

  test('editing (PATCH) and removing (DELETE) a standalone event with the adder or parent PIN succeeds locally', async () => {
    process.env.BURROW_DEMO_MODE = 'off';
    const app = freshApp('edit-delete');
    const panelRes = await app.fetch(new Request('http://burrow.local/api/panel'), '127.0.0.1');
    const todayDate = ((await panelRes.json()) as { blocks: { calendar: { date: string } } }).blocks.calendar.date;

    const noraSession = wallPinSession(app, 'Nora', false);
    const leoSession = wallPinSession(app, 'Leo', false);
    const alexParentSession = wallPinSession(app, 'Alex', true);

    const createRes = await app.fetch(
      new Request('http://burrow.local/api/panel/m/calendar/wall/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-burrow-wall-session': noraSession,
        },
        body: JSON.stringify({
          key: 'standalone-edit-delete-0001',
          title: 'Pancake Breakfast',
          day: todayDate,
          all_day: false,
          start: '08:30',
          end: '09:30',
        }),
      }),
      '127.0.0.1',
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { state: string; id: string };
    expect(created.state).toBe('saved');
    const encodedId = encodeURIComponent(created.id);

    // Another child cannot edit it
    const forbiddenRes = await app.fetch(
      new Request(`http://burrow.local/api/panel/m/calendar/wall/events/${encodedId}`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-burrow-wall-session': leoSession,
        },
        body: JSON.stringify({
          title: 'Waffle Breakfast',
          day: todayDate,
          all_day: false,
          start: '09:00',
          end: '10:00',
        }),
      }),
      '127.0.0.1',
    );
    expect(forbiddenRes.status).toBe(403);

    // Adder can edit it locally
    const patchByAdderRes = await app.fetch(
      new Request(`http://burrow.local/api/panel/m/calendar/wall/events/${encodedId}`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          'x-burrow-wall-session': noraSession,
        },
        body: JSON.stringify({
          title: 'Waffle Brunch',
          day: todayDate,
          all_day: false,
          start: '10:00',
          end: '11:30',
        }),
      }),
      '127.0.0.1',
    );
    expect(patchByAdderRes.status).toBe(200);
    const patchedByAdder = (await patchByAdderRes.json()) as {
      state: string;
      event?: { title: string; added_by?: { name: string } };
    };
    expect(patchedByAdder.state).toBe('changed');
    expect(patchedByAdder.event?.title).toBe('Waffle Brunch');
    expect(patchedByAdder.event?.added_by).toEqual({ name: 'Nora' });

    const rowAfterPatch = app.db
      .query<EventRow, [string]>('SELECT * FROM calendar_events WHERE id = ?')
      .get(created.id);
    expect(rowAfterPatch?.title).toBe('Waffle Brunch');
    expect(rowAfterPatch?.updated_at.endsWith('+00:00')).toBe(true);

    // Parent can remove it locally
    const deleteByParentRes = await app.fetch(
      new Request(`http://burrow.local/api/panel/m/calendar/wall/events/${encodedId}`, {
        method: 'DELETE',
        headers: {
          'x-burrow-wall-session': alexParentSession,
        },
      }),
      '127.0.0.1',
    );
    expect(deleteByParentRes.status).toBe(200);
    const deleted = (await deleteByParentRes.json()) as { state: string };
    expect(deleted.state).toBe('removed');

    expect(app.db.query('SELECT * FROM calendar_events WHERE id = ?').get(created.id)).toBeNull();
    expect(
      app.db
        .query<{ state: string }, [string]>('SELECT state FROM calendar_wall_events WHERE google_id = ?')
        .get(created.id.slice('family:'.length))?.state,
    ).toBe('removed');
  });
});
