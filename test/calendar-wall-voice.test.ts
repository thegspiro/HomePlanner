/**
 * Pat's voice add and its Undo, release H3 (run ISA wall-kit
 * F7 ISC-63, ISC-65 to ISC-69; F13 ISC-124, ISC-142; plan
 * `calendar-write-plan-v3.md` section 13). Every request goes to the fake
 * Google of `fixtures/calendar-wall.ts`; Pat's account, her token and every
 * title are made up.
 */

import { afterAll, afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUser, mintToken, setGrants } from '../server/auth.ts';
import { collectExport } from '../server/export.ts';
import { PAT_HOUSE_SCOPES } from '../server/lib/pat.ts';
import { wallIdFor } from '../server/modules/calendar/write/ids.ts';
import { instantOf } from '../server/modules/calendar/time.ts';
import { settleOne } from '../server/modules/calendar/write/settle.ts';
import { UNDO_ANSWERED_WITHIN_MS, UNDO_SHOWN_MS, VOICE_FRESH_MS, readVoiceBody } from '../server/modules/calendar/write/voice.ts';
import { PANEL_POLL_MS, PANEL_READ_TIMEOUT_MS } from '../client/src/wall/home/reader.ts';
import { UNDO_SECONDS } from '../client/src/wall/views/add-event/flow.ts';
import { UNDO_GUARD_MS, secondsLeft, type VoiceUndo } from '../client/src/wall/views/add-event/voice-undo.ts';
import { userId } from '../server/seed.ts';
import { EVENTS, STUDIO_IP, WALL_ACCOUNT, WALL_IP, cleanupWall, configureWall, dayAhead, keyOf, picnic, removeWallDir, wallHouse } from './fixtures/calendar-wall.ts';

const PAT_ENV = ['BURROW_PAT_TOKEN_ID', 'BURROW_PAT_USERNAME'] as const;
const PAT_USERNAME = 'pat.voice.fixture';

afterEach(() => {
  setSystemTime();
  cleanupWall();
  for (const name of PAT_ENV) delete process.env[name];
});
afterAll(removeWallDir);

/** A house with the wall's account set up, adding switched on, and Pat's one named token. */
function voiceHouse(opts: { allow?: boolean; configured?: boolean } = {}) {
  const h = wallHouse({ allow: opts.allow ?? true });
  if (opts.configured !== false) configureWall();
  else process.env.BURROW_WALL_NETS = '192.0.2.0/24';
  const guest = (name: string, username: string) => {
    const user = createUser(h.app.db, { name, username, role: 'guest', auth_kind: 'password', glyph: 'P' });
    setGrants(h.app.db, user.id, ['calendar', 'grocery']);
    return user.id;
  };
  const pat = guest('Pat', PAT_USERNAME);
  const visitor = guest('Visitor', 'visitor.voice.fixture');
  const patToken = mintToken(h.app.db, 'Pat house', [...PAT_HOUSE_SCOPES], pat);
  process.env.BURROW_PAT_TOKEN_ID = patToken.id;
  process.env.BURROW_PAT_USERNAME = PAT_USERNAME;
  const say = (body: unknown, opts2: { bearer?: string; ip?: string; headers?: Record<string, string> } = {}) =>
    h.app.fetch(new Request('http://burrow.local/api/m/calendar/events/voice', {
      method: 'POST',
      headers: {
        host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json',
        authorization: `Bearer ${opts2.bearer ?? patToken.token}`, ...opts2.headers,
      },
      body: JSON.stringify(body),
    }), opts2.ip ?? WALL_IP);
  const panel = async () => (await (await h.app.fetch(new Request('http://burrow.local/api/panel'), WALL_IP)).json()).blocks.calendar;
  const shown = (id: string, ip = WALL_IP) => h.wall('POST', `/wall/events/${encodeURIComponent(id)}/shown`, { ip });
  const undo = (id: string, ip = WALL_IP) => h.wall('POST', `/wall/events/${encodeURIComponent(id)}/undo`, { ip });
  const wallRows = () => h.app.db.query<{ google_id: string; added_by: string; via: string; state: string }, []>('SELECT * FROM calendar_wall_events ORDER BY google_id').all();
  const mirror = (id: string) => h.app.db.query('SELECT title FROM calendar_events WHERE id = ?').get(`family:${id}`);
  const deletes = () => h.google.calls.filter((c) => c.method === 'DELETE');
  const actors = () => h.app.db.query<{ action: string; actor: string; meta: string }, []>("SELECT action, actor, meta FROM audit_log WHERE action LIKE 'calendar.wall.%' ORDER BY id").all();
  return { ...h, pat, visitor, patToken, say, panel, shown, undo, wallRows, mirror, deletes, actors };
}

/** A spoken add: a key from Home Assistant, a title, a day and a start. */
const spoken = (n = 1, extra: Record<string, unknown> = {}) => ({ key: keyOf(n), title: 'Pancake picnic', day: dayAhead(), start: '09:00', ...extra });

describe('the voice door (ISC-142)', () => {
  test("Pat's named token adds the event, Pat says it back, and the wall's row names Pat's account", async () => {
    const h = voiceHouse();
    const res = await h.say(spoken());
    expect(res.status).toBe(200);
    const body = await res.json();
    const id = wallIdFor(keyOf(1));
    expect(body).toMatchObject({ state: 'saved', id: `family:${id}`, event: { title: 'Pancake picnic', added_by: { name: 'Someone' } } });
    // The wall names a guest account "Someone" (the one name seam); the wall's Undo card says Pat by itself.
    expect(body.say).toStartWith('Added Pancake picnic ');
    expect(body.say).toContain('at 9 AM');
    // The wall offers this add's Undo at once, so Pat names it.
    expect(body.say).toEndWith("It's on the wall, and you can tap Undo there.");
    expect(h.wallRows()).toEqual([{ google_id: id, added_by: h.pat, via: 'voice', state: 'saved' }]);
    expect(h.mirror(id)).toEqual({ title: 'Pancake picnic' });
    expect(h.google.inserts()).toHaveLength(1);
    // Who and when, never the title: Pat's own token is the actor, the meta is the via and the outcome.
    const rows = h.actors();
    expect(rows.map(({ action, meta }) => ({ action, meta: JSON.parse(meta) }))).toEqual([{ action: 'calendar.wall.add', meta: { via: 'voice', outcome: 'saved' } }]);
    expect(rows[0]!.actor).toContain(h.patToken.id);
  });

  test("another guest's token, a parent's keeper token and a girl's token are refused, and nothing is written", async () => {
    const h = voiceHouse();
    const visitor = mintToken(h.app.db, 'Visitor helper', [...PAT_HOUSE_SCOPES], h.visitor).token;
    const keeper = mintToken(h.app.db, 'Papa keeper', ['calendar:read', 'calendar:write', 'calendar:keeper'], userId('Alex')).token;
    const girl = mintToken(h.app.db, 'Girl helper', [...PAT_HOUSE_SCOPES], userId('Nora')).token;
    for (const bearer of [visitor, keeper, girl]) expect((await h.say(spoken(), { bearer })).status).toBe(403);
    expect(h.google.calls).toEqual([]);
    expect(h.wallRows()).toEqual([]);
    expect(h.actors()).toEqual([]);
  });

  test("Pat's token through the public door is a 404, and from outside the wall's networks a 403; nothing is written", async () => {
    const h = voiceHouse();
    expect((await h.say(spoken(), { headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(404);
    expect((await h.say(spoken(), { ip: STUDIO_IP })).status).toBe(403);
    delete process.env.BURROW_WALL_NETS;
    expect((await h.say(spoken())).status).toBe(403);
    expect(h.google.calls).toEqual([]);
    expect(h.wallRows()).toEqual([]);
  });

  test('a voice add needs its key, and a retry of one key makes one event, never two', async () => {
    const h = voiceHouse();
    const { key: _key, ...keyless } = spoken();
    expect((await h.say(keyless)).status).toBe(400);
    expect(h.google.calls).toEqual([]);
    const first = await (await h.say(spoken(4))).json();
    const again = await (await h.say(spoken(4))).json();
    expect(first.state).toBe('saved');
    expect(again).toMatchObject({ state: 'saved', id: first.id });
    expect(h.google.inserts()).toHaveLength(1);
    expect(h.wallRows()).toHaveLength(1);
  });

  test('the parents\' switch off holds for a voice add as for the wall, and Pat says why', async () => {
    const h = voiceHouse({ allow: false });
    const res = await h.say(spoken());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.say).toStartWith("I couldn't add that.");
    expect(body.say).toContain('A parent has not turned on adding');
    expect(h.google.calls).toEqual([]);
  });

  test('a spoken start with no end lasts an hour, and no time at all is all day', () => {
    const at = Date.now();
    expect(readVoiceBody(spoken(), at)).toMatchObject({ allDay: false, start: '09:00', end: '10:00' });
    expect(readVoiceBody(spoken(1, { start: '23:30' }), at)).toMatchObject({ start: '23:30', end: '23:59' });
    expect(readVoiceBody(spoken(1, { start: '23:59' }), at)).toMatchObject({ allDay: false, start: '23:59', end: '23:59' });
    const { start: _start, ...noTime } = spoken();
    expect(readVoiceBody(noTime, at)).toMatchObject({ allDay: true, start: null, end: null, days: 1 });
    expect(() => readVoiceBody({ ...spoken(), start: '9am' }, at)).toThrow();
  });

  test('a 23:59 voice add with no end time succeeds through the door', async () => {
    const h = voiceHouse();
    h.google.zoned = true;
    const res = await h.say(spoken(61, { start: '23:59', title: 'Late reminder' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ state: 'saved', event: { title: 'Late reminder', start_label: '11:59 PM' } });
    expect(body.say).toContain('at 11:59 PM');
  });
});

describe('Google refusing or not answering (ISC-68)', () => {
  test('a definite no says in words that it was not saved, and no event is shown', async () => {
    const h = voiceHouse();
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? Response.json({ error: { code: 403 } }, { status: 403 }) : undefined);
    const body = await (await h.say(spoken())).json();
    expect(body.state).toBe('not_saved');
    expect(body.say).toStartWith("I couldn't add that.");
    expect(body).not.toHaveProperty('event');
    expect(h.wallRows()).toEqual([]);
    expect(h.mirror(wallIdFor(keyOf(1)))).toBeNull();
    expect((await h.panel()).voice_add).toBeNull();
  });

  test('an answer that never comes is "not sure yet", with no event on the wall and no Undo offered', async () => {
    const h = voiceHouse();
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? 'hang' : call.url.includes('/events/') ? Response.json({ error: { code: 404 } }, { status: 404 }) : undefined);
    const res = await h.say(spoken());
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.state).toBe('not_sure');
    expect(body.say).toContain('not sure');
    expect(h.mirror(wallIdFor(keyOf(1)))).toBeNull();
    expect((await h.panel()).voice_add).toBeNull();
  });
});

describe('Undo on the wall (ISC-63)', () => {
  test('the panel offers the new event with Undo at once, and only while the wall is set up', async () => {
    const dormant = voiceHouse({ configured: false });
    expect(Object.keys(await dormant.panel())).not.toContain('voice_add');
    cleanupWall();
    const h = voiceHouse();
    expect((await h.panel()).voice_add).toBeNull();
    const at = Date.now();
    const { id } = await (await h.say(spoken())).json();
    const offer = (await h.panel()).voice_add;
    expect(offer).toMatchObject({ id, event: { id, title: 'Pancake picnic', added_by: { name: 'Someone' } } });
    expect(Date.parse(offer.until)).toBeGreaterThanOrEqual(at + VOICE_FRESH_MS - 1000);
    expect(offer.event).not.toHaveProperty('location');
  });

  test('Undo inside its window removes exactly that event, and nothing else', async () => {
    const h = voiceHouse();
    const wall = await (await h.add(picnic(9, { title: 'Library day' }), { session: h.pin('Nora') })).json();
    const { id } = await (await h.say(spoken())).json();
    expect((await h.shown(id)).status).toBe(200);
    const res = await h.undo(id);
    expect(res.status).toBe(200);
    expect((await res.json()).state).toBe('removed');
    const raw = id.slice('family:'.length);
    expect(h.deletes().map((c) => decodeURIComponent(c.url.slice(c.url.lastIndexOf('/') + 1)))).toEqual([raw]);
    expect(h.mirror(raw)).toBeNull();
    expect(h.mirror(wall.id.slice('family:'.length))).toEqual({ title: 'Library day' });
    expect(h.google.events.has(raw)).toBe(false);
    expect(h.wallRows().find((r) => r.google_id === raw)!.state).toBe('removed');
    expect((await h.panel()).voice_add).toBeNull();
    // An Undo is its own audit action, by no one (the wall takes no PIN for it), with the via and the outcome only.
    const undone = h.actors().filter((r) => r.action !== 'calendar.wall.add');
    expect(undone.map(({ action, meta }) => ({ action, meta: JSON.parse(meta) }))).toEqual([
      { action: 'calendar.wall.shown', meta: { via: 'voice', outcome: 'shown' } },
      { action: 'calendar.wall.undo', meta: { via: 'undo', outcome: 'removed' } },
    ]);
    // A second tap: already removed, and Google is not asked again.
    expect((await (await h.undo(id)).json()).state).toBe('removed');
    expect(h.deletes()).toHaveLength(1);
  });

  test('Pat says it back 8 s after the save: the wall still gets its whole 10 seconds from showing it', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    const { id } = await (await h.say(spoken())).json();
    setSystemTime(new Date(t0 + 8_000));
    const { until } = await (await h.shown(id)).json();
    expect(Date.parse(until)).toBe(t0 + 8_000 + UNDO_SHOWN_MS);
    // A repeat of `shown` moves nothing.
    setSystemTime(new Date(t0 + 12_000));
    expect(Date.parse((await (await h.shown(id)).json()).until)).toBe(t0 + 8_000 + UNDO_SHOWN_MS);
    setSystemTime(new Date(t0 + 18_000));
    expect((await (await h.undo(id)).json()).state).toBe('removed');
  });

  test('after its window Undo does nothing: no request to Google, the event stays, and the refusal says so', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    const { id } = await (await h.say(spoken())).json();
    await h.shown(id);
    setSystemTime(new Date(t0 + UNDO_SHOWN_MS + 1));
    const before = h.google.calls.length;
    const res = await h.undo(id);
    expect(res.status).toBe(409);
    expect((await res.json()).words).toContain('Undo has closed');
    expect(h.google.calls.length).toBe(before);
    expect(h.mirror(id.slice('family:'.length))).toEqual({ title: 'Pancake picnic' });
    expect((await h.panel()).voice_add).toBeNull();
    expect((await h.shown(id)).status).toBe(409);
  });

  test('never shown, Undo stands for a minute from the answer, then closes', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    const first = await (await h.say(spoken(1))).json();
    const second = await (await h.say(spoken(2, { title: 'Second picnic' }))).json();
    setSystemTime(new Date(t0 + VOICE_FRESH_MS + 1_000));
    expect((await h.undo(first.id)).status).toBe(409);
    setSystemTime(new Date(t0 + 30_000));
    expect((await (await h.undo(second.id)).json()).state).toBe('removed');
  });

  test("Undo is only for Pat's voice adds: a wall add, an id not of the wall's shape and Dad's work are refused before Google", async () => {
    const h = voiceHouse();
    const wall = await (await h.add(picnic(9), { session: h.pin('Nora') })).json();
    const before = h.google.calls.length;
    expect((await h.undo(wall.id)).status).toBe(403);
    expect((await h.undo('family:phoneevent123')).status).toBe(403);
    expect((await h.undo(`work:${wallIdFor(keyOf(9))}`)).status).toBe(403);
    expect((await h.shown(wall.id)).status).toBe(403);
    expect(h.google.calls.length).toBe(before);
    expect(h.mirror(wall.id.slice('family:'.length))).not.toBeNull();
  });

  test('the privacy sweep: no voice title in the audit log, the wall tables, the export or a log line', async () => {
    const h = voiceHouse();
    const logged: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => logged.push(args.join(' '));
    try {
      const { id } = await (await h.say(spoken())).json();
      await h.shown(id);
      await h.undo(id);
      await h.say(spoken(2));
    } finally {
      console.log = log;
    }
    expect(logged).toEqual(expect.arrayContaining(['The Calendar · wall add: saved']));
    const tables = ['audit_log', 'calendar_wall_events', 'calendar_wall_writes'].map((t) => JSON.stringify(h.app.db.query(`SELECT * FROM ${t}`).all()));
    expect(tables[1]).toContain(wallIdFor(keyOf(2)));
    const exported = collectExport(h.app.db).map((f) => f.content ?? '').join('\n');
    expect(exported).toContain(wallIdFor(keyOf(2)));
    for (const text of [...tables, exported, logged.join('\n')]) {
      expect(text).not.toContain('Pancake');
      expect(text).not.toContain(WALL_ACCOUNT);
    }
  });
});

/**
 * The fix for the independent read of the voice add (run ISA F7, the Decisions
 * row of 2026-11-23 07:14; review `voice-add-review.md`): M1, S1, S2, S4 and
 * the test gaps T1 to T10 that live on the server. Every title is made up.
 */
const raw = (id: string) => id.slice('family:'.length);
const auditCount = (h: ReturnType<typeof voiceHouse>) => (h.app.db.query('SELECT COUNT(*) AS n FROM audit_log').get() as { n: number }).n;

describe('one key, one request (review M1, T2)', () => {
  test('a key used again for another event adds nothing, answers 409 not_saved, and Pat says she could not add it', async () => {
    const h = voiceHouse();
    const first = await h.say(spoken(7));
    expect((await first.json()).state).toBe('saved');
    const other = await h.say(spoken(7, { title: 'Second thing', day: dayAhead(5), start: '15:00' }));
    expect(other.status).toBe(409);
    const body = await other.json();
    expect(body.state).toBe('not_saved');
    expect(body.say).toStartWith("I couldn't add that");
    expect(body.say).not.toContain('Second thing');
    expect(body.say).not.toContain('Added');
    expect(body).not.toHaveProperty('event');
    expect(h.google.inserts()).toHaveLength(1);
    expect(h.mirror(wallIdFor(keyOf(7)))).toEqual({ title: 'Pancake picnic' });
    expect(h.wallRows()).toHaveLength(1);
    // A true retry, the same key and the same body, still answers the stored result.
    const again = await h.say(spoken(7));
    expect(again.status).toBe(200);
    const retried = await again.json();
    expect(retried).toMatchObject({ state: 'saved', event: { title: 'Pancake picnic' } });
    expect(retried.say).toStartWith('Added Pancake picnic ');
    expect(h.google.inserts()).toHaveLength(1);
    // The reused key wrote nothing: no audit row beyond the first add's.
    expect(h.actors().map((r) => r.action)).toEqual(['calendar.wall.add']);
  });

  test('after a restart the mirror decides: another event is refused, the same one is the stored answer', async () => {
    const h = voiceHouse();
    // Google's own answer: an instant with its offset, so the mirror holds the real start.
    h.google.zoned = true;
    await h.say(spoken(8));
    expect(h.app.db.query('SELECT start_at FROM calendar_events').get()).toEqual({ start_at: instantOf(dayAhead(), '09:00:00', 'America/Chicago') });
    // The add's fingerprint was made by a process that is gone (or its write row was pruned).
    h.app.db.query('UPDATE calendar_wall_writes SET started_at = 0').run();
    const other = await h.say(spoken(8, { start: '10:00' }));
    expect(other.status).toBe(409);
    expect((await other.json()).say).toStartWith("I couldn't add that");
    const same = await (await h.say(spoken(8))).json();
    expect(same).toMatchObject({ state: 'saved', event: { title: 'Pancake picnic' } });
    expect(same.say).toStartWith('Added Pancake picnic ');
    // An all-day add is compared on its days, as Google keeps them (the end day is the day after).
    const allDay = { key: keyOf(9), title: 'Picnic week', day: dayAhead(), all_day: true, days: 2 };
    await h.say(allDay);
    h.app.db.query('DELETE FROM calendar_wall_writes').run();
    expect((await h.say(allDay)).status).toBe(200);
    expect((await h.say({ ...allDay, days: 3 })).status).toBe(409);
    expect(h.google.inserts()).toHaveLength(2);
  });

  test("a replay whose stored event cannot be compared never names this request's title", async () => {
    const h = voiceHouse();
    const { id } = await (await h.say(spoken(10))).json();
    h.app.db.query('DELETE FROM calendar_wall_writes').run();
    h.app.db.query('DELETE FROM calendar_events WHERE id = ?').run(id);
    const res = await h.say(spoken(10, { title: 'Brand new title' }));
    const body = await res.json();
    expect(body.state).toBe('saved');
    expect(body.say).toBe('That one is already on the calendar.');
    expect(JSON.stringify(body)).not.toContain('Brand new title');
    expect(h.google.inserts()).toHaveLength(1);
  });

  test('another body while the first is in flight, or still being checked, is refused in the same words', async () => {
    const h = voiceHouse();
    h.google.answer = (call) => (call.method === 'POST' && call.url === EVENTS ? 'hang' : call.url.includes('/events/') ? Response.json({ error: { code: 404 } }, { status: 404 }) : undefined);
    const flying = h.say(spoken(11));
    const during = await h.say(spoken(11, { title: 'Second thing' }));
    expect(during.status).toBe(409);
    expect((await during.json()).say).toStartWith("I couldn't add that");
    expect((await (await flying).json()).state).toBe('not_sure');
    const after = await h.say(spoken(11, { title: 'Second thing' }));
    expect(after.status).toBe(409);
    const body = await after.json();
    expect(body.state).toBe('not_saved');
    expect(body.say).toStartWith("I couldn't add that");
    expect(h.google.inserts()).toHaveLength(1);
  });
});

describe("the reader's second look at the voice fix (2026-11-23)", () => {
  test('a reused key whose body differs only in its end time adds nothing: 409, in this process and after a restart with the write rows gone', async () => {
    const h = voiceHouse();
    // Google's own answer: an instant with its offset, so the mirror holds the real end.
    h.google.zoned = true;
    const first = await h.say(spoken(13, { end: '10:00' }));
    expect((await first.json()).state).toBe('saved');
    // In this process: the add's own fingerprint decides.
    const sameProcess = await h.say(spoken(13, { end: '10:30' }));
    expect(sameProcess.status).toBe(409);
    expect(await sameProcess.json()).toMatchObject({ state: 'not_saved', words: 'Not saved. That key was already used for another event.' });
    // After a restart with the write rows gone: the mirror decides, on the end as on everything else.
    await h.say(spoken(14, { end: '10:00' }));
    h.app.db.query('DELETE FROM calendar_wall_writes').run();
    const restarted = await h.say(spoken(14, { end: '10:30' }));
    expect(restarted.status).toBe(409);
    expect((await restarted.json()).state).toBe('not_saved');
    // Nothing added on either path: two inserts for two keys, two rows, the ends as first asked, and no audit row past the two adds.
    expect(h.google.inserts()).toHaveLength(2);
    expect(h.wallRows()).toHaveLength(2);
    const ends = h.app.db.query<{ end_at: number }, []>('SELECT end_at FROM calendar_events ORDER BY id').all().map((r) => r.end_at);
    expect(ends).toEqual([instantOf(dayAhead(), '10:00:00', 'America/Chicago'), instantOf(dayAhead(), '10:00:00', 'America/Chicago')]);
    expect(h.actors().map((r) => r.action)).toEqual(['calendar.wall.add', 'calendar.wall.add']);
    // A true retry of either is still its stored answer.
    expect((await h.say(spoken(13, { end: '10:00' }))).status).toBe(200);
    expect((await h.say(spoken(14, { end: '10:00' }))).status).toBe(200);
    expect(h.google.inserts()).toHaveLength(2);
  });

  test('all_day and days sent as null are read as not sent, like start and end', async () => {
    const at = Date.now();
    expect(readVoiceBody(spoken(1, { all_day: null }), at)).toMatchObject({ allDay: false, start: '09:00', end: '10:00', days: 1 });
    expect(readVoiceBody(spoken(1, { days: null }), at)).toMatchObject({ allDay: false, start: '09:00', end: '10:00', days: 1 });
    expect(readVoiceBody(spoken(1, { all_day: null, days: null, start: null, end: null }), at)).toMatchObject({ allDay: true, start: null, end: null, days: 1 });
    expect(readVoiceBody(spoken(1, { all_day: true, days: null, start: null }), at)).toMatchObject({ allDay: true, days: 1 });
    // A value that is there is still checked.
    expect(() => readVoiceBody(spoken(1, { all_day: 'yes' }), at)).toThrow();
    expect(() => readVoiceBody(spoken(1, { days: 2 }), at)).toThrow();
    const h = voiceHouse();
    const res = await h.say(spoken(15, { all_day: null, days: null }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: 'saved', event: { all_day: false } });
  });

  test('Pat names Undo only while the wall offers it: a retry inside the window does, a retry after it does not', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    const { id } = await (await h.say(spoken(16))).json();
    await h.shown(id);
    setSystemTime(new Date(t0 + 5_000));
    const inside = await (await h.say(spoken(16))).json();
    expect(inside.say).toEndWith('you can tap Undo there.');
    setSystemTime(new Date(t0 + UNDO_SHOWN_MS + 1));
    expect((await h.panel()).voice_add).toBeNull();
    const after = await h.say(spoken(16));
    expect(after.status).toBe(200);
    const body = await after.json();
    expect(body.state).toBe('saved');
    expect(body.say).toStartWith('Added Pancake picnic ');
    expect(body.say).toEndWith("It's on the wall.");
    expect(body.say).not.toContain('Undo');
    expect(h.google.inserts()).toHaveLength(1);
  });

  test('Pat does not name Undo for an add Google answered too late to have one, nor for an older add once a newer one is offered', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    // The insert lands at Google but its answer, and the check after it, are lost.
    h.google.answer = (call, body) => {
      if (call.method === 'POST' && call.url === EVENTS) {
        h.google.events.set(String(body!.id), { ...(body as Record<string, unknown>), id: String(body!.id), status: 'confirmed', etag: '"1"', updated: new Date().toISOString(), creator: { email: WALL_ACCOUNT } });
        return 'lost';
      }
      return call.url.includes('/events/') ? 'lost' : undefined;
    };
    const late = await (await h.say(spoken(17))).json();
    expect(late.state).toBe('not_sure');
    h.google.answer = () => undefined;
    setSystemTime(new Date(t0 + UNDO_ANSWERED_WITHIN_MS + 60_000));
    expect(await settleOne(h.app.db, raw(late.id))).toBe('saved');
    expect((await h.panel()).voice_add).toBeNull();
    // Home Assistant retries the same request: saved, and no Undo promised, since the wall will not draw one.
    const retried = await (await h.say(spoken(17))).json();
    expect(retried.state).toBe('saved');
    expect(retried.say).toEndWith("It's on the wall.");
    expect(retried.say).not.toContain('Undo');
    // Two fresh adds: the newer is the one the wall offers, so a retry of the older no longer names Undo.
    const older = await (await h.say(spoken(18, { title: 'Second picnic' }))).json();
    expect(older.say).toEndWith('you can tap Undo there.');
    const newer = await (await h.say(spoken(19, { title: 'Third picnic' }))).json();
    expect(newer.say).toEndWith('you can tap Undo there.');
    expect((await h.panel()).voice_add).toMatchObject({ id: newer.id });
    expect((await (await h.say(spoken(18, { title: 'Second picnic' }))).json()).say).not.toContain('Undo');
  });

  test('if two voice adds happen before a panel read, the older one is still offered once the newer one finishes its shown window', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    const older = await (await h.say(spoken(71, { title: 'First picnic' }))).json();
    setSystemTime(new Date(t0 + 1_000));
    const newer = await (await h.say(spoken(72, { title: 'Second picnic' }))).json();
    // First panel read offers newer; wall shows it and lets its 12 s window close.
    expect((await h.panel()).voice_add).toMatchObject({ id: newer.id });
    await h.shown(newer.id);
    setSystemTime(new Date(t0 + 1_000 + UNDO_SHOWN_MS + 1_000));
    // Older is still inside its 60 s unshown window, so the panel now offers older!
    expect((await h.panel()).voice_add).toMatchObject({ id: older.id });
    expect((await h.shown(older.id)).status).toBe(200);
    expect((await (await h.undo(older.id)).json()).state).toBe('removed');
  });
});

describe('the door reads an empty time as no time, and the cap counts voice (review S2, T1)', () => {
  test('start and end sent as null or "" are no time: all day, through the door too', async () => {
    const at = Date.now();
    for (const empty of [null, '']) {
      expect(readVoiceBody(spoken(1, { start: empty, end: empty }), at)).toMatchObject({ allDay: true, start: null, end: null, days: 1 });
      expect(readVoiceBody(spoken(1, { start: empty }), at)).toMatchObject({ allDay: true });
      expect(readVoiceBody(spoken(1, { end: empty }), at)).toMatchObject({ allDay: false, start: '09:00', end: '10:00' });
    }
    const h = voiceHouse();
    const res = await h.say(spoken(12, { start: null, end: '' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ state: 'saved', event: { all_day: true } });
    expect(body.say).not.toContain(' at ');
  });

  test('nine wall adds and one voice add fill the hour: the next voice add and the next wall add are both refused', async () => {
    const h = voiceHouse();
    for (let n = 1; n <= 9; n += 1) expect((await (await h.add(picnic(100 + n), { session: h.pin('Nora') })).json()).state).toBe('saved');
    expect((await (await h.say(spoken(200))).json()).state).toBe('saved');
    const capped = await h.say(spoken(201));
    expect(capped.status).toBe(429);
    expect((await capped.json()).say).toStartWith("I couldn't add that. The wall has added 10 events this hour.");
    expect((await h.add(picnic(110), { session: h.pin('Nora') })).status).toBe(429);
    expect(h.google.inserts()).toHaveLength(10);
  });
});

describe('Undo, the rest of the review (S1, S4, T3, T5, T6, T9, T10)', () => {
  test('five Undos after the window write no audit row, ask Google nothing, and still none once the write row is gone', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    const { id } = await (await h.say(spoken())).json();
    await h.shown(id);
    setSystemTime(new Date(t0 + UNDO_SHOWN_MS + 1));
    const audits = auditCount(h);
    const calls = h.google.calls.length;
    for (let i = 0; i < 5; i += 1) {
      const res = await h.undo(id);
      expect(res.status).toBe(409);
      expect((await res.json()).state).toBe('not_removed');
    }
    h.app.db.query('DELETE FROM calendar_wall_writes').run();
    expect((await h.undo(id)).status).toBe(409);
    expect(auditCount(h)).toBe(audits);
    expect(h.google.calls.length).toBe(calls);
    expect(h.mirror(raw(id))).toEqual({ title: 'Pancake picnic' });
  });

  test('a voice add Google answered late is on the calendar with no Undo; one settled in time is offered', async () => {
    const h = voiceHouse();
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    // The insert lands at Google but its answer, and the check after it, are lost.
    h.google.answer = (call, body) => {
      if (call.method === 'POST' && call.url === EVENTS) {
        h.google.events.set(String(body!.id), { ...(body as Record<string, unknown>), id: String(body!.id), status: 'confirmed', etag: '"1"', updated: new Date().toISOString(), creator: { email: WALL_ACCOUNT } });
        return 'lost';
      }
      return call.url.includes('/events/') ? 'lost' : undefined;
    };
    const late = await (await h.say(spoken(20))).json();
    const soon = await (await h.say(spoken(21, { title: 'Second picnic' }))).json();
    expect([late.state, soon.state]).toEqual(['not_sure', 'not_sure']);
    h.google.answer = () => undefined;
    setSystemTime(new Date(t0 + 20_000));
    expect(await settleOne(h.app.db, raw(soon.id))).toBe('saved');
    expect((await h.panel()).voice_add).toMatchObject({ id: soon.id });
    setSystemTime(new Date(t0 + UNDO_ANSWERED_WITHIN_MS + 60_000));
    expect(await settleOne(h.app.db, raw(late.id))).toBe('saved');
    expect(h.mirror(raw(late.id))).toEqual({ title: 'Pancake picnic' });
    expect((await h.panel()).voice_add).toBeNull();
    const before = h.google.calls.length;
    expect((await h.undo(late.id)).status).toBe(409);
    expect(h.google.calls.length).toBe(before);
    expect(h.mirror(raw(late.id))).toEqual({ title: 'Pancake picnic' });
  });

  test('with two voice adds open, Undo of the older removes the older and leaves the newer offered', async () => {
    const h = voiceHouse();
    const older = await (await h.say(spoken(30))).json();
    const newer = await (await h.say(spoken(31, { title: 'Second picnic' }))).json();
    const res = await h.undo(older.id);
    expect((await res.json()).state).toBe('removed');
    expect(h.deletes().map((c) => decodeURIComponent(c.url.slice(c.url.lastIndexOf('/') + 1)))).toEqual([raw(older.id)]);
    expect(h.mirror(raw(older.id))).toBeNull();
    expect(h.mirror(raw(newer.id))).toEqual({ title: 'Second picnic' });
    expect((await h.panel()).voice_add).toMatchObject({ id: newer.id });
  });

  test("the panel's voice_add carries exactly id, until and the event's twelve fields", async () => {
    const h = voiceHouse();
    await h.say(spoken());
    const offer = (await h.panel()).voice_add;
    expect(Object.keys(offer).sort()).toEqual(['event', 'id', 'until']);
    expect(Object.keys(offer.event).sort()).toEqual([
      'added_by', 'all_day', 'days', 'end', 'end_date', 'end_label', 'feed', 'id', 'start', 'start_date', 'start_label', 'title',
    ]);
    expect(Object.keys(offer.event.added_by)).toEqual(['name']);
  });

  test("Undo's never-shown window is longer than the wall's panel poll, so an add heard on another speaker still gets its Undo", () => {
    expect(VOICE_FRESH_MS).toBeGreaterThan(PANEL_POLL_MS + PANEL_READ_TIMEOUT_MS);
    // The server's shown window against the wall's own count (flow.ts), the count the card really runs, and its guard inside it.
    const drawn = { kind: 'open', offer: {} as never, drawnAt: 0 } as VoiceUndo;
    expect(secondsLeft(drawn, 0)).toBe(UNDO_SECONDS);
    expect(UNDO_SECONDS).toBe(10);
    expect(UNDO_SHOWN_MS).toBeGreaterThan(UNDO_SECONDS * 1000);
    expect(UNDO_GUARD_MS).toBeLessThan(UNDO_SECONDS * 1000);
  });

  test("Undo's failures, said at this door: Google down, changed on a phone, and the switch off; each audited as an Undo", async () => {
    const h = voiceHouse();
    const down = await (await h.say(spoken(40))).json();
    const phone = await (await h.say(spoken(41))).json();
    const off = await (await h.say(spoken(42))).json();
    h.google.answer = (call) => (call.method === 'GET' && call.url.endsWith(encodeURIComponent(raw(down.id))) ? 'lost' : undefined);
    expect(await (await h.undo(down.id)).json()).toMatchObject({ state: 'not_removed', words: 'Google did not answer, so nothing changed. Try again in a minute.' });
    h.google.answer = (call) => (call.method === 'DELETE' ? Response.json({ error: { code: 412 } }, { status: 412 }) : undefined);
    expect(await (await h.undo(phone.id)).json()).toMatchObject({ state: 'not_removed', words: 'It changed on a phone. Look again.' });
    h.google.answer = () => undefined;
    h.app.db.query('UPDATE calendar_wall_setting SET allow_adds = 0').run();
    const res = await h.undo(off.id);
    expect(res.status).toBe(409);
    expect((await res.json()).words).toBe('A parent has not turned on adding events at the wall.');
    for (const id of [down.id, phone.id, off.id]) expect(h.mirror(raw(id))).not.toBeNull();
    expect(h.deletes()).toHaveLength(1);
    const undos = h.actors().filter((r) => r.action === 'calendar.wall.undo').map((r) => JSON.parse(r.meta));
    expect(undos).toEqual([{ via: 'undo', outcome: 'changed_on_phone' }, { via: 'undo', outcome: 'switched_off' }]);
  });

  test("a Pat token minted wider or narrower than her two scopes is refused at this door, before anything is written", async () => {
    const h = voiceHouse();
    for (const scopes of [[...PAT_HOUSE_SCOPES, 'calendar:read'], ['calendar:write']]) {
      const token = mintToken(h.app.db, 'Pat house', scopes, h.pat);
      process.env.BURROW_PAT_TOKEN_ID = token.id;
      expect((await h.say(spoken(50), { bearer: token.token })).status).toBe(403);
    }
    expect(h.google.calls).toEqual([]);
    expect(h.wallRows()).toEqual([]);
    expect(h.actors()).toEqual([]);
  });
});

describe("the door's contract for Home Assistant is written down (review S2)", () => {
  test('docs/AGENT-API.md names the route beside dinner\'s door, the key rule, every status, no `say` on a refusal and the caller\'s timeout', () => {
    const doc = readFileSync(join(import.meta.dir, '..', 'docs', 'AGENT-API.md'), 'utf8');
    const at = doc.indexOf("### Pat's voice add — `POST /api/m/calendar/events/voice`");
    expect(at).toBeGreaterThan(doc.indexOf('`POST /dinner/voice`'));
    const section = doc.slice(at, doc.indexOf('\n---', at));
    expect(section.length).toBeGreaterThan(1500);
    expect(section).toContain('Unique per spoken request, and the same on every retry of that request.');
    expect(section).toContain('Never a conversation id');
    expect(section).toContain('counts as no time');
    for (const status of ['| 200 | `saved`', '| 200 | `not_saved`', '| 200 | `removed`', '| 202 | `not_sure`', '| 409 | `not_saved`', '| 429 | `not_saved`', '| 400, 403, 404 |']) {
      expect(section).toContain(status);
    }
    expect(section).toContain('**not** `say`');
    expect(section).toContain("**The caller's timeout must be above 35 s**");
    expect(section).toContain('take no PIN');
  });
});
