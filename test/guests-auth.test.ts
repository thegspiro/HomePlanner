import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  COOKIE,
  createUser,
  getUser,
  KEEPER_SCOPES,
  listGrants,
  mintableScopes,
  PARENTS_ONLY_MODULES,
  resolveActor,
  scopesForUser,
  setDisabled,
  setGrants,
  setSecret,
  updateUser,
  type Role,
  type User,
} from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;

let tmp: string;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('guest-auth')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function createGuest(app: App, name = 'Nana'): User {
  const role: Role = 'guest';
  return createUser(app.db, {
    name,
    username: `${name.toLowerCase()}.guest`,
    role,
    auth_kind: 'password',
    glyph: '🕯',
    sort: 90,
  });
}

function request(path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function sessionFor(app: App, id: string): string {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(raw),
      id,
      at.toISOString(),
      new Date(at.getTime() + 60_000).toISOString(),
      'guest-auth-test',
    );
  return `${COOKIE}=${raw}`;
}

function actorFor(app: App, id: string) {
  return resolveActor(app.db, request('/api/session', { cookie: sessionFor(app, id) }));
}

async function login(app: App, username: string, secret: string, ip: string): Promise<Response> {
  return app.fetch(
    request('/api/session', {
      method: 'POST',
      body: { username, secret },
    }),
    ip,
  );
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-guests-auth-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('guest authentication and grants', () => {
  test('guest is a persisted role with an active-by-default standing', () => {
    const app = freshApp();
    const guest = createGuest(app);

    expect(guest).toMatchObject({
      name: 'Nana',
      username: 'nana.guest',
      role: 'guest',
      disabled_at: null,
    });
  });

  test('scope derivation preserves admin/member access and grants guests only named modules', () => {
    const app = freshApp();
    const guest = createGuest(app);

    expect(actorFor(app, userId('Alex')).scopes).toEqual(['*']);
    // A member holds the family vocabulary EXCEPT parents-only and keeper-by-proxy
    // scopes: those exist only so an agent can act FOR a Keeper, and are not
    // part of any person's own access. This is narrower than the vocabulary,
    // never wider — and it is what makes `resolveActor`'s cap strip the scope
    // from a member-bound token.
    const memberScopes = actorFor(app, userId('Nora')).scopes;
    expect(memberScopes).toEqual(
      scopesForUser(app.db, getUser(app.db, userId('Nora'))!),
    );
    expect(KEEPER_SCOPES.length).toBeGreaterThan(0);
    expect(PARENTS_ONLY_MODULES.size).toBe(0);
    expect(memberScopes.length).toBe(mintableScopes().length - KEEPER_SCOPES.length - PARENTS_ONLY_MODULES.size * 2);
    for (const mod of PARENTS_ONLY_MODULES) {
      expect(memberScopes.some(scope => scope.startsWith(`${mod}:`))).toBe(false);
    }
    for (const scope of KEEPER_SCOPES) expect(memberScopes).not.toContain(scope);
    expect(actorFor(app, guest.id).scopes).toEqual(['core:read']);

    setGrants(app.db, guest.id, ['map']);
    expect(listGrants(app.db, guest.id)).toEqual(['map']);
    expect(actorFor(app, guest.id).scopes).toEqual([
      'core:read',
      'map:read',
      'map:write',
    ]);
  });

  test('grant replacement rejects unknown modules and non-guests without changing rows', () => {
    const app = freshApp();
    const guest = createGuest(app);
    setGrants(app.db, guest.id, ['map']);

    expect(() => setGrants(app.db, guest.id, ['map', 'not-a-module'])).toThrow(
      'not-a-module',
    );
    expect(listGrants(app.db, guest.id)).toEqual(['map']);

    expect(() => setGrants(app.db, userId('Nora'), ['map'])).toThrow('guests');
    expect(listGrants(app.db, userId('Nora'))).toEqual([]);
  });

  test('disabled login is generic and a live or stray session resolves anonymous', async () => {
    const app = freshApp();
    const guest = createGuest(app);
    await setSecret(app.db, guest.id, 'candle-window-42');

    const signedIn = await login(app, 'nana.guest', 'candle-window-42', '198.51.100.1');
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    expect(
      await (await app.fetch(request('/api/session', { cookie }))).json(),
    ).toMatchObject({ user: { name: 'Nana' } });

    const wrong = await login(app, 'nana.guest', 'wrong-password', '198.51.100.2');
    setDisabled(app.db, guest.id, true);

    expect(
      app.db
        .query<{ disabled_at: string | null }, [string]>(
          'SELECT disabled_at FROM users WHERE id = ?',
        )
        .get(guest.id)!.disabled_at,
    ).not.toBeNull();
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?',
        )
        .get(guest.id)!.n,
    ).toBe(0);

    const afterDisable = await app.fetch(request('/api/session', { cookie }));
    expect(await afterDisable.json()).toEqual({ user: null });

    const strayCookie = sessionFor(app, guest.id);
    const stray = await app.fetch(request('/api/session', { cookie: strayCookie }));
    expect(await stray.json()).toEqual({ user: null });

    const disabled = await login(app, 'nana.guest', 'candle-window-42', '198.51.100.3');
    expect(disabled.status).toBe(401);
    expect(await disabled.json()).toEqual(await wrong.json());

    setDisabled(app.db, guest.id, false);
    expect(
      app.db
        .query<{ disabled_at: string | null }, [string]>(
          'SELECT disabled_at FROM users WHERE id = ?',
        )
        .get(guest.id)!.disabled_at,
    ).toBeNull();
    expect((await login(app, 'nana.guest', 'candle-window-42', '198.51.100.4')).status).toBe(
      200,
    );
  });

  test('a role change away from guest revokes grants for good', () => {
    const app = freshApp();
    const guest = createGuest(app);
    setGrants(app.db, guest.id, ['map']);
    expect(listGrants(app.db, guest.id)).toEqual(['map']);

    updateUser(app.db, guest.id, { role: 'member' });
    expect(listGrants(app.db, guest.id)).toEqual([]);

    updateUser(app.db, guest.id, { role: 'guest' });
    expect(listGrants(app.db, guest.id)).toEqual([]);
    expect(scopesForUser(app.db, getUser(app.db, guest.id)!)).toEqual(['core:read']);
  });
});
