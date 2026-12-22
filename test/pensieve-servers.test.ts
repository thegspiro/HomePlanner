// The Immich server registry (server/modules/pensieve/servers.ts): the `.env` server is `primary`, page servers are
// rows `s2`, `s3`, … never reused, at most four in all; their keys are sealed in connection_secrets under
// `immich:<id>`. A server whose key cannot be read drops out of immichServers and is reported in serverRows; a
// restore brings servers back keyless, and the export never carries a key.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { openDb, type DB } from '../server/db.ts';
import { isPensieveDemo } from '../server/demo/index.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import {
  addServer, editServer, editServerWithKey, exportServers, FILES, immichServers, MAX_SERVERS, MOVED_WHILE_SAVING, onServersChanged, PRIMARY_SERVER, removeServer,
  replaceKey, restoreServers, serverById, serverParam, serverRows,
} from '../server/modules/pensieve/servers.ts';
import { isServerId } from '../server/modules/pensieve/server-id.ts';
import { testImmich } from '../server/connections.ts';
import { statusOf } from '../server/modules/pensieve/sync.ts';
import { restoreWall } from '../server/modules/pensieve/wall-sources.ts';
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

describe("a server's key and address always travel together", () => {
  const OLD = 'http://old.lan:2283';
  const NEW = 'http://new.lan:2283';

  /** Holds the next `crypto.subtle.decrypt` until `release()`: the moment a read is mid-decrypt, made to last. */
  function holdNextDecrypt(): { held: Promise<void>; release: () => void; restore: () => void } {
    const subtle = crypto.subtle as unknown as { decrypt: (...args: unknown[]) => Promise<ArrayBuffer> };
    const original = subtle.decrypt;
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held = new Promise<void>((resolve) => (started = resolve));
    let first = true;
    const spy = spyOn(subtle, 'decrypt').mockImplementation(async (...args: unknown[]) => {
      if (first) {
        first = false;
        started();
        await gate;
      }
      return original.apply(crypto.subtle, args);
    });
    return { held, release, restore: () => spy.mockRestore() };
  }

  test('a new address and key landing while immichServers decrypts never pair the old address with the new key', async () => {
    const first = await add('First', 'http://first.lan', KEY);
    const second = await add('Second', OLD, KEY);
    const hold = holdNextDecrypt();
    try {
      const reading = immichServers(db);
      await hold.held; // the first server's key is being opened; the second's row was read before this
      await editServerWithKey(db, second, { url: NEW, key: KEY2 }, ALEX);
      hold.release();
      const got = await reading;
      expect(got.find((s) => s.id === first)).toEqual({ id: first, name: 'First', source: 'page', base: 'http://first.lan/api', key: KEY });
      const s = got.find((x) => x.id === second);
      // never the old address with the new key; here the read came after the edit, so it is the new pair
      expect(s && `${s.base}|${s.key}`).toBe(`${NEW}/api|${KEY2}`);
    } finally {
      hold.restore();
    }
  });

  test('an edit landing while a server\'s own key is opened is read again, never mixed', async () => {
    const id = await add('Mum', OLD, KEY);
    const hold = holdNextDecrypt();
    try {
      const reading = immichServers(db);
      await hold.held; // this server's old key is being opened
      await editServerWithKey(db, id, { url: NEW, key: KEY2 }, ALEX);
      hold.release();
      const got = await reading;
      expect(got.map((s) => `${s.base}|${s.key}`)).toEqual([`${NEW}/api|${KEY2}`]);
    } finally {
      hold.restore();
    }
  });

  test('a key replaced while serverById decrypts never travels with an address it was not entered for', async () => {
    const id = await add('Mum', OLD, KEY);
    const reading = serverById(db, id);
    await editServerWithKey(db, id, { url: NEW, key: KEY2 }, ALEX);
    const s = await reading;
    expect(s === null || `${s.base}|${s.key}` === `${OLD}/api|${KEY}` || `${s.base}|${s.key}` === `${NEW}/api|${KEY2}`).toBe(true);
  });

  /** Holds the next `crypto.subtle.encrypt` until `release()`: a write mid-encrypt, made to last. */
  function holdNextEncrypt(): { release: () => void; restore: () => void } {
    const subtle = crypto.subtle as unknown as { encrypt: (...args: unknown[]) => Promise<ArrayBuffer> };
    const original = subtle.encrypt;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const spy = spyOn(subtle, 'encrypt').mockImplementation(async (...args: unknown[]) => {
      if (first) {
        first = false;
        await gate;
      }
      return original.apply(crypto.subtle, args);
    });
    return { release, restore: () => spy.mockRestore() };
  }

  test('a server moved to a new origin while addServer encrypts never gets the added key beside the new address', async () => {
    await add('Warm', 'http://warm.lan:2283', KEY); // the derived keys are cached, so the held encrypt is addServer's own
    const hold = holdNextEncrypt();
    try {
      const adding = refusal(add('Family', 'http://family.lan:2283', 'FAMILY-KEY-xxxxxxxx'));
      await Promise.resolve();
      const id = serverRows(db).find((r) => r.name === 'Family')!.id;
      const moving = editServerWithKey(db, id, { url: 'http://elsewhere.lan:2283', key: KEY2 }, ALEX);
      await moving; // the move lands first; released together, the two encrypts could finish in either order
      hold.release();
      expect((await adding)?.message).toBe(MOVED_WHILE_SAVING);
      const s = (await immichServers(db)).find((x) => x.id === id);
      expect(s && `${s.base}|${s.key}`).toBe(`http://elsewhere.lan:2283/api|${KEY2}`);
    } finally {
      hold.restore();
    }
  });

  test('replaceKey refuses when its server moves to a new origin while the key is encrypted', async () => {
    const id = await add('Mum', OLD, KEY);
    const hold = holdNextEncrypt();
    try {
      const replacing = refusal(replaceKey(db, id, 'REPLACED-KEY-zzzzzzzz', ALEX));
      await Promise.resolve();
      const moving = editServerWithKey(db, id, { url: NEW, key: KEY2 }, ALEX);
      await moving; // the move lands first; released together, the two encrypts could finish in either order
      hold.release();
      const refused = await replacing;
      expect(refused?.status).toBe(400);
      expect(refused?.message).toBe(MOVED_WHILE_SAVING);
      expect(await serverById(db, id)).toEqual({ id, name: 'Mum', source: 'page', base: `${NEW}/api`, key: KEY2 });
    } finally {
      hold.restore();
    }
  });

  const secretRow = (id: string) => db.query('SELECT id FROM connection_secrets WHERE id = ?').get(`immich:${id}`);

  test('replaceKey racing removeServer is refused as not found and leaves no key behind', async () => {
    const id = await add('Mum');
    const replacing = refusal(replaceKey(db, id, KEY2, ALEX));
    removeServer(db, id);
    expect((await replacing)?.status).toBe(404);
    expect(secretRow(id)).toBeNull();
  });

  test('editServerWithKey racing removeServer is refused as not found and leaves no key behind', async () => {
    const id = await add('Mum');
    const editing = refusal(editServerWithKey(db, id, { url: NEW, key: KEY2 }, ALEX));
    removeServer(db, id);
    expect((await editing)?.status).toBe(404);
    expect(secretRow(id)).toBeNull();
    expect(db.query('SELECT id FROM pensieve_servers').all()).toEqual([]);
  });

  test('addServer racing removeServer leaves no key behind', async () => {
    const adding = refusal(add('Mum'));
    await Promise.resolve();
    for (const r of serverRows(db)) removeServer(db, r.id);
    await adding;
    expect(db.query("SELECT id FROM connection_secrets WHERE id LIKE 'immich:%'").all()).toEqual([]);
  });

  test('replaceKey and editServerWithKey still work', async () => {
    const id = await add('Mum', OLD, KEY);
    await replaceKey(db, id, KEY2, ALEX);
    expect(await serverById(db, id)).toEqual({ id, name: 'Mum', source: 'page', base: `${OLD}/api`, key: KEY2 });
    await editServerWithKey(db, id, { name: 'Mum 2', url: NEW, key: KEY }, ALEX);
    expect(await serverById(db, id)).toEqual({ id, name: 'Mum 2', source: 'page', base: `${NEW}/api`, key: KEY });
    expect((await refusal(replaceKey(db, 's99', KEY, ALEX)))?.status).toBe(404);
    expect((await refusal(editServerWithKey(db, 's99', { key: KEY }, ALEX)))?.status).toBe(404);
  });

  test('Test with a stored key never sends a key to an address its server moved from while the key was opened', async () => {
    const id = await add('Mum', OLD, KEY);
    const sent: { url: string; key: string | null }[] = [];
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: Request | string | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      sent.push({ url: req.url, key: req.headers.get('x-api-key') });
      return new Response('{}', { status: 401 });
    }) as typeof fetch);
    const hold = holdNextDecrypt();
    try {
      const testing = refusal(testImmich(db, { url: OLD, server: id }));
      await hold.held; // the origin check has passed against the old address; the key is being opened
      await editServerWithKey(db, id, { url: NEW, key: KEY2 }, ALEX);
      hold.release();
      const refused = await testing;
      expect(sent.filter((r) => r.key === KEY2 && new URL(r.url).origin === new URL(OLD).origin)).toEqual([]);
      expect(sent).toEqual([]);
      expect(refused?.status).toBe(400);
    } finally {
      hold.restore();
      fetchSpy.mockRestore();
    }
  });
});

describe('one server-id rule', () => {
  test('isServerId and serverParam agree: primary, or s and one to nine digits', () => {
    for (const ok of ['primary', 's2', 's0', 's123456789']) {
      expect(isServerId(ok)).toBe(true);
      expect(serverParam(ok)).toBe(ok);
    }
    for (const bad of ['s', 's1234567890', 'S2', 's2x', ' s2', 'primary2', 2, null, undefined]) {
      expect(isServerId(bad)).toBe(false);
      expect(serverParam(bad)).toBeNull();
    }
  });

  const serversFile = (id: string) => [{
    path: 'pensieve/servers.json',
    content: JSON.stringify({ last: 2, servers: [{ id, name: 'Mum', url: 'http://photos.lan', position: 1, set_by: 'alex', set_at: '2026-12-20T10:00:00.000Z' }] }),
  }];

  test('restoreServers refuses an id every URL refuses', () => {
    expect(() => restoreServers(db, serversFile('s1234567890'), peopleInDb(db))).toThrow(/no valid id/);
    expect(() => restoreServers(db, serversFile('primary'), peopleInDb(db))).toThrow(/no valid id/);
    expect(db.query('SELECT id FROM pensieve_servers').all()).toEqual([]);
  });

  test('restoreWall refuses a server id every URL refuses', () => {
    const content = JSON.stringify({ servers: { s1234567890: { mode: 'all', set_by: 'alex', set_at: '2026-12-20T10:00:00.000Z', picks: [] } } });
    expect(() => db.transaction(() => restoreWall(db, [{ path: 'pensieve/wall.json', content }], peopleInDb(db)))()).toThrow(/malformed/);
  });

  test('the table refuses an id that is not s and digits', () => {
    for (const bad of ['s2x', 's', 's1234567890']) {
      expect(() => db.query("INSERT INTO pensieve_servers (id, name, url, position, set_by, set_at) VALUES (?, 'M', 'http://a.lan', 1, ?, 'x')").run(bad, ALEX))
        .toThrow();
    }
  });
});

describe('the status in demo mode', () => {
  test('a demo house whose only server is a keyless page server reads not_connected', () => {
    process.env.BURROW_DEMO_MODE = 'on';
    db.query("INSERT INTO pensieve_servers (id, name, url, position, set_by, set_at) VALUES ('s2', 'Mum', 'http://a.lan', 1, ?, '2026-12-20T10:00:00.000Z')").run(ALEX);
    expect(statusOf(db, null, Date.now())).toBe('not_connected');
  });
});
