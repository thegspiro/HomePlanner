// Each adult's own Vikunja on the Connections tab: tasks/vikunja/connection.ts and client.ts through the admin routes,
// the cards of server/connections.ts, and tasks/vikunja.json.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleAdmin } from '../server/admin.ts';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, type Actor } from '../server/auth.ts';
import { resetConnectionsCache, type Connection } from '../server/connections.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { cleanVikunjaUrl, connectVikunja, openConnection, vikunjaRow, vikunjaRows } from '../server/modules/tasks/vikunja/connection.ts';
import { contentDifferences } from '../server/restore-drill.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { seedContent, seedUsers, userId } from '../server/seed.ts';
import { fakeVikunja } from './fixtures/vikunja.ts';

const ALEX = userId('Alex');
const SAM = userId('Sam');
const NORA = userId('Nora');
const MASTER = Buffer.alloc(32, 7).toString('base64');
const ALEX_TOKEN = `tk_${'a'.repeat(40)}`;
const SAM_TOKEN = `tk_${'b'.repeat(40)}`;

const NAMES = ['BURROW_SECRET_KEY', 'BURROW_DEMO_MODE', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY', 'BURROW_HASS_URL', 'BURROW_HASS_TOKEN'];
const saved = new Map(NAMES.map((name) => [name, process.env[name]]));
let tmp: string;
let fake: ReturnType<typeof fakeVikunja>;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'vikunja-connection-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, { BURROW_SECRET_KEY: MASTER, BURROW_DEMO_MODE: 'off' });
  fake = fakeVikunja({
    accounts: [{ id: 1, username: 'alex', token: ALEX_TOKEN }, { id: 2, username: 'sam', token: SAM_TOKEN }],
    projects: [
      { id: 3, title: 'Home', members: { alex: 2, sam: 1 } }, { id: 4, title: 'Work', members: { alex: 2 } },
      { id: 5, title: 'Recipes', members: { alex: 0 } }, { id: 6, title: 'Old', members: { alex: 2 }, archived: true },
      { id: 7, title: 'Gift ideas', members: { sam: 2 } },
    ],
  });
});
afterEach(() => {
  fake.stop();
  for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  resetConnectionsCache();
});

function freshApp() {
  const app = createApp(join(tmp, `${rid('vk')}.sqlite`));
  seedUsers(app.db);
  return app;
}
type App = ReturnType<typeof createApp>;
function cookieFor(app: App, id: string): string {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00Z');
  return `${COOKIE}=${raw}`;
}
async function call(app: App, who: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local', cookie: who };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.fetch(new Request(`http://burrow.local/api/admin/connections${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), '127.0.0.1');
  const text = await res.text();
  return { status: res.status, text, json: (text ? JSON.parse(text) : null) as any };
}
const audits = (app: App) =>
  app.db.query<{ action: string; target: string; meta: string }, []>("SELECT action, target, meta FROM audit_log WHERE action LIKE 'tasks.vikunja.%' ORDER BY id").all()
    .map((a) => [a.action, a.target, JSON.parse(a.meta)]);
const cards = async (app: App, who: string) =>
  ((await call(app, who, 'GET', '?fresh=1')).json.connections as Connection[]).filter((c) => c.id === 'vikunja');
const everything = (app: App) => ['audit_log', 'tasks_vikunja', 'tasks_vikunja_projects'].map((t) => JSON.stringify(app.db.query(`SELECT * FROM ${t}`).all())).join('');

describe('connecting', () => {
  test('two adults each connect their own, choose projects and remove; the token never comes back', async () => {
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    expect((await cards(app, alex)).map((c) => [c.vikunja!.name, c.state])).toEqual([['Alex', 'off'], ['Sam', 'off']]);

    // Test answers and saves nothing.
    const tested = await call(app, alex, 'POST', `/vikunja/${ALEX}/test`, { url: `${fake.url}/api/v1/`, token: ALEX_TOKEN });
    expect(tested.json).toEqual({ ok: true, account: 'alex', projects: 3 });
    expect(vikunjaRows(app.db)).toEqual([]);
    expect(audits(app)).toEqual([]);

    const answers = [tested.text];
    const put = async (path: string, body: unknown) => { const got = await call(app, alex, 'PUT', path, body); answers.push(got.text); return got; };
    expect((await put(`/vikunja/${ALEX}`, { url: `${fake.url}/`, token: ALEX_TOKEN })).json).toEqual({ ok: true, account: 'alex', projects: 3 });
    const half = await cards(app, alex);
    expect(half.map((c) => c.state)).toEqual(['waiting', 'off']);
    // The other adult's form starts from this address.
    expect(half[1]!.vikunja!.suggested).toEqual({ url: fake.url, from: 'Alex' });
    await put(`/vikunja/${SAM}`, { url: fake.url, token: SAM_TOKEN });

    // Archived projects and saved filters are left out, every page is read, and a shared project says with whom.
    const offers = await call(app, alex, 'GET', `/vikunja/${ALEX}/projects`);
    expect(offers.json).toEqual({ ok: true, new_project: null, projects: [
      { id: 3, title: 'Home', writable: true, on: false, shared_with: ['Sam'] },
      { id: 4, title: 'Work', writable: true, on: false, shared_with: [] },
      { id: 5, title: 'Recipes', writable: false, on: false, shared_with: [] },
    ] });
    expect((await put(`/vikunja/${ALEX}/projects`, { projects: [3, 5], new_project: 3 })).json).toEqual({ ok: true, count: 2 });

    const [mine] = await cards(app, alex);
    expect(mine!.state).toBe('live');
    expect(mine!.facts).toEqual([{ label: 'Address', value: fake.url }, { label: 'Account', value: 'alex' }, { label: 'Shows', value: 'Home, Recipes' }, { label: 'New tasks go to', value: 'Home' },
      { label: 'Last sync', value: 'Not since the server started' }, { label: 'Waiting', value: 'Nothing' }]);
    expect(await openConnection(app.db, ALEX)).toMatchObject({ user_id: ALEX, account_id: 1, base: fake.url, token: ALEX_TOKEN });

    answers.push((await call(app, alex, 'GET', '')).text, offers.text);
    expect((await call(app, alex, 'DELETE', `/vikunja/${SAM}`)).json).toEqual({ ok: true });
    const { host } = new URL(fake.url);
    expect(audits(app)).toEqual([
      ['tasks.vikunja.connect', ALEX, { host, token: 'replaced' }], ['tasks.vikunja.connect', SAM, { host, token: 'replaced' }],
      ['tasks.vikunja.projects', ALEX, { projects: 2, new_tasks: true }], ['tasks.vikunja.remove', SAM, { host }],
    ]);
    expect(app.db.query("SELECT id FROM connection_secrets").all()).toEqual([{ id: `vikunja:${ALEX}` }]);
    for (const token of [ALEX_TOKEN, SAM_TOKEN]) {
      expect(answers.join('')).not.toContain(token);
      expect(everything(app)).not.toContain(token);
    }
    // Only reads and checks of row 0, which never exists: nothing in Vikunja was made or changed.
    expect(fake.state.seen.filter((s) => s.method !== 'GET' && !s.path.includes('/0'))).toEqual([]);
    expect(fake.state.seen.some((s) => s.path.includes('tk_'))).toBe(false);
  });

  test('a refused token, a missing permission, another person\'s account and a wrong server are each said, and nothing is saved', async () => {
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    const save = async (id: string, url: string, token: string) => (await call(app, alex, 'PUT', `/vikunja/${id}`, { url, token })).json;
    expect((await save(ALEX, fake.url, `tk_${'z'.repeat(40)}`)).problem).toContain('refused the token');
    fake.accounts[0]!.lacks = ['DELETE /tasks', 'POST /tasks/0/assignees'];
    expect((await save(ALEX, fake.url, ALEX_TOKEN)).problem).toBe('The token works, but it needs more permissions. Make a new one that also has: Tasks: delete; Tasks assignees: create.');
    delete fake.accounts[0]!.lacks;
    expect((await save(ALEX, `${fake.url}/elsewhere`, ALEX_TOKEN)).problem).toContain('not as Vikunja 2.4');
    expect((await save(ALEX, 'http://127.0.0.1:1', ALEX_TOKEN)).problem).toContain('could not be reached');
    fake.state.down = 500;
    expect((await save(ALEX, fake.url, ALEX_TOKEN)).problem).toBe('Vikunja answered 500.');
    fake.state.down = null;
    expect(vikunjaRows(app.db)).toEqual([]);
    expect((await save(ALEX, fake.url, ALEX_TOKEN)).ok).toBe(true);
    expect((await save(SAM, fake.url, ALEX_TOKEN)).problem).toContain('the Vikunja account Alex already uses here');
    expect(vikunjaRows(app.db).map((r) => r.user_id)).toEqual([ALEX]);
    expect(audits(app)).toHaveLength(1);
  });

  test('the saved token is never sent to an address it was not entered for', async () => {
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    const other = fakeVikunja({ accounts: [{ id: 9, username: 'other', token: ALEX_TOKEN }], projects: [] });
    try {
      await call(app, alex, 'PUT', `/vikunja/${ALEX}`, { url: fake.url, token: ALEX_TOKEN });
      for (const [method, path] of [['POST', `/vikunja/${ALEX}/test`], ['PUT', `/vikunja/${ALEX}`]] as const) {
        const got = await call(app, alex, method, path, { url: other.url });
        expect([got.status, got.text.includes('Enter the token again')]).toEqual([400, true]);
      }
      expect(other.state.seen).toEqual([]);
      // At its own address it is used without being typed again.
      expect((await call(app, alex, 'POST', `/vikunja/${ALEX}/test`, { url: fake.url })).json.ok).toBe(true);
    } finally {
      other.stop();
    }
  });

  test('another address of the same Vikunja is the same server: ticks stay, and one account is still one person\'s', async () => {
    const app = freshApp();
    const byName = fake.url.replace('127.0.0.1', 'localhost');
    await connectVikunja(app.db, ALEX, { url: fake.url, token: ALEX_TOKEN }, ALEX);
    await call(app, cookieFor(app, ALEX), 'PUT', `/vikunja/${ALEX}/projects`, { projects: [3], new_project: 3 });
    const { server } = vikunjaRow(app.db, ALEX)!;
    await connectVikunja(app.db, SAM, { url: byName, token: SAM_TOKEN }, ALEX);
    expect(vikunjaRow(app.db, SAM)).toMatchObject({ url: byName, server });
    expect(await connectVikunja(app.db, SAM, { url: byName, token: ALEX_TOKEN }, ALEX)).toMatchObject({ ok: false });
    await connectVikunja(app.db, ALEX, { url: byName, token: ALEX_TOKEN }, ALEX);
    expect(vikunjaRow(app.db, ALEX)).toMatchObject({ url: byName, server, new_project: 3, projects: [{ id: 3 }] });
    // The same project ids on another Vikunja are other projects.
    const other = fakeVikunja({ accounts: [{ id: 1, username: 'alex', token: ALEX_TOKEN }], projects: [{ id: 3, title: 'Home', members: { alex: 2 }, created: '2025-05-05T00:00:00Z' }] });
    try {
      await connectVikunja(app.db, ALEX, { url: other.url, token: ALEX_TOKEN }, ALEX);
      expect(vikunjaRow(app.db, ALEX)!.server).not.toBe(server);
      expect(vikunjaRow(app.db, ALEX)!.projects).toEqual([]);
    } finally {
      other.stop();
    }
  });

  test('the same account keeps its ticks on a new token; another account starts over', async () => {
    const app = freshApp();
    await connectVikunja(app.db, ALEX, { url: fake.url, token: ALEX_TOKEN }, ALEX);
    const alex = cookieFor(app, ALEX);
    await call(app, alex, 'PUT', `/vikunja/${ALEX}/projects`, { projects: [4], new_project: 4 });
    fake.accounts.push({ id: 1, username: 'alex', token: `tk_${'c'.repeat(40)}` });
    await connectVikunja(app.db, ALEX, { url: fake.url, token: `tk_${'c'.repeat(40)}` }, ALEX);
    expect(vikunjaRow(app.db, ALEX)).toMatchObject({ new_project: 4, projects: [{ id: 4, title: 'Work' }] });
    await connectVikunja(app.db, ALEX, { url: fake.url, token: SAM_TOKEN }, ALEX);
    expect(vikunjaRow(app.db, ALEX)).toMatchObject({ account: 'sam', new_project: null, projects: [] });
  });

  test('a connection removed while Vikunja was answering is not brought back', async () => {
    const app = freshApp();
    await connectVikunja(app.db, ALEX, { url: fake.url, token: ALEX_TOKEN }, ALEX);
    const saving = connectVikunja(app.db, ALEX, { url: fake.url, token: ALEX_TOKEN }, ALEX);
    app.db.exec('DELETE FROM tasks_vikunja; DELETE FROM connection_secrets;');
    await expect(saving).rejects.toThrow('changed while it was being saved');
    expect(vikunjaRows(app.db)).toEqual([]);
    expect(app.db.query('SELECT id FROM connection_secrets').all()).toEqual([]);
  });
});

describe('what is refused', () => {
  test('bad addresses, tokens, choices and bodies', async () => {
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    const status = async (method: string, path: string, body?: unknown) => (await call(app, alex, method, path, body)).status;
    for (const url of ['ftp://x', 'http://user:pw@vikunja.lan', 'vikunja.lan', 'http://vikunja.lan/?a=1', 7]) {
      expect(await status('PUT', `/vikunja/${ALEX}`, { url, token: ALEX_TOKEN })).toBe(400);
    }
    for (const token of ['', 'nope', 'tk_short', `tk_${'a'.repeat(20)}\n${'a'.repeat(20)}`, null]) {
      const got = await call(app, alex, 'PUT', `/vikunja/${ALEX}`, { url: fake.url, token });
      expect([got.status, got.text.includes('Enter the API token from Vikunja. It starts with tk_.')]).toEqual([400, true]);
    }
    expect(await status('PUT', `/vikunja/${ALEX}`, { url: fake.url })).toBe(400);
    expect(await status('PUT', `/vikunja/${ALEX}`, { url: fake.url, token: ALEX_TOKEN, more: 1 })).toBe(400);
    expect(await status('GET', `/vikunja/${ALEX}/projects`)).toBe(404);
    expect(await status('DELETE', `/vikunja/${ALEX}`)).toBe(404);
    await call(app, alex, 'PUT', `/vikunja/${ALEX}`, { url: fake.url, token: ALEX_TOKEN });
    for (const body of [
      { projects: [], new_project: null }, { projects: [3, 3], new_project: 3 }, { projects: ['3'], new_project: 3 }, { projects: [3], new_project: 4 },
      { projects: [5], new_project: 5 }, { projects: [3], new_project: null }, { projects: [-2], new_project: null }, { projects: [3] },
    ]) expect([body, await status('PUT', `/vikunja/${ALEX}/projects`, body)]).toEqual([body, 400]);
    // A project this account cannot see is not saved, whoever else can see it.
    expect((await call(app, alex, 'PUT', `/vikunja/${ALEX}/projects`, { projects: [3, 7], new_project: 3 })).json.ok).toBe(false);
    // Read-only projects alone: nowhere for new tasks.
    expect((await call(app, alex, 'PUT', `/vikunja/${ALEX}/projects`, { projects: [5], new_project: null })).json).toEqual({ ok: true, count: 1 });
  });

  test('without BURROW_SECRET_KEY nothing is saved and Vikunja is not asked', async () => {
    delete process.env.BURROW_SECRET_KEY;
    const app = freshApp();
    const got = await call(app, cookieFor(app, ALEX), 'PUT', `/vikunja/${ALEX}`, { url: fake.url, token: ALEX_TOKEN });
    expect([got.status, got.text.includes('BURROW_SECRET_KEY')]).toEqual([400, true]);
    expect(fake.state.seen).toEqual([]);
  });

  test('a child, a guest and an agent key are refused, and only an adult can have a connection', async () => {
    const app = freshApp();
    const guest = createUser(app.db, { name: 'Nana', username: 'nana.guest', role: 'guest', auth_kind: 'password', glyph: '🕯' });
    const routes: [string, string, unknown?][] = [
      ['POST', `/vikunja/${ALEX}/test`, { url: fake.url, token: ALEX_TOKEN }], ['PUT', `/vikunja/${ALEX}`, { url: fake.url, token: ALEX_TOKEN }],
      ['GET', `/vikunja/${ALEX}/projects`], ['PUT', `/vikunja/${ALEX}/projects`, { projects: [3], new_project: 3 }], ['DELETE', `/vikunja/${ALEX}`],
    ];
    for (const who of [cookieFor(app, NORA), cookieFor(app, guest.id)]) {
      for (const [method, path, body] of routes) expect((await call(app, who, method, path, body)).status).toBe(403);
    }
    const agent: Actor = { kind: 'agent', id: 'key_1', name: 'Helper', scopes: ['admin'] };
    for (const [method, path, body] of routes) {
      const url = new URL(`http://burrow.local/api/admin/connections${path}`);
      expect(await handleAdmin(app.db, agent, new Request(url, { method }), url, async () => body as never).then(() => null, (e: { status?: number }) => e.status)).toBe(403);
    }
    const alex = cookieFor(app, ALEX);
    for (const id of [NORA, guest.id, 'nobody']) expect((await call(app, alex, 'PUT', `/vikunja/${id}`, { url: fake.url, token: ALEX_TOKEN })).status).toBe(404);
    expect(fake.state.seen).toEqual([]);
  });

  test('the address loses the /api path Vikunja shows', () => {
    for (const url of ['https://v.example/api/v1', 'https://v.example/api/v2/', 'https://v.example/api', 'https://v.example/']) expect(cleanVikunjaUrl(url)).toBe('https://v.example');
    expect(cleanVikunjaUrl('https://home.example/vikunja/api/v1')).toBe('https://home.example/vikunja');
  });
});

describe('the card and the export', () => {
  test('a refused token, an outage and a changed secret key each show on that person\'s card only', async () => {
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    await connectVikunja(app.db, ALEX, { url: fake.url, token: ALEX_TOKEN }, ALEX);
    await connectVikunja(app.db, SAM, { url: fake.url, token: SAM_TOKEN }, ALEX);
    fake.accounts[1]!.token = 'tk_gone';
    const states = async () => (await cards(app, alex)).map((c) => [c.state, c.vikunja!.trouble, c.vikunja!.needs_token]);
    expect(await states()).toEqual([['waiting', undefined, false], ['problem', 'refused', true]]);
    fake.state.down = 502;
    expect((await states())[0]).toEqual(['problem', 'other', false]);
    process.env.BURROW_SECRET_KEY = Buffer.alloc(32, 9).toString('base64');
    expect(await states()).toEqual([['problem', 'refused', true], ['problem', 'refused', true]]);
  });

  test('the export carries the connection without its token, and a restore asks for the token again', async () => {
    const app = freshApp();
    // The drill's comparison insists on reading decks and notes too.
    seedContent(app.db);
    await connectVikunja(app.db, ALEX, { url: fake.url, token: ALEX_TOKEN }, SAM);
    await call(app, cookieFor(app, SAM), 'PUT', `/vikunja/${ALEX}/projects`, { projects: [3, 4], new_project: 4 });
    const files = exportTasks(app.db);
    const file = files.find((f) => f.path === 'tasks/vikunja.json')!;
    expect(JSON.stringify(files)).not.toContain('tk_');
    expect(JSON.parse(file.content!)).toMatchObject({ connections: [{ person: 'Alex', set_by: 'Sam', account: 'alex', new_project: 4, projects: [{ id: 3, title: 'Home' }, { id: 4, title: 'Work' }] }] });

    const back = freshApp();
    const byName = (name: unknown) => back.db.query<{ id: string }, [string]>('SELECT id FROM users WHERE name = ?').get(String(name))?.id;
    const people = { byName, hasId: () => false } as never;
    restoreTasks(back.db, files, people, new TextNormalization());
    expect(vikunjaRow(back.db, ALEX)).toEqual({ ...vikunjaRow(app.db, ALEX)!, problem: 'no_token' });
    expect(contentDifferences(app.db, back.db).filter((d) => d.includes('vikunja'))).toEqual([]);
    back.db.query('UPDATE tasks_vikunja SET new_project = 3').run();
    expect(contentDifferences(app.db, back.db).filter((d) => d.includes('tasks_vikunja'))).not.toEqual([]);

    // A malformed file refuses the whole restore, and an export from before Vikunja still restores.
    for (const change of [{ url: 'nope' }, { person: 'Nobody' }, { new_project: 99 }, { account_id: 0 }, { projects: [{ id: 3 }] }, { token: 'x' }]) {
      const bad = files.map((f) => (f === file ? { ...f, content: JSON.stringify({ connections: [{ ...JSON.parse(file.content!).connections[0], ...change }], links: [] }) } : f));
      expect(() => restoreTasks(back.db, bad, people, new TextNormalization())).toThrow('tasks/vikunja.json');
    }
    restoreTasks(back.db, files.filter((f) => f !== file), people, new TextNormalization());
    expect(vikunjaRows(back.db)).toEqual([]);
  });
});
