import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ADMIN_ROUTES,
  CORE_ROUTES,
  LOGIN_ROUTES,
  MIN_ROUTES,
  REACHED,
  moduleRoutes,
  panelRoutes,
  sweep,
  type ReachRow,
} from '../tools/agent-reach.ts';
import { MODULES } from '../server/modules/index.ts';

/**
 * THE WHOLE SURFACE, IN ONE ASSERTION (2026-09-06).
 *
 * `tools/agent-reach.ts` calls every route in the app with a member-bound token
 * and a Keeper-bound token and writes `docs/AGENT-REACH.md`. This test runs the
 * same sweep in-process and pins the ANSWER: the set of routes a Keeper-bound
 * agent cannot reach is EXACTLY the core identity-and-security surface —
 * `/api/admin/*` and `/api/audit` — and nothing else.
 *
 * Two routes that the plan expected to be in that set, and are not, with the
 * reason recorded here rather than quietly dropped:
 *
 *   `GET /api/session` answers 200 with `{ user: null }` to an agent. It does
 *   not refuse; it truthfully reports that there is no signed-in PERSON behind
 *   this request. Nothing is disclosed, so it is not a wall and is not listed
 *   as one. (Its POST and DELETE are login and logout: a cookie is a person's,
 *   and an agent never gets one.)
 *
 *   `GET /api/m/map/stream/:entityId` answers 404 with a placeholder id — the
 *   entity is not a camera, which the handler decides BEFORE it ever asks Home
 *   Assistant for a stream. It is reachable, so it is not in the set.
 *
 * Audit the audit: the corpus is asserted first, and the sweep's own floor
 * (`MIN_ROUTES`) makes it throw rather than report if it enumerated nothing.
 */

const isCoreAdmin = (row: ReachRow): boolean =>
  row.path.startsWith('/api/admin/') || row.path === '/api/audit';

/**
 * PAT'S VOICE DOORS ARE PAT'S ALONE (the lead's call, 2026-11-22 15:24; wall
 * beats Skylight, run ISA F13 ISC-123). Each door answers only Pat's own named
 * house token with exactly her scopes, through the one gate in
 * server/lib/pat.ts, so no parent's agent reaches it. That is not a hole in the
 * 2026-09-06 rule: a parent's agent reaches the very same controls through the
 * parents' routes, `PUT /api/m/grocery/dinner/:day` and `POST
 * /api/m/calendar/countdowns`, which this sweep still requires it to reach. The
 * third, the calendar's voice add (H3), has no phone twin: an event is added at
 * the wall behind a family PIN, which no agent holds (the lead's call of 15:24
 * names all three voice doors as Pat's alone).
 */
const PAT_ALONE = ['POST /api/m/calendar/countdowns/voice', 'POST /api/m/calendar/events/voice', 'POST /api/m/grocery/dinner/voice'];
const isPatAlone = (row: ReachRow): boolean => PAT_ALONE.includes(`${row.method} ${row.path}`);

/**
 * BURROW KOIN IS PHONE ONLY (Alex, 2026-11-22: "No, phone only"; wall beats
 * Skylight, run ISA F9 ISC-135 and ISC-147). What a task pays, who earns, a
 * gift or a take by hand, and setting a PIN are closed to every agent token,
 * a parent's own included: a deliberate exception he made to the 2026-09-06
 * rule that a person's agent reaches every control that person can operate.
 * A parent reaches each of these signed in on a phone, and a parent's PIN at
 * the wall keeps the powers it has today (ISC-134). The shop's price list
 * (adding, changing and taking out a prize) and a parent's yes or no to a
 * request are closed the same way, under the same words (ISC-89, ISC-135;
 * Burrow Koin's shop and requests, joined 2026-11-22), and so is one's own Koin while the kids switch is off.
 * Exactly these thirteen routes.
 */
const KOIN_PHONE_ONLY = [
  'POST /api/m/tasks/koin/hand', 'PUT /api/m/tasks/koin/pay/:task_id', 'PUT /api/m/tasks/koin/people/:id', 'POST /api/m/tasks/people/:id/pin',
  'POST /api/m/tasks/koin/items', 'PATCH /api/m/tasks/koin/items/:id', 'POST /api/m/tasks/koin/items/:id/archive',
  'POST /api/m/tasks/koin/requests/:seq/yes', 'POST /api/m/tasks/koin/requests/:seq/no',
  // One's own Koin (the kids switch off): only the person themselves, signed in on a phone.
  'GET /api/m/tasks/koin/mine', 'POST /api/m/tasks/koin/mine/redeem', 'POST /api/m/tasks/koin/mine/:seq/finish', 'POST /api/m/tasks/koin/mine/:seq/put-back',
];
const isKoinPhoneOnly = (row: { method: string; path: string }): boolean => KOIN_PHONE_ONLY.includes(`${row.method} ${row.path}`);

/**
 * THE COMPLETENESS PROOF THE FLOOR CANNOT GIVE (2026-09-06).
 *
 * The module corpus is complete by construction: it reads `MODULES[].routes`,
 * so a route that exists is a route that is swept. The CORE corpus is three
 * hand-written lists, and a hand-written list can omit a row while staying
 * comfortably above the 150-route floor — which is exactly how
 * `GET /api/media/:id`, `/api/session` POST and DELETE, and the whole wall
 * panel went unlisted until a cross-vendor audit found them.
 *
 * So the source is the corpus. This reads `server/app.ts` as TEXT, pulls every
 * `/api/…` literal the router dispatches on, and asserts each one is covered by
 * the audit's own enumeration — by exact path or by prefix. If app.ts gains a
 * core route tomorrow, this turns red until the audit knows about it.
 */
describe('the core enumeration covers every route in server/app.ts', () => {
  test('every /api/ literal the router dispatches on is enumerated', () => {
    const source = readFileSync(
      join(import.meta.dir, '..', 'server', 'app.ts'),
      'utf8',
    );
    // Audit the audit: a real file, and a real corpus pulled out of it.
    expect(source.length).toBeGreaterThan(5_000);
    const literals = [
      ...source.matchAll(/path === '(\/api\/[^']*)'/g),
      ...source.matchAll(/path\.startsWith\('(\/api\/[^']*)'\)/g),
    ].map((match) => match[1]!);
    const distinct = [...new Set(literals)].sort();
    expect(distinct.length).toBeGreaterThanOrEqual(15);
    expect(distinct).toContain('/api/media/');
    expect(distinct).toContain('/api/panel/m/');
    expect(distinct).toContain('/api/session');

    const enumerated = [
      ...CORE_ROUTES,
      ...LOGIN_ROUTES,
      ...panelRoutes(),
      ...ADMIN_ROUTES,
      ...moduleRoutes(),
    ].map((route) => route.path);
    expect(enumerated.length).toBeGreaterThanOrEqual(MIN_ROUTES);

    // A literal is covered when the audit enumerates a path that IS it, or one
    // that lives under it — `/api/media/` is covered by `/api/media/:id`,
    // `/api/m/` by every module route, `/api/` by all of them.
    const uncovered = distinct.filter(
      (literal) =>
        !enumerated.some((path) => path === literal || path.startsWith(literal)),
    );
    expect(uncovered).toEqual([]);
  });

  test('the three classes are disjoint, and only token rows are probed', async () => {
    const all = [...CORE_ROUTES, ...LOGIN_ROUTES, ...panelRoutes(), ...ADMIN_ROUTES];
    expect(all.length).toBeGreaterThan(0);
    // Every login and panel row says out loud why it is not probed.
    const quiet = all.filter((route) => route.klass !== 'token');
    expect(quiet.length).toBeGreaterThanOrEqual(6);
    expect(quiet.filter((route) => !route.note)).toEqual([]);
    // One row per module that actually exports a panel API, from the registry.
    const panelModules = MODULES.filter((module) => module.panelApi).map(({ id }) => id);
    expect(panelModules.length).toBeGreaterThan(0);
    expect(
      panelRoutes()
        .filter((route) => route.path.startsWith('/api/panel/m/'))
        .map((route) => route.group)
        .sort(),
    ).toEqual([...panelModules].sort());

    // And none of them is in the probed matrix, so listing them cannot move
    // the reachability numbers.
    const result = await sweep();
    expect(result.rows.every((row) => row.klass === 'token')).toBe(true);
    expect(result.unprobed.length).toBe(quiet.length);
    const probedPaths = new Set(result.rows.map((row) => `${row.method} ${row.path}`));
    expect(
      result.unprobed.filter((route) => probedPaths.has(`${route.method} ${route.path}`)),
    ).toEqual([]);
  }, 60_000);
});

describe('the agent-reach audit', () => {
  test('real handler 404s remain reachable', async () => {
    const result = await sweep();
    expect(result.keeperBlocked.some(row => row.path === '/api/m/map/stream/:entityId')).toBe(false);
  });

  test('enumerates a real corpus: every module, plus core and the desk', () => {
    const routes = [...CORE_ROUTES, ...ADMIN_ROUTES, ...moduleRoutes()];
    expect(routes.length).toBeGreaterThanOrEqual(MIN_ROUTES);
    const groups = new Set(routes.map((route) => route.group));
    // Every registered module contributes at least one route…
    const silent = MODULES.filter((module) => !groups.has(module.id));
    expect(silent.map(({ id }) => id)).toEqual([]);
    // …and the two hand-written groups are there too.
    expect(groups.has('core')).toBe(true);
    expect(groups.has('admin')).toBe(true);
    // The admin group covers the whole Keeper's-desk surface in `admin.ts`.
    expect(ADMIN_ROUTES.length).toBeGreaterThanOrEqual(21);
    expect(ADMIN_ROUTES.every((route) => route.path.startsWith('/api/admin/'))).toBe(true);
  });

  test('a Keeper-bound token reaches everything except core admin, the log, Pat voice doors and Koin phone-only routes', async () => {
    const result = await sweep();
    expect(result.rows.length).toBeGreaterThanOrEqual(MIN_ROUTES);
    expect(result.networkAttempts).toBe(0);
    expect(result.crashes.map((row) => `${row.method} ${row.path} → ${row.keeper}`)).toEqual([]);
    // Every module's keeper scope really was minted, so a "cannot reach" below
    // is a door and never a missing scope.
    expect(result.grantedKeeperScopes.length).toBe(MODULES.length);
    expect(result.missingKeeperScopes).toEqual([]);

    // Pat's voice doors (PAT_ALONE) and Burrow Koin's phone-only routes
    // (KOIN_PHONE_ONLY), each with its reason above, are the only additional closed routes.
    const closed = result.keeperBlocked.map((row) => `${row.method} ${row.path}`).sort();
    const expected = result.rows
      .filter(row => isCoreAdmin(row) || isPatAlone(row) || isKoinPhoneOnly(row))
      .map((row) => `${row.method} ${row.path}`)
      .sort();
    expect(expected.length).toBeGreaterThanOrEqual(22);
    expect(closed).toEqual(expected);
    // Every door named in PAT_ALONE is a real, swept route, so the list cannot hide a typo.
    expect(result.rows.filter(isPatAlone).map((row) => `${row.method} ${row.path}`).sort()).toEqual([...PAT_ALONE].sort());
    // The same for KOIN_PHONE_ONLY.
    expect(result.rows.filter(isKoinPhoneOnly).map((row) => `${row.method} ${row.path}`).sort()).toEqual([...KOIN_PHONE_ONLY].sort());

    // Said the other way round, so a bug in the filter above cannot make this
    // pass by accident: no module route, and no other core route, is closed.
    expect(
      result.keeperBlocked.filter((row) => !isCoreAdmin(row)).map((row) => `${row.method} ${row.path}`).sort(),
    ).toEqual([
      'GET /api/m/tasks/koin/mine',
      'PATCH /api/m/tasks/koin/items/:id',
      'POST /api/m/calendar/countdowns/voice',
      'POST /api/m/calendar/events/voice',
      'POST /api/m/grocery/dinner/voice',
      'POST /api/m/tasks/koin/hand',
      'POST /api/m/tasks/koin/items',
      'POST /api/m/tasks/koin/items/:id/archive',
      'POST /api/m/tasks/koin/mine/:seq/finish',
      'POST /api/m/tasks/koin/mine/:seq/put-back',
      'POST /api/m/tasks/koin/mine/redeem',
      'POST /api/m/tasks/koin/requests/:seq/no',
      'POST /api/m/tasks/koin/requests/:seq/yes',
      'POST /api/m/tasks/people/:id/pin',
      'PUT /api/m/tasks/koin/pay/:task_id',
      'PUT /api/m/tasks/koin/people/:id',
    ]);
    expect(
      result.rows
        .filter((row) => row.path.startsWith('/api/m/') && !REACHED(row.keeper, row.keeperHidden))
        .map((row) => `${row.method} ${row.path} → ${row.keeper}`)
        .sort(),
    ).toEqual([
      'GET /api/m/tasks/koin/mine → 403',
      'PATCH /api/m/tasks/koin/items/:id → 403',
      'POST /api/m/calendar/countdowns/voice → 403',
      'POST /api/m/calendar/events/voice → 403',
      'POST /api/m/grocery/dinner/voice → 403',
      'POST /api/m/tasks/koin/hand → 403',
      'POST /api/m/tasks/koin/items → 403',
      'POST /api/m/tasks/koin/items/:id/archive → 403',
      'POST /api/m/tasks/koin/mine/:seq/finish → 403',
      'POST /api/m/tasks/koin/mine/:seq/put-back → 403',
      'POST /api/m/tasks/koin/mine/redeem → 403',
      'POST /api/m/tasks/koin/requests/:seq/no → 403',
      'POST /api/m/tasks/koin/requests/:seq/yes → 403',
      'POST /api/m/tasks/people/:id/pin → 403',
      'PUT /api/m/tasks/koin/pay/:task_id → 403',
      'PUT /api/m/tasks/koin/people/:id → 403',
    ]);
    // The same controls, by the parents' routes, stay in a parent's agent's reach.
    for (const [method, path] of [['PUT', '/api/m/grocery/dinner/:day'], ['POST', '/api/m/calendar/countdowns']] as const) {
      const row = result.rows.find((candidate) => candidate.method === method && candidate.path === path);
      expect(row ? `${method} ${path} → ${REACHED(row.keeper, row.keeperHidden)}` : 'MISSING').toBe(`${method} ${path} → true`);
    }
  }, 60_000);

  test('the two routes the plan expected to be closed are reachable, and why', async () => {
    const result = await sweep();
    const find = (method: string, path: string): ReachRow => {
      const row = result.rows.find((candidate) =>
        candidate.method === method && candidate.path === path);
      expect(`${method} ${path} present`).toBe(row ? `${method} ${path} present` : 'MISSING');
      return row!;
    };
    // `/api/session` GET is not a refusal: it answers honestly that nobody is
    // signed in. There is no `/api/session*` wall for an agent to hit.
    expect(REACHED(find('GET', '/api/session').keeper)).toBe(true);
    expect(find('GET', '/api/session').keeper).toBe(200);
    // The Map's camera stream refuses a placeholder entity as "not a camera",
    // before Home Assistant is consulted at all.
    const stream = find('GET', '/api/m/map/stream/:entityId');
    expect(REACHED(stream.keeper)).toBe(true);
    expect(stream.keeper).toBe(404);
  }, 60_000);

  test('a member-bound token reaches no admin-gated route anywhere', async () => {
    const result = await sweep();
    const adminRows = result.rows.filter((row) => row.admin);
    expect(adminRows.length).toBeGreaterThanOrEqual(35);
    expect(
      adminRows
        .filter((row) => REACHED(row.member, row.memberHidden))
        .map((row) => `${row.method} ${row.path} → ${row.member}`),
    ).toEqual([]);
  }, 60_000);
});
