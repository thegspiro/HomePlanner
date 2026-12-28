// The grocery list on the receipt printer: its slip, the wall's and the phone's asks, one slip at a time,
// the list read as the printer takes it, and the rebuilt print queue (core migration 021).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { api, type GroceryState } from '../client/src/api.ts';
import { GroceryView } from '../client/src/screens/Grocery.tsx';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { receiptText, RECEIPT_COLUMNS } from '../server/printer/receipt.ts';
import { grocerySheet } from '../server/printer/sheet.ts';
import { enqueue, enqueueGroceries, pendingJobs } from '../server/printer/store.ts';
import { seedUsers, userId } from '../server/seed.ts';

const WALL = '/api/panel/print/groceries';
const PHONE = '/api/m/grocery/print';
const SAM = userId('sam');
// Under test no address is a wall address until it is named (server/lib/nets.ts): name loopback.
const nets = process.env.BURROW_WALL_NETS;
let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'print-groceries-')); process.env.BURROW_WALL_NETS = '127.0.0.1,::1'; });
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  if (nets === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = nets;
});

function freshApp() {
  const app = createApp(join(tmp, `${rid('app')}.sqlite`));
  seedUsers(app.db);
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), SAM, new Date().toISOString(), new Date(Date.now() + 60_000).toISOString(), 'test');
  const call = (path: string, init: { method?: string; body?: unknown; signed?: boolean; ip?: string } = {}) => {
    const headers: Record<string, string> = { host: 'burrow.local', origin: 'http://burrow.local' };
    if (init.signed) headers.cookie = `${COOKIE}=${raw}`;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    return app.fetch(new Request(`http://burrow.local${path}`, { method: init.method ?? 'POST', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }), init.ip ?? '127.0.0.1');
  };
  const add = (name: string, qty_note?: string) => call('/api/m/grocery/items', { signed: true, body: { name, qty_note } });
  const actions = () => app.db.query<{ action: string }, []>("SELECT action FROM audit_log WHERE action LIKE 'printer.%' OR action = 'grocery.print' ORDER BY rowid").all().map((r) => r.action);
  return { ...app, call, add, actions };
}
const words = async (response: Response) => new TextDecoder().decode(await response.arrayBuffer());

describe('the slip', () => {
  test('a box by each thing, its quantity after it, wrapped under itself', () => {
    const text = receiptText(grocerySheet('2026-12-28', [{ name: 'Whole milk', qty_note: '2 gallons' }, { name: 'Bread', qty_note: null }, { name: 'Laundry detergent', qty_note: 'the unscented one' }]));
    expect(text).toContain('GROCERY LIST');
    expect(text).toContain('3 items');
    expect(text).toContain('Monday, December 28, 2026');
    expect(text).toContain(' [ ] Whole milk - 2 gallons\n [ ] Bread\n [ ] Laundry detergent - the\n     unscented one\n');
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(RECEIPT_COLUMNS);
  });

  test('fractions print as they are read', () => {
    const text = receiptText(grocerySheet('2026-12-28', [{ name: 'Cream', qty_note: '½ cup' }, { name: 'Apples', qty_note: '1½ lbs' }, { name: 'Flour', qty_note: '2⅓ cups' }, { name: 'Rice', qty_note: '1¹⁄₂ cups' }]));
    expect(text).toContain('Cream - 1/2 cup');
    expect(text).toContain('Apples - 1 1/2 lbs');
    expect(text).toContain('Flour - 2 1/3 cups');
    expect(text).toContain('Rice - 1 1/2 cups');
  });

  test('one item is an item, and an empty list says so', () => {
    expect(receiptText(grocerySheet('2026-12-28', [{ name: 'Eggs', qty_note: null }]))).toContain('1 item\n');
    expect(receiptText(grocerySheet('2026-12-28', []))).toContain('Nothing left on the list.');
  });
});

describe('asking for it', () => {
  test('the wall asks; the slip holds the list as it stands when the printer takes it, and stays on the list', async () => {
    const { call, add, actions } = freshApp();
    await add('Milk', '2 gallons');
    const asked = await call(WALL);
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ reason: 'grocery', user_id: null, claimed_at: null });
    await add('Coffee beans');
    const claim = await call('/api/panel/print/claim');
    expect(claim.status).toBe(200);
    const text = await words(claim);
    expect(text).toContain('[ ] Milk - 2 gallons');
    expect(text).toContain('[ ] Coffee beans');
    expect((await call(`/api/panel/print/${claim.headers.get('x-print-job')}/done`)).status).toBe(200);
    expect((await call('/api/panel/print/claim')).status).toBe(204);
    expect(((await (await call('/api/m/grocery/state', { method: 'GET', signed: true })).json()) as GroceryState).items).toHaveLength(2);
    expect(actions()).toEqual(['printer.groceries', 'printer.claim', 'printer.done']);
  });

  test('a phone asks signed in; while one waits, a second ask from either is that same slip', async () => {
    const { db, call, add, actions } = freshApp();
    await add('Milk');
    const first = (await (await call(PHONE, { signed: true })).json()) as { id: string };
    expect(((await (await call(WALL)).json()) as { id: string }).id).toBe(first.id);
    expect(((await (await call(PHONE, { signed: true })).json()) as { id: string }).id).toBe(first.id);
    expect(pendingJobs(db)).toHaveLength(1);
    expect(actions()).toEqual(['grocery.print']);
  });

  test('nothing on the list is refused; all checked off before the printer took it says so on paper', async () => {
    const demo = process.env.BURROW_DEMO_MODE;
    process.env.BURROW_DEMO_MODE = 'off';
    try {
      const { db, call, add } = freshApp();
      expect((await call(WALL)).status).toBe(400);
      expect((await call(PHONE, { signed: true })).status).toBe(400);
      expect(pendingJobs(db)).toEqual([]);
      const { id } = (await (await add('Milk')).json()) as { id: string };
      await call(WALL);
      await call(`/api/m/grocery/items/${id}/done`, { signed: true });
      expect(await words(await call('/api/panel/print/claim'))).toContain('Nothing left on the list.');
    } finally {
      if (demo === undefined) delete process.env.BURROW_DEMO_MODE; else process.env.BURROW_DEMO_MODE = demo;
    }
  });

  test('the wall route answers the house network only, and the phone route only someone signed in', async () => {
    const { db, call, add } = freshApp();
    await add('Milk');
    expect((await call(WALL, { ip: '203.0.113.9' })).status).toBe(403);
    expect((await call(PHONE)).status).toBe(401);
    expect(pendingJobs(db)).toEqual([]);
  });

  test("the grocery list and a person's slip each print as themselves", async () => {
    const { db, call, add } = freshApp();
    await add('Milk');
    const at = new Date();
    enqueue(db, SAM, 'button', at.toISOString().slice(0, 10), new Date(at.getTime() - 1_000));
    enqueueGroceries(db, at.toISOString().slice(0, 10), at);
    expect(await words(await call('/api/panel/print/claim'))).toContain('For Sam');
    expect(await words(await call('/api/panel/print/claim'))).toContain('GROCERY LIST');
  });
});

describe('the print queue, rebuilt', () => {
  test('021 keeps every job and every note on its slip, and only a grocery job names nobody', () => {
    const path = join(tmp, `${rid('old')}.sqlite`);
    const db = openDb(path, allMigrations());
    seedUsers(db);
    // Back to the queue as 016 made it, with a note waiting on a slip of its own.
    const old = readFileSync(join(import.meta.dir, '../server/migrations/016_print_notes.sql'), 'utf8');
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(old.slice(old.indexOf('DROP TABLE IF EXISTS print_jobs_next'), old.indexOf('CREATE TABLE IF NOT EXISTS print_notes')));
    db.exec('PRAGMA foreign_keys = ON');
    db.query("DELETE FROM _migrations WHERE name = 'core/021_print_groceries.sql'").run();
    const at = new Date('2026-12-28T12:00:00.000Z');
    const job = enqueue(db, SAM, 'note', '2026-12-28', at)!;
    enqueue(db, SAM, 'daily', '2026-12-28', at);
    db.query("INSERT INTO print_notes (id, send_id, user_id, ink, sent_at, job_id) VALUES ('n1', 'send_0001', ?, '[]', ?, ?)").run(SAM, at.toISOString(), job.id);
    const before = pendingJobs(db);
    expect(() => enqueueGroceries(db, '2026-12-28', at)).toThrow();
    db.close();

    const next = openDb(path, allMigrations());
    expect(pendingJobs(next)).toEqual(before);
    expect(next.query<{ job_id: string }, []>("SELECT job_id FROM print_notes WHERE id = 'n1'").get()).toEqual({ job_id: job.id });
    expect(next.query('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(enqueue(next, SAM, 'daily', '2026-12-28', at)).toBeNull();
    expect(enqueueGroceries(next, '2026-12-28', at).made).toBe(true);
    const insert = (user: string | null, reason: string) => next.query('INSERT INTO print_jobs (id, user_id, reason, day, requested_at) VALUES (?, ?, ?, ?, ?)').run(rid('print'), user, reason, '2026-12-28', at.toISOString());
    expect(() => insert(null, 'button')).toThrow();
    expect(() => insert(SAM, 'grocery')).toThrow();
    next.query('DELETE FROM print_jobs WHERE id = ?').run(job.id);
    expect(next.query<{ job_id: string | null }, []>("SELECT job_id FROM print_notes WHERE id = 'n1'").get()).toEqual({ job_id: null });
    next.close();
  });
});

describe('the phone', () => {
  const state = (names: string[]): GroceryState => ({
    viewer: { user_id: SAM }, history_names: [],
    items: names.map((name) => ({ id: name, name, qty_note: null, added_by_name: 'Sam', requesters: [], created_at: '2026-12-28T12:00:00.000Z' })),
  });
  const view = (names: string[], printing = false) => renderToStaticMarkup(createElement(GroceryView, {
    state: state(names), pending: null, notice: null, onAddItem: () => {}, onDoneItem: () => {}, onPrint: () => {}, printing,
  }));

  test('Print the list stands over a list with something on it, and rests while it is sending', () => {
    expect(view(['Milk'])).toContain('Print the list');
    expect(view([])).not.toContain('grocery-print');
    expect(view(['Milk'], true)).toMatch(/<button class="grocery-quiet-button grocery-print"[^>]*disabled/);
  });

  test('it posts to the grocery module', async () => {
    const real = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push(`${init?.method} ${String(input)}`); return Response.json({}); }) as typeof fetch;
    try { await api.printGroceries(); } finally { globalThis.fetch = real; }
    expect(seen).toEqual([`POST ${PHONE}`]);
  });
});
