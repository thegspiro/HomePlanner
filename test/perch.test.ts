import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { sha256, rid } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { claimOwl, openLetter, sendLetter } from '../server/modules/owlery/index.ts';
import { markSeen, perchFor } from '../server/perch.ts';
import { countOf, NOT_IN_THE_EXPORT } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { GUIDED_TABLES } from './guided-records-fixture.ts';

let tmp: string;
type App = ReturnType<typeof createApp>;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('perch-app')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function freshDb(): DB {
  const db = openDb(join(tmp, `${rid('perch-db')}.sqlite`), allMigrations());
  seedUsers(db);
  return db;
}

function cookieFor(app: App, name: string): string {
  const raw = rid('testsid') + crypto.randomUUID().replaceAll('-', '');
  const at = new Date();
  app.db
    .query(
      'INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    )
    .run(
      sha256(raw),
      userId(name),
      at.toISOString(),
      new Date(at.getTime() + 60_000).toISOString(),
      'perch-test',
    );
  return `${COOKIE}=${raw}`;
}

function bearerFor(
  app: App,
  scopes = 'core:read core:write',
  boundTo: string | null = null,
): string {
  const raw = `bt_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID()
    .replaceAll('-', '')
    .slice(0, 16)}`;
  app.db
    .query(
      `INSERT INTO agent_tokens
         (id, name, token_hash, scopes, user_id, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .run(rid('agent'), 'perch-test', sha256(raw), scopes, boundTo, new Date().toISOString());
  return raw;
}

function req(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-perch-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('the Perch watermark and routes', () => {
  test('the watermark has four named channels and rejects every other one', () => {
    const db = freshDb();
    const at = new Date('2026-07-27T17:00:00.000Z');
    markSeen(db, userId('Nora'), 'prayer', at);
    markSeen(db, userId('Nora'), 'letters', at);
    markSeen(db, userId('Nora'), 'copywork', at);
    markSeen(db, userId('Nora'), 'prayer', new Date(at.getTime() + 1_000));

    expect(
      db
        .query<{ channel: string; seen_at: string }, [string]>(
          'SELECT channel, seen_at FROM bell_seen WHERE user_id = ? ORDER BY channel',
        )
        .all(userId('Nora')),
    ).toEqual([
      { channel: 'copywork', seen_at: at.toISOString() },
      { channel: 'letters', seen_at: at.toISOString() },
      { channel: 'prayer', seen_at: new Date(at.getTime() + 1_000).toISOString() },
    ]);
    expect(() => markSeen(db, userId('Nora'), 'yesterday', at)).toThrow(
      'channel must be prayer, letters, copywork, or devotions',
    );
  });

  test('agents are pinned to their own person, as user sessions already were (ISC-532)', async () => {
    const app = freshApp();
    const noraCookie = cookieFor(app, 'Nora');
    const pinned = await app.fetch(
      req(`/api/perch?user=${encodeURIComponent(userId('Alex'))}`, { cookie: noraCookie }),
    );
    expect(((await pinned.json()) as { prayers: { count: number } }).prayers.count).toBe(0);
    const pinnedWrite = await app.fetch(
      req(`/api/perch/seen?user=${encodeURIComponent(userId('Alex'))}`, {
        method: 'POST',
        cookie: noraCookie,
        body: { channel: 'prayer' },
      }),
    );
    expect(pinnedWrite.status).toBe(200);
    expect(
      app.db
        .query<{ user_id: string }, []>(
          "SELECT user_id FROM bell_seen WHERE channel = 'prayer'",
        )
        .all()
        .map((row) => row.user_id),
    ).toEqual([userId('Nora')]);

    const bearer = bearerFor(app, 'core:read core:write', userId('Nora'));
    expect((await app.fetch(req('/api/perch', { bearer }))).status).toBe(200);
    const named = await app.fetch(
      req(`/api/perch?user=${encodeURIComponent(userId('Nora'))}`, { bearer }),
    );
    expect(named.status).toBe(200);
    const forged = await app.fetch(
      req(`/api/perch?user=${encodeURIComponent(userId('Alex'))}`, { bearer }),
    );
    expect(forged.status).toBe(403);
    const unbound = bearerFor(app);
    expect(
      (await app.fetch(
        req(`/api/perch?user=${encodeURIComponent(userId('Nora'))}`, { bearer: unbound }),
      )).status,
    ).toBe(403);

    const seen = await app.fetch(
      req(`/api/perch/seen?user=${encodeURIComponent(userId('Nora'))}`, {
        method: 'POST',
        bearer,
        body: { channel: 'prayer' },
      }),
    );
    expect(seen.status).toBe(200);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          "SELECT COUNT(*) AS n FROM bell_seen WHERE user_id = ? AND channel = 'prayer'",
        )
        .get(userId('Nora'))!.n,
    ).toBe(1);
  });

  test('read and write scopes are independently enforced', async () => {
    const app = freshApp();
    const target = encodeURIComponent(userId('Nora'));
    const readOnly = bearerFor(app, 'core:read', userId('Nora'));
    const writeOnly = bearerFor(app, 'core:write', userId('Nora'));

    expect((await app.fetch(req(`/api/perch?user=${target}`, { bearer: readOnly }))).status).toBe(
      200,
    );
    expect(
      (
        await app.fetch(
          req(`/api/perch/seen?user=${target}`, {
            method: 'POST',
            bearer: readOnly,
            body: { channel: 'prayer' },
          }),
        )
      ).status,
    ).toBe(403);
    expect((await app.fetch(req(`/api/perch?user=${target}`, { bearer: writeOnly }))).status).toBe(
      403,
    );
    expect(
      (
        await app.fetch(
          req(`/api/perch/seen?user=${target}`, {
            method: 'POST',
            bearer: writeOnly,
            body: { channel: 'prayer' },
          }),
        )
      ).status,
    ).toBe(200);
  });
});

describe('the Perch letter half and schema', () => {
  test('opening one sealed letter drops letters count to zero', () => {
    const db = freshDb();
    const at = new Date('2026-07-27T17:00:00.000Z');
    const sender = userId('Maya');
    const recipient = userId('Nora');
    claimOwl(db, sender, 2, 'Sable');
    const letter = sendLetter(
      db,
      sender,
      { audience: recipient, body_text: 'A note for Nora' },
      new Date(at.getTime() - 10 * 60_000),
      120,
    );

    expect(perchFor(db, recipient, at)).toEqual({
      letters: 1,
      prayers: { count: 0, fresh: false },
      copywork: { count: 0, fresh: false },
      devotions: { count: 0, fresh: false },
    });
    openLetter(db, recipient, letter, at);
    expect(perchFor(db, recipient, at)).toEqual({
      letters: 0,
      prayers: { count: 0, fresh: false },
      copywork: { count: 0, fresh: false },
      devotions: { count: 0, fresh: false },
    });
  });

  test('only delivered unopened personal letters count', () => {
    const db = freshDb();
    const at = new Date('2026-07-27T17:00:00.000Z');
    const sender = userId('Maya');
    const recipient = userId('Nora');
    claimOwl(db, sender, 2, 'Sable');

    const delivered = sendLetter(
      db,
      sender,
      { audience: recipient, body_text: 'landed' },
      new Date(at.getTime() - 10 * 60_000),
      120,
    );
    db.query('UPDATE owlery_letters SET opened_at = ? WHERE id = ?').run(
      at.toISOString(),
      delivered,
    );
    sendLetter(db, sender, { audience: recipient, body_text: 'flying' }, at, 120);
    db.query(
      `INSERT INTO owlery_letters
         (id, sender, audience, body_text, ink_json, stamps_json, voice_media_id,
          voice_seconds, sent_at, deliver_at, opened_at)
       VALUES (?, ?, 'everyone', ?, NULL, NULL, NULL, NULL, ?, ?, NULL)`,
    ).run(
      rid('letter'),
      sender,
      'broadcast',
      new Date(at.getTime() - 60_000).toISOString(),
      new Date(at.getTime() - 30_000).toISOString(),
    );

    expect(perchFor(db, recipient, at).letters).toBe(0);
  });

  test('bell_seen stays explicitly transient while registered module tables remain counted', () => {
    const db = freshDb();
    const columns = db
      .query<{ name: string }, []>('PRAGMA table_info(bell_seen)')
      .all()
      .map((row) => row.name);
    expect(columns).toEqual(['user_id', 'channel', 'seen_at']);

    const tables = db
      .query<{ name: string }, []>(
        `SELECT name FROM sqlite_master
          WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY name`,
      )
      .all()
      .map((row) => row.name);
    expect(tables.length).toBeGreaterThan(0);
    const guidedCounts = countOf(db);
    for (const table of GUIDED_TABLES) {
      expect(tables).toContain(table);
      expect(NOT_IN_THE_EXPORT[table]).toBeUndefined();
      expect(guidedCounts[table]).toBe(db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);
    }
    expect(tables).toEqual([
      '_migrations',
      'agent_tokens',
      'ai_helper',
      'ai_settings',
      'anki_deleted_notes',
      'anki_publication',
      'anki_switch',
      'audit_log',
      'bell_seen',
      'calendar_countdown_hidden',
      'calendar_countdowns',
      'calendar_events',
      'calendar_feeds',
      'calendar_source_people',
      'calendar_sources',
      'calendar_wall_events',
      'calendar_wall_setting',
      'calendar_wall_writes',
      'cards',
      'connection_secrets',
      'deck_members',
      'decks',
      'draft_sets',
      'grocery_dinners',
      'grocery_item_requests',
      'grocery_items',
      'guided_barriers',
      'guided_days',
      'guided_events',
      'guided_passages',
      'guided_sessions',
      'house_settings',
      'login_attempts',
      'map_dog_sightings',
      'map_entities',
      'map_plans',
      'map_rooms',
      'map_spells',
      'media',
      'memory_sets',
      'module_grants',
      'music_hearts',
      'music_home_speakers',
      'music_last_room',
      'music_play_records',
      'music_recents',
      'notes',
      'owlery_care',
      'owlery_letters',
      'owlery_note_sheets',
      'owlery_note_strokes',
      'owlery_owls',
      'owlery_reactions',
      'pensieve_cache',
      'pensieve_faces',
      'pensieve_front',
      'pensieve_people',
      'pensieve_server_seq',
      'pensieve_servers',
      'pensieve_sync',
      'pensieve_wall_mode',
      'pensieve_wall_sources',
      'print_jobs',
      'print_notes',
      'print_people',
      'print_summaries',
      'review_state',
      'reviews',
      'scheduler_params',
      'scheduler_prefs',
      'scriptorium_actions',
      'scriptorium_answers',
      'scriptorium_card_state',
      'scriptorium_cards',
      'scriptorium_deck_members',
      'scriptorium_deck_options',
      'scriptorium_decks',
      'scriptorium_finished_days',
      'scriptorium_meaning_drafts',
      'scriptorium_note_media',
      'scriptorium_notes',
      'scriptorium_params',
      'scriptorium_person_limits',
      'scriptorium_pile_saves',
      'scriptorium_switch',
      'scriptorium_undo',
      'scriptorium_undo_options',
      'scriptorium_undo_state',
      'scriptorium_verses',
      'sessions',
      'tasks_events',
      'tasks_koin',
      'tasks_koin_items',
      'tasks_koin_people',
      'tasks_meta',
      'tasks_pardons',
      'tasks_people',
      'tasks_pin_attempts',
      'tasks_pins',
      'tasks_tasks',
      'tasks_versions',
      'tasks_vikunja',
      'tasks_vikunja_links',
      'tasks_vikunja_projects',
      'tasks_wall_sessions',
      'tasks_zone_girls',
      'tasks_zone_moments',
      'tasks_zone_sessions',
      'tasks_zone_settings',
      'users',
      'verse_state',
      'weather_place',
      'wellness_daily',
    ]);
    expect(NOT_IN_THE_EXPORT.bell_seen).toContain('transient read-position state');
    expect(Object.keys(NOT_IN_THE_EXPORT).length).toBeGreaterThan(0);
    markSeen(db, userId('Nora'), 'prayer');
    expect(
      db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM bell_seen').get()!.n,
    ).toBeGreaterThan(0);
    expect(countOf(db)).not.toHaveProperty('bell_seen');
    const counted = countOf(db);
    expect(NOT_IN_THE_EXPORT.music_recents).toBeTruthy();
    expect(counted).not.toHaveProperty('music_recents');
  });
});

describe('the Perch client contract', () => {
  test('the shell pins placement, disclosure behavior, copy, and polling cadence', () => {
    const app = readFileSync(join(import.meta.dir, '../client/src/App.tsx'), 'utf8');
    const api = readFileSync(join(import.meta.dir, '../client/src/api.ts'), 'utf8');
    const css = readFileSync(join(import.meta.dir, '../client/src/app.css'), 'utf8');
    expect(app.length).toBeGreaterThan(0);
    expect(api.length).toBeGreaterThan(0);
    expect(css.length).toBeGreaterThan(0);

    expect(app.match(/<PerchBell/g)).toHaveLength(2);
    expect(app).toContain('className="perch-desk desk-only"');
    expect(app).toContain('className="perch-touch touch-only"');
    expect(app.indexOf("if (path === '/panel')")).toBeLessThan(app.indexOf('<PerchBell'));
    expect(app.indexOf("if (path === '/review')")).toBeLessThan(app.indexOf('<PerchBell'));
    expect(app).toContain('window.setInterval(refresh, 120_000)');
    expect(app.match(/window\.setInterval/g)).toHaveLength(1);
    expect(app).toContain("go('/owlery')");
    expect(app).toContain('const waiting = letters > 0;');
    expect(app).toContain('1 letter waits in the Owlery');
    expect(app).toContain('${letters} letters wait in the Owlery');
    expect(app).toContain('No new letters.');

    expect(api).toContain("call<Perch>('/api/perch')");
    expect(api).toContain("call<{ ok: true }>('/api/perch/seen'");
    expect(css).toMatch(/\.perch-touch\s*\{[^}]*position:\s*absolute/s);
    expect(css).toMatch(/\.perch-popover\s*\{[^}]*background-color:\s*var\(--surface\)/s);
    const addedSelectors = [...css.matchAll(/(^|\n)(\.perch-[^{\s,]+)/g)].map((m) => m[2]);
    expect(addedSelectors.length).toBeGreaterThan(0);
    expect(addedSelectors.every((selector) => selector!.startsWith('.perch-'))).toBe(true);
  });
});
