/**
 * Adding an event at the wall, release H1: the server (run ISA
 * wall-kit F7: ISC-62, ISC-68, ISC-69, ISC-117, ISC-126,
 * ISC-141, ISC-144; plan `calendar-write-plan-v3.md` sections 8, 9 and 12).
 * Every request goes to a fake Google; the title is made up.
 */

import { afterAll, afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mintToken } from '../server/auth.ts';
import { collectExport } from '../server/export.ts';
import { wallIdFor } from '../server/modules/calendar/write/ids.ts';
import { settleDue, settleOne } from '../server/modules/calendar/write/settle.ts';
import { writerStatus } from '../server/modules/calendar/write/writer.ts';
import { ADDS_PER_HOUR } from '../server/modules/calendar/write/store.ts';
import { userId } from '../server/seed.ts';
import { EVENTS, PROOF, WALL_ACCOUNT, cleanupWall, configureWall, keyOf, picnic, removeWallDir, wallHouse } from './fixtures/calendar-wall.ts';

afterEach(() => {
  setSystemTime();
  cleanupWall();
});
afterAll(removeWallDir);

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ready = (opts: Parameters<typeof wallHouse>[0] = {}) => {
  const house = wallHouse({ allow: true, ...opts });
  configureWall();
  return house;
};
const rows = (h: ReturnType<typeof wallHouse>) =>
  h.app.db.query<{ google_id: string; added_by: string; via: string; state: string }, []>('SELECT * FROM calendar_wall_events').all();

describe('dormant: no wall key, the switch off', () => {
  test('the add is refused in words and Google is never asked; the panel has no adds field', async () => {
    const h = wallHouse();
    process.env.BURROW_WALL_NETS = '192.0.2.0/24';
    const res = await h.add(picnic(), { session: h.pin('Nora') });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ state: 'not_saved' });
    expect(h.google.calls).toEqual([]);
    const panel = await (await h.app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json();
    expect(Object.keys(panel.blocks.calendar)).not.toContain('adds');
    expect(rows(h)).toEqual([]);
  });

  test('the switch off refuses before any request, with a key set', async () => {
    const h = wallHouse();
    configureWall();
    const res = await h.add(picnic(), { session: h.pin('Nora') });
    expect(res.status).toBe(409);
    expect((await res.json()).words).toContain('A parent has not turned on adding');
    expect(h.google.calls).toEqual([]);
    expect(h.audits().map((a) => JSON.parse(a.meta!))).toEqual([{ via: 'wall', outcome: 'switched_off' }]);
  });

  test('a paused or disconnected family feed takes no writes (ISC-144)', async () => {
    for (const state of ['paused', 'disconnected', 'not_connected']) {
      const h = ready();
      h.app.db.query("UPDATE calendar_feeds SET state = ? WHERE id = 'family'").run(state);
      const res = await h.add(picnic(), { session: h.pin('Nora') });
      expect(res.status).toBe(409);
      expect(h.google.calls).toEqual([]);
      cleanupWall();
    }
  });
});

describe('a saved add (ISC-62)', () => {
  test('saved: the event is answered for the wall to draw, with who added it, and it is in the mirror', async () => {
    const h = ready();
    const res = await h.add(picnic(), { session: h.pin('Nora') });
    expect(res.status).toBe(200);
    const body = await res.json();
    const id = wallIdFor(keyOf(1));
    expect(body).toMatchObject({ state: 'saved', id: `family:${id}`, event: { id: `family:${id}`, title: 'Pancake picnic', added_by: { name: 'Nora' } } });
    expect(body.event).not.toHaveProperty('location');
    expect(rows(h)).toEqual([{ google_id: id, added_by: userId('Nora'), via: 'wall', state: 'saved' }]);
    expect(h.app.db.query('SELECT title FROM calendar_events WHERE id = ?').get(`family:${id}`)).toEqual({ title: 'Pancake picnic' });
    // The census: the token, the access proof, one insert, and nothing else.
    expect(h.google.calls.map((c) => `${c.method} ${c.url}`)).toEqual([`POST ${TOKEN_URL}`, `GET ${PROOF}`, `POST ${EVENTS}`]);
    expect(h.google.inserts()[0]!.bodyKeys).toEqual(['end', 'id', 'source', 'start', 'summary']);
    expect(h.google.inserts()[0]!.auth).toBe('Bearer at:wall-refresh');
    expect(h.audits()).toEqual([{ action: 'calendar.wall.add', target: id, meta: JSON.stringify({ via: 'wall', outcome: 'saved' }) }]);
  });

  test('the month and Today show who added it; an event the wall did not add carries no added_by', async () => {
    const h = ready();
    await h.add(picnic(1, { day: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()), start: '23:00', end: '23:30' }), { session: h.pin('Alex') });
    h.app.db.query(`INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
      VALUES ('family:phoneevent123', 'family', 'Library day', NULL, 0, ?, ?, NULL, NULL, ?)`).run(Date.now(), Date.now() + 1, new Date().toISOString());
    const month = await (await h.app.fetch(new Request('http://burrow.local/api/panel/m/calendar/month'), '192.0.2.42')).json();
    const mine = month.events.find((e: { title: string }) => e.title === 'Pancake picnic');
    const theirs = month.events.find((e: { title: string }) => e.title === 'Library day');
    expect(mine.added_by).toEqual({ name: 'Alex' });
    expect(theirs).not.toHaveProperty('added_by');
  });

  test('the privacy sweep: the title is in no audit row, wall table, write row, export file or log line (ISC-69)', async () => {
    const h = ready();
    const logged: string[] = [];
    const [log, error] = [console.log, console.error];
    console.log = (...args: unknown[]) => logged.push(args.join(' '));
    console.error = (...args: unknown[]) => logged.push(args.join(' '));
    try {
      h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS && h.google.inserts().length === 1 ? 'lost' : undefined);
      await h.add(picnic(1), { session: h.pin('Nora') });
      await h.add(picnic(2), { session: h.pin('Nora') });
      await settleDue(h.app.db, Date.now());
    } finally {
      console.log = log;
      console.error = error;
    }
    const tables = ['audit_log', 'calendar_wall_events', 'calendar_wall_writes', 'calendar_wall_setting']
      .map((t) => JSON.stringify(h.app.db.query(`SELECT * FROM ${t}`).all()));
    expect(tables[1]).toContain(wallIdFor(keyOf(2)));
    const exported = collectExport(h.app.db).map((f) => f.content ?? '').join('\n');
    expect(exported).toContain(wallIdFor(keyOf(2)));
    // Audit the audit (review finding 10): the log half sees real lines, each add's outcome kind.
    expect(logged).toEqual(expect.arrayContaining(['The Calendar · wall add: not_sure', 'The Calendar · wall add: saved']));
    for (const text of [...tables, exported, logged.join('\n')]) {
      expect(text).not.toContain('Pancake');
      expect(text).not.toContain(WALL_ACCOUNT);
    }
  });
});

describe('nothing settled by a guess (ISC-68, ISC-117, ISC-141)', () => {
  test('a definite no from the insert: "not saved", no event drawn, the row gone so the sheet may try again', async () => {
    for (const status of [400, 401, 403, 404]) {
      const h = ready();
      h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? Response.json({}, { status }) : undefined);
      const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
      expect(body.state).toBe('not_saved');
      expect(body.words).toStartWith('Not saved.');
      expect(body).not.toHaveProperty('event');
      expect(rows(h)).toEqual([]);
      expect(h.app.db.query('SELECT COUNT(*) AS n FROM calendar_events').get()).toEqual({ n: 0 });
      cleanupWall();
    }
  });

  test('a lost answer is "not sure", draws nothing, and a retry of the same key makes one event, never two', async () => {
    const h = ready();
    let lose = true;
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS && lose ? 'lost' : undefined);
    const first = await h.add(picnic(), { session: h.pin('Nora') });
    // The insert landed at Google but its answer was lost; the wall's get found... nothing yet.
    expect(first.status).toBe(202);
    const body = await first.json();
    expect(body).toMatchObject({ state: 'not_sure' });
    expect(body).not.toHaveProperty('event');
    expect(rows(h)[0]!.state).toBe('pending');
    // Google now has it (a late insert), and the sheet sends the same key again.
    lose = false;
    const id = wallIdFor(keyOf(1));
    h.google.events.set(id, { id, summary: 'Pancake picnic', status: 'confirmed', updated: new Date().toISOString(),
      start: { dateTime: `${picnic().day}T09:00:00-06:00` }, end: { dateTime: `${picnic().day}T10:30:00-06:00` },
      source: { title: 'The Burrow wall', url: `https://burrow.invalid/wall/${id}` }, creator: { email: WALL_ACCOUNT } });
    const again = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    expect(again).toMatchObject({ state: 'saved', event: { title: 'Pancake picnic' } });
    expect(h.google.inserts()).toHaveLength(1);
    expect(rows(h)[0]!.state).toBe('saved');
  });

  test('two tries of one key at once share one flight and one insert', async () => {
    const h = ready();
    const session = h.pin('Nora');
    const [a, b] = await Promise.all([h.add(picnic(), { session }), h.add(picnic(), { session })]);
    expect([(await a.json()).state, (await b.json()).state]).toEqual(['saved', 'saved']);
    expect(h.google.inserts()).toHaveLength(1);
  });

  test('a 200 that is not the wall\'s own event is never "saved"', async () => {
    const h = ready();
    h.google.answer = (call, body) => (call.method === 'POST' && call.url === EVENTS ? Response.json({ ...body, source: undefined }) : undefined);
    const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    expect(body.state).toBe('not_sure');
    expect(rows(h)[0]!.state).toBe('pending');
  });

  test('a 409 is saved only when the wall\'s key reads its own mark back; someone else\'s event is "not saved"', async () => {
    const id = wallIdFor(keyOf(1));
    const h = ready();
    h.google.events.set(id, { id, summary: 'Someone else', status: 'confirmed', start: { date: '2030-01-01' }, end: { date: '2030-01-02' } });
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? Response.json({}, { status: 409 }) : undefined);
    const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    expect(body.state).toBe('not_saved');
    expect(body.words).toContain('Another event already has this id');
    expect(rows(h)).toEqual([]);
  });

  test('Google busy at the token is "not saved" with no events request', async () => {
    const h = ready();
    h.google.answer = (call) => (call.url === TOKEN_URL ? Response.json({}, { status: 503 }) : undefined);
    const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    expect(body).toMatchObject({ state: 'not_saved', words: 'Not saved. Google is busy; try again in a minute.' });
    expect(h.google.calls.map((c) => c.url)).toEqual([TOKEN_URL]);
  });

  test('a save belongs to its adder: the same key from someone else is refused with no request', async () => {
    const h = ready();
    await h.add(picnic(), { session: h.pin('Nora') });
    const before = h.google.calls.length;
    const res = await h.add(picnic(), { session: h.pin('Leo') });
    expect(res.status).toBe(409);
    expect(h.google.calls.length).toBe(before);
  });

  test('a replay writes nothing and asks nothing, even with the switch off', async () => {
    const h = ready();
    await h.add(picnic(), { session: h.pin('Nora') });
    h.app.db.query('UPDATE calendar_wall_setting SET allow_adds = 0').run();
    const before = { calls: h.google.calls.length, audits: h.audits().length };
    const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    expect(body.state).toBe('saved');
    expect({ calls: h.google.calls.length, audits: h.audits().length }).toEqual(before);
  });

  test('the switch turned off after the proof and before the insert: nothing is sent, "not saved"', async () => {
    const h = ready();
    h.google.answer = (call) => {
      if (call.url === PROOF) h.app.db.query('UPDATE calendar_wall_setting SET allow_adds = 0').run();
      return undefined;
    };
    const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    expect(body.state).toBe('not_saved');
    expect(h.google.inserts()).toEqual([]);
    expect(rows(h)).toEqual([]);
  });

  test('a bad body is a 400 with no request: title, day, times, key, extra fields', async () => {
    const h = ready();
    const session = h.pin('Nora');
    for (const bad of [
      picnic(1, { title: '' }), picnic(1, { title: 'x'.repeat(121) }), picnic(1, { title: 'two\nlines' }),
      picnic(1, { day: '2000-01-01' }), picnic(1, { day: '2999-01-01' }), picnic(1, { start: '10:30', end: '09:00' }),
      picnic(1, { start: '9:00' }), picnic(1, { key: 'short' }), picnic(1, { where: 'Oak Valley' }),
      { ...picnic(), all_day: true }, { key: keyOf(1), title: 'Camp', day: picnic().day, all_day: true, days: 15 },
    ]) {
      expect((await h.add(bad, { session })).status).toBe(400);
    }
    expect(h.google.calls).toEqual([]);
  });

  test('an all-day add sends Google dates, and a guestless PIN-less request is refused', async () => {
    const h = ready();
    expect((await h.add(picnic())).status).toBe(403);
    const body = await (await h.add({ key: keyOf(3), title: 'Camp', day: picnic().day, all_day: true, days: 2 }, { session: h.pin('Alex') })).json();
    expect(body.state).toBe('saved');
    expect(body.event.all_day).toBe(true);
    expect(body.event.end_date > body.event.start_date).toBe(true);
  });
});

describe('the hourly cap counts every unsure and confirmed add (ISC-126)', () => {
  test('ten adds, then the eleventh is 429 with no insert; a refused one does not count', async () => {
    const h = ready();
    const session = h.pin('Alex');
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS && h.google.inserts().length === 1 ? Response.json({}, { status: 400 }) : undefined);
    for (let n = 1; n <= ADDS_PER_HOUR + 1; n++) expect((await (await h.add(picnic(n), { session })).json()).state).not.toBe('not_sure');
    const inserts = h.google.inserts().length;
    const res = await h.add(picnic(99), { session });
    expect(res.status).toBe(429);
    expect((await res.json()).words).toContain('10 events this hour');
    expect(h.google.inserts().length).toBe(inserts);
  });

  // Restated 2026-11-22 on the lead's call for review finding 3: an unsure add counts for its first hour only.
  test('an unsure add counts in its first hour, not after; a confirmed one an hour old no longer does', async () => {
    const h = ready();
    const session = h.pin('Alex');
    for (let n = 1; n <= ADDS_PER_HOUR; n++) await h.add(picnic(n), { session });
    expect((await h.add(picnic(50), { session })).status).toBe(429);
    // Nine age past the hour; one is put back to unsure, as a lost answer leaves it, still inside its hour.
    h.app.db.query('UPDATE calendar_wall_writes SET answered_at = answered_at - 3600001, started_at = started_at - 3600001 WHERE google_id <> ?').run(wallIdFor(keyOf(1)));
    h.app.db.query("UPDATE calendar_wall_events SET state = 'pending' WHERE google_id = ?").run(wallIdFor(keyOf(1)));
    const panel = await (await h.app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json();
    expect(panel.blocks.calendar.adds).toMatchObject({ left_this_hour: ADDS_PER_HOUR - 1, not_sure: 1, allowed: true });
    // Past its first hour it no longer counts, though it is still not sure.
    h.app.db.query('UPDATE calendar_wall_writes SET started_at = started_at - 3600001 WHERE google_id = ?').run(wallIdFor(keyOf(1)));
    const later = await (await h.app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json();
    expect(later.blocks.calendar.adds).toMatchObject({ left_this_hour: ADDS_PER_HOUR, not_sure: 1 });
  });
});

describe('the parents\' switch and the writer\'s state (ISC-144)', () => {
  test('a parent turns adding on and off, audited; the state names no address and no key', async () => {
    const h = wallHouse();
    configureWall();
    const call = (who: string, path: string, method = 'GET', body?: unknown) => h.app.fetch(new Request(`http://burrow.local/api/m/calendar${path}`, {
      method, headers: { cookie: h.cookie(who), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    expect((await call('Nora', '/wall/switch', 'POST', { on: true })).status).toBe(403);
    const on = await (await call('Sam', '/wall/switch', 'POST', { on: true })).json();
    expect(on).toMatchObject({ allowed: true, writer: { state: 'unchecked' } });
    const checked = await (await call('Alex', '/wall/check', 'POST', {})).json();
    expect(checked.writer).toEqual({ state: 'ready', reason: null, role: 'writerWithoutPrivateAccess' });
    const text = JSON.stringify(await (await call('Alex', '/wall')).json());
    for (const leak of [WALL_ACCOUNT, 'wall-refresh', 'at:wall', 'client-secret']) expect(text).not.toContain(leak);
    expect((await call('Alex', '/wall/switch', 'POST', { on: 'yes' })).status).toBe(400);
    expect(h.audits().map((a) => `${a.action} ${a.meta}`)).toEqual([
      'calendar.wall.switch {"via":"phone","outcome":"on"}', 'calendar.wall.check {"via":"phone","outcome":"ready"}',
    ]);
  });

  test('a parent\'s bound agent with calendar:keeper passes; one bound to a girl, or without the scope, is refused', async () => {
    const h = wallHouse();
    const ask = (token: string) => h.app.fetch(new Request('http://burrow.local/api/m/calendar/wall', { headers: { authorization: `Bearer ${token}` } }));
    const keeper = mintToken(h.app.db, 'parent agent', ['calendar:read', 'calendar:keeper'], userId('Alex')).token;
    // A keeper token cannot be minted for a girl, so one minted for a parent is rebound to her, as a later edit could.
    const girlMint = mintToken(h.app.db, 'girl agent', ['calendar:read', 'calendar:keeper'], userId('Sam'));
    h.app.db.query('UPDATE agent_tokens SET user_id = ? WHERE id = ?').run(userId('Nora'), girlMint.id);
    const girl = girlMint.token;
    const plain = mintToken(h.app.db, 'plain agent', ['calendar:read'], userId('Alex')).token;
    expect((await ask(keeper)).status).toBe(200);
    expect((await ask(girl)).status).toBe(403);
    expect((await ask(plain)).status).toBe(403);
  });
});

describe('settling a save whose answer was lost (ISC-141)', () => {
  const lostAdd = async (h: ReturnType<typeof wallHouse>) => {
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? Response.json({}, { status: 503 }) : undefined);
    expect((await (await h.add(picnic(), { session: h.pin('Nora') })).json()).state).toBe('not_sure');
    h.google.answer = () => undefined;
    return wallIdFor(keyOf(1));
  };
  const audited = (h: ReturnType<typeof wallHouse>) => h.audits().filter((a) => a.action === 'calendar.wall.settle').map((a) => a.meta);

  test('a 404 is never a no: three of them inside a day leave it pending; after a day it is abandoned, then recovered if it shows up', async () => {
    const h = ready();
    const id = await lostAdd(h);
    for (let n = 0; n < 3; n++) await settleDue(h.app.db, Date.now());
    expect(rows(h)[0]!.state).toBe('pending');
    h.app.db.query('UPDATE calendar_wall_writes SET started_at = started_at - 86400001').run();
    await settleDue(h.app.db, Date.now());
    expect(rows(h)[0]!.state).toBe('abandoned');
    expect((await (await h.add(picnic(), { session: h.pin('Nora') })).json()).words).toBe('This did not save.');
    h.google.events.set(id, { id, summary: 'Pancake picnic', status: 'confirmed', updated: new Date().toISOString(),
      // The next real day (an all-day end is exclusive), on every day of the year: never "-32" on the 31st.
      start: { date: picnic().day }, end: { date: new Date(Date.parse(`${picnic().day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10) },
      source: { title: 'The Burrow wall', url: `https://burrow.invalid/wall/${id}` } });
    await settleDue(h.app.db, Date.now());
    expect(rows(h)[0]!.state).toBe('saved');
    expect(audited(h)).toEqual(['{"via":"clock","outcome":"abandoned"}', '{"via":"clock","outcome":"recovered"}']);
  });

  test('an owned event found cancelled is removed; an event without the mark is never adopted', async () => {
    const h = ready();
    const id = await lostAdd(h);
    h.google.events.set(id, { id, summary: 'Pancake picnic', status: 'confirmed', start: { date: '2030-01-01' }, end: { date: '2030-01-02' } });
    await settleDue(h.app.db, Date.now());
    expect(rows(h)[0]!.state).toBe('pending');
    h.google.events.set(id, { id, status: 'cancelled', source: { url: `https://burrow.invalid/wall/${id}` } });
    await settleDue(h.app.db, Date.now());
    expect(rows(h)[0]!.state).toBe('removed');
  });

  test('with no wall key, settling asks Google nothing', async () => {
    const h = ready();
    await lostAdd(h);
    delete process.env.BURROW_CAL_WALL_REFRESH_TOKEN;
    const before = h.google.calls.length;
    await settleDue(h.app.db, Date.now());
    expect(h.google.calls.length).toBe(before);
  });

  test('settles of one id at once write one outcome and one audit row (review 7)', async () => {
    const h = ready();
    const id = await lostAdd(h);
    h.google.events.set(id, { id, summary: 'Pancake picnic', status: 'confirmed', start: { date: '2030-01-01' }, end: { date: '2030-01-02' },
      source: { title: 'The Burrow wall', url: `https://burrow.invalid/wall/${id}` } });
    await Promise.all([settleOne(h.app.db, id), settleOne(h.app.db, id), settleOne(h.app.db, id)]);
    expect(audited(h)).toEqual(['{"via":"clock","outcome":"saved"}']);
    expect(rows(h)[0]!.state).toBe('saved');
  });

  test('an abandoned row is asked at most once an hour, and not after its add is a week old', async () => {
    const h = ready();
    const id = await lostAdd(h);
    h.app.db.query("UPDATE calendar_wall_events SET state = 'abandoned'").run();
    const gets = () => h.google.calls.filter((c) => c.url === `${EVENTS}/${id}`).length;
    const before = gets();
    await settleDue(h.app.db, Date.now());
    await settleDue(h.app.db, Date.now());
    expect(gets()).toBe(before + 1);
    await settleDue(h.app.db, Date.now() + 3_600_001);
    expect(gets()).toBe(before + 2);
    h.app.db.query('UPDATE calendar_wall_writes SET started_at = started_at - 604800001, answered_at = answered_at - 604800001').run();
    await settleDue(h.app.db, Date.now() + 7_200_002);
    expect(gets()).toBe(before + 2);
  });
});

describe('the independent review of H1 (calendar-h1-review.md)', () => {
  test('review 2: the wall\'s own mark with another creator is saved, and the writer says the account is wrong', async () => {
    const h = ready();
    h.google.answer = (call, body) => (call.method === 'POST' && call.url === EVENTS
      ? Response.json({ ...body, status: 'confirmed', creator: { email: 'someone-else@example.test' } }) : undefined);
    const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
    expect(body.state).toBe('saved');
    const status = writerStatus(h.app.db);
    expect(status.state).toBe('refused');
    expect(status.reason).toContain('BURROW_CAL_WALL_ACCOUNT');
  });

  test('review 3: a 429 or a rate-limit 403 from the insert is "not saved", and counts toward nothing', async () => {
    for (const reply of [() => Response.json({}, { status: 429 }), () => Response.json({ error: { errors: [{ reason: 'rateLimitExceeded' }] } }, { status: 403 })]) {
      const h = ready();
      h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? reply() : undefined);
      const body = await (await h.add(picnic(), { session: h.pin('Nora') })).json();
      expect(body.state).toBe('not_saved');
      expect(rows(h)).toEqual([]);
      cleanupWall();
    }
  });

  test('review 3: a cap held by adds still being checked says so, and an unsure add counts for its first hour only', async () => {
    const h = ready();
    const session = h.pin('Alex');
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? Response.json({}, { status: 503 }) : undefined);
    for (let n = 1; n <= ADDS_PER_HOUR; n++) expect((await (await h.add(picnic(n), { session })).json()).state).toBe('not_sure');
    const capped = await h.add(picnic(50), { session });
    expect(capped.status).toBe(429);
    const words = (await capped.json()).words;
    expect(words).toContain('10 adds are still being checked');
    expect(words).not.toContain('has added');
    h.app.db.query('UPDATE calendar_wall_writes SET started_at = started_at - 3600001').run();
    h.google.answer = () => undefined;
    expect((await (await h.add(picnic(51), { session })).json()).state).toBe('saved');
  });

  test('review 4 and 10: after a restart the same sheet\'s retry is answered from its row, never "open a new sheet"', async () => {
    const h = ready();
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? 'lost' : undefined);
    await h.add(picnic(), { session: h.pin('Nora') });
    // A restart: this write row was started by another process, whose fingerprint key is gone.
    h.app.db.query("UPDATE calendar_wall_writes SET started_at = 0, fingerprint = 'from-the-last-process'").run();
    const again = await h.add(picnic(), { session: h.pin('Nora') });
    expect(again.status).not.toBe(409);
    expect((await again.json()).state).toBe('not_sure');
    expect(h.google.inserts()).toHaveLength(1);
  });

  test('review 6: a 401 from the insert drops the cached token, so the next add runs the grant check again', async () => {
    const h = ready();
    let refuse = true;
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS && refuse ? Response.json({}, { status: 401 }) : undefined);
    expect((await (await h.add(picnic(1), { session: h.pin('Nora') })).json()).state).toBe('not_saved');
    refuse = false;
    await h.add(picnic(2), { session: h.pin('Nora') });
    expect(h.google.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);
  });

  test('review 10: an answer that never comes and a body that never ends are each "not sure", inside the budget', async () => {
    for (const shape of ['hang', 'stall'] as const) {
      const h = ready();
      h.google.answer = (call) => (call.method === 'GET' && call.url.startsWith(`${EVENTS}/`)) || (call.method === 'POST' && call.url === EVENTS) ? shape : undefined;
      const started = Date.now();
      const res = await h.add(picnic(), { session: h.pin('Nora') });
      expect(res.status).toBe(202);
      expect(Date.now() - started).toBeLessThan(2_000);
      cleanupWall();
    }
  });

  test('review 10: the audit row names the PIN\'s owner as its actor', async () => {
    const h = ready();
    await h.add(picnic(), { session: h.pin('Nora') });
    expect(h.app.db.query("SELECT actor FROM audit_log WHERE action = 'calendar.wall.add'").all()).toEqual([{ actor: `user:${userId('Nora')}` }]);
  });

  test('a just-before-midnight add whose response was lost replays its saved outcome after midnight instead of failing 400', async () => {
    const beforeMidnight = Date.parse('2026-11-26T05:59:00Z'); // 23:59 on 2026-11-25 America/Chicago
    setSystemTime(new Date(beforeMidnight));
    const h = ready();
    const session = h.pin('Nora');
    const latePicnic = picnic(77, { day: '2026-11-25', start: '23:00', end: '23:30' });
    let lose = true;
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS && lose ? 'lost' : undefined);
    const first = await h.add(latePicnic, { session });
    expect(first.status).toBe(202);
    expect((await first.json()).state).toBe('not_sure');

    // Midnight passes (00:01 on 2026-11-26), and Google has the event.
    lose = false;
    const id = wallIdFor(keyOf(77));
    h.google.events.set(id, {
      id, summary: 'Pancake picnic', status: 'confirmed', updated: new Date().toISOString(),
      start: { dateTime: '2026-11-25T23:00:00-06:00' }, end: { dateTime: '2026-11-25T23:30:00-06:00' },
      source: { title: 'The Burrow wall', url: `https://burrow.invalid/wall/${id}` }, creator: { email: WALL_ACCOUNT },
    });
    setSystemTime(new Date(beforeMidnight + 120_000)); // 00:01 on 2026-11-26
    const retry = await h.add(latePicnic, { session: h.pin('Nora') });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ state: 'saved', id: `family:${id}`, event: { title: 'Pancake picnic' } });

    // A brand-new key for a past day is still rejected 400.
    expect((await h.add(picnic(78, { day: '2026-11-25' }), { session: h.pin('Nora') })).status).toBe(400);
  });

  test('settleDue does not starve behind 10 stuck pending IDs', async () => {
    const h = ready();
    const session = h.pin('Alex');
    // Put 11 pending rows directly (10 stuck 404s lexicographically ahead, 11th live on Google).
    const stuckIds = Array.from({ length: 10 }, (_, n) => `b0${String(n).padStart(32, '0')}`);
    const eleventh = `b0${'f'.repeat(32)}`;
    const started = Date.now() - 60_000;
    for (const id of [...stuckIds, eleventh]) {
      h.app.db.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', 'pending')").run(id, userId('Nora'));
      h.app.db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, outcome) VALUES (?, 'add', 'wall', ?, 'not_sure')").run(id, started);
    }
    h.google.events.set(eleventh, {
      id: eleventh, summary: 'Eleventh picnic', status: 'confirmed', updated: new Date().toISOString(),
      start: { dateTime: `${picnic().day}T09:00:00-06:00` }, end: { dateTime: `${picnic().day}T10:30:00-06:00` },
      source: { title: 'The Burrow wall', url: `https://burrow.invalid/wall/${eleventh}` }, creator: { email: WALL_ACCOUNT },
    });

    await settleDue(h.app.db, Date.now());
    await settleDue(h.app.db, Date.now() + 1_000);
    const state11 = h.app.db.query<{ state: string }, [string]>('SELECT state FROM calendar_wall_events WHERE google_id = ?').get(eleventh)?.state;
    expect(state11).toBe('saved');
    expect(session).toBeDefined();
  });
});
