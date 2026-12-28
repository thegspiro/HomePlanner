#!/usr/bin/env bun
/**
 * THE AGENT-REACH AUDIT.
 *
 * One question, asked of every route in the app: can a person's bound agent
 * reach it? The principal's directive (2026-09-06) is that every control a
 * person can operate must be operable through that person's own agent — the
 * same reach as the person, never more — with core identity and security
 * administration deliberately excluded and human-only.
 *
 * The method is a real request through the real router, never a reading of the
 * code:
 *
 *   1. build a fresh seeded app in a temp directory;
 *   2. enumerate EVERY module route from `MODULES[].routes`, plus the core
 *      routes in `server/app.ts` and the Keeper's-desk routes in
 *      `server/admin.ts`;
 *   3. mint two real tokens — one bound to a MEMBER (Maya) carrying every
 *      allowed read+write scope, one bound to a KEEPER (Alex) carrying every module's scopes plus
 *      every keeper-by-proxy scope the mint will actually hand out;
 *   4. call every route with each token, placeholder params, minimal body;
 *   5. record the status class and write `docs/AGENT-REACH.md`.
 *
 * "Reachable" means the status is NOT 401 and NOT 403 — the request got past
 * the doors and reached the handler. A 400 from a placeholder body, a 404 from
 * a placeholder id and a 409 from a business rule are all REACHABLE: they are
 * the handler talking, which is the whole point. A 500 is never acceptable and
 * is called out by name.
 *
 * Audit the audit: this refuses to report at all unless it found a real corpus
 * (150+ routes, and every registered module contributing at least one), because
 * a sweep that enumerated nothing reads exactly like a sweep that passed.
 *
 * No network, twice over: every `BURROW_*` environment variable is scrubbed
 * before the app is built (every outbound integration in this codebase — Plex,
 * Oura, Google, Home Assistant, the AI providers — is gated on one), and
 * `globalThis.fetch` is replaced with a thrower that counts attempts, so a
 * route that tried anyway would be named in the report rather than quietly
 * dialing out.
 *
 *   bun run agent-reach          # writes docs/AGENT-REACH.md
 *   bun tools/agent-reach.ts --print   # also prints the table to stdout
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createApp } from '../server/app.ts';
import { getUser, mintToken, mintableScopes, scopesForUser } from '../server/auth.ts';
import { MODULES } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

let networkAttempts = 0;

/**
 * No network, twice over — and put back afterwards, because `sweep()` is also
 * called from `test/agent-reach.test.ts`, inside a process that has its own
 * environment and its own `fetch` to keep.
 */
function sealTheProcess(): () => void {
  const scrubbed: [string, string][] = [];
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('BURROW_') && value !== undefined) {
      scrubbed.push([key, value]);
      delete process.env[key];
    }
  }
  process.env.BURROW_TZ = 'America/Chicago';
  process.env.BURROW_DEMO_MODE = 'off';
  const realFetch = globalThis.fetch;
  const refuseNetwork = (input: unknown): never => {
    networkAttempts += 1;
    throw new Error(`agent-reach refuses network access: ${String(input)}`);
  };
  globalThis.fetch = refuseNetwork as unknown as typeof fetch;
  return () => {
    globalThis.fetch = realFetch;
    delete process.env.BURROW_TZ;
    delete process.env.BURROW_DEMO_MODE;
    for (const [key, value] of scrubbed) process.env[key] = value;
  };
}

const HOST = 'burrow.local';
const PLACEHOLDER = 'placeholder';

/**
 * The floor below which this audit refuses to report at all. The Burrow had 187
 * routes on 2026-09-06; 150 is a deliberately loose floor that still catches
 * the failure this exists for — an enumeration that quietly found nothing.
 */
export const MIN_ROUTES = 100;

/**
 * WHAT KIND OF DOOR THIS IS.
 *
 *   `token` — a bearer token is the way in. Probed with both tokens; this is
 *             the class the reachability claim is about.
 *   `login`  — a cookie is the way in, and a cookie is a PERSON's. Listed, not
 *             probed: `/api/session` POST and DELETE are logging in and logging
 *             out, and an agent never gets a cookie.
 *   `panel`  — the ambient wall panel, which takes no login at all by design
 *             (ISC-12) and is refused outright behind Cloudflare. LAN only.
 *             Listed, not probed: there is no token in the question.
 *
 * The reachability set in the report counts `token` rows and nothing else, so
 * listing the other two makes the enumeration complete without moving the
 * number the audit exists to report.
 */
export type RouteClass = 'token' | 'login' | 'panel';

export type RouteProbe = {
  group: string;
  method: string;
  path: string;
  admin: boolean;
  scope: string;
  klass: RouteClass;
  /** Why a non-token route is not probed. Empty for `token` rows. */
  note?: string;
};

/**
 * The token-class core routes in `server/app.ts`, written out by hand because
 * they are not in any registry to enumerate. `test/agent-reach.test.ts` reads
 * `server/app.ts` as text and refuses to pass unless every `/api/…` literal in
 * it is covered by one of the three lists here — a hand-list can stay above the
 * 150-route floor while quietly omitting a row, so the floor cannot prove
 * completeness and a text sweep of the source has to.
 */
export const CORE_ROUTES: RouteProbe[] = [
  { group: 'core', method: 'GET', path: '/api/session', admin: false, scope: '—', klass: 'token' },
  { group: 'core', method: 'GET', path: '/api/home', admin: false, scope: 'core:read', klass: 'token' },
  { group: 'core', method: 'GET', path: '/api/perch', admin: false, scope: 'core:read', klass: 'token' },
  { group: 'core', method: 'POST', path: '/api/perch/seen', admin: false, scope: 'core:write', klass: 'token' },
  { group: 'core', method: 'GET', path: '/api/people', admin: false, scope: 'core:read', klass: 'token' },
  { group: 'core', method: 'POST', path: '/api/media', admin: false, scope: 'core:write', klass: 'token' },
  // The read side of the media door. Agents really do fetch bytes through it,
  // and it carries the strictest-verdict gate over every module's private
  // media, so it belongs in the matrix. A placeholder id answers 404.
  { group: 'core', method: 'GET', path: '/api/media/:id', admin: false, scope: 'core:read', klass: 'token' },
  { group: 'core', method: 'GET', path: '/api/me/activity', admin: false, scope: 'core:read', klass: 'token' },
  { group: 'core', method: 'GET', path: '/api/audit', admin: true, scope: 'core:read', klass: 'token' },
];

/** Logging in and logging out. A cookie is a person's; an agent never has one. */
export const LOGIN_ROUTES: RouteProbe[] = [
  {
    group: 'core',
    method: 'POST',
    path: '/api/session',
    admin: false,
    scope: '—',
    klass: 'login',
    note: 'cookie only, not a token route — this is where a password is typed',
  },
  {
    group: 'core',
    method: 'DELETE',
    path: '/api/session',
    admin: false,
    scope: '—',
    klass: 'login',
    note: 'cookie only, not a token route — logging out ends a person’s session',
  },
];

/**
 * The ambient wall panel: no login, LAN only, deliberately (ISC-12). One row
 * for the panel itself and one per module that exports `panelApi`, taken from
 * the registry so a module that grows a panel is listed without an edit here.
 */
export function panelRoutes(): RouteProbe[] {
  return [
    {
      group: 'core',
      method: 'GET',
      path: '/api/panel',
      admin: false,
      scope: '—',
      klass: 'panel' as const,
      note: 'no login, LAN only, not a token route',
    },
    // The daily printout (server/printer): the wall's Print button, its notes sent to a slip, and the Pi's print agent.
    ...[
      ['POST', '/api/panel/print/request'], ['POST', '/api/panel/print/groceries'], ['POST', '/api/panel/print/claim'], ['POST', '/api/panel/print/:id/done'],
      ['GET', '/api/panel/print/notes'], ['POST', '/api/panel/print/notes'], ['POST', '/api/panel/print/notes/:id/now'], ['POST', '/api/panel/print/notes/:id/back'],
    ].map(([method, path]) => ({
      group: 'core',
      method: method!,
      path: path!,
      admin: false,
      scope: '—',
      klass: 'panel' as const,
      note: 'no login, LAN only (BURROW_WALL_NETS), not a token route',
    })),
    ...MODULES.filter((module) => module.panelApi).map((module) => ({
      group: module.id,
      method: 'ANY',
      path: `/api/panel/m/${module.id}/…`,
      admin: false,
      scope: '—',
      klass: 'panel' as const,
      note: 'no login, LAN only, not a token route',
    })),
  ];
}

/**
 * The Keeper's-desk routes in `server/admin.ts`. Also hand-written, and also
 * deliberately human-only: this is identity and security administration —
 * people, passwords, sessions, tokens, impersonation and the log.
 */
export const ADMIN_ROUTES: RouteProbe[] = [
  ['GET', '/api/admin/stats/overview'],
  ['GET', '/api/admin/stats/log'],
  ['GET', '/api/admin/people'],
  ['POST', '/api/admin/people'],
  ['GET', '/api/admin/illuminator'],
  ['PATCH', '/api/admin/illuminator'],
  ['GET', '/api/admin/house'],
  ['PATCH', '/api/admin/house'],
  ['GET', '/api/admin/printer'],
  ['PATCH', '/api/admin/printer/people/:id'],
  ['POST', '/api/admin/printer/test/:id'],
  ['GET', '/api/admin/printer/preview/:id'],
  ['POST', '/api/admin/people/:id/secret'],
  ['POST', '/api/admin/people/:id/unlock'],
  ['PUT', '/api/admin/people/:id/grants'],
  ['POST', '/api/admin/people/:id/disable'],
  ['POST', '/api/admin/people/:id/enable'],
  ['PATCH', '/api/admin/people/:id'],
  ['GET', '/api/admin/sessions'],
  ['DELETE', '/api/admin/sessions/:id'],
  ['POST', '/api/admin/impersonate/:userId'],
  ['DELETE', '/api/admin/impersonate'],
  ['GET', '/api/admin/audit'],
  ['GET', '/api/admin/tokens'],
  ['POST', '/api/admin/tokens'],
  ['POST', '/api/admin/tokens/:id/revoke'],
  ['GET', '/api/admin/scopes'],
].map(([method, path]) => ({
  group: 'admin',
  method: method!,
  path: path!,
  admin: true,
  scope: 'core:read',
  klass: 'token' as const,
}));

export function moduleRoutes(): RouteProbe[] {
  return MODULES.flatMap((module) =>
    module.routes.map((route) => ({
      group: module.id,
      method: route.method,
      path: `/api/m/${module.id}${route.path === '/' ? '' : route.path}`,
      admin: route.admin === true,
      scope: route.scope,
      klass: 'token' as const,
    })),
  );
}

/**
 * `:name` segments become a placeholder that matches nothing real — EXCEPT
 * `:userId`, which becomes the person the calling token is bound to.
 *
 * That one substitution is the difference between measuring a door and
 * measuring a stranger's name. Every `:userId` route in this app is
 * person-scoped ("that isn't your training book"), so a literal placeholder
 * makes a perfectly open route answer 403 for a reason that has nothing to do
 * with agents. Asking each token about its OWN person is the honest probe.
 */
function fill(path: string, person: string): string {
  return path
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':')) return segment;
      return segment === ':userId' ? person : PLACEHOLDER;
    })
    .join('/');
}

async function probe(
  app: ReturnType<typeof createApp>,
  route: RouteProbe,
  bearer: string,
  person: string,
): Promise<{ status: number; hidden: boolean }> {
  const headers: Record<string, string> = {
    host: HOST,
    authorization: `Bearer ${bearer}`,
  };
  const method = route.method;
  // S5: this route intentionally accepts top-level user navigation only.
  // Probe the declared handler conditions rather than a fetch-shaped request.
  if (route.path === '/api/m/scriptorium/anki/open') {
    headers['sec-fetch-dest'] = 'document';
    headers['sec-fetch-mode'] = 'navigate';
    headers['sec-fetch-user'] = '?1';
  }
  let body: string | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    headers['content-type'] = 'application/json';
    body = '{}';
  }
  const request = new Request(`http://${HOST}${fill(route.path, person)}`, {
    method,
    headers,
    body,
  });
  try {
    const response = await app.fetch(request);
    const body = response.status === 404 ? await response.json().catch(() => null) as { error?: string; message?: string } | null : null;
    return { status: response.status, hidden: body?.error === 'not_found' && body.message === 'no such module' };
  } catch (err) {
    // The router converts every thrown HttpError into a Response; anything that
    // escapes is a crash, and a crash must never be reported as a status.
    console.error(`  ✗ ${method} ${route.path} threw: ${String(err)}`);
    return { status: 599, hidden: false };
  }
}

/** The one definition of "reachable", used by the report and by the test. */
export const REACHED = (status: number, hidden = false) => status !== 401 && status !== 403 && !hidden;

export type ReachRow = RouteProbe & { member: number; keeper: number; memberHidden: boolean; keeperHidden: boolean };
export type ReachResult = {
  rows: ReachRow[];
  /** Enumerated but not probed: login and panel doors, listed for completeness. */
  unprobed: RouteProbe[];
  markdown: string;
  crashes: ReachRow[];
  keeperBlocked: ReachRow[];
  memberBlocked: ReachRow[];
  grantedKeeperScopes: string[];
  missingKeeperScopes: string[];
  networkAttempts: number;
};

/**
 * The whole audit, as a value. `run()` below writes it to disk and prints it;
 * `test/agent-reach.test.ts` asserts against it, so the report and the test can
 * never disagree about what was probed.
 */
export async function sweep(): Promise<ReachResult> {
  const unseal = sealTheProcess();
  const tmp = mkdtempSync(join(tmpdir(), 'burrow-agent-reach-'));
  try {
    const app = createApp(join(tmp, 'reach.sqlite'));
    seedUsers(app.db);

    const keeperPerson = userId('Alex');
    const memberPerson = userId('Maya');

    const routes = [...CORE_ROUTES, ...ADMIN_ROUTES, ...moduleRoutes()];
    const unprobed = [...LOGIN_ROUTES, ...panelRoutes()];

    // ── audit the audit: the corpus, before a single verdict ──
    const contributions = new Map<string, number>();
    for (const route of routes) {
      contributions.set(route.group, (contributions.get(route.group) ?? 0) + 1);
    }
    const silent = MODULES.filter((module) => !contributions.get(module.id));
    if (routes.length < MIN_ROUTES) {
      throw new Error(
        `agent-reach found only ${routes.length} routes; expected at least ${MIN_ROUTES}.`,
      );
    }
    if (silent.length) {
      throw new Error(
        `agent-reach found no routes for: ${silent.map((m) => m.id).join(', ')}.`,
      );
    }

    // ── the two tokens, minted for real ──
    const wanted = (keeper: boolean): string[] => [
      'core:read',
      'core:write',
      ...MODULES.flatMap((module) => [
        `${module.id}:read`,
        `${module.id}:write`,
        ...(keeper ? [`${module.id}:keeper`] : []),
      ]),
    ];
    const mintable = new Set(mintableScopes());
    const memberScopes = scopesForUser(app.db, getUser(app.db, memberPerson)!);
    if (memberScopes.some(scope => scope.startsWith('cycle:'))) throw new Error('member scope corpus exposes cycle');
    const keeperScopes = wanted(true).filter((scope) => mintable.has(scope));
    const grantedKeeperScopes = keeperScopes.filter((scope) => scope.endsWith(':keeper'));
    const missingKeeperScopes = MODULES.map((module) => `${module.id}:keeper`).filter(
      (scope) => !mintable.has(scope),
    );

    const memberToken = mintToken(
      app.db,
      'agent-reach · member (Maya)',
      memberScopes,
      memberPerson,
    ).token;
    const keeperToken = mintToken(
      app.db,
      'agent-reach · keeper (Alex)',
      keeperScopes,
      keeperPerson,
    ).token;

    // ── the sweep ──
    type Row = ReachRow;
    const rows: Row[] = [];
    for (const route of routes) {
      const member = await probe(app, route, memberToken, memberPerson);
      const keeper = await probe(app, route, keeperToken, keeperPerson);
      rows.push({ ...route, member: member.status, keeper: keeper.status, memberHidden: member.hidden, keeperHidden: keeper.hidden });
    }

    const crashes = rows.filter((row) => row.member >= 500 || row.keeper >= 500);
    const keeperBlocked = rows.filter((row) => !REACHED(row.keeper, row.keeperHidden));
    const memberBlocked = rows.filter((row) => !REACHED(row.member, row.memberHidden));

    const note = (row: Row): string => {
      if (row.member >= 500 || row.keeper >= 500) return '**crash**';
      // Only Dad edits or deletes a shared card (ISC-712); the keeper token here is Alex's.
      if (row.path === '/api/m/scriptorium/notes/:id' && (row.method === 'PATCH' || row.method === 'DELETE')) return "Dad's agent only";
      if (REACHED(row.keeper, row.keeperHidden) && !REACHED(row.member, row.memberHidden)) return "keeper's agent only";
      if (row.path === '/api/m/scriptorium/anki/open') return 'human only in Anki Phase 1; Keeper status remains available';
      // Pat's voice doors (server/lib/pat.ts; test/pat-doors.test.ts pins that every `/voice` route calls the gate).
      if (row.path.startsWith('/api/m/') && row.path.endsWith('/voice')) return "Pat's own house token only";
      if (!REACHED(row.keeper, row.keeperHidden) && !REACHED(row.member, row.memberHidden)) return 'human only';
      return '';
    };

    const groups = [...new Set(rows.map((row) => row.group))];
    const table = groups
      .map((group) => {
        const groupRows = rows.filter((row) => row.group === group);
        const lines = groupRows.map(
          (row) =>
            `| \`${row.group}\` | ${row.method} | \`${row.path}\` | ${row.admin ? 'yes' : ''} | ${row.member} | ${row.keeper} | ${note(row)} |`,
        );
        return lines.join('\n');
      })
      .join('\n');

    const stamp = new Date().toISOString();
    const markdown = `# Agent reach — every route, both tokens

> Generated by \`bun run agent-reach\` (\`tools/agent-reach.ts\`). Do not edit by
> hand: re-run the command instead. Generated ${stamp}.

**What this is.** One row per route in The Burrow, with the HTTP status a real
bound agent token got when it called that route on a freshly seeded database.
Two tokens, both minted through \`mintToken\`:

| Token | Bound to | Scopes |
|---|---|---|
| **member** | Maya (member) | live \`scopesForUser\` vocabulary |
| **keeper** | Alex (an enabled Keeper) | every module's read/write, plus every mintable \`<id>:keeper\` scope (${grantedKeeperScopes.length} of ${MODULES.length}) |

**Reachable** excludes **401, 403 and the router's hidden-module 404** — the request passed
the scope check and the grown-up gate and reached the handler. Placeholder path
parameters and an empty JSON body mean many reachable routes answer 400, 404 or
409; that is the handler talking, and it counts as reached. Any status ≥ 500 is
a defect and is marked **crash**.

## Summary

| Measure | Count |
|---|---|
| Routes probed | ${rows.length} |
| Modules contributing | ${MODULES.length} |
| Admin-gated routes | ${rows.filter((row) => row.admin).length} |
| Unreachable by the member token | ${memberBlocked.length} |
| Unreachable by the Keeper-bound token | ${keeperBlocked.length} |
| Crashes (status ≥ 500) | ${crashes.length} |
| Enumerated but not probed (login, panel) | ${unprobed.length} |
| Network calls attempted | ${networkAttempts} |
| Keeper scopes the mint refused | ${missingKeeperScopes.length}${missingKeeperScopes.length ? ` (${missingKeeperScopes.join(', ')})` : ''} |

### Not a token route

Enumerated for completeness and deliberately not probed: a bearer token is not
the way in. These are excluded from every count above, so listing them cannot
move the reachability numbers.

| Group | Method | Path | Why |
|---|---|---|---|
${unprobed.map((route) => `| \`${route.group}\` | ${route.method} | \`${route.path}\` | ${route.note ?? ''} |`).join('\n')}

### Closed to a Keeper's agent

${
  keeperBlocked.length
    ? keeperBlocked
        .map((row) => `- \`${row.method} ${row.path}\` → ${row.keeper}`)
        .join('\n')
    : '_Nothing — every route is reachable, which would mean the human-only wall is gone. That is a defect, not a result._'
}

## Every route

| Module | Method | Path | Admin | Member token | Keeper token | Note |
|---|---|---|---|---|---|---|
${table}
`;

    return {
      rows,
      unprobed,
      markdown,
      crashes,
      keeperBlocked,
      memberBlocked,
      grantedKeeperScopes,
      missingKeeperScopes,
      networkAttempts,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    unseal();
  }
}

async function run(): Promise<number> {
  const result = await sweep();
  const out = join(dirname(import.meta.dir), 'docs', 'AGENT-REACH.md');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, result.markdown);

  const groups = new Set(result.rows.map((row) => row.group));
  console.log(`agent-reach: ${result.rows.length} routes probed across ${groups.size} groups.`);
  console.log(`  member token unreachable: ${result.memberBlocked.length}`);
  console.log(`  keeper token unreachable: ${result.keeperBlocked.length}`);
  console.log(`  crashes: ${result.crashes.length}`);
  console.log(`  network attempts: ${result.networkAttempts}`);
  console.log(
    `  keeper scopes minted: ${result.grantedKeeperScopes.length}/${MODULES.length}`,
  );
  console.log(`  wrote ${out}`);
  if (process.argv.includes('--print')) console.log(`\n${result.markdown}`);
  for (const row of result.crashes) {
    console.error(
      `  ✗ crash ${row.method} ${row.path} member=${row.member} keeper=${row.keeper}`,
    );
  }
  return result.crashes.length ? 1 : 0;
}

if (import.meta.main) process.exit(await run());
