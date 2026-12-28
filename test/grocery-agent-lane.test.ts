import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { mintToken, setDisabled } from '../server/auth.ts';
import { rid } from '../server/lib/ids.ts';
import { grocery } from '../server/modules/grocery/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;

type GroceryItem = {
  id: string;
  name: string;
  state?: 'active' | 'done';
  resolved_at?: string;
};

const M = '/api/m/grocery';
const MUTATION_TABLES = [
  'grocery_items',
  'grocery_item_requests',
  'grocery_dinners',
  'audit_log',
] as const;

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-grocery-agent-lane-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('grocery-agent')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function request(
  path: string,
  init: { method?: string; body?: unknown; bearer?: string } = {},
): Request {
  const headers: Record<string, string> = { host: 'burrow.local' };
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function call(
  app: App,
  path: string,
  init: { method?: string; body?: unknown; bearer?: string } = {},
): Promise<Response> {
  return app.fetch(request(path, init));
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function mutationSnapshot(app: App): Record<(typeof MUTATION_TABLES)[number], number> {
  return Object.fromEntries(
    MUTATION_TABLES.map((table) => [
      table,
      app.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n,
    ]),
  ) as Record<(typeof MUTATION_TABLES)[number], number>;
}

describe('Groceries person-bound agent lane', () => {
  test('the agent reference names every non-Keeper route and bearer-only auth', () => {
    const reference = readFileSync(
      join(import.meta.dir, '..', 'docs', 'AGENT-API.md'),
      'utf8',
    );
    const sectionStart = reference.indexOf('## Groceries');
    expect(sectionStart).toBeGreaterThan(-1);
    const groceries = reference.slice(sectionStart);
    const agentRoutes = grocery.routes.filter(({ admin }) => !admin);
    expect(agentRoutes.length).toBeGreaterThan(0);
    for (const { method, path } of agentRoutes) {
      expect(groceries).toContain(`${method} ${path}`);
    }
    // 2026-09-06: a Keeper's agent reaches the admin routes through `grocery:keeper`,
    // so the reference documents them too, marked `[admin]` (there are none today).
    for (const { admin, method, path } of grocery.routes) {
      if (admin) expect(groceries).toContain(`\`${method} ${path}\` [admin]`);
    }
    expect(groceries).toContain('Authorization: Bearer');
    expect(reference).not.toContain('?token=');
  });

  test('a bound person completes add and check-off through a token', async () => {
    const app = freshApp();
    const leoId = userId('Leo');
    const agent = mintToken(
      app.db,
      'Grocery agent day',
      ['grocery:read', 'grocery:write'],
      leoId,
    );
    const initialState = await call(app, `${M}/state`, { bearer: agent.token });
    expect(initialState.status).toBe(200);
    expect(await json<{ viewer: { user_id: string } }>(initialState))
      .toMatchObject({ viewer: { user_id: leoId } });

    const addedResponse = await call(app, `${M}/items`, {
      method: 'POST',
      bearer: agent.token,
      body: { name: 'Coffee filters', qty_note: 'one box' },
    });
    expect(addedResponse.status).toBe(200);
    const added = await json<GroceryItem>(addedResponse);

    const doneResponse = await call(app, `${M}/items/${added.id}/done`, {
      method: 'POST',
      bearer: agent.token,
    });
    expect(doneResponse.status).toBe(200);
    expect(await json<GroceryItem>(doneResponse)).toMatchObject({
      id: added.id,
      state: 'done',
      resolved_at: expect.any(String),
    });

    expect(
      app.db
        .query<
          {
            added_by: string | null;
            state: string;
            resolved_at: string | null;
          },
          [string]
        >(
          `SELECT added_by, state, resolved_at
             FROM grocery_items WHERE id = ?`,
        )
        .get(added.id),
    ).toEqual({
      added_by: leoId,
      state: 'done',
      resolved_at: expect.any(String),
    });

    const audits = app.db
      .query<{ actor: string; action: string }, []>(
        `SELECT actor, action FROM audit_log
          WHERE action LIKE 'grocery.%' ORDER BY id`,
      )
      .all();
    expect(audits).toEqual([
      { actor: `agent:${agent.id}`, action: 'grocery.item.add' },
      { actor: `agent:${agent.id}`, action: 'grocery.item.done' },
    ]);
  });

  test('an unbound token is refused on every grocery write without mutations or audits', async () => {
    const app = freshApp();
    const unbound = mintToken(app.db, 'Unbound grocery token', [
      'grocery:read',
      'grocery:write',
    ]);
    const before = mutationSnapshot(app);
    const writeCases = [
      { method: 'POST', route: '/items', path: '/items', body: { name: 'No binding' } },
      { method: 'POST', route: '/items/:id/done', path: '/items/missing/done' },
      { method: 'POST', route: '/print', path: '/print' },
      // Dinner (wall beats Skylight F10): a parent's two routes, and Pat's door, which needs a bound person too.
      { method: 'PUT', route: '/dinner/:day', path: '/dinner/2026-11-22', body: { dish: 'No binding' } },
      { method: 'DELETE', route: '/dinner/:day', path: '/dinner/2026-11-22' },
      { method: 'POST', route: '/dinner/voice', path: '/dinner/voice', body: { dish: 'No binding' } },
    ] as const;

    expect(writeCases.map(({ method, route }) => `${method} ${route}`).sort()).toEqual(
      grocery.routes
        .filter(({ method }) => method !== 'GET')
        .map(({ method, path }) => `${method} ${path}`)
        .sort(),
    );
    for (const write of writeCases) {
      const refused = await call(app, `${M}${write.path}`, {
        method: write.method,
        bearer: unbound.token,
        ...('body' in write ? { body: write.body } : {}),
      });
      expect(`${write.method} ${write.route} ${refused.status}`).toBe(
        `${write.method} ${write.route} 403`,
      );
    }
    expect(mutationSnapshot(app)).toEqual(before);
  });

  test('disabling a token-bound person ends access on the next request', async () => {
    const app = freshApp();
    const noraId = userId('Nora');
    const agent = mintToken(
      app.db,
      'Disabled-person grocery token',
      ['grocery:read', 'grocery:write'],
      noraId,
    );
    expect((await call(app, `${M}/state`, { bearer: agent.token })).status).toBe(200);

    expect(setDisabled(app.db, noraId, true).disabled_at).not.toBeNull();
    expect((await call(app, `${M}/state`, { bearer: agent.token })).status).toBe(401);
  });
});
