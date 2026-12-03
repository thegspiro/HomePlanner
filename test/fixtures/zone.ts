import { setSystemTime } from 'bun:test';
import { createApp } from '../../server/app.ts';
import { COOKIE, mintToken } from '../../server/auth.ts';
import { configureHomeAssistant, HomeAssistantClient } from '../../server/ha.ts';
import { sha256 } from '../../server/lib/ids.ts';
import { seedUsers, userId } from '../../server/seed.ts';
import { configureZoneMode, startZoneClock, stopZoneClock, zoneSettled } from '../../server/modules/tasks/zone.ts';

/** 07:10 on a Tuesday in Pine Ridge: a morning zones session. */
export const T0 = Date.parse('2026-11-03T13:10:00.000Z');
export const MIN = 60_000;
export const GIRLS = ['Maya', 'Leo', 'Nora', 'Eli'] as const;
export const HA_URL = 'http://zone-private-house.invalid';
export const HA_TOKEN = 'zone-private-token-canary';

type Reply = (path: string, body: unknown) => Response | Promise<Response>;
const live: { close(): void }[] = [];
const ENV = ['BURROW_ZONE_MODE_SCRIPT', 'BURROW_HASS_URL', 'BURROW_HASS_TOKEN'] as const;
let saved: Record<string, string | undefined> | undefined;

export function cleanupZone(): void {
  for (const h of live.splice(0)) h.close();
  configureHomeAssistant(null);
  setSystemTime();
  if (saved) for (const key of ENV) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  saved = undefined;
}

/**
 * One family house with an injected Zone Mode clock and a fake Home Assistant
 * that records every request it is sent. `advance` runs the armed timer exactly
 * as a live server would: each callback at its own due instant, in order.
 */
export function zoneHouse(opts: { script?: string | null; reply?: Reply; houseTimeoutMs?: number; clock?: boolean; path?: string } = {}) {
  saved ??= Object.fromEntries(ENV.map(key => [key, process.env[key]]));
  for (const key of ENV) delete process.env[key];
  if (opts.script !== null) process.env.BURROW_ZONE_MODE_SCRIPT = opts.script ?? 'script.zone_mode';
  setSystemTime(new Date(T0));
  let app = createApp(opts.path ?? ':memory:');
  seedUsers(app.db);
  let now = T0;
  const timers = new Set<{ fn: () => void; at: number }>();
  const inject = () => configureZoneMode(app.db, {
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.add(t); return t; },
    clearTimer: t => { timers.delete(t as { fn: () => void; at: number }); },
    houseTimeoutMs: opts.houseTimeoutMs ?? 200,
  });
  inject();
  const calls: { path: string; body: any }[] = [];
  const reply: Reply = opts.reply ?? (() => Response.json([]));
  const client = new HomeAssistantClient(HA_URL, HA_TOKEN, {
    now: () => now,
    WebSocket: class { constructor() { throw new Error('zone offline fixture socket'); } } as unknown as new (url: string | URL, protocols?: string | string[]) => WebSocket,
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname, body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ path, body });
      return reply(path, body);
    }) as typeof fetch,
  });
  configureHomeAssistant(client);
  if (opts.clock !== false) startZoneClock(app.db);
  live.push({ close: () => { stopZoneClock(app.db); try { app.db.close(); } catch { /* already closed */ } } });
  /** A Burrow restart: the process (and its timer) goes away; a new one opens the same file and starts its modules. */
  const down = () => { stopZoneClock(app.db); timers.clear(); app.db.close(); };
  const up = () => {
    if (!opts.path) throw new Error('a restart needs a file-backed house');
    app = createApp(opts.path); seedUsers(app.db); inject();
    startZoneClock(app.db);
    live.push({ close: () => { stopZoneClock(app.db); try { app.db.close(); } catch { /* already closed */ } } });
  };

  const cookies = new Map<string, string>();
  const cookie = (name: string) => {
    let c = cookies.get(name);
    if (!c) {
      const raw = crypto.randomUUID();
      app.db.query("INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES (?,?,?,'2099-01-01')").run(sha256(raw), userId(name), new Date(T0).toISOString());
      c = `${COOKIE}=${raw}`; cookies.set(name, c);
    }
    return c;
  };
  const send = (path: string, method: string, auth: Record<string, string>, body?: unknown, headers: Record<string, string> = {}) =>
    app.fetch(new Request(`http://burrow.local${path}`, {
      method, headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json', ...auth, ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }));
  const call = (name: string, path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
    send(path, method, { cookie: cookie(name) }, body, headers);
  const bearer = (token: string, path: string, method = 'GET', body?: unknown) => send(path, method, { authorization: `Bearer ${token}` }, body);
  const panel = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => send(`/api/panel/m/tasks${path}`, method, {}, body, headers);

  /** The morning zone task ids on a girl's list today. */
  const zones = async (name: string): Promise<string[]> => {
    const today = await (await call(name, '/api/m/tasks/today')).json() as { items: { id: string; name: string; part: string }[] };
    return [...new Set(today.items.filter(i => / zone$/i.test(i.name) && i.part === 'morning').map(i => i.id))];
  };
  const check = async (name: string, task_id: string, done = true) => {
    const res = await call(name, '/api/m/tasks/marks', 'POST', { task_id, part: 'morning', done });
    if (res.status !== 200) throw new Error(`mark ${res.status} ${await res.text()}`);
    await zoneSettled(app.db);
  };
  const finish = async (name: string) => { for (const id of await zones(name)) await check(name, id); };
  const sendBack = async (name: string, task_id: string) => {
    const res = await call('Sam', '/api/m/tasks/send-backs', 'POST', { task_id, user_id: userId(name), part: 'morning', note: 'Again please' });
    if (res.status !== 200) throw new Error(`send back ${res.status} ${await res.text()}`);
    await zoneSettled(app.db);
  };
  const control = async (action: string, who = 'Sam', body?: unknown) => {
    const res = await call(who, `/api/m/tasks/zone-mode/${action}`, 'POST', body);
    await zoneSettled(app.db);
    return res;
  };
  const view = async (who = 'Sam') => (await call(who, '/api/m/tasks/zone-mode')).json() as Promise<any>;
  const setNow = (to: number) => { now = to; setSystemTime(new Date(now)); };
  const advance = async (to: number) => {
    for (;;) {
      const next = [...timers].filter(t => t.at <= to).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers.delete(next);
      setNow(Math.max(now, next.at));
      next.fn();
      await zoneSettled(app.db);
    }
    setNow(to);
    await zoneSettled(app.db);
  };
  const cues = () => calls.filter(c => c.path === '/api/services/script/turn_on').map(c => c.body);
  const moments = (session?: string) => app.db.query<{ key: string; cue: string; result: string }, []>(
    `SELECT key,cue,result FROM tasks_zone_moments ${session ? `WHERE session_id='${session}'` : ''} ORDER BY due_at,key`).all();
  const token = (name: string, scopes: string[], person: string) => mintToken(app.db, name, scopes, userId(person)).token;
  const pending = () => [...timers].map(t => t.at).sort((a, b) => a - b);
  return { get app() { return app; }, down, up, call, bearer, panel, zones, check, finish, sendBack, control, view, advance, setNow, cues, calls, moments, token, pending, now: () => now };
}
