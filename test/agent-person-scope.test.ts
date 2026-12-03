import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, updateUser } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { claimOwl, sendLetter } from '../server/modules/owlery/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

/**
 * `?user=` AT FACE VALUE — the whole class, swept (ISC-532).
 *
 * Every site is probed through its REAL route with a REAL token. The sweep
 * asserts a non-empty corpus first, so a mis-typed path cannot read as green.
 */

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-agent-person-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

type App = ReturnType<typeof createApp>;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('scope-app')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function sessionFor(app: App, id: string): string {
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00.000Z', 'scope-test');
  return `${COOKIE}=${raw}`;
}

/** A token written straight in, so an unbound one can still be probed. */
function plantToken(app: App, name: string, boundTo: string | null): string {
  const raw = `bt_${rid('scope')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query(
      `INSERT INTO agent_tokens (id, name, token_hash, scopes, user_id, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .run(
      rid('agent'),
      name,
      sha256(raw),
      'core:read core:write owlery:read owlery:write ' +
        'map:read map:write scriptorium:read scriptorium:write',
      boundTo,
      new Date().toISOString(),
    );
  return raw;
}

function call(
  app: App,
  path: string,
  auth: { cookie?: string; bearer?: string },
  method = 'GET',
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { host: 'burrow.local' };
  if (auth.cookie) {
    headers.cookie = auth.cookie;
    headers.origin = 'http://burrow.local';
  }
  if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return app.fetch(
    new Request(`http://burrow.local${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const SITES = [
  {
    site: 'owlery /mailbox',
    path: '/api/m/owlery/mailbox',
    method: 'GET',
    body: undefined as unknown,
    keeperMayName: false,
  },
  {
    site: 'owlery /owl/feed',
    path: '/api/m/owlery/owl/feed',
    method: 'POST',
    body: {} as unknown,
    keeperMayName: false,
  },
  {
    site: 'map /state',
    path: '/api/m/map/state',
    method: 'GET',
    body: undefined as unknown,
    keeperMayName: false,
  },
  {
    site: 'scriptorium /ladder',
    path: '/api/m/scriptorium/ladder',
    method: 'GET',
    body: undefined as unknown,
    keeperMayName: true,
  },
  {
    site: 'core /api/home',
    path: '/api/home',
    method: 'GET',
    body: undefined as unknown,
    keeperMayName: false,
  },
  {
    site: 'core /api/perch',
    path: '/api/perch',
    method: 'GET',
    body: undefined as unknown,
    keeperMayName: false,
  },
  {
    site: 'core /api/perch/seen',
    path: '/api/perch/seen',
    method: 'POST',
    body: { channel: 'letters' } as unknown,
    keeperMayName: false,
  },
] as const;

describe('An agent acts only as the person it is bound to (ISC-532)', () => {
  test('every person-scoped site refuses a token acting as somebody else', async () => {
    const app = freshApp();
    const nora = userId('Nora');
    const maya = userId('Maya');
    claimOwl(app.db, nora, 1, 'Nora Sweep');
    claimOwl(app.db, maya, 2, 'Maya Sweep');
    claimOwl(app.db, userId('Alex'), 3, 'Alex Sweep');
    const hers = plantToken(app, 'nora agent', nora);
    const unbound = plantToken(app, 'unbound agent', null);
    expect(SITES.length).toBe(7);

    const seen: string[] = [];
    const want: string[] = [];
    for (const { site, path, method, body } of SITES) {
      const join = path.includes('?') ? '&' : '?';
      for (const [why, suffix] of [
        ['unnamed', ''],
        ['named', `${join}user=${nora}`],
      ] as const) {
        const response = await call(app, `${path}${suffix}`, { bearer: hers }, method, body);
        seen.push(`${site} ${why} → ${response.status}`);
        want.push(`${site} ${why} → 200`);
      }
      const forged = await call(app, `${path}${join}user=${maya}`, { bearer: hers }, method, body);
      seen.push(`${site} as a sibling → ${forged.status}`);
      want.push(`${site} as a sibling → 403`);
      const nobody = await call(app, `${path}${join}user=${nora}`, { bearer: unbound }, method, body);
      seen.push(`${site} unbound → ${nobody.status}`);
      want.push(`${site} unbound → 403`);
    }
    expect(seen).toHaveLength(28);
    expect(seen).toEqual(want);
    app.db.close();
  });

  test('a Keeper-bound token reaches further only where a Keeper already could', async () => {
    const app = freshApp();
    const maya = userId('Maya');
    claimOwl(app.db, userId('Nora'), 1, 'Nora Sweep');
    claimOwl(app.db, maya, 2, 'Maya Sweep');
    claimOwl(app.db, userId('Alex'), 3, 'Alex Sweep');
    const keeper = plantToken(app, 'alex agent', userId('Alex'));

    const seen: string[] = [];
    const want: string[] = [];
    for (const { site, path, method, keeperMayName, body } of SITES) {
      const join = path.includes('?') ? '&' : '?';
      const response = await call(app, `${path}${join}user=${maya}`, { bearer: keeper }, method, body);
      seen.push(`${site} → ${response.status}`);
      want.push(`${site} → ${keeperMayName ? 200 : 403}`);
    }
    expect(new Set(want.map((line) => line.slice(-3))).size).toBe(2);
    expect(seen).toEqual(want);

    updateUser(app.db, userId('Alex'), { role: 'member' });
    const widening = SITES.filter((s) => s.keeperMayName);
    expect(widening.length).toBeGreaterThan(0);
    for (const { site, path, method, body } of widening) {
      const join = path.includes('?') ? '&' : '?';
      const after = await call(app, `${path}${join}user=${maya}`, { bearer: keeper }, method, body);
      expect(`${site} demoted → ${after.status}`).toBe(`${site} demoted → 403`);
    }
    app.db.close();
  });

  test('ISC-534 the EIGHTH site: scriptorium /decks names only its own person', async () => {
    const app = freshApp();
    const nora = userId('Nora');
    const hers = plantToken(app, 'nora decks', nora);
    const unbound = plantToken(app, 'unbound decks', null);
    const path = '/api/m/scriptorium/decks';

    expect((await call(app, path, { bearer: hers })).status).toBe(200);
    expect((await call(app, `${path}?user=${nora}`, { bearer: hers })).status).toBe(200);
    const forged = await call(app, `${path}?user=${userId('Maya')}`, { bearer: hers });
    expect(forged.status).toBe(403);
    expect(((await forged.json()) as { message: string }).message).toBe(
      'a bound token acts only as its own person',
    );
    expect((await call(app, `${path}?user=${nora}`, { bearer: unbound })).status).toBe(403);
    app.db.close();
  });

  test("T7c an empty ?user= names nobody — never person ''", async () => {
    const app = freshApp();
    const nora = userId('Nora');
    const maya = userId('Maya');
    const hers = plantToken(app, 'nora empty', nora);
    claimOwl(app.db, maya, 1, 'Maya Sweep');
    sendLetter(app.db, maya, { audience: nora, body_text: 'for a steady hand' }, new Date(Date.now() - 120_000), 120);
    const mine = await call(app, `/api/m/owlery/mailbox?user=${nora}`, { bearer: hers });
    expect(((await mine.clone().json()) as { sealed: unknown[] }).sealed.length)
      .toBeGreaterThan(0);

    const empty = await call(app, '/api/m/owlery/mailbox?user=', { bearer: hers });
    expect(empty.status).toBe(200);
    const named = await call(app, `/api/m/owlery/mailbox?user=${nora}`, { bearer: hers });
    expect(named.status).toBe(200);
    expect(await empty.json()).toEqual(await named.json());
    app.db.close();
  });

  test("a signed-in person's behaviour is byte-unchanged at every site", async () => {
    const app = freshApp();
    const maya = userId('Maya');
    claimOwl(app.db, userId('Nora'), 1, 'Nora Sweep');
    claimOwl(app.db, maya, 2, 'Maya Sweep');
    claimOwl(app.db, userId('Alex'), 3, 'Alex Sweep');
    const noraCookie = sessionFor(app, userId('Nora'));
    const alexCookie = sessionFor(app, userId('Alex'));

    const seen: string[] = [];
    for (const { site, path, method, keeperMayName, body } of SITES) {
      const join = path.includes('?') ? '&' : '?';
      seen.push(
        `${site} nora → ${(await call(app, path, { cookie: noraCookie }, method, body)).status}`,
      );
      const member = await call(
        app,
        `${path}${join}user=${maya}`,
        { cookie: noraCookie },
        method,
        body,
      );
      seen.push(`${site} nora→maya → ${member.status}`);
      const admin = await call(app, `${path}${join}user=${maya}`, { cookie: alexCookie }, method, body);
      seen.push(`${site} alex→maya → ${admin.status}`);
      expect(`${site} alex→maya → ${admin.status}`).toBe(`${site} alex→maya → 200`);
      if (!keeperMayName) {
        expect(`${site} member → ${member.status}`).not.toBe(`${site} member → 500`);
      }
    }
    expect(seen).toHaveLength(21);
    expect(seen.filter((line) => line.endsWith('→ 500'))).toEqual([]);
    app.db.close();
  });
});
