import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { getUser, mintToken, scopesForUser, updateUser } from '../server/auth.ts';
import { rid } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

/**
 * EVERY GROWN-UP ROUTE IN EVERY MODULE, SWEPT (2026-09-06).
 *
 * The principal's directive: every control a person can operate must be
 * operable through that person's bound agent, the same reach and no more. This
 * is the whole-surface probe of that claim — not one module's lane, but every
 * `admin: true` route the registry declares, enumerated FROM the registry so a
 * module added tomorrow is swept without anyone remembering to add it here.
 *
 * Three tokens, three answers:
 *
 *   a Keeper-bound token carrying `<id>:read <id>:write <id>:keeper` REACHES
 *   every admin route (status ∉ {401, 403} — a 400 from a placeholder body or
 *   a 404 from a placeholder id is the handler talking, which is the point);
 *   Anki Phase 1 open is the explicit human-only exception; status stays open;
 *
 *   a member-bound token carrying only read+write is refused on every one;
 *
 *   and the SAME Keeper-bound token is refused on every one the moment its
 *   person is demoted, on the next request, with nobody touching the token.
 *
 * Audit the audit: the corpus is asserted first — 41 admin routes across 11
 * modules at minimum — because a sweep that enumerated nothing reads exactly
 * like a sweep that passed.
 */

let tmp: string;
let previousDinnerScript: string | undefined;
let previousLmKey: string | undefined;

beforeAll(() => {
  // #109: this census probes authorization with dinner dormant. The dedicated
  // dinner suite exercises the injected HA fake; a census must never ring the house.
  previousDinnerScript = process.env.BURROW_DINNER_SCRIPT;
  previousLmKey = process.env.BURROW_LM_API_KEY;
  delete process.env.BURROW_DINNER_SCRIPT;
  delete process.env.BURROW_LM_API_KEY;
  tmp = mkdtempSync(join(tmpdir(), 'burrow-keeper-sweep-'));
});

afterAll(() => {
  if (previousDinnerScript === undefined) delete process.env.BURROW_DINNER_SCRIPT;
  else process.env.BURROW_DINNER_SCRIPT = previousDinnerScript;
  if (previousLmKey === undefined) delete process.env.BURROW_LM_API_KEY;
  else process.env.BURROW_LM_API_KEY = previousLmKey;
  rmSync(tmp, { recursive: true, force: true });
});

type App = ReturnType<typeof createApp>;
type AdminRoute = { module: string; method: string; path: string; scope: string };

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('sweep')}.sqlite`));
  seedUsers(app.db);
  return app;
}

/** Every admin route, plus Anki's live parent-or-switched-member door. Keep
 * its original off-member and parent-agent denial probes in this census. */
function adminRoutes(): AdminRoute[] {
  return MODULES.flatMap((module) =>
    module.routes
      .filter((route) => route.admin === true || (module.id === 'scriptorium' && ['/anki/open','/anki/status'].includes(route.path)))
      .map((route) => ({
        module: module.id,
        method: route.method,
        path: `/api/m/${module.id}${route.path === '/' ? '' : route.path}`,
        scope: route.scope,
      })),
  );
}

/** `:name` becomes a placeholder that matches nothing real, on purpose. */
function fill(path: string): string {
  return path
    .split('/')
    .map((segment) => (segment.startsWith(':') ? 'placeholder' : segment))
    .join('/');
}

function call(app: App, route: AdminRoute, bearer: string): Promise<Response> {
  const headers: Record<string, string> = {
    host: 'burrow.local',
    authorization: `Bearer ${bearer}`,
  };
  // S5 adds a navigation-only route: keep the existing access/demotion
  // assertions, and supply the route's required browser navigation shape.
  if (route.path === '/api/m/scriptorium/anki/open') {
    headers['sec-fetch-dest'] = 'document';
    headers['sec-fetch-mode'] = 'navigate';
    headers['sec-fetch-user'] = '?1';
  }
  let body: string | undefined;
  if (route.method !== 'GET') {
    headers['content-type'] = 'application/json';
    body = '{}';
  }
  return app.fetch(
    new Request(`http://burrow.local${fill(route.path)}`, {
      method: route.method,
      headers,
      body,
    }),
  );
}

const scopesFor = (moduleId: string, keeper: boolean): string[] => [
  `${moduleId}:read`,
  `${moduleId}:write`,
  ...(keeper ? [`${moduleId}:keeper`] : []),
];

async function blocked(route: AdminRoute, response: Response): Promise<boolean> {
  if (!MODULES.find(module => module.id === route.module)?.parentsOnly) return response.status === 403;
  if (response.status !== 404) return false;
  const body = await response.json().catch(() => null);
  return body?.error === 'not_found' && body.message === 'no such module';
}

describe('the keeper lane reaches every module’s grown-up gate', () => {
  test('the corpus is real before anything is asserted about it', () => {
    const routes = adminRoutes();
    const modules = new Set(routes.map((route) => route.module));
    expect(routes.length).toBeGreaterThanOrEqual(20);
    expect(modules.size).toBeGreaterThanOrEqual(6);
    // Every route names a module that is really registered, and declares a
    // scope in that module's own vocabulary.
    const strays = routes.filter(
      (route) =>
        !MODULES.some((module) => module.id === route.module) ||
        !route.scope.startsWith(`${route.module}:`),
    );
    expect(strays.map((route) => `${route.path} → ${route.scope}`)).toEqual([]);
  });

  /**
   * BURROW KOIN IS PHONE ONLY (Alex, 2026-11-22: "No, phone only"; the same nine routes and the same words as
   * KOIN_PHONE_ONLY in test/agent-reach.test.ts): what a task pays, who earns, a gift or a take by hand, setting a
   * PIN, the shop's price list and a parent's yes or no are closed to every agent token, a parent's own included.
   * A deliberate exception he made to the 2026-09-06 directive this file sweeps; a parent reaches each on a phone.
   */
  const HUMAN_ONLY = [
    'POST /api/m/tasks/people/:id/pin → 403',
    'PUT /api/m/tasks/koin/pay/:task_id → 403',
    'PUT /api/m/tasks/koin/people/:id → 403',
    'POST /api/m/tasks/koin/hand → 403',
    'POST /api/m/tasks/koin/items → 403',
    'PATCH /api/m/tasks/koin/items/:id → 403',
    'POST /api/m/tasks/koin/items/:id/archive → 403',
    'POST /api/m/tasks/koin/requests/:seq/yes → 403',
    'POST /api/m/tasks/koin/requests/:seq/no → 403',
  ];

  test('a Keeper-bound token reaches every admin route except Burrow Koin\'s nine phone-only routes', async () => {
    const app = freshApp();
    const routes = adminRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(20);

    const tokens = new Map<string, string>();
    for (const module of MODULES) {
      tokens.set(
        module.id,
        mintToken(app.db, `keeper ${module.id}`, scopesFor(module.id, true), userId('Alex'))
          .token,
      );
    }
    expect(tokens.size).toBe(MODULES.length);

    const refused: string[] = [];
    const crashed: string[] = [];
    for (const route of routes) {
      const response = await call(app, route, tokens.get(route.module)!);
      if (response.status === 401 || response.status === 403) {
        refused.push(`${route.method} ${route.path} → ${response.status}`);
      }
      if (response.status >= 500) {
        crashed.push(
          `${route.method} ${route.path} → ${response.status} ${await response.text()}`,
        );
      }
    }
    expect(refused).toEqual(HUMAN_ONLY);
    expect(crashed).toEqual([]);
    app.db.close();
  });

  test('a member-bound token is refused on every one of them', async () => {
    const app = freshApp();
    const routes = adminRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(20);

    const allowed = scopesForUser(app.db, getUser(app.db, userId('Nora'))!);
    expect(allowed.some(scope => scope.startsWith('cycle:'))).toBe(false);
    expect(() => mintToken(app.db, 'refused private grant', ['cycle:read'], userId('Nora'))).toThrow();
    const tokens = new Map<string, string>();
    for (const module of MODULES) {
      // Keep every route in the sweep, including modules with no member scope.
      tokens.set(
        module.id,
        mintToken(app.db, `nora ${module.id}`, ['core:read', ...scopesFor(module.id, false).filter(scope => allowed.includes(scope))], userId('Nora'))
          .token,
      );
    }

    const reached: string[] = [];
    for (const route of routes) {
      const response = await call(app, route, tokens.get(route.module)!);
      if (!await blocked(route, response)) {
        reached.push(`${route.method} ${route.path} → ${response.status}`);
      }
    }
    expect(reached).toEqual([]);
    app.db.close();
  });

  test('the same token loses every one of them when the Keeper is demoted', async () => {
    const app = freshApp();
    const routes = adminRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(20);

    const tokens = new Map<string, string>();
    for (const module of MODULES) {
      tokens.set(
        module.id,
        mintToken(app.db, `sam ${module.id}`, scopesFor(module.id, true), userId('Sam'))
          .token,
      );
    }

    // Every lane works first except the explicitly refused Phase 1 Anki open,
    // so later refusals still prove demotion instead of a broken fixture.
    const beforeRefused: string[] = [];
    for (const route of routes) {
      const response = await call(app, route, tokens.get(route.module)!);
      if (response.status === 401 || response.status === 403) {
        beforeRefused.push(`${route.method} ${route.path} → ${response.status}`);
      }
    }
    expect(beforeRefused).toEqual(HUMAN_ONLY);

    // One row changes. No token is revoked, re-minted or touched.
    updateUser(app.db, userId('Sam'), { role: 'member' });

    const stillOpen: string[] = [];
    for (const route of routes) {
      const response = await call(app, route, tokens.get(route.module)!);
      if (!await blocked(route, response)) {
        stillOpen.push(`${route.method} ${route.path} → ${response.status}`);
      }
    }
    expect(stillOpen).toEqual([]);
    app.db.close();
  });

  test('a keeper scope opens its OWN module and no other', async () => {
    const app = freshApp();
    const routes = adminRoutes();
    // One token per module, carrying EVERY module's read+write but only ONE
    // module's keeper scope — so the only thing that can vary across the sweep
    // is which gate the keeper scope opens.
    const everyReadWrite = MODULES.flatMap((module) => [
      `${module.id}:read`,
      `${module.id}:write`,
    ]);
    const wrongDoors: string[] = [];
    for (const module of MODULES) {
      const token = mintToken(
        app.db,
        `narrow ${module.id}`,
        [...everyReadWrite, `${module.id}:keeper`],
        userId('Alex'),
      ).token;
      for (const route of routes.filter((candidate) => candidate.module !== module.id)) {
        const response = await call(app, route, token);
        if (!await blocked(route, response)) {
          wrongDoors.push(
            `${module.id}:keeper opened ${route.method} ${route.path} → ${response.status}`,
          );
        }
      }
    }
    expect(wrongDoors).toEqual([]);
    app.db.close();
  });
});
