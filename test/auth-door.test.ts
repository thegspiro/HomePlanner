import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, setSecret } from '../server/auth.ts';
import { did, rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;
type RequestInit = {
  method?: string;
  body?: unknown;
  cookie?: string;
  host?: string;
  headers?: Record<string, string>;
};

let tmp: string;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('auth-door')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function req(path: string, init: RequestInit = {}): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: init.host ?? 'burrow.local',
    ...init.headers,
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function sessionFor(app: App, name: string): string {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(raw),
      userId(name),
      at.toISOString(),
      new Date(at.getTime() + 60_000).toISOString(),
      'auth-door-test',
    );
  return `${COOKIE}=${raw}`;
}

async function responseJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function login(
  app: App,
  username: string,
  secret: string,
  ip = '198.51.100.10',
  secure = false,
): Promise<Response> {
  return app.fetch(
    req('/api/session', {
      method: 'POST',
      body: { username, secret },
    }),
    ip,
    secure,
  );
}

const personInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'Luna Lovegood',
  username: 'luna.lovegood',
  role: 'member',
  auth_kind: 'password',
  glyph: '🐇',
  secret: 'moon-rabbit-8',
  ...overrides,
});

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-auth-door-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('the auth door', () => {
  test('username login round-trips a session and returns the username', async () => {
    const app = freshApp();
    await setSecret(app.db, userId('Maya'), 'copper-willow-42');

    const signedIn = await login(app, 'maya', 'copper-willow-42');
    expect(signedIn.status).toBe(200);
    expect(await responseJson(signedIn.clone())).toMatchObject({
      id: userId('Maya'),
      name: 'Maya',
      username: 'maya',
    });

    const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    const session = await app.fetch(req('/api/session', { cookie }));
    expect(session.status).toBe(200);
    expect(await responseJson<{ user: { name: string } }>(session)).toMatchObject({
      user: { name: 'Maya' },
    });
  });

  test('username lookup tolerates surrounding whitespace and letter case', async () => {
    const app = freshApp();
    await setSecret(app.db, userId('Sam'), 'garden-window-8');

    const response = await login(app, '  sam  ', 'garden-window-8');
    expect(response.status).toBe(200);
    expect(await responseJson<{ username: string }>(response)).toMatchObject({
      username: 'sam',
    });
  });

  test('an unknown username gets the uniform 401 and records a null-user attempt', async () => {
    const app = freshApp();
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');

    const unknown = await login(app, 'nobody.local', 'lantern-meadow-11', '198.51.100.11');
    const wrong = await login(app, 'alex', 'not-the-password', '198.51.100.12');
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await responseJson(unknown)).toEqual(await responseJson(wrong));

    const attempts = app.db
      .query<{ user_id: string | null; ip: string | null; ok: number }, []>(
        'SELECT user_id, ip, ok FROM login_attempts ORDER BY id',
      )
      .all();
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toEqual({ user_id: null, ip: '198.51.100.11', ok: 0 });
    expect(attempts[1]).toEqual({
      user_id: userId('Alex'),
      ip: '198.51.100.12',
      ok: 0,
    });
  });

  test('one ten-failure budget locks a user regardless of source address', async () => {
    const app = freshApp();
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');

    const failures: number[] = [];
    for (let index = 0; index < 10; index++) {
      failures.push(
        (await login(app, 'nora', 'wrong-password', `198.51.100.${index + 1}`)).status,
      );
    }
    expect(failures).toEqual(Array.from({ length: 10 }, () => 401));
    expect(
      (await login(app, 'nora', 'cathedral-4821', '203.0.113.1')).status,
    ).toBe(429);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM login_attempts WHERE user_id = ? AND ok = 0',
        )
        .get(userId('Nora'))!.n,
    ).toBe(10);
  });

  test('session cookies last about 365 days', async () => {
    const app = freshApp();
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');

    const response = await login(app, 'alex', 'lantern-meadow-11');
    expect(response.status).toBe(200);
    const maxAge = Number(
      response.headers.get('set-cookie')!.match(/(?:^|;\s*)Max-Age=(\d+)/)?.[1],
    );
    expect(maxAge).toBeGreaterThanOrEqual(364 * 86_400);
    expect(maxAge).toBeLessThanOrEqual(366 * 86_400);
  });

  test('Secure is present exactly when the trusted entrypoint marks the login secure', async () => {
    const app = freshApp();
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');

    const lan = await login(app, 'alex', 'lantern-meadow-11', '198.51.100.20', false);
    const tunnel = await login(app, 'alex', 'lantern-meadow-11', '198.51.100.21', true);
    expect(lan.status).toBe(200);
    expect(tunnel.status).toBe(200);
    expect(lan.headers.get('set-cookie')).not.toMatch(/(?:^|;\s*)Secure(?:;|$)/);
    expect(tunnel.headers.get('set-cookie')).toMatch(/(?:^|;\s*)Secure(?:;|$)/);
  });

  test('the host allowlist returns 421 for other hosts and unset means passthrough', async () => {
    const app = freshApp();
    const original = process.env.BURROW_ALLOWED_HOSTS;
    try {
      process.env.BURROW_ALLOWED_HOSTS = 'BURROW.LOCAL:7780, public.example';
      const refused = await app.fetch(req('/api/session', { host: 'burrow.local' }));
      expect(refused.status).toBe(421);
      expect(await responseJson<{ error: string; message: string }>(refused)).toEqual({
        error: 'misdirected_request',
        message: 'that host is not allowed',
      });

      const allowed = await app.fetch(req('/api/session', { host: 'burrow.local:7780' }));
      expect(allowed.status).toBe(200);

      delete process.env.BURROW_ALLOWED_HOSTS;
      const passthrough = await app.fetch(req('/api/session', { host: 'anything.example' }));
      expect(passthrough.status).toBe(200);
    } finally {
      if (original === undefined) delete process.env.BURROW_ALLOWED_HOSTS;
      else process.env.BURROW_ALLOWED_HOSTS = original;
    }
  });

  test('the LAN panel is hidden from requests carrying Cloudflare identity', async () => {
    const app = freshApp();
    const lan = await app.fetch(req('/api/panel'));
    const tunnel = await app.fetch(
      req('/api/panel', { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
    );
    expect(lan.status).toBe(200);
    expect(tunnel.status).toBe(404);
  });

  test('/api/users is gone for both anonymous and signed-in admin requests', async () => {
    const app = freshApp();
    const anonymous = await app.fetch(req('/api/users'));
    const admin = await app.fetch(
      req('/api/users', { cookie: sessionFor(app, 'Alex') }),
    );
    expect(anonymous.status).toBe(404);
    expect(admin.status).toBe(404);
  });

  test('the shared eight-character floor covers admin create, admin reset, and setSecret', async () => {
    const app = freshApp();
    const admin = sessionFor(app, 'Alex');

    await expect(setSecret(app.db, userId('Nora'), '1234567')).rejects.toMatchObject({
      status: 400,
      message: 'a password needs at least 8 characters',
    });
    await setSecret(app.db, userId('Nora'), '12345678');

    const shortCreate = await app.fetch(
      req('/api/admin/people', {
        method: 'POST',
        cookie: admin,
        body: personInput({ secret: '1234567' }),
      }),
    );
    expect(shortCreate.status).toBe(400);
    expect(await responseJson<{ message: string }>(shortCreate)).toMatchObject({
      message: 'a password needs at least 8 characters',
    });
    expect(
      app.db
        .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users WHERE username = 'luna.lovegood'")
        .get()!.n,
    ).toBe(0);

    const created = await app.fetch(
      req('/api/admin/people', {
        method: 'POST',
        cookie: admin,
        body: personInput({ secret: '12345678' }),
      }),
    );
    expect(created.status).toBe(200);

    const before = app.db
      .query<{ secret_hash: string }, [string]>('SELECT secret_hash FROM users WHERE id = ?')
      .get(userId('Nora'))!.secret_hash;
    const shortReset = await app.fetch(
      req(`/api/admin/people/${userId('Nora')}/secret`, {
        method: 'POST',
        cookie: admin,
        body: { secret: '7654321' },
      }),
    );
    expect(shortReset.status).toBe(400);
    expect(await responseJson<{ message: string }>(shortReset)).toMatchObject({
      message: 'a password needs at least 8 characters',
    });
    expect(
      app.db
        .query<{ secret_hash: string }, [string]>('SELECT secret_hash FROM users WHERE id = ?')
        .get(userId('Nora'))!.secret_hash,
    ).toBe(before);

    const reset = await app.fetch(
      req(`/api/admin/people/${userId('Nora')}/secret`, {
        method: 'POST',
        cookie: admin,
        body: { secret: '87654321' },
      }),
    );
    expect(reset.status).toBe(200);
  });

  test('usernames are normalized, validated, and unique on create and patch', async () => {
    const app = freshApp();
    const admin = sessionFor(app, 'Alex');

    const invalidCreate = await app.fetch(
      req('/api/admin/people', {
        method: 'POST',
        cookie: admin,
        body: personInput({ username: 'not one' }),
      }),
    );
    expect(invalidCreate.status).toBe(400);
    expect(await responseJson<{ message: string }>(invalidCreate)).toMatchObject({
      message: 'username must look like first.last',
    });

    const duplicateCreate = await app.fetch(
      req('/api/admin/people', {
        method: 'POST',
        cookie: admin,
        body: personInput({ username: '  alex  ' }),
      }),
    );
    expect(duplicateCreate.status).toBe(400);
    expect(await responseJson<{ message: string }>(duplicateCreate)).toMatchObject({
      message: 'the username "alex" is already taken',
    });

    const created = await app.fetch(
      req('/api/admin/people', {
        method: 'POST',
        cookie: admin,
        body: personInput({ username: '  LUNA.LOVEGOOD  ' }),
      }),
    );
    expect(created.status).toBe(200);
    expect(await responseJson<{ username: string }>(created)).toMatchObject({
      username: 'luna.lovegood',
    });
    const lunaId = did('user', 'luna-lovegood');

    const invalidPatch = await app.fetch(
      req(`/api/admin/people/${lunaId}`, {
        method: 'PATCH',
        cookie: admin,
        body: { username: 'still not one' },
      }),
    );
    expect(invalidPatch.status).toBe(400);

    const duplicatePatch = await app.fetch(
      req(`/api/admin/people/${lunaId}`, {
        method: 'PATCH',
        cookie: admin,
        body: { username: 'sam' },
      }),
    );
    expect(duplicatePatch.status).toBe(400);
    expect(await responseJson<{ message: string }>(duplicatePatch)).toMatchObject({
      message: 'the username "sam" is already taken',
    });

    const patched = await app.fetch(
      req(`/api/admin/people/${lunaId}`, {
        method: 'PATCH',
        cookie: admin,
        body: { username: '  LUNA.LOVEGOOD2  ' },
      }),
    );
    expect(patched.status).toBe(200);
    expect(await responseJson<{ username: string }>(patched)).toMatchObject({
      username: 'luna.lovegood2',
    });
  });
});
