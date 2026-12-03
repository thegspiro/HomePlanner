import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  api,
  type GroceryPanelBlock,
  type GroceryPanelState,
} from '../client/src/api.ts';
import {
  GroceryPanelSection,
  runPanelGroceryAdd,
} from '../client/src/screens/Panel.tsx';
import { createWallGroceryList, WallGroceries } from '../client/src/wall/views/WallDay.tsx';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;

type GroceryFamilyState = {
  items: {
    id: string;
    name: string;
    qty_note: string | null;
    added_by_name: string;
    requesters: string[];
  }[];
};

const ROOT = join(import.meta.dir, '..');
const PANEL = '/api/panel/m/grocery';
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-grocery-panel-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('grocery-panel')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function request(
  app: App,
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = { host: 'burrow.local' };
  if (init.cookie) {
    headers.cookie = init.cookie;
    headers.origin = 'http://burrow.local';
  }
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return app.fetch(
    new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  );
}

async function body<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function sessionFor(app: App, user: string): string {
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db.query(
    `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    sha256(raw),
    user,
    at.toISOString(),
    new Date(at.getTime() + 60_000).toISOString(),
    'grocery-panel-test',
  );
  return `${COOKIE}=${raw}`;
}

describe('grocery kitchen panel lane', () => {
  test('exposes exactly GET /state and POST /items across a non-empty path/verb matrix', async () => {
    const methods = [
      'GET',
      'POST',
      'PATCH',
      'DELETE',
      'PUT',
      'HEAD',
      'OPTIONS',
    ] as const;
    const paths = [
      '/state',
      '/items',
      '/items/gri_hidden/done',
      '/unknown',
    ] as const;
    const matrix = methods.flatMap((method) =>
      paths.map((path) => ({ method, path })),
    );
    expect(matrix.length).toBeGreaterThan(0);

    // ONE app for the whole matrix: the assertions are about routing, not per-request
    // state, and a fresh app per cell ran the full migration set 77 times (~5s on a quiet
    // Mac, over bun's 5s default timeout under load — issue #63).
    const app = freshApp();
    for (const { method, path } of matrix) {
      const allowed =
        (method === 'GET' && path === '/state')
        || (method === 'POST' && path === '/items');
      const response = await request(app, `${PANEL}${path}`, {
        method,
        body: method === 'POST' && path === '/items'
          ? { name: `Panel item ${crypto.randomUUID()}` }
          : undefined,
      });
      expect(response.status, `${method} ${path}`).toBe(allowed ? 200 : 404);
    }
  });

  test('normalizes panel adds, bumps duplicates without requesters, and projects the house', async () => {
    const app = freshApp();

    const added = await request(app, `${PANEL}/items`, {
      method: 'POST',
      body: { name: '  Granny   Smith Apples  ', qty_note: '  6 loose  ' },
    });
    expect(added.status).toBe(200);
    const first = await body<{ id: string; name: string; qty_note: string | null }>(added);
    expect(first).toEqual({
      id: expect.stringMatching(/^gri_/),
      name: 'Granny Smith Apples',
      qty_note: '6 loose',
    });

    const bumped = await request(app, `${PANEL}/items`, {
      method: 'POST',
      body: { name: 'granny smith   APPLES', qty_note: 'a different note' },
    });
    expect(bumped.status).toBe(200);
    expect(
      await body<{ id: string; name: string; qty_note: string | null }>(bumped),
    ).toEqual(first);

    expect(
      app.db.query<{
        id: string;
        name: string;
        qty_note: string | null;
        added_by: string | null;
      }, []>(
        `SELECT id, name, qty_note, added_by
           FROM grocery_items WHERE state = 'active'`,
      ).all(),
    ).toEqual([{
      id: first.id,
      name: 'Granny Smith Apples',
      qty_note: '6 loose',
      added_by: null,
    }]);
    expect(
      app.db.query<{ n: number }, []>(
        'SELECT COUNT(*) AS n FROM grocery_item_requests',
      ).get()!.n,
    ).toBe(0);

    const panelState = await body<GroceryPanelState>(
      await request(app, `${PANEL}/state`),
    );
    expect(panelState).toEqual({
      needs: 1,
      items: [{
        id: first.id,
        name: 'Granny Smith Apples',
        qty_note: '6 loose',
      }],
    });
    expect(Object.keys(panelState.items[0]!).sort()).toEqual(['id', 'name', 'qty_note']);

    const familyState = await body<GroceryFamilyState>(
      await request(app, '/api/m/grocery/state', {
        cookie: sessionFor(app, userId('Nora')),
      }),
    );
    expect(familyState.items).toEqual([
      expect.objectContaining({
        id: first.id,
        added_by_name: 'the house',
        requesters: [],
      }),
    ]);

    expect(
      app.db.query<{ actor: string; action: string; target: string }, []>(
        `SELECT actor, action, target FROM audit_log
          WHERE action LIKE 'grocery.panel.%' ORDER BY id`,
      ).all(),
    ).toEqual([
      { actor: 'agent:panel', action: 'grocery.panel.item.add', target: first.id },
      { actor: 'agent:panel', action: 'grocery.panel.item.bump', target: first.id },
    ]);

    const moduleSource = readFileSync(
      join(ROOT, 'server/modules/grocery/index.ts'),
      'utf8',
    );
    const actorStart = moduleSource.indexOf('const PANEL_ACTOR');
    const actorEnd = moduleSource.indexOf('type ', actorStart);
    expect(actorStart).toBeGreaterThanOrEqual(0);
    expect(actorEnd).toBeGreaterThan(actorStart);
    const actorBlock = moduleSource.slice(actorStart, actorEnd);
    expect(actorBlock).toContain("kind: 'agent'");
    expect(actorBlock).toContain("id: 'panel'");
    expect(actorBlock).toContain("name: 'Kitchen panel'");
    expect(actorBlock).toContain('scopes: []');
  });

  test('the anonymous display block is an exact count and carries no person names', async () => {
    const app = freshApp();
    const add = await request(app, `${PANEL}/items`, {
      method: 'POST',
      body: { name: 'Tea' },
    });
    expect(add.status).toBe(200);

    const response = await request(app, '/api/panel');
    expect(response.status).toBe(200);
    const panel = await body<{
      blocks: { grocery: { needs: number } };
    }>(response);
    expect(panel.blocks.grocery).toEqual({
      needs: 1,
    });
    expect(Object.keys(panel.blocks.grocery).sort()).toEqual(['needs']);
    expect(JSON.stringify(panel.blocks.grocery)).not.toContain('Sam');
    expect(JSON.stringify(panel.blocks.grocery)).not.toContain('Nora');
    expect(JSON.stringify(panel.blocks.grocery)).not.toContain('ordered_by');
    expect(JSON.stringify(panel.blocks.grocery)).not.toContain('added_by');
  });

  test('client helpers use the exact anonymous paths and add body', async () => {
    const originalFetch = globalThis.fetch;
    const calls: { path: string; init: RequestInit | undefined }[] = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({ path: String(input), init });
      return Response.json(
        calls.length === 1
          ? { needs: 0, items: [] }
          : { id: 'gri_client', name: 'Coffee Filters', qty_note: '2 boxes' },
      );
    }) as typeof fetch;
    try {
      expect(await api.panelGroceryState()).toEqual({ needs: 0, items: [] });
      expect(await api.panelAddGroceryItem('Coffee Filters', '2 boxes')).toEqual({
        id: 'gri_client',
        name: 'Coffee Filters',
        qty_note: '2 boxes',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      path: '/api/panel/m/grocery/state',
      init: {
        credentials: 'same-origin',
        headers: {},
      },
    });
    expect(calls[1]!.path).toBe('/api/panel/m/grocery/items');
    expect(calls[1]!.init?.method).toBe('POST');
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({
      name: 'Coffee Filters',
      qty_note: '2 boxes',
    });
  });

  test('the panel section renders count, needs, notes, honest empty state, and one Enter-submit input', () => {
    const block: GroceryPanelBlock = {
      needs: 2,
    };
    const state: GroceryPanelState = {
      needs: 2,
      items: [
        { id: 'gri_tea', name: 'Tea', qty_note: null },
        { id: 'gri_milk', name: 'Milk', qty_note: '2 gallons' },
      ],
    };
    const html = renderToStaticMarkup(createElement(GroceryPanelSection, {
      block,
      state,
      draft: '',
      busy: false,
      problem: '',
      inputRef: { current: null },
      onDraftChange: () => undefined,
      onSubmit: () => undefined,
    }));
    expect(html.length).toBeGreaterThan(0);
    expect(html).toContain('Groceries · 2 needed');
    expect(html).toContain('Tea');
    expect(html).toContain('Milk');
    expect(html).toContain('2 gallons');
    expect(html).toContain('<form');
    expect(html.match(/<input/g)).toHaveLength(1);
    expect(html).not.toContain('<button');
    expect(html).not.toContain('grocery-check');
    expect(html).not.toContain('data-grocery-done');
    expect(html).toContain('press Enter');

    const empty = renderToStaticMarkup(createElement(GroceryPanelSection, {
      block: { needs: 0 },
      state: { needs: 0, items: [] },
      draft: '',
      busy: false,
      problem: '',
      inputRef: { current: null },
      onDraftChange: () => undefined,
      onSubmit: () => undefined,
    }));
    expect(empty).toContain('Nothing is needed right now.');
  });

  test('an initial grocery load failure replaces the pending copy with one truthful error', () => {
    const problem = 'The grocery list lost the house.';
    const html = renderToStaticMarkup(createElement(GroceryPanelSection, {
      block: { needs: 0 },
      state: null,
      draft: '',
      busy: false,
      problem,
      inputRef: { current: null },
      onDraftChange: () => undefined,
      onSubmit: () => undefined,
    }));

    expect(html).toContain(problem);
    expect(html).not.toContain('Looking at the grocery list…');
  });

  test('a successful add clears, refocuses, and replaces the list from authoritative state', async () => {
    const events: string[] = [];
    const authoritative: GroceryPanelState = {
      needs: 1,
      items: [{ id: 'gri_fresh', name: 'Fresh Basil', qty_note: null }],
    };
    const applied: GroceryPanelState[] = [];

    expect(await runPanelGroceryAdd('  Fresh   Basil  ', {
      add: async (name) => {
        events.push(`add:${name}`);
      },
      refresh: async () => {
        events.push('refresh');
        return authoritative;
      },
      clear: () => events.push('clear'),
      focus: () => events.push('focus'),
      apply: (next) => {
        events.push('apply');
        applied.push(next);
      },
      reportRefreshFailure: () => events.push('report-refresh-failure'),
    })).toBe(true);

    expect(events).toEqual([
      'add:Fresh Basil',
      'clear',
      'focus',
      'refresh',
      'apply',
    ]);
    expect(applied).toEqual([authoritative]);

    // The 1920x1080 wall (run ISA burrow-wall-command-center) reads the list
    // behind THE DAY. The kitchen kiosk, whose address carries ?voice=1, has
    // no keyboard and shows it read-only; every other screen that opens
    // /panel keeps the old add box, wired through this same function to the
    // same login-free add route (code review, 2026-11-21).
    const wallDay = readFileSync(
      join(ROOT, 'client/src/wall/views/WallDay.tsx'),
      'utf8',
    );
    expect(wallDay).toContain('api.panelGroceryState');
    expect(wallDay).toContain('patFeedWanted(window.location.search)');
    // The kiosk, and any screen before a read has counted the list, draws the
    // list without its add box; every other screen draws GroceryPanelSection.
    expect(wallDay).toContain('kiosk || !counted ? <WallGroceries state={groceries.state} key="grocery" needs={blocks.grocery?.needs ?? null} problem={groceries.problem} />');
    expect(wallDay).toContain('const counted = groceries.state !== null || blocks.grocery !== undefined;');
    expect(wallDay).toContain('runPanelGroceryAdd(name, {');
    expect(wallDay).toContain('add: api.panelAddGroceryItem,');
    // The list's one read serves both the minute's poll and the add's refresh.
    expect(wallDay).toContain('read: api.panelGroceryState,');
    expect(wallDay).toMatch(/refresh: \(\) => \{[^}]*deps\.read\(\)/);
    // The add box lives only in GroceryPanelSection; WallDay draws no field of its own.
    expect(wallDay).not.toMatch(/<input\b|<form\b|<textarea\b/);
  });

  test('THE DAY: a minute\'s read that began before an add can never replace what the add\'s own refresh showed', async () => {
    // Reviewer's order (2026-11-22): a periodic read is in flight with the old
    // list, an item is added and the add's refresh lands, then the old read lands.
    const before = { needs: 1, items: [{ id: 'g1', name: 'Eggs', qty_note: null }] } as unknown as GroceryPanelState;
    const after = { needs: 2, items: [{ id: 'g1', name: 'Eggs', qty_note: null }, { id: 'g2', name: 'Lemons', qty_note: null }] } as unknown as GroceryPanelState;
    const reads: ((state: GroceryPanelState) => void)[] = [];
    const shown: GroceryPanelState[] = [];
    const list = createWallGroceryList({
      read: () => new Promise<GroceryPanelState>((resolve) => { reads.push(resolve); }),
      add: async () => undefined,
      show: (state) => { shown.push(state); },
      problem: () => undefined,
      clear: () => undefined,
      focus: () => undefined,
    });
    const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
    const poll = list.poll(); // the minute's read goes out
    await flush();
    const add = list.add('Lemons'); // the add answers, and its refresh goes out
    await flush();
    expect(reads).toHaveLength(2);
    reads[1]!(after); // the add's refresh lands first
    await add;
    reads[0]!(before); // the old read lands last
    await poll;
    expect(shown.at(-1)).toBe(after);
    expect(shown).not.toContain(before);
    // A read that begins after the add shows what it finds.
    const next = list.poll();
    await flush();
    reads[2]!(before);
    await next;
    expect(shown.at(-1)).toBe(before);
  });

  test('THE DAY: an add\'s refresh that fails after a newer poll showed the list writes no error over it', async () => {
    // Reviewer's order (follow-up read): the add succeeds, its own refresh
    // stalls, the minute's poll loads the updated list, then the refresh fails.
    const after = { needs: 2, items: [{ id: 'g1', name: 'Eggs', qty_note: null }, { id: 'g2', name: 'Lemons', qty_note: null }] } as unknown as GroceryPanelState;
    const reads: { resolve: (state: GroceryPanelState) => void; reject: (error: Error) => void }[] = [];
    const shown: GroceryPanelState[] = [];
    let problem = '';
    const list = createWallGroceryList({
      read: () => new Promise<GroceryPanelState>((resolve, reject) => { reads.push({ resolve, reject }); }),
      add: async () => undefined,
      show: (state) => { shown.push(state); },
      problem: (update) => { problem = update(problem); },
      clear: () => undefined,
      focus: () => undefined,
    });
    const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };
    const add = list.add('Lemons');
    await flush();
    expect(reads).toHaveLength(1); // the add's refresh is out, and stalls
    const poll = list.poll();
    await flush();
    reads[1]!.resolve(after); // the minute's poll lands with the updated list
    await poll;
    expect(shown.at(-1)).toBe(after);
    expect(problem).toBe('');
    reads[0]!.reject(new Error('stalled')); // the older refresh fails at last
    await add;
    expect(problem).toBe('');
    // A refresh that fails with nothing newer on screen still says so.
    const second = list.add('Basil');
    await flush();
    reads[2]!.reject(new Error('offline'));
    await second;
    expect(problem).toBe('The item was added, but refreshing the grocery list failed.');
  });

  test('THE DAY: the kiosk shows the list with no field; another screen gets the old add box', () => {
    const block = { needs: 1 };
    const state: GroceryPanelState = { needs: 1, items: [{ id: 'g1', name: 'Fresh Basil', qty_note: null }] } as unknown as GroceryPanelState;
    const kiosk = renderToStaticMarkup(createElement(WallGroceries, { state, needs: block.needs, problem: '' }));
    expect(kiosk).toContain('Fresh Basil');
    expect(kiosk).not.toMatch(/<input|<form|<textarea/);
    const other = renderToStaticMarkup(createElement(GroceryPanelSection, {
      block, state, draft: 'Lem', busy: false, problem: '', inputRef: { current: null },
      onDraftChange: () => undefined, onSubmit: () => undefined, className: 'wall-groceries',
    }));
    expect(other).toContain('class="panel-groceries wall-groceries"');
    expect(other).toContain('Fresh Basil');
    expect(other).toMatch(/<form class="row"[^>]*><input[^>]*name="grocery-item"[^>]*value="Lem"/);
  });

  test('an add that succeeds before refresh fails stays cleared and names only the refresh failure', async () => {
    const events: string[] = [];
    const problems: string[] = [];

    expect(await runPanelGroceryAdd('  Lemons  ', {
      add: async (name) => {
        events.push(`add:${name}`);
      },
      refresh: async () => {
        events.push('refresh');
        throw new Error('network detail that must not imply the add failed');
      },
      clear: () => events.push('clear'),
      focus: () => events.push('focus'),
      apply: () => events.push('apply'),
      reportRefreshFailure: (message: string) => problems.push(message),
    })).toBe(true);

    expect(events).toEqual(['add:Lemons', 'clear', 'focus', 'refresh']);
    expect(problems).toEqual([
      'The item was added, but refreshing the grocery list failed.',
    ]);

    const html = renderToStaticMarkup(createElement(GroceryPanelSection, {
      block: { needs: 0 },
      state: null,
      draft: '',
      busy: false,
      problem: problems[0]!,
      inputRef: { current: null },
      onDraftChange: () => undefined,
      onSubmit: () => undefined,
    }));
    expect(html).toContain('The item was added');
    expect(html).toContain('refreshing the grocery list failed');
    expect(html).not.toContain('Looking at the grocery list…');

    const panelSource = readFileSync(
      join(ROOT, 'client/src/screens/Panel.tsx'),
      'utf8',
    );
    expect(panelSource).not.toContain('this screen only\n * reads');
    expect(panelSource).not.toContain('one anonymous write');
    // The wall's one anonymous grocery write is THE DAY's add box on a screen
    // that is not the kiosk: WallDay is the only wall file that calls the
    // add route, and the shell, the home board and the other doors never do.
    const wallSource = (file: string) => readFileSync(join(ROOT, 'client/src/wall', file), 'utf8');
    const others = ['WallPage.tsx', 'views/WallFamily.tsx', 'views/WallHouse.tsx', 'home/HomeBoard.tsx'].map(wallSource);
    expect(others.every((text) => text.length > 0)).toBe(true);
    expect(others.some((text) => text.includes('panelAddGroceryItem'))).toBe(false);
    expect(wallSource('views/WallDay.tsx').match(/panelAddGroceryItem/g)?.length).toBe(1);
  });
});
