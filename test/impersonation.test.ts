import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { ImpersonationBanner } from '../client/src/App.tsx';
import { createApp } from '../server/app.ts';
import { actorVia } from '../server/actor.ts';
import { audit, recentAudit } from '../server/audit.ts';
import {
  COOKIE,
  createUser,
  KEEPER_SCOPES,
  resolveActor,
  sessionIdFor,
  setGrants,
  type Actor,
} from '../server/auth.ts';
import { coreMigrations } from '../server/db.ts';
import { now, rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { CHRISTMAS_THEMES, themeBlock, tokenThemes } from './fixtures/christmas-looks.ts';

type App = ReturnType<typeof createApp>;

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-impersonation-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('impersonation')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function request(
  path = '/api/session',
  init: { cookie?: string; bearer?: string; method?: string; body?: unknown } = {},
): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function sessionFor(
  app: App,
  realUserId: string,
  actingAs: string | null,
  opts: { expiresAt?: string; withoutForeignKeys?: boolean } = {},
): { cookie: string; id: string } {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const id = sha256(raw);
  if (opts.withoutForeignKeys) app.db.exec('PRAGMA foreign_keys = OFF');
  try {
    app.db
      .query(
        `INSERT INTO sessions
           (id, user_id, created_at, expires_at, user_agent, acting_as)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        realUserId,
        now(),
        opts.expiresAt ?? new Date(Date.now() + 60_000).toISOString(),
        'impersonation-test',
        actingAs,
      );
  } finally {
    if (opts.withoutForeignKeys) app.db.exec('PRAGMA foreign_keys = ON');
  }
  return { cookie: `${COOKIE}=${raw}`, id };
}

function actingAs(app: App, sessionId: string): string | null {
  return app.db
    .query<{ acting_as: string | null }, [string]>(
      'SELECT acting_as FROM sessions WHERE id = ?',
    )
    .get(sessionId)!.acting_as;
}

function expectUser(actor: Actor, id: string): asserts actor is Extract<Actor, { kind: 'user' }> {
  expect(actor.kind).toBe('user');
  if (actor.kind !== 'user') throw new Error('expected a user actor');
  expect(actor.user.id).toBe(id);
}

describe('impersonation migration', () => {
  test('010 is additive and preserves legacy session and audit rows with NULL provenance', () => {
    const migrations = coreMigrations();
    const migration = migrations.find((item) => item.name === 'core/010_impersonation.sql');
    expect(migration).toBeDefined();
    if (!migration) return;

    const db = new Database(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    for (const item of migrations.filter((item) => item.name < migration.name)) {
      db.exec(item.sql);
    }
    db.query(
      `INSERT INTO users
         (id, slug, username, name, role, auth_kind, secret_hash, glyph, birthday, blurb, sort, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, 0, ?)`,
    ).run('legacy-user', 'legacy-user', 'legacy.user', 'Legacy', 'member', 'password', '🕯', now());
    db.query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    ).run('legacy-session', 'legacy-user', now(), new Date(Date.now() + 60_000).toISOString(), null);
    db.query(
      'INSERT INTO audit_log (at, actor, action, target, meta) VALUES (?, ?, ?, ?, ?)',
    ).run(now(), 'user:legacy-user', 'legacy.write', null, null);

    db.exec(migration.sql);

    const sessionColumns = db
      .query<{ name: string; notnull: number; type: string }, []>('PRAGMA table_info(sessions)')
      .all();
    const auditColumns = db
      .query<{ name: string; notnull: number; type: string }, []>('PRAGMA table_info(audit_log)')
      .all();
    expect(sessionColumns.find(({ name }) => name === 'acting_as')).toMatchObject({
      name: 'acting_as',
      notnull: 0,
      type: 'TEXT',
    });
    expect(auditColumns.find(({ name }) => name === 'via')).toMatchObject({
      name: 'via',
      notnull: 0,
      type: 'TEXT',
    });
    expect(
      db.query<{ table: string; from: string; to: string }, []>(
        'PRAGMA foreign_key_list(sessions)',
      ).all(),
    ).toContainEqual(expect.objectContaining({
      table: 'users',
      from: 'acting_as',
      to: 'id',
    }));
    expect(
      db.query<{ acting_as: string | null }, []>(
        "SELECT acting_as FROM sessions WHERE id = 'legacy-session'",
      ).get(),
    ).toEqual({ acting_as: null });
    expect(
      db.query<{ via: string | null }, []>(
        "SELECT via FROM audit_log WHERE action = 'legacy.write'",
      ).get(),
    ).toEqual({ via: null });
    db.close();
  });
});

describe('cookie actor impersonation', () => {
  test('an admin session becomes a member with minimal real-user provenance and member scopes', () => {
    const app = freshApp();
    const session = sessionFor(app, userId('Alex'), userId('Nora'));

    const actor = resolveActor(app.db, request('/api/session', { cookie: session.cookie }));

    expectUser(actor, userId('Nora'));
    expect(actor.via).toEqual({ id: userId('Alex'), name: 'Alex' });
    expect(actor.scopes).toContain('core:read');
    expect(actor.scopes).not.toContain('*');
    for (const keeperScope of KEEPER_SCOPES) expect(actor.scopes).not.toContain(keeperScope);
    expect(actingAs(app, session.id)).toBe(userId('Nora'));
  });

  test('an admin session becomes a guest with only that guest\'s live grants', () => {
    const app = freshApp();
    const guest = createUser(app.db, {
      name: 'Nana Test',
      username: 'nana.test',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
    });
    setGrants(app.db, guest.id, ['map']);
    const session = sessionFor(app, userId('Alex'), guest.id);

    const actor = resolveActor(app.db, request('/api/session', { cookie: session.cookie }));

    expectUser(actor, guest.id);
    expect(actor.via).toEqual({ id: userId('Alex'), name: 'Alex' });
    expect(actor.scopes).toEqual(['core:read', 'map:read', 'map:write']);
  });

  test('invalid targets and a non-admin real user clear acting_as and fall back to self', () => {
    const cases: Array<{
      label: string;
      prepare: (app: App) => { real: string; target: string; withoutForeignKeys?: boolean };
    }> = [
      {
        label: 'another admin',
        prepare: () => ({ real: userId('Alex'), target: userId('Sam') }),
      },
      {
        label: 'a disabled target',
        prepare: (app) => {
          app.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(now(), userId('Nora'));
          return { real: userId('Alex'), target: userId('Nora') };
        },
      },
      {
        label: 'a missing target',
        prepare: () => ({
          real: userId('Alex'),
          target: 'user_missing_impersonation_target',
          withoutForeignKeys: true,
        }),
      },
      {
        label: 'a real non-admin',
        prepare: () => ({ real: userId('Nora'), target: userId('Maya') }),
      },
    ];

    for (const { label, prepare } of cases) {
      const app = freshApp();
      const { real, target, withoutForeignKeys } = prepare(app);
      const session = sessionFor(app, real, target, { withoutForeignKeys });

      const actor = resolveActor(app.db, request('/api/session', { cookie: session.cookie }));

      expectUser(actor, real);
      expect(actor.via, label).toBeUndefined();
      expect(actingAs(app, session.id), label).toBeNull();
    }
  });

  test('disabled, missing, and expired real sessions remain anonymous before impersonation is considered', () => {
    const cases: Array<{
      label: string;
      real: string;
      prepare: (app: App) => { expiresAt?: string; withoutForeignKeys?: boolean };
    }> = [
      {
        label: 'disabled real user',
        real: userId('Alex'),
        prepare: (app) => {
          app.db
            .query('UPDATE users SET disabled_at = ? WHERE id = ?')
            .run(now(), userId('Alex'));
          return {};
        },
      },
      {
        label: 'missing real user',
        real: 'user_missing_real_session_owner',
        prepare: () => ({ withoutForeignKeys: true }),
      },
      {
        label: 'expired real session',
        real: userId('Alex'),
        prepare: () => ({ expiresAt: '2000-01-01T00:00:00.000Z' }),
      },
    ];

    for (const { label, real, prepare } of cases) {
      const app = freshApp();
      const session = sessionFor(app, real, userId('Nora'), prepare(app));

      const actor = resolveActor(app.db, request('/api/session', { cookie: session.cookie }));

      expect(actor, label).toEqual({ kind: 'anon', scopes: [] });
      // The established real-user guard returns before impersonation can read,
      // repair, or produce any user actor.
      expect(actingAs(app, session.id), label).toBe(userId('Nora'));
    }
  });

  test('Bearer precedence never reads sessions or acting_as', () => {
    const app = freshApp();
    const rawToken = `bt_${crypto.randomUUID().replaceAll('-', '')}`;
    app.db
      .query(
        `INSERT INTO agent_tokens
           (id, name, token_hash, scopes, created_at, last_used_at, revoked_at, user_id)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)`,
      )
      .run('agent-impersonation-proof', 'impersonation proof', sha256(rawToken), 'core:read', now());
    const session = sessionFor(app, userId('Alex'), userId('Nora'));

    // A runtime proof: a Bearer resolution that touches the cookie session or
    // its acting_as column now fails with "no such table: sessions".
    app.db.exec('DROP TABLE sessions');
    const actor = resolveActor(
      app.db,
      request('/api/session', { bearer: rawToken, cookie: session.cookie }),
    );

    expect(actor).toEqual({
      kind: 'agent',
      id: 'agent-impersonation-proof',
      name: 'impersonation proof',
      scopes: ['core:read'],
      user_id: null,
    });
  });
});

describe('audit provenance', () => {
  test('writes and recentAudit expose actor/via without changing normal attribution', () => {
    const app = freshApp();
    const session = sessionFor(app, userId('Alex'), userId('Nora'));
    const impersonated = resolveActor(
      app.db,
      request('/api/session', { cookie: session.cookie }),
    );
    expectUser(impersonated, userId('Nora'));
    audit(app.db, impersonated, 'impersonation.write', 'target-1', { proof: true });

    app.db.query('UPDATE sessions SET acting_as = NULL WHERE id = ?').run(session.id);
    const normal = resolveActor(app.db, request('/api/session', { cookie: session.cookie }));
    expectUser(normal, userId('Alex'));
    audit(app.db, normal, 'normal.write', 'target-2', {});

    const stored = app.db
      .query<{ actor: string; action: string; via: string | null }, []>(
        "SELECT actor, action, via FROM audit_log WHERE action IN ('impersonation.write', 'normal.write') ORDER BY id",
      )
      .all();
    expect(stored).toEqual([
      {
        actor: `user:${userId('Nora')}`,
        action: 'impersonation.write',
        via: `user:${userId('Alex')}`,
      },
      { actor: `user:${userId('Alex')}`, action: 'normal.write', via: null },
    ]);

    expect(recentAudit(app.db, 2).map(({ action, actor, via }) => ({ action, actor, via }))).toEqual([
      { action: 'normal.write', actor: `user:${userId('Alex')}`, via: null },
      {
        action: 'impersonation.write',
        actor: `user:${userId('Nora')}`,
        via: `user:${userId('Alex')}`,
      },
    ]);

    expect(actorVia(impersonated)).toBe(`user:${userId('Alex')}`);
    expect(actorVia(normal)).toBeNull();
  });
});

describe('impersonation routes and payloads', () => {
  test('the cookie session id helper identifies only the current request session', () => {
    const app = freshApp();
    const session = sessionFor(app, userId('Alex'), null);

    expect(sessionIdFor(request('/api/session', { cookie: session.cookie }))).toBe(session.id);
    expect(sessionIdFor(request())).toBeNull();
  });

  test('the real app impersonates Nora, attributes two module writes, and restores the exact session payload', async () => {
    const app = freshApp();
    const alex = sessionFor(app, userId('Alex'), null);
    const otherAlexSession = sessionFor(app, userId('Alex'), null);

    const baselineResponse = await app.fetch(
      request('/api/session', { cookie: alex.cookie }),
    );
    expect(baselineResponse.status).toBe(200);
    const baselineText = await baselineResponse.text();
    const baseline = JSON.parse(baselineText) as Record<string, unknown>;
    expect(baseline).not.toHaveProperty('impersonating');

    const started = await app.fetch(
      request(`/api/admin/impersonate/${userId('Nora')}`, {
        method: 'POST',
        cookie: alex.cookie,
      }),
    );
    expect(started.status).toBe(200);
    expect(await json<{ ok: boolean; as: { id: string; name: string } }>(started)).toEqual({
      ok: true,
      as: { id: userId('Nora'), name: 'Nora' },
    });
    expect(actingAs(app, alex.id)).toBe(userId('Nora'));
    expect(actingAs(app, otherAlexSession.id)).toBeNull();

    const sessionPayload = await json<{
      user: { id: string; name: string };
      nav: { href: string }[];
      impersonating?: {
        as: { id: string; name: string; glyph: string };
        real: { id: string; name: string };
      };
    }>(await app.fetch(request('/api/session', { cookie: alex.cookie })));
    expect(sessionPayload.user).toMatchObject({ id: userId('Nora'), name: 'Nora' });
    expect(sessionPayload.nav.some(({ href }) => href === '/admin')).toBe(false);
    expect(sessionPayload.impersonating).toEqual({
      as: { id: userId('Nora'), name: 'Nora', glyph: '🐈' },
      real: { id: userId('Alex'), name: 'Alex' },
    });

    const homePayload = await json<{
      nav: { href: string }[];
      impersonating?: {
        as: { id: string; name: string; glyph: string };
        real: { id: string; name: string };
      };
    }>(await app.fetch(request('/api/home', { cookie: alex.cookie })));
    expect(homePayload.nav.some(({ href }) => href === '/admin')).toBe(false);
    expect(homePayload.impersonating).toEqual(sessionPayload.impersonating);

    const deckRes = await app.fetch(
      request('/api/m/scriptorium/decks', {
        method: 'POST',
        cookie: alex.cookie,
        body: {
          name: 'The route contract',
          description: 'Wisdom for the impersonation route',
        },
      }),
    );
    expect(deckRes.status).toBe(200);
    const deckId = (await json<{ id: string }>(deckRes)).id;

    const grocery = await app.fetch(
      request('/api/m/grocery/items', {
        method: 'POST',
        cookie: alex.cookie,
        body: { name: 'Impersonation route tea', qty_note: 'one box' },
      }),
    );
    expect(grocery.status).toBe(200);
    const groceryId = (await json<{ id: string }>(grocery)).id;

    expect(
      app.db
        .query<{ created_by: string }, [string]>(
          'SELECT created_by FROM decks WHERE id = ?',
        )
        .get(deckId),
    ).toEqual({ created_by: userId('Nora') });
    expect(
      app.db
        .query<{ added_by: string | null }, [string]>(
          'SELECT added_by FROM grocery_items WHERE id = ?',
        )
        .get(groceryId),
    ).toEqual({ added_by: userId('Nora') });
    expect(
      app.db
        .query<{ action: string; actor: string; via: string | null }, []>(
          `SELECT action, actor, via FROM audit_log
            WHERE action IN ('scriptorium.deck.create', 'grocery.item.add')
            ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        action: 'scriptorium.deck.create',
        actor: `user:${userId('Nora')}`,
        via: `user:${userId('Alex')}`,
      },
      {
        action: 'grocery.item.add',
        actor: `user:${userId('Nora')}`,
        via: `user:${userId('Alex')}`,
      },
    ]);

    const desk = await app.fetch(
      request('/api/admin/people', { cookie: alex.cookie }),
    );
    expect(desk.status).toBe(403);
    expect((await json<{ message: string }>(desk)).message).toBe(
      "the keeper's desk is for grown-ups",
    );

    const ended = await app.fetch(
      request('/api/admin/impersonate', {
        method: 'DELETE',
        cookie: alex.cookie,
      }),
    );
    expect(ended.status).toBe(200);
    expect(await json<{ ok: boolean }>(ended)).toEqual({ ok: true });
    expect(actingAs(app, alex.id)).toBeNull();

    const endedAgain = await app.fetch(
      request('/api/admin/impersonate', {
        method: 'DELETE',
        cookie: alex.cookie,
      }),
    );
    expect(endedAgain.status).toBe(403);
    expect((await json<{ message: string }>(endedAgain)).message).toBe(
      "the keeper's desk is for grown-ups",
    );

    const restored = await app.fetch(
      request('/api/session', { cookie: alex.cookie }),
    );
    expect(restored.status).toBe(200);
    expect(await restored.text()).toBe(baselineText);

    expect(
      app.db
        .query<
          { action: string; actor: string; target: string | null; via: string | null },
          []
        >(
          `SELECT action, actor, target, via FROM audit_log
            WHERE action IN ('admin.impersonate.start', 'admin.impersonate.end')
            ORDER BY id`,
        )
        .all(),
    ).toEqual([
      {
        action: 'admin.impersonate.start',
        actor: `user:${userId('Alex')}`,
        target: userId('Nora'),
        via: null,
      },
      {
        action: 'admin.impersonate.end',
        actor: `user:${userId('Alex')}`,
        target: userId('Nora'),
        via: null,
      },
    ]);
  });

  test('start validates targets, permits a guest, and changes only the cookie session', async () => {
    const app = freshApp();
    const alex = sessionFor(app, userId('Alex'), null);
    const otherAlexSession = sessionFor(app, userId('Alex'), null);
    const guest = createUser(app.db, {
      name: 'Nana Route',
      username: 'nana.route',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
    });

    const guestStart = await app.fetch(
      request(`/api/admin/impersonate/${guest.id}`, {
        method: 'POST',
        cookie: alex.cookie,
      }),
    );
    expect(guestStart.status).toBe(200);
    expect(await json<{ ok: boolean; as: { id: string; name: string } }>(guestStart)).toEqual({
      ok: true,
      as: { id: guest.id, name: guest.name },
    });
    expect(actingAs(app, alex.id)).toBe(guest.id);
    expect(actingAs(app, otherAlexSession.id)).toBeNull();
    expect(
      (
        await app.fetch(
          request('/api/admin/impersonate', {
            method: 'DELETE',
            cookie: alex.cookie,
          }),
        )
      ).status,
    ).toBe(200);

    const adminTarget = await app.fetch(
      request(`/api/admin/impersonate/${userId('Sam')}`, {
        method: 'POST',
        cookie: alex.cookie,
      }),
    );
    expect(adminTarget.status).toBe(403);
    expect((await json<{ message: string }>(adminTarget)).message).toBe(
      'you can only see the Burrow as a member or a guest',
    );

    app.db
      .query('UPDATE users SET disabled_at = ? WHERE id = ?')
      .run(now(), userId('Nora'));
    const disabledTarget = await app.fetch(
      request(`/api/admin/impersonate/${userId('Nora')}`, {
        method: 'POST',
        cookie: alex.cookie,
      }),
    );
    expect(disabledTarget.status).toBe(400);

    const missingTarget = await app.fetch(
      request('/api/admin/impersonate/user_missing_route_target', {
        method: 'POST',
        cookie: alex.cookie,
      }),
    );
    expect(missingTarget.status).toBe(404);
    expect(actingAs(app, alex.id)).toBeNull();
    expect(actingAs(app, otherAlexSession.id)).toBeNull();
  });

  test('members hit the exact Keeper gate on start and inactive end', async () => {
    const app = freshApp();
    const nora = sessionFor(app, userId('Nora'), null);
    for (const route of [
      { method: 'POST', path: `/api/admin/impersonate/${userId('Maya')}` },
      { method: 'DELETE', path: '/api/admin/impersonate' },
    ]) {
      const response = await app.fetch(
        request(route.path, { method: route.method, cookie: nora.cookie }),
      );
      expect(response.status).toBe(403);
      expect((await json<{ message: string }>(response)).message).toBe(
        "the keeper's desk is for grown-ups",
      );
    }
  });

  test('Bearer precedence is unchanged and cannot start or end a cookie impersonation', async () => {
    const app = freshApp();
    const alex = sessionFor(app, userId('Alex'), null);
    const rawToken = `bt_${crypto.randomUUID().replaceAll('-', '')}`;
    app.db
      .query(
        `INSERT INTO agent_tokens
           (id, name, token_hash, scopes, created_at, last_used_at, revoked_at, user_id)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)`,
      )
      .run('agent-route-precedence', 'route precedence', sha256(rawToken), 'core:read', now());

    const before = await app.fetch(
      request('/api/session', { cookie: alex.cookie, bearer: rawToken }),
    );
    expect(before.status).toBe(200);
    const beforeText = await before.text();
    expect(beforeText).toBe('{"user":null}');

    expect(
      (
        await app.fetch(
          request(`/api/admin/impersonate/${userId('Nora')}`, {
            method: 'POST',
            cookie: alex.cookie,
          }),
        )
      ).status,
    ).toBe(200);
    expect(actingAs(app, alex.id)).toBe(userId('Nora'));

    const during = await app.fetch(
      request('/api/session', { cookie: alex.cookie, bearer: rawToken }),
    );
    expect(during.status).toBe(200);
    expect(await during.text()).toBe(beforeText);

    for (const route of [
      { method: 'POST', path: `/api/admin/impersonate/${userId('Maya')}` },
      { method: 'DELETE', path: '/api/admin/impersonate' },
    ]) {
      const response = await app.fetch(
        request(route.path, {
          method: route.method,
          cookie: alex.cookie,
          bearer: rawToken,
        }),
      );
      expect(response.status).toBe(403);
      expect((await json<{ message: string }>(response)).message).toBe(
        "the keeper's desk is for grown-ups",
      );
      expect(actingAs(app, alex.id)).toBe(userId('Nora'));
    }
  });

  for (const legacyScope of ['admin', '*']) {
    test(`a legacy ${legacyScope} Bearer cannot mutate or audit a cookie impersonation`, async () => {
      const app = freshApp();
      const alex = sessionFor(app, userId('Alex'), null);
      const rawToken = `bt_${crypto.randomUUID().replaceAll('-', '')}`;
      app.db
        .query(
          `INSERT INTO agent_tokens
             (id, name, token_hash, scopes, created_at, last_used_at, revoked_at, user_id)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)`,
        )
        .run(
          `agent-route-legacy-${legacyScope}`,
          `legacy ${legacyScope} route token`,
          sha256(rawToken),
          legacyScope === 'admin' ? 'core:read admin' : legacyScope,
          now(),
        );

      const start = await app.fetch(
        request(`/api/admin/impersonate/${userId('Nora')}`, {
          method: 'POST',
          cookie: alex.cookie,
          bearer: rawToken,
        }),
      );
      expect(start.status).toBe(403);
      expect((await json<{ message: string }>(start)).message).toBe(
        "the keeper's desk is for grown-ups",
      );
      expect(actingAs(app, alex.id)).toBeNull();

      app.db
        .query('UPDATE sessions SET acting_as = ? WHERE id = ?')
        .run(userId('Nora'), alex.id);
      const end = await app.fetch(
        request('/api/admin/impersonate', {
          method: 'DELETE',
          cookie: alex.cookie,
          bearer: rawToken,
        }),
      );
      expect(end.status).toBe(403);
      expect((await json<{ message: string }>(end)).message).toBe(
        "the keeper's desk is for grown-ups",
      );
      expect(actingAs(app, alex.id)).toBe(userId('Nora'));

      expect(
        app.db
          .query<{ n: number }, []>(
            `SELECT COUNT(*) AS n FROM audit_log
              WHERE action IN ('admin.impersonate.start', 'admin.impersonate.end')`,
          )
          .get()!.n,
      ).toBe(0);
    });
  }
});

function clientSource(path: string): string {
  return readFileSync(join(import.meta.dir, '..', 'client', 'src', path), 'utf8');
}

function sourceBetween(source: string, start: string, end: string, label: string): string {
  const startAt = source.indexOf(start);
  const endAt = source.indexOf(end, startAt + start.length);
  expect(startAt, `${label} start needle exists`).toBeGreaterThanOrEqual(0);
  expect(endAt, `${label} end needle exists`).toBeGreaterThan(startAt);
  return source.slice(startAt, endAt);
}

function contrast(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const channels = hex
      .slice(1)
      .match(/.{2}/g)!
      .map((part) => Number.parseInt(part, 16) / 255)
      .map((value) =>
        value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4,
      );
    return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  };
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function token(block: string, name: string): string {
  const value = block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
  if (!value) throw new Error(`missing token: ${name}`);
  return value;
}

describe('impersonation client', () => {
  test('the pure banner announces the borrowed view and exposes an explicit exit button', () => {
    const html = renderToStaticMarkup(
      ImpersonationBanner({
        as: { id: userId('Nora'), name: 'Nora', glyph: '✨' },
        onExit: () => undefined,
      }),
    );

    expect(html.length, 'banner render corpus is non-empty').toBeGreaterThan(0);
    expect(html).toContain('role="status"');
    expect(html).toContain('You&#x27;re seeing the Burrow as');
    expect(html).toContain('<b>Nora</b>');
    expect(html).toContain('Back to yourself');
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).toContain('min-height:44px');
  });

  test('the API exports the reusable session payload and encoded impersonation calls', () => {
    const source = clientSource('api.ts');
    expect(source.length, 'API source corpus is non-empty').toBeGreaterThan(0);
    expect(source).toContain('export type SessionPayload =');
    expect(source).toMatch(/impersonating\?:\s*\{/);
    expect(source).toContain('session: () => call<SessionPayload>');

    const start = sourceBetween(source, 'impersonate: (userId: string)', 'endImpersonation:', 'start impersonation API');
    expect(start).toContain('encodeURIComponent(userId)');
    expect(start).toContain("method: 'POST'");
    const end = sourceBetween(source, 'endImpersonation:', 'perch:', 'end impersonation API');
    expect(end).toContain("'/api/admin/impersonate'");
    expect(end).toContain("method: 'DELETE'");
  });

  test('App reuses one session loader and mounts the banner only inside chrome', () => {
    const source = clientSource('App.tsx');
    expect(source.length, 'App source corpus is non-empty').toBeGreaterThan(0);
    expect(source.match(/api\.session\(\)/g) ?? []).toHaveLength(1);
    expect(source).toContain('function loadSession()');
    expect(source).toContain('setImpersonating(s.impersonating)');
    expect(source).toContain('void loadSession();');
    expect(source).toContain('onDone={loadSession}');

    const exit = sourceBetween(source, 'async function exitImpersonation()', 'function signOut()', 'exit impersonation handler');
    expect(exit).toContain('await api.endImpersonation();');
    expect(exit).toContain('await loadSession();');
    expect(exit).toContain("go('/');");
    expect(exit.indexOf('await api.endImpersonation();')).toBeLessThan(exit.indexOf('await loadSession();'));
    expect(exit.indexOf('await loadSession();')).toBeLessThan(exit.indexOf("go('/');"));

    const needles = [
      '<div className="weave" />',
      '<ImpersonationBanner',
      '<div className="shell">',
    ];
    expect(needles.length, 'layout needle corpus is non-empty').toBeGreaterThan(0);
    const finalReturnAt = source.lastIndexOf('  return (\n    <div className="app">');
    expect(finalReturnAt, 'final App layout return exists').toBeGreaterThanOrEqual(0);
    const finalLayout = source.slice(finalReturnAt);
    expect(finalLayout.length, 'final App layout corpus is non-empty').toBeGreaterThan(0);
    const positions = needles.map((needle) => finalLayout.indexOf(needle));
    expect(positions.every((position) => position >= 0), `layout needles found: ${positions.join(',')}`).toBe(true);
    expect(positions[0]!).toBeLessThan(positions[1]!);
    expect(positions[1]!).toBeLessThan(positions[2]!);

    expect(source).toContain("if (path === '/panel') return <Panel />;");
    // Before the Remembrall's switch the old review is still its own chromeless screen (no door opened).
    expect(source).toContain("if (!door && path === '/review') return <Review onLeave={() => go('/')} />;");
  });

  test('the person editor offers safe impersonation only for enabled non-admin people', () => {
    const source = clientSource('screens/Admin.tsx');
    expect(source.length, 'Admin source corpus is non-empty').toBeGreaterThan(0);
    const handler = sourceBetween(source, 'async function seeBurrowAs(person: AdminPerson)', 'async function changeGuestStanding', 'Admin impersonation handler');
    expect(handler).toContain('if (pendingRef.current) return;');
    expect(handler).toContain('await api.impersonate(person.id);');
    expect(handler).toContain("window.location.assign('/');");
    expect(handler).toContain('setNotice(message(error))');

    const enabledNonAdminButton = sourceBetween(
      source,
      "editingPerson.role !== 'admin' && !editingPerson.disabled_at ? (",
      ') : null}',
      'enabled non-admin impersonation button',
    );
    expect(enabledNonAdminButton.length, 'enabled non-admin button corpus is non-empty').toBeGreaterThan(0);
    expect(enabledNonAdminButton).toContain('onClick={() => void seeBurrowAs(editingPerson)}');
    expect(enabledNonAdminButton).toContain('See {houseWords().house.mid} as {editingPerson.name}');
    expect(enabledNonAdminButton).toContain('style={{ minHeight: 44 }}');
    expect(enabledNonAdminButton).toContain('disabled={pending}');
  });

  test('the single banner CSS block stays token-only, transition-free, touch-sized, and AA in both themes', () => {
    const css = clientSource('app.css');
    expect(css.length, 'CSS source corpus is non-empty').toBeGreaterThan(0);
    const matches = [...css.matchAll(/\.impersonation-banner\s*\{([^}]*)\}/g)];
    expect(matches.length, 'one banner CSS rule exists').toBe(1);
    const block = matches[0]?.[1] ?? '';
    expect(block.length, 'banner CSS corpus is non-empty').toBeGreaterThan(0);
    expect(block).toContain('background-color: var(--accent)');
    expect(block).toContain('color: var(--surface)');
    expect(block).toMatch(/min-height:\s*44px/);
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(block).not.toMatch(/transition\s*:/);

    const tokens = readFileSync(join(import.meta.dir, '..', 'design', 'tokens.css'), 'utf8');
    // Christmas ISC-50: every theme in design/tokens.css, each block bounded by its own closing brace.
    expect(tokenThemes(tokens)).toEqual(expect.arrayContaining(['base', 'halloween', ...CHRISTMAS_THEMES]));
    const themes = tokenThemes(tokens).map((theme) => themeBlock(theme, tokens));
    expect(themes.length, 'the theme contrast corpus is non-empty').toBeGreaterThan(2);
    expect(themes.every(Boolean), 'both token theme blocks exist').toBe(true);
    for (const theme of themes as string[]) {
      expect(contrast(token(theme, 'surface'), token(theme, 'accent'))).toBeGreaterThanOrEqual(4.5);
    }

    const quiet = sourceBetween(css, '.cta.quiet {', '}', 'quiet button CSS');
    expect(quiet).toMatch(/background-color:\s*var\(--[^)]+\)/);
    expect(quiet).toMatch(/color:\s*var\(--[^)]+\)/);
  });

  test('the touch banner reserves the fixed Perch footprint and can wrap at phone width', () => {
    const css = clientSource('app.css');
    expect(css.length, 'responsive CSS source corpus is non-empty').toBeGreaterThan(0);
    const banner = sourceBetween(
      css,
      '.impersonation-banner {',
      '/* Chrome-free screens only',
      'responsive banner CSS',
    );
    const perch = sourceBetween(css, '.perch-touch {', '}', 'touch Perch CSS');
    expect(banner.length, 'responsive banner corpus is non-empty').toBeGreaterThan(0);
    expect(perch.length, 'touch Perch corpus is non-empty').toBeGreaterThan(0);

    const perchWidth = Number(perch.match(/width:\s*(\d+)px/)?.[1]);
    const perchInset = Number(perch.match(/right:\s*(\d+)px/)?.[1]);
    const separationGap = 10;
    expect([perchWidth, perchInset, separationGap].every(Number.isFinite), 'reservation inputs are non-empty').toBe(true);
    expect(perchWidth).toBe(70);
    expect(perchInset).toBe(16);

    const responsive = banner.match(
      /@media\s*\(max-width:\s*1099px\)\s*\{([\s\S]*?)\}/,
    )?.[1] ?? '';
    expect(responsive.length, 'touch reservation is non-empty').toBeGreaterThan(0);
    const reservation = responsive.match(
      /padding-right:\s*calc\(\s*(\d+)px\s*\+\s*(\d+)px\s*\+\s*(\d+)px\s*\)/,
    );
    expect(reservation, 'touch reservation names Perch width, inset, and gap').not.toBeNull();
    const parts = reservation?.slice(1).map(Number) ?? [];
    expect(parts.length, 'reservation parts are non-empty').toBe(3);
    expect(parts[0]).toBeGreaterThanOrEqual(perchWidth);
    expect(parts[1]).toBeGreaterThanOrEqual(perchInset);
    expect(parts[2]).toBeGreaterThanOrEqual(separationGap);
    expect(parts.reduce((sum, part) => sum + part, 0)).toBeGreaterThanOrEqual(
      perchWidth + perchInset + separationGap,
    );
    expect(banner).toMatch(/flex-wrap:\s*wrap/);
  });
});
