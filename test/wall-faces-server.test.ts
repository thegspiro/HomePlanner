/**
 * Faces on the server (run ISA wall-kit F1, ISC-10 to
 * ISC-12, ISC-19, ISC-103): server/modules/pensieve/faces.ts. A parent chooses
 * or clears a face from the faces the photo library knows and lists the names
 * a title may call each person, on a signed-in phone; the wall's panel carries
 * the family in family order; the face's picture is served only on the wall's
 * login-free read from inside BURROW_WALL_NETS (never while it is unset, never
 * through the public door) and to the signed-in family; the durable table
 * holds ids and names only and round-trips through pensieve/faces.json.
 *
 * Made-up nicknames and the fixture's invented library only.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { allMigrations } from '../server/modules/index.ts';
import { contentDifferences, restore as drillRestore } from '../server/restore-drill.ts';
import { COOKIE, createUser, familyGrants, mintToken, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { MODULES } from '../server/modules/index.ts';
import * as faces from '../server/modules/pensieve/faces.ts';
import { peopleInTitle } from '../client/src/wall/people/match.ts';
import { pensieve } from '../server/modules/pensieve/index.ts';
import { RESERVED_MIGRATIONS } from '../server/modules/reserved-migrations.ts';
import { syncPensieve } from '../server/modules/pensieve/sync.ts';
import { seedContent, seedUsers, userId } from '../server/seed.ts';
import { fakeImmich, JPEG, library, localToday, PEOPLE, uid, ZONE } from './fixtures/pensieve-immich.ts';
import { addServer } from '../server/modules/pensieve/servers.ts';
import { setMapping } from '../server/modules/pensieve/mapping.ts';

const KEY = 'SENTINEL';
const HOUSE = '192.0.2.150';
const STUDIO = '198.51.100.204';
const NETS = '192.0.2.0/24';
const P = '/api/m/pensieve';
const WALL = '/api/panel/m/pensieve';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function isolateEnv(vars: Record<string, string>): void {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of saved) delete process.env[key];
  Object.assign(process.env, { BURROW_TZ: ZONE, ...vars });
  cleanups.push(() => {
    for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  });
}

async function house(opts: { nets?: string | null; connected?: boolean; people?: { id: string; name: string; isHidden?: boolean }[] } = {}) {
  const lib = library(localToday());
  const fake = fakeImmich({ key: KEY, assets: lib.assets, ...(opts.people ? { people: opts.people } : {}) });
  cleanups.push(fake.stop);
  const cache = mkdtempSync(join(tmpdir(), 'faces-cache-'));
  cleanups.push(() => rmSync(cache, { recursive: true, force: true }));
  isolateEnv({
    BURROW_PENSIEVE_CACHE: cache,
    ...(opts.connected === false ? {} : { BURROW_IMMICH_URL: fake.url, BURROW_IMMICH_KEY: KEY }),
    ...(opts.nets === null ? {} : { BURROW_WALL_NETS: opts.nets ?? NETS }),
  });
  const app = createApp(':memory:');
  cleanups.push(() => app.db.close());
  seedUsers(app.db);
  if (opts.connected !== false) expect((await syncPensieve(app.db)).result).toBe('synced');
  const guest = createUser(app.db, { name: 'Faces Guest', username: 'faces.guest', role: 'guest', auth_kind: 'password', glyph: 'g' });
  setGrants(app.db, guest.id, familyGrants(MODULES.map((m) => m.id)));
  const ids: Record<string, string> = {
    Alex: userId('Alex'), Sam: userId('Sam'), Maya: userId('Maya'), Nora: userId('Nora'), Eli: userId('Eli'), guest: guest.id,
  };
  const cookies = new Map<string, string>();
  const cookie = (who: string) => {
    if (!cookies.has(who)) {
      const raw = rid('session');
      app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
        .run(sha256(raw), ids[who]!, new Date().toISOString(), '2100-01-01T00:00:00Z');
      cookies.set(who, `${COOKIE}=${raw}`);
    }
    return cookies.get(who)!;
  };
  async function call(path: string, who: string | Record<string, string> | null, init: { method?: string; body?: unknown } = {}) {
    const auth = who === null ? {} : typeof who === 'string' ? { cookie: cookie(who) } : who;
    const res = await app.fetch(new Request(`http://burrow.local${path}`, {
      method: init.method ?? 'GET',
      headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json', ...auth },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }));
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, headers: res.headers };
  }
  const wall = (path: string, ip: string, headers: Record<string, string> = {}) =>
    app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local', ...headers } }), ip);
  const panel = async () => (await (await wall('/api/panel', HOUSE)).json()).blocks.pensieve;
  return { app, db: app.db, ids, call, wall, panel, fake };
}

const choose = (h: Awaited<ReturnType<typeof house>>, who: string, personId: string | null, as = 'Sam') =>
  h.call(`${P}/faces/${h.ids[who]}/photo`, as, { method: 'PUT', body: { personId } });
const name = (h: Awaited<ReturnType<typeof house>>, who: string, names: unknown, as = 'Sam') =>
  h.call(`${P}/faces/${h.ids[who]}/names`, as, { method: 'PUT', body: { names } });
const link = (h: Awaited<ReturnType<typeof house>>, who: string, body: unknown, as: string | Record<string, string> = 'Sam') =>
  h.call(`${P}/faces/${h.ids[who] ?? who}/links`, as, { method: 'PUT', body });
const unlink = (h: Awaited<ReturnType<typeof house>>, who: string, server: string, personId: string, as: string | Record<string, string> = 'Sam') =>
  h.call(`${P}/faces/${h.ids[who] ?? who}/links/${server}/${personId}`, as, { method: 'DELETE' });
const mappingAudits = (h: Awaited<ReturnType<typeof house>>) =>
  h.db.query<{ target: string; meta: string }, []>("SELECT target, meta FROM audit_log WHERE action = 'pensieve.mapping.set' ORDER BY rowid")
    .all().map((row) => ({ target: row.target, meta: JSON.parse(row.meta) }));
const mappingRowsOf = (h: Awaited<ReturnType<typeof house>>) =>
  h.db.query<{ person_id: string; user_id: string }, []>('SELECT person_id, user_id FROM pensieve_people ORDER BY server, person_id').all();
const linksOf = (body: any, id: string) =>
  (body.people.find((p: { id: string }) => p.id === id).links as { server: string; personId: string }[]).map((l) => `${l.server}:${l.personId}`);

describe('the lane is on, through the seams the foundation cut', () => {
  test('its migration takes the name held for it, and its table holds ids and names only', async () => {
    expect(faces.READY).toBe(true);
    expect(faces.MIGRATIONS.map((m) => m.name)).toEqual(['pensieve/002_faces.sql']);
    expect(Object.keys(RESERVED_MIGRATIONS)).toContain('pensieve/002_faces.sql');
    expect(pensieve.migrations.map((m) => m.name)).toContain('pensieve/002_faces.sql');
    const h = await house();
    const columns = h.db.query<{ name: string }, []>('SELECT name FROM pragma_table_info(\'pensieve_faces\')').all().map((c) => c.name);
    // Task 7: `server` names the server the chosen face is on (pensieve/009_people_per_server.sql).
    expect(columns).toEqual(['user_id', 'person_id', 'names', 'server']);
  });

  test('the table refuses a row that says nothing, a face that is no library id, and a names value that is no list', async () => {
    const h = await house();
    const put = (person: string | null, names: string) => () =>
      h.db.query('INSERT INTO pensieve_faces (user_id, person_id, names) VALUES (?, ?, ?)').run(h.ids.Nora!, person, names);
    expect(put(null, '[]')).toThrow(/CHECK/);
    expect(put('not-a-uuid', '[]')).toThrow(/CHECK/);
    expect(put(PEOPLE.nora.id.toUpperCase(), '[]')).toThrow(/CHECK/);
    expect(put(null, '"Nora"')).toThrow(/CHECK/);
    expect(put(null, JSON.stringify(Array.from({ length: 9 }, (_, i) => `N${'a'.repeat(i)}`)))).toThrow(/CHECK/);
    put(PEOPLE.nora.id, '[]')();
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_faces').get()).toEqual({ n: 1 });
  });
});

describe('a parent chooses or clears a face on a phone (ISC-11)', () => {
  test('the page lists the family in family order, each with their letter until a face is chosen, and the faces the library knows', async () => {
    const h = await house();
    const { status, body } = await h.call(`${P}/faces`, 'Sam');
    expect(status).toBe(200);
    expect(body.people.map((p: { id: string }) => p.id)).toEqual(['Alex', 'Sam', 'Maya', 'Leo', 'Nora', 'Eli'].map(userId));
    expect(body.people.every((p: { photo: unknown; face: unknown }) => p.photo === null && p.face === null)).toBe(true);
    expect(body.people.find((p: { id: string }) => p.id === h.ids.guest)).toBeUndefined();
    expect(body.people[4]).toEqual({ id: h.ids.Nora, name: 'Nora', names: ['Nora'], first_name_only: true, photo: null, server: null, face: null, links: [] });
    // Named, unhidden people only: the hidden and the unnamed are not choices.
    expect(body.library.map((f: { id: string }) => f.id).sort()).toEqual([PEOPLE.nora.id, PEOPLE.maya.id].sort());
    expect(body.library_connected).toBe(true);
  });

  test('an Immich library with zero named faces still counts as connected (not "not connected"), while unconfigured is false', async () => {
    const h = await house();
    h.db.query("UPDATE pensieve_sync SET payload = '[]' WHERE kind = 'people'").run();
    const empty = await h.call(`${P}/faces`, 'Sam');
    expect(empty.status).toBe(200);
    expect(empty.body.library).toEqual([]);
    expect(empty.body.library_connected).toBe(true);

    const disconnected = await house({ connected: false });
    const off = await disconnected.call(`${P}/faces`, 'Sam');
    expect(off.status).toBe(200);
    expect(off.body.library).toEqual([]);
    expect(off.body.library_connected).toBe(false);
  });

  test('a face is chosen, changed and cleared back to the letter; each answers with the whole page and is audited with no private text', async () => {
    const h = await house();
    const first = await choose(h, 'Nora', PEOPLE.nora.id);
    expect(first.status).toBe(200);
    const nora = () => first.body.people.find((p: { id: string }) => p.id === h.ids.Nora);
    expect(nora()).toMatchObject({ photo: PEOPLE.nora.id, face: `${P}/person/primary/${PEOPLE.nora.id}/face` });
    const changed = await choose(h, 'Nora', PEOPLE.maya.id, 'Alex');
    expect(changed.body.people.find((p: { id: string }) => p.id === h.ids.Nora).photo).toBe(PEOPLE.maya.id);
    const cleared = await choose(h, 'Nora', null);
    expect(cleared.body.people.find((p: { id: string }) => p.id === h.ids.Nora)).toMatchObject({ photo: null, face: null });
    // A cleared face with no listed names leaves no row behind.
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_faces').get()).toEqual({ n: 0 });
    const audits = h.db.query<{ action: string; target: string; meta: string }, []>(
      "SELECT action, target, meta FROM audit_log WHERE action LIKE 'pensieve.face.%' ORDER BY rowid",
    ).all();
    expect(audits.map((row) => row.action)).toEqual(['pensieve.face.chosen', 'pensieve.face.chosen', 'pensieve.face.cleared']);
    expect(audits.every((row) => row.target === h.ids.Nora)).toBe(true);
    for (const row of audits) expect(row.meta ?? '').not.toMatch(/Reed|Nora|Maya|[0-9a-f]{8}-/i);
  });

  test('only a face the library knows by name; only someone in the family; only the shapes the page sends', async () => {
    const h = await house();
    expect((await choose(h, 'Nora', PEOPLE.hidden.id)).status).toBe(400);
    expect((await choose(h, 'Nora', PEOPLE.unnamed.id)).status).toBe(400);
    expect((await choose(h, 'Nora', '00000000-0000-4000-8000-000000000000')).status).toBe(400);
    expect((await choose(h, 'Nora', 'Nora')).status).toBe(400);
    expect((await h.call(`${P}/faces/${h.ids.guest}/photo`, 'Sam', { method: 'PUT', body: { personId: PEOPLE.nora.id } })).status).toBe(404);
    expect((await h.call(`${P}/faces/nobody/photo`, 'Sam', { method: 'PUT', body: { personId: PEOPLE.nora.id } })).status).toBe(404);
    expect((await h.call(`${P}/faces/${h.ids.Nora}/photo`, 'Sam', { method: 'PUT', body: { personId: PEOPLE.nora.id, extra: 1 } })).status).toBe(400);
    expect((await h.call(`${P}/faces/${h.ids.Nora}/photo`, 'Sam', { method: 'PUT', body: [PEOPLE.nora.id] })).status).toBe(400);
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_faces').get()).toEqual({ n: 0 });
  });

  test('a parent only: a girl, a guest and a parent\'s token without the keeper scope are refused every faces route', async () => {
    const h = await house();
    for (const who of ['Maya', 'Nora', 'guest']) {
      expect((await h.call(`${P}/faces`, who)).status, who).toBe(403);
      expect((await choose(h, 'Nora', PEOPLE.nora.id, who)).status, who).toBe(403);
      expect((await name(h, 'Nora', ['Mils'], who)).status, who).toBe(403);
      expect((await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id }, who)).status, who).toBe(403);
      expect((await unlink(h, 'Nora', 'primary', PEOPLE.nora.id, who)).status, who).toBe(403);
    }
    const plain = mintToken(h.db, 'faces plain', ['pensieve:read', 'pensieve:write'], h.ids.Sam).token;
    const bearer = { authorization: `Bearer ${plain}` };
    expect((await h.call(`${P}/faces`, bearer)).status).toBe(403);
    expect((await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id }, bearer)).status).toBe(403);
    expect((await unlink(h, 'Nora', 'primary', PEOPLE.nora.id, bearer)).status).toBe(403);
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_people').get()).toEqual({ n: 0 });
    const keeper = mintToken(h.db, 'faces keeper', ['pensieve:read', 'pensieve:write', 'pensieve:keeper'], h.ids.Sam).token;
    expect((await h.call(`${P}/faces`, { authorization: `Bearer ${keeper}` })).status).toBe(200);
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_faces').get()).toEqual({ n: 0 });
  });
});

describe('the names a title may call someone (ISC-12, ISC-103)', () => {
  test('a parent lists first names and nicknames; none listed is the first name; an empty list goes back to it', async () => {
    const h = await house();
    const set = await name(h, 'Nora', ['  Nora ', 'Mils', 'mils', 'Bean  Sprout']);
    expect(set.status).toBe(200);
    expect(set.body.people.find((p: { id: string }) => p.id === h.ids.Nora)).toMatchObject({ names: ['Nora', 'Mils', 'Bean Sprout'], first_name_only: false });
    expect((await h.panel()).people.find((p: { id: string }) => p.id === h.ids.Nora).names).toEqual(['Nora', 'Mils', 'Bean Sprout']);
    const back = await name(h, 'Nora', []);
    expect(back.body.people.find((p: { id: string }) => p.id === h.ids.Nora)).toMatchObject({ names: ['Nora'], first_name_only: true });
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_faces').get()).toEqual({ n: 0 });
    const audits = h.db.query<{ meta: string }, []>("SELECT meta FROM audit_log WHERE action = 'pensieve.face.names'").all();
    expect(audits).toHaveLength(2);
    for (const row of audits) expect(row.meta).not.toMatch(/Mils|Bean|Nora/);
  });

  test('a person\'s own first name always counts: a saved list only adds nicknames, and can never stop the first name from matching (the lead\'s call, 14:01)', async () => {
    const h = await house();
    // A list without the first name, typed on the page: the first name is still theirs, first, and the nicknames follow.
    const set = await name(h, 'Nora', ['Mils', 'Bean Sprout']);
    expect(set.status).toBe(200);
    expect(set.body.people.find((p: { id: string }) => p.id === h.ids.Nora)).toMatchObject({ names: ['Nora', 'Mils', 'Bean Sprout'], first_name_only: false });
    const people = (await h.panel()).people as { id: string; names: string[] }[];
    expect(people.find((p) => p.id === h.ids.Nora)!.names).toEqual(['Nora', 'Mils', 'Bean Sprout']);
    // What the wall reads from those names: a title with her first name and one with a nickname both wear her face.
    for (const title of ["Nora's piano", 'Mils: swim', 'pick up bean sprout']) expect(peopleInTitle(title, people), title).toEqual([h.ids.Nora]);
    // The row keeps what the parent typed; the first name is never stored to be taken away.
    expect(h.db.query('SELECT names FROM pensieve_faces WHERE user_id = ?').get(h.ids.Nora!)).toEqual({ names: JSON.stringify(['Mils', 'Bean Sprout']) });
    // Typing the first name again, in any case, is kept once.
    const again = await name(h, 'Nora', ['nora', 'Mils']);
    expect(again.body.people.find((p: { id: string }) => p.id === h.ids.Nora)).toMatchObject({ names: ['Nora', 'Mils'], first_name_only: false });
    // Only the first name typed: no nickname, so the page says first name only and keeps no redundant row when no photo is set.
    const firstOnly = await name(h, 'Nora', ['Nora']);
    expect(firstOnly.body.people.find((p: { id: string }) => p.id === h.ids.Nora)).toMatchObject({ names: ['Nora'], first_name_only: true });
    expect(h.db.query('SELECT names FROM pensieve_faces WHERE user_id = ?').get(h.ids.Nora!)).toBeNull();
    // A restored file whose list leaves the first name out is read the same way.
    h.db.query('DELETE FROM pensieve_faces').run();
    faces.restoreFaces(h.db, [{ path: 'pensieve/faces.json', content: JSON.stringify([{ person: 'nora', photo: null, names: ['Mils'] }]) }], peopleInDb(h.db), new TextNormalization());
    expect(((await h.panel()).people as { id: string; names: string[] }[]).find((p) => p.id === h.ids.Nora)!.names).toEqual(['Nora', 'Mils']);
    // And another person's first name is never a nickname: a title saying it would not know whose it is.
    const taken = await name(h, 'Eli', ['Nora']);
    expect(taken.status).toBe(409);
  });

  test('Mom, Dad, Mommy and Daddy are refused as names, in any case', async () => {
    const h = await house();
    for (const word of ['Mom', 'dad', 'MOMMY', 'Daddy', 'Mom.', 'dad.', 'Mommy.', 'DADDY.']) {
      const refused = await name(h, 'Sam', ['Sam', word]);
      expect(refused.status, word).toBe(400);
      expect(refused.body.message).toMatch(/never picks out one person/);
    }
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_faces').get()).toEqual({ n: 0 });
  });

  test('a name another person goes by is refused, naming them, so a title never has two answers', async () => {
    const h = await house();
    const taken = await name(h, 'Eli', ['Eli', 'Nora']);
    expect(taken.status).toBe(409);
    expect(taken.body.message).toContain('Nora already goes by "Nora"');
    expect((await name(h, 'Eli', ['Eli', 'Gigi'])).status).toBe(200);
    expect((await name(h, 'Maya', ['Maya', 'gigi'])).status).toBe(409);
    expect((await name(h, 'Eli', ['Eli', 'Gigi', 'G-Bear'])).status, 'her own names are hers').toBe(200);
  });

  test('a name is letters with a space, apostrophe or hyphen between; at most 24 long and 8 to a person', async () => {
    const h = await house();
    for (const bad of [['Mil1ie'], ['Mils!'], ['x'.repeat(25)], [42], 'Mils', null, ['-Mils'], ['Mils\nBean']]) {
      expect((await name(h, 'Nora', bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await name(h, 'Nora', Array.from({ length: 9 }, (_, i) => `Bean${'o'.repeat(i)}`))).status).toBe(400);
    expect((await name(h, 'Nora', ["Mil'lie", 'Bean-Sprout', 'Mlle. Bean'])).status).toBe(200);
    expect((await h.call(`${P}/faces/${h.ids.Nora}/names`, 'Sam', { method: 'PUT', body: { names: ['Mils'], extra: true } })).status).toBe(400);
  });
});

describe('the wall\'s panel carries the family (ISC-10, ISC-12)', () => {
  test('the eight in family order, each with the names a title may call them and a face only once one is chosen', async () => {
    const h = await house();
    const before = await h.panel();
    expect(before.people.map((p: { id: string }) => p.id)).toEqual(['Alex', 'Sam', 'Maya', 'Leo', 'Nora', 'Eli'].map(userId));
    expect(before.people[0]).toEqual({ id: h.ids.Alex, name: 'Alex', names: ['Alex'], face: null });
    await choose(h, 'Nora', PEOPLE.nora.id);
    const after = (await h.panel()).people.find((p: { id: string }) => p.id === h.ids.Nora);
    expect(after.face).toBe(`${WALL}/face/primary/${h.ids.Nora}?v=${PEOPLE.nora.id.slice(0, 8)}`);
    // A face the library has since stopped knowing is no face: the wall shows her letter.
    h.db.query("UPDATE pensieve_sync SET payload = '[]' WHERE kind = 'people'").run();
    expect((await h.panel()).people.find((p: { id: string }) => p.id === h.ids.Nora).face).toBeNull();
  });

  test('no guest and no one disabled is on the wall', async () => {
    const h = await house();
    h.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date().toISOString(), h.ids.Eli!);
    const people = (await h.panel()).people.map((p: { id: string }) => p.id);
    expect(people).not.toContain(h.ids.guest);
    expect(people).not.toContain(h.ids.Eli);
    expect(people).toHaveLength(5);
  });
});

describe('the face\'s picture is served only to the wall at home and to the family (ISC-19)', () => {
  test('the wall\'s read answers a source address inside BURROW_WALL_NETS, and nobody else', async () => {
    const h = await house();
    await choose(h, 'Nora', PEOPLE.nora.id);
    const src = (await h.panel()).people.find((p: { id: string }) => p.id === h.ids.Nora).face as string;
    const home = await h.wall(src, HOUSE);
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toBe('image/jpeg');
    expect(new Uint8Array(await home.arrayBuffer())).toEqual(JPEG);
    expect((await h.wall(src, `::ffff:${HOUSE}`)).status).toBe(200);
    expect((await h.wall(src, STUDIO)).status).toBe(404);
    expect((await h.wall(src, '127.0.0.1')).status).toBe(404);
    // The public door is refused first, from the house's own address too.
    expect((await h.wall(src, HOUSE, { 'cf-connecting-ip': '203.0.113.9' })).status).toBe(404);
    // Someone with no face chosen, a guest, and anything that is not the read: no picture.
    expect((await h.wall(`${WALL}/face/${h.ids.Maya}`, HOUSE)).status).toBe(404);
    expect((await h.wall(`${WALL}/face/${h.ids.guest}`, HOUSE)).status).toBe(404);
    expect((await h.wall(`${WALL}/face/${h.ids.Nora}/x`, HOUSE)).status).toBe(404);
    // The older address, with no server, still means primary; an unknown or other server has no face.
    expect((await h.wall(`${WALL}/face/${h.ids.Nora}`, HOUSE)).status).toBe(200);
    for (const server of ['s2', 'bogus', 'S2']) expect((await h.wall(`${WALL}/face/${server}/${h.ids.Nora}`, HOUSE)).status, server).toBe(404);
    const post = await h.app.fetch(new Request(`http://burrow.local${WALL}/face/${h.ids.Nora}`, { method: 'POST', headers: { host: 'burrow.local' } }), HOUSE);
    expect(post.status).toBe(404);
  });

  test('with BURROW_WALL_NETS unset the wall\'s read answers no one, the house included', async () => {
    const h = await house({ nets: null });
    expect(process.env.BURROW_WALL_NETS).toBeUndefined();
    await choose(h, 'Nora', PEOPLE.nora.id);
    const src = (await h.panel()).people.find((p: { id: string }) => p.id === h.ids.Nora).face as string;
    for (const ip of [HOUSE, STUDIO, '127.0.0.1']) expect((await h.wall(src, ip)).status, ip).toBe(404);
  });

  test('a signed-in family member reads the chosen face on the family\'s own route; a guest and no login do not', async () => {
    const h = await house();
    const page = (await choose(h, 'Nora', PEOPLE.nora.id)).body;
    const face = page.people.find((p: { id: string }) => p.id === h.ids.Nora).face as string;
    expect((await h.call(face, 'Maya')).status).toBe(200);
    expect((await h.call(face, 'guest')).status).toBe(403);
    expect((await h.call(face, null)).status).toBe(401);
  });
});

describe('the export holds ids and names only, and restores through Pensieve\'s own restore', () => {
  test('pensieve/faces.json round-trips byte for byte, with no face, photo or library name in it', async () => {
    const h = await house();
    expect(pensieve.exportContent(h.db, new TextNormalization()).map((f) => f.path)).toEqual([]);
    await choose(h, 'Nora', PEOPLE.nora.id);
    await name(h, 'Nora', ['Nora', 'Mils']);
    await name(h, 'Eli', ['Eli', 'Gigi']);
    const files = pensieve.exportContent(h.db, new TextNormalization());
    // Choosing Nora's portrait linked her face too (Task 2), so the mapping's own file is beside it.
    expect(files.map((f) => f.path)).toEqual(['pensieve/people.md', 'pensieve/faces.json']);
    const text = files.find((f) => f.path === 'pensieve/faces.json')!.content!;
    expect(JSON.parse(text)).toEqual([
      { person: 'eli', server: 'primary', photo: null, names: ['Eli', 'Gigi'] },
      { person: 'nora', server: 'primary', photo: PEOPLE.nora.id, names: ['Nora', 'Mils'] },
    ]);
    expect(files.every((f) => f.bytes === undefined)).toBe(true);
    expect(text).not.toContain('Nora Reed');
    expect(text).not.toContain('/face');

    const fresh = createApp(':memory:');
    cleanups.push(() => fresh.db.close());
    seedUsers(fresh.db);
    pensieve.restore!(fresh.db, files, peopleInDb(fresh.db), new TextNormalization());
    const rows = (db: typeof h.db) => db.query('SELECT u.username, f.person_id, f.names FROM pensieve_faces f JOIN users u ON u.id = f.user_id ORDER BY u.username').all();
    expect(rows(fresh.db)).toEqual(rows(h.db));
    expect(pensieve.exportContent(fresh.db, new TextNormalization())).toEqual(files);
  });

  test('the restore refuses a file a parent could not have made', async () => {
    const h = await house();
    const restore = (rows: unknown) => () => {
      const db = createApp(':memory:').db;
      cleanups.push(() => db.close());
      seedUsers(db);
      pensieve.restore!(db, [{ path: 'pensieve/faces.json', content: JSON.stringify(rows) }], peopleInDb(db), new TextNormalization());
    };
    const ok = { person: 'nora', photo: PEOPLE.nora.id, names: ['Nora'] };
    expect(restore([ok])).not.toThrow();
    expect(restore([{ ...ok, extra: 1 }])).toThrow(/malformed/);
    expect(restore([{ ...ok, person: 'nobody.local' }])).toThrow(/names no one/);
    expect(restore([ok, ok])).toThrow(/repeats/);
    expect(restore([{ ...ok, photo: 'nope' }])).toThrow(/no face/);
    expect(restore([{ ...ok, photo: PEOPLE.nora.id.toUpperCase() }])).toThrow(/no face/);
    expect(restore([{ ...ok, names: ['Mom'] }])).toThrow(/could not have listed/);
    expect(restore([{ ...ok, names: [' Nora'] }])).toThrow(/could not have listed/);
    expect(restore([{ ...ok, photo: null, names: [] }])).toThrow(/says nothing/);
    expect(restore({})).toThrow(/array/);
    expect(h.db).toBeDefined();
  });
});

describe('the restore drill reads the faces table column by column', () => {
  test('a restored copy matches; a changed face, changed names or a lost row is named', () => {
    const dir = mkdtempSync(join(tmpdir(), 'faces-drill-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const live = openDb(join(dir, 'live.sqlite'), allMigrations());
    cleanups.push(() => live.close());
    seedUsers(live);
    seedContent(live);
    const add = live.query('INSERT INTO pensieve_faces (user_id, person_id, names) VALUES (?, ?, ?)');
    add.run(userId('Nora'), PEOPLE.nora.id, JSON.stringify(['Mils']));
    add.run(userId('Eli'), null, JSON.stringify(['Gigi']));
    const out = join(dir, 'export');
    writeExport(live, out);
    const target = join(dir, 'restored.sqlite');
    drillRestore(out, target);
    const restored = openDb(target, allMigrations());
    cleanups.push(() => restored.close());
    expect(contentDifferences(live, restored)).toEqual([]);
    restored.query('UPDATE pensieve_faces SET names = ? WHERE user_id = ?').run(JSON.stringify(['Bean']), userId('Nora'));
    restored.query('UPDATE pensieve_faces SET person_id = ? WHERE user_id = ?').run(PEOPLE.nora.id, userId('Eli'));
    const named = contentDifferences(live, restored).filter((line) => line.startsWith('pensieve_faces'));
    expect(named, 'both changed rows are named').toHaveLength(2);
    restored.query('DELETE FROM pensieve_faces WHERE user_id = ?').run(userId('Eli'));
    expect(contentDifferences(live, restored).filter((line) => line.startsWith('pensieve_faces')).length).toBeGreaterThanOrEqual(2);
  });
});

const GRAN = { id: uid(), name: 'Maya at Gran' };
const SECRET = Buffer.alloc(32, 7).toString('base64');

/** A page server named `name` on its own fake Immich that knows `people`, synced; answers its id. */
async function withServer(h: Awaited<ReturnType<typeof house>>, name: string, people: { id: string; name: string }[]) {
  const fake = fakeImmich({ key: KEY, assets: [], people });
  cleanups.push(fake.stop);
  process.env.BURROW_SECRET_KEY = SECRET;
  const id = await addServer(h.db, { name, url: fake.url, key: KEY }, h.ids.Sam!);
  expect((await syncPensieve(h.db)).result).toBe('synced');
  return id;
}

/** A second server, `s2`, named 'Gran', on its own fake Immich that knows GRAN, synced. */
async function withSecondServer(h: Awaited<ReturnType<typeof house>>) {
  expect(await withServer(h, 'Gran', [GRAN])).toBe('s2');
}

describe('links on the Faces page', () => {
  test('each member lists their links, across servers, in registry order then Immich name', async () => {
    const h = await house();
    // Two people on Gran whose ids sort opposite to their Immich names, and a third server placed before Gran:
    // the stored rows come by server id then person id, so only the page's own sort puts these in order.
    const zed = { id: uid(), name: 'Zed at Gran' };
    const abe = { id: uid(), name: 'Abe at Gran' };
    const lake = { id: uid(), name: 'Maya at the Lake' };
    expect(await withServer(h, 'Gran', [zed, abe])).toBe('s2');
    expect(await withServer(h, 'Lake', [lake])).toBe('s3');
    h.db.query("UPDATE pensieve_servers SET position = 0 WHERE id = 's3'").run();
    setMapping(h.db, 's2', zed.id, h.ids.Maya!, zed.name);
    setMapping(h.db, 's2', abe.id, h.ids.Maya!, abe.name);
    setMapping(h.db, 's3', lake.id, h.ids.Maya!, lake.name);
    setMapping(h.db, 'primary', PEOPLE.maya.id, h.ids.Maya!, PEOPLE.maya.name);
    const { status, body } = await h.call(`${P}/faces`, 'Sam');
    expect(status).toBe(200);
    expect(body.multiServer).toBe(true);
    const maya = body.people.find((p: { id: string }) => p.id === h.ids.Maya);
    expect(maya.links).toEqual([
      { server: 'primary', serverName: 'Immich', personId: PEOPLE.maya.id, immichName: PEOPLE.maya.name, face: `${P}/person/primary/${PEOPLE.maya.id}/face` },
      { server: 's3', serverName: 'Lake', personId: lake.id, immichName: lake.name, face: `${P}/person/s3/${lake.id}/face` },
      { server: 's2', serverName: 'Gran', personId: abe.id, immichName: abe.name, face: `${P}/person/s2/${abe.id}/face` },
      { server: 's2', serverName: 'Gran', personId: zed.id, immichName: zed.name, face: `${P}/person/s2/${zed.id}/face` },
    ]);
    for (const link of maya.links) expect(body.library.find((f: { id: string; server: string }) => f.id === link.personId && f.server === link.server).face).toBe(link.face);
    expect(body.people.find((p: { id: string }) => p.id === h.ids.Nora).links).toEqual([]);
  });

  test('a link on a server whose key cannot be read is stale, keeps its server label, and multiServer stays true', async () => {
    const h = await house();
    await withSecondServer(h);
    setMapping(h.db, 's2', GRAN.id, h.ids.Maya!, GRAN.name);
    // The master key changed: Gran's sealed key no longer opens, so Gran is not registered and not read.
    process.env.BURROW_SECRET_KEY = Buffer.alloc(32, 9).toString('base64');
    const { body } = await h.call(`${P}/faces`, 'Sam');
    expect(body.multiServer).toBe(true);
    expect(body.people.find((p: { id: string }) => p.id === h.ids.Maya).links).toEqual([
      { server: 's2', serverName: 'Gran', personId: GRAN.id, immichName: GRAN.name, face: null },
    ]);
    expect(body.library.some((f: { server: string }) => f.server === 's2')).toBe(false);
    // The stale link can still be removed: the DELETE succeeds and the row is gone.
    const removed = await unlink(h, 'Maya', 's2', GRAN.id);
    expect(removed.status).toBe(200);
    expect(removed.body.people.find((p: { id: string }) => p.id === h.ids.Maya).links).toEqual([]);
    expect(mappingRowsOf(h).some((row) => row.person_id === GRAN.id)).toBe(false);
  });

  test('a library face says who it is linked to', async () => {
    const h = await house();
    setMapping(h.db, 'primary', PEOPLE.maya.id, h.ids.Maya!, PEOPLE.maya.name);
    const { body } = await h.call(`${P}/faces`, 'Sam');
    const face = (id: string) => body.library.find((f: { id: string }) => f.id === id);
    expect(face(PEOPLE.maya.id).linkedTo).toEqual({ userId: h.ids.Maya, name: 'Maya' });
    expect(face(PEOPLE.maya.id).immichName).toBe(PEOPLE.maya.name);
    expect(face(PEOPLE.nora.id).linkedTo).toBeNull();
    expect(face(PEOPLE.nora.id).immichName).toBe(PEOPLE.nora.name);
  });

  test('unlinkedCount counts named people linked to nobody', async () => {
    const joe = { id: uid(), name: 'Grandpa Joe' };
    const h = await house({ people: [PEOPLE.nora, PEOPLE.maya, joe, PEOPLE.hidden, PEOPLE.unnamed] });
    setMapping(h.db, 'primary', PEOPLE.maya.id, h.ids.Maya!, PEOPLE.maya.name);
    const { body } = await h.call(`${P}/faces`, 'Sam');
    expect(body.library).toHaveLength(3);
    expect(body.unlinkedCount).toBe(2);
  });

  test('a stale link still shows, with no face, and is not in the library', async () => {
    const h = await house();
    setMapping(h.db, 'primary', PEOPLE.maya.id, h.ids.Maya!, 'Maya Reed (as stored)');
    // The next people sync no longer lists Maya's person (renamed away, or hidden in Immich).
    h.db.query("UPDATE pensieve_sync SET payload = ? WHERE server = 'primary' AND kind = 'people'").run(JSON.stringify([PEOPLE.nora]));
    const { body } = await h.call(`${P}/faces`, 'Sam');
    const maya = body.people.find((p: { id: string }) => p.id === h.ids.Maya);
    expect(maya.links).toEqual([
      { server: 'primary', serverName: 'Immich', personId: PEOPLE.maya.id, immichName: 'Maya Reed (as stored)', face: null },
    ]);
    expect(body.library.map((f: { id: string }) => f.id)).toEqual([PEOPLE.nora.id]);
    expect(body.unlinkedCount).toBe(1);
  });

  test('one server: multiServer is false', async () => {
    const h = await house();
    const { body } = await h.call(`${P}/faces`, 'Sam');
    expect(body.multiServer).toBe(false);
    expect(body.unlinkedCount).toBe(2);
    for (const person of body.people) expect(person.links).toEqual([]);
  });
});

describe('a parent links people', () => {
  test('link, then unlink, each answers with the page and is audited', async () => {
    const h = await house();
    await withSecondServer(h);
    const linked = await link(h, 'Maya', { server: 's2', personId: GRAN.id });
    expect(linked.status).toBe(200);
    expect(linksOf(linked.body, h.ids.Maya!)).toEqual([`s2:${GRAN.id}`]);
    expect(linked.body.library.find((f: { id: string }) => f.id === GRAN.id).linkedTo).toEqual({ userId: h.ids.Maya, name: 'Maya' });
    expect(mappingAudits(h)).toEqual([{ target: GRAN.id, meta: { server: 's2', userId: h.ids.Maya } }]);
    const gone = await unlink(h, 'Maya', 's2', GRAN.id);
    expect(gone.status).toBe(200);
    expect(linksOf(gone.body, h.ids.Maya!)).toEqual([]);
    expect(mappingAudits(h)[1]).toEqual({ target: GRAN.id, meta: { server: 's2', userId: null } });
    expect(h.db.query('SELECT COUNT(*) AS n FROM pensieve_people').get()).toEqual({ n: 0 });
  });

  test('linking someone linked to another member is refused without move, and moves with it', async () => {
    const h = await house();
    expect((await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id })).status).toBe(200);
    const refused = await link(h, 'Maya', { server: 'primary', personId: PEOPLE.nora.id });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe('Linked to Nora.');
    expect(mappingRowsOf(h)).toEqual([{ person_id: PEOPLE.nora.id, user_id: h.ids.Nora }]);
    expect(mappingAudits(h)).toHaveLength(1);
    const moved = await link(h, 'Maya', { server: 'primary', personId: PEOPLE.nora.id, move: true });
    expect(moved.status).toBe(200);
    expect(linksOf(moved.body, h.ids.Maya!)).toEqual([`primary:${PEOPLE.nora.id}`]);
    expect(linksOf(moved.body, h.ids.Nora!)).toEqual([]);
    expect(mappingAudits(h)[1]).toEqual({ target: PEOPLE.nora.id, meta: { server: 'primary', userId: h.ids.Maya, movedFrom: h.ids.Nora } });
    // `move` is true or absent; nothing else.
    expect((await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id, move: false })).status).toBe(400);
    expect((await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id, move: 'yes' })).status).toBe(400);
  });

  test('a link held by someone no longer in the family is free: taken without move, the audit naming who it moved from', async () => {
    const h = await house();
    expect((await link(h, 'Eli', { server: 'primary', personId: PEOPLE.nora.id })).status).toBe(200);
    h.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date().toISOString(), h.ids.Eli!);
    const taken = await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id });
    expect(taken.status).toBe(200);
    expect(mappingRowsOf(h)).toEqual([{ person_id: PEOPLE.nora.id, user_id: h.ids.Nora }]);
    expect(mappingAudits(h)[1]).toEqual({ target: PEOPLE.nora.id, meta: { server: 'primary', userId: h.ids.Nora, movedFrom: h.ids.Eli } });
  });

  test('linking a person already linked to this member writes nothing', async () => {
    const h = await house();
    expect((await link(h, 'Maya', { server: 'primary', personId: PEOPLE.maya.id })).status).toBe(200);
    const again = await link(h, 'Maya', { server: 'primary', personId: PEOPLE.maya.id });
    expect(again.status).toBe(200);
    expect(linksOf(again.body, h.ids.Maya!)).toEqual([`primary:${PEOPLE.maya.id}`]);
    const withMove = await link(h, 'Maya', { server: 'primary', personId: PEOPLE.maya.id, move: true });
    expect(withMove.status).toBe(200);
    expect(mappingAudits(h)).toHaveLength(1);
  });

  test('unlinking another member\'s link is 404 and changes nothing', async () => {
    const h = await house();
    expect((await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id })).status).toBe(200);
    expect((await unlink(h, 'Maya', 'primary', PEOPLE.nora.id)).status).toBe(404);
    expect((await unlink(h, 'Maya', 'primary', PEOPLE.maya.id)).status).toBe(404);
    expect((await unlink(h, 'Nora', 'S2', PEOPLE.nora.id)).status).toBe(404);
    expect((await unlink(h, 'Nora', 'primary', 'not-a-uuid')).status).toBe(404);
    expect(mappingRowsOf(h)).toEqual([{ person_id: PEOPLE.nora.id, user_id: h.ids.Nora }]);
    expect(mappingAudits(h)).toHaveLength(1);
  });

  test('a stale link can be unlinked', async () => {
    const h = await house();
    expect((await link(h, 'Maya', { server: 'primary', personId: PEOPLE.maya.id })).status).toBe(200);
    h.db.query("UPDATE pensieve_sync SET payload = ? WHERE server = 'primary' AND kind = 'people'").run(JSON.stringify([PEOPLE.nora]));
    const page = (await h.call(`${P}/faces`, 'Sam')).body;
    expect(page.people.find((p: { id: string }) => p.id === h.ids.Maya).links[0].face).toBeNull();
    const gone = await unlink(h, 'Maya', 'primary', PEOPLE.maya.id);
    expect(gone.status).toBe(200);
    expect(linksOf(gone.body, h.ids.Maya!)).toEqual([]);
    expect(mappingRowsOf(h)).toEqual([]);
  });

  test('only a known face, a real member, the exact shapes', async () => {
    const h = await house();
    const refused = await link(h, 'Maya', { server: 'primary', personId: '00000000-0000-4000-8000-000000000000' });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe('Choose a face the photo library knows.');
    expect((await link(h, 'Maya', { server: 'primary', personId: PEOPLE.hidden.id })).status).toBe(400);
    expect((await link(h, 'Maya', { server: 'primary', personId: 'Maya' })).status).toBe(400);
    expect((await link(h, 'Maya', { server: 'S2', personId: PEOPLE.maya.id })).status).toBe(400);
    expect((await link(h, 'Maya', { server: 's2', personId: PEOPLE.maya.id })).status).toBe(400);
    expect((await link(h, 'nobody', { server: 'primary', personId: PEOPLE.maya.id })).status).toBe(404);
    expect((await link(h, 'guest', { server: 'primary', personId: PEOPLE.maya.id })).status).toBe(404);
    expect((await link(h, 'Maya', { server: 'primary', personId: PEOPLE.maya.id, extra: 1 })).status).toBe(400);
    expect((await link(h, 'Maya', { personId: PEOPLE.maya.id })).status).toBe(400);
    expect((await link(h, 'Maya', [PEOPLE.maya.id])).status).toBe(400);
    expect((await unlink(h, 'nobody', 'primary', PEOPLE.maya.id)).status).toBe(404);
    expect(mappingRowsOf(h)).toEqual([]);
    expect(mappingAudits(h)).toEqual([]);
  });

  test('choosing a portrait links a free face', async () => {
    const h = await house();
    await withSecondServer(h);
    const chosen = await h.call(`${P}/faces/${h.ids.Maya}/photo`, 'Sam', { method: 'PUT', body: { server: 's2', personId: GRAN.id } });
    expect(chosen.status).toBe(200);
    expect(linksOf(chosen.body, h.ids.Maya!)).toEqual([`s2:${GRAN.id}`]);
    const actions = h.db.query<{ action: string }, []>("SELECT action FROM audit_log WHERE action LIKE 'pensieve.%' ORDER BY rowid").all().map((r) => r.action);
    expect(actions).toEqual(['pensieve.face.chosen', 'pensieve.mapping.set']);
    expect(mappingAudits(h)).toEqual([{ target: GRAN.id, meta: { server: 's2', userId: h.ids.Maya } }]);
    // Chosen again, already hers: the portrait is written, the link is not a second time.
    expect((await h.call(`${P}/faces/${h.ids.Maya}/photo`, 'Sam', { method: 'PUT', body: { server: 's2', personId: GRAN.id } })).status).toBe(200);
    expect(mappingAudits(h)).toHaveLength(1);
  });

  test('choosing a portrait linked to someone else leaves that link', async () => {
    const h = await house();
    expect((await link(h, 'Nora', { server: 'primary', personId: PEOPLE.nora.id })).status).toBe(200);
    const chosen = await choose(h, 'Maya', PEOPLE.nora.id);
    expect(chosen.status).toBe(200);
    expect(chosen.body.people.find((p: { id: string }) => p.id === h.ids.Maya).photo).toBe(PEOPLE.nora.id);
    expect(linksOf(chosen.body, h.ids.Nora!)).toEqual([`primary:${PEOPLE.nora.id}`]);
    expect(linksOf(chosen.body, h.ids.Maya!)).toEqual([]);
    expect(mappingAudits(h)).toHaveLength(1);
  });

  test('choosing a portrait whose face a disabled member holds leaves the link with them, back once they are re-enabled', async () => {
    const h = await house();
    expect((await link(h, 'Eli', { server: 'primary', personId: PEOPLE.maya.id })).status).toBe(200);
    h.db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date().toISOString(), h.ids.Eli!);
    const chosen = await choose(h, 'Maya', PEOPLE.maya.id);
    expect(chosen.status).toBe(200);
    expect(chosen.body.people.find((p: { id: string }) => p.id === h.ids.Maya).photo).toBe(PEOPLE.maya.id);
    expect(linksOf(chosen.body, h.ids.Maya!)).toEqual([]);
    expect(mappingRowsOf(h)).toEqual([{ person_id: PEOPLE.maya.id, user_id: h.ids.Eli }]);
    expect(mappingAudits(h)).toHaveLength(1);
    h.db.query('UPDATE users SET disabled_at = NULL WHERE id = ?').run(h.ids.Eli!);
    const page = (await h.call(`${P}/faces`, 'Sam')).body;
    expect(linksOf(page, h.ids.Eli!)).toEqual([`primary:${PEOPLE.maya.id}`]);
  });

  test('clearing a portrait keeps the link', async () => {
    const h = await house();
    expect((await choose(h, 'Maya', PEOPLE.maya.id)).status).toBe(200);
    const cleared = await choose(h, 'Maya', null);
    expect(cleared.status).toBe(200);
    expect(cleared.body.people.find((p: { id: string }) => p.id === h.ids.Maya).photo).toBeNull();
    expect(linksOf(cleared.body, h.ids.Maya!)).toEqual([`primary:${PEOPLE.maya.id}`]);
    expect(mappingAudits(h)).toHaveLength(1);
  });
});
