// A stand-in Vikunja speaking the parts of its API v2 the planner uses, with answers shaped like the real 2.9 server's:
// lists as { items, total, page, per_page, total_pages }, 401 for a token that is wrong or lacks a permission, 404 with
// a code for a row that is not there, and saved filters listed among the projects under ids below zero.
export type FakeProject = { created?: string; id: number; title: string; members: Record<string, 0 | 1 | 2>; archived?: boolean };
export type FakeAccount = { id: number; username: string; token: string; /** `METHOD /path` starts it may not use. */ lacks?: string[] };

export type FakeTask = {
  id: number; project_id: number; title: string; done: boolean; done_at: string; due_date: string; updated: string; repeat_after: number; repeat_mode: number;
  assignees: { id: number }[]; description: string; created_by: { id: number }; trashed?: boolean;
};
const NEVER = '0001-01-01T00:00:00Z';
const seconds = (at = Date.now()) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z');

export function fakeVikunja(init: { accounts: FakeAccount[]; projects: FakeProject[] }) {
  const tasks: FakeTask[] = [];
  /** Adds a task as Vikunja would hold it, last changed an hour ago. */
  const add = (project_id: number, title: string, over: Partial<FakeTask> = {}): FakeTask => {
    const task: FakeTask = { id: tasks.length + 1, project_id, title, done: false, done_at: NEVER, due_date: NEVER, updated: seconds(Date.now() - 3_600_000), repeat_after: 0, repeat_mode: 0, assignees: [], description: 'kept', created_by: { id: 1 }, ...over };
    tasks.push(task);
    return task;
  };
  /** A person's own change in Vikunja: now, unless told otherwise. A repeating task finished opens again on its next date. */
  const change = (task: FakeTask, patch: Partial<FakeTask>, at = Date.now()): FakeTask => {
    Object.assign(task, patch, { updated: seconds(at) });
    if (patch.done === true) {
      task.done_at = new Date(at).toISOString();
      if (task.repeat_after || task.repeat_mode) {
        task.done = false;
        if (task.due_date !== NEVER) {
          let due = Date.parse(task.due_date);
          while (due <= at) due += (task.repeat_after || 30 * 86_400) * 1000;
          task.due_date = seconds(due === Date.parse(task.due_date) ? due + (task.repeat_after || 30 * 86_400) * 1000 : due);
        }
      }
    } else if (patch.done === false) task.done_at = NEVER;
    return task;
  };
  const state = { ...init, tasks, seen: [] as { method: string; path: string; token: string }[], down: null as number | null, /** Answers this many new tasks with nothing, after making them. */ loseAnswers: 0 };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': status < 400 ? 'application/json' : 'application/problem+json' } });
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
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
      const may = (project: number) => state.projects.find((p) => p.id === project)?.members[me.username];
      const list = /^\/projects\/(\d+)\/tasks$/.exec(path);
      if (list && req.method === 'GET') {
        const project = Number(list[1]);
        if (!state.projects.some((p) => p.id === project)) return json(404, { title: 'Not Found', status: 404, code: 3001 });
        if (may(project) === undefined) return json(403, { title: 'Forbidden', status: 403, code: 7003 });
        const open = tasks.filter((t) => t.project_id === project && !t.trashed && !(url.searchParams.get('filter') === 'done = false' && t.done));
        const page = Number(url.searchParams.get('page') ?? 1);
        const items = open.slice((page - 1) * 2, page * 2).map(({ trashed: _trashed, ...t }) => ({ ...t, assignees: t.assignees.length ? t.assignees : null }));
        return json(200, { items, total: open.length, page, per_page: 2, total_pages: Math.ceil(open.length / 2) });
      }
      if (list && req.method === 'POST' && list[1] !== '0') {
        const project = Number(list[1]);
        if (!state.projects.some((p) => p.id === project)) return json(404, { title: 'Not Found', status: 404, code: 3001 });
        if (!((may(project) ?? 0) >= 1)) return json(403, { title: 'Forbidden', status: 403, code: 7003 });
        const body = await req.json() as { title: string; due_date: string | null; assignees?: { id: number }[] };
        const made = add(project, body.title, { due_date: body.due_date ?? NEVER, assignees: body.assignees ?? [], created_by: { id: me.id }, description: '', updated: seconds() });
        if (state.loseAnswers > 0) { state.loseAnswers--; return new Response('gateway', { status: 502 }); }
        return json(201, made);
      }
      const one = /^\/tasks\/(\d+)$/.exec(path);
      const task = one ? tasks.find((t) => t.id === Number(one[1])) : undefined;
      if (task) {
        if (task.trashed) return json(404, { title: 'Not Found', status: 404, code: 4040 });
        const level = may(task.project_id);
        if (level === undefined || (req.method !== 'GET' && level < 1)) return json(403, { title: 'Forbidden', status: 403 });
        if (req.method === 'DELETE') { task.trashed = true; return new Response(null, { status: 204 }); }
        if (req.method === 'PATCH') {
          const patch = await req.json() as Record<string, unknown>;
          if ('due_date' in patch) patch.due_date = patch.due_date ?? NEVER;
          if (Object.entries(patch).every(([k, v]) => (task as Record<string, unknown>)[k] === v)) return new Response(null, { status: 304 });
          change(task, patch as Partial<FakeTask>);
        }
        const { trashed: _trashed, ...shown } = task;
        return json(200, shown);
      }
      if (path === '/projects/0/tasks') return json(403, { title: 'Forbidden', status: 403 });
      return json(404, { title: 'Not Found', status: 404, code: 4002 });
    },
  });
  return { state, add, change, accounts: state.accounts, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}
