/**
 * Changing and removing an event the wall added, release H2: the server (run
 * ISA wall-kit F7: ISC-64, ISC-65, ISC-146, and the wall
 * half of ISC-68 and ISC-141; calendar write plan v3 section 10). Every
 * request goes to a fake Google; the titles are made up.
 */

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { createUser } from '../server/auth.ts';
import { instantOf } from '../server/modules/calendar/time.ts';
import { wallIdFor } from '../server/modules/calendar/write/ids.ts';
import { setCalendarFetch } from '../server/modules/calendar/google.ts';
import { userId } from '../server/seed.ts';
import { EVENTS, STUDIO_IP, cleanupWall, configureWall, keyOf, picnic, removeWallDir, wallHouse } from './fixtures/calendar-wall.ts';
import { syncFeed } from '../server/modules/calendar/sync.ts';

afterEach(cleanupWall);
afterAll(removeWallDir);

const ID = wallIdFor(keyOf(1));
const PAYLOAD = `family:${ID}`;
const path = (payload = PAYLOAD) => `/wall/events/${encodeURIComponent(payload)}`;
const change = { title: 'Pancake brunch', day: picnic().day, all_day: false, start: '10:00', end: '11:30' };

/** A house where Nora has added the picnic at the wall. */
async function added() {
  const h = wallHouse({ allow: true });
  configureWall();
  expect((await (await h.add(picnic(), { session: h.pin('Nora') })).json()).state).toBe('saved');
  return h;
}
const writes = (h: ReturnType<typeof wallHouse>) => h.google.calls.filter((c) => c.method === 'PATCH' || c.method === 'DELETE');
const state = (h: ReturnType<typeof wallHouse>) => h.app.db.query<{ state: string }, [string]>('SELECT state FROM calendar_wall_events WHERE google_id = ?').get(ID)?.state;
const mirror = (h: ReturnType<typeof wallHouse>) => h.app.db.query<{ title: string }, []>("SELECT title FROM calendar_events WHERE feed_id = 'family'").all().map((r) => r.title);

describe('the wall changes and removes only what it added (ISC-65)', () => {
  test('a change and a removal aimed at an event it did not add are both refused before Google is asked', async () => {
    const h = await added();
    h.app.db.query(`INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
      VALUES ('family:phoneevent123', 'family', 'Library day', NULL, 0, ?, ?, NULL, NULL, ?)`).run(Date.now(), Date.now() + 1, new Date().toISOString());
    const before = h.google.calls.length;
    const session = h.pin('Alex', true);
    const aims = ['family:phoneevent123', `family:${wallIdFor('never-added-key-1')}`, `work:${ID}`, ID];
    for (const aim of aims) {
      expect((await h.wall('PATCH', path(aim), { session, body: change })).status, aim).toBe(403);
      expect((await h.wall('DELETE', path(aim), { session })).status, aim).toBe(403);
    }
    expect(h.google.calls.length).toBe(before);
    expect(mirror(h)).toContain('Library day');
  });

  test('an event without the wall\'s mark on Google is refused, with no change sent', async () => {
    const h = await added();
    h.google.events.set(ID, { ...h.google.events.get(ID)!, source: undefined });
    const body = await (await h.wall('DELETE', path(), { session: h.pin('Nora') })).json();
    expect(body.state).toBe('not_removed');
    expect(writes(h)).toEqual([]);
    expect(state(h)).toBe('saved');
  });
});

describe('behind the adder\'s PIN or a parent\'s (ISC-64)', () => {
  test('another girl is refused; the adder and a parent may change it, with If-Match and only summary, start and end', async () => {
    const h = await added();
    expect((await h.wall('PATCH', path(), { session: h.pin('Leo'), body: change })).status).toBe(403);
    expect(writes(h)).toEqual([]);
    const body = await (await h.wall('PATCH', path(), { session: h.pin('Nora'), body: change })).json();
    expect(body).toMatchObject({ state: 'changed', event: { title: 'Pancake brunch', added_by: { name: 'Nora' } } });
    const patch = writes(h)[0]!;
    expect(patch.bodyKeys).toEqual(['end', 'start', 'summary']);
    expect(mirror(h)).toEqual(['Pancake brunch']);
    const parent = await (await h.wall('PATCH', path(), { session: h.pin('Sam', true), body: { ...change, title: 'Pancake lunch' } })).json();
    expect(parent.state).toBe('changed');
    expect(h.audits().filter((a) => a.action === 'calendar.wall.change').map((a) => a.meta)).toEqual([
      '{"via":"wall","outcome":"changed"}', '{"via":"wall","outcome":"changed"}',
    ]);
  });

  test('both writes carry the version the wall read: a phone edit in between is "it changed on a phone"', async () => {
    const h = await added();
    const ifMatch: string[] = [];
    let edits = 0;
    const fake = h.google.fetch;
    setCalendarFetch(async (input, init) => {
      const method = init?.method ?? 'GET';
      if (method === 'PATCH' || method === 'DELETE') ifMatch.push(new Headers(init?.headers).get('if-match') ?? '');
      const answer = await fake(input, init);
      // Someone edits it on a phone right after each of the wall's reads.
      if (method === 'GET' && String(input) === `${EVENTS}/${ID}`) {
        edits += 1;
        h.google.events.set(ID, { ...h.google.events.get(ID)!, etag: `"phone-${edits}"` });
      }
      return answer;
    });
    for (const [method, body] of [['PATCH', change], ['DELETE', undefined]] as const) {
      const answer = await (await h.wall(method, path(), { session: h.pin('Nora'), body })).json();
      expect(answer.words).toBe('It changed on a phone. Look again.');
    }
    expect(ifMatch).toEqual(['"1"', '"phone-1"']);
    expect(state(h)).toBe('saved');
  });
});

describe('removing (ISC-146, the wall half of ISC-68 and ISC-141)', () => {
  test('a removal sends DELETE with If-Match; the row becomes a tombstone, the mirror forgets it, a replay says already removed', async () => {
    const h = await added();
    const body = await (await h.wall('DELETE', path(), { session: h.pin('Nora') })).json();
    expect(body).toMatchObject({ state: 'removed', words: 'Removed from the family calendar.' });
    expect(writes(h).map((c) => c.method)).toEqual(['DELETE']);
    expect([state(h), mirror(h)]).toEqual(['removed', []]);
    const again = await (await h.wall('DELETE', path(), { session: h.pin('Nora') })).json();
    expect(again).toMatchObject({ state: 'removed', words: 'Already removed.' });
    expect(writes(h)).toHaveLength(1);
    expect(h.audits().filter((a) => a.action === 'calendar.wall.remove').map((a) => a.meta)).toEqual(['{"via":"wall","outcome":"removed"}']);
  });

  test('a removal of an event already gone from Google counts as removed; a change of one says it is gone', async () => {
    for (const method of ['DELETE', 'PATCH'] as const) {
      const h = await added();
      h.google.events.delete(ID);
      const body = await (await h.wall(method, path(), { session: h.pin('Nora'), body: method === 'PATCH' ? change : undefined })).json();
      expect(body.state).toBe(method === 'DELETE' ? 'removed' : 'gone');
      expect(writes(h)).toEqual([]);
      expect([state(h), mirror(h)]).toEqual(['removed', []]);
      cleanupWall();
    }
  });

  test('an event that became repeating or gained guests is refused in words, and nothing is sent', async () => {
    for (const extra of [{ recurrence: ['RRULE:FREQ=WEEKLY'] }, { attendees: [{ email: 'guest@example.test' }] }, { recurringEventId: 'other' }]) {
      for (const method of ['PATCH', 'DELETE'] as const) {
        const h = await added();
        h.google.events.set(ID, { ...h.google.events.get(ID)!, ...extra });
        const res = await h.wall(method, path(), { session: h.pin('Nora'), body: method === 'PATCH' ? change : undefined });
        expect(res.status).toBe(409);
        expect((await res.json()).words).toBe('It became a repeating event or has guests. Change it on a phone.');
        expect(writes(h)).toEqual([]);
        cleanupWall();
      }
    }
  });

  test('a lost removal is removed when the event is gone, and "not sure" when it is still there', async () => {
    const gone = await added();
    gone.google.answer = (call) => (call.method === 'DELETE' ? (gone.google.events.delete(ID), 'lost') : undefined);
    expect((await (await gone.wall('DELETE', path(), { session: gone.pin('Nora') })).json()).state).toBe('removed');
    cleanupWall();
    const there = await added();
    there.google.answer = (call) => (call.method === 'DELETE' ? 'lost' : undefined);
    const res = await there.wall('DELETE', path(), { session: there.pin('Nora') });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ state: 'not_sure', words: 'Not sure it was removed. Look again in a minute.' });
    expect(state(there)).toBe('saved');
  });

  test('a lost change is changed only when a get shows what was asked', async () => {
    const h = await added();
    h.google.answer = (call, body) => {
      if (call.method !== 'PATCH') return undefined;
      // The change lands at Google, which answers times with their offset, but the answer is lost.
      const event = h.google.events.get(ID)!;
      const at = (clock: string) => ({ dateTime: new Date(instantOf(change.day, clock, 'America/Chicago')).toISOString() });
      h.google.events.set(ID, { ...event, summary: (body as { summary: string }).summary, start: at('10:00:00'), end: at('11:30:00'), etag: '"2"' });
      return 'lost';
    };
    expect((await (await h.wall('PATCH', path(), { session: h.pin('Nora'), body: change })).json()).state).toBe('changed');
    h.google.answer = (call) => (call.method === 'PATCH' ? 'lost' : undefined);
    const res = await h.wall('PATCH', path(), { session: h.pin('Nora'), body: { ...change, title: 'Pancake supper' } });
    expect((await res.json()).state).toBe('not_sure');
  });

  test('the switch off, or a paused feed, refuses a change and a removal before anything is sent', async () => {
    const h = await added();
    h.app.db.query('UPDATE calendar_wall_setting SET allow_adds = 0').run();
    const before = h.google.calls.length;
    expect((await (await h.wall('DELETE', path(), { session: h.pin('Nora') })).json()).state).toBe('not_removed');
    h.app.db.query('UPDATE calendar_wall_setting SET allow_adds = 1').run();
    h.app.db.query("UPDATE calendar_feeds SET state = 'paused' WHERE id = 'family'").run();
    expect((await (await h.wall('PATCH', path(), { session: h.pin('Nora'), body: change })).json()).state).toBe('not_changed');
    expect(h.google.calls.length).toBe(before);
  });
});

describe('the Add page\'s two reads, fenced like the writes', () => {
  test('who may add: the family and never a guest; what the wall added: only its own events', async () => {
    const h = await added();
    createUser(h.app.db, { name: 'Visiting Guest', username: 'visiting.guest', role: 'guest', auth_kind: 'password', glyph: 'G' });
    const people = (await (await h.wall('GET', '/wall/people')).json()).people as { id: string; name: string; parent: boolean }[];
    expect(people.map((p) => p.name)).not.toContain('Visiting Guest');
    expect(people.find((p) => p.id === userId('Sam'))?.parent).toBe(true);
    expect(people.find((p) => p.id === userId('Nora'))?.parent).toBe(false);
    h.app.db.query(`INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
      VALUES ('family:phoneevent123', 'family', 'Library day', 'Oak Valley', 0, ?, ?, NULL, NULL, ?)`).run(Date.now() + 3_600_000, Date.now() + 7_200_000, new Date().toISOString());
    const events = (await (await h.wall('GET', '/wall/events')).json()).events as { id: string; title: string }[];
    expect(events.map((e) => e.id)).toEqual([PAYLOAD]);
    expect(JSON.stringify(events)).not.toContain('Oak Valley');
    for (const read of ['/wall/people', '/wall/events']) expect((await h.wall('GET', read, { ip: STUDIO_IP })).status).toBe(404);
  });
});

describe('concurrency and tombstone guards (polish)', () => {
  test('markGone writes a completed removal tombstone so an in-flight family sync cannot resurrect the deleted event', async () => {
    const h = await added();
    // Age the add write so sync's startedAt is strictly newer than the initial add.
    h.app.db.query('UPDATE calendar_wall_writes SET started_at = started_at - 5000, answered_at = answered_at - 5000').run();
    // Simulate an in-flight sync that listed the event before Google deleted it,
    // and while the list was in flight, the wall discovered it was gone via markGone.
    const origFetch = h.google.fetch;
    let listedBeforeDelete = false;
    setCalendarFetch(async (input, init) => {
      const url = String(input);
      if (url.startsWith(`${EVENTS}?singleEvents`)) {
        const res = await origFetch(input, init);
        listedBeforeDelete = true;
        // Now delete on Google and run wall DELETE which triggers openEdit -> markGone.
        h.google.events.delete(ID);
        const goneRes = await h.wall('DELETE', path(), { session: h.pin('Nora') });
        expect((await goneRes.json()).state).toBe('removed');
        return res;
      }
      return origFetch(input, init);
    });
    const outcome = await syncFeed(h.app.db, 'family', Date.now());
    expect(listedBeforeDelete).toBe(true);
    expect(outcome.result).toBe('synced');
    expect(state(h)).toBe('removed');
    expect(mirror(h)).toEqual([]);
    expect(
      h.app.db.query<{ op: string; outcome: string }, [string]>("SELECT op, outcome FROM calendar_wall_writes WHERE google_id = ? AND op = 'remove'").all(ID),
    ).toEqual([{ op: 'remove', outcome: 'done' }]);
  });

  test('a late PATCH response or readback does not resurrect a removed event or overwrite a newer edit in the mirror', async () => {
    // Case 1: removal commits while PATCH is in flight.
    const h1 = await added();
    const orig1 = h1.google.fetch;
    setCalendarFetch(async (input, init) => {
      const method = init?.method ?? 'GET';
      const res = await orig1(input, init);
      if (method === 'PATCH') {
        // Before PATCH response updates the mirror, a removal commits in the DB/Google.
        h1.app.db.query("UPDATE calendar_wall_events SET state = 'removed' WHERE google_id = ?").run(ID);
        h1.app.db.query('DELETE FROM calendar_events WHERE id = ?').run(PAYLOAD);
        h1.app.db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, answered_at, outcome) VALUES (?, 'remove', 'wall', ?, ?, 'done')")
          .run(ID, Date.now(), Date.now());
      }
      return res;
    });
    const res1 = await h1.wall('PATCH', path(), { session: h1.pin('Nora'), body: change });
    expect(res1.status).toBe(409);
    expect((await res1.json()).state).toBe('gone');
    expect(state(h1)).toBe('removed');
    expect(mirror(h1)).toEqual([]);
    cleanupWall();

    // Case 2: a newer edit commits while an earlier PATCH readback is in flight.
    const h2 = await added();
    const orig2 = h2.google.fetch;
    let firstPatch = true;
    setCalendarFetch(async (input, init) => {
      const method = init?.method ?? 'GET';
      if (method === 'PATCH' && firstPatch) {
        firstPatch = false;
        // Let PATCH land on Google (stored as instant in Chicago timezone like real Google),
        // then simulate a lost answer so changeEvent performs readback while a newer edit commits.
        await orig2(input, init);
        const ev = h2.google.events.get(ID)!;
        const at = (clock: string) => ({ dateTime: new Date(instantOf(change.day, clock, 'America/Chicago')).toISOString() });
        h2.google.events.set(ID, { ...ev, start: at('10:00:00'), end: at('11:30:00') });
        h2.app.db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, answered_at, outcome) VALUES (?, 'change', 'wall', ?, ?, 'done')")
          .run(ID, Date.now(), Date.now());
        h2.app.db.query('UPDATE calendar_events SET title = ? WHERE id = ?').run('Newer phone-wall edit', PAYLOAD);
        return Promise.reject(new TypeError('the network went away'));
      }
      return orig2(input, init);
    });
    const res2 = await h2.wall('PATCH', path(), { session: h2.pin('Nora'), body: change });
    expect((await res2.json()).state).toBe('not_changed');
    expect(mirror(h2)).toEqual(['Newer phone-wall edit']);
  });
});
