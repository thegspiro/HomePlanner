/**
 * Countdowns on the server (run ISA wall-kit F4, ISC-34 to
 * ISC-39, ISC-106, ISC-107): server/modules/calendar/countdowns.ts.
 *
 * Christmas Day and the family's birthdays count down by themselves, a guest's
 * never; a parent adds, removes and hides on a signed-in phone; Pat's own house
 * token adds by voice and gets words to say back; the count turns at the
 * house's midnight; a countdown is gone the day after its date; a birthday
 * never shows an age or a year; an event countdown stores the event's id and
 * never its title; the rows round-trip through calendar/countdowns.json.
 *
 * A made-up family, made-up titles and made-up days only.
 */
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, mintToken, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { PAT_HOUSE_SCOPES } from '../server/lib/pat.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import * as countdowns from '../server/modules/calendar/countdowns.ts';
import { ensureFeeds } from '../server/modules/calendar/feeds.ts';
import { calendar } from '../server/modules/calendar/index.ts';
import { RESERVED_MIGRATIONS } from '../server/modules/reserved-migrations.ts';
import { upsertDeck, upsertNote } from '../server/modules/scriptorium/index.ts';
import { contentDifferences } from '../server/restore-drill.ts';

const ZONE = 'America/Chicago';
const M = '/api/m/calendar';
/** Noon at the house, 2026-11-22. */
const NOON = Date.parse('2026-11-22T18:00:00Z');

const cleanups: Array<() => void> = [];
afterEach(() => {
  setSystemTime();
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function isolateEnv(vars: Record<string, string> = {}): void {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, ...vars });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
}

type Who = { name: string; username: string; role: 'admin' | 'member' | 'guest'; birthday?: string | null };
const FAMILY: Who[] = [
  { name: 'Ada Testkin', username: 'ada.testkin', role: 'admin', birthday: '1981-04-02' },
  { name: 'Bram Testkin', username: 'bram.testkin', role: 'admin', birthday: null },
  { name: 'Cora Testkin', username: 'cora.testkin', role: 'member', birthday: '2014-12-01' },
  { name: 'Dell Testkin', username: 'dell.testkin', role: 'member', birthday: null },
  { name: 'Fenna Testkin', username: 'fenna.testkin', role: 'member', birthday: '2016-02-29' },
  { name: 'Gus Visitor', username: 'gus.visitor', role: 'guest', birthday: '1970-12-03' },
  { name: 'Pat House', username: 'pat.house', role: 'guest', birthday: null },
];

function house(at = NOON, env: Record<string, string> = {}) {
  setSystemTime(new Date(at));
  isolateEnv(env);
  const app = createApp(':memory:');
  cleanups.push(() => app.db.close());
  const ids: Record<string, string> = {};
  FAMILY.forEach((who, index) => {
    const user = createUser(app.db, { ...who, auth_kind: 'password', glyph: 'x', sort: index });
    ids[who.name.split(' ')[0]!] = user.id;
  });
  setGrants(app.db, ids.Gus!, ['calendar']);
  setGrants(app.db, ids.Pat!, ['calendar']);
  ensureFeeds(app.db, at);
  const cookie = (who: string) => {
    const raw = rid('session');
    app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
      .run(sha256(raw), ids[who]!, new Date(at).toISOString(), '2100-01-01T00:00:00Z');
    return `${COOKIE}=${raw}`;
  };
  async function call(path: string, auth: { cookie?: string; bearer?: string; headers?: Record<string, string>; ip?: string }, init: { method?: string; body?: unknown } = {}) {
    const res = await app.fetch(new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers: {
        host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json',
        ...(auth.cookie ? { cookie: auth.cookie } : {}),
        ...(auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}),
        ...auth.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }), auth.ip);
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body };
  }
  /** One all-day event in the family mirror. */
  const event = (google: string, title: string, day: string, feed = 'family') => {
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    app.db.query(
      `INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
       VALUES (?, ?, ?, NULL, 1, NULL, NULL, ?, ?, ?)`,
    ).run(`${feed}:${google}`, feed, title, day, next, new Date(at).toISOString());
    return `${feed}:${google}`;
  };
  const panelAt = (instant: number) => countdowns.panelCountdowns({ db: app.db, userId: '', today: new Date(instant) })!;
  const panel = () => panelAt(Date.now());
  return { app, db: app.db, ids, cookie, call, event, panel, panelAt };
}

type House = ReturnType<typeof house>;
const labels = (list: { label: string; words: string }[]) => list.map(({ label, words }) => `${label} · ${words}`);
const dateRow = (h: House, name: string, day: string, by = 'Ada') =>
  h.db.query("INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES (?, 'date', NULL, ?, ?, ?, 'phone')")
    .run(rid('cd'), name, day, h.ids[by]!);

describe('the lane is on, through the seams the foundation cut', () => {
  test('its migration takes the name held for it, and the panel carries countdowns', async () => {
    const h = house();
    expect(countdowns.READY).toBe(true);
    expect(countdowns.MIGRATIONS.map((m) => m.name)).toEqual(['calendar/003_countdowns.sql']);
    expect(Object.keys(RESERVED_MIGRATIONS)).toContain('calendar/003_countdowns.sql');
    expect(calendar.migrations.map((m) => m.name)).toContain('calendar/003_countdowns.sql');
    const res = await h.app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42');
    expect((await res.json()).blocks.calendar.countdowns).toContainEqual({ id: 'christmas:2026-12-25', label: 'Christmas', date: '2026-12-25', days_left: 33, words: '33 days', auto: true });
  });
});

describe('countdowns that come by themselves (ISC-34)', () => {
  test('Christmas Day, a stored birthday and a birthday title count down by themselves', () => {
    const h = house();
    h.event('e1', "Dell's bday", '2026-12-05');
    expect(labels(h.panel())).toEqual(["Cora's birthday · 9 days", "Dell's birthday · 13 days", 'Christmas · 33 days']);
    expect(h.panel().every(({ auto }) => auto)).toBe(true);
  });

  test('the birthday words, as a whole word in any case, with a family member named', () => {
    const counts = ["Dell's birthday", 'dell BDAY', "Dell's b day", 'Birthday lunch for Dell', 'DELL B-DAY party', "Dell's birthdays"];
    const none = ["Dell's recital", 'Birthday planning', 'Bdayton trip with Dell', 'Abday for Dell', 'Dellbirthday'];
    for (const title of counts) {
      const h = house();
      h.event('t', title, '2026-12-10');
      expect(labels(h.panel()), title).toContain("Dell's birthday · 18 days");
    }
    for (const title of none) {
      const h = house();
      h.event('t', title, '2026-12-10');
      expect(labels(h.panel()).filter((line) => line.startsWith('Dell')), title).toEqual([]);
    }
  });

  test('a stored birthday and a title on the same day are one countdown; outside 60 days, none', () => {
    const h = house();
    h.event('cora', "Cora's 12th birthday", '2026-12-01');
    expect(labels(h.panel()).filter((line) => line.startsWith('Cora'))).toEqual(["Cora's birthday · 9 days"]);
    const far = house(Date.parse('2026-09-01T17:00:00Z'));
    expect(far.panel().map(({ id }) => id)).not.toContain('christmas:2026-12-25');
    expect(countdowns.AUTO_HORIZON_DAYS).toBe(60);
  });

  test('a multiday birthday event anchors its date and hide id to its start day so hiding Friday does not reappear on Saturday', async () => {
    const h = house(Date.parse('2026-12-03T18:00:00Z'));
    // Dell has a 2-day birthday event spanning Friday 2026-12-04 and Saturday 2026-12-05.
    h.db.query(
      `INSERT INTO calendar_events (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
       VALUES ('family:bday2d', 'family', ?, NULL, 1, NULL, NULL, '2026-12-04', '2026-12-06', ?)`,
    ).run("Dell's birthday weekend", new Date(NOON).toISOString());
    const thursday = h.panelAt(Date.parse('2026-12-03T18:00:00Z'));
    const dell = thursday.find((c) => c.label === "Dell's birthday")!;
    expect(dell).toMatchObject({ id: `birthday:${h.ids.Dell}:2026-12-04`, date: '2026-12-04' });

    // Hide Friday's birthday.
    const ada = { cookie: h.cookie('Ada') };
    setSystemTime(new Date(Date.parse('2026-12-04T18:00:00Z')));
    expect((await h.call(`${M}/countdowns/hidden/${encodeURIComponent(dell.id)}`, ada, { method: 'PUT' })).status).toBe(200);
    expect(h.panelAt(Date.parse('2026-12-04T18:00:00Z')).some((c) => c.label === "Dell's birthday")).toBe(false);
    // On Saturday 2026-12-05, it must NOT reappear under a Saturday date/id.
    expect(h.panelAt(Date.parse('2026-12-05T18:00:00Z')).some((c) => c.label === "Dell's birthday")).toBe(false);
  });

  test('a birthday on 29 February comes on the 28th in other years', () => {
    expect(countdowns.nextYearly('2027-01-10', '02-29')).toBe('2027-02-28');
    expect(countdowns.nextYearly('2027-03-01', '02-29')).toBe('2028-02-29');
    expect(countdowns.nextYearly('2026-12-25', '12-25')).toBe('2026-12-25');
    expect(countdowns.nextYearly('2026-12-26', '12-25')).toBe('2027-12-25');
    const h = house(Date.parse('2027-02-01T18:00:00Z'));
    expect(labels(h.panel())).toContain("Fenna's birthday · 27 days");
  });
});

describe('family only (ISC-107)', () => {
  test("a guest's stored birthday and a stranger's or a guest's birthday title never count down", () => {
    const h = house();
    h.event('g1', "Gus's birthday", '2026-12-04');
    h.event('g2', "Grandma's 80th birthday", '2026-12-06');
    h.event('g3', 'Birthday party', '2026-12-07');
    const list = h.panel();
    expect(labels(list)).toEqual(["Cora's birthday · 9 days", 'Christmas · 33 days']);
    expect(JSON.stringify(list)).not.toContain('Gus');
    // Gus's stored birthday (12-03) is inside the window, and still nothing.
    expect(list.some(({ date }) => date === '2026-12-03')).toBe(false);
  });

  test('a disabled family member counts down no longer', () => {
    const h = house();
    h.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date(NOON).toISOString(), h.ids.Cora!);
    expect(labels(h.panel())).toEqual(['Christmas · 33 days']);
  });
});

describe('a birthday shows no age or year (ISC-106)', () => {
  test('a titled birthday reads "<name>\'s birthday", whatever age or year its title holds', () => {
    for (const title of ["Dell's 8th birthday", 'Dell turns 9: birthday!', "Dell's birthday 2026", "Dell's ninth birthday", 'Dell 10 bday', "Dell's twenty-first birthday"]) {
      const h = house();
      h.event('t', title, '2026-12-10');
      const dell = h.panel().find(({ label }) => label.startsWith('Dell'));
      expect(dell?.label, title).toBe("Dell's birthday");
      // The only number on it is the time left.
      expect(`${dell!.label} ${dell!.words}`.match(/\d+/g), title).toEqual([String(dell!.days_left)]);
    }
  });

  test('a birthday typed or said with its day reads the same way, never with the age it was given (fix round, digest #11)', () => {
    const h = house();
    dateRow(h, "Dell's 8th birthday", '2026-12-10');
    dateRow(h, "Grandma's 80th birthday", '2026-12-11');
    dateRow(h, 'Week 3 of school', '2026-12-12');
    const shown = labels(h.panel());
    expect(shown).toContain("Dell's birthday · 18 days");
    expect(shown).toContain("Grandma's birthday · 19 days");
    expect(shown, 'a name that is no birthday keeps its numbers').toContain('Week 3 of school · 20 days');
    expect(shown.join(' ')).not.toMatch(/8th|80th/);
  });

  test('a stored birthday shows the days left and never the year it was', () => {
    const h = house();
    const cora = h.panel().find(({ label }) => label.startsWith('Cora'))!;
    expect(cora).toMatchObject({ label: "Cora's birthday", words: '9 days', date: '2026-12-01' });
    expect(JSON.stringify(h.panel())).not.toContain('2014');
  });

  test("any other birthday a parent picks loses its age: digits, ordinals, number words and 'turns'", () => {
    expect(countdowns.withoutAge("Grandma's 80th birthday")).toBe("Grandma's birthday");
    expect(countdowns.withoutAge('Uncle Rob turns sixty-five birthday party')).toBe('Uncle Rob birthday party');
    expect(countdowns.withoutAge("Nana's birthday (90)")).toBe("Nana's birthday");
    expect(countdowns.withoutAge('Birthday 2027')).toBe('Birthday');
    expect(countdowns.withoutAge('21')).toBe('A birthday');
  });
});

describe('the words (ISC-37)', () => {
  test('N days, Tomorrow and Today!', () => {
    expect([0, 1, 2, 4, 33, 366].map(countdowns.countdownWords)).toEqual(['Today!', 'Tomorrow', '2 days', '4 days', '33 days', '366 days']);
  });

  test('the panel holds every countdown coming, nearest first, the same name on the same day once', () => {
    const h = house();
    dateRow(h, 'Lake trip', '2026-11-23');
    dateRow(h, 'Christmas', '2026-12-25');
    dateRow(h, 'Ice skating', '2026-11-22');
    expect(labels(h.panel())).toEqual(['Ice skating · Today!', 'Lake trip · Tomorrow', "Cora's birthday · 9 days", 'Christmas · 33 days']);
    // The parent's Christmas stands in for the one that came by itself.
    expect(h.panel().find(({ label }) => label === 'Christmas')!.auto).toBe(false);
  });
});

describe('gone after its date (ISC-38)', () => {
  test('a countdown shows on its day and is gone the next', () => {
    const h = house();
    dateRow(h, 'Lake trip', '2026-11-25');
    const day = (iso: string) => labels(h.panelAt(Date.parse(iso))).filter((line) => line.startsWith('Lake'));
    expect(day('2026-11-26T05:59:00Z')).toEqual(['Lake trip · Today!']); // 23:59 on the 25th
    expect(day('2026-11-26T06:01:00Z')).toEqual([]); // 00:01 on the 26th
  });

  test('a write drops the countdowns gone by, and the hides of days gone by', async () => {
    const h = house();
    dateRow(h, 'Old trip', '2026-11-20');
    h.db.query("INSERT INTO calendar_countdown_hidden (kind, person_id, day, hidden_by) VALUES ('christmas', NULL, '2025-12-25', ?)").run(h.ids.Ada!);
    const res = await h.call(`${M}/countdowns`, { cookie: h.cookie('Ada') }, { method: 'POST', body: { name: 'Lake trip', day: '2026-11-30' } });
    expect(res.status).toBe(200);
    expect(h.db.query('SELECT name FROM calendar_countdowns').all()).toEqual([{ name: 'Lake trip' }]);
    expect(h.db.query('SELECT COUNT(*) AS n FROM calendar_countdown_hidden').get()).toEqual({ n: 0 });
  });

  test('an event countdown follows its event, and goes when the mirror no longer holds it', () => {
    const h = house();
    const id = h.event('trip', 'Pancake picnic', '2026-11-28');
    h.db.query("INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES (?, 'event', ?, NULL, '2026-11-28', ?, 'phone')").run(rid('cd'), id, h.ids.Ada!);
    expect(labels(h.panel())).toContain('Pancake picnic · 6 days');
    h.db.query("UPDATE calendar_events SET start_date = '2026-11-29', end_date = '2026-11-30' WHERE id = ?").run(id);
    expect(labels(h.panel())).toContain('Pancake picnic · 7 days');
    h.db.query('DELETE FROM calendar_events WHERE id = ?').run(id);
    expect(labels(h.panel()).some((line) => line.startsWith('Pancake'))).toBe(false);
  });
});

describe('the count turns at the house\'s midnight (ISC-39)', () => {
  const at = (h: House, iso: string, name: string) => labels(h.panelAt(Date.parse(iso))).find((line) => line.startsWith(name));

  test('23:59 and 00:01 America/Chicago', () => {
    const h = house();
    expect(at(h, '2026-12-24T05:59:00Z', 'Christmas')).toBe('Christmas · 2 days'); // 23:59 on the 23rd
    expect(at(h, '2026-12-24T06:01:00Z', 'Christmas')).toBe('Christmas · Tomorrow'); // 00:01 on the 24th
    expect(at(h, '2026-12-25T05:59:00Z', 'Christmas')).toBe('Christmas · Tomorrow');
    expect(at(h, '2026-12-25T06:01:00Z', 'Christmas')).toBe('Christmas · Today!');
    // Not UTC's midnight: at 18:01 house time on the 24th it is still the 24th.
    expect(at(h, '2026-12-25T00:01:00Z', 'Christmas')).toBe('Christmas · Tomorrow');
  });

  test('across the spring clock change of 2027 (14 March, 02:00 CST to 03:00 CDT)', () => {
    const h = house();
    dateRow(h, 'Spring day', '2027-03-15');
    expect(at(h, '2027-03-14T05:59:00Z', 'Spring')).toBe('Spring day · 2 days'); // 23:59 CST on the 13th
    expect(at(h, '2027-03-14T06:01:00Z', 'Spring')).toBe('Spring day · Tomorrow'); // 00:01 CST on the 14th
    expect(at(h, '2027-03-15T04:59:00Z', 'Spring')).toBe('Spring day · Tomorrow'); // 23:59 CDT on the 14th
    expect(at(h, '2027-03-15T05:01:00Z', 'Spring')).toBe('Spring day · Today!'); // 00:01 CDT on the 15th
  });

  test('across the autumn clock change of 2027 (7 November, 02:00 CDT to 01:00 CST)', () => {
    const h = house();
    dateRow(h, 'Fall day', '2027-11-08');
    expect(at(h, '2027-11-07T04:59:00Z', 'Fall')).toBe('Fall day · 2 days'); // 23:59 CDT on the 6th
    expect(at(h, '2027-11-07T05:01:00Z', 'Fall')).toBe('Fall day · Tomorrow'); // 00:01 CDT on the 7th
    expect(at(h, '2027-11-08T05:59:00Z', 'Fall')).toBe('Fall day · Tomorrow'); // 23:59 CST on the 7th
    expect(at(h, '2027-11-08T06:01:00Z', 'Fall')).toBe('Fall day · Today!'); // 00:01 CST on the 8th
  });
});

describe('a parent picks on a phone (ISC-35)', () => {
  test('a parent adds a name and a day, and an event, removes one, and hides and shows one that came by itself', async () => {
    const h = house();
    const ada = { cookie: h.cookie('Ada') };
    const picnic = h.event('picnic', 'Pancake picnic', '2026-11-28');

    let res = await h.call(`${M}/countdowns`, ada);
    expect(res.status).toBe(200);
    expect(res.body.today).toBe('2026-11-22');
    expect(res.body.events).toEqual([{ id: picnic, title: 'Pancake picnic', date: '2026-11-28' }]);

    res = await h.call(`${M}/countdowns`, ada, { method: 'POST', body: { name: 'Lake trip', day: '2026-12-12' } });
    expect(res.status).toBe(200);
    expect(res.body.countdowns.find((row: any) => row.label === 'Lake trip')).toMatchObject({ words: '20 days', auto: false, hidden: false, added_by: 'Ada Testkin', via: 'phone' });

    res = await h.call(`${M}/countdowns`, ada, { method: 'POST', body: { event: picnic } });
    expect(res.body.countdowns.find((row: any) => row.label === 'Pancake picnic')).toMatchObject({ words: '6 days', auto: false });
    expect(res.body.events).toEqual([]);
    // The event countdown holds the event's id and never its title.
    expect(JSON.stringify(h.db.query('SELECT * FROM calendar_countdowns').all())).not.toContain('Pancake');
    // Added twice is added once.
    await h.call(`${M}/countdowns`, ada, { method: 'POST', body: { event: picnic } });
    expect(h.db.query('SELECT COUNT(*) AS n FROM calendar_countdowns').get()).toEqual({ n: 2 });

    const lake = res.body.countdowns.find((row: any) => row.label === 'Lake trip').id;
    res = await h.call(`${M}/countdowns/${lake}`, ada, { method: 'DELETE' });
    expect(res.body.countdowns.some((row: any) => row.label === 'Lake trip')).toBe(false);

    res = await h.call(`${M}/countdowns/hidden/${encodeURIComponent('christmas:2026-12-25')}`, ada, { method: 'PUT' });
    expect(res.body.countdowns.find((row: any) => row.label === 'Christmas')).toMatchObject({ hidden: true, auto: true, added_by: null });
    expect(labels(h.panel())).toEqual(['Pancake picnic · 6 days', "Cora's birthday · 9 days"]);
    res = await h.call(`${M}/countdowns/hidden/${encodeURIComponent('christmas:2026-12-25')}`, ada, { method: 'DELETE' });
    expect(res.body.countdowns.find((row: any) => row.label === 'Christmas').hidden).toBe(false);
    expect(labels(h.panel())).toContain('Christmas · 33 days');

    // Every change is audited, naming no title, name or day.
    const rows = h.db.query<{ action: string; target: string | null; meta: string | null }, []>("SELECT action, target, meta FROM audit_log WHERE action LIKE 'calendar.countdown.%' ORDER BY id").all();
    expect(rows.map(({ action }) => action)).toEqual(['calendar.countdown.add', 'calendar.countdown.add', 'calendar.countdown.remove', 'calendar.countdown.hide', 'calendar.countdown.show']);
    expect(JSON.stringify(rows)).not.toMatch(/Lake|Pancake|Christmas|2026-|Cora/);
  });

  test('a hidden birthday stays hidden, and an id that came by itself is not removed like an added one', async () => {
    const h = house();
    const ada = { cookie: h.cookie('Ada') };
    const id = `birthday:${h.ids.Cora}:2026-12-01`;
    let res = await h.call(`${M}/countdowns/hidden/${encodeURIComponent(id)}`, ada, { method: 'PUT' });
    expect(res.status).toBe(200);
    expect(labels(h.panel())).toEqual(['Christmas · 33 days']);
    expect((await h.call(`${M}/countdowns/${encodeURIComponent(id)}`, ada, { method: 'DELETE' })).status).toBe(404);
    expect((await h.call(`${M}/countdowns/hidden/${encodeURIComponent(`birthday:${h.ids.Gus}:2026-12-03`)}`, ada, { method: 'PUT' })).status).toBe(404);
    expect((await h.call(`${M}/countdowns/hidden/christmas%3A2027-12-25`, ada, { method: 'PUT' })).status).toBe(404);
  });

  test('a child, a guest and an agent without the keeper scope are refused; a parent\'s agent with it is not', async () => {
    const h = house();
    const body = { name: 'Lake trip', day: '2026-12-12' };
    for (const auth of [{ cookie: h.cookie('Cora') }, { cookie: h.cookie('Gus') }, { bearer: mintToken(h.db, 'Ada helper', ['calendar:read', 'calendar:write'], h.ids.Ada).token }]) {
      expect((await h.call(`${M}/countdowns`, auth)).status).toBe(403);
      expect((await h.call(`${M}/countdowns`, auth, { method: 'POST', body })).status).toBe(403);
    }
    const keeper = mintToken(h.db, 'Ada keeper', ['calendar:read', 'calendar:write', 'calendar:keeper'], h.ids.Ada).token;
    const res = await h.call(`${M}/countdowns`, { bearer: keeper }, { method: 'POST', body });
    expect(res.status).toBe(200);
    expect(h.db.query('SELECT COUNT(*) AS n FROM calendar_countdowns').get()).toEqual({ n: 1 });
  });

  test('a day gone by, past 366 days, an emoji, a long or blank name, and an event not coming are refused', async () => {
    const h = house();
    const ada = { cookie: h.cookie('Ada') };
    const old = h.event('old', 'Old fair', '2026-11-01');
    const tries: [unknown, number][] = [
      [{ name: 'Lake trip', day: '2026-11-21' }, 400],
      [{ name: 'Lake trip', day: '2027-11-24' }, 400],
      [{ name: 'Lake trip', day: '2026-02-30' }, 400],
      [{ name: 'Lake trip \u{1F3D6}', day: '2026-12-12' }, 400],
      [{ name: 'x'.repeat(41), day: '2026-12-12' }, 400],
      [{ name: '   ', day: '2026-12-12' }, 400],
      [{ name: 'Two\nlines', day: '2026-12-12' }, 400],
      [{ event: old }, 404],
      [{ event: 'family:nothing' }, 404],
      [{ event: old, name: 'x', day: '2026-12-12' }, 400],
      [[], 400],
    ];
    for (const [body, status] of tries) expect((await h.call(`${M}/countdowns`, ada, { method: 'POST', body })).status, JSON.stringify(body)).toBe(status);
    expect(h.db.query('SELECT COUNT(*) AS n FROM calendar_countdowns').get()).toEqual({ n: 0 });
    expect((await h.call(`${M}/countdowns`, ada, { method: 'POST', body: { name: 'Lake trip', day: '2027-11-23' } })).status).toBe(200);
  });
});

describe("Pat's door (ISC-36)", () => {
  // The one gate for Pat's voice doors (server/lib/pat.ts): her named token, her house account, the wall's
  // networks, her exact scopes. Home Assistant calls from the house network, made up here as 192.0.2.0/24.
  const HOUSE_IP = '192.0.2.20';
  const PAT_ENV = (tokenId: string) => ({ BURROW_PAT_TOKEN_ID: tokenId, BURROW_PAT_USERNAME: 'pat.house', BURROW_WALL_NETS: '192.0.2.0/24' });

  function withPat(at = NOON) {
    const h = house(at);
    setGrants(h.db, h.ids.Pat!, ['calendar', 'grocery']);
    const pat = mintToken(h.db, 'Pat house', [...PAT_HOUSE_SCOPES], h.ids.Pat);
    Object.assign(process.env, PAT_ENV(pat.id));
    const say = (body: unknown, auth: { bearer?: string; cookie?: string; headers?: Record<string, string>; ip?: string } = { bearer: pat.token }) =>
      h.call(`${M}/countdowns/voice`, { ip: HOUSE_IP, ...auth }, { method: 'POST', body });
    return { ...h, pat, say };
  }

  test('Pat adds a name with its day, says it back, and a second ask adds nothing', async () => {
    const h = withPat();
    let res = await h.say({ name: 'Lake trip', day: '2026-12-12' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: true, said: 'Counting down to Lake trip, 20 days to go.', countdown: { label: 'Lake trip', words: '20 days', auto: false } });
    res = await h.say({ name: 'lake trip', day: '2026-12-12' });
    expect(res.body).toMatchObject({ added: false, said: 'Already counting down to Lake trip, 20 days to go.' });
    expect(h.db.query("SELECT via, added_by FROM calendar_countdowns").all()).toEqual([{ via: 'voice', added_by: h.ids.Pat }]);
    const audits = h.db.query<{ action: string; meta: string }, []>("SELECT action, meta FROM audit_log WHERE action = 'calendar.countdown.voice'").all();
    expect(audits).toEqual([{ action: 'calendar.countdown.voice', meta: '{"kind":"date"}' }]);
  });

  test('a named thing on the calendar, a birthday already counting, Christmas, and a name she cannot find', async () => {
    const h = withPat();
    h.event('recital', 'Piano recital', '2026-12-19');
    let res = await h.say({ name: 'the piano recital' });
    expect(res.body).toMatchObject({ added: true, said: 'Counting down to Piano recital, 27 days to go.' });
    expect(h.db.query('SELECT kind, name FROM calendar_countdowns').all()).toEqual([{ kind: 'event', name: null }]);
    res = await h.say({ name: "Cora's birthday" });
    expect(res.body).toMatchObject({ added: false, said: "Already counting down to Cora's birthday, 9 days to go." });
    res = await h.say({ name: 'Christmas' });
    expect(res.body).toMatchObject({ added: false, said: 'Already counting down to Christmas, 33 days to go.' });
    res = await h.say({ name: 'Moon landing' });
    expect(res.status).toBe(404);
    expect(res.body.message).toContain("I couldn't find Moon landing on the calendar");
    expect(h.db.query('SELECT COUNT(*) AS n FROM calendar_countdowns').get()).toEqual({ n: 1 });
  });

  test("Christmas beyond the window, today and tomorrow, in Pat's words", async () => {
    const h = withPat(Date.parse('2026-09-01T17:00:00Z'));
    expect((await h.say({ name: 'christmas day' })).body).toMatchObject({ added: true, said: 'Counting down to Christmas, 115 days to go.' });
    expect((await h.say({ name: 'Bake day', day: '2026-09-01' })).body.said).toBe("Counting down to Bake day, it's today!");
    expect((await h.say({ name: 'Swim day', day: '2026-09-02' })).body.said).toBe("Counting down to Swim day, it's tomorrow.");
  });

  test('only Pat\'s own named house token: closed while unset, and never the public door, a parent, or another token', async () => {
    const h = withPat();
    const body = { name: 'Lake trip', day: '2026-12-12' };
    expect((await h.say(body, { bearer: h.pat.token, headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(404);
    expect((await h.say(body, { cookie: h.cookie('Ada') })).status).toBe(403);
    const other = mintToken(h.db, 'Gus helper', ['calendar:read', 'calendar:write'], h.ids.Gus).token;
    expect((await h.say(body, { bearer: other })).status).toBe(403);
    const parentAgent = mintToken(h.db, 'Ada keeper', ['calendar:read', 'calendar:write', 'calendar:keeper'], h.ids.Ada).token;
    expect((await h.say(body, { bearer: parentAgent })).status).toBe(403);
    // The right token id on another account, or a renamed house account, is refused.
    process.env.BURROW_PAT_USERNAME = 'someone.else';
    expect((await h.say(body)).status).toBe(403);
    delete process.env.BURROW_PAT_USERNAME;
    expect((await h.say(body)).status).toBe(403);
    process.env.BURROW_PAT_USERNAME = 'pat.house';
    delete process.env.BURROW_PAT_TOKEN_ID;
    expect((await h.say(body)).status).toBe(403);
    process.env.BURROW_PAT_TOKEN_ID = h.pat.id;
    // Outside the wall's own networks, or with those unset, the door is shut to Pat too.
    expect((await h.say(body, { bearer: h.pat.token, ip: '198.51.100.204' })).status).toBe(403);
    delete process.env.BURROW_WALL_NETS;
    expect((await h.say(body)).status).toBe(403);
    process.env.BURROW_WALL_NETS = '192.0.2.0/24';
    expect(h.db.query('SELECT COUNT(*) AS n FROM calendar_countdowns').get()).toEqual({ n: 0 });
    expect((await h.say(body)).status).toBe(200);
  });

  test('Pat never returns 404 after committing a duplicate label+date, and voicePlan prefers exact normalized match over partial containment', async () => {
    const h = withPat();
    // 1. Existing countdown with age-stripped label "Dell's birthday" on 2026-12-10, whose id sorts before any new rid('cd').
    h.db.query("INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES ('cd_00000000000000000000', 'date', NULL, ?, '2026-12-10', ?, 'phone')")
      .run("Dell's 8th birthday", h.ids.Ada!);
    // Pat adds "Dell's birthday" on 2026-12-10 (same rendered label+date, different raw name -> inserts new row).
    const dup = await h.say({ name: "Dell's birthday", day: '2026-12-10' });
    expect(dup.status).toBe(200);
    expect(dup.body).toMatchObject({ added: true, countdown: { label: "Dell's birthday", date: '2026-12-10' } });

    // 2. Earlier event "School play rehearsal" (11-28) and later exact event "School play" (12-05).
    h.event('rehearsal', 'School play rehearsal', '2026-11-28');
    h.event('play', 'School play', '2026-12-05');
    const exact = await h.say({ name: 'the school play' });
    expect(exact.status).toBe(200);
    expect(exact.body).toMatchObject({ added: true, countdown: { label: 'School play', date: '2026-12-05' } });

    // Even when "School play rehearsal" is ALREADY counting down, asking for "School play" matches the exact calendar event.
    h.event('concert-reh', 'Band concert rehearsal', '2026-11-29');
    h.event('concert', 'Band concert', '2026-12-08');
    await h.say({ name: 'Band concert rehearsal' });
    const exactOverShown = await h.say({ name: 'Band concert' });
    expect(exactOverShown.status).toBe(200);
    expect(exactOverShown.body).toMatchObject({ added: true, countdown: { label: 'Band concert', date: '2026-12-08' } });
  });
});

describe('the export round trip', () => {
  async function filled() {
    const h = house();
    const ada = { cookie: h.cookie('Ada') };
    const picnic = h.event('picnic', 'Pancake picnic', '2026-11-28');
    await h.call(`${M}/countdowns`, ada, { method: 'POST', body: { name: 'Lake trip', day: '2026-12-12' } });
    await h.call(`${M}/countdowns`, ada, { method: 'POST', body: { event: picnic } });
    await h.call(`${M}/countdowns/hidden/${encodeURIComponent(`birthday:${h.ids.Cora}:2026-12-01`)}`, ada, { method: 'PUT' });
    return h;
  }
  const dump = (h: House) => ({
    countdowns: h.db.query('SELECT id, kind, event_id, name, day, added_by, via FROM calendar_countdowns ORDER BY id').all(),
    hidden: h.db.query('SELECT kind, person_id, day, hidden_by FROM calendar_countdown_hidden ORDER BY day').all(),
  });

  test('calendar/countdowns.json holds the rows by username, never a title or a clock time, and restores them', async () => {
    const h = await filled();
    const files = calendar.exportContent(h.db, new TextNormalization());
    expect(files.map(({ path }) => path)).toEqual(['calendar/countdowns.json']);
    const text = files[0]!.content!;
    expect(text).not.toContain('Pancake');
    expect(text).not.toMatch(/T\d{2}:\d{2}/);
    expect(text).toContain('"added_by": "ada.testkin"');
    expect(text).toContain('"person": "cora.testkin"');

    const fresh = house();
    fresh.event('picnic', 'Pancake picnic', '2026-11-28');
    calendar.restore!(fresh.db, files, peopleInDb(fresh.db), new TextNormalization());
    expect(dump(fresh)).toEqual(dump(h));
    expect(labels(fresh.panel())).toEqual(labels(h.panel()));
  });

  test('the restore drill compares both tables column by column: a changed, a lost or a moved row is named', async () => {
    const h = await filled();
    const fresh = house();
    // The drill reads every family's decks, notes and people first; a made-up deck on both sides.
    for (const db of [h.db, fresh.db]) upsertNote(db, upsertDeck(db, 'Made-up deck'), { prompt: 'Made-up prompt', text: 'Made-up answer' });
    calendar.restore!(fresh.db, calendar.exportContent(h.db, new TextNormalization()), peopleInDb(fresh.db), new TextNormalization());
    const named = () => contentDifferences(h.db, fresh.db).filter((line) => line.startsWith('calendar_countdown'));
    // The drill reads people by name, never by id.
    expect(named()).toEqual([]);
    // The same number of rows, with a changed name and a changed adder: each is named by the countdown's own id.
    const date = fresh.db.query<{ id: string }, []>("SELECT id FROM calendar_countdowns WHERE kind = 'date'").get()!.id;
    const event = fresh.db.query<{ id: string }, []>("SELECT id FROM calendar_countdowns WHERE kind = 'event'").get()!.id;
    fresh.db.query('UPDATE calendar_countdowns SET name = ? WHERE id = ?').run('Made-up other trip', date);
    fresh.db.query('UPDATE calendar_countdowns SET added_by = ? WHERE id = ?').run(fresh.ids.Bram!, event);
    let lines = named();
    expect(lines, 'both changed rows are named').toHaveLength(2);
    expect(lines.find((line) => line.startsWith(`calendar_countdowns ${date}: name`))).toBeDefined();
    expect(lines.find((line) => line.startsWith(`calendar_countdowns ${event}: added_by`))).toContain('Bram Testkin');
    // A hide moved to another person, same count: the old one is the live side's only, the new one the restored side's.
    fresh.db.query("UPDATE calendar_countdown_hidden SET person_id = ? WHERE kind = 'birthday'").run(fresh.ids.Fenna!);
    lines = named().filter((line) => line.startsWith('calendar_countdown_hidden'));
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).toContain('Cora Testkin');
    expect(lines.join('\n')).toContain('Fenna Testkin');
    expect(lines.join('\n')).toMatch(/live only[\s\S]*restored only/);
    // A lost countdown is named too.
    fresh.db.query('DELETE FROM calendar_countdowns WHERE id = ?').run(date);
    expect(named().filter((line) => line.startsWith(`calendar_countdowns ${date}`))).toEqual([`calendar_countdowns ${date}: live only`]);
  });

  test('a house with no countdown and no hide writes no file', () => {
    const h = house();
    expect(calendar.exportContent(h.db, new TextNormalization())).toEqual([]);
  });

  test('a file no one could have made is refused, and writes nothing', async () => {
    const h = await filled();
    const good = JSON.parse(calendar.exportContent(h.db, new TextNormalization())[0]!.content!);
    const bad: [string, (file: any) => void][] = [
      ['an extra key', (f) => { f.extra = 1; }],
      ['a countdown without an id of its own', (f) => { f.countdowns[1].id = f.countdowns[0].id; }],
      ['an emoji name', (f) => { f.countdowns.find((c: any) => c.kind === 'date').name = 'Lake \u{1F3D6}'; }],
      ['a title where an event id goes', (f) => { f.countdowns.find((c: any) => c.kind === 'event').name = 'Pancake picnic'; }],
      ['a phone add by no one', (f) => { f.countdowns[0].added_by = 'nobody.testkin'; }],
      ['a hide by no one', (f) => { f.hidden[0].hidden_by = 'nobody.testkin'; }],
      ['no such day', (f) => { f.countdowns[0].day = '2026-13-01'; }],
    ];
    // A role is checked when a row is written, never on restore: a parent may change someone's role after, and the
    // export the house wrote then must still restore (fix round, digest #12). Each of these was refused before.
    const renamed: [string, (file: any) => void][] = [
      ['a phone add by someone now a child', (f) => { f.countdowns[0].added_by = 'cora.testkin'; }],
      ['a birthday hidden of someone now a guest', (f) => { f.hidden[0].person = 'gus.visitor'; }],
      ['a hide by someone now a child', (f) => { f.hidden[0].hidden_by = 'dell.testkin'; }],
    ];
    for (const [what, change] of renamed) {
      const fresh = house();
      const file = structuredClone(good);
      change(file);
      calendar.restore!(fresh.db, [{ path: 'calendar/countdowns.json', content: JSON.stringify(file) }], peopleInDb(fresh.db), new TextNormalization());
      expect(dump(fresh).countdowns.length + dump(fresh).hidden.length, what).toBe(good.countdowns.length + good.hidden.length);
    }
    for (const [what, spoil] of bad) {
      const fresh = house();
      const file = structuredClone(good);
      spoil(file);
      expect(() => calendar.restore!(fresh.db, [{ path: 'calendar/countdowns.json', content: JSON.stringify(file) }], peopleInDb(fresh.db), new TextNormalization()), what).toThrow(/calendar\/countdowns\.json/);
      expect(dump(fresh), what).toEqual({ countdowns: [], hidden: [] });
    }
  });
});
