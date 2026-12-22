/** Signing in to Google and choosing calendars on the Connections page (design 2026-12-21, sections 2, 3, 7 and 9), through the real admin routes. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE, mintToken } from '../server/auth.ts';
import { isCalendarDemo } from '../server/demo/index.ts';
import { sha256 } from '../server/lib/ids.ts';
import { ACCOUNT_KEY, SIGN_IN_MS, finishSignIn, startSignIn } from '../server/modules/calendar/connect.ts';
import { SIGN_IN_STOPPED, feedRow, viewFeeds } from '../server/modules/calendar/feeds.ts';
import { READONLY_SCOPE, resetCalendarFetch, setCalendarFetch } from '../server/modules/calendar/google.ts';
import { READ_KEY } from '../server/modules/calendar/sources.ts';
import { startCalendar, tick } from '../server/modules/calendar/sync.ts';
import { isStandaloneCalendar } from '../server/modules/calendar/write/add.ts';
import { openSecret } from '../server/secrets.ts';
import { seedUsers, userId } from '../server/seed.ts';
import type { AdminCalendarChoices, AdminCalendarSignIn, AdminConnection, AdminConnections } from '../client/src/api.ts';

const HOUSE = 'house@example.com';
const JOINT = 'joint-calendar@example.com';
const CLUB = 'club-calendar@example.com';
const HOLIDAYS = 'en.usa#holiday@group.v.calendar.google.com';
const CODE = '4/one-time-code';
const isSetting = (name: string) => /^(HOUSE_CALENDAR|WORK_CALENDAR|BURROW_CAL)_|^BURROW_(SECRET_KEY|DEMO_MODE)$/.test(name);
let saved: [string, string | undefined][] = [];

beforeEach(() => {
  saved = Object.entries(process.env).filter(([name]) => isSetting(name));
  for (const [name] of saved) delete process.env[name];
  Object.assign(process.env, {
    BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: 'ab'.repeat(32),
    HOUSE_CALENDAR_CLIENT_ID: 'client-id', HOUSE_CALENDAR_CLIENT_SECRET: 'the-client-secret',
  });
});
afterEach(() => {
  for (const name of Object.keys(process.env)) if (isSetting(name)) delete process.env[name];
  for (const [name, value] of saved) process.env[name] = value;
  resetCalendarFetch();
});

type Google = {
  account: string; scope: string; refused: boolean; missing: Set<string>; roles: Record<string, string>;
  /** Every token request's fields, in order. */
  asked: URLSearchParams[];
  /** Runs while a calendar's events are being answered. */
  during: ((id: string) => void) | null;
};
/** Google as the house account sees it. The refresh token names the account, as the real one belongs to it. */
function google(over: Partial<Google> = {}): Google {
  const state: Google = {
    account: HOUSE, scope: READONLY_SCOPE, refused: false, missing: new Set(), asked: [], during: null,
    roles: { [HOUSE]: 'owner', [JOINT]: 'reader', [CLUB]: 'writer', [HOLIDAYS]: 'reader', 'busy@example.com': 'freeBusyReader' }, ...over,
  };
  setCalendarFetch(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/token') {
      const sent = new URLSearchParams(String(init?.body));
      state.asked.push(sent);
      if (state.refused) return Response.json({ error: 'invalid_grant', error_description: `bad ${sent.get('code') ?? ''}` }, { status: 400 });
      return Response.json({ access_token: 'access-token', refresh_token: `refresh-token-of-${state.account}`, scope: state.scope });
    }
    if (url.pathname.endsWith('/calendars/primary')) return Response.json({ id: state.account });
    if (url.pathname.endsWith('/calendarList')) {
      return Response.json({ items: Object.entries(state.roles).map(([id, accessRole]) => ({ id, accessRole, summary: `Name of ${id.split('@')[0]}` })) });
    }
    const id = decodeURIComponent(/calendars\/([^/]+)\/events/.exec(url.pathname)![1]!);
    state.during?.(id);
    if (state.missing.has(id)) return Response.json({}, { status: 404 });
    if (/\/events\/./.test(url.pathname)) return Response.json({}, { status: 404 });
    const day = new Date().toISOString().slice(0, 10);
    return Response.json({ items: [{ id: `on-${id.split('@')[0]}`, summary: `On ${id}`, start: { date: day }, end: { date: day } }] });
  });
  return state;
}

type App = ReturnType<typeof createApp> & { cookie: string };
function cookieFor(db: App['db'], name: string): string {
  const raw = crypto.randomUUID();
  db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId(name), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString(), 'connect-test');
  return `${COOKIE}=${raw}`;
}
function app(): App {
  const made = createApp(':memory:');
  seedUsers(made.db);
  return Object.assign(made, { cookie: cookieFor(made.db, 'Alex') });
}
async function ask(a: App, method: string, path: string, body?: unknown, headers: Record<string, string> = { cookie: a.cookie }): Promise<Response> {
  return a.fetch(new Request(`http://burrow.test/api/admin/connections${path}`, {
    method, headers: { 'content-type': 'application/json', origin: 'http://burrow.test', host: 'burrow.test', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
}
async function ok<T>(response: Promise<Response>): Promise<T> {
  const answer = await response;
  if (answer.status !== 200) throw new Error(`${answer.status} ${await answer.text()}`);
  return await answer.json() as T;
}
const link = async (a: App) => new URL((await ok<{ url: string }>(ask(a, 'POST', '/calendar/sign-in'))).url);
const landed = (url: URL, extra = `code=${encodeURIComponent(CODE)}`) => `http://127.0.0.1:8788/?state=${url.searchParams.get('state')}&${extra}`;
const paste = (a: App, address: string) => ok<AdminCalendarSignIn>(ask(a, 'PUT', '/calendar/sign-in', { address }));
const signIn = async (a: App) => paste(a, landed(await link(a)));
const card = async (a: App): Promise<AdminConnection> => (await ok<AdminConnections>(ask(a, 'GET', ''))).connections.find(({ id }) => id === 'calendar')!;
const pick = (google_id: string, name: string, over: object = {}) => ({ google_id, name, color: 'green', people: [], ...over });
const choose = (a: App, house: string, ...calendars: object[]) => ask(a, 'PUT', '/calendar/calendars', { house, calendars });
const events = (a: App) => a.db.query<{ id: string }, []>('SELECT id FROM calendar_events ORDER BY id').all().map(({ id }) => id);
const sources = (a: App) => a.db.query<{ id: string; google_id: string }, []>('SELECT id, google_id FROM calendar_sources ORDER BY position').all();

describe('signing in', () => {
  test('asks Google only to see calendars, with a state and a PKCE challenge', async () => {
    const url = await link(app());
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(READONLY_SCOPE);
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8788');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')!.length).toBeGreaterThanOrEqual(32);
    expect(url.href).not.toContain('the-client-secret');
  });

  test('seals the sign-in, and a pasted address works once', async () => {
    const a = app();
    const g = google();
    const address = landed(await link(a));
    expect(await paste(a, address)).toEqual({ state: 'signed_in', account: HOUSE });
    expect(g.asked[0]!.get('code')).toBe(CODE);
    expect(g.asked[0]!.get('code_verifier')!.length).toBeGreaterThanOrEqual(43);
    expect(await openSecret(a.db, READ_KEY)).toBe(`refresh-token-of-${HOUSE}`);
    expect(await paste(a, address)).toMatchObject({ state: 'start', title: 'That sign-in has expired' });
    expect(g.asked).toHaveLength(1);
    const shown = await card(a);
    expect(shown.state).toBe('waiting');
    expect(shown.page).toMatchObject({ signed_in: true, account: HOUSE, calendars: [], blocked: null });
  });

  test('refuses an address that is not the one Google sent, and lets the right one still work', async () => {
    const a = app();
    const g = google();
    const url = await link(a);
    for (const wrong of ['', 'not an address', 'https://127.0.0.1:8788/?code=x', `http://evil.example/?state=${url.searchParams.get('state')}&code=x`, 'http://127.0.0.1:8788/']) {
      expect(await paste(a, wrong)).toMatchObject({ state: 'paste' });
    }
    expect(await paste(a, 'http://127.0.0.1:8788/?state=forged&code=x')).toMatchObject({ state: 'paste', title: 'That address is from another sign-in' });
    expect(g.asked).toHaveLength(0);
    expect(await paste(a, landed(url))).toMatchObject({ state: 'signed_in' });
    expect((await ask(a, 'PUT', '/calendar/sign-in', { address: 'x', extra: 1 })).status).toBe(400);
  });

  test('belongs to the parent who started it', async () => {
    const a = app();
    google();
    const address = landed(await link(a));
    const sam = cookieFor(a.db, 'Sam');
    expect(await ok<AdminCalendarSignIn>(ask(a, 'PUT', '/calendar/sign-in', { address }, { cookie: sam }))).toMatchObject({ state: 'start' });
    expect(await paste(a, address)).toMatchObject({ state: 'signed_in' });
  });

  test('ends after ten minutes, and on Cancel', async () => {
    const a = app();
    const g = google();
    const user = { id: userId('Alex') } as never;
    const { url } = startSignIn(a.db, user, 1_000);
    expect(await finishSignIn(a.db, { kind: 'user', user } as never, user, landed(new URL(url)), 1_000 + SIGN_IN_MS)).toMatchObject({ state: 'start', title: 'That sign-in has expired' });
    const address = landed(await link(a));
    await ok(ask(a, 'DELETE', '/calendar/sign-in'));
    expect(await paste(a, address)).toMatchObject({ state: 'start' });
    expect(g.asked).toHaveLength(0);
  });

  test('stores nothing when consent is refused, Google refuses the code, or the grant could write', async () => {
    const a = app();
    const g = google();
    expect(await paste(a, landed(await link(a), 'error=access_denied'))).toMatchObject({ state: 'start', problem: 'The permission was not approved.' });
    g.refused = true;
    expect(await signIn(a)).toMatchObject({ state: 'start', title: 'Google refused the sign-in' });
    g.refused = false;
    g.scope = `${READONLY_SCOPE} https://www.googleapis.com/auth/calendar.events`;
    expect(await signIn(a)).toMatchObject({ state: 'start', title: 'That is not the permission The Burrow asked for' });
    expect(a.db.query('SELECT id FROM connection_secrets').all()).toEqual([]);
  });

  test('says what is missing from .env, and offers nothing while .env sets the house calendar', async () => {
    const a = app();
    delete process.env.BURROW_SECRET_KEY;
    expect((await card(a)).page).toMatchObject({ blocked: 'BURROW_SECRET_KEY, which locks the Google sign-in before it is stored.' });
    expect((await card(a)).vars).toEqual([{ name: 'HOUSE_CALENDAR_CLIENT_ID', set: true }, { name: 'HOUSE_CALENDAR_CLIENT_SECRET', set: true }, { name: 'BURROW_SECRET_KEY', set: false }]);
    expect((await ask(a, 'POST', '/calendar/sign-in')).status).toBe(409);
    process.env.BURROW_SECRET_KEY = 'ab'.repeat(32);
    process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'env@example.com';
    expect((await card(a)).page!.env).toEqual(['BURROW_CAL_FAMILY_CALENDAR_ID']);
    expect((await ask(a, 'POST', '/calendar/sign-in')).status).toBe(409);
  });

  test('the client ID and secret alone leave the demo and the house\'s own calendar on, until a calendar is chosen', async () => {
    const a = app();
    google();
    process.env.BURROW_DEMO_MODE = 'on';
    expect(isCalendarDemo(a.db)).toBe(true);
    await signIn(a);
    expect(isCalendarDemo(a.db)).toBe(true);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House')));
    expect(isCalendarDemo(a.db)).toBe(false);
    expect(isStandaloneCalendar(a.db)).toBe(false);
  });
});

describe('a different account', () => {
  test('is asked about first, and then drops the old account\'s choices', async () => {
    const a = app();
    const g = google();
    await signIn(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    expect(events(a)).toHaveLength(2);
    g.account = 'second@example.com';
    expect(await signIn(a)).toEqual({ state: 'other_account', account: 'second@example.com', was: HOUSE });
    expect(await openSecret(a.db, READ_KEY)).toBe(`refresh-token-of-${HOUSE}`);
    expect(sources(a)).toHaveLength(2);
    expect(await ok<AdminCalendarSignIn>(ask(a, 'POST', '/calendar/sign-in/replace'))).toEqual({ state: 'signed_in', account: 'second@example.com' });
    expect(await openSecret(a.db, READ_KEY)).toBe('refresh-token-of-second@example.com');
    expect(await openSecret(a.db, ACCOUNT_KEY)).toBe('second@example.com');
    expect(sources(a)).toEqual([]);
    expect(events(a)).toEqual([]);
    expect(await ok<AdminCalendarSignIn>(ask(a, 'POST', '/calendar/sign-in/replace'))).toMatchObject({ state: 'start' });
  });

  test('the same account again keeps the choices and mends a sign-in that stopped', async () => {
    const a = app();
    const g = google();
    await signIn(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    g.refused = true;
    await tick(a.db, Date.now());
    const broken = await card(a);
    expect(broken).toMatchObject({ state: 'problem', problem: SIGN_IN_STOPPED });
    expect(broken.page!.sign_in_trouble).toBe(SIGN_IN_STOPPED);
    g.refused = false;
    expect(await signIn(a)).toMatchObject({ state: 'signed_in' });
    expect((await card(a)).state).toBe('live');
    expect(sources(a)).toHaveLength(2);
  });
});

describe('choosing calendars', () => {
  async function signedIn(): Promise<{ a: App; g: Google }> {
    const a = app();
    const g = google();
    await signIn(a);
    return { a, g };
  }

  test('lists what the account can see, and how it has each', async () => {
    const { a } = await signedIn();
    const list = await ok<AdminCalendarChoices>(ask(a, 'GET', '/calendar/calendars'));
    expect(list.offers.map(({ google_id, how }) => [google_id, how])).toEqual([[HOUSE, 'owned'], [JOINT, 'shared'], [CLUB, 'shared'], [HOLIDAYS, 'google'], ['busy@example.com', 'busy']]);
    expect(list).toMatchObject({ account: HOUSE, chosen: [], house: null, max: 4 });
    expect(list.people.map(({ name }) => name)).toContain('Sam');
  });

  test('saves names, colors, people and the house calendar, and reads them at once with no restart', async () => {
    const { a } = await signedIn();
    startCalendar(a.db);
    await ok(choose(a, HOUSE, pick(JOINT, ' Alex & Sam ', { color: 'plum', people: [userId('Alex'), userId('Sam')] }), pick(HOUSE, 'House')));
    expect(sources(a).map(({ google_id }) => google_id)).toEqual([HOUSE, JOINT]);
    expect(events(a)).toHaveLength(2);
    const shown = await card(a);
    expect(shown.state).toBe('live');
    expect(shown.page!.calendars.map(({ name, color, house, people, trouble }) => ({ name, color, house, people: [...people].sort(), trouble }))).toEqual([
      { name: 'House', color: 'green', house: true, people: [], trouble: null },
      { name: 'Alex & Sam', color: 'plum', house: false, people: ['Alex', 'Sam'], trouble: null },
    ]);
    const list = await ok<AdminCalendarChoices>(ask(a, 'GET', '/calendar/calendars'));
    expect(list.house).toBe(HOUSE);
    expect(list.chosen.map(({ google_id }) => google_id)).toEqual([HOUSE, JOINT]);
  });

  test('refuses a choice that does not hold together, and saves none of it', async () => {
    const { a } = await signedIn();
    const good = pick(HOUSE, 'House');
    const bad: [string, object[]][] = [
      [HOUSE, []],
      [JOINT, [good]],
      [HOUSE, [good, good]],
      [HOUSE, [pick(HOUSE, '  ')]],
      [HOUSE, [pick(HOUSE, 'x'.repeat(41))]],
      [HOUSE, [pick(HOUSE, 'two\nlines')]],
      [HOUSE, [pick(HOUSE, 'House', { color: 'red' })]],
      [HOUSE, [pick(HOUSE, 'House', { people: ['user_nobody'] })]],
      [HOUSE, [pick(HOUSE, 'House', { extra: 1 })]],
      [HOUSE, [good, pick('busy@example.com', 'Busy')]],
      [HOUSE, [good, pick('unknown@example.com', 'Unknown')]],
      [HOUSE, [good, pick(JOINT, 'b'), pick(CLUB, 'c'), pick(HOLIDAYS, 'd'), pick('e@example.com', 'e')]],
    ];
    for (const [house, calendars] of bad) expect((await choose(a, house, ...calendars)).status).toBe(400);
    expect(sources(a)).toEqual([]);
  });

  test('unticking one removes only its own events, and keeps the other\'s id', async () => {
    const { a } = await signedIn();
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours'), pick(CLUB, 'Club')));
    const joint = sources(a).find(({ google_id }) => google_id === JOINT)!.id;
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours, renamed')));
    expect(sources(a)).toEqual([{ id: 'family', google_id: HOUSE }, { id: joint, google_id: JOINT }]);
    expect(events(a)).toEqual([`${joint}:on-joint-calendar`, 'family:on-house']);
  });

  test('one no longer shared says so, and the rest stay up to date', async () => {
    const { a, g } = await signedIn();
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    g.missing.add(JOINT);
    await tick(a.db, Date.now());
    const shown = await card(a);
    expect(shown).toMatchObject({ state: 'problem', problem: null });
    expect(shown.page!.calendars.map(({ trouble }) => trouble)).toEqual([null, "Google can't find it any more. It may no longer be shared with the house account."]);
    // Shared again and saved again, it comes back with no restart.
    g.missing.clear();
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    expect((await card(a)).state).toBe('live');
  });

  /** An event The Burrow keeps itself, and one the wall once wrote to Google. */
  function wallEvents(a: App): { local: string; googles: string } {
    const local = `b0${'1'.repeat(32)}`;
    const googles = `b0${'2'.repeat(32)}`;
    const day = new Date().toISOString().slice(0, 10);
    const next = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    viewFeeds(a.db, Date.now());
    if (!feedRow(a.db, 'family')) startCalendar(a.db);
    for (const [id, stamp] of [[local, '2026-12-01T00:00:00.000+00:00'], [googles, '2026-12-01T00:00:00.000Z']] as const) {
      a.db.query("INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', 'saved')").run(id, userId('Alex'));
      a.db.query("INSERT INTO calendar_events (id, feed_id, title, all_day, start_date, end_date, updated_at) VALUES (?, 'family', 'Wall event', 1, ?, ?, ?)").run(`family:${id}`, day, next, stamp);
    }
    return { local, googles };
  }

  test('events kept in The Burrow survive connecting, a new house calendar and disconnecting', async () => {
    const a = app();
    const { local, googles } = wallEvents(a);
    google();
    await signIn(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House')));
    expect(events(a)).toContain(`family:${local}`);
    a.db.query("INSERT OR IGNORE INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, 'wall', 'saved')").run(googles, userId('Alex'));
    await ok(choose(a, JOINT, pick(JOINT, 'Ours'), pick(HOUSE, 'Old house')));
    const old = sources(a)[1]!.id;
    expect(events(a)).toEqual([`${old}:on-house`, `family:${local}`, 'family:on-joint-calendar']);
    // What the wall had added to the old house calendar is Google's now; the wall forgets it.
    expect(a.db.query('SELECT google_id FROM calendar_wall_events').all()).toEqual([{ google_id: local }]);
    await ok(ask(a, 'DELETE', '/calendar'));
    expect(events(a)).toEqual([`family:${local}`]);
    expect(isStandaloneCalendar(a.db)).toBe(true);
  });

  test('an answer for the old house calendar never lands on the new one', async () => {
    const { a, g } = await signedIn();
    await ok(choose(a, HOUSE, pick(HOUSE, 'House')));
    g.during = (id) => {
      if (id === HOUSE) a.db.query("UPDATE calendar_sources SET google_id = ? WHERE id = 'family'").run(JOINT);
    };
    const [outcome] = await tick(a.db, Date.now());
    expect(outcome!.result).toBe('changed');
    await tick(a.db, Date.now());
    expect(events(a)).toEqual(['family:on-joint-calendar']);
  });

  const cdId = (letter: string) => `cd_${letter.repeat(20)}`;
  const countTo = (a: App, letter: string, event: string) => a.db.query("INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES (?, 'event', ?, NULL, '2026-12-25', ?, 'phone')").run(cdId(letter), event, userId('Alex'));
  const counted = (a: App) => a.db.query<{ event_id: string }, []>('SELECT event_id FROM calendar_countdowns ORDER BY id').all().map(({ event_id }) => event_id);

  test('countdowns follow their events when another calendar becomes the house one, and back', async () => {
    const { a } = await signedIn();
    const { local } = wallEvents(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    const joint = sources(a)[1]!.id;
    const first = ['family:on-house', `${joint}:on-joint-calendar`, `family:${local}`];
    first.forEach((event, i) => countTo(a, 'abc'[i]!, event));
    await ok(choose(a, JOINT, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    const house = sources(a)[1]!.id;
    expect(counted(a)).toEqual([`${house}:on-house`, 'family:on-joint-calendar', `family:${local}`]);
    for (const event of counted(a)) expect(events(a)).toContain(event);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    expect(counted(a)).toEqual(first);
    // Left out and ticked again later, it is the same calendar to its countdowns.
    await ok(choose(a, JOINT, pick(JOINT, 'Ours')));
    await ok(choose(a, JOINT, pick(JOINT, 'Ours'), pick(HOUSE, 'House')));
    expect(counted(a)[0]).toBe(`${sources(a)[1]!.id}:on-house`);
    expect(events(a)).toContain(counted(a)[0]!);
  });

  test('a countdown comes back when its calendar is the house one again after a disconnect, and is never replaced by a copy', async () => {
    const { a } = await signedIn();
    await ok(choose(a, HOUSE, pick(HOUSE, 'House')));
    countTo(a, 'a', 'family:on-house');
    await ok(choose(a, JOINT, pick(JOINT, 'Ours')));
    const away = counted(a)[0]!;
    await ok(ask(a, 'DELETE', '/calendar'));
    await signIn(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House')));
    expect(counted(a)).toEqual(['family:on-house']);
    // Two for one event: the one already at the new id stays.
    a.db.query('UPDATE calendar_countdowns SET event_id = ?').run(away);
    countTo(a, 'b', 'family:on-house');
    await ok(choose(a, JOINT, pick(JOINT, 'Ours')));
    expect(a.db.query('SELECT id, event_id FROM calendar_countdowns').all()).toEqual([{ id: cdId('a'), event_id: away }]);
  });

  test('two calendars with one Google event id keep a countdown each when their roles change over a disconnect', async () => {
    const { a } = await signedIn();
    const { local } = wallEvents(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    countTo(a, 'a', 'family:shared');
    countTo(a, 'b', `${sources(a)[1]!.id}:shared`);
    countTo(a, 'c', `family:${local}`);
    await ok(ask(a, 'DELETE', '/calendar'));
    await signIn(a);
    await ok(choose(a, JOINT, pick(JOINT, 'Ours'), pick(HOUSE, 'House')));
    expect(counted(a)).toEqual([`${sources(a)[1]!.id}:shared`, 'family:shared', `family:${local}`]);
  });

  test('a calendar chosen again in a restored house has the id its countdowns were saved with', async () => {
    const one = await signedIn();
    await ok(choose(one.a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    const two = await signedIn();
    await ok(choose(two.a, HOUSE, pick(HOUSE, 'House'), pick(CLUB, 'Club'), pick(JOINT, 'Ours')));
    const idIn = (a: App) => sources(a).find(({ google_id }) => google_id === JOINT)!.id;
    expect(idIn(two.a)).toBe(idIn(one.a));
    expect(idIn(one.a)).toMatch(/^c[0-9a-f]{8}$/);
  });

  test('pausing the house calendar clears Google\'s copies and keeps the events kept in The Burrow', async () => {
    const { a } = await signedIn();
    const { local } = wallEvents(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House')));
    const desk = async (verb: string) => {
      const answer = await a.fetch(new Request(`http://burrow.test/api/m/calendar/feeds/family/${verb}`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://burrow.test', host: 'burrow.test', cookie: a.cookie }, body: '{}',
      }));
      expect(answer.status).toBe(200);
    };
    await desk('pause');
    expect(events(a)).toEqual([`family:${local}`]);
    await desk('resume');
    expect(events(a)).toEqual([`family:${local}`, 'family:on-house']);
    expect(a.db.query('SELECT google_id FROM calendar_wall_events WHERE google_id = ?').get(local)).not.toBeNull();
  });

  test('a person since turned off stays on the calendar until a parent takes them off', async () => {
    const { a } = await signedIn();
    const both = [userId('Alex'), userId('Sam')];
    await ok(choose(a, HOUSE, pick(HOUSE, 'House', { people: both })));
    a.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date().toISOString(), userId('Sam'));
    const list = await ok<AdminCalendarChoices>(ask(a, 'GET', '/calendar/calendars'));
    expect(list.people.find(({ id }) => id === userId('Sam'))).toMatchObject({ only: [HOUSE] });
    expect(list.people.find(({ id }) => id === userId('Alex'))).not.toHaveProperty('only');
    // Only where they already are: no other calendar can become theirs.
    expect((await choose(a, HOUSE, pick(HOUSE, 'House', { people: both }), pick(CLUB, 'Club', { people: [userId('Sam')] }))).status).toBe(400);
    await ok(choose(a, HOUSE, pick(HOUSE, 'Renamed', { people: list.chosen[0]!.people })));
    await ok(choose(a, HOUSE, pick(HOUSE, 'Renamed', { people: [userId('Alex')] })));
    expect((await ok<AdminCalendarChoices>(ask(a, 'GET', '/calendar/calendars'))).people.map(({ id }) => id)).not.toContain(userId('Sam'));
    expect((await choose(a, HOUSE, pick(HOUSE, 'Renamed', { people: both }))).status).toBe(400);
  });

  test('a countdown can count to an event on any chosen calendar', async () => {
    const { a } = await signedIn();
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    const event = events(a).find((id) => id.startsWith('c'))!;
    const insert = (id: string, eventId: string) => a.db.query("INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES (?, 'event', ?, NULL, '2026-12-25', ?, 'phone')").run(id, eventId, userId('Alex'));
    insert(`cd_${'a'.repeat(20)}`, event);
    expect(() => insert(`cd_${'b'.repeat(20)}`, 'cother:event')).toThrow(/CHECK/);
  });
});

describe('disconnecting', () => {
  test('forgets the sign-in, the choices and the copied events, and leaves a work feed in .env alone', async () => {
    const a = app();
    google();
    process.env.WORK_CALENDAR_READ_TOKEN = 'work-token';
    process.env.WORK_CALENDAR_ID = CLUB;
    await signIn(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
    expect(events(a)).toContain('work:on-club-calendar');
    await ok(ask(a, 'DELETE', '/calendar'));
    expect(a.db.query('SELECT id FROM connection_secrets').all()).toEqual([]);
    expect(sources(a)).toEqual([]);
    expect(events(a)).toEqual(['work:on-club-calendar']);
    expect((await card(a)).page!.signed_in).toBe(false);
  });

  test('never touches a house calendar that .env sets', async () => {
    const a = app();
    google();
    await signIn(a);
    await ok(choose(a, HOUSE, pick(HOUSE, 'House')));
    process.env.HOUSE_CALENDAR_ID = JOINT;
    process.env.HOUSE_CALENDAR_READ_TOKEN = 'env-token';
    startCalendar(a.db);
    await Bun.sleep(20);
    expect(events(a)).toEqual(['family:on-joint-calendar']);
    await ok(ask(a, 'DELETE', '/calendar'));
    expect(events(a)).toEqual(['family:on-joint-calendar']);
  });
});

describe('who may, and what is written down', () => {
  test('an agent key can do none of it', async () => {
    const a = app();
    google();
    const { token } = mintToken(a.db, 'reader', ['core:read', 'calendar:keeper'], userId('Alex'));
    const headers = { authorization: `Bearer ${token}` };
    for (const [method, path, body] of [['POST', '/calendar/sign-in'], ['PUT', '/calendar/sign-in', { address: 'x' }], ['DELETE', '/calendar/sign-in'],
      ['POST', '/calendar/sign-in/replace'], ['GET', '/calendar/calendars'], ['PUT', '/calendar/calendars', {}], ['DELETE', '/calendar']] as const) {
      expect((await ask(a, method, path, body, headers)).status).toBe(403);
    }
  });

  test('no answer, audit row or log line carries a token, the code, the secret or the pasted address', async () => {
    const lines: unknown[] = [];
    const spies = (['log', 'error', 'warn', 'info'] as const).map((name) => spyOn(console, name).mockImplementation((...args: unknown[]) => { lines.push(args); }));
    const answers: string[] = [];
    try {
      const a = app();
      const g = google();
      const read = async (response: Promise<Response>) => { const text = await (await response).text(); answers.push(text); return JSON.parse(text); };
      const go = async () => {
        const { url } = await read(ask(a, 'POST', '/calendar/sign-in'));
        // The link holds the state, as it must; nothing after it does.
        answers.pop();
        return read(ask(a, 'PUT', '/calendar/sign-in', { address: landed(new URL(url)) }));
      };
      startCalendar(a.db);
      g.refused = true;
      await go();
      g.refused = false;
      await go();
      await read(ask(a, 'GET', '/calendar/calendars'));
      await read(choose(a, HOUSE, pick(HOUSE, 'House'), pick(JOINT, 'Ours')));
      g.account = 'second@example.com';
      await go();
      await read(ask(a, 'POST', '/calendar/sign-in/replace'));
      await read(ask(a, 'GET', '?fresh=1'));
      await link(a);
      // The second Cancel has nothing to forget, so it is not written down.
      for (let i = 0; i < 2; i++) await read(ask(a, 'DELETE', '/calendar/sign-in'));
      await read(ask(a, 'DELETE', '/calendar'));
      const audits = a.db.query<{ action: string; detail: string }, []>("SELECT * FROM audit_log WHERE action LIKE 'calendar.%'").all();
      const [start, kept] = ['calendar.account.sign_in_start', 'calendar.account.sign_in'];
      expect(audits.map(({ action }) => action)).toEqual([start, start, kept, 'calendar.sources.set', start, 'calendar.account.sign_in_other', kept, start, 'calendar.account.sign_in_cancel', 'calendar.account.disconnect']);
      const written = JSON.stringify([audits, lines]);
      for (const secret of ['refresh-token-of', 'access-token', 'one-time-code', 'the-client-secret', '127.0.0.1:8788', '?state=']) {
        expect(written).not.toContain(secret);
        expect(answers.join()).not.toContain(secret);
      }
      for (const address of [HOUSE, JOINT, 'second@example.com']) expect(written).not.toContain(address);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
