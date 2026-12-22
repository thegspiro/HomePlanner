/** Letting the wall add to the house calendar with a second sign-in on the Connections page (design 2026-12-21, section 5), through the real routes. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE, mintToken } from '../server/auth.ts';
import { sha256 } from '../server/lib/ids.ts';
import { READONLY_SCOPE, WRITE_SCOPES, resetCalendarFetch, setCalendarFetch } from '../server/modules/calendar/google.ts';
import { READ_KEY, WRITE_KEY } from '../server/modules/calendar/sources.ts';
import { dayOf, shiftDay, tz } from '../server/modules/calendar/time.ts';
import { addsAllowed } from '../server/modules/calendar/write/store.ts';
import { settleDue } from '../server/modules/calendar/write/settle.ts';
import { WALL_SCOPE, resetWallWriter, writerStatus } from '../server/modules/calendar/write/writer.ts';
import { openSecret } from '../server/secrets.ts';
import { seedUsers, userId } from '../server/seed.ts';
import type { AdminCalendarSignIn, AdminConnection, AdminConnections } from '../client/src/api.ts';

const HOUSE = 'house@example.com';
const JOINT = 'joint-calendar@example.com';
const WALL_IP = '192.0.2.42';
const isSetting = (name: string) => /^(HOUSE_CALENDAR|WORK_CALENDAR|BURROW_CAL)_|^BURROW_(SECRET_KEY|DEMO_MODE|WALL_NETS)$/.test(name);
let saved: [string, string | undefined][] = [];

beforeEach(() => {
  saved = Object.entries(process.env).filter(([name]) => isSetting(name));
  for (const [name] of saved) delete process.env[name];
  Object.assign(process.env, {
    BURROW_DEMO_MODE: 'off', BURROW_SECRET_KEY: 'ab'.repeat(32), BURROW_WALL_NETS: '192.0.2.0/24',
    HOUSE_CALENDAR_CLIENT_ID: 'client-id', HOUSE_CALENDAR_CLIENT_SECRET: 'the-client-secret',
  });
  resetWallWriter(200);
});
afterEach(() => {
  for (const name of Object.keys(process.env)) if (isSetting(name)) delete process.env[name];
  for (const [name, value] of saved) process.env[name] = value;
  resetCalendarFetch();
  resetWallWriter();
});

type Sent = { method: string; url: string; auth: string | null };
/** Google with two keys: a code for `asks` gives a refresh token, and so an access token, of that kind. */
function google() {
  const g = {
    account: HOUSE, asks: 'read' as 'read' | 'write', writeScope: WALL_SCOPE as string, down: false,
    roles: { [HOUSE]: 'owner', [JOINT]: 'reader' } as Record<string, string>,
    sent: [] as Sent[], clients: [] as string[],
    /** What another account, picked by mistake at the second sign-in, can do; null while it is the house account. */
    otherRoles: null as Record<string, string> | null,
    /** Runs while Google is saving an event. */
    inserting: null as (() => void) | null, hold: null as Promise<void> | null, during: null as (() => void) | null,
    events: new Map<string, Record<string, unknown>>(),
  };
  setCalendarFetch(async (input, init) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization');
    const method = init?.method ?? 'GET';
    g.sent.push({ method, url: String(input), auth });
    if (url.pathname === '/token') {
      if (g.down) throw new TypeError('no network');
      const form = new URLSearchParams(String(init?.body));
      g.clients.push(form.get('client_id')!);
      const kind = form.get('grant_type') === 'authorization_code' ? g.asks : form.get('refresh_token')!.split('-')[1]!;
      return Response.json({
        access_token: `access-${kind}`, expires_in: 3599, scope: kind === 'write' ? g.writeScope : READONLY_SCOPE,
        ...(form.get('grant_type') === 'authorization_code' ? { refresh_token: `refresh-${kind}` } : {}),
      });
    }
    const writes = auth === 'Bearer access-write';
    if (url.pathname.endsWith('/calendars/primary')) return writes ? Response.json({}, { status: 403 }) : Response.json({ id: g.account });
    if (url.pathname.endsWith('/calendarList')) {
      return writes ? Response.json({}, { status: 403 }) : Response.json({ items: Object.entries(g.roles).map(([id, accessRole]) => ({ id, accessRole, summary: id })) });
    }
    const [, calendar, event] = /calendars\/([^/]+)\/events(?:\/(.+))?$/.exec(url.pathname)!;
    const role = (writes && g.otherRoles ? g.otherRoles : g.roles)[decodeURIComponent(calendar!)];
    if (url.searchParams.get('fields') === 'accessRole') {
      g.during?.();
      return role ? Response.json({ accessRole: role }) : Response.json({}, { status: 404 });
    }
    if (method === 'POST') {
      g.inserting?.();
      await g.hold;
      const made = { ...JSON.parse(String(init?.body)) as Record<string, unknown>, status: 'confirmed', etag: '"1"', updated: new Date().toISOString(), creator: { email: g.account } };
      g.events.set(String((made as { id?: unknown }).id), made);
      return Response.json(made);
    }
    if (event) return Response.json(g.events.get(event) ?? {}, { status: g.events.has(event) ? 200 : 404 });
    return Response.json({ items: decodeURIComponent(calendar!) === HOUSE ? [...g.events.values()] : [] });
  });
  return g;
}

type House = ReturnType<typeof createApp> & { cookie: string };
function house(): House {
  const made = createApp(':memory:');
  seedUsers(made.db);
  const raw = crypto.randomUUID();
  made.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId('Alex'), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString(), 'connect-wall-test');
  return Object.assign(made, { cookie: `${COOKIE}=${raw}` });
}
async function ask(a: House, method: string, path: string, body?: unknown, headers: Record<string, string> = { cookie: a.cookie }): Promise<Response> {
  return a.fetch(new Request(`http://burrow.test/api/admin/connections${path}`, {
    method, headers: { 'content-type': 'application/json', origin: 'http://burrow.test', host: 'burrow.test', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
}
async function ok<T>(response: Promise<Response>): Promise<T> {
  const answer = await response;
  if (answer.status !== 200) throw new Error(`${answer.status} ${await answer.text()}`);
  return await answer.json() as T;
}
const start = async (a: House, path: string) => new URL((await ok<{ url: string }>(ask(a, 'POST', path))).url);
const finish = (a: House, url: URL) =>
  ok<AdminCalendarSignIn>(ask(a, 'PUT', '/calendar/sign-in', { address: `http://127.0.0.1:8788/?state=${url.searchParams.get('state')}&code=one-time-code` }));
async function signIn(a: House, g: ReturnType<typeof google>) {
  g.asks = 'read';
  return finish(a, await start(a, '/calendar/sign-in'));
}
async function allow(a: House, g: ReturnType<typeof google>) {
  g.asks = 'write';
  return finish(a, await start(a, '/calendar/wall-sign-in'));
}
const choose = (a: House, id: string) =>
  ok(ask(a, 'PUT', '/calendar/calendars', { house: id, calendars: [{ google_id: id, name: 'House', color: 'green', people: [] }] }));
const card = async (a: House): Promise<AdminConnection> => (await ok<AdminConnections>(ask(a, 'GET', ''))).connections.find(({ id }) => id === 'calendar')!;
const wallFact = async (a: House) => (await card(a)).facts.find(({ label }) => label === 'Wall adds')!.value;
async function connected() {
  const a = house();
  const g = google();
  await signIn(a, g);
  await choose(a, HOUSE);
  return { a, g };
}
let key = 0;
function wall(a: House, method: string, path: string, body?: object) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  a.db.query('INSERT INTO tasks_wall_sessions (token_hash, user_id, by_person, parent, expires_at) VALUES (?, ?, ?, 0, ?)')
    .run(sha256(token), userId('Nora'), userId('Nora'), Date.now() + 60_000);
  return a.fetch(new Request(`http://burrow.local/api/panel/m/calendar/wall/events${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-burrow-wall-session': token }, body: body && JSON.stringify(body),
  }), WALL_IP).then(async (r) => ({ status: r.status, ...await r.json() as { state: string; id: string; words: string; event?: { title: string } } }));
}
const picnic = (title = 'Picnic') => ({ title, day: shiftDay(dayOf(Date.now(), tz()), 2), all_day: true });
function add(a: House) {
  key += 1;
  return wall(a, 'POST', '', { key: `connect-wall-${String(key).padStart(8, '0')}`, ...picnic() });
}

describe('allowing it', () => {
  test('asks only to change events, points Google at the house account, and waits for a house calendar', async () => {
    const a = house();
    const g = google();
    expect((await ask(a, 'POST', '/calendar/wall-sign-in')).status).toBe(409);
    await signIn(a, g);
    expect((await ask(a, 'POST', '/calendar/wall-sign-in')).status).toBe(409);
    await choose(a, HOUSE);
    const url = await start(a, '/calendar/wall-sign-in');
    expect(url.searchParams.get('scope')).toBe(WALL_SCOPE);
    expect(url.searchParams.get('login_hint')).toBe(HOUSE);
    expect(url.searchParams.has('include_granted_scopes')).toBe(false);
    expect((await start(a, '/calendar/sign-in')).searchParams.has('login_hint')).toBe(false);
  });

  test('uses the wall\'s own Google app when .env names one', async () => {
    const { a, g } = await connected();
    process.env.BURROW_CAL_WALL_CLIENT_ID = 'wall-client';
    process.env.BURROW_CAL_WALL_CLIENT_SECRET = 'wall-client-secret';
    expect((await start(a, '/calendar/wall-sign-in')).searchParams.get('client_id')).toBe('wall-client');
    expect((await start(a, '/calendar/sign-in')).searchParams.get('client_id')).toBe('client-id');
    await allow(a, g);
    expect((await add(a)).state).toBe('saved');
    expect(g.clients).toEqual(['client-id', 'client-id', 'client-id', 'wall-client', 'wall-client']);
  });

  test('an account that owns the house calendar may add to it, and to nothing else', async () => {
    const { a, g } = await connected();
    expect(await wallFact(a)).toBe('Off');
    expect((await add(a)).words).toContain('A parent has not turned on');
    expect(await allow(a, g)).toEqual({ state: 'wall_allowed' });
    expect(await wallFact(a)).toBe('On');
    g.sent = [];
    expect((await add(a)).state).toBe('saved');
    expect(g.events.size).toBe(1);
    const house = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(HOUSE)}/events`;
    const written = g.sent.filter(({ auth }) => auth === 'Bearer access-write');
    expect(written.map(({ method, url }) => `${method} ${url}`)).toEqual([`GET ${house}?maxResults=1&fields=accessRole`, `POST ${house}`]);
    // The first key still only reads, and the two are stored apart.
    expect(await openSecret(a.db, READ_KEY)).toBe('refresh-read');
    expect(await openSecret(a.db, WRITE_KEY)).toBe('refresh-write');
    expect(g.sent.filter(({ auth, method }) => auth === 'Bearer access-read' && method !== 'GET')).toEqual([]);
  });

  test('keeps nothing when the grant is wider, the calendar cannot be changed, or Google does not answer', async () => {
    const { a, g } = await connected();
    const refused = async () => {
      const answer = await allow(a, g);
      expect(answer.state).toBe('start');
      expect(await openSecret(a.db, WRITE_KEY)).toBeNull();
      expect(addsAllowed(a.db)).toBe(false);
      return (answer as { title: string }).title;
    };
    for (const scope of [READONLY_SCOPE, WRITE_SCOPES[0]!, `${WALL_SCOPE} ${READONLY_SCOPE}`]) {
      g.writeScope = scope;
      expect(await refused()).toBe('That is not the permission The Burrow asked for');
    }
    g.writeScope = WALL_SCOPE;
    for (const role of ['reader', 'freeBusyReader', '']) {
      g.roles[HOUSE] = role;
      expect(await refused()).toBe('That account can\'t add to the house calendar');
    }
    g.roles[HOUSE] = 'owner';
    g.down = true;
    expect(await refused()).toBe('Google did not answer');
  });

  test('refuses another account, even one that can change the house calendar', async () => {
    const { a, g } = await connected();
    g.otherRoles = { [HOUSE]: 'writer' };
    expect(await allow(a, g)).toEqual({ state: 'start', title: 'That is not the house account', problem: `Start again and sign in as ${HOUSE}.` });
    expect(await openSecret(a.db, WRITE_KEY)).toBeNull();
    // The same where the house calendar is not the account's own.
    g.roles[JOINT] = 'writer';
    await choose(a, JOINT);
    for (const roles of [{ [JOINT]: 'owner' }, { [JOINT]: 'writer', [HOUSE]: 'writer' }] as Record<string, string>[]) {
      g.otherRoles = roles;
      expect(await allow(a, g)).toMatchObject({ title: 'That is not the house account' });
    }
    g.otherRoles = null;
    expect(await allow(a, g)).toEqual({ state: 'wall_allowed' });
  });

  test('a house calendar changed, or disconnected, meanwhile keeps nothing', async () => {
    const { a, g } = await connected();
    g.roles[JOINT] = 'writer';
    g.during = () => { a.db.query("UPDATE calendar_sources SET google_id = ? WHERE id = 'family'").run(JOINT); };
    expect(await allow(a, g)).toMatchObject({ state: 'start', title: 'The house calendar changed' });
    g.during = () => { a.db.query('DELETE FROM connection_secrets').run(); };
    expect(await allow(a, g)).toMatchObject({ state: 'start', title: 'The house calendar changed' });
    expect(await openSecret(a.db, WRITE_KEY)).toBeNull();
  });

  test('one sign-in never finishes as the other', async () => {
    const { a, g } = await connected();
    const reading = await start(a, '/calendar/sign-in');
    await start(a, '/calendar/wall-sign-in');
    expect((await finish(a, reading)).state).toBe('paste');
    g.asks = 'write';
    // A read sign-in handed a writing grant is refused by the reader's own check.
    expect((await finish(a, await start(a, '/calendar/sign-in'))).state).toBe('start');
    expect(await openSecret(a.db, WRITE_KEY)).toBeNull();
  });
});

describe('afterwards', () => {
  test('the parents\' switch still turns it off, and the card says where', async () => {
    const { a, g } = await connected();
    await allow(a, g);
    a.db.query('UPDATE calendar_wall_setting SET allow_adds = 0').run();
    expect(await wallFact(a)).toBe('Off in Wall settings');
    expect((await add(a)).status).toBe(409);
    expect(g.events.size).toBe(0);
  });

  test('an event from before Google is still changed and removed here, and Google is never asked about it', async () => {
    const a = house();
    const g = google();
    const [first, second] = [await add(a), await add(a)];
    expect([first.state, second.state]).toEqual(['saved', 'saved']);
    await signIn(a, g);
    await choose(a, HOUSE);
    await allow(a, g);
    g.sent = [];
    expect(await wall(a, 'PATCH', `/${encodeURIComponent(first.id)}`, picnic('Picnic, moved'))).toMatchObject({ state: 'changed', event: { title: 'Picnic, moved' } });
    expect((await wall(a, 'DELETE', `/${encodeURIComponent(second.id)}`)).state).toBe('removed');
    expect(g.sent).toEqual([]);
    const kept = () => a.db.query<{ title: string }, []>("SELECT title FROM calendar_events WHERE feed_id = 'family'").all();
    expect(kept()).toEqual([{ title: 'Picnic, moved' }]);
    // An edit cut short by a restart does not send Google's 404 after it either.
    a.db.query("INSERT INTO calendar_wall_writes (google_id, op, via, started_at, outcome) VALUES (?, 'change', 'wall', ?, 'in_flight')").run(first.id.slice('family:'.length), Date.now());
    await settleDue(a.db, Date.now());
    expect(kept()).toEqual([{ title: 'Picnic, moved' }]);
    expect(a.db.query("SELECT 1 FROM calendar_wall_writes WHERE outcome = 'in_flight'").all()).toEqual([]);
  });

  test('a save Google answers after a disconnect, or a new house calendar, leaves no copy behind', async () => {
    const { a, g } = await connected();
    g.roles[JOINT] = 'writer';
    const copies = () => a.db.query<{ n: number }, []>('SELECT count(*) AS n FROM calendar_events UNION ALL SELECT count(*) FROM calendar_wall_events').all().map(({ n }) => n);
    for (const meanwhile of [() => choose(a, JOINT), () => ok(ask(a, 'DELETE', '/calendar'))]) {
      if ((await wallFact(a)) !== 'On') await allow(a, g);
      let release = () => {};
      g.hold = new Promise<void>((resolve) => { release = resolve; });
      const reached = new Promise<void>((resolve) => { g.inserting = resolve; });
      const saving = add(a);
      await reached;
      await meanwhile();
      release();
      expect(await saving).toMatchObject({ state: 'saved', words: expect.stringContaining('not shown here') });
      expect(copies()).toEqual([0, 0]);
    }
  });

  test('a new house calendar is checked at once: one it cannot change stops the wall and says why', async () => {
    const { a, g } = await connected();
    await allow(a, g);
    await choose(a, JOINT);
    expect((await card(a)).page!.wall).toMatchObject({ state: 'trouble', problem: expect.stringContaining('Make changes and see event details') });
    expect(await wallFact(a)).toBe('Not working');
    expect((await add(a)).status).toBe(409);
    g.roles[JOINT] = 'writer';
    await choose(a, HOUSE);
    await choose(a, JOINT);
    expect(await wallFact(a)).toBe('On');
    g.sent = [];
    expect((await add(a)).state).toBe('saved');
    expect(g.sent.find(({ method, url }) => method === 'POST' && url.includes('/events'))!.url).toContain(encodeURIComponent(JOINT));
  });

  test('a changed BURROW_SECRET_KEY stops it without asking Google, until a parent allows it again', async () => {
    const { a, g } = await connected();
    await allow(a, g);
    process.env.BURROW_SECRET_KEY = 'cd'.repeat(32);
    expect(writerStatus(a.db)).toMatchObject({ state: 'refused', reason: expect.stringContaining('allow wall adds again') });
    g.sent = [];
    expect((await add(a)).status).toBe(409);
    expect(g.sent).toEqual([]);
    await signIn(a, g);
    expect((await card(a)).page!.wall!.state).toBe('trouble');
    await allow(a, g);
    expect(await wallFact(a)).toBe('On');
  });

  test('signing in again as the same account keeps it; another account, or disconnecting, ends it', async () => {
    const { a, g } = await connected();
    await allow(a, g);
    await signIn(a, g);
    expect(await openSecret(a.db, WRITE_KEY)).toBe('refresh-write');
    g.account = 'second@example.com';
    expect((await signIn(a, g)).state).toBe('other_account');
    await ok(ask(a, 'POST', '/calendar/sign-in/replace'));
    expect(await openSecret(a.db, WRITE_KEY)).toBeNull();
    g.account = HOUSE;
    await signIn(a, g);
    await choose(a, HOUSE);
    await allow(a, g);
    await ok(ask(a, 'DELETE', '/calendar'));
    expect(a.db.query('SELECT id FROM connection_secrets').all()).toEqual([]);
    expect(writerStatus(a.db).state).toBe('not_set_up');
  });

  test('a house calendar set in .env never uses the page\'s key, and still refuses an owner', async () => {
    const { a, g } = await connected();
    await allow(a, g);
    process.env.HOUSE_CALENDAR_ID = HOUSE;
    expect(writerStatus(a.db).state).toBe('not_set_up');
    process.env.HOUSE_CALENDAR_WRITE_TOKEN = 'refresh-write';
    a.db.query("UPDATE calendar_feeds SET state = 'connected' WHERE id = 'family'").run();
    expect((await add(a)).state).toBe('not_saved');
    expect(writerStatus(a.db)).toMatchObject({ state: 'refused', reason: expect.stringContaining('role on the family calendar is owner') });
    expect(g.events.size).toBe(0);
  });
});

describe('who may, and what is written down', () => {
  test('an agent key cannot start it', async () => {
    const { a } = await connected();
    const { token } = mintToken(a.db, 'reader', ['core:read', 'calendar:keeper'], userId('Alex'));
    expect((await ask(a, 'POST', '/calendar/wall-sign-in', undefined, { authorization: `Bearer ${token}` })).status).toBe(403);
  });

  test('no answer, audit row or log line carries a token, the code, the secret or an address', async () => {
    const lines: unknown[] = [];
    const spies = (['log', 'error', 'warn', 'info'] as const).map((name) => spyOn(console, name).mockImplementation((...args: unknown[]) => { lines.push(args); }));
    try {
      const { a, g } = await connected();
      const answers = [await allow(a, g), await add(a)];
      g.writeScope = READONLY_SCOPE;
      answers.push(await allow(a, g));
      const audits = a.db.query<{ action: string; meta: string }, []>("SELECT * FROM audit_log WHERE action LIKE 'calendar.%' ORDER BY id").all();
      expect(audits.filter(({ action }) => action === 'calendar.account.sign_in').map(({ meta }) => JSON.parse(meta))).toEqual([{ key: 'read', replaced: false }, { key: 'write' }]);
      const written = JSON.stringify([audits, lines, answers, await card(a)]);
      for (const secret of ['refresh-', 'access-', 'one-time-code', 'the-client-secret', '127.0.0.1:8788']) expect(written).not.toContain(secret);
      expect(JSON.stringify([audits, lines])).not.toContain('@example.com');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
