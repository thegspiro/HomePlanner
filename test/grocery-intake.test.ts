import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;

type IntakeItem = {
  id: string;
  name: string;
  qty_note: string | null;
  added_by_name: string;
  requesters: string[];
  created_at: string;
};

type GroceryState = {
  viewer: { user_id: string };
  items: IntakeItem[];
  history_names: string[];
};

const M = '/api/m/grocery';
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-grocery-intake-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('grocery-intake')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function sessionFor(app: App, id: string): string {
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db.query(
    `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    sha256(raw),
    id,
    at.toISOString(),
    new Date(at.getTime() + 60_000).toISOString(),
    'grocery-intake-test',
  );
  return `${COOKIE}=${raw}`;
}

function plantToken(app: App, name: string, boundTo: string | null): {
  id: string;
  raw: string;
} {
  const id = rid('agent');
  const raw = `${rid('token')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db.query(
    `INSERT INTO agent_tokens
       (id, name, token_hash, scopes, user_id, created_at, last_used_at, revoked_at)
     VALUES (?, ?, ?, 'grocery:read grocery:write', ?, ?, NULL, NULL)`,
  ).run(id, name, sha256(raw), boundTo, new Date().toISOString());
  return { id, raw };
}

function call(
  app: App,
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { host: 'burrow.local' };
  if (init.cookie) {
    headers.cookie = init.cookie;
    headers.origin = 'http://burrow.local';
  }
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return app.fetch(
    new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function add(
  app: App,
  auth: { cookie?: string; bearer?: string },
  body: unknown,
): Promise<{ response: Response; item: IntakeItem }> {
  const response = await call(app, `${M}/items`, {
    method: 'POST',
    body,
    ...auth,
  });
  const item = await json<IntakeItem>(response.clone());
  return { response, item };
}

function secretShapedKeys(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => secretShapedKeys(item, `${path}[${index}]`));
  }
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const at = path ? `${path}.${key}` : key;
    return [
      ...(/hash|secret|token|session|pin/i.test(key) ? [at] : []),
      ...secretShapedKeys(child, at),
    ];
  });
}

describe('grocery intake lane', () => {
  test('a signed-in person and a bound agent add name-only items as their own people', async () => {
    const app = freshApp();
    const nora = userId('Nora');
    const sam = userId('Sam');
    const noraCookie = sessionFor(app, nora);
    const helper = plantToken(app, 'Helper grocery test', sam);

    const fromNora = await add(app, { cookie: noraCookie }, { name: 'Coffee Filters' });
    expect(fromNora.response.status).toBe(200);
    expect(fromNora.item).toMatchObject({
      name: 'Coffee Filters',
      qty_note: null,
      added_by_name: 'Nora',
      requesters: [],
    });

    const fromHelper = await add(app, { bearer: helper.raw }, { name: 'Eggs', qty_note: '2 dozen' });
    expect(fromHelper.response.status).toBe(200);
    expect(fromHelper.item).toMatchObject({
      name: 'Eggs',
      qty_note: '2 dozen',
      added_by_name: 'Sam',
    });

    expect(
      app.db
        .query<{ name: string; added_by: string | null }, []>(
          'SELECT name, added_by FROM grocery_items ORDER BY name',
        )
        .all(),
    ).toEqual([
      { name: 'Coffee Filters', added_by: nora },
      { name: 'Eggs', added_by: sam },
    ]);
    expect(
      app.db
        .query<{ actor: string; action: string }, []>(
          "SELECT actor, action FROM audit_log WHERE action = 'grocery.item.add' ORDER BY id",
        )
        .all(),
    ).toEqual([
      { actor: `user:${nora}`, action: 'grocery.item.add' },
      { actor: `agent:${helper.id}`, action: 'grocery.item.add' },
    ]);
  });

  test('case and whitespace variants bump one active item with one request row per person', async () => {
    const app = freshApp();
    const noraCookie = sessionFor(app, userId('Nora'));
    const leoCookie = sessionFor(app, userId('Leo'));
    const maya = plantToken(app, 'Maya grocery test', userId('Maya'));

    const first = await add(app, { cookie: noraCookie }, { name: '  Whole Milk  ' });
    const bumped = await add(app, { bearer: maya.raw }, { name: 'whole    MILK' });
    const bumpedAgain = await add(app, { bearer: maya.raw }, { name: ' WHOLE milk ' });
    const leoBump = await add(app, { cookie: leoCookie }, { name: 'whole milk' });

    expect(first.response.status).toBe(200);
    expect(bumped.response.status).toBe(200);
    expect(bumped.item.id).toBe(first.item.id);
    expect(bumpedAgain.item.id).toBe(first.item.id);
    expect(leoBump.item.id).toBe(first.item.id);
    expect(
      app.db.query<{ n: number }, []>(
        "SELECT COUNT(*) AS n FROM grocery_items WHERE state = 'active'",
      ).get()!.n,
    ).toBe(1);
    expect(
      app.db.query<{ user_id: string }, []>(
        'SELECT user_id FROM grocery_item_requests ORDER BY user_id',
      ).all().map(({ user_id }) => user_id).sort(),
    ).toEqual([userId('Leo'), userId('Maya')].sort());

    const state = await json<GroceryState>(await call(app, `${M}/state`, { cookie: noraCookie }));
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      id: first.item.id,
      name: 'Whole Milk',
      added_by_name: 'Nora',
      requesters: ['Maya', 'Leo'],
    });
    expect(
      app.db.query<{ action: string; n: number }, []>(
        `SELECT action, COUNT(*) AS n FROM audit_log
          WHERE action LIKE 'grocery.item.%' GROUP BY action ORDER BY action`,
      ).all(),
    ).toEqual([
      { action: 'grocery.item.add', n: 1 },
      { action: 'grocery.item.bump', n: 3 },
    ]);
  });

  test('state exposes safe house attribution and resolved item history', async () => {
    const app = freshApp();
    const alex = userId('Alex');
    const cookie = sessionFor(app, alex);
    app.db.transaction(() => {
      app.db.query(
        `INSERT INTO grocery_items
           (id, name, norm_name, qty_note, state, added_by, created_at, resolved_at)
         VALUES (?, ?, ?, NULL, 'done', NULL, ?, ?)`,
      ).run(
        'item_resolved',
        'Dish Soap',
        'dish soap',
        '2026-08-22T11:00:00.000Z',
        '2026-08-22T12:00:00.000Z',
      );
      app.db.query(
        `INSERT INTO grocery_items
           (id, name, norm_name, qty_note, state, added_by, created_at, resolved_at)
         VALUES (?, ?, ?, ?, 'active', NULL, ?, NULL)`,
      ).run(
        'item_house',
        'Paper Towels',
        'paper towels',
        'large pack',
        '2026-08-23T12:00:00.000Z',
      );
    }).immediate();

    const state = await json<GroceryState>(await call(app, `${M}/state`, { cookie }));
    expect(state.items).toEqual([
      expect.objectContaining({ id: 'item_house', added_by_name: 'the house' }),
    ]);
    expect(state.history_names).toEqual(['dish soap']);
    expect(secretShapedKeys(state)).toEqual([]);
    expect(JSON.stringify(state)).not.toContain(cookie.slice(`${COOKIE}=`.length));
  });

  test('any signed-in family member can check off any active item without deleting its history', async () => {
    const app = freshApp();
    const nora = userId('Nora');
    const maya = userId('Maya');
    const noraCookie = sessionFor(app, nora);
    const mayaCookie = sessionFor(app, maya);

    const added = await add(app, { cookie: noraCookie }, { name: 'Strawberries' });
    const requested = await add(app, { cookie: mayaCookie }, { name: ' strawberries ' });
    expect(requested.item.id).toBe(added.item.id);

    const done = await call(app, `${M}/items/${added.item.id}/done`, {
      method: 'POST',
      cookie: mayaCookie,
    });
    expect(done.status).toBe(200);
    expect(await json<{ id: string; state: string; resolved_at: string }>(done)).toMatchObject({
      id: added.item.id,
      state: 'done',
      resolved_at: expect.any(String),
    });

    expect(
      app.db.query<{ id: string; state: string; added_by: string; resolved_at: string | null }, [string]>(
        'SELECT id, state, added_by, resolved_at FROM grocery_items WHERE id = ?',
      ).get(added.item.id),
    ).toEqual({ id: added.item.id, state: 'done', added_by: nora, resolved_at: expect.any(String) });
    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM grocery_item_requests').get()!.n,
    ).toBe(1);
    expect(
      app.db.query<{ actor: string; action: string; target: string }, []>(
        "SELECT actor, action, target FROM audit_log WHERE action = 'grocery.item.done'",
      ).all(),
    ).toEqual([
      { actor: `user:${maya}`, action: 'grocery.item.done', target: added.item.id },
    ]);

    const after = await json<GroceryState>(await call(app, `${M}/state`, { cookie: noraCookie }));
    expect(after.items).toEqual([]);
    expect(after.history_names).toEqual(['strawberries']);

    const repeated = await call(app, `${M}/items/${added.item.id}/done`, {
      method: 'POST',
      cookie: noraCookie,
    });
    expect(repeated.status).toBe(404);
    expect(await json<{ error: string; message: string }>(repeated)).toEqual({
      error: 'not_found',
      message: 'no such active grocery item',
    });
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM grocery_items').get()!.n)
      .toBe(1);
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM grocery_item_requests').get()!.n)
      .toBe(1);
  });

  test('blank names are rejected and an unbound token cannot write an item', async () => {
    const app = freshApp();
    const cookie = sessionFor(app, userId('Nora'));
    const unbound = plantToken(app, 'Unbound grocery test', null);

    expect((await add(app, { cookie }, {})).response.status).toBe(400);
    expect((await add(app, { cookie }, { name: '   ' })).response.status).toBe(400);
    const refused = await call(app, `${M}/items`, {
      method: 'POST',
      bearer: unbound.raw,
      body: { name: 'Must not land' },
    });
    expect(refused.status).toBe(403);
    expect((await json<{ message: string }>(refused)).message).toContain('bound to a person');
    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM grocery_items').get()!.n,
    ).toBe(0);
  });
});
