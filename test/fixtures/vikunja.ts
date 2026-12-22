// A stand-in Vikunja speaking the parts of its API v2 the planner uses, with answers shaped like the real 2.9 server's:
// lists as { items, total, page, per_page, total_pages }, 401 for a token that is wrong or lacks a permission, 404 with
// a code for a row that is not there, and saved filters listed among the projects under ids below zero.
export type FakeProject = { created?: string; id: number; title: string; members: Record<string, 0 | 1 | 2>; archived?: boolean };
export type FakeAccount = { id: number; username: string; token: string; /** `METHOD /path` starts it may not use. */ lacks?: string[] };

export function fakeVikunja(init: { accounts: FakeAccount[]; projects: FakeProject[] }) {
  const state = { ...init, seen: [] as { method: string; path: string; token: string }[], down: null as number | null };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': status < 400 ? 'application/json' : 'application/problem+json' } });
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const url = new URL(req.url);
      const token = (req.headers.get('authorization') ?? '').replace(/^Bearer /, '');
      state.seen.push({ method: req.method, path: url.pathname + url.search, token });
      if (state.down !== null) return json(state.down, { title: 'Down' });
      if (!url.pathname.startsWith('/api/v2/')) return new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
      const path = url.pathname.slice('/api/v2'.length);
      const me = state.accounts.find((a) => a.token === token);
      if (!me || me.lacks?.some((one) => `${req.method} ${path}`.startsWith(one))) return json(401, { code: 11, message: 'invalid token provided' });
      if (path === '/user') return json(200, { id: me.id, username: me.username, name: '' });
      if (path === '/projects' && req.method === 'GET') {
        const page = Number(url.searchParams.get('page') ?? 1);
        // As the real server: a smaller page than the one asked for.
        const size = Math.min(Number(url.searchParams.get('per_page') ?? 50), 2);
        const all = [
          ...state.projects.filter((p) => me.username in p.members).map((p) => ({ id: p.id, title: p.title, is_archived: p.archived === true, max_permission: p.members[me.username], created: p.created ?? `2026-01-0${p.id}T00:00:00Z` })),
          { id: -2, title: 'My Open Tasks', is_archived: false, max_permission: 2 },
        ];
        return json(200, { items: all.slice((page - 1) * size, page * size), total: all.length, page, per_page: size, total_pages: Math.ceil(all.length / size) });
      }
      if (path === '/tasks') return json(200, { items: [], total: 0, page: 1, per_page: 50, total_pages: 0 });
      if (path === '/projects/0/tasks') return json(403, { title: 'Forbidden', status: 403 });
      return json(404, { title: 'Not Found', status: 404, code: 4002 });
    },
  });
  return { state, accounts: state.accounts, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}
