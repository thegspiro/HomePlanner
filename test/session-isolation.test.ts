import { afterEach, expect, spyOn, test } from 'bun:test';
import { createApp } from '../server/app.ts';
import { COOKIE, SECURE_COOKIE, mintToken, setSecret } from '../server/auth.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { MODULES } from '../server/modules/index.ts';

const apps: ReturnType<typeof createApp>[] = [];
afterEach(() => { for (const app of apps.splice(0)) app.db.close(); });
function setup() {
  const app = createApp(':memory:'); apps.push(app); seedUsers(app.db);
  const raw = rid('session-isolation');
  app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
    .run(sha256(raw), userId('Alex'), new Date().toISOString(), '2099-01-01T00:00:00Z');
  const request = (path = '/api/session', cookie = `${COOKIE}=${raw}`, init: RequestInit = {}) => new Request(`https://burrow.burrow.local${path}`, {
    ...init, headers: { host: 'burrow.burrow.local', cookie, ...Object.fromEntries(new Headers(init.headers)) },
  });
  const call = (cookie: string, init: RequestInit = {}) => app.fetch(request('/api/session', cookie, init), '127.0.0.1', true);
  return { app, raw, request, call };
}

test('duplicate session cookies in either order refuse both cookie names with exactly one redacted log per request', async () => {
  const s = setup(), log = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const name of [COOKIE, SECURE_COOKIE]) for (const values of [[s.raw, 'tossed'], ['tossed', s.raw], [s.raw, s.raw]]) {
      const before = log.mock.calls.length;
      const cookie = values.map(value => `${name}=${value}`).join('; ');
      const response = name === SECURE_COOKIE ? await s.call(cookie) : await s.app.fetch(new Request('http://burrow.burrow.local/api/session', { headers: { cookie } }));
      expect(await response.json()).toEqual({ user: null });
      expect(response.headers.has('set-cookie')).toBe(false);
      expect(log.mock.calls.slice(before)).toEqual([['Duplicate Burrow session cookie refused.']]);
    }
  } finally { log.mockRestore(); }
});

test('HTTPS login issues __Host session, tossed legacy cookies cannot sign out the parent, and logout clears both names', async () => {
  const s = setup(); await setSecret(s.app.db, userId('Alex'), 'door-password-123');
  const login = await s.call(`${COOKIE}=tossed`, { method: 'POST', headers: { origin: 'https://burrow.burrow.local', 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alex', secret: 'door-password-123' }) });
  expect(login.status).toBe(200);
  const header = login.headers.getSetCookie().find(value => value.startsWith(`${SECURE_COOKIE}=`))!;
  expect(header).toStartWith(`${SECURE_COOKIE}=`);
  for (const attr of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=31536000']) expect(header).toContain(attr);
  expect(header).not.toContain('Domain=');
  const cookie = header.split(';')[0]!;
  for (const tossed of [`${COOKIE}=tossed; ${cookie}`, `${cookie}; ${COOKIE}=tossed; ${COOKIE}=another`]) {
    const response = await s.call(tossed); expect(await response.json()).toMatchObject({ user: { id: userId('Alex') } });
    expect(response.headers.getSetCookie()).toHaveLength(3);
    expect(response.headers.getSetCookie().every(value => value.startsWith(`${COOKIE}=;`) && value.includes('Max-Age=0') && value.includes('; Secure'))).toBe(true);
  }
  const logout = await s.call(`${COOKIE}=tossed; ${cookie}`, { method: 'DELETE' });
  expect(logout.status).toBe(200);
  const cleared = logout.headers.getSetCookie(); expect(cleared).toHaveLength(4);
  expect(cleared.some(value => value.startsWith(`${COOKIE}=;`) && value.includes('Max-Age=0'))).toBe(true);
  expect(cleared.some(value => value.startsWith(`${SECURE_COOKIE}=;`) && value.includes('Secure') && value.includes('Path=/') && value.includes('Max-Age=0'))).toBe(true);
  expect(await (await s.call(cookie)).json()).toEqual({ user: null });
});

test('HTTPS logout stays signed out after a sibling tosses a live child legacy cookie', async () => {
  const s = setup(), child = rid('child-session');
  s.app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
    .run(sha256(child), userId('Maya'), new Date().toISOString(), '2099-01-01T00:00:00Z');
  const parent = `${SECURE_COOKIE}=${s.raw}`, tossed = `${COOKIE}=${child}`;
  expect(await (await s.call(parent)).json()).toMatchObject({ user: { id: userId('Alex') } });
  expect(await (await s.call(`${parent}; ${tossed}`)).json()).toMatchObject({ user: { id: userId('Alex') } });
  expect((await s.call(`${parent}; ${tossed}`, { method: 'DELETE' })).status).toBe(200);
  // A sibling-set Domain cookie can survive a host-only logout clear.
  const navigation = await s.call(tossed);
  expect(await navigation.json()).toEqual({ user: null });
  expect(navigation.headers.getSetCookie().every(value => value.includes('Max-Age=0'))).toBe(true);
});

test('HTTPS legacy cookies alone never authenticate or upgrade, including invalid sessions and protected-cookie fallback attempts', async () => {
  const s = setup(); const expiry = new Date(Date.now() + 3600_000).toISOString();
  s.app.db.query('UPDATE sessions SET expires_at=? WHERE id=?').run(expiry, sha256(s.raw));
  const log = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const cookie of [`${COOKIE}=${s.raw}`, `${COOKIE}=`, `${COOKIE}=forged`, `${COOKIE}=${s.raw}; ${COOKIE}=tossed`, `${SECURE_COOKIE}=; ${COOKIE}=${s.raw}`, `${SECURE_COOKIE}=forged; ${COOKIE}=${s.raw}`, `${SECURE_COOKIE}=${s.raw}; ${SECURE_COOKIE}=tossed; ${COOKIE}=${s.raw}`]) {
      const refused = await s.call(cookie); expect(await refused.json()).toEqual({ user: null });
      const clears = refused.headers.getSetCookie(); expect(clears).toHaveLength(3);
      expect(clears.every(value => value.startsWith(`${COOKIE}=;`) && value.includes('Max-Age=0') && value.includes('; Secure'))).toBe(true);
      expect(clears.filter(value => !value.includes('Domain='))).toHaveLength(1);
      expect(clears.some(value => value.endsWith('Domain=burrow.local'))).toBe(true);
      expect(clears.some(value => value.endsWith('Domain=.burrow.local'))).toBe(true);
    }
  } finally { log.mockRestore(); }
  expect(s.app.db.query('SELECT expires_at FROM sessions WHERE id=?').get(sha256(s.raw))).toEqual({ expires_at: expiry });
  for (const cookie of [`${SECURE_COOKIE}=`, `${SECURE_COOKIE}=forged`]) {
    const refused = await s.call(cookie); expect(await refused.json()).toEqual({ user: null }); expect(refused.headers.has('set-cookie')).toBe(false);
  }
  for (const update of ["expires_at='2000-01-01'", "expires_at='2099-01-01'"]) {
    s.app.db.query(`UPDATE sessions SET ${update} WHERE id=?`).run(sha256(s.raw));
    if (update.startsWith("expires_at='2099")) s.app.db.query("UPDATE users SET disabled_at='2026-01-01' WHERE id=?").run(userId('Alex'));
    for (const name of [COOKIE, SECURE_COOKIE]) {
      const refused = await s.call(`${name}=${s.raw}`); expect(await refused.json()).toEqual({ user: null });
      expect(refused.headers.getSetCookie()).toHaveLength(name === COOKIE ? 3 : 0);
    }
  }
});

test('every HTTPS response seeing legacy cookies clears host and domain variants securely, including login and refusals', async () => {
  const s = setup(); await setSecret(s.app.db, userId('Alex'), 'door-password-123');
  const cookie = `${SECURE_COOKIE}=${s.raw}; ${COOKIE}=tossed`;
  const cases: Array<[string, RequestInit, number]> = [
    ['/api/session', {}, 200],
    ['/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alex', secret: 'door-password-123' }) }, 200],
    ['/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }, 400],
    ['/api/me/activity', { headers: { cookie: `${COOKIE}=tossed` } }, 401],
    ['/api/session', { headers: { 'sec-fetch-site': 'cross-site' } }, 403],
    ['/api/no-such-route', {}, 404],
    ['/api/session', { method: 'DELETE' }, 200],
  ];
  for (const [path, init, status] of cases) {
    const response = await s.app.fetch(s.request(path, cookie, init), '127.0.0.1', true);
    expect(response.status).toBe(status);
    const clears = response.headers.getSetCookie().filter(value => value.includes('Max-Age=0'));
    expect(clears.filter(value => value.startsWith(`${COOKIE}=;`))).toHaveLength(3);
    expect(clears.every(value => value.includes('; Secure'))).toBe(true);
  }
  const previous = process.env.BURROW_ALLOWED_HOSTS;
  try {
    process.env.BURROW_ALLOWED_HOSTS = 'other.fixture.test';
    const refused = await s.call(`${COOKIE}=tossed`);
    expect(refused.status).toBe(421);
    expect(refused.headers.getSetCookie()).toHaveLength(3);
    expect(refused.headers.getSetCookie().every(value => value.includes('; Secure') && value.includes('Max-Age=0'))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.BURROW_ALLOWED_HOSTS; else process.env.BURROW_ALLOWED_HOSTS = previous;
  }
});

test('LAN login, session and logout retain burrow_sid; protected sibling cookie is ignored', async () => {
  const s = setup(); await setSecret(s.app.db, userId('Alex'), 'door-password-123');
  const request = (init: RequestInit) => new Request('http://198.51.100.64:7780/api/session', init);
  const login = await s.app.fetch(request({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'alex', secret: 'door-password-123' }) }));
  const header = login.headers.get('set-cookie')!; expect(header).toStartWith(`${COOKIE}=`); expect(header).not.toContain('Secure');
  const cookie = header.split(';')[0]!;
  expect(await (await s.app.fetch(request({ headers: { cookie: `${SECURE_COOKIE}=tossed; ${cookie}` } }))).json()).toMatchObject({ user: { id: userId('Alex') } });
  expect((await s.app.fetch(request({ method: 'DELETE', headers: { cookie } }))).headers.getSetCookie()).toHaveLength(2);
  expect(await (await s.app.fetch(request({ headers: { cookie } }))).json()).toEqual({ user: null });
});

test('all API methods reject same-site and cross-site metadata before auth or handlers, while absent and same-origin metadata are unchanged', async () => {
  const s = setup(), mod = MODULES.find(m => m.id === 'scriptorium')!, route = mod.routes.find(r => r.method === 'GET' && r.path === '/decks')!;
  const handler = spyOn(route, 'handler');
  const token = mintToken(s.app.db, 'isolation agent', ['core:read', 'scriptorium:read', 'scriptorium:keeper'], userId('Alex'));
  try {
    for (const site of ['same-site', 'cross-site']) {
      for (const path of ['/api/session', '/api/panel', '/api/admin/people', '/api/no-such-route', '/api/m/scriptorium/decks']) {
        for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
          const response = await s.app.fetch(s.request(path, `${SECURE_COOKIE}=${s.raw}`, { method, headers: { 'sec-fetch-site': site, authorization: `Bearer ${token.token}` } }), '127.0.0.1', true);
          expect(response.status).toBe(403);
        }
      }
    }
    expect(handler).not.toHaveBeenCalled();
    expect(s.app.db.query('SELECT last_used_at FROM agent_tokens WHERE id=?').get(token.id)).toEqual({ last_used_at: null });
    expect(s.app.db.query('SELECT COUNT(*) AS n FROM login_attempts').get()).toEqual({ n: 0 });
    for (const site of [undefined, 'same-origin', 'none']) {
      const headers: Record<string, string> = site ? { 'sec-fetch-site': site } : {};
      expect((await s.app.fetch(s.request('/api/m/scriptorium/decks', `${SECURE_COOKIE}=${s.raw}`, { headers }), '127.0.0.1', true)).status).toBe(200);
    }
    expect(handler).toHaveBeenCalledTimes(3);
  } finally { handler.mockRestore(); }
});

test('C54: credentialed card fetch from the real Anki hostname with a real session is 403 and runs no handler', async () => {
  const s = setup(), mod = MODULES.find(m => m.id === 'scriptorium')!, route = mod.routes.find(r => r.method === 'GET' && r.path === '/decks')!;
  const handler = spyOn(route, 'handler');
  try {
    const response = await s.app.fetch(s.request('/api/m/scriptorium/decks', `${SECURE_COOKIE}=${s.raw}`, {
      credentials: 'include', headers: { origin: 'https://anki.burrow.local', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
    }), '127.0.0.1', true);
    expect(response.status).toBe(403); expect(handler).not.toHaveBeenCalled();
    for (const name of [COOKIE, SECURE_COOKIE]) expect((await s.app.fetch(s.request('/api/m/scriptorium/decks', `${name}=${s.raw}`, {
      credentials: 'include', headers: { origin: 'https://anki.burrow.local', 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
    }), '127.0.0.1', true)).status).toBe(403);
  } finally { handler.mockRestore(); }
});
