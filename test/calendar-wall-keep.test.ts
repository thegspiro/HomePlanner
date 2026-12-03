/**
 * The sync's reconcile rule for the wall's own events (run ISA
 * wall-kit ISC-62, ISC-146; plan v3 section 11): a write
 * answered after the sync began reading wins; otherwise Google decides; the
 * sync never makes a row `saved`; every other event is as it was.
 */

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import type { GoogleEvent } from '../server/modules/calendar/google.ts';
import { replaceWindow, syncWindow, tick, toRow, type EventRow } from '../server/modules/calendar/sync.ts';
import { wallIdFor } from '../server/modules/calendar/write/ids.ts';
import { keepWindow, missingTracked, type Fetched } from '../server/modules/calendar/write/keep.ts';
import { settleDue } from '../server/modules/calendar/write/settle.ts';
import { userId } from '../server/seed.ts';
import { EVENTS, cleanupWall, configureWall, picnic, removeWallDir, wallHouse } from './fixtures/calendar-wall.ts';

afterEach(cleanupWall);
afterAll(removeWallDir);

const ID = wallIdFor('sheet-key-00000001');
const T = Date.parse('2026-11-25T15:00:00Z');
const event = (id: string, updated: number, extra: Partial<GoogleEvent> = {}): GoogleEvent => ({
  id, summary: 'Pancake picnic', status: 'confirmed', updated: new Date(updated).toISOString(),
  start: { dateTime: new Date(T).toISOString() }, end: { dateTime: new Date(T + 3_600_000).toISOString() }, ...extra,
});
const listed = (...events: GoogleEvent[]) => events.map((e) => ({ event: e, row: toRow('family', e) }));

function house(state: 'saved' | 'pending' | 'removed' | null = 'saved') {
  const h = wallHouse();
  if (state) h.app.db.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', ?)").run(ID, userId('Nora'), state);
  return h;
}
const write = (h: ReturnType<typeof house>, op: string, outcome: string, answeredAt: number | null) =>
  h.app.db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, answered_at, outcome) VALUES (?, ?, 'wall', ?, ?, ?)")
    .run(ID, op, (answeredAt ?? T) - 1, answeredAt, outcome);
const mirror = (h: ReturnType<typeof house>, updated = T) => {
  const row = toRow('family', event(ID, updated, { summary: 'Pancake picnic (local)' }))!;
  h.app.db.query(`INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
    VALUES (?, 'family', ?, NULL, 0, ?, ?, NULL, NULL, ?)`).run(row.id, row.title, row.start_at, row.end_at, row.updated_at);
};
const titles = (h: ReturnType<typeof house>) => h.app.db.query<{ title: string }, []>('SELECT title FROM calendar_events ORDER BY title').all().map((r) => r.title);
const stateOf = (h: ReturnType<typeof house>) => h.app.db.query<{ state: string }, [string]>('SELECT state FROM calendar_wall_events WHERE google_id = ?').get(ID)?.state;
const sync = (h: ReturnType<typeof house>, items: GoogleEvent[], startedAt: number, fetched: [string, Fetched][] = []) => {
  const all = listed(...items);
  const rows = all.map((x) => x.row).filter((r): r is EventRow => r !== null);
  return replaceWindow(h.app.db, 'family', rows, T, { listed: all, startedAt, window: syncWindow(T), fetched: new Map(fetched) });
};
const phone = event('phoneevent0001', T, { summary: 'Library day' });

describe('a write answered after the sync began reading wins', () => {
  test('an add saved during the sync, missing from its list, keeps its row', () => {
    const h = house();
    mirror(h);
    write(h, 'add', 'done', T + 5);
    sync(h, [phone], T);
    expect(titles(h)).toEqual(['Library day', 'Pancake picnic (local)']);
  });

  test('a remove answered after S stays removed though the stale list still holds the event', () => {
    const h = house('removed');
    write(h, 'remove', 'done', T + 5);
    sync(h, [event(ID, T - 1000), phone], T);
    expect(titles(h)).toEqual(['Library day']);
  });

  test('a change answered after S keeps the new version over the older listed copy', () => {
    const h = house();
    mirror(h, T + 5);
    write(h, 'change', 'done', T + 5);
    sync(h, [event(ID, T - 1000)], T);
    expect(titles(h)).toEqual(['Pancake picnic (local)']);
  });

  test('an add still in flight, or not sure, keeps whatever row there is now', () => {
    const h = house('pending');
    write(h, 'add', 'in_flight', null);
    sync(h, [phone], T);
    expect(titles(h)).toEqual(['Library day']);
    expect(stateOf(h)).toBe('pending');
  });
});

describe('otherwise Google decides', () => {
  test('a newer cancellation wins and the wall\'s row becomes removed, audited', () => {
    const h = house();
    mirror(h);
    write(h, 'add', 'done', T - 10);
    sync(h, [event(ID, T + 100, { status: 'cancelled' })], T);
    expect(titles(h)).toEqual([]);
    expect(stateOf(h)).toBe('removed');
    expect(h.audits()).toEqual([{ action: 'calendar.wall.gone', target: ID, meta: '{"via":"clock","outcome":"removed"}' }]);
  });

  test('an older cancellation loses to a newer local write', () => {
    const h = house();
    mirror(h, T + 5);
    write(h, 'change', 'done', T + 5);
    sync(h, [event(ID, T - 100, { status: 'cancelled' })], T);
    expect(titles(h)).toEqual(['Pancake picnic (local)']);
    expect(stateOf(h)).toBe('saved');
  });

  test('duplicates across pages keep the newest updated, compared as time, not text', () => {
    const h = house();
    const newer = event(ID, T + 2000, { summary: 'Pancake picnic (new)' });
    const older = { ...event(ID, T + 1000, { summary: 'Pancake picnic (old)' }), updated: new Date(T + 1000).toISOString().replace('Z', '+00:00') };
    sync(h, [newer, older], T);
    expect(titles(h)).toEqual(['Pancake picnic (new)']);
  });

  test('absent from the list: a live get gives the row, a 404 none with the state unchanged, a failed get keeps the row', () => {
    const live = house();
    sync(live, [], T, [[ID, { kind: 'live', row: toRow('family', event(ID, T, { summary: 'Pancake picnic (got)' }))! }]]);
    expect(titles(live)).toEqual(['Pancake picnic (got)']);
    cleanupWall();
    const missing = house();
    mirror(missing);
    sync(missing, [], T, [[ID, { kind: 'missing' }]]);
    expect([titles(missing), stateOf(missing)]).toEqual([[], 'saved']);
    cleanupWall();
    const failed = house();
    mirror(failed);
    sync(failed, [], T, [[ID, { kind: 'failed' }]]);
    expect(titles(failed)).toEqual(['Pancake picnic (local)']);
    cleanupWall();
    const gone = house();
    mirror(gone);
    sync(gone, [], T, [[ID, { kind: 'gone' }]]);
    expect([titles(gone), stateOf(gone)]).toEqual([[], 'removed']);
  });

  test('the sync never makes a row saved, and a paused feed writes nothing', () => {
    const h = house('pending');
    sync(h, [event(ID, T)], T);
    expect(stateOf(h)).toBe('pending');
    h.app.db.query("UPDATE calendar_feeds SET state = 'paused' WHERE id = 'family'").run();
    expect(sync(h, [phone], T)).toBe(false);
    expect(titles(h)).toEqual(['Pancake picnic']);
  });

  test('events the wall does not track are exactly as the list says, duplicates last-wins as before', () => {
    const h = house(null);
    const a = event('phoneevent0002', T + 50, { summary: 'Choir (newer)' });
    const b = event('phoneevent0002', T + 10, { summary: 'Choir (later page)' });
    sync(h, [phone, a, b], T);
    expect(titles(h)).toEqual(['Choir (later page)', 'Library day']);
  });
});

describe('through a real sync and the wall\'s own add', () => {
  test('an add racing a sync stays on the wall, whichever finishes first', async () => {
    const h = wallHouse({ allow: true });
    configureWall();
    let added = false;
    h.google.answer = (call) => {
      // The family list is being read when the wall's add lands.
      if (!added && call.url.startsWith(`${EVENTS}?singleEvents`) && call.auth === 'Bearer at:family-refresh') {
        added = true;
        return Response.json({ items: [] });
      }
      return undefined;
    };
    const syncing = tick(h.app.db, Date.now());
    const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    await syncing;
    expect(body.state).toBe('saved');
    expect(titles(h)).toEqual(['Pancake picnic']);
  });

  test('a saved event missing from a later list is kept through the family key\'s get, which never sees the mark', async () => {
    const h = wallHouse({ allow: true });
    configureWall();
    await h.add(picnic(), { session: h.pin('Nora') });
    h.app.db.query('UPDATE calendar_wall_writes SET answered_at = answered_at - 10000000').run();
    h.google.answer = (call) => (call.url.startsWith(`${EVENTS}?singleEvents`) ? Response.json({ items: [] }) : undefined);
    await tick(h.app.db, Date.now());
    const gets = h.google.calls.filter((c) => c.method === 'GET' && c.url.startsWith(`${EVENTS}/`));
    expect(gets.map((c) => c.auth)).toEqual(['Bearer at:family-refresh']);
    expect(titles(h)).toEqual(['Pancake picnic']);
    expect(JSON.stringify(h.google.seenBy([...h.google.events.values()][0]!, 'Bearer at:family-refresh'))).not.toContain('burrow.invalid');
  });
});

describe('the independent review of H1 (calendar-h1-review.md)', () => {
  const now = Date.now();
  const insertMirror = (h: ReturnType<typeof wallHouse>, id: string, at: number, title: string) =>
    h.app.db.query(`INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
      VALUES (?, 'family', ?, NULL, 0, ?, ?, NULL, NULL, ?)`).run(`family:${id}`, title, at, at + 3_600_000, new Date(now - 86_400_000).toISOString());
  const saved = (h: ReturnType<typeof wallHouse>, id: string) =>
    h.app.db.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', 'saved')").run(id, userId('Nora'));
  const familyGets = (h: ReturnType<typeof wallHouse>) =>
    h.google.calls.filter((c) => c.auth === 'Bearer at:family-refresh' && c.url.startsWith(`${EVENTS}/`)).map((c) => c.url.slice(EVENTS.length + 1));

  test('review 1: old wall events leave the mirror and take no look-ups; a moved one is read again', async () => {
    const h = wallHouse();
    configureWall();
    const old = Array.from({ length: 12 }, (_, n) => `b0${String(n).padStart(32, '0')}`);
    for (const id of old) {
      saved(h, id);
      insertMirror(h, id, now - 60 * 86_400_000, 'Old picnic');
    }
    const dentist = `b0${'f'.repeat(32)}`;
    saved(h, dentist);
    insertMirror(h, dentist, now + 3 * 86_400_000, 'Dentist');
    // On a phone, Dentist moved far past the mirror's sixty days.
    const later = new Date(now + 300 * 86_400_000).toISOString();
    h.google.events.set(dentist, { id: dentist, summary: 'Dentist', status: 'confirmed', updated: new Date().toISOString(), start: { dateTime: later }, end: { dateTime: later } });
    h.google.answer = (call) => (call.url.startsWith(`${EVENTS}?singleEvents`) ? Response.json({ items: [] }) : undefined);
    await tick(h.app.db, now);
    expect(familyGets(h)).toEqual([dentist]);
    expect(titles(h)).toEqual([]);
  });

  test('review 5: a wall event made repeating on a phone is drawn once, from the list\'s instance', async () => {
    const h = wallHouse();
    configureWall();
    saved(h, ID);
    insertMirror(h, ID, now + 86_400_000, 'Pancake picnic');
    const start = new Date(now + 86_400_000).toISOString();
    const end = new Date(now + 86_400_000 + 3_600_000).toISOString();
    h.google.events.set(ID, { id: ID, summary: 'Pancake picnic', status: 'confirmed', recurrence: ['RRULE:FREQ=WEEKLY'], start: { dateTime: start }, end: { dateTime: end } });
    const instance = { id: `${ID}_20261123T150000Z`, recurringEventId: ID, summary: 'Pancake picnic', status: 'confirmed', start: { dateTime: start }, end: { dateTime: end } };
    h.google.answer = (call) => (call.url.startsWith(`${EVENTS}?singleEvents`) ? Response.json({ items: [instance] }) : undefined);
    await tick(h.app.db, now);
    expect(familyGets(h)).toEqual([ID]);
    expect(h.app.db.query('SELECT id FROM calendar_events').all()).toEqual([{ id: `family:${instance.id}` }]);
  });

  test('an interrupted in-flight edit or removal expires cleanly and is settled by settleDue without freezing reconciliation forever', async () => {
    const h = house('saved');
    mirror(h);
    // Interrupted edit started 10 minutes before T, never answered (crash/restart).
    h.app.db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, answered_at, outcome) VALUES (?, 'change', 'wall', ?, NULL, 'in_flight')")
      .run(ID, T - 10 * 60_000);
    // Google moved on (newer title / cancelled); expired in-flight edit must NOT freeze reconciliation.
    sync(h, [event(ID, T, { summary: 'Google updated title' })], T);
    expect(titles(h)).toEqual(['Google updated title']);

    // Also test settleDue settling an interrupted in-flight removal when Google no longer has the event.
    const h2 = wallHouse({ allow: true });
    configureWall();
    const res = await h2.add(picnic(), { session: h2.pin('Nora') });
    const addedId = (await res.json()).id.slice('family:'.length);
    // Simulate interrupted removal (Google deleted it, process crashed before finishEdit).
    h2.google.events.delete(addedId);
    h2.app.db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, answered_at, outcome) VALUES (?, 'remove', 'wall', ?, NULL, 'in_flight')")
      .run(addedId, Date.now() - 5_000);
    await settleDue(h2.app.db, Date.now());
    expect(h2.app.db.query<{ state: string }, [string]>('SELECT state FROM calendar_wall_events WHERE google_id = ?').get(addedId)?.state).toBe('removed');
    expect(h2.app.db.query('SELECT * FROM calendar_events WHERE id = ?').get(`family:${addedId}`)).toBeNull();
    expect(h2.app.db.query<{ outcome: string; answered_at: number | null }, [string]>(
      "SELECT outcome, answered_at FROM calendar_wall_writes WHERE google_id = ? AND op = 'remove'",
    ).get(addedId)).toMatchObject({ outcome: 'done' });
  });
});
