import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { DB } from '../server/db.ts';
import {
  COOKIE,
  createUser,
  KEEPER_SCOPES,
  mintToken,
  mintableScopes,
  setSecret,
} from '../server/auth.ts';
import { collectExport } from '../server/export.ts';
import { did, rid, sha256, slugify } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';
import { removeMember, saveNote } from '../server/modules/scriptorium/index.ts';
import {
  ensureStates,
  ensureVerseStates,
  getQueue,
  gradeCard,
  gradeVerse,
} from '../server/modules/scriptorium/queue.ts';
import {
  bandOf,
  type LadderNote,
} from '../server/modules/scriptorium/ladder.ts';
import { Rating } from '../server/modules/scriptorium/scheduler.ts';
import type { Retention } from '../server/modules/scriptorium/stats.ts';
import { FAMILY, seed, seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;
type RequestInit = {
  method?: string;
  body?: unknown;
  cookie?: string;
  bearer?: string;
  userAgent?: string;
};

let tmp: string;

function freshApp(content = false): App {
  const app = createApp(join(tmp, `${rid('keeper-app')}.sqlite`));
  if (content) seed(app.db);
  else seedUsers(app.db);
  return app;
}

/** The same same-origin, cookie-bearing request shape the household UI sends. */
function req(path: string, init: RequestInit = {}): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.userAgent) headers['user-agent'] = init.userAgent;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function sessionFor(
  app: App,
  name: string,
  userAgent = 'keeper-test',
  created = new Date(),
): { cookie: string; raw: string; id: string } {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const id = sha256(raw);
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      userId(name),
      created.toISOString(),
      new Date(created.getTime() + 30 * 86_400_000).toISOString(),
      userAgent,
    );
  return { cookie: `${COOKIE}=${raw}`, raw, id };
}

/**
 * Put these people on the CARD path only — the catechism, not the verses.
 *
 * Since tracked issue a verse is scheduled on its own table and answered through
 * its own route, so a test about the CARD half of the Keeper's desk is asked
 * about cards. The verse half is asserted in the forget-deck test above, which
 * now resets ladders.
 */
function cardsOnly(db: DB, ...people: string[]): void {
  const decks = db
    .query<{ id: string }, []>(
      `SELECT DISTINCT deck_id AS id FROM notes WHERE kind = 'verse'`,
    )
    .all();
  expect(decks.length).toBeGreaterThan(0);
  for (const person of people) {
    for (const deck of decks) removeMember(db, deck.id, person);
  }
}

function household(content = false) {
  const app = freshApp(content);
  return {
    app,
    alex: sessionFor(app, 'Alex').cookie,
    nora: sessionFor(app, 'Nora').cookie,
  };
}

const adminCall = (app: App, cookie: string, path: string, init: RequestInit = {}) =>
  app.fetch(req(`/api/admin${path}`, { ...init, cookie }));

const moduleCall = (app: App, cookie: string, path: string, init: RequestInit = {}) =>
  app.fetch(req(`/api/m/scriptorium${path}`, { ...init, cookie }));

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function rowsJson(app: App, sql: string, params: string[] = []): string {
  return JSON.stringify(app.db.query<Record<string, unknown>, string[]>(sql).all(...params));
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-admin-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/**
 * THE HUMAN-ONLY WALL, WITH THE WIDEST TOKEN THAT CAN EXIST (2026-09-06).
 *
 * The 2026-09-06 directive opened a keeper-by-proxy lane through every MODULE's
 * grown-up gate. Core identity and security administration is deliberately not
 * part of that: people, passwords, sessions, tokens, impersonation and the
 * audit log stay a signed-in person's, and `isAdmin` — which no minted token
 * can satisfy, because `*` and `admin` are not mintable — is what keeps them
 * that way.
 *
 * The probe is the widest token the system can produce: EVERY scope in
 * `mintableScopes()`, all thirteen keeper scopes included, bound to a real
 * enabled Keeper. If a lane ever leaked from a module gate to the desk, this is
 * the token that would find it.
 */
describe("the Keeper's Desk is human-only, even to the widest token", () => {
  /** Every route `handleAdmin` dispatches, plus the audit log beside it. */
  const DESK: [string, string][] = [
    ['GET', '/api/admin/stats/overview'],
    ['GET', '/api/admin/stats/log'],
    ['GET', '/api/admin/people'],
    ['POST', '/api/admin/people'],
    ['GET', '/api/admin/illuminator'],
    ['PATCH', '/api/admin/illuminator'],
    ['GET', '/api/admin/house'],
    ['PATCH', '/api/admin/house'],
    ['GET', '/api/admin/printer'],
    ['PATCH', '/api/admin/printer/people/placeholder'],
    ['POST', '/api/admin/printer/test/placeholder'],
    ['GET', '/api/admin/printer/preview/placeholder'],
    ['POST', '/api/admin/people/placeholder/secret'],
    ['POST', '/api/admin/people/placeholder/unlock'],
    ['PUT', '/api/admin/people/placeholder/grants'],
    ['POST', '/api/admin/people/placeholder/disable'],
    ['POST', '/api/admin/people/placeholder/enable'],
    ['PATCH', '/api/admin/people/placeholder'],
    ['GET', '/api/admin/sessions'],
    ['DELETE', '/api/admin/sessions/placeholder'],
    ['POST', '/api/admin/impersonate/placeholder'],
    ['DELETE', '/api/admin/impersonate'],
    ['GET', '/api/admin/audit'],
    ['GET', '/api/admin/tokens'],
    ['POST', '/api/admin/tokens'],
    ['POST', '/api/admin/tokens/placeholder/revoke'],
    ['GET', '/api/admin/scopes'],
    ['GET', '/api/audit'],
  ];

  test('every mintable scope at once still opens nothing at the desk', async () => {
    const { app, alex } = household();
    // Audit the audit: the list covers the desk, and the desk answers a real
    // Keeper on every one of them — so the refusals below are the wall talking.
    expect(DESK.length).toBeGreaterThanOrEqual(22);
    const humanStatuses: string[] = [];
    for (const [method, path] of DESK) {
      const response = await app.fetch(req(path, { method, cookie: alex, body: {} }));
      humanStatuses.push(`${method} ${path} → ${response.status}`);
    }
    // One deliberate exception: ending an impersonation refuses a Keeper who
    // is not impersonating anybody, which is the route working, not a wall.
    expect(
      humanStatuses.filter(
        (line) => /→ (401|403)$/.test(line) && !line.startsWith('DELETE /api/admin/impersonate'),
      ),
    ).toEqual([]);

    const widest = mintableScopes();
    expect(widest.filter((scope) => scope.endsWith(':keeper')).length).toBe(MODULES.length);
    expect(widest).not.toContain('*');
    expect(widest).not.toContain('admin');
    const minted = mintToken(app.db, 'the widest token', widest, userId('Alex'));
    // It really is live: a module's grown-up gate opens for it.
    expect(
      (await app.fetch(req('/api/m/calendar/keeper', { bearer: minted.token }))).status,
    ).toBe(200);

    const opened: string[] = [];
    for (const [method, path] of DESK) {
      const response = await app.fetch(req(path, { method, bearer: minted.token, body: {} }));
      if (response.status !== 403) opened.push(`${method} ${path} → ${response.status}`);
    }
    expect(opened).toEqual([]);

    // Nothing was created, disabled, revoked or ended along the way.
    expect(
      app.db
        .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM agent_tokens WHERE revoked_at IS NOT NULL")
        .get()!.n,
    ).toBe(0);
    app.db.close();
  });
});

describe("the Keeper's Desk — people and lockouts", () => {
  test('ISC-200 a reset returns no secret, audits no secret, and the child signs in with the new password', async () => {
    const { app, alex } = household();
    const newPassword = 'starlight-9071';

    const short = await adminCall(app, alex, `/people/${userId('Nora')}/secret`, {
      method: 'POST',
      body: { secret: '1234567' },
    });
    expect(short.status).toBe(400);
    expect((await json<{ message: string }>(short)).message).toBe(
      'a password needs at least 8 characters',
    );

    const reset = await adminCall(app, alex, `/people/${userId('Nora')}/secret`, {
      method: 'POST',
      body: { secret: newPassword },
    });
    expect(reset.status).toBe(200);
    expect(await json<{ ok: boolean }>(reset)).toEqual({ ok: true });
    expect(JSON.stringify(await json(await adminCall(app, alex, '/people')))).not.toContain(
      'secret_hash',
    );

    const people = await json<
      { id: string; has_secret: boolean; locked: boolean; secret_hash?: string }[]
    >(await adminCall(app, alex, '/people'));
    expect(people).toHaveLength(FAMILY.length);
    expect(people.every((person) => !('secret_hash' in person))).toBe(true);
    expect(people.find((person) => person.id === userId('Nora'))).toMatchObject({
      has_secret: true,
      locked: false,
    });

    const signedIn = await app.fetch(
      req('/api/session', {
        method: 'POST',
        body: { username: 'nora', secret: newPassword },
      }),
      '198.51.100.91',
    );
    expect(signedIn.status).toBe(200);

    const audit = app.db
      .query<{ action: string; target: string | null; meta: string | null }, []>(
        "SELECT action, target, meta FROM audit_log WHERE action = 'admin.secret.reset'",
      )
      .all();
    expect(audit).toEqual([
      { action: 'admin.secret.reset', target: userId('Nora'), meta: '{}' },
    ]);
    expect(JSON.stringify(audit)).not.toContain(newPassword);
  });

  test('ISC-201 one unlock clears the spent person and shared-address budgets', async () => {
    const { app, alex } = household();
    const sharedIp = '198.51.100.42';
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    await setSecret(app.db, userId('Leo'), 'badger-den-3141');

    // Ten failures spend Nora's one password budget. Ten more, spread below
    // each sister's personal ceiling, spend this shared iPad address budget.
    for (let i = 0; i < 10; i++) {
      expect(
        (
          await app.fetch(
            req('/api/session', {
              method: 'POST',
              body: { username: 'nora', secret: 'wrong-password' },
            }),
            sharedIp,
          )
        ).status,
      ).toBe(401);
    }
    for (const [name, attempts] of [
      ['Leo', 4],
      ['Eli', 3],
      ['Maya', 3],
    ] as const) {
      for (let i = 0; i < attempts; i++) {
        expect(
          (
            await app.fetch(
              req('/api/session', {
                method: 'POST',
                body: { username: name.toLowerCase(), secret: 'wrong-password' },
              }),
              sharedIp,
            )
          ).status,
        ).toBe(401);
      }
    }

    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND ok = 0',
        )
        .get(sharedIp)!.n,
    ).toBe(20);
    for (const [name, secret] of [
      ['Nora', 'cathedral-4821'],
      ['Leo', 'badger-den-3141'],
    ] as const) {
      expect(
        (
          await app.fetch(
            req('/api/session', {
              method: 'POST',
              body: { username: name.toLowerCase(), secret },
            }),
            sharedIp,
          )
        ).status,
      ).toBe(429);
    }

    const peopleResponse = await adminCall(app, alex, '/people');
    expect(peopleResponse.status).toBe(200);
    const locked = await json<{ id: string; locked: boolean }[]>(peopleResponse);
    expect(locked.find((person) => person.id === userId('Nora'))?.locked).toBe(true);
    expect(locked.find((person) => person.id === userId('Leo'))?.locked).toBe(true);

    const unlock = await adminCall(app, alex, `/people/${userId('Nora')}/unlock`, {
      method: 'POST',
    });
    expect(unlock.status).toBe(200);
    expect(await json<{ ok: boolean }>(unlock)).toEqual({ ok: true });
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND ok = 0',
        )
        .get(sharedIp)!.n,
    ).toBe(0);

    for (const [name, secret] of [
      ['Nora', 'cathedral-4821'],
      ['Leo', 'badger-den-3141'],
    ] as const) {
      expect(
        (
          await app.fetch(
            req('/api/session', {
              method: 'POST',
              body: { username: name.toLowerCase(), secret },
            }),
            sharedIp,
          )
        ).status,
      ).toBe(200);
    }
    expect(
      app.db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.unlock' AND target = ?",
        )
        .get(userId('Nora'))!.n,
    ).toBe(1);
  });

  test('ISC-201 concurrent password attempts cannot outrun either lockout budget', async () => {
    const app = freshApp();
    const target = userId('Nora');
    const sharedIp = '198.51.100.43';
    await setSecret(app.db, target, 'cathedral-4821');

    // Start nineteen failures first and the correct password last. Every request
    // reaches the same real login path; a read-check-hash-write race must not
    // let the final request open a session after the budget was spent.
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        app.fetch(
          req('/api/session', {
            method: 'POST',
            body: {
              username: 'nora',
              secret: index === 19 ? 'cathedral-4821' : 'wrong-password',
            },
          }),
          sharedIp,
        ),
      ),
    );
    const statuses = responses.map((response) => response.status);
    const unauthorized = statuses.filter((status) => status === 401).length;
    const throttled = statuses.filter((status) => status === 429).length;
    expect(statuses.filter((status) => status === 200)).toHaveLength(0);
    expect(unauthorized).toBeLessThanOrEqual(10);
    expect(throttled).toBe(20 - unauthorized);
    expect(statuses.every((status) => status === 401 || status === 429)).toBe(true);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?',
        )
        .get(target)!.n,
    ).toBe(0);
  });

  test('ISC-202 create supplies a live secret and freezes the deterministic id and slug', async () => {
    const { app, alex } = household();
    const secret = 'moon-rabbit-2468';
    for (const missingSecret of [undefined, '1234567']) {
      const refused = await adminCall(app, alex, '/people', {
        method: 'POST',
        body: {
          name: `Dead Glyph ${missingSecret ?? 'empty'}`,
          username: missingSecret === undefined ? 'dead.empty' : 'dead.short',
          role: 'member',
          auth_kind: 'password',
          glyph: '◌',
          ...(missingSecret === undefined ? {} : { secret: missingSecret }),
        },
      });
      expect(refused.status).toBe(400);
    }

    const created = await adminCall(app, alex, '/people', {
      method: 'POST',
      body: {
        name: 'Luna Lovegood',
        username: 'luna.lovegood',
        role: 'member',
        auth_kind: 'password',
        glyph: '🐇',
        birthday: '2018-06-13',
        blurb: 'a family friend',
        sort: 70,
        secret,
      },
    });
    expect(created.status).toBe(200);
    expect(JSON.stringify(await json(created))).not.toContain(secret);

    const expectedId = did('user', slugify('Luna Lovegood'));
    expect((await app.fetch(req('/api/users'))).status).toBe(404);
    expect((await app.fetch(req('/api/users', { cookie: alex }))).status).toBe(404);
    expect(
      (
        await app.fetch(
          req('/api/session', {
            method: 'POST',
            body: { username: 'luna.lovegood', secret },
          }),
        )
      ).status,
    ).toBe(200);

    const duplicate = await adminCall(app, alex, '/people', {
      method: 'POST',
      body: {
        name: 'Luna Lovegood',
        username: 'luna.copy',
        role: 'member',
        auth_kind: 'password',
        glyph: '🐇',
        secret: 'moon-rabbit-1357',
      },
    });
    expect(duplicate.status).toBe(400);
    expect((await json<{ message: string }>(duplicate)).message).toMatch(/slug|taken|already/i);

    const row = app.db
      .query<{ id: string; slug: string; username: string; secret_hash: string | null }, [string]>(
        'SELECT id, slug, username, secret_hash FROM users WHERE id = ?',
      )
      .get(expectedId)!;
    expect(row).toMatchObject({
      id: expectedId,
      slug: 'luna-lovegood',
      username: 'luna.lovegood',
    });
    expect(row.secret_hash).not.toBe(secret);

    const createAudit = app.db
      .query<{ meta: string | null }, []>(
        "SELECT meta FROM audit_log WHERE action = 'admin.person.create'",
      )
      .get();
    expect(createAudit).toBeDefined();
    expect(JSON.stringify(createAudit)).not.toContain(secret);
  });

  test('ISC-202 create is atomic: no public roster exists and no admin row appears while hashing', async () => {
    const { app, alex } = household();
    const name = 'Atomic Rabbit';
    const secret = 'atomic-rabbit-9753';
    const preparedHash = await Bun.password.hash(secret);
    let releaseHash!: () => void;
    let hashingStarted!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseHash = resolve;
    });
    const started = new Promise<void>((resolve) => {
      hashingStarted = resolve;
    });
    const hash = spyOn(Bun.password, 'hash').mockImplementation(async () => {
      hashingStarted();
      await release;
      return preparedHash;
    });

    try {
      const creating = adminCall(app, alex, '/people', {
        method: 'POST',
        body: {
          name,
          username: 'atomic.rabbit',
          role: 'member',
          auth_kind: 'password',
          glyph: '🐇',
          secret,
        },
      });
      await started;

      const anonymousRosterDuring = await app.fetch(req('/api/users'));
      const adminRosterDuring = await app.fetch(req('/api/users', { cookie: alex }));
      const adminDuring = await json<{ name: string; has_secret: boolean }[]>(
        await adminCall(app, alex, '/people'),
      );
      const absentFromAdmin = !adminDuring.some((person) => person.name === name);

      releaseHash();
      const created = await creating;
      expect(created.status).toBe(200);
      expect(anonymousRosterDuring.status).toBe(404);
      expect(adminRosterDuring.status).toBe(404);
      expect(absentFromAdmin).toBe(true);
      const after = await json<Record<string, unknown>[]>(
        await adminCall(app, alex, '/people'),
      );
      expect(after.find((person) => person.name === name)).toEqual({
        name,
        has_secret: true,
        id: expect.any(String),
        slug: 'atomic-rabbit',
        username: 'atomic.rabbit',
        role: 'member',
        auth_kind: 'password',
        glyph: '🐇',
        birthday: null,
        blurb: null,
        sort: 0,
        created_at: expect.any(String),
        disabled_at: null,
        // Phase 48 (ISA ISC-15, ISC-28): the desk reads and sets both words.
        pronoun: 'her',
        called: null,
        grants: [],
        locked: false,
      });
    } finally {
      releaseHash();
      hash.mockRestore();
    }
  });

  test('ISC-202 a full edit survives seedUsers and its audit names changed keys without sensitive values', async () => {
    const { app, alex } = household();
    const patch = {
      name: 'Nora Reed',
      username: 'nora2',
      glyph: '🦁',
      birthday: '2017-03-01',
      blurb: 'PRIVATE-BLURB-FIXTURE',
      sort: 31,
      role: 'admin',
    };
    const edited = await adminCall(app, alex, `/people/${userId('Nora')}`, {
      method: 'PATCH',
      body: patch,
    });
    expect(edited.status).toBe(200);

    const beforeSeed = app.db
      .query<Record<string, unknown>, [string]>(
        `SELECT id, slug, username, name, glyph, birthday, blurb, sort, role, auth_kind
           FROM users WHERE id = ?`,
      )
      .get(userId('Nora'))!;
    expect(beforeSeed).toEqual({
      id: userId('Nora'),
      slug: 'nora',
      auth_kind: 'password',
      ...patch,
    });

    seedUsers(app.db);
    expect(
      app.db
        .query<Record<string, unknown>, [string]>(
          `SELECT id, slug, username, name, glyph, birthday, blurb, sort, role, auth_kind
             FROM users WHERE id = ?`,
        )
        .get(userId('Nora')),
    ).toEqual(beforeSeed);

    const audit = app.db
      .query<{ meta: string }, []>(
        "SELECT meta FROM audit_log WHERE action = 'admin.person.edit' ORDER BY id DESC LIMIT 1",
      )
      .get()!;
    const meta = JSON.parse(audit.meta) as Record<string, unknown>;
    expect(Object.keys(meta).sort()).toEqual(Object.keys(patch).sort());
    expect(meta.name).toBe(patch.name);
    expect(meta.glyph).toBe(patch.glyph);
    expect(meta.birthday).toBe(true);
    expect(meta.blurb).toBe(true);
    expect(audit.meta).not.toContain(patch.birthday);
    expect(audit.meta).not.toContain(patch.blurb);

    // A fresh clone still bootstraps all eight; create-only changes conflict
    // handling, not first-run population.
    const clone = freshApp();
    expect(clone.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(
      FAMILY.length,
    );

    const oneChanged = await adminCall(app, alex, `/people/${userId('Nora')}`, {
      method: 'PATCH',
      body: { name: patch.name, glyph: '🐯' },
    });
    expect(oneChanged.status).toBe(200);
    expect(
      JSON.parse(
        app.db
          .query<{ meta: string }, []>(
            "SELECT meta FROM audit_log WHERE action = 'admin.person.edit' ORDER BY id DESC LIMIT 1",
          )
          .get()!.meta,
      ),
    ).toEqual({ glyph: '🐯' });
  });

  test('ISC-203 the final keeper cannot demote themself', async () => {
    const { app, alex } = household();
    expect(
      (
        await adminCall(app, alex, `/people/${userId('Sam')}`, {
          method: 'PATCH',
          body: { role: 'member' },
        })
      ).status,
    ).toBe(200);

    const last = await adminCall(app, alex, `/people/${userId('Alex')}`, {
      method: 'PATCH',
      body: { role: 'member' },
    });
    expect(last.status).toBe(400);
    expect((await json<{ message: string }>(last)).message).toBe(
      'that would leave nobody holding the keys — make someone else a keeper first',
    );
    expect(
      app.db.query<{ role: string }, [string]>('SELECT role FROM users WHERE id = ?').get(
        userId('Alex'),
      )!.role,
    ).toBe('admin');
  });
});

describe("the Keeper's Desk — sessions, audit, and agent keys", () => {
  test('ISC-205 sessions expose the stored fingerprint and device, and ending one is audited', async () => {
    const app = freshApp();
    const alex = sessionFor(app, 'Alex', 'keeper-browser').cookie;
    const created = new Date(Date.now() - 3_600_000);
    const nora = sessionFor(app, 'Nora', 'Family iPad / Safari', created);

    const response = await adminCall(app, alex, '/sessions');
    expect(response.status).toBe(200);
    const sessions = await json<
      {
        id: string;
        name: string;
        user_agent: string | null;
        created_at: string;
        expires_at: string;
      }[]
    >(response);
    const target = sessions.find((session) => session.id === nora.id);
    expect(target).toEqual({
      id: nora.id,
      name: 'Nora',
      user_agent: 'Family iPad / Safari',
      created_at: created.toISOString(),
      expires_at: new Date(created.getTime() + 30 * 86_400_000).toISOString(),
    });
    expect(JSON.stringify(sessions)).not.toContain(nora.raw);

    const ended = await adminCall(app, alex, `/sessions/${nora.id}`, { method: 'DELETE' });
    expect(ended.status).toBe(200);
    expect(await json<{ ok: boolean }>(ended)).toEqual({ ok: true });
    expect(
      await json<{ user: null }>(await app.fetch(req('/api/session', { cookie: nora.cookie }))),
    ).toEqual({ user: null });
    expect(
      app.db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.session.end' AND target = ?",
        )
        .get(nora.id)!.n,
    ).toBe(1);
  });

  test('ISC-205 audit reads filter by action prefix and exact actor, newest first, capped at 500', async () => {
    const { app, alex } = household();
    const actor = `user:${userId('Alex')}`;
    const start = Date.parse('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 510; i++) {
      app.db
        .query('INSERT INTO audit_log (at, actor, action, target, meta) VALUES (?, ?, ?, ?, ?)')
        .run(
          new Date(start + i * 1_000).toISOString(),
          actor,
          `admin.fixture.${i % 2 ? 'odd' : 'even'}`,
          String(i),
          '{}',
        );
    }
    app.db
      .query('INSERT INTO audit_log (at, actor, action, target, meta) VALUES (?, ?, ?, ?, ?)')
      .run(new Date(start + 999_000).toISOString(), 'user:someone-else', 'admin.fixture.odd', 'x', '{}');

    const response = await adminCall(
      app,
      alex,
      `/audit?limit=999&action=admin.fixture&actor=${encodeURIComponent(actor)}`,
    );
    expect(response.status).toBe(200);
    const rows = await json<{ at: string; actor: string; action: string; target: string }[]>(
      response,
    );
    expect(rows).toHaveLength(500);
    expect(rows.every((row) => row.actor === actor && row.action.startsWith('admin.fixture'))).toBe(
      true,
    );
    expect(rows[0]!.target).toBe('509');
    expect(rows.at(-1)!.target).toBe('10');
    expect(rows.every((row, index) => index === 0 || row.at <= rows[index - 1]!.at)).toBe(true);
  });

  test('ISC-206 a hash-only token works, records use, lists safely, and stops after revoke', async () => {
    const { app, alex } = household();
    const before = new Date().toISOString();
    const minted = await adminCall(app, alex, '/tokens', {
      method: 'POST',
      // Bound to Nora since ISC-530 — the scriptorium call below is the
      // VEHICLE for this test's claim (hashing, last_used_at, revoke), and an
      // unbound token now stops at the door for an unrelated reason.
      body: { name: 'morning helper', scopes: ['scriptorium:read'], user_id: userId('Nora') },
    });
    expect(minted.status).toBe(200);
    const reveal = await json<{ token: string }>(minted);
    expect(Object.keys(reveal)).toEqual(['token']);
    expect(reveal.token).toMatch(/^bt_[0-9a-f]{48}$/);

    const stored = app.db
      .query<
        {
          id: string;
          token_hash: string;
          scopes: string;
          last_used_at: string | null;
          revoked_at: string | null;
        },
        [string]
      >('SELECT id, token_hash, scopes, last_used_at, revoked_at FROM agent_tokens WHERE name = ?')
      .get('morning helper')!;
    expect(stored.token_hash).toBe(sha256(reveal.token));
    expect(stored.scopes).toBe('scriptorium:read');
    expect(JSON.stringify(stored)).not.toContain(reveal.token);
    expect(stored.last_used_at).toBeNull();

    const moduleGet = await app.fetch(
      req(`/api/m/scriptorium/stats?user=${userId('Nora')}`, { bearer: reveal.token }),
    );
    expect(moduleGet.status).toBe(200);
    const usedAt = app.db
      .query<{ last_used_at: string | null }, [string]>(
        'SELECT last_used_at FROM agent_tokens WHERE id = ?',
      )
      .get(stored.id)!.last_used_at;
    expect(usedAt).not.toBeNull();
    expect(usedAt! >= before).toBe(true);

    const listed = await json<Record<string, unknown>[]>(
      await adminCall(app, alex, '/tokens'),
    );
    const listRow = listed.find((row) => row.id === stored.id)!;
    expect(listRow).toMatchObject({
      id: stored.id,
      name: 'morning helper',
      scopes: ['scriptorium:read'],
      revoked_at: null,
    });
    expect(listRow.last_used_at).toBe(usedAt);
    expect('token_hash' in listRow).toBe(false);
    expect(JSON.stringify(listed)).not.toContain(reveal.token);

    const revoked = await adminCall(app, alex, `/tokens/${stored.id}/revoke`, {
      method: 'POST',
    });
    expect(revoked.status).toBe(200);
    expect(await json<{ ok: boolean }>(revoked)).toEqual({ ok: true });
    expect(
      (
        await app.fetch(
          req(`/api/m/scriptorium/stats?user=${userId('Nora')}`, { bearer: reveal.token }),
        )
      ).status,
    ).toBe(401);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'admin.token.revoke' AND target = ?",
        )
        .get(stored.id)!.n,
    ).toBe(1);
    const afterRevoke = await json<Record<string, unknown>[]>(
      await adminCall(app, alex, '/tokens'),
    );
    expect(afterRevoke.find((row) => row.id === stored.id)?.revoked_at).not.toBeNull();
  });

  test('ISC-206 mintable scopes come only from the registry, use titles, and reject privileged names', async () => {
    const { app, alex } = household();
    const response = await adminCall(app, alex, '/scopes');
    expect(response.status).toBe(200);
    const scopes = await json<{ scope: string; label: string; family_only: boolean }[]>(response);
    // The registry-derived half — every module's read and write, and nothing
    // else derived. The ONE exception to "only from the registry" is the
    // hand-enumerated keeper-by-proxy list in `auth.ts`, which is deliberately
    // NOT a `${module.id}:keeper` convention: registering a module must never
    // by itself open a lane through a grown-up gate. It is added here from that
    // exported const rather than restated, so the two can never drift apart.
    const derived = [
      { scope: 'core:read', label: 'The Burrow (core) — read' },
      { scope: 'core:write', label: 'The Burrow (core) — write' },
      ...MODULES.flatMap((module) => [
        { scope: `${module.id}:read`, label: `${module.title} — read` },
        { scope: `${module.id}:write`, label: `${module.title} — write` },
      ]),
    ];
    const expected = [
      ...derived,
      ...KEEPER_SCOPES.map((scope) => ({
        scope,
        label: scopes.find((option) => option.scope === scope)!.label,
      })),
    ].map((option) => ({
      ...option,
      // Parents-only implies family-only, including both explicit keeper lanes.
      family_only: ['videos:read', 'videos:write', 'videos:keeper', 'cycle:read', 'cycle:write', 'cycle:keeper', 'gringotts:read', 'gringotts:write', 'gringotts:keeper', 'music:read', 'music:write', 'music:keeper', 'tasks:read', 'tasks:write', 'tasks:keeper', 'pensieve:read', 'pensieve:write', 'pensieve:keeper', 'christmas:read', 'christmas:write', 'christmas:keeper'].includes(option.scope),
    }));
    expect([...scopes].sort((a, b) => a.scope.localeCompare(b.scope))).toEqual(
      expected.sort((a, b) => a.scope.localeCompare(b.scope)),
    );
    // Tighter than the inventory above: the ONLY scopes that are not derived
    // from the registry convention are the enumerated keeper ones. A second
    // hand-written scope could not slip in behind this.
    const derivedNames = new Set(derived.map((option) => option.scope));
    expect(derivedNames.size).toBeGreaterThan(2);
    expect(
      scopes.map(({ scope }) => scope).filter((scope) => !derivedNames.has(scope)),
    ).toEqual([...KEEPER_SCOPES]);
    // Every keeper scope is labelled, and no keeper scope is admin by another
    // name — the wall `isAdmin` guards is untouched by any of this.
    expect(KEEPER_SCOPES.length).toBeGreaterThan(0);
    for (const scope of KEEPER_SCOPES) {
      expect(`${scope} → ${scopes.find((option) => option.scope === scope)?.label ?? ''}`)
        .not.toBe(`${scope} → `);
    }
    expect(scopes.some(({ scope }) => scope === '*' || scope === 'admin')).toBe(false);
    expect(scopes.find(({ scope }) => scope === 'scriptorium:read')?.label).toBe(
      'The Remembrall — read',
    );
    expect(scopes.find(({ scope }) => scope === 'scriptorium:read')?.label).not.toContain(
      'scriptorium',
    );

    for (const forbiddenScope of ['*', 'admin', 'not-a-module:read']) {
      const refused = await adminCall(app, alex, '/tokens', {
        method: 'POST',
        body: { name: `bad ${forbiddenScope}`, scopes: [forbiddenScope] },
      });
      expect(refused.status).toBe(400);
      expect((await json<{ message: string }>(refused)).message).toContain(forbiddenScope);
    }
    expect(
      app.db
        .query<{ n: number }, []>(
          "SELECT COUNT(*) AS n FROM agent_tokens WHERE name LIKE 'bad %'",
        )
        .get()!.n,
    ).toBe(0);
  });

  test('ISC-40/207 every core admin route refuses members and guests before dispatch', async () => {
    const { app, nora } = household();
    const guest = createUser(app.db, {
      name: 'Nana',
      username: 'nana.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
    });
    const nana = sessionFor(app, guest.name).cookie;
    const routes: { method: string; path: string; body?: unknown }[] = [
      { method: 'GET', path: '/people' },
      { method: 'POST', path: '/people', body: {} },
      { method: 'PATCH', path: `/people/${userId('Alex')}`, body: {} },
      { method: 'PUT', path: `/people/${guest.id}/grants`, body: { grants: [] } },
      { method: 'POST', path: `/people/${guest.id}/disable` },
      { method: 'POST', path: `/people/${guest.id}/enable` },
      { method: 'POST', path: `/people/${userId('Nora')}/secret`, body: {} },
      { method: 'POST', path: `/people/${userId('Nora')}/unlock` },
      { method: 'GET', path: '/sessions' },
      { method: 'DELETE', path: '/sessions/session_nobody' },
      { method: 'POST', path: `/impersonate/${userId('Alex')}` },
      { method: 'DELETE', path: '/impersonate' },
      { method: 'GET', path: '/audit' },
      { method: 'GET', path: '/stats/overview' },
      { method: 'GET', path: '/stats/log' },
      { method: 'GET', path: '/tokens' },
      { method: 'POST', path: '/tokens', body: {} },
      { method: 'POST', path: '/tokens/token_nobody/revoke' },
      { method: 'GET', path: '/scopes' },
      { method: 'GET', path: '/connections' },
      { method: 'POST', path: '/connections/immich/test', body: { url: 'http://immich.lan:2283', key: 'k' } },
      { method: 'POST', path: '/connections/immich', body: { name: 'Den', url: 'http://immich.lan:2283', key: 'k' } },
      { method: 'PATCH', path: '/connections/immich/s2', body: { name: 'Den' } },
      { method: 'PUT', path: '/connections/immich/s2/key', body: { key: 'k' } },
      { method: 'DELETE', path: '/connections/immich/s2' },
      { method: 'POST', path: '/connections/calendar/sign-in' },
      { method: 'POST', path: '/connections/calendar/wall-sign-in' },
      { method: 'PUT', path: '/connections/calendar/sign-in', body: { address: 'x' } },
      { method: 'DELETE', path: '/connections/calendar/sign-in' },
      { method: 'POST', path: '/connections/calendar/sign-in/replace' },
      { method: 'GET', path: '/connections/calendar/calendars' },
      { method: 'PUT', path: '/connections/calendar/calendars', body: {} },
      { method: 'DELETE', path: '/connections/calendar' },
    ];
    expect(routes.length).toBeGreaterThan(0);
    for (const cookie of [nora, nana]) {
      for (const route of routes) {
        const response = await adminCall(app, cookie, route.path, {
          method: route.method,
          body: route.body,
        });
        expect(response.status).toBe(403);
        expect((await json<{ message: string }>(response)).message).toBe(
          "the keeper's desk is for grown-ups",
        );
      }
    }
  });

  test('ISC-207 both server nav payloads add Keeper only for a user admin, never a member or agent', async () => {
    const { app, alex, nora } = household();
    for (const path of ['/api/session', '/api/home']) {
      const adminPayload = await json<{ nav: { href: string }[] }>(
        await app.fetch(req(path, { cookie: alex })),
      );
      const memberPayload = await json<{ nav: { href: string }[] }>(
        await app.fetch(req(path, { cookie: nora })),
      );
      expect(adminPayload.nav.some((entry) => entry.href === '/admin')).toBe(true);
      expect(memberPayload.nav.some((entry) => entry.href === '/admin')).toBe(false);
    }

    // Bound since ISC-532 — an unbound token no longer reaches /api/home at all,
    // and this test's claim is about the NAV, so it needs to get through the
    // door to make it. Probed at its strongest: a token holding '*' (which
    // cannot be minted, only planted) bound to a MEMBER and to a KEEPER. Neither
    // is ever handed the Keeper entry, because that entry is for a person.
    const plant = (name: string, boundTo: string, scopes = '*'): string => {
      const raw = `bt_${crypto.randomUUID().replaceAll('-', '')}${crypto
        .randomUUID()
        .replaceAll('-', '')
        .slice(0, 16)}`;
      app.db
        .query(
          `INSERT INTO agent_tokens
             (id, name, token_hash, scopes, user_id, created_at, last_used_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(rid('agent'), name, sha256(raw), scopes, boundTo, new Date().toISOString());
      return raw;
    };
    // The member case uses a REAL scope set, because `resolveActor` caps a bound
    // token by its person's live access — a planted '*' bound to a member is
    // capped to nothing and would 403 before reaching the nav at all.
    for (const [who, boundTo, scopes] of [
      ['a member', userId('Nora'), 'core:read'],
      ['a Keeper', userId('Alex'), '*'],
    ] as const) {
      const agentHome = await json<{ nav: { href: string }[] }>(
        await app.fetch(
          req(`/api/home?user=${boundTo}`, {
            bearer: plant(`legacy agent for ${who}`, boundTo, scopes),
          }),
        ),
      );
      expect(`${who} → ${agentHome.nav.some((entry) => entry.href === '/admin')}`).toBe(
        `${who} → false`,
      );
    }
  });

  test('ISC-200 plaintext reset and token material reach neither logs, audits, nor the full export', async () => {
    const { app, alex } = household(true);
    const newPassword = 'private-reset-8642';
    const logged: unknown[][] = [];
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    const warn = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    const error = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
    let rawToken = '';
    try {
      const reset = await adminCall(app, alex, `/people/${userId('Nora')}/secret`, {
        method: 'POST',
        body: { secret: newPassword },
      });
      expect(reset.status).toBe(200);
      const minted = await adminCall(app, alex, '/tokens', {
        method: 'POST',
        body: { name: 'plaintext sweep fixture', scopes: ['core:read'] },
      });
      expect(minted.status).toBe(200);
      rawToken = (await json<{ token: string }>(minted)).token;
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }

    const audits = app.db
      .query<Record<string, unknown>, []>('SELECT * FROM audit_log ORDER BY id')
      .all();
    const exported = collectExport(app.db);
    expect(audits.length).toBeGreaterThan(0);
    expect(exported.length).toBeGreaterThan(0);
    expect(rawToken.length).toBeGreaterThan(0);
    const corpus = JSON.stringify({ audits, exported, logged });
    expect(corpus).not.toContain(newPassword);
    expect(corpus).not.toContain(rawToken);
  });
});

describe("the Keeper's Desk — scheduler controls", () => {
  test('ISC-204 overview rolls up six learners and an admin can edit every dial including params_id', async () => {
    const { app, alex } = household(true);
    const nora = userId('Nora');
    // A verse, because that is what her day opens with since tracked issue — and
    // what the overview's `studied_today` has to count.
    const card = getQueue(app.db, nora, 1)[0]!;
    expect(card.kind).toBe('verse');
    gradeVerse(app.db, nora, card.note_id, 0);

    const overviewResponse = await moduleCall(app, alex, '/overview');
    expect(overviewResponse.status).toBe(200);
    const overview = await json<
      {
        id: string;
        name: string;
        glyph: string;
        due: number;
        mastered: number;
        studied_today: { reviews: number; minutes: number };
        leeches: number;
        retention: Retention;
        last_review: string | null;
      }[]
    >(overviewResponse);
    expect(overview).toHaveLength(5);
    expect(overview.length).toBeGreaterThan(0);
    expect(overview.map((row) => row.name)).toEqual(
      FAMILY.filter((person) => person.deck).map((person) => person.name),
    );
    const retentionBuckets = ['mature', 'young', 'all', 'learning', 'relearning'] as const;
    for (const row of overview) {
      expect(Object.keys(row).sort()).toEqual(
        [
          'id',
          'name',
          'glyph',
          'due',
          'mastered',
          'studied_today',
          'leeches',
          'retention',
          'last_review',
        ].sort(),
      );
      expect(Object.keys(row.retention).sort()).toEqual([...retentionBuckets].sort());
      for (const name of retentionBuckets) {
        const bucket = row.retention[name];
        expect(Object.keys(bucket).sort()).toEqual(['reviewed', 'passed', 'retention'].sort());
        expect(typeof bucket.reviewed).toBe('number');
        expect(typeof bucket.passed).toBe('number');
        expect(bucket.retention === null || typeof bucket.retention === 'number').toBe(true);
      }
    }
    expect(overview.find((row) => row.id === nora)?.last_review).not.toBeNull();

    const paramsId = rid('params');
    app.db
      .query(
        `INSERT INTO scheduler_params
           (id, user_id, weights, reviews, log_loss, log_loss_stock, rmse, rmse_stock,
            adopted, note, created_at)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, 1, ?, ?)`,
      )
      .run(
        paramsId,
        nora,
        JSON.stringify(Array.from({ length: 21 }, () => 0.5)),
        100,
        'keeper fixture',
        new Date().toISOString(),
      );
    const dials = {
      new_per_day: 7,
      max_reviews_per_day: 44,
      desired_retention: 0.94,
      easy_days: [2, 0, 0, 0, 0, 0, 1],
      leech_threshold: 6,
      gate_days: 11,
      params_id: paramsId,
    };
    const patched = await moduleCall(app, alex, `/prefs?user=${nora}`, {
      method: 'PATCH',
      body: dials,
    });
    expect(patched.status).toBe(200);
    // `new_verses_per_day` joined the dials with the verse ladder .
    // The route does not take it yet, so it reads back at its shipped default —
    // and this assertion stays exhaustive, which is the point of it.
    const untouched = { new_verses_per_day: 3 };
    expect(await json<Record<string, unknown>>(patched)).toEqual({
      user_id: nora,
      ...untouched,
      ...dials,
    });
    expect(
      await json<Record<string, unknown>>(
        await moduleCall(app, alex, `/prefs?user=${nora}`),
      ),
    ).toEqual({ user_id: nora, ...untouched, ...dials });
  });

  test('the ladder gate defaults to five days and rounds then clamps the admin dial to 1–21', async () => {
    const { app, alex } = household(true);
    const nora = userId('Nora');

    const untouched = await moduleCall(app, alex, `/prefs?user=${nora}`);
    expect(untouched.status).toBe(200);
    expect((await json<{ gate_days: number }>(untouched)).gate_days).toBe(5);

    for (const [sent, expected] of [
      [-99, 1],
      [4.6, 5],
      [99, 21],
    ] as const) {
      const response = await moduleCall(app, alex, `/prefs?user=${nora}`, {
        method: 'PATCH',
        body: { gate_days: sent },
      });
      expect(response.status).toBe(200);
      expect((await json<{ gate_days: number }>(response)).gate_days).toBe(expected);
    }
  });

  test('a member keeps every established self-service dial but gate_days is 403 with no partial mutation', async () => {
    const { app, nora } = household(true);
    const me = userId('Nora');
    const before = await json<Record<string, unknown>>(
      await moduleCall(app, nora, '/prefs'),
    );
    expect(before.gate_days).toBe(5);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM scheduler_prefs WHERE user_id = ?',
        )
        .get(me)!.n,
    ).toBe(0);

    const refused = await moduleCall(app, nora, '/prefs', {
      method: 'PATCH',
      body: { new_per_day: 3, leech_threshold: 4, gate_days: 2 },
    });
    expect(refused.status).toBe(403);
    expect(await json<Record<string, unknown>>(await moduleCall(app, nora, '/prefs'))).toEqual(
      before,
    );
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM scheduler_prefs WHERE user_id = ?',
        )
        .get(me)!.n,
    ).toBe(0);

    const allowed = await moduleCall(app, nora, '/prefs', {
      method: 'PATCH',
      body: {
        desired_retention: 0.93,
        new_per_day: 3,
        max_reviews_per_day: 35,
        easy_days: [1, 0, 0, 0, 0, 0, 2],
        leech_threshold: 4,
      },
    });
    expect(allowed.status).toBe(200);
    expect(await json<Record<string, unknown>>(allowed)).toMatchObject({
      user_id: me,
      desired_retention: 0.93,
      new_per_day: 3,
      max_reviews_per_day: 35,
      easy_days: [1, 0, 0, 0, 0, 0, 2],
      leech_threshold: 4,
      gate_days: 5,
    });
  });

  test('/ladder is own-only for members and admin may read everyone or one person', async () => {
    const { app, alex, nora } = household(true);
    const me = userId('Nora');
    ensureStates(app.db, me);

    const rows = app.db
      .query<
        Omit<LadderNote, 'passage_has_verse'> & {
          card_id: string;
          template: string;
        },
        []
      >(
        `SELECT n.id, n.deck_id, n.kind, n.reference, n.text, n.masks,
                c.id AS card_id, c.template
           FROM notes n JOIN cards c ON c.note_id = n.id
          WHERE n.kind = 'verse' AND c.template LIKE 'cloze:%'
          ORDER BY n.sort, c.ord`,
      )
      .all();
    const blank = rows.find((row) =>
      bandOf(row, { ...row, passage_has_verse: true }) === 1,
    );
    expect(blank).toBeDefined();
    const questionNoteId = saveNote(app.db, blank!.deck_id, {
      kind: 'basic',
      reference: blank!.reference,
      prompt: 'What is this passage teaching us?',
      text: 'A grouped comprehension answer.',
      sort: 99_999,
    });
    ensureStates(app.db, me);
    const questionCard = app.db
      .query<{ card_id: string }, [string]>(
        'SELECT id AS card_id FROM cards WHERE note_id = ? AND template = \'basic\'',
      )
      .get(questionNoteId)!;
    const ordinaryAtBar = rows.find(
      (row) =>
        row.card_id !== blank!.card_id &&
        row.deck_id === blank!.deck_id &&
        row.reference === blank!.reference,
    )!;
    expect(ordinaryAtBar).toBeDefined();
    // A verse she keeps failing, and one she is holding. Both facts live on the
    // VERSE since tracked issue — one row, one schedule, one `level` — rather than
    // on nine separate rungs that could disagree with each other.
    ensureVerseStates(app.db, me);
    expect(
      app.db
        .query(
          `UPDATE verse_state
              SET state = 3, scheduled_days = 1, lapses = 9, leech = 1,
                  level = 2, read_at = '2030-01-01T12:00:00.000Z'
            WHERE note_id = ? AND user_id = ?`,
        )
        .run(blank!.id, me).changes,
    ).toBe(1);

    const own = await moduleCall(app, nora, '/ladder');
    expect(own.status).toBe(200);
    const ownBody = await json<{ ladder: Record<string, unknown>[] }>(own);
    expect(ownBody.ladder.length).toBeGreaterThan(0);
    expect(
      new Set(
        ownBody.ladder.map(
          (passage) => (passage.user as { id: string }).id,
        ),
      ),
    ).toEqual(new Set([me]));

    const crossed = await moduleCall(
      app,
      nora,
      `/ladder?user=${userId('Leo')}`,
    );
    expect(crossed.status).toBe(403);

    const secretSentinel = '$argon2id$v=19$m=19456,t=2,p=1$LADDER_SENTINEL$NEVER_RETURN_ME';
    app.db.query('UPDATE users SET secret_hash = ? WHERE id = ?').run(
      secretSentinel,
      userId('Leo'),
    );
    const enrolledUsers = app.db
      .query<{ id: string }, []>(
        `SELECT u.id FROM users u
          WHERE EXISTS (
            SELECT 1 FROM deck_members dm WHERE dm.user_id = u.id
          )
          ORDER BY u.sort, u.name`,
      )
      .all()
      .map((row) => row.id);
    expect(enrolledUsers.length).toBeGreaterThan(0);

    const all = await moduleCall(app, alex, '/ladder');
    expect(all.status).toBe(200);
    const allBody = await json<{ ladder: Record<string, unknown>[] }>(all);
    expect(allBody.ladder.length).toBeGreaterThan(ownBody.ladder.length);
    expect(new Set(allBody.ladder.map(
      (passage) => (passage.user as { id: string }).id,
    ))).toEqual(new Set(enrolledUsers));

    const one = await moduleCall(app, alex, `/ladder?user=${me}`);
    expect(one.status).toBe(200);
    expect(await json<{ ladder: Record<string, unknown>[] }>(one)).toEqual(ownBody);

    const corpus = JSON.stringify(allBody);
    expect(corpus).not.toContain(secretSentinel);
    expect(corpus).not.toMatch(/secret|hash|password|session|token/i);
    expect(allBody.ladder.every((passage) => passage.reference)).toBe(true);
    expect(
      allBody.ladder.every(
        (passage) => !String(passage.passage_key).startsWith('note:'),
      ),
    ).toBe(true);

    const mine = allBody.ladder.find(
      (passage) =>
        (passage.user as { id: string }).id === me &&
        passage.reference === blank!.reference,
    );
    expect(mine).toBeDefined();
    // The shape tracked issue replaced `current_level`/`growing`/`cards`/`blockers`
    // with. No blockers and no bars: a verse is one row, so the only thing
    // between her and the next rung is answering this one — `status` is a pure
    // function of `level`. Still exhaustive, which is the point of the pin.
    expect(Object.keys(mine!).sort()).toEqual(
      [
        'user',
        'passage_key',
        'deck',
        'reference',
        'note_id',
        'level',
        'max_level',
        'rungs',
        'started',
        'leech',
        'due',
        'state',
      ].sort(),
    );
    expect(Object.keys(mine!.user as object).sort()).toEqual(
      ['id', 'name', 'glyph'].sort(),
    );
    expect(Object.keys(mine!.deck as object).sort()).toEqual(['id', 'name'].sort());
    expect(mine!.level).toBe(2);
    expect(mine!.started).toBe(true);
    expect(mine!.leech).toBe(true);
    expect(mine!.state).toBe(3);

    const rungs = mine!.rungs as Record<string, unknown>[];
    expect(rungs.length).toBeGreaterThan(2);
    expect(mine!.max_level).toBe(rungs.length - 1);
    expect(Object.keys(rungs[0]!).sort()).toEqual(
      ['index', 'template', 'label', 'fraction', 'status'].sort(),
    );
    expect(rungs[0]!.template).toBe('read');
    expect(rungs.map((rung) => rung.index)).toEqual(
      rungs.map((_, index) => index),
    );
    expect(rungs.map((rung) => rung.status)).toEqual([
      'done',
      'done',
      'current',
      ...Array(rungs.length - 3).fill('ahead'),
    ]);
    // Non-decreasing difficulty all the way up: the out-of-order ladder is the
    // complaint #84 answers.
    const fractions = rungs.map((rung) => Number(rung.fraction));
    expect([...fractions].sort((a, b) => a - b)).toEqual(fractions);

    // The authored comprehension question is NOT a rung of the verse — it keeps
    // its own card schedule on the card path, exactly as it always did.
    expect(
      app.db
        .query<{ n: number }, [string, string]>(
          'SELECT COUNT(*) AS n FROM review_state WHERE card_id = ? AND user_id = ?',
        )
        .get(questionCard.card_id, me)!.n,
    ).toBe(1);
  });

  test("/ladder gives a Keeper's agent everyone, and the grown-up dials follow the Keeper", async () => {
    const { app } = household(true);
    // ISC-530: this fixture used to be an UNBOUND token, and the test's old
    // title called the result a feature — "gives a scoped agent everyone by
    // default". It was the leak: every agent, including a child's, was handed
    // the whole family's ladder. A KEEPER's agent legitimately sees the family,
    // so that is what this now mints, and the child's case is pinned beside it.
    const mint = (name: string, boundTo: string | null): string => {
      const raw = `bt_${rid('ladder')}${crypto.randomUUID().replaceAll('-', '')}`;
      app.db
        .query(
          `INSERT INTO agent_tokens
             (id, name, token_hash, scopes, user_id, created_at, last_used_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          rid('agent'),
          name,
          sha256(raw),
          'scriptorium:read scriptorium:write',
          boundTo,
          new Date().toISOString(),
        );
      return raw;
    };
    const raw = mint('ladder reader', userId('Alex'));

    const all = await app.fetch(
      req('/api/m/scriptorium/ladder', { bearer: raw }),
    );
    expect(all.status).toBe(200);
    const body = await json<{ ladder: { user: { id: string } }[] }>(all);
    expect(new Set(body.ladder.map((passage) => passage.user.id)).size).toBeGreaterThan(1);

    // A child's own agent sees exactly one shelf — her own — and an unbound
    // token sees none at all.
    const hers = await app.fetch(
      req('/api/m/scriptorium/ladder', { bearer: mint('nora ladder', userId('Nora')) }),
    );
    expect(hers.status).toBe(200);
    const mine = await json<{ ladder: { user: { id: string } }[] }>(hers);
    expect([...new Set(mine.ladder.map((passage) => passage.user.id))]).toEqual([
      userId('Nora'),
    ]);
    expect(
      (await app.fetch(req('/api/m/scriptorium/ladder', { bearer: mint('nobody', null) })))
        .status,
    ).toBe(403);

    // 2026-09-06, the principal's directive: the two grown-up dials —
    // `gate_days` and `params_id` — follow the Keeper, in person or through
    // her agent. Both used to ask the question wrongly, in OPPOSITE directions:
    // `gate_days` leaned on `isAdmin`, which is false for every agent, so even
    // a Keeper's own agent was refused; `params_id` ended its condition with
    // `kind === 'user'`, so EVERY agent — a child's included — walked past it.
    const byKeepersAgent = await app.fetch(
      req(`/api/m/scriptorium/prefs?user=${userId('Nora')}`, {
        method: 'PATCH',
        bearer: raw,
        body: { gate_days: 2 },
      }),
    );
    expect(byKeepersAgent.status).toBe(200);
    expect(
      app.db
        .query<{ gate_days: number }, [string]>(
          'SELECT gate_days FROM scheduler_prefs WHERE user_id = ?',
        )
        .get(userId('Nora'))!.gate_days,
    ).toBe(2);

    // A child's own agent reaches neither dial, and writes nothing.
    const noraDials = mint('nora dials', userId('Nora'));
    for (const body of [{ gate_days: 9 }, { params_id: null }]) {
      const refused = await app.fetch(
        req('/api/m/scriptorium/prefs', { method: 'PATCH', bearer: noraDials, body }),
      );
      expect(`${JSON.stringify(body)} → ${refused.status}`).toBe(
        `${JSON.stringify(body)} → 403`,
      );
      expect(((await refused.json()) as { message: string }).message).toContain('grown-up');
    }
    expect(
      app.db
        .query<{ gate_days: number }, [string]>(
          'SELECT gate_days FROM scheduler_prefs WHERE user_id = ?',
        )
        .get(userId('Nora'))!.gate_days,
    ).toBe(2);
  });

  test('ISC-204 forget-deck changes one child only and preserves the permanent review log byte-for-byte', async () => {
    const { app, alex } = household(true);
    const nora = userId('Nora');
    const card = getQueue(app.db, nora, 1)[0]!;
    gradeVerse(app.db, nora, card.note_id, 0);

    // `family-verses` holds VERSES, so what forget-deck resets there is her
    // ladders — one per verse, where it used to be one per rung.
    const targetCards = app.db
      .query<{ n: number }, [string, string]>(
        `SELECT COUNT(*) AS n FROM verse_state vs
           JOIN notes n ON n.id = vs.note_id
           JOIN decks d ON d.id = n.deck_id
          WHERE vs.user_id = ? AND d.slug = ?`,
      )
      .get(nora, 'family-verses')!.n;
    expect(targetCards).toBeGreaterThan(0);

    const sistersSql =
      'SELECT * FROM verse_state WHERE user_id <> ? ORDER BY user_id, note_id';
    const outsideSql = `SELECT rs.* FROM review_state rs
      JOIN cards c ON c.id = rs.card_id
      JOIN notes n ON n.id = c.note_id
      JOIN decks d ON d.id = n.deck_id
      WHERE rs.user_id = ? AND d.slug <> ? ORDER BY rs.card_id`;
    const reviewsSql = 'SELECT * FROM reviews ORDER BY id';
    const sistersBefore = rowsJson(app, sistersSql, [nora]);
    const outsideBefore = rowsJson(app, outsideSql, [nora, 'family-verses']);
    const reviewsBefore = rowsJson(app, reviewsSql);
    expect(JSON.parse(sistersBefore).length).toBeGreaterThan(0);
    expect(JSON.parse(outsideBefore).length).toBeGreaterThan(0);
    expect(JSON.parse(reviewsBefore).length).toBeGreaterThan(0);

    const response = await moduleCall(app, alex, '/bulk', {
      method: 'POST',
      body: { user: nora, action: 'forget-deck', deck: 'family-verses' },
    });
    expect(response.status).toBe(200);
    expect(await json<{ acted: number }>(response)).toEqual({ acted: targetCards });

    expect(rowsJson(app, sistersSql, [nora])).toBe(sistersBefore);
    expect(rowsJson(app, outsideSql, [nora, 'family-verses'])).toBe(outsideBefore);
    expect(rowsJson(app, reviewsSql)).toBe(reviewsBefore);
    const reset = app.db
      .query<
        {
          state: number;
          stability: number;
          difficulty: number;
          reps: number;
          lapses: number;
          suspended: number;
          leech: number;
          buried_on: string | null;
          level: number;
        },
        [string, string]
      >(
        `SELECT vs.state, vs.stability, vs.difficulty, vs.reps, vs.lapses,
                vs.suspended, vs.leech, vs.buried_on, vs.level
           FROM verse_state vs
           JOIN notes n ON n.id = vs.note_id
           JOIN decks d ON d.id = n.deck_id
          WHERE vs.user_id = ? AND d.slug = ?`,
      )
      .all(nora, 'family-verses');
    expect(reset).toHaveLength(targetCards);
    // Back to the bottom of every ladder, which is what starting over means for
    // a verse and has no equivalent on a card.
    expect(reset.every((row) => row.level === 0)).toBe(true);
    expect(
      reset.every(
        (row) =>
          row.state === 0 &&
          row.stability === 0 &&
          row.difficulty === 0 &&
          row.reps === 0 &&
          row.lapses === 0 &&
          row.suspended === 0 &&
          row.leech === 0 &&
          row.buried_on === null,
      ),
    ).toBe(true);

    const audit = app.db
      .query<{ meta: string }, []>(
        "SELECT meta FROM audit_log WHERE action = 'scriptorium.bulk.forget-deck'",
      )
      .get();
    expect(audit).toBeDefined();
    // The audit says which half of the shelf moved, because they are two
    // tables now and "56 things reset" that hides WHICH 56 is not a record.
    expect(JSON.parse(audit!.meta)).toEqual({
      user: nora,
      cards: 0,
      verses: targetCards,
    });
  });

  test('ISC-204 card/all forget, unsuspend, clear-leeches, and lift-buries use the same state semantics', async () => {
    const { app, alex } = household(true);
    const nora = userId('Nora');
    cardsOnly(app.db, nora, userId('Leo'));
    const cards = getQueue(app.db, nora, 5);
    expect(cards).toHaveLength(5);
    expect(cards.every((card) => card.kind === 'card')).toBe(true);
    gradeCard(app.db, nora, cards[0]!.card_id, Rating.Good);
    const reviewsBefore = rowsJson(app, 'SELECT * FROM reviews ORDER BY id');

    // And a verse rung is refused by this route BY NAME, rather than quietly
    // acting on a schedule that is not there any more.
    const rung = app.db
      .query<{ id: string; note_id: string }, []>(
        `SELECT c.id, c.note_id FROM cards c JOIN notes n ON n.id = c.note_id
          WHERE n.kind = 'verse' LIMIT 1`,
      )
      .get()!;
    const refusedRung = await moduleCall(
      app,
      alex,
      `/cards/${rung.id}/act?user=${nora}`,
      { method: 'POST', body: { action: 'forget' } },
    );
    expect(refusedRung.status).toBe(400);
    expect(((await refusedRung.json()) as { message: string }).message).toContain(
      `/verses/${rung.note_id}/act`,
    );

    const one = await moduleCall(
      app,
      alex,
      `/cards/${cards[0]!.card_id}/act?user=${nora}`,
      { method: 'POST', body: { action: 'forget' } },
    );
    expect(one.status).toBe(200);
    expect(rowsJson(app, 'SELECT * FROM reviews ORDER BY id')).toBe(reviewsBefore);

    app.db
      .query('UPDATE review_state SET suspended = 1 WHERE card_id = ? AND user_id = ?')
      .run(cards[1]!.card_id, nora);
    app.db
      .query(
        'UPDATE review_state SET leech = 1, leech_at = ? WHERE card_id = ? AND user_id = ?',
      )
      .run(new Date().toISOString(), cards[2]!.card_id, nora);
    app.db
      .query('UPDATE review_state SET buried_on = ? WHERE card_id = ? AND user_id = ?')
      .run('2026-07-27', cards[3]!.card_id, nora);
    app.db
      .query(
        `UPDATE review_state SET state = 2, stability = 8, difficulty = 4, reps = 3
          WHERE card_id = ? AND user_id = ?`,
      )
      .run(cards[4]!.card_id, nora);

    const leo = userId('Leo');
    const fixtureAt = new Date().toISOString();
    app.db
      .query('UPDATE review_state SET suspended = 1 WHERE card_id = ? AND user_id = ?')
      .run(cards[1]!.card_id, leo);
    app.db
      .query(
        'UPDATE review_state SET leech = 1, leech_at = ? WHERE card_id = ? AND user_id = ?',
      )
      .run(fixtureAt, cards[2]!.card_id, leo);
    app.db
      .query('UPDATE review_state SET buried_on = ? WHERE card_id = ? AND user_id = ?')
      .run('2026-07-27', cards[3]!.card_id, leo);
    const sisterSignals = app.db
      .query<
        { suspended: number; leech: number; buried: number },
        [string]
      >(
        `SELECT SUM(suspended) AS suspended, SUM(leech) AS leech,
                SUM(buried_on IS NOT NULL) AS buried
           FROM review_state WHERE user_id = ?`,
      )
      .get(leo)!;
    expect(sisterSignals.suspended).toBeGreaterThan(0);
    expect(sisterSignals.leech).toBeGreaterThan(0);
    expect(sisterSignals.buried).toBeGreaterThan(0);
    const sisterSql = 'SELECT * FROM review_state WHERE user_id = ? ORDER BY card_id';
    const sisterBefore = rowsJson(app, sisterSql, [leo]);
    expect(JSON.parse(sisterBefore).length).toBeGreaterThan(0);

    for (const [action, expected] of [
      ['unsuspend-all', 1],
      ['clear-leeches', 1],
    ] as const) {
      const response = await moduleCall(app, alex, '/bulk', {
        method: 'POST',
        body: { user: nora, action },
      });
      expect(response.status).toBe(200);
      expect(await json<{ acted: number }>(response)).toEqual({ acted: expected });
      expect(rowsJson(app, sisterSql, [leo])).toBe(sisterBefore);
    }

    // Grading can bury siblings as well as the card marked above. The route
    // must report and clear the real target corpus without changing schedule.
    const buriedBefore = app.db
      .query<Record<string, unknown>, [string]>(
        `SELECT * FROM review_state
          WHERE user_id = ? AND buried_on IS NOT NULL
          ORDER BY card_id`,
      )
      .all(nora);
    expect(buriedBefore.length).toBeGreaterThan(0);
    const buriedIds = new Set(buriedBefore.map((row) => String(row.card_id)));
    const unburied = await moduleCall(app, alex, '/bulk', {
      method: 'POST',
      body: { user: nora, action: 'unbury-all' },
    });
    expect(unburied.status).toBe(200);
    expect(await json<{ acted: number }>(unburied)).toEqual({ acted: buriedBefore.length });
    const formerlyBuriedAfter = app.db
      .query<Record<string, unknown>, [string]>(
        'SELECT * FROM review_state WHERE user_id = ? ORDER BY card_id',
      )
      .all(nora)
      .filter((row) => buriedIds.has(String(row.card_id)));
    expect(formerlyBuriedAfter).toHaveLength(buriedBefore.length);
    expect(formerlyBuriedAfter.every((row) => row.buried_on === null)).toBe(true);
    const withoutBuriedOn = (rows: Record<string, unknown>[]) =>
      rows.map(({ buried_on: _buried, ...rest }) => rest);
    expect(withoutBuriedOn(formerlyBuriedAfter)).toEqual(withoutBuriedOn(buriedBefore));
    expect(rowsJson(app, sisterSql, [leo])).toBe(sisterBefore);

    expect(
      app.db
        .query<{ suspended: number }, [string, string]>(
          'SELECT suspended FROM review_state WHERE card_id = ? AND user_id = ?',
        )
        .get(cards[1]!.card_id, nora)!.suspended,
    ).toBe(0);
    expect(
      app.db
        .query<{ leech: number; leech_at: string | null }, [string, string]>(
          'SELECT leech, leech_at FROM review_state WHERE card_id = ? AND user_id = ?',
        )
        .get(cards[2]!.card_id, nora),
    ).toEqual({ leech: 0, leech_at: null });
    expect(
      app.db
        .query<{ buried_on: string | null }, [string, string]>(
          'SELECT buried_on FROM review_state WHERE card_id = ? AND user_id = ?',
        )
        .get(cards[3]!.card_id, nora)!.buried_on,
    ).toBeNull();

    const total = app.db
      .query<{ n: number }, [string]>(
        'SELECT COUNT(*) AS n FROM review_state WHERE user_id = ?',
      )
      .get(nora)!.n;
    const forgotAll = await moduleCall(app, alex, '/bulk', {
      method: 'POST',
      body: { user: nora, action: 'forget-all' },
    });
    expect(forgotAll.status).toBe(200);
    expect(await json<{ acted: number }>(forgotAll)).toEqual({ acted: total });
    expect(
      app.db
        .query<{ n: number }, [string]>(
          `SELECT COUNT(*) AS n FROM review_state
            WHERE user_id = ? AND
              (state <> 0 OR stability <> 0 OR difficulty <> 0 OR reps <> 0 OR
               lapses <> 0 OR suspended <> 0 OR leech <> 0 OR buried_on IS NOT NULL)`,
        )
        .get(nora)!.n,
    ).toBe(0);
    expect(rowsJson(app, 'SELECT * FROM reviews ORDER BY id')).toBe(reviewsBefore);
    expect(rowsJson(app, sisterSql, [leo])).toBe(sisterBefore);

    for (const body of [
      { user: nora, action: 'forget-deck' },
      { user: nora, action: 'not-an-action' },
    ]) {
      expect(
        (
          await moduleCall(app, alex, '/bulk', {
            method: 'POST',
            body,
          })
        ).status,
      ).toBe(400);
    }

    const malformedStatuses = await Promise.all(
      [
        { user: 7, action: 'forget-all' },
        { user: nora, action: 'forget-deck', deck: 7 },
      ].map(async (body) => {
        const response = await moduleCall(app, alex, '/bulk', {
          method: 'POST',
          body,
        });
        return response.status;
      }),
    );
    expect(malformedStatuses).toEqual([400, 400]);
  });

  test('ISC-207 members cannot use either scheduler-wide admin route', async () => {
    const { app, nora } = household(true);
    expect((await moduleCall(app, nora, '/overview')).status).toBe(403);
    expect(
      (
        await moduleCall(app, nora, '/bulk', {
          method: 'POST',
          body: { user: userId('Nora'), action: 'forget-all' },
        })
      ).status,
    ).toBe(403);

    const routes = MODULES.find((module) => module.id === 'scriptorium')!.routes.filter(
      (route) => route.path === '/overview' || route.path === '/bulk',
    );
    expect(routes.map(({ path, admin }) => ({ path, admin }))).toEqual([
      { path: '/overview', admin: true },
      { path: '/bulk', admin: true },
    ]);
  });
});
