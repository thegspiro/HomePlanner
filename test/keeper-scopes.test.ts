import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  KEEPER_SCOPES,
  keeperByProxy,
  mintableScopes,
  scopesForUser,
  updateUser,
  type Actor,
} from '../server/auth.ts';
import { rid } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

/**
 * THE KEEPER-SCOPE VOCABULARY — both halves of it (2026-09-06).
 *
 * The principal's directive is that every control a person can operate is
 * operable through that person's bound agent, so every registered module now
 * has a hand-written `<id>:keeper` line in `auth.ts`. That makes it look like a
 * convention, and it must never BECOME one: registering a module has to be
 * powerless to open a lane through a grown-up gate by itself.
 *
 * So this file pins the two halves against each other:
 *
 *   (a) every registered module HAS a line — the completeness half, which is
 *       what the directive asks for;
 *   (b) a module that is NOT in the constant gains NOTHING by being registered
 *       — the guard half, asked of `keeperByProxy` directly with a module id
 *       that does not exist anywhere in the app.
 *
 * If someone ever replaces the constant with `MODULES.map(m => …)`, (a) stays
 * green and (b) turns red. That is the point.
 */

const tmp = mkdtempSync(join(tmpdir(), 'burrow-keeper-scopes-'));

function freshApp() {
  const app = createApp(join(tmp, `${rid('keeper-scopes')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function agentActor(scopes: string[], boundTo: string | null): Actor {
  return { kind: 'agent', id: 'agent_probe', name: 'probe', scopes, user_id: boundTo };
}

describe('the keeper-by-proxy vocabulary', () => {
  test('(a) every registered module carries a hand-written keeper scope', () => {
    // Audit the audit: a non-empty corpus before a single verdict.
    expect(MODULES.length).toBe(8);
    const missing = MODULES.filter(
      (module) => !KEEPER_SCOPES.includes(`${module.id}:keeper`),
    );
    expect(missing.map(({ id }) => id)).toEqual([]);
    expect(MODULES.every((module) => KEEPER_SCOPES.includes(`${module.id}:keeper`))).toBe(
      true,
    );
    // Every keeper scope is mintable, and names a module that really exists.
    const vocabulary = mintableScopes();
    const keeperScopes = vocabulary.filter((scope) => scope.endsWith(':keeper'));
    expect(keeperScopes.length).toBe(MODULES.length);
    expect(keeperScopes.sort()).toEqual(
      MODULES.map(({ id }) => `${id}:keeper`).sort(),
    );
    // The wall is untouched: the privileged names are still not in the
    // vocabulary at all.
    expect(vocabulary).not.toContain('*');
    expect(vocabulary).not.toContain('admin');
  });

  test('(b) the constant is the authority — a module not in it gains nothing', () => {
    const app = freshApp();
    // Three names, none of them enumerated and none of them registered. If the
    // constant were ever derived from the registry this stays true; if the GATE
    // were ever derived from the `<id>:keeper` SHAPE instead of the constant,
    // every one of these opens.
    const strangers = ['nosuchmodule', 'burrow', 'keeper'];
    expect(strangers.length).toBeGreaterThan(0);
    for (const id of strangers) {
      expect(KEEPER_SCOPES).not.toContain(`${id}:keeper`);
      expect(MODULES.some((module) => module.id === id)).toBe(false);
      // The actor HOLDS the scope and IS bound to an enabled Keeper — every
      // other lock in `keeperByProxy` is satisfied, so a pass here would be the
      // enumeration failing and nothing else.
      const actor = agentActor([`${id}:keeper`], userId('Alex'));
      expect(`${id} → ${keeperByProxy(app.db, actor, id)}`).toBe(`${id} → false`);
    }

    // Audit the audit: the same probe with a REAL module id passes, so the
    // false answers above are the enumeration talking and not a broken fixture.
    const real = MODULES[0]!.id;
    expect(
      keeperByProxy(app.db, agentActor([`${real}:keeper`], userId('Alex')), real),
    ).toBe(true);
    app.db.close();
  });

  test('a keeper scope is never part of any PERSON’s own vocabulary', () => {
    const app = freshApp();
    const people = ['Alex', 'Nora'];
    for (const name of people) {
      const user = app.db
        .query<{ id: string; role: string }, [string]>(
          'SELECT id, role FROM users WHERE id = ?',
        )
        .get(userId(name))!;
      const scopes = scopesForUser(app.db, user as never);
      // A Keeper carries `*`, which is not a keeper scope; a member carries the
      // module vocabulary with every keeper scope filtered out.
      expect(scopes.filter((scope) => scope.endsWith(':keeper'))).toEqual([]);
    }
    app.db.close();
  });

  test('the four locks still hold, one at a time', () => {
    const app = freshApp();
    const moduleId = 'tasks';
    expect(KEEPER_SCOPES).toContain(`${moduleId}:keeper`);
    const cases: [string, Actor, boolean][] = [
      ['a Keeper-bound agent holding the scope', agentActor([`${moduleId}:keeper`], userId('Alex')), true],
      ['the same agent without the scope', agentActor(['tasks:write'], userId('Alex')), false],
      ['the scope on an unbound token', agentActor([`${moduleId}:keeper`], null), false],
      ['the scope bound to a child', agentActor([`${moduleId}:keeper`], userId('Nora')), false],
      [
        'a person, who is judged by isAdmin instead',
        { kind: 'user', user: { role: 'admin' } as never, scopes: ['*'] },
        false,
      ],
      ['nobody at all', { kind: 'anon', scopes: [] }, false],
    ];
    expect(cases).toHaveLength(6);
    expect(cases.map(([why, actor]) => `${why}: ${keeperByProxy(app.db, actor, moduleId)}`)).toEqual(
      cases.map(([why, , expected]) => `${why}: ${expected}`),
    );

    // Lock 4 is LIVE: the Keeper is demoted and her agent loses the lane on the
    // very next call, with nobody touching the token.
    const keeper = agentActor([`${moduleId}:keeper`], userId('Alex'));
    expect(keeperByProxy(app.db, keeper, moduleId)).toBe(true);
    updateUser(app.db, userId('Alex'), { role: 'member' });
    expect(keeperByProxy(app.db, keeper, moduleId)).toBe(false);
    app.db.close();
  });
});

describe("every keeper scope is named on the Keeper's desk", () => {
  test('no scope option renders as an unnamed checkbox', async () => {
    const app = freshApp();
    // A cookie for Alex, written straight in — this file is about the scope
    // vocabulary, not about logging in.
    const { COOKIE } = await import('../server/auth.ts');
    const { sha256 } = await import('../server/lib/ids.ts');
    const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
    app.db
      .query(
        `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        sha256(raw),
        userId('Alex'),
        new Date().toISOString(),
        '2099-01-01T00:00:00.000Z',
        'keeper-scopes-test',
      );

    const response = await app.fetch(
      new Request('http://burrow.local/api/admin/scopes', {
        headers: { host: 'burrow.local', cookie: `${COOKIE}=${raw}` },
      }),
    );
    expect(response.status).toBe(200);
    const options = (await response.json()) as { scope: string; label: string }[];
    // Audit the audit: a real corpus, and it covers the whole vocabulary.
    expect(options.length).toBe(mintableScopes().length);
    expect(options.length).toBeGreaterThan(2 + MODULES.length * 2);
    expect(options.filter((option) => !option.label)).toEqual([]);
    expect(options.filter((option) => option.label === undefined)).toEqual([]);
    // Every keeper scope is labelled, and says out loud that it acts for a
    // Keeper — the sentence a parent reads before ticking the box.
    const keeperOptions = options.filter((option) => option.scope.endsWith(':keeper'));
    expect(keeperOptions.length).toBe(MODULES.length);
    expect(
      keeperOptions.filter((option) => !option.label.includes('acts for a Keeper')),
    ).toEqual([]);
    app.db.close();
  });
});

// The temp directory outlives the individual apps; one sweep at the end.
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
