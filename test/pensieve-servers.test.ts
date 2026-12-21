// The Immich server registry (server/modules/pensieve/servers.ts): the `.env` server is `primary`, page servers are
// rows `s2`, `s3`, … never reused, at most four in all; their keys are sealed in connection_secrets under
// `immich:<id>`. A server whose key cannot be read drops out of immichServers and is reported in serverRows; a
// restore brings servers back keyless, and the export never carries a key.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { openDb, type DB } from '../server/db.ts';
import { isPensieveDemo } from '../server/demo/index.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import {
  addServer, editServer, exportServers, FILES, immichServers, MAX_SERVERS, onServersChanged, PRIMARY_SERVER, removeServer, replaceKey,
  restoreServers, serverById, serverRows,
} from '../server/modules/pensieve/servers.ts';
import { saveWallSettings } from '../server/modules/pensieve/wall-sources.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { openSecret } from '../server/secrets.ts';

const ALEX = userId('Alex');
const KEY = 'immich-api-key-Zq7xV3pL9wTb2NcR';
const KEY2 = 'second-key-Hy8Pq2LmXc4Vb7Nz';
const MASTER_A = Buffer.alloc(32, 7).toString('base64');
const MASTER_B = 'ab'.repeat(32);
const ENV = ['BURROW_SECRET_KEY', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY', 'BURROW_IMMICH_NAME', 'BURROW_DEMO_MODE'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

let db: DB;
beforeEach(() => {
  for (const k of ENV) delete process.env[k];
  process.env.BURROW_SECRET_KEY = MASTER_A;
  db = openDb(':memory:', allMigrations());
  seedUsers(db);
});
afterEach(() => {
  db.close();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const add = (name: string, url = 'http://photos.lan:2283', key = KEY) => addServer(db, { name, url, key }, ALEX);
const refusal = (p: Promise<unknown> | (() => unknown)) =>
  (typeof p === 'function' ? Promise.resolve().then(p) : p).then(() => null, (e: { status?: number; message?: string }) => e);

describe('the Immich server registry', () => {
  test('no rows and no .env: immichServers is empty', async () => {
    expect(await immichServers(db)).toEqual([]);
    expect(serverRows(db)).toEqual([]);
    expect(await serverById(db, PRIMARY_SERVER)).toBeNull();
    expect(MAX_SERVERS).toBe(4);
  });

  test(".env only: one server, id 'primary', name 'Immich' or BURROW_IMMICH_NAME", async () => {
    process.env.BURROW_IMMICH_URL = 'http://immich.local:2283/';
    process.env.BURROW_IMMICH_KEY = 'env-key';
    expect(await immichServers(db)).toEqual([
      { id: 'primary', name: 'Immich', source: 'env', base: 'http://immich.local:2283/api', key: 'env-key' },
    ]);
    process.env.BURROW_IMMICH_NAME = '  Grandma’s photos ';
    expect((await immichServers(db))[0]!.name).toBe('Grandma’s photos');
    expect((await serverById(db, 'primary'))?.name).toBe('Grandma’s photos');
  });

  test('add assigns s2, then s3; a removed s2 is never reissued', async () => {
    const changes: string[] = [];
    onServersChanged(() => changes.push('changed'));
    expect(await add('Mum')).toBe('s2');
    expect(await add('Dad', 'https://dad.example.com/immich///')).toBe('s3');
    expect(serverRows(db)).toEqual([
      { id: 's2', name: 'Mum', url: 'http://photos.lan:2283', position: 1, problem: null },
      { id: 's3', name: 'Dad', url: 'https://dad.example.com/immich', position: 2, problem: null },
    ]);
    expect(await serverById(db, 's3')).toEqual({ id: 's3', name: 'Dad', source: 'page', base: 'https://dad.example.com/immich/api', key: KEY });
    db.transaction(() => saveWallSettings(db, 'primary', {
      mode: 'all',
      picks: [{ server: 'primary', kind: 'album', role: 'exclude', id: '11111111-1111-4111-8111-111111111111', name: 'A' }],
    }, ALEX, '2026-12-20T10:00:00.000Z'))();
    db.query("INSERT INTO pensieve_wall_sources (server, kind, role, immich_id, immich_name) VALUES ('s2', 'album', 'exclude', 'x', 'X')").run();
    db.query("INSERT INTO pensieve_wall_mode (server, mode, set_by, set_at) VALUES ('s2', 'matching', ?, '2026-12-20T10:00:00.000Z')").run(ALEX);
    for (const server of ['primary', 's2']) {
      for (const kind of ['today', 'people']) db.query("INSERT INTO pensieve_sync (server, kind, as_of, payload) VALUES (?, ?, '2026-12-20T10:00:00.000Z', '[]')").run(server, kind);
    }
    removeServer(db, 's2');
    expect(db.query('SELECT server, kind FROM pensieve_sync ORDER BY kind').all()).toEqual([{ server: 'primary', kind: 'people' }, { server: 'primary', kind: 'today' }]);
    expect(await openSecret(db, 'immich:s2')).toBeNull();
    expect(db.query('SELECT server FROM pensieve_wall_sources').all()).toEqual([{ server: 'primary' }]);
    expect(db.query('SELECT server FROM pensieve_wall_mode').all()).toEqual([{ server: 'primary' }]);
    expect(await serverById(db, 's2')).toBeNull();
    expect(await add('Mum again')).toBe('s4');
    expect((await immichServers(db)).map((s) => s.id)).toEqual(['s3', 's4']);
    expect(changes.length).toBe(4);
    editServer(db, 's3', { name: ' Dad’s ' }, ALEX);
    await replaceKey(db, 's3', KEY2, ALEX);
    expect(await serverById(db, 's3')).toMatchObject({ name: 'Dad’s', key: KEY2 });
    expect(changes.length).toBe(6);
    expect((await refusal(() => removeServer(db, 'primary')))?.status).toBe(400);
    expect((await refusal(() => removeServer(db, 's9')))?.status).toBe(404);
    expect((await refusal(() => editServer(db, 's9', { name: 'x' }, ALEX)))?.status).toBe(404);
  });

  test('removeServer deletes its mappings and resets a face chosen on it', async () => {
    expect(await add('Mum')).toBe('s2');
    const PERSON = '22222222-2222-4222-8222-222222222222';
    const people = db.query('INSERT INTO pensieve_people (server, person_id, user_id, immich_name) VALUES (?, ?, ?, ?)');
    people.run('primary', PERSON, userId('Maya'), 'Maya Reed');
    people.run('s2', PERSON, userId('Maya'), 'Maya R');
    const face = db.query('INSERT INTO pensieve_faces (user_id, person_id, names, server) VALUES (?, ?, ?, ?)');
    face.run(userId('Maya'), PERSON, JSON.stringify(['Bean']), 's2'); // a face on s2, with a nickname
    face.run(userId('Nora'), PERSON, '[]', 's2'); // a face on s2 and nothing else
    face.run(userId('Eli'), PERSON, '[]', 'primary'); // a face on primary
    removeServer(db, 's2');
    expect(db.query('SELECT server, person_id FROM pensieve_people').all()).toEqual([{ server: 'primary', person_id: PERSON }]);
    expect(db.query('SELECT user_id, server, person_id, names FROM pensieve_faces ORDER BY user_id').all()).toEqual([
      { user_id: userId('Eli'), server: 'primary', person_id: PERSON, names: '[]' },
      { user_id: userId('Maya'), server: 'primary', person_id: null, names: JSON.stringify(['Bean']) },
    ].sort((a, b) => a.user_id.localeCompare(b.user_id)));
  });

  test('a fifth server (counting .env) is refused', async () => {
    process.env.BURROW_IMMICH_URL = 'http://immich.local:2283';
    process.env.BURROW_IMMICH_KEY = 'env-key';
    await add('Two');
    await add('Three');
    await add('Four');
    const err = await refusal(add('Five'));
    expect(err?.status).toBe(400);
    expect(String(err?.message)).toContain('4');
    expect(serverRows(db).length).toBe(3);
  });

  test('four page servers and then a .env server: immichServers keeps four, .env first', async () => {
    await add('Two');
    await add('Three');
    await add('Four');
    await add('Five');
    expect((await immichServers(db)).map((s) => s.id)).toEqual(['s2', 's3', 's4', 's5']);
    process.env.BURROW_IMMICH_URL = 'http://immich.local:2283';
    process.env.BURROW_IMMICH_KEY = 'env-key';
    expect((await immichServers(db)).map((s) => s.id)).toEqual(['primary', 's2', 's3', 's4']);
    expect(serverRows(db).length).toBe(4);
  });

  test('name over 40 characters, an empty name, a URL with user:pass@, a non-http URL are refused', async () => {
    for (const [name, url] of [
      ['x'.repeat(41), 'http://photos.lan'],
      ['   ', 'http://photos.lan'],
      ['Mum', 'http://user:pass@photos.lan'],
      ['Mum', 'ftp://photos.lan'],
      ['Mum', 'photos.lan'],
      ['Mum', 'http://photos.lan/?a=1'],
      ['Mum', 'http://photos.lan/#x'],
    ]) {
      const err = await refusal(addServer(db, { name: name!, url: url!, key: KEY }, ALEX));
      expect(err?.status, `${name} ${url}`).toBe(400);
      expect(String(err?.message)).not.toContain(KEY);
    }
    expect((await refusal(addServer(db, { name: 'Mum', url: 'http://photos.lan', key: '  ' }, ALEX)))?.status).toBe(400);
    expect(await add('x'.repeat(40))).toBe('s2');
    expect((await refusal(() => editServer(db, 's2', { url: 'http://a:b@photos.lan' }, ALEX)))?.status).toBe(400);
    expect(serverRows(db)).toHaveLength(1);
    expect(db.query('SELECT COUNT(*) AS n FROM connection_secrets').get()).toEqual({ n: 1 });
  });

  test('without BURROW_SECRET_KEY a page server cannot be added', async () => {
    delete process.env.BURROW_SECRET_KEY;
    expect((await refusal(add('Mum')))?.status).toBe(400);
    expect(serverRows(db)).toEqual([]);
  });

  test('an unreadable key leaves the server out of immichServers and reports it in serverRows', async () => {
    process.env.BURROW_IMMICH_URL = 'http://immich.local:2283';
    process.env.BURROW_IMMICH_KEY = 'env-key';
    await add('Mum');
    await add('Dad');
    process.env.BURROW_SECRET_KEY = MASTER_B;
    await replaceKey(db, 's3', KEY2, ALEX);
    expect((await immichServers(db)).map((s) => s.id)).toEqual(['primary', 's3']);
    expect(await serverById(db, 's2')).toBeNull();
    expect(serverRows(db).map((r) => [r.id, r.problem])).toEqual([['s2', 'unreadable'], ['s3', null]]);
    delete process.env.BURROW_SECRET_KEY;
    expect((await immichServers(db)).map((s) => s.id)).toEqual(['primary']);
    expect(serverRows(db).map((r) => r.problem)).toEqual(['unreadable', 'unreadable']);
  });

  test("restore brings servers back keyless; serverRows reports 'no_key'", async () => {
    await add('Mum');
    await add('Dad', 'https://dad.example.com');
    await add('Gone');
    removeServer(db, 's4');
    const files = exportServers(db);
    expect(files.map((f) => f.path)).toEqual([...FILES]);
    const other = openDb(':memory:', allMigrations());
    try {
      seedUsers(other);
      restoreServers(other, files, peopleInDb(other));
      expect(serverRows(other)).toEqual([
        { id: 's2', name: 'Mum', url: 'http://photos.lan:2283', position: 1, problem: 'no_key' },
        { id: 's3', name: 'Dad', url: 'https://dad.example.com', position: 2, problem: 'no_key' },
      ]);
      expect(await immichServers(other)).toEqual([]);
      expect(other.query('SELECT set_by FROM pensieve_servers').all()).toEqual([{ set_by: ALEX }, { set_by: ALEX }]);
      // the sequence came back too: s4 is never reissued
      expect(await addServer(other, { name: 'New', url: 'http://new.lan', key: KEY }, ALEX)).toBe('s5');
      expect(exportServers(other)[0]!.content).not.toBe(files[0]!.content);
      // and through the module's own restore
      const third = openDb(':memory:', allMigrations());
      try {
        seedUsers(third);
        const pensieve = MODULES.find((m) => m.id === 'pensieve')!;
        const all = pensieve.exportContent!(db);
        expect(all.some((f) => f.path === 'pensieve/servers.json')).toBe(true);
        pensieve.restore!(third, all, peopleInDb(third), new (await import('../server/lib/text.ts')).TextNormalization());
        expect(serverRows(third).map((r) => r.id)).toEqual(['s2', 's3']);
      } finally {
        third.close();
      }
      expect(() => restoreServers(other, [{ path: 'pensieve/servers.json', content: '{"last":1,"servers":[{"id":"x"}]}' }], peopleInDb(other)))
        .toThrow(/pensieve\/servers\.json/);
    } finally {
      other.close();
    }
  });

  test('exportServers carries no key', async () => {
    expect(exportServers(db)).toEqual([]);
    await add('Mum');
    await add('Dad', 'https://dad.example.com', KEY2);
    const text = JSON.stringify(exportServers(db));
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(KEY2);
    expect(text).not.toContain('ciphertext');
    const pensieve = MODULES.find((m) => m.id === 'pensieve')!;
    const everything = JSON.stringify(pensieve.exportContent!(db));
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(KEY2);
  });

  test('isPensieveDemo is false once a page server exists', async () => {
    process.env.BURROW_DEMO_MODE = 'on';
    expect(isPensieveDemo(db)).toBe(true);
    await add('Mum');
    expect(isPensieveDemo(db)).toBe(false);
    expect(isPensieveDemo()).toBe(true);
  });
});
