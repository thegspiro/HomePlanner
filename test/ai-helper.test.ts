// The AI helper: server/ai-helper.ts and server/ai-check.ts through the Keeper's routes, who writes the study
// questions (server/ai.ts), its card (server/connections.ts), and ai-helper.json. Ollama and LM Studio are stood in for
// by a real HTTP server; Anthropic by the `setAiFetch` seam.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleAdmin } from '../server/admin.ts';
import { requestQuestions, requestStructured, resetAiFetch, setAiFetch, WRITER_DEADLINE_MS } from '../server/ai.ts';
import { helperChoice, TEST_MS, testHelper } from '../server/ai-check.ts';
import { aiHelper, aiHelperExport, cleanHelperUrl, restoreAiHelper, writerFor } from '../server/ai-helper.ts';
import { createApp } from '../server/app.ts';
import { COOKIE, getUser, type Actor } from '../server/auth.ts';
import { resetConnectionsCache, type Connection } from '../server/connections.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { requestTimeoutSeconds } from '../server/lib/request-timeout.ts';
import { allMigrations } from '../server/modules/index.ts';
import { contentDifferences } from '../server/restore-drill.ts';
import { seedContent, seedUsers, userId } from '../server/seed.ts';

const ALEX = userId('Alex');
const NORA = userId('Nora');
const MASTER = Buffer.alloc(32, 7).toString('base64');
const KEY = 'sk-ant-test-key-that-is-never-shown';
const GOOD = JSON.stringify({ questions: [{ prompt: 'How many days?', answer: 'Seven.' }] });

const NAMES = ['BURROW_SECRET_KEY', 'BURROW_DEMO_MODE', 'BURROW_ANTHROPIC_KEY', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY', 'BURROW_HASS_URL', 'BURROW_HASS_TOKEN'];
const saved = new Map(NAMES.map((name) => [name, process.env[name]]));
let tmp: string;

/** What the stand-in for Ollama or LM Studio does next. */
let home: { models: unknown; status: number; content: unknown; finish: string; delay: number; redirect: string | null; chats: any[]; headers: Headers[] };
let server: ReturnType<typeof Bun.serve>;
/** Requests that went to Anthropic. */
let anthropic: { url: string; key: string | null }[];
let claude: { look: number; text: string };

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ai-helper-'));
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { pathname } = new URL(req.url);
      home.headers.push(req.headers);
      if (home.redirect) return Response.redirect(home.redirect, 307);
      if (home.status !== 200) return Response.json({ error: 'secret words from the server' }, { status: home.status });
      if (pathname === '/v1/models') return Response.json(home.models);
      if (pathname !== '/v1/chat/completions') return new Response('no', { status: 404 });
      home.chats.push(await req.json());
      if (home.delay) await Bun.sleep(home.delay);
      return Response.json({ choices: [{ finish_reason: home.finish, message: { role: 'assistant', content: home.content } }] });
    },
  });
});
afterAll(() => { server.stop(true); rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, { BURROW_SECRET_KEY: MASTER, BURROW_DEMO_MODE: 'off' });
  home = { models: { object: 'list', data: [{ id: 'qwen3:14b' }, { id: 'llama3.1:8b' }] }, status: 200, content: GOOD, finish: 'stop', delay: 0, redirect: null, chats: [], headers: [] };
  anthropic = [];
  claude = { look: 200, text: GOOD };
  setAiFetch(async (input, init) => {
    const url = String(input);
    if (!url.startsWith('https://api.anthropic.com/')) return fetch(input, init);
    anthropic.push({ url, key: new Headers(init?.headers).get('x-api-key') });
    if (url.includes('/v1/models/')) return Response.json({ id: 'claude' }, { status: claude.look });
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: claude.text }] });
  });
});
afterEach(() => {
  resetAiFetch();
  resetConnectionsCache();
  for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
});

const base = () => `http://127.0.0.1:${server.port}`;
const local = (over: Record<string, unknown> = {}) => ({ provider: 'ollama', url: base(), model: 'llama3.1:8b', ...over });

function freshApp() {
  const app = createApp(join(tmp, `${rid('ai')}.sqlite`));
  seedUsers(app.db);
  return app;
}
type App = ReturnType<typeof createApp>;
function cookieFor(app: App, id: string): string {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00Z');
  return `${COOKIE}=${raw}`;
}
async function call(app: App, method: string, path: string, body?: unknown, who = cookieFor(app, ALEX)) {
  const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local', cookie: who };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.fetch(new Request(`http://burrow.local/api/admin/connections${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), '127.0.0.1');
  const text = await res.text();
  return { status: res.status, text, json: (text ? JSON.parse(text) : null) as any };
}
const cardOf = async (app: App) => ((await call(app, 'GET', '?fresh=1')).json.connections as Connection[]).find((c) => c.id === 'ai')!;
const audits = (app: App, like = 'ai.helper.%') =>
  app.db.query<{ action: string; meta: string }, [string]>('SELECT action, meta FROM audit_log WHERE action LIKE ? ORDER BY id').all(like).map((a) => [a.action, JSON.parse(a.meta)]);
const actor = (app: App): Actor => ({ kind: 'user', user: getUser(app.db, ALEX)!, scopes: ['*'] });

describe('an AI at home', () => {
  test('models, test, save, switch on, write, remove', async () => {
    const app = freshApp();
    expect(await cardOf(app)).toMatchObject({ state: 'off', facts: [], ai: { source: null, uses: null } });
    expect((await call(app, 'POST', '/ai/models', { provider: 'ollama', url: `${base()}/v1/` })).json).toEqual({ ok: true, models: ['llama3.1:8b', 'qwen3:14b'] });
    expect((await call(app, 'POST', '/ai/test', local())).json).toEqual({ ok: true });
    expect(aiHelper(app.db)).toBeNull();
    // The schema goes with the ask, and no key of any kind does.
    expect(home.chats[0]).toMatchObject({ model: 'llama3.1:8b', stream: false, response_format: { type: 'json_schema', json_schema: { strict: true, schema: { type: 'object' } } } });
    expect(home.headers.every((h) => h.get('authorization') === null && h.get('x-api-key') === null)).toBe(true);

    expect((await call(app, 'PUT', '/ai', local())).json).toEqual({ ok: true });
    const card = await cardOf(app);
    expect(card).toMatchObject({ state: 'live', address: base(), vars: [], ai: { source: 'page', provider: 'ollama', model: 'llama3.1:8b', uses: { questions: false, summary: false }, needs_key: false } });
    expect(card.facts).toEqual([{ label: 'AI', value: 'Ollama' }, { label: 'Address', value: base() }, { label: 'Model', value: 'llama3.1:8b' }, { label: 'Last answer', value: 'None yet' }]);

    // Off until turned on.
    expect(await requestQuestions(app.db, actor(app), { prompt: 'p' })).toEqual({ kind: 'unavailable', reason: 'off' });
    expect(home.chats).toHaveLength(1);
    expect((await call(app, 'PATCH', '/ai', { questions: true })).json).toEqual({ ok: true });
    expect(await requestQuestions(app.db, actor(app), { prompt: 'p' })).toEqual({ kind: 'ok', questions: [{ prompt: 'How many days?', answer: 'Seven.' }] });
    expect(audits(app, 'ai.questions.ok')).toEqual([['ai.questions.ok', { model: 'ollama:llama3.1:8b', prompt: 'p', raw: false }]]);
    expect((await cardOf(app)).facts.at(-1)!.value).toStartWith('Today ');
    expect((await requestStructured(app.db, actor(app), { prompt: 's', schema: { type: 'object' }, action: 'x.y' })).kind).toBe('ok');

    // Another model on the same machine keeps what was switched on.
    await call(app, 'PUT', '/ai', local({ model: 'qwen3:14b' }));
    expect(aiHelper(app.db)).toMatchObject({ model: 'qwen3:14b', uses: { questions: true, summary: false } });
    expect((await call(app, 'DELETE', '/ai')).json).toEqual({ ok: true });
    expect(aiHelper(app.db)).toBeNull();
    expect((await call(app, 'DELETE', '/ai')).status).toBe(404);
    expect((await call(app, 'PATCH', '/ai', { questions: true })).status).toBe(404);
    expect(audits(app).map(([action]) => action)).toEqual(['ai.helper.test', 'ai.helper.set', 'ai.helper.uses', 'ai.helper.set', 'ai.helper.remove']);
    expect(audits(app)[1]![1]).toEqual({ provider: 'ollama', host: `127.0.0.1:${server.port}`, model: 'llama3.1:8b' });
    expect(anthropic).toEqual([]);
  });

  test('it never falls back to Claude, even with a key in .env', async () => {
    process.env.BURROW_ANTHROPIC_KEY = KEY;
    const app = freshApp();
    await call(app, 'PUT', '/ai', local());
    await call(app, 'PATCH', '/ai', { questions: true });
    home.status = 500;
    expect(await requestQuestions(app.db, actor(app), { prompt: 'p' })).toEqual({ kind: 'failed', reason: 'provider' });
    await call(app, 'PATCH', '/ai', { questions: false });
    expect((await requestQuestions(app.db, actor(app), { prompt: 'p' })).kind).toBe('unavailable');
    expect((await requestStructured(app.db, actor(app), { prompt: 'p', schema: {}, action: 'x.y' })).kind).toBe('unavailable');
    expect(anthropic).toEqual([]);
    expect(audits(app, 'ai.questions.fail')[0]![1].reason).toBe('provider returned HTTP 500');
  });

  test('an answer in the wrong form, cut off or too slow fails Test and says so', async () => {
    const db = openDb(':memory:', allMigrations());
    const choice = helperChoice(local());
    for (const content of ['Sure! Seven days.', '{"questions":[]}', '{"questions":[{"prompt":"a"}]}', 'null', 7, null]) {
      home.content = content;
      expect(await testHelper(db, choice)).toMatchObject({ ok: false, problem: expect.stringContaining('not in the form') });
    }
    home.content = GOOD;
    home.finish = 'length';
    expect((await testHelper(db, choice)).ok).toBe(false);
    home.finish = 'stop';
    home.delay = 400;
    expect(await testHelper(db, choice, 50)).toMatchObject({ ok: false, problem: expect.stringContaining('did not answer in') });
    home.delay = 0;
    home.content = `<think>\nseven {maybe}\n</think>\n\n${GOOD}`;
    expect(await testHelper(db, choice)).toEqual({ ok: true });
  });

  test('a server that is off, asks for a key, is something else, has no models or lost the model', async () => {
    const app = freshApp();
    const problem = async (sent: unknown, step = '/ai/models') => (await call(app, 'POST', step, sent)).json.problem as string;
    expect(await problem({ provider: 'lm-studio', url: 'http://127.0.0.1:9' })).toContain('LM Studio could not be reached');
    home.status = 401;
    expect(await problem({ provider: 'lm-studio', url: base() })).toContain('asks for a password or key');
    home.status = 404;
    expect(await problem({ provider: 'ollama', url: base() })).toContain('not as Ollama');
    home.status = 500;
    const failed = await problem({ provider: 'ollama', url: base() });
    expect(failed).toBe('Ollama answered 500.');
    home.status = 200;
    home.models = { hello: 1 };
    expect(await problem({ provider: 'ollama', url: base() })).toContain('not as Ollama');
    home.models = { object: 'list', data: null };
    expect(await problem({ provider: 'ollama', url: base() })).toContain('has no models yet');
    expect((await call(app, 'PUT', '/ai', local())).json.problem).toContain('no longer has llama3.1:8b');
    expect(aiHelper(app.db)).toBeNull();
    // Once saved, a server that goes away is a problem on the card, not an error.
    home.models = { data: [{ id: 'llama3.1:8b' }] };
    await call(app, 'PUT', '/ai', local());
    home.status = 503;
    expect(await cardOf(app)).toMatchObject({ state: 'problem', problem: 'Ollama answered 503.' });
  });

  test('a redirect is refused, so nothing asked follows one out of the house', async () => {
    const app = freshApp();
    await call(app, 'PUT', '/ai', local());
    await call(app, 'PATCH', '/ai', { questions: true });
    home.redirect = 'https://api.anthropic.com/v1/messages';
    expect((await requestQuestions(app.db, actor(app), { prompt: 'p' })).kind).toBe('failed');
    expect(anthropic).toEqual([]);
  });

  test('a save that lost the race leaves the other one standing', async () => {
    const app = freshApp();
    await call(app, 'PUT', '/ai', local());
    app.db.query("UPDATE ai_helper SET set_at = '2026-01-01T00:00:00.000Z'").run();
    let slipped = false;
    setAiFetch(async (input, init) => {
      if (!slipped) { slipped = true; app.db.query("UPDATE ai_helper SET model = 'other', set_at = '2026-01-02T00:00:00.000Z'").run(); }
      return fetch(input, init);
    });
    const lost = await call(app, 'PUT', '/ai', local({ model: 'qwen3:14b' }));
    expect(lost.status).toBe(400);
    expect(aiHelper(app.db)!.model).toBe('other');
  });
});

describe('Claude', () => {
  test('the key is checked, sealed, used and never shown; moving to it from home turns everything off', async () => {
    const app = freshApp();
    await call(app, 'PUT', '/ai', local());
    await call(app, 'PATCH', '/ai', { questions: true });
    const answers = [(await call(app, 'POST', '/ai/test', { provider: 'claude', key: KEY })), (await call(app, 'PUT', '/ai', { provider: 'claude', key: KEY }))];
    expect(answers.map((a) => a.json)).toEqual([{ ok: true }, { ok: true }]);
    expect(aiHelper(app.db)).toMatchObject({ provider: 'claude', url: null, model: null, uses: { questions: false, summary: false } });
    await call(app, 'PATCH', '/ai', { questions: true });
    expect((await requestQuestions(app.db, actor(app), { prompt: 'p' })).kind).toBe('ok');
    expect(anthropic.at(-1)).toEqual({ url: 'https://api.anthropic.com/v1/messages', key: KEY });
    // Saved again with no key: the sealed one is used, and what is on stays on.
    expect((await call(app, 'PUT', '/ai', { provider: 'claude' })).json).toEqual({ ok: true });
    expect(aiHelper(app.db)!.uses.questions).toBe(true);
    const overview = await call(app, 'GET', '?fresh=1');
    const rows = ['audit_log', 'ai_helper'].map((t) => JSON.stringify(app.db.query(`SELECT * FROM ${t}`).all())).join('');
    for (const text of [...answers.map((a) => a.text), overview.text, rows, aiHelperExport(app.db)!]) expect(text).not.toContain(KEY);
    // Remove forgets the key too.
    await call(app, 'DELETE', '/ai');
    expect(app.db.query("SELECT id FROM connection_secrets WHERE id = 'ai:claude'").all()).toEqual([]);
  });

  test('a refused key is not saved; one refused later asks for the key again', async () => {
    const app = freshApp();
    claude.look = 401;
    expect((await call(app, 'PUT', '/ai', { provider: 'claude', key: KEY })).json.problem).toContain('Anthropic refused the key');
    expect(aiHelper(app.db)).toBeNull();
    claude.look = 200;
    await call(app, 'PUT', '/ai', { provider: 'claude', key: KEY });
    claude.look = 401;
    expect(await cardOf(app)).toMatchObject({ state: 'problem', ai: { needs_key: true, key_saved: true } });
    // A changed master key: the saved one will not open.
    process.env.BURROW_SECRET_KEY = Buffer.alloc(32, 9).toString('base64');
    expect(await cardOf(app)).toMatchObject({ state: 'problem', problem: expect.stringContaining('BURROW_SECRET_KEY changed'), ai: { needs_key: true } });
    expect((await call(app, 'PUT', '/ai', { provider: 'claude' })).json.ok).toBe(false);
  });

  test('without BURROW_SECRET_KEY a key is refused, and an AI at home still saves', async () => {
    delete process.env.BURROW_SECRET_KEY;
    const app = freshApp();
    const refused = await call(app, 'PUT', '/ai', { provider: 'claude', key: KEY });
    expect(refused.status).toBe(400);
    expect(refused.text).not.toContain(KEY);
    expect((await call(app, 'PUT', '/ai', local())).json).toEqual({ ok: true });
  });

  test('a key in .env writes the study questions as before, until the card is set up', async () => {
    process.env.BURROW_ANTHROPIC_KEY = KEY;
    const app = freshApp();
    const card = await cardOf(app);
    expect(card).toMatchObject({ state: 'live', vars: [{ name: 'BURROW_ANTHROPIC_KEY', set: true }], ai: { source: 'env', provider: 'claude', uses: null } });
    expect(JSON.stringify(card)).not.toContain(KEY);
    expect((await requestQuestions(app.db, actor(app), { prompt: 'p' })).kind).toBe('ok');
    await call(app, 'PUT', '/ai', local());
    expect(await writerFor(app.db, 'questions')).toMatchObject({ kind: 'none', reason: 'off' });
    // The morning summary was never the .env key's to write.
    expect(await writerFor(freshApp().db, 'summary')).toMatchObject({ kind: 'none', reason: 'off' });
  });
});

describe('the rules', () => {
  test('only a parent, and only the shapes the form sends', async () => {
    const app = freshApp();
    expect((await call(app, 'PUT', '/ai', local(), cookieFor(app, NORA))).status).toBe(403);
    const agent: Actor = { kind: 'agent', id: 'key_1', name: 'Helper', scopes: ['admin'] };
    for (const [method, path] of [['POST', '/ai/models'], ['POST', '/ai/test'], ['PUT', '/ai'], ['PATCH', '/ai'], ['DELETE', '/ai']] as const) {
      const req = new Request(`http://burrow.local/api/admin/connections${path}`, { method });
      expect(await handleAdmin(app.db, agent, req, new URL(req.url), async () => local() as never).then(() => null, (e: { status?: number }) => e.status)).toBe(403);
    }
    for (const bad of [null, [], {}, { provider: 'gpt', url: base(), model: 'm' }, { provider: 'ollama', url: base() }, local({ key: KEY }), local({ url: 'ftp://x' }), local({ url: 'http://u:p@host' }),
      local({ model: '' }), local({ model: 'a\nb' }), local({ model: 7 }), { provider: 'claude', key: '' }, { provider: 'claude', key: 'has a space in the key' }, { provider: 'claude', url: base() }]) {
      expect((await call(app, 'PUT', '/ai', bad)).status).toBe(400);
    }
    await call(app, 'PUT', '/ai', local());
    for (const bad of [{}, { questions: 1 }, { other: true }, []]) expect((await call(app, 'PATCH', '/ai', bad)).status).toBe(400);
  });

  test('addresses lose the /v1 or /api their guides show', () => {
    for (const typed of ['http://h:1', 'http://h:1/', 'http://h:1/v1', 'http://h:1/api/']) expect(cleanHelperUrl(typed)).toBe('http://h:1');
    expect(cleanHelperUrl('https://h/ollama/v1')).toBe('https://h/ollama');
  });

  test('the routes that wait on it may stay quiet for longer than it may take', () => {
    for (const path of ['/api/m/scriptorium/generate-set', '/api/m/scriptorium/study/decks/psalms/verses', '/api/m/scriptorium/study/verses/v1/meaning']) {
      expect(requestTimeoutSeconds('POST', path)! * 1000).toBeGreaterThan(WRITER_DEADLINE_MS);
      expect(requestTimeoutSeconds('POST', path)!).toBeLessThanOrEqual(255);
    }
    expect(requestTimeoutSeconds('POST', '/api/admin/connections/ai/test')! * 1000).toBeGreaterThan(TEST_MS + 8_000);
    expect(requestTimeoutSeconds('GET', '/api/m/scriptorium/generate-set')).toBeNull();
  });

  test('ai-helper.json carries the setup without the key, and comes back the same', async () => {
    const app = freshApp();
    seedContent(app.db);
    expect(collectExport(app.db).some((f) => f.path === 'ai-helper.json')).toBe(false);
    const back = () => { const db = openDb(':memory:', allMigrations()); seedUsers(db); seedContent(db); return db; };
    for (const sent of [local(), { provider: 'claude', key: KEY }]) {
      await call(app, 'PUT', '/ai', sent);
      await call(app, 'PATCH', '/ai', { questions: true });
      const file = collectExport(app.db).find((f) => f.path === 'ai-helper.json')!;
      expect(file.content).not.toContain(KEY);
      const db = back();
      expect(contentDifferences(app.db, db).some((d) => JSON.stringify(d).includes('ai_helper'))).toBe(true);
      restoreAiHelper(db, file.content as string);
      expect(aiHelper(db)).toEqual(aiHelper(app.db));
      expect(contentDifferences(app.db, db).some((d) => JSON.stringify(d).includes('ai_helper'))).toBe(false);
    }
    const good = JSON.parse(aiHelperExport(app.db)!);
    // A backup from before the morning summary says nothing of it: off.
    const older = back();
    restoreAiHelper(older, JSON.stringify({ ...good, uses: { questions: true } }));
    expect(aiHelper(older)!.uses).toEqual({ questions: true, summary: false });
    for (const bad of ['{', '[]', 'null', JSON.stringify({ ...good, key: 'x' }), JSON.stringify({ ...good, provider: 'ollama' }), JSON.stringify({ ...good, uses: { questions: 1 } }), JSON.stringify({ ...good, set_at: 'soon' })]) {
      expect(() => restoreAiHelper(back(), bad)).toThrow(/ai-helper\.json/);
    }
  });
});
