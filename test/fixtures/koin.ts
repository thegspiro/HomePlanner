// A house for the Burrow Koin tests (run ISA wall-kit F9): the
// tasks fixture's signed-in calls plus agent tokens, the wall's PIN sessions and
// a few reads of the ledger. Task names and reasons in these tests are made up.
import { setSystemTime } from 'bun:test';
import { mintToken } from '../../server/auth.ts';
import { userId } from '../../server/seed.ts';
import { balanceOf } from '../../server/modules/tasks/koin.ts';
import { house } from './tasks.ts';

export const DAY = '2026-10-24';

export function koinHouse() {
  const { app, call } = house();
  const db = app.db;
  const send = (path: string, method: string, headers: Record<string, string>, body?: unknown) =>
    app.fetch(new Request(`http://burrow.local${path}`, { method, headers: { host: 'burrow.local', 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const bearer = (token: string, path: string, method = 'GET', body?: unknown) => send(path, method, { authorization: `Bearer ${token}` }, body);
  const token = (name: string, scopes: string[], person: string) => mintToken(db, name, scopes, userId(person)).token;
  const panel = (path: string, method = 'GET', body?: unknown, session?: string) => send(`/api/panel/m/tasks${path}`, method, session ? { 'x-burrow-wall-session': session } : {}, body);
  const pins = new Map<string, string>();
  /** A wall session opened with `pinOf`'s PIN for `list`'s list (a parent's PIN opens any list as that parent). */
  const wall = async (list: string, pinOf = list): Promise<string> => {
    if (!pins.has(pinOf)) {
      const pin = String(1000 + pins.size * 1111 + 7).slice(0, 4);
      const set = await call('Sam', `/api/m/tasks/people/${userId(pinOf)}/pin`, 'POST', { pin });
      if (set.status !== 200) throw new Error(`pin ${set.status} ${await set.text()}`);
      pins.set(pinOf, pin);
    }
    const opened = await (await panel('/open', 'POST', { user_id: userId(list), pin: pins.get(pinOf) })).json() as { state: string; wall_session: string };
    if (opened.state !== 'open') throw new Error(`wall ${opened.state}`);
    return opened.wall_session;
  };
  /** Switch a girl on (or off) by hand SQL, for tests of the tick that come before the phone route. */
  const switchOn = (name: string, earns = true) => db.query('INSERT INTO tasks_koin_people(user_id,earns,set_by,set_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET earns=excluded.earns').run(userId(name), Number(earns), userId('Sam'), new Date().toISOString());
  const task = async (body: Record<string, unknown>) => {
    const res = await call('Sam', '/api/m/tasks/tasks', 'POST', body);
    if (res.status !== 200) throw new Error(`task ${res.status} ${await res.text()}`);
    return (await res.json() as { id: string }).id;
  };
  const tick = async (name: string, task_id: string, done = true, part = 'anytime') => {
    const res = await call(name, '/api/m/tasks/marks', 'POST', { task_id, part, done });
    if (res.status !== 200) throw new Error(`tick ${res.status} ${await res.text()}`);
  };
  const balance = (name: string) => balanceOf(db, userId(name));
  const rows = (name?: string) => db.query<{ kind: string; amount: number; round: number | null; part: string | null; via: string; day: string | null }, string[]>(
    `SELECT kind, amount, round, part, via, day FROM tasks_koin${name ? ' WHERE user_id = ?' : ''} ORDER BY seq`).all(...(name ? [userId(name)] : []));
  const at = (iso: string) => setSystemTime(new Date(iso));
  return { app, db, call, bearer, token, panel, wall, switchOn, task, tick, balance, rows, at };
}

/** A house whose ledger holds every kind of row: earns, a take-back, a give, a take, requests and both answers, and an agent's tick. */
export async function koinLedger() {
  const h = koinHouse();
  const must = async (res: Promise<Response>) => { const r = await res; if (r.status !== 200) throw new Error(`${r.status} ${await r.text()}`); };
  for (const name of ['Nora', 'Eli']) await must(h.call('Sam', `/api/m/tasks/koin/people/${userId(name)}`, 'PUT', { earns: true }));
  const id = await h.task({ name: 'Water the made-up fern', who: [userId('Nora'), userId('Eli')], worth: 6, parts: 5 });
  await h.tick('Nora', id, true, 'morning');
  await h.tick('Nora', id, false, 'morning');
  await h.tick('Nora', id, true, 'morning');
  await h.tick('Eli', id, true, 'evening');
  const hand = (name: string, amount: number, reason: string) => h.call('Sam', '/api/m/tasks/koin/hand', 'POST', { user_id: userId(name), amount, reason, request_key: crypto.randomUUID() });
  await must(hand('Nora', 4, 'For a made-up kindness'));
  await must(hand('Eli', -2, 'A made-up broken rule'));
  // The shop's routes come in a later release: a request and both answers, by hand SQL as those routes will write them.
  const now = new Date().toISOString();
  h.db.query("INSERT INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES ('item_made_up','A made-up treat','treat',3,NULL,?,?)").run(now, now);
  const hold = () => Number(h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,item_id,item_name,request_key,by_person,actor,via,at) VALUES (?,'hold',-3,'item_made_up','A made-up treat',?,?,?,'wall',?)")
    .run(userId('Nora'), crypto.randomUUID(), userId('Nora'), `user:${userId('Nora')}`, now).lastInsertRowid);
  const yes = hold(), no = hold();
  h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,decides,by_person,actor,via,at) VALUES (?,'spend',0,?,?,?,'phone',?)").run(userId('Nora'), yes, userId('Sam'), `user:${userId('Sam')}`, now);
  h.db.query("INSERT INTO tasks_koin(user_id,kind,amount,decides,reason,by_person,actor,via,at) VALUES (?,'refund',3,?,'refused',?,?,'phone',?)").run(userId('Nora'), no, userId('Sam'), `user:${userId('Sam')}`, now);
  const pat = h.token('A made-up helper', ['tasks:read', 'tasks:write', 'tasks:keeper'], 'Sam');
  await must(h.bearer(pat, '/api/m/tasks/marks', 'POST', { task_id: id, user_id: userId('Eli'), part: 'morning', done: true }));
  return { h, id };
}
