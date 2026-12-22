// House-wide settings (core migration 013, server/house-settings.ts): defaults with no rows, a
// validated and audited Keeper-only PATCH, the settings on /api/session and /api/panel, and a
// house.md export that exists only when a setting was changed and restores exactly.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import {
  HOUSE_DEFAULTS,
  houseSettings,
  houseSettingsExport,
  houseSettingsPatch,
  restoreHouseSettings,
  setHouseSettings,
} from '../server/house-settings.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;
let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'house-settings-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('house')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function cookieFor(app: App, name: string): string {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(raw), userId(name), new Date().toISOString(), '2099-01-01T00:00:00Z');
  return `${COOKIE}=${raw}`;
}

function call(app: App, path: string, cookie: string | null, method = 'GET', body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local' };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return app.fetch(
    new Request(`http://burrow.local${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
}

describe('the store', () => {
  test('no rows means the defaults, and the table refuses unknown values', () => {
    const db = openDb(':memory:', allMigrations());
    expect(houseSettings(db)).toEqual({ theme: 'wizarding', kids: 'on', pin: 'on' });
    expect(HOUSE_DEFAULTS).toEqual({ theme: 'wizarding', kids: 'on', pin: 'on' });
    expect(() => db.query("INSERT INTO house_settings (key, value) VALUES ('theme', 'narnia')").run()).toThrow();
    expect(() => db.query("INSERT INTO house_settings (key, value) VALUES ('kids', 'maybe')").run()).toThrow();
    expect(() => db.query("INSERT INTO house_settings (key, value) VALUES ('colour', 'red')").run()).toThrow();
    expect(() => db.query("INSERT INTO house_settings (key, value) VALUES ('pin', '1234')").run()).toThrow();
    db.close();
  });

  test('a change writes a row; going back to the default removes it', () => {
    const db = openDb(':memory:', allMigrations());
    expect(setHouseSettings(db, { theme: 'middle-earth', kids: 'off' })).toEqual({ theme: 'middle-earth', kids: 'off', pin: 'on' });
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM house_settings').get()!.n).toBe(2);
    expect(setHouseSettings(db, { theme: 'wizarding' })).toEqual({ theme: 'wizarding', kids: 'off', pin: 'on' });
    expect(db.query<{ key: string }, []>('SELECT key FROM house_settings').all()).toEqual([{ key: 'kids' }]);
    db.close();
  });

  test('a patch holds only known keys with known values, and at least one', () => {
    expect(houseSettingsPatch({ theme: 'middle-earth' })).toEqual({ theme: 'middle-earth' });
    expect(houseSettingsPatch({ kids: 'off', theme: 'wizarding' })).toEqual({ kids: 'off', theme: 'wizarding' });
    expect(houseSettingsPatch({ pin: 'off' })).toEqual({ pin: 'off' });
    for (const bad of [null, [], 'theme', {}, { theme: 'narnia' }, { kids: true }, { pin: 'maybe' }, { colour: 'red' }]) {
      expect(() => houseSettingsPatch(bad)).toThrow();
    }
  });
});

describe('the PIN migration', () => {
  test('keeps every row a house already set, and runs once', () => {
    const path = join(tmp, `${rid('older')}.sqlite`);
    const older = openDb(path, allMigrations());
    older.exec(`DROP TABLE house_settings; DELETE FROM _migrations WHERE name IN ('core/013_house_settings.sql', 'core/017_house_pin.sql');
      ${readFileSync(join(import.meta.dir, '../server/migrations/013_house_settings.sql'), 'utf8')}
      INSERT INTO _migrations (name, applied_at) VALUES ('core/013_house_settings.sql', '2026-12-03T00:00:00Z');
      INSERT INTO house_settings (key, value) VALUES ('theme', 'middle-earth'), ('kids', 'off');`);
    expect(() => older.query("INSERT INTO house_settings (key, value) VALUES ('pin', 'off')").run()).toThrow();
    older.close();
    for (const pin of ['on', 'off'] as const) {
      const db = openDb(path, allMigrations());
      expect(houseSettings(db)).toEqual({ theme: 'middle-earth', kids: 'off', pin });
      setHouseSettings(db, { pin: 'off' });
      db.close();
    }
  });
});

describe('the Keeper\'s Desk route', () => {
  test('a Keeper reads and changes the settings, and each change is audited', async () => {
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    expect(await (await call(app, '/api/admin/house', alex)).json()).toEqual({ theme: 'wizarding', kids: 'on', pin: 'on' });

    const changed = await call(app, '/api/admin/house', alex, 'PATCH', { theme: 'middle-earth' });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ theme: 'middle-earth', kids: 'on', pin: 'on' });
    const audit = app.db
      .query<{ action: string; target: string }, []>("SELECT action, target FROM audit_log WHERE action = 'admin.house.set'")
      .all();
    expect(audit).toEqual([{ action: 'admin.house.set', target: 'house_settings' }]);

    expect((await call(app, '/api/admin/house', alex, 'PATCH', { theme: 'narnia' })).status).toBe(400);
    expect(houseSettings(app.db).theme).toBe('middle-earth');
  });

  test('a member and a stranger cannot read or change them', async () => {
    const app = freshApp();
    const nora = cookieFor(app, 'Nora');
    for (const cookie of [nora, null]) {
      expect([401, 403]).toContain((await call(app, '/api/admin/house', cookie)).status);
      expect([401, 403]).toContain((await call(app, '/api/admin/house', cookie, 'PATCH', { theme: 'middle-earth' })).status);
    }
    expect(houseSettings(app.db)).toEqual(HOUSE_DEFAULTS);
  });

  test('the session and the wall panel carry the settings', async () => {
    const app = freshApp();
    setHouseSettings(app.db, { theme: 'middle-earth' });
    const session = (await (await call(app, '/api/session', cookieFor(app, 'Nora'))).json()) as { house?: unknown };
    expect(session.house).toEqual({ theme: 'middle-earth', kids: 'on', pin: 'on' });
    const panel = (await (await app.fetch(new Request('http://burrow.local/api/panel'), '127.0.0.1')).json()) as { house?: unknown };
    expect(panel.house).toEqual({ theme: 'middle-earth', kids: 'on', pin: 'on' });
  });
});

describe('export and restore', () => {
  test('a house that changed nothing exports no house.md', () => {
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    expect(houseSettingsExport(db)).toBeNull();
    expect(collectExport(db).some((file) => file.path === 'house.md')).toBe(false);
    db.close();
  });

  test('a changed setting exports as house.md and restores exactly', () => {
    const live = openDb(join(tmp, `${rid('live')}.sqlite`), allMigrations());
    seedUsers(live);
    setHouseSettings(live, { theme: 'middle-earth', kids: 'off', pin: 'off' });
    const files = collectExport(live);
    const house = files.find((file) => file.path === 'house.md');
    expect(house?.content).toBe('# House settings\n\n- kids: off\n- pin: off\n- theme: middle-earth\n');
    const manifest = JSON.parse(files.find((file) => file.path === 'manifest.json')!.content!) as { files: string[] };
    expect(manifest.files).toContain('house.md');
    live.close();

    const dir = join(tmp, rid('export'));
    for (const file of files) {
      const path = join(dir, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.bytes ?? file.content ?? '');
    }
    const target = join(tmp, `${rid('restored')}.sqlite`);
    restore(dir, target, join(tmp, rid('restored-media')));
    const restored = openDb(target, allMigrations());
    expect(houseSettings(restored)).toEqual({ theme: 'middle-earth', kids: 'off', pin: 'off' });
    restored.close();
    expect(existsSync(join(dir, 'house.md'))).toBe(true);
    expect(readFileSync(join(dir, 'house.md'), 'utf8')).toBe(house!.content!);
  });

  test('a malformed house.md is refused by name', () => {
    const db = openDb(':memory:', allMigrations());
    for (const bad of [
      '# Settings\n\n- theme: middle-earth\n',
      '# House settings\n\n- theme: narnia\n',
      '# House settings\n\n- colour: red\n',
      '# House settings\n\n- theme: middle-earth\n- theme: wizarding\n',
      '# House settings\n\ntheme = middle-earth\n',
    ]) {
      expect(() => restoreHouseSettings(db, bad)).toThrow(/house\.md/);
    }
    db.close();
  });
});
