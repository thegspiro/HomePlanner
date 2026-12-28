import { describe, expect, test } from 'bun:test';
import type { Actor } from '../server/auth.ts';
import { mintableScopes } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { allMigrations, MODULES, navigation } from '../server/modules/index.ts';
import { grocery, norm } from '../server/modules/grocery/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

const EXPECTED_TABLES = [
  'grocery_dinners',
  'grocery_item_requests',
  'grocery_items',
];

function actor(id: string, role: 'admin' | 'member' = 'member'): Actor {
  return {
    kind: 'user',
    scopes: ['grocery:read', 'grocery:write'],
    user: {
      id,
      slug: id,
      username: id,
      name: id,
      role,
      auth_kind: 'password',
      secret_hash: null,
      glyph: '·',
      birthday: null,
      blurb: null,
      sort: 0,
      disabled_at: null,
      pronoun: 'her',
      called: null,
    },
  };
}

async function state(db: ReturnType<typeof openDb>, viewer: Actor) {
  const route = grocery.routes.find(
    ({ method, path }) => method === 'GET' && path === '/state',
  )!;
  return route.handler({
    db,
    actor: viewer,
    req: new Request('http://burrow.local/api/m/grocery/state'),
    url: new URL('http://burrow.local/api/m/grocery/state'),
    ip: '127.0.0.1',
    params: {},
    body: async <T>() => ({}) as T,
  });
}

describe('grocery module skeleton', () => {
  test('registers the exact schema, identity, nav, migration, and current route surface', () => {
    const db = openDb(':memory:', allMigrations());
    const tables = db
      .query<{ name: string }, []>(
        `SELECT name
           FROM sqlite_master
          WHERE type = 'table' AND name LIKE 'grocery_%'
          ORDER BY name`,
      )
      .all()
      .map(({ name }) => name);

    expect(MODULES.filter(({ id }) => id === 'grocery')).toEqual([grocery]);
    expect(grocery.id).toBe('grocery');
    expect(grocery.title).toBe('Groceries');
    expect(grocery.nav).toEqual({
      label: 'Groceries',
      glyph: '🧺',
      href: '/grocery',
      order: 74,
    });
    expect(navigation().find(({ href }) => href === '/grocery')).toEqual(grocery.nav);
    expect(grocery.migrations.map(({ name }) => name)).toEqual([
      'grocery/001_schema.sql',
      'grocery/002_flatten.sql',
      'grocery/003_dinner.sql',
    ]);
    expect(
      grocery.routes.map(({ method, path, scope, admin }) => ({
        method,
        path,
        scope,
        admin,
      })),
    ).toEqual([
      {
        method: 'GET',
        path: '/state',
        scope: 'grocery:read',
        admin: undefined,
      },
      {
        method: 'POST',
        path: '/items',
        scope: 'grocery:write',
        admin: undefined,
      },
      {
        method: 'POST',
        path: '/items/:id/done',
        scope: 'grocery:write',
        admin: undefined,
      },
      {
        method: 'POST',
        path: '/print',
        scope: 'grocery:write',
        admin: undefined,
      },
      // Dinner, one line a day (wall beats Skylight F10): the phone's read, a parent's set and clear, and Pat's door.
      { method: 'GET', path: '/dinner', scope: 'grocery:read', admin: undefined },
      { method: 'PUT', path: '/dinner/:day', scope: 'grocery:write', admin: true },
      { method: 'DELETE', path: '/dinner/:day', scope: 'grocery:write', admin: true },
      { method: 'POST', path: '/dinner/voice', scope: 'grocery:write', admin: undefined },
    ]);
    expect(typeof grocery.panelApi).toBe('function');
    expect(tables).toEqual(EXPECTED_TABLES);
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  test('normalizes names through one exported pure function', () => {
    expect(norm('  WHOLE   Milk\t ')).toBe('whole milk');
    expect(norm('Crème  FRAÎCHE')).toBe('crème fraîche');
  });

  test('returns the full empty state for a user and the bound person for an agent', async () => {
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    const alex = userId('Alex');
    const sam = userId('Sam');
    const empty = { items: [], history_names: [] };

    expect(await state(db, actor(alex, 'member'))).toEqual({
      viewer: { user_id: alex },
      ...empty,
    });
    expect(
      await state(db, {
        kind: 'agent',
        id: 'agent_helper',
        name: 'Helper',
        scopes: ['grocery:read'],
        user_id: sam,
      }),
    ).toEqual({
      viewer: { user_id: sam },
      ...empty,
    });

    expect(grocery.widget({ db, userId: alex, today: new Date() })).toEqual({
      needs: 0,
    });
    expect(grocery.panel!({ db, userId: alex, today: new Date() })).toEqual({
      needs: 0,
    });
    const panelState = await grocery.panelApi!({
      db,
      req: new Request('http://burrow.local/api/panel/m/grocery/state'),
      ip: '127.0.0.1',
      method: 'GET',
      subPath: '/state',
      body: async () => { throw new Error('GET panel must not read a body'); },
    });
    expect(panelState).toBeInstanceOf(Response);
    expect(await panelState!.json()).toEqual({ needs: 0, items: [] });
  });

  test('exports the flat grocery list and derives both mintable scopes', () => {
    const db = openDb(':memory:', allMigrations());
    expect(grocery.exportContent(db).map(({ path }) => path)).toEqual([
      'grocery/list.md',
    ]);
    expect(mintableScopes()).toEqual(
      expect.arrayContaining(['grocery:read', 'grocery:write']),
    );
  });

  test('one registry deletion removes grocery nav, migration, and exports', () => {
    const db = openDb(':memory:', allMigrations());
    const without = MODULES.filter(({ id }) => id !== 'grocery');

    expect(without).toHaveLength(MODULES.length - 1);
    expect(without.some((module) => module.routes === grocery.routes)).toBe(false);
    expect(without.some((module) => module.widget === grocery.widget)).toBe(false);
    expect(without.some((module) => module.panel === grocery.panel)).toBe(false);
    expect(without.some((module) => module.panelApi === grocery.panelApi)).toBe(false);
    expect(navigation(without).some(({ href }) => href === '/grocery')).toBe(false);
    expect(allMigrations(without).some(({ name }) => name.startsWith('grocery/'))).toBe(false);
    expect(collectExport(db).some(({ path }) => path.startsWith('grocery/'))).toBe(true);
    expect(collectExport(db, without).some(({ path }) => path.startsWith('grocery/'))).toBe(false);
  });
});
