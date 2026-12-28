import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, setSecret } from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { sha256, rid } from '../server/lib/ids.ts';
import { storeMedia } from '../server/media.ts';
import type { Letter } from '../client/src/api.ts';
import {
  addInkPoint,
  beginInkGesture,
  beginInkStroke,
  canSendDraft,
  chestPeople,
  composePayload,
  composeRecipients,
  initialAudience,
  letterLayers,
  normalizeInkPoint,
  placeStamp,
  positionedTextAcceptsGrowth,
  recorderCanStart,
  recorderCanRequest,
  recorderCompletionOwns,
  removeStamp,
  moveInkGesture,
  requestRecorderStop,
  voiceCountdown,
  voiceLength,
} from '../client/src/screens/Owlery.tsx';
import type { BurrowModule } from '../server/module.ts';
import {
  allOwls,
  claimOwl,
  openLetter,
  owlAway,
  owlFor,
  owlery,
  readableBy,
  sendLetter,
} from '../server/modules/owlery/index.ts';
import { allMigrations, MODULES, navigation } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { FAMILY, seedUsers, userId } from '../server/seed.ts';

const M = '/api/m/owlery';
let tmp: string;

type App = ReturnType<typeof createApp>;

function freshDb(): DB {
  return openDb(join(tmp, `${rid('owlery')}.sqlite`), allMigrations());
}

function freshApp(): App {
  return createApp(join(tmp, `${rid('owlery-app')}.sqlite`));
}

/** A browser-shaped request: same-origin, JSON body, and one cookie jar. */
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

const call = (app: App, path: string, init: Parameters<typeof req>[1] = {}) =>
  app.fetch(req(`${M}${path}`, init));

/**
 * Open a real cookie session without spending most of this physics suite
 * hashing eight fixture secrets. Actor resolution still reads the real member
 * role and derives the registered module scopes.
 */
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
      'owlery-test',
    );
  return `${COOKIE}=${raw}`;
}

async function signIn(app: App, name: string, secret: string): Promise<string> {
  const res = await app.fetch(
    req('/api/session', {
      method: 'POST',
      body: { username: name.toLowerCase(), secret },
    }),
  );
  expect(res.status).toBe(200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

function household() {
  const app = freshApp();
  seedUsers(app.db);
  return {
    app,
    cookies: Object.fromEntries(FAMILY.map((person) => [person.name, cookieFor(app, person.name)])),
  };
}

function insertMedia(
  db: DB,
  id: string,
  kind: 'audio' | 'image' = 'audio',
  bytes = 1_024,
): void {
  db.query(
    `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).run(
    id,
    kind,
    kind === 'audio' ? 'audio/wav' : 'image/png',
    kind === 'audio' ? 'wav' : 'png',
    bytes,
    `${id}.${kind === 'audio' ? 'wav' : 'png'}`,
    new Date().toISOString(),
  );
}

function rowCount(db: DB, table: string): number {
  return db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-owlery-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('owlery registry and schema', () => {
  test('the registered object has the full contract and filtering it removes its own hooks', () => {
    const registered = MODULES.find((module) => module.id === 'owlery');
    expect(registered).toBe(owlery);
    expect(registered?.title).toBe('The Owlery');
    expect(owlery.nav).toEqual({ label: 'The Owlery', glyph: '✉', href: '/owlery', order: 40 });
    expect(navigation().some((entry) => entry.href === '/owlery')).toBe(true);
    expect(owlery.migrations.map((migration) => migration.name)).toEqual([
      'owlery/001_schema.sql',
      'owlery/002_objects.sql',
      'owlery/003_care.sql',
      'owlery/004_note.sql',
      'owlery/005_reactions.sql',
    ]);
    expect(typeof owlery.widget).toBe('function');
    expect(typeof owlery.panel).toBe('function');
    expect(owlery.exportContent(freshDb()).map((file) => file.path)).toEqual([
      'owlery/letters.md',
      'owlery/letters.json',
      'owlery/owls.json',
      'owlery/care.json',
      'owlery/reactions.json',
    ]);

    expect(
      owlery.routes.map(({ method, path, scope, admin }) => ({ method, path, scope, admin })),
    ).toEqual([
      { method: 'GET', path: '/mailbox', scope: 'owlery:read', admin: undefined },
      { method: 'GET', path: '/outbox', scope: 'owlery:read', admin: undefined },
      { method: 'GET', path: '/chest', scope: 'owlery:read', admin: undefined },
      { method: 'GET', path: '/letters/:id', scope: 'owlery:read', admin: undefined },
      { method: 'GET', path: '/slips', scope: 'owlery:read', admin: undefined },
      { method: 'POST', path: '/letters', scope: 'owlery:write', admin: undefined },
      { method: 'POST', path: '/letters/:id/open', scope: 'owlery:write', admin: undefined },
      { method: 'POST', path: '/letters/:id/reaction', scope: 'owlery:write', admin: undefined },
      { method: 'POST', path: '/reactions/seen', scope: 'owlery:write', admin: undefined },
      { method: 'POST', path: '/owl', scope: 'owlery:write', admin: undefined },
      { method: 'PATCH', path: '/owl/:userId', scope: 'owlery:write', admin: true },
      { method: 'POST', path: '/owl/feed', scope: 'owlery:write', admin: undefined },
      { method: 'POST', path: '/owl/preen', scope: 'owlery:write', admin: undefined },
      { method: 'GET', path: '/owls', scope: 'owlery:read', admin: undefined },
      // The note board's last cleared note, for a parent's phone (run ISA wall-kit F6, ISC-55).
      { method: 'GET', path: '/note', scope: 'owlery:read', admin: true },
      { method: 'POST', path: '/note/restore', scope: 'owlery:write', admin: true },
    ]);

    const without = MODULES.filter((module) => module.id !== 'owlery');
    const filteredDb = openDb(join(tmp, `${rid('without-owlery')}.sqlite`), allMigrations(without));
    expect(navigation(without).some((entry) => entry.href === '/owlery')).toBe(false);
    expect(allMigrations(without).some((migration) => migration.name.startsWith('owlery/'))).toBe(
      false,
    );
    expect(
      without
        .flatMap((module) => module.exportContent(filteredDb))
        .some((file) => file.path === 'owlery/letters.md'),
    ).toBe(false);
    expect(without.some((module) => module.widget === owlery.widget)).toBe(false);
    expect(without.some((module) => module.panel === owlery.panel)).toBe(false);
    expect(
      without
        .flatMap((module) => module.routes)
        .some((route) => owlery.routes.includes(route)),
    ).toBe(false);
  });

  test('schema has the D1 columns, named indexes, checks, and foreign keys', () => {
    const db = freshDb();
    const letterColumns = db
      .query<{ name: string }, []>('PRAGMA table_info(owlery_letters)')
      .all()
      .map((column) => column.name);
    const owlColumns = db
      .query<{ name: string }, []>('PRAGMA table_info(owlery_owls)')
      .all()
      .map((column) => column.name);

    expect(owlColumns).toEqual(['user_id', 'portrait', 'name', 'claimed_at']);
    expect(letterColumns).toEqual([
      'id',
      'sender',
      'audience',
      'body_text',
      'ink_json',
      'stamps_json',
      'voice_media_id',
      'voice_seconds',
      'sent_at',
      'deliver_at',
      'opened_at',
      'objects_json',
    ]);
    expect(letterColumns).not.toContain('reply_to');
    expect(owlColumns).not.toContain('away');

    const indexes = db
      .query<{ name: string }, []>('PRAGMA index_list(owlery_letters)')
      .all()
      .map((index) => index.name);
    expect(indexes).toContain('idx_owlery_letters_audience');
    expect(indexes).toContain('idx_owlery_letters_sender');
    expect(
      db
        .query<{ name: string }, []>('PRAGMA index_info(idx_owlery_letters_audience)')
        .all()
        .map((column) => column.name),
    ).toEqual(['audience', 'deliver_at']);
    expect(
      db
        .query<{ name: string }, []>('PRAGMA index_info(idx_owlery_letters_sender)')
        .all()
        .map((column) => column.name),
    ).toEqual(['sender', 'deliver_at']);

    const owlSql = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'owlery_owls'",
      )
      .get()!.sql;
    const letterSql = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'owlery_letters'",
      )
      .get()!.sql;
    expect(owlSql).toContain('portrait BETWEEN 1 AND 4');
    expect(owlSql).toContain('length(trim(name)) BETWEEN 1 AND 40');
    expect(letterSql).toContain('voice_seconds IS NULL OR voice_seconds <= 60');
    expect(letterSql).toContain(
      'body_text IS NOT NULL OR ink_json IS NOT NULL OR voice_media_id IS NOT NULL',
    );

    const owlForeignKeys = db
      .query<{ from: string; table: string }, []>('PRAGMA foreign_key_list(owlery_owls)')
      .all();
    const letterForeignKeys = db
      .query<{ from: string; table: string }, []>('PRAGMA foreign_key_list(owlery_letters)')
      .all();
    expect(owlForeignKeys).toContainEqual(expect.objectContaining({ from: 'user_id', table: 'users' }));
    expect(letterForeignKeys).toContainEqual(
      expect.objectContaining({ from: 'sender', table: 'users' }),
    );
    expect(letterForeignKeys).toContainEqual(
      expect.objectContaining({ from: 'voice_media_id', table: 'media' }),
    );
  });

  test('a signed-in member reaches the registered mailbox with derived scope', async () => {
    const app = freshApp();
    seedUsers(app.db);
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    const nora = await signIn(app, 'Nora', 'cathedral-4821');

    const res = await call(app, '/mailbox', { cookie: nora });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(
      expect.objectContaining({
        owl: null,
        owl_away: false,
        flights_in: 0,
        sealed: [],
        broadcasts: [],
      }),
    );
  });

  test('an agent carries only its OWN person\'s mailbox (ISC-532)', async () => {
    // This used to assert the opposite in its own title — "agent actors must
    // NAME the person whose mailbox they are carrying" — and an unbound token
    // naming any child got her post. The letters are per-recipient and this
    // module has no isAdmin branch anywhere: nobody reads somebody else's mail.
    const app = freshApp();
    seedUsers(app.db);
    const mint = (name: string, boundTo: string | null): string => {
      const token = 'tok_' + rid('owlery');
      app.db
        .query(
          'INSERT INTO agent_tokens (id, name, token_hash, scopes, user_id, created_at) VALUES (?,?,?,?,?,?)',
        )
        .run(rid('agt'), name, sha256(token), 'owlery:read', boundTo, new Date().toISOString());
      return token;
    };
    const hers = mint('nora owl', userId('Nora'));
    const unbound = mint('owlery reader', null);

    // Her own post, named or not.
    expect((await call(app, '/mailbox', { bearer: hers })).status).toBe(200);
    expect(
      (await call(app, `/mailbox?user=${userId('Nora')}`, { bearer: hers })).status,
    ).toBe(200);
    // Somebody else's, and nobody's.
    const forged = await call(app, `/mailbox?user=${userId('Maya')}`, { bearer: hers });
    expect(forged.status).toBe(403);
    expect(((await forged.json()) as { message: string }).message).toBe(
      'a bound token acts only as its own person',
    );
    expect((await call(app, `/mailbox?user=${userId('Nora')}`, { bearer: unbound })).status)
      .toBe(403);
    expect((await call(app, '/mailbox', { bearer: unbound })).status).toBe(403);
  });
});

describe('owlery flight physics and validation', () => {
  test('an owl is claimed once, with her trimmed name stored once', () => {
    const db = freshDb();
    seedUsers(db);
    const nora = userId('Nora');
    const claimedAt = new Date('2026-07-27T12:00:00.000Z');

    claimOwl(db, nora, 3, '  Juniper  ', claimedAt);
    expect(owlFor(db, nora)).toEqual({ user_id: nora, portrait: 3, name: 'Juniper' });
    expect(allOwls(db).find((owl) => owl.user_id === nora)).toEqual({
      user_id: nora,
      portrait: 3,
      name: 'Juniper',
    });
    expect(() => claimOwl(db, nora, 1, 'Another', claimedAt)).toThrow(
      'already has an owl',
    );
    expect(rowCount(db, 'owlery_owls')).toBe(1);
  });

  test('flight bounds are exact, throttle holds before landing, and lifts at landing', () => {
    const db = freshDb();
    seedUsers(db);
    const maya = userId('Maya');
    const at = new Date('2026-07-27T12:00:00.000Z');
    claimOwl(db, maya, 1, 'Athena', at);

    const first = sendLetter(
      db,
      maya,
      { audience: userId('Leo'), body_text: 'first flight' },
      at,
      120,
    );
    expect(
      db
        .query<{ deliver_at: string }, [string]>(
          'SELECT deliver_at FROM owlery_letters WHERE id = ?',
        )
        .get(first)!.deliver_at,
    ).toBe('2026-07-27T12:02:00.000Z');
    expect(owlAway(db, maya, new Date('2026-07-27T12:01:59.999Z'))).toBe(true);

    expect(() =>
      sendLetter(
        db,
        maya,
        { audience: userId('Nora'), body_text: 'too soon' },
        new Date('2026-07-27T12:01:59.999Z'),
        600,
      ),
    ).toThrow("Athena is still delivering your last letter. You can send another when she's back.");

    const secondAt = new Date('2026-07-27T12:02:00.000Z');
    expect(owlAway(db, maya, secondAt)).toBe(false);
    const second = sendLetter(
      db,
      maya,
      { audience: userId('Nora'), body_text: 'right on landing' },
      secondAt,
      600,
    );
    expect(
      db
        .query<{ deliver_at: string }, [string]>(
          'SELECT deliver_at FROM owlery_letters WHERE id = ?',
        )
        .get(second)!.deliver_at,
    ).toBe('2026-07-27T12:12:00.000Z');
  });

  test('a stamps-only empty letter is refused in an isolated database', () => {
    const db = freshDb();
    seedUsers(db);
    const sender = userId('Eli');
    claimOwl(db, sender, 2, 'Mallow');

    expect(() =>
      sendLetter(db, sender, {
        audience: userId('Maya'),
        body_text: '   ',
        stamps_json: JSON.stringify({ placed: [{ g: '★', slot: 0 }] }),
      }),
    ).toThrow('a letter needs words, a drawing, or a voice');
    expect(rowCount(db, 'owlery_letters')).toBe(0);
  });

  test('voice over sixty seconds is refused in an isolated database', () => {
    const db = freshDb();
    seedUsers(db);
    const sender = userId('Eli');
    claimOwl(db, sender, 4, 'Pip');
    insertMedia(db, 'voice-over-sixty');

    expect(() =>
      sendLetter(db, sender, {
        audience: userId('Maya'),
        voice_media_id: 'voice-over-sixty',
        voice_seconds: 60.001,
      }),
    ).toThrow('voice can be at most 60 seconds');
    expect(rowCount(db, 'owlery_letters')).toBe(0);
  });
});

describe('owlery mailbox and privacy gate', () => {
  test('recipient sees only an anonymous flight before landing, then one sealed letter', async () => {
    const { app, cookies } = household();
    const sender = userId('Maya');
    claimOwl(app.db, sender, 1, 'Athena');
    const id = sendLetter(
      app.db,
      sender,
      {
        audience: userId('Leo'),
        body_text: 'the blue-ribbon personal body',
        ink_json: JSON.stringify({ strokes: [{ p: [[0, 0], [1000, 1000]] }] }),
        stamps_json: JSON.stringify({ placed: [{ g: '✿', slot: 2 }] }),
      },
      new Date(),
      600,
    );

    const beforeRes = await call(app, '/mailbox', { cookie: cookies.Leo });
    expect(beforeRes.status).toBe(200);
    const before = await beforeRes.json();
    expect(before.flights_in).toBe(1);
    expect(before.sealed).toEqual([]);
    const anonymous = JSON.stringify(before);
    expect(anonymous).not.toContain(id);
    expect(anonymous).not.toContain(sender);
    expect(anonymous).not.toContain('the blue-ribbon personal body');
    expect(anonymous).not.toContain('strokes');
    expect(anonymous).not.toContain('placed');
    expect((await call(app, `/letters/${id}`, { cookie: cookies.Leo })).status).toBe(404);

    app.db
      .query('UPDATE owlery_letters SET deliver_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 1_000).toISOString(), id);
    const after = await (await call(app, '/mailbox', { cookie: cookies.Leo })).json();
    expect(after.flights_in).toBe(0);
    expect(after.sealed).toHaveLength(1);
    expect(after.sealed[0]).toEqual(
      expect.objectContaining({
        id,
        sender,
        body_text: 'the blue-ribbon personal body',
        carried_by: 'Athena',
        ink: { strokes: [{ p: [[0, 0], [1000, 1000]] }] },
        stamps: { placed: [{ g: '✿', slot: 2 }] },
      }),
    );
    expect(JSON.stringify(after.sealed)).not.toContain('opened_at');
    expect((await call(app, `/letters/${id}`, { cookie: cookies.Leo })).status).toBe(200);
  });

  test('chest with-person is incoming only while sent is the distinct outgoing filter', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    const maya = userId('Maya');
    const past = new Date(Date.now() - 10 * 60_000);
    claimOwl(app.db, leo, 1, 'Leo Owl');
    claimOwl(app.db, maya, 2, 'Maya Owl');

    const incoming = sendLetter(
      app.db,
      maya,
      { audience: leo, body_text: 'from Maya to Leo' },
      past,
      120,
    );
    const outgoing = sendLetter(
      app.db,
      leo,
      { audience: maya, body_text: 'from Leo to Maya' },
      past,
      120,
    );
    openLetter(app.db, leo, incoming, new Date());

    const withMaya = await (
      await call(app, `/chest?with=${maya}`, { cookie: cookies.Leo })
    ).json();
    expect(withMaya.letters.map((letter: { id: string }) => letter.id)).toEqual([incoming]);

    const sent = await (await call(app, '/chest?with=sent', { cookie: cookies.Leo })).json();
    expect(sent.letters.map((letter: { id: string }) => letter.id)).toEqual([outgoing]);
  });

  test('mailbox landed label and panel broadcast day use the family day around UTC midnight', async () => {
    const viewedAt = new Date('2026-07-27T05:30:00.000Z');
    setSystemTime(viewedAt);
    try {
      const { app, cookies } = household();
      const maya = userId('Maya');
      const nora = userId('Nora');
      const leo = userId('Leo');
      const sentAt = new Date('2026-07-27T04:28:00.000Z');
      claimOwl(app.db, maya, 1, 'Nightjar');
      claimOwl(app.db, nora, 2, 'Moonwing');

      const personal = sendLetter(
        app.db,
        maya,
        { audience: leo, body_text: 'landed before Central midnight' },
        sentAt,
        120,
      );
      sendLetter(
        app.db,
        nora,
        { audience: 'everyone', body_text: 'Central-day broadcast' },
        sentAt,
        120,
      );

      const mailbox = await (await call(app, '/mailbox', { cookie: cookies.Leo })).json();
      expect(
        mailbox.sealed.find((letter: { id: string }) => letter.id === personal)?.landed,
      ).toBe('yesterday');

      const block = (await (await app.fetch(req('/api/panel'))).json()).blocks.owlery;
      expect(
        block.broadcasts.find(
          (letter: { body_text: string }) => letter.body_text === 'Central-day broadcast',
        )?.day,
      ).toBe('2026-07-26');
    } finally {
      setSystemTime();
    }
  });

  test('one aliased gate hides a personal letter from a sister but not its sender or an admin', async () => {
    const { app, cookies } = household();
    const sender = userId('Maya');
    const recipient = userId('Leo');
    claimOwl(app.db, sender, 2, 'Sable');
    const sentAt = new Date(Date.now() - 10 * 60_000);
    const id = sendLetter(
      app.db,
      sender,
      { audience: recipient, body_text: 'for Leo alone' },
      sentAt,
      120,
    );

    expect(readableBy(app.db, userId('Maya'), new Date())).toEqual({
      clause:
        "l.sender=? OR ((l.audience=? OR l.audience='everyone') AND l.deliver_at<=?)",
      params: [userId('Maya'), userId('Maya'), expect.any(String)],
    });
    expect(readableBy(app.db, userId('Alex'), new Date())).toEqual({
      clause: '1 = 1',
      params: [],
    });

    expect((await call(app, `/letters/${id}`, { cookie: cookies.Nora })).status).toBe(404);
    expect((await call(app, `/letters/${id}`, { cookie: cookies.Maya })).status).toBe(200);
    expect((await call(app, `/letters/${id}`, { cookie: cookies.Leo })).status).toBe(200);
    expect((await call(app, `/letters/${id}`, { cookie: cookies.Alex })).status).toBe(200);
  });

  test('opening is recipient-only and idempotent, with opened state visible only to the sender', async () => {
    const { app, cookies } = household();
    const sender = userId('Maya');
    const recipient = userId('Leo');
    claimOwl(app.db, sender, 3, 'Fern');
    const openedAt = new Date();
    const id = sendLetter(
      app.db,
      sender,
      { audience: recipient, body_text: 'a nonempty private keepsake' },
      new Date(openedAt.getTime() - 10 * 60_000),
      120,
    );

    openLetter(app.db, recipient, id, openedAt);
    openLetter(app.db, recipient, id, new Date(openedAt.getTime() + 60 * 60_000));
    expect(
      app.db
        .query<{ opened_at: string }, [string]>(
          'SELECT opened_at FROM owlery_letters WHERE id = ?',
        )
        .get(id)!.opened_at,
    ).toBe(openedAt.toISOString());
    expect(() => openLetter(app.db, userId('Maya'), id, openedAt)).toThrow('no such letter');

    for (const [name, cookie] of [
      ['Maya', cookies.Maya],
      ['Leo', cookies.Leo],
      ['Alex', cookies.Alex],
    ] as const) {
      const res = await call(app, `/letters/${id}`, { cookie });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.body_text).toBe('a nonempty private keepsake');
      expect(JSON.stringify(body)).not.toContain('opened_at');
      if (name === 'Maya') {
        expect(body.opened).toBe(true);
        expect(body.opened_day).toBe('today');
      } else {
        expect(body).not.toHaveProperty('opened');
        expect(body).not.toHaveProperty('opened_day');
      }
    }
  });

  test('outbox statuses, filtering, ordering, and opened privacy follow sender truth', async () => {
    const viewedAt = new Date('2026-07-27T18:00:00.000Z');
    setSystemTime(viewedAt);
    try {
      const { app, cookies } = household();
      const maya = userId('Maya');
      const leo = userId('Leo');
      const nora = userId('Nora');
      const eli = userId('Eli');
      claimOwl(app.db, maya, 1, 'Fern');
      claimOwl(app.db, nora, 2, 'Tansy');

      const mayaPersonal = sendLetter(
        app.db,
        maya,
        { audience: leo, body_text: 'Maya sent this herself' },
        new Date(viewedAt.getTime() - 8 * 60_000),
        120,
      );
      const noraPersonal = sendLetter(
        app.db,
        nora,
        { audience: eli, body_text: 'Nora sent this herself' },
        new Date(viewedAt.getTime() - 10 * 60_000),
        120,
      );
      const broadcast = sendLetter(
        app.db,
        nora,
        { audience: 'everyone', body_text: 'Everyone gets this' },
        new Date(viewedAt.getTime() - 6 * 60_000),
        120,
      );
      app.db
        .query('UPDATE owlery_letters SET opened_at = ? WHERE id = ?')
        .run(viewedAt.toISOString(), broadcast);
      const flying = sendLetter(
        app.db,
        nora,
        { audience: leo, body_text: 'Still in the sky' },
        new Date(viewedAt.getTime() - 60_000),
        600,
      );

      const before = await (await call(app, '/outbox', { cookie: cookies.Maya })).json();
      expect(before.letters).toHaveLength(1);
      expect(before.letters[0]).toEqual(
        expect.objectContaining({
          id: mayaPersonal,
          status: 'landed',
          landed: 'today',
          opened: false,
          opened_day: null,
        }),
      );

      expect((await call(app, `/letters/${mayaPersonal}/open`, {
        method: 'POST',
        cookie: cookies.Leo,
      })).status).toBe(200);
      const after = await (await call(app, '/outbox', { cookie: cookies.Maya })).json();
      expect(after.letters[0]).toEqual(
        expect.objectContaining({
          id: mayaPersonal,
          status: 'opened',
          opened: true,
          opened_day: 'today',
        }),
      );

      setSystemTime(new Date('2026-07-28T18:00:00.000Z'));
      app.db
        .query('UPDATE sessions SET expires_at = ?')
        .run(new Date('2026-07-28T19:00:00.000Z').toISOString());
      const nextDay = await (await call(app, '/outbox', { cookie: cookies.Maya })).json();
      expect(nextDay.letters[0].opened_day).toBe('yesterday');
      setSystemTime(viewedAt);

      const noraOutbox = await (await call(app, '/outbox', { cookie: cookies.Nora })).json();
      expect(noraOutbox.letters.map((letter: { id: string }) => letter.id)).toEqual([
        flying,
        broadcast,
        noraPersonal,
      ]);
      const flyingRow = noraOutbox.letters.find(
        (letter: { id: string }) => letter.id === flying,
      );
      expect(flyingRow).toEqual(
        expect.objectContaining({ status: 'flying', opened: false, opened_day: null }),
      );
      expect(flyingRow).not.toHaveProperty('landed');
      const everyone = noraOutbox.letters.find(
        (letter: { id: string }) => letter.id === broadcast,
      );
      expect(everyone).toEqual(expect.objectContaining({ status: 'everyone', landed: 'today' }));
      expect(everyone).not.toHaveProperty('opened');
      expect(everyone).not.toHaveProperty('opened_day');
      const noraPersonalBefore = noraOutbox.letters.find(
        (letter: { id: string }) => letter.id === noraPersonal,
      );
      expect(noraPersonalBefore).toEqual(
        expect.objectContaining({
          status: 'landed',
          opened: false,
          opened_day: null,
          landed: 'today',
        }),
      );

      expect((await call(app, `/letters/${noraPersonal}/open`, {
        method: 'POST',
        cookie: cookies.Eli,
      })).status).toBe(200);
      const noraAfterOpen = await (
        await call(app, '/outbox', { cookie: cookies.Nora })
      ).json();
      expect(
        noraAfterOpen.letters.find(
          (letter: { id: string }) => letter.id === noraPersonal,
        ),
      ).toEqual(
        expect.objectContaining({
          status: 'opened',
          opened: true,
          opened_day: 'today',
        }),
      );

      const toEli = await (
        await call(app, `/outbox?to=${encodeURIComponent(eli)}`, { cookie: cookies.Nora })
      ).json();
      expect(toEli.letters.map((letter: { id: string }) => letter.id)).toEqual([noraPersonal]);

      const nonSenderAdmin = await (
        await call(app, `/letters/${noraPersonal}`, { cookie: cookies.Alex })
      ).json();
      expect(nonSenderAdmin).not.toHaveProperty('opened');
      expect(nonSenderAdmin).not.toHaveProperty('opened_day');
      const adminChest = await (
        await call(app, '/chest', { cookie: cookies.Alex })
      ).json();
      expect(adminChest.letters.length).toBeGreaterThan(0);
      expect(adminChest.letters.map((letter: { id: string }) => letter.id)).toContain(broadcast);
      expect(adminChest.letters.map((letter: { id: string }) => letter.id)).not.toContain(
        noraPersonal,
      );
      const adminOutbox = await (
        await call(app, '/outbox', { cookie: cookies.Alex })
      ).json();
      expect(adminOutbox.letters).toEqual([]);

      const responseBodies: unknown[] = [
        before,
        after,
        nextDay,
        noraOutbox,
        noraAfterOpen,
        toEli,
        nonSenderAdmin,
        await (await call(app, '/mailbox', { cookie: cookies.Leo })).json(),
        adminChest,
        adminOutbox,
      ];
      expect(responseBodies.length).toBeGreaterThan(0);
      for (const body of responseBodies) {
        expect(JSON.stringify(body)).not.toContain('opened_at');
      }
    } finally {
      setSystemTime();
    }
  });

  test('a delivered broadcast is readable by all eight and appears in every mailbox', async () => {
    const { app, cookies } = household();
    const sender = userId('Nora');
    claimOwl(app.db, sender, 4, 'Tansy');
    const id = sendLetter(
      app.db,
      sender,
      { audience: 'everyone', body_text: 'cocoa in the kitchen' },
      new Date(Date.now() - 10 * 60_000),
      120,
    );

    for (const person of FAMILY) {
      const letter = await call(app, `/letters/${id}`, { cookie: cookies[person.name] });
      expect(letter.status).toBe(200);
      expect((await letter.json()).body_text).toBe('cocoa in the kitchen');

      const mailbox = await (await call(app, '/mailbox', { cookie: cookies[person.name] })).json();
      expect(mailbox.broadcasts.map((row: { id: string }) => row.id)).toContain(id);
    }
  });
});

describe('owlery public panel, widget, and audits', () => {
  test('panel publishes a real broadcast and anonymous flight destinations, never personal content', async () => {
    const { app } = household();
    const privateSender = userId('Maya');
    const broadcaster = userId('Nora');
    claimOwl(app.db, privateSender, 1, 'Private Owl');
    claimOwl(app.db, broadcaster, 2, 'Broadcaster Owl');
    insertMedia(app.db, 'private-voice-media-id');

    const privateId = sendLetter(
      app.db,
      privateSender,
      {
        audience: userId('Leo'),
        body_text: 'PERSONAL-CONTENT-MUST-STAY-OFF-THE-WALL',
        ink_json: JSON.stringify({ strokes: [{ p: [[111, 222], [333, 444]] }] }),
        stamps_json: JSON.stringify({ placed: [{ g: '♕', slot: 3 }] }),
        voice_media_id: 'private-voice-media-id',
        voice_seconds: 12,
      },
      new Date(),
      600,
    );
    const broadcastId = sendLetter(
      app.db,
      broadcaster,
      {
        audience: 'everyone',
        body_text: 'BROADCAST-CONTENT-BELONGS-ON-THE-WALL',
        ink_json: JSON.stringify({ strokes: [{ p: [[9, 9], [10, 10]] }] }),
        stamps_json: JSON.stringify({ placed: [{ g: '☀', slot: 0 }] }),
      },
      new Date(Date.now() - 10 * 60_000),
      120,
    );

    const res = await app.fetch(req('/api/panel'));
    expect(res.status).toBe(200);
    const block = (await res.json()).blocks.owlery as {
      flights: { to: string }[];
      broadcasts: Record<string, unknown>[];
    };
    expect(block.flights.length).toBeGreaterThan(0);
    expect(block.flights).toContainEqual({ to: 'Leo' });
    expect(block.flights.every((flight) => Object.keys(flight).join(',') === 'to')).toBe(true);
    expect(block.broadcasts).toHaveLength(1);
    expect(block.broadcasts[0]).toEqual({
      sender: 'Nora',
      body_text: 'BROADCAST-CONTENT-BELONGS-ON-THE-WALL',
      ink: { strokes: [{ p: [[9, 9], [10, 10]] }] },
      stamps: { placed: [{ g: '☀', slot: 0 }] },
      carried_by: 'Broadcaster Owl',
      day: expect.any(String),
    });

    const publicJson = JSON.stringify(block);
    expect(publicJson).toContain('BROADCAST-CONTENT-BELONGS-ON-THE-WALL');
    expect(publicJson).not.toContain(broadcastId);
    expect(publicJson).not.toContain(privateId);
    expect(publicJson).not.toContain('PERSONAL-CONTENT-MUST-STAY-OFF-THE-WALL');
    expect(publicJson).not.toContain('private-voice-media-id');
    expect(publicJson).not.toContain(privateSender);
    expect(publicJson).not.toContain('Maya');
    expect(publicJson).not.toContain('"voice"');
  });

  test('widget counts only delivered unopened personal letters in a mixed mailbox', () => {
    const db = freshDb();
    seedUsers(db);
    const leo = userId('Leo');
    const past = new Date(Date.now() - 10 * 60_000);

    for (const [name, portrait] of [
      ['Maya', 1],
      ['Nora', 2],
      ['Eli', 3],
      ['Sam', 4],
    ] as const) {
      claimOwl(db, userId(name), portrait, `${name} Owl`);
    }

    sendLetter(db, userId('Maya'), { audience: leo, body_text: 'sealed' }, past, 120);
    const opened = sendLetter(
      db,
      userId('Nora'),
      { audience: leo, body_text: 'opened' },
      past,
      120,
    );
    sendLetter(
      db,
      userId('Eli'),
      { audience: leo, body_text: 'still flying' },
      new Date(),
      600,
    );
    sendLetter(
      db,
      userId('Sam'),
      { audience: 'everyone', body_text: 'broadcast' },
      past,
      120,
    );
    openLetter(db, leo, opened, new Date());

    expect(owlery.widget({ db, userId: leo, today: new Date() })).toEqual({ sealed: 1 });
  });

  test('all four mutating routes write their exact audit actions at runtime', async () => {
    const { app, cookies } = household();
    const before = rowCount(app.db, 'audit_log');

    expect(
      (
        await call(app, '/owl', {
          method: 'POST',
          cookie: cookies.Maya,
          body: { portrait: 1, name: 'Athena' },
        })
      ).status,
    ).toBe(200);
    const send = await call(app, '/letters', {
      method: 'POST',
      cookie: cookies.Maya,
      body: { audience: userId('Leo'), body_text: 'route audit letter' },
    });
    expect(send.status).toBe(200);
    const id = (await send.json()).id as string;
    app.db
      .query('UPDATE owlery_letters SET deliver_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 1_000).toISOString(), id);

    expect(
      (
        await call(app, `/letters/${id}/open`, {
          method: 'POST',
          cookie: cookies.Leo,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(app, `/owl/${userId('Maya')}`, {
          method: 'PATCH',
          cookie: cookies.Alex,
          body: { portrait: 2, name: 'Athena II' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(app, `/owl/${userId('Maya')}`, {
          method: 'PATCH',
          cookie: cookies.Nora,
          body: { name: 'Nope' },
        })
      ).status,
    ).toBe(403);

    const actions = app.db
      .query<{ action: string }, [number]>(
        'SELECT action FROM audit_log WHERE id > ? ORDER BY id',
      )
      .all(before)
      .map((row) => row.action);
    expect(actions).toEqual([
      'owlery.owl.claim',
      'owlery.letter.send',
      'owlery.letter.open',
      'owlery.owl.edit',
    ]);
  });
});

describe('owlery export and restore', () => {
  test('the durable chest restores opened state, layered letters, owls, and voice bytes', async () => {
    if (process.env.BURROW_OWLERY_EXPORT_CHILD !== '1') {
      const child = Bun.spawn(
        [process.execPath, 'test', join(import.meta.dir, 'owlery.test.ts')],
        {
          cwd: join(import.meta.dir, '..'),
          env: {
            ...process.env,
            BURROW_MEDIA: join(tmp, rid('owlery-source-media')),
            BURROW_OWLERY_EXPORT_CHILD: '1',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      if (exitCode !== 0) throw new Error(`isolated Owlery test failed\n${stdout}\n${stderr}`);
      expect(exitCode).toBe(0);
      return;
    }

    const db = freshDb();
    seedUsers(db);
    const sentAt = new Date('2026-07-27T15:00:00.000Z');
    const landedAt = new Date('2026-07-27T15:03:00.000Z');
    const voiceBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
    ]);

    try {
      const maya = userId('Maya');
      const nora = userId('Nora');
      const eli = userId('Eli');
      const sam = userId('Sam');
      const leo = userId('Leo');
      claimOwl(db, maya, 1, 'Athena', sentAt);
      claimOwl(db, nora, 2, 'Pippin', sentAt);
      claimOwl(db, eli, 3, 'Juniper', sentAt);
      claimOwl(db, sam, 4, 'Thistle', sentAt);
      db.query(
        `INSERT INTO owlery_care (user_id, fed_at, preened_at, feeds, preens)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        maya,
        '2026-07-27T15:02:30.000Z',
        '2026-07-27T15:02:45.000Z',
        2,
        3,
      );

      const voice = await storeMedia(
        db,
        new File([voiceBytes], 'keepsake.wav', { type: 'audio/wav' }),
        maya,
      );
      const openedId = sendLetter(
        db,
        maya,
        {
          audience: leo,
          body_text: 'Keep this voice with the letter.',
          voice_media_id: voice.id,
          voice_seconds: 7,
        },
        sentAt,
        120,
      );
      openLetter(db, leo, openedId, landedAt);
      const unopenedId = sendLetter(
        db,
        nora,
        { audience: leo, body_text: 'Still under its seal.' },
        sentAt,
        120,
      );
      const broadcastId = sendLetter(
        db,
        eli,
        {
          audience: 'everyone',
          ink_json: JSON.stringify({ strokes: [{ p: [[10, 20], [30, 40]] }] }),
        },
        sentAt,
        120,
      );
      const sharedVoiceId = sendLetter(
        db,
        sam,
        {
          audience: userId('Maya'),
          voice_media_id: voice.id,
          voice_seconds: 7,
        },
        sentAt,
        120,
      );

      const moduleFiles = owlery.exportContent(db);
      expect(moduleFiles.map((file) => file.path)).toEqual([
        'owlery/letters.md',
        'owlery/letters.json',
        'owlery/owls.json',
        'owlery/care.json',
        `owlery/media/${voice.id}.wav`,
        'owlery/reactions.json',
      ]);
      const lettersContent = moduleFiles.find(
        (file) => file.path === 'owlery/letters.json',
      )!.content!;
      expect(lettersContent).not.toContain('opened_at');
      const letters = JSON.parse(lettersContent) as {
        id: string;
        opened: boolean;
        voice_media_id: string | null;
      }[];
      expect(letters.find((letter) => letter.id === openedId)).toEqual(
        expect.objectContaining({ opened: true, voice_media_id: voice.id }),
      );
      expect(letters.find((letter) => letter.id === unopenedId)).toEqual(
        expect.objectContaining({ opened: false }),
      );
      expect(letters.find((letter) => letter.id === broadcastId)).toEqual(
        expect.objectContaining({ opened: false }),
      );
      expect(letters.find((letter) => letter.id === sharedVoiceId)).toEqual(
        expect.objectContaining({ opened: false, voice_media_id: voice.id }),
      );
      expect(moduleFiles.find((file) => file.path === 'owlery/letters.md')!.content).toContain(
        '(a drawing)',
      );
      expect(moduleFiles.find((file) => file.path === 'owlery/letters.md')!.content).toContain(
        '(her voice, 7s)',
      );
      expect(
        moduleFiles.find((file) => file.path === `owlery/media/${voice.id}.wav`)!.bytes,
      ).toEqual(voiceBytes);

      const exportDir = join(tmp, rid('owlery-export'));
      writeExport(db, exportDir);
      expect(existsSync(join(exportDir, 'owlery', 'letters.json'))).toBe(true);
      expect(existsSync(join(exportDir, 'owlery', 'care.json'))).toBe(true);
      expect(existsSync(join(exportDir, 'owlery', 'media', `${voice.id}.wav`))).toBe(true);

      const before = {
        owls: rowCount(db, 'owlery_owls'),
        care: rowCount(db, 'owlery_care'),
        letters: rowCount(db, 'owlery_letters'),
        media: rowCount(db, 'media'),
      };
      const target = join(tmp, `${rid('owlery-restored')}.sqlite`);
      const restoredMediaDir = join(tmp, rid('owlery-restored-media'));
      const after = restore(exportDir, target, restoredMediaDir);
      expect(after.owlery_owls).toBe(before.owls);
      expect(after.owlery_care).toBe(before.care);
      expect(after.owlery_letters).toBe(before.letters);
      expect(after.media).toBe(before.media);

      const restored = openDb(target, allMigrations());
      try {
        expect(
          restored
            .query<
              {
                fed_at: string | null;
                preened_at: string | null;
                feeds: number;
                preens: number;
              },
              [string]
            >(
              'SELECT fed_at, preened_at, feeds, preens FROM owlery_care WHERE user_id = ?',
            )
            .get(maya),
        ).toEqual({
          fed_at: '2026-07-27T15:02:30.000Z',
          preened_at: '2026-07-27T15:02:45.000Z',
          feeds: 2,
          preens: 3,
        });
        expect(
          restored
            .query<{ user_id: string }, [string]>(
              'SELECT user_id FROM owlery_care WHERE user_id = ?',
            )
            .get(nora),
        ).toBeNull();
        expect(
          restored
            .query<{ opened_at: string; deliver_at: string }, [string]>(
              'SELECT opened_at, deliver_at FROM owlery_letters WHERE id = ?',
            )
            .get(openedId),
        ).toEqual(expect.objectContaining({ opened_at: expect.any(String) }));
        const opened = restored
          .query<{ opened_at: string; deliver_at: string }, [string]>(
            'SELECT opened_at, deliver_at FROM owlery_letters WHERE id = ?',
          )
          .get(openedId)!;
        expect(opened.opened_at).toBe(opened.deliver_at);
        expect(
          restored
            .query<{ opened_at: string | null }, [string]>(
              'SELECT opened_at FROM owlery_letters WHERE id = ?',
            )
            .get(unopenedId)!.opened_at,
        ).toBeNull();
        expect(
          restored
            .query<{ ink_json: string }, [string]>(
              'SELECT ink_json FROM owlery_letters WHERE id = ?',
            )
            .get(broadcastId)!.ink_json,
        ).toBe(JSON.stringify({ strokes: [{ p: [[10, 20], [30, 40]] }] }));
        expect(
          restored
            .query<{ voice_media_id: string }, [string]>(
              'SELECT voice_media_id FROM owlery_letters WHERE id = ?',
            )
            .get(openedId)!.voice_media_id,
        ).toBe(voice.id);
        expect(
          restored
            .query<{ kind: string; ext: string }, [string]>(
              'SELECT kind, ext FROM media WHERE id = ?',
            )
            .get(voice.id),
        ).toEqual({ kind: 'audio', ext: 'wav' });
        expect(readFileSync(join(restoredMediaDir, `${voice.id}.wav`))).toEqual(
          Buffer.from(voiceBytes),
        );
      } finally {
        restored.close();
      }
    } finally {
      db.close();
    }
  });
});

// Keep the import live: the registry contract must expose this exact type, not
// a test-only lookalike with a narrower surface.
const _moduleContract: BurrowModule = owlery;
void _moduleContract;

describe('owlery client surface contract', () => {
  const client = (path: string) =>
    readFileSync(join(import.meta.dir, '..', 'client', 'src', path), 'utf8');

  test('drawing-only and voice-only letters retain every renderable layer', () => {
    const base: Letter = {
      id: 'ow-layered',
      sender: userId('Eli'),
      audience: 'everyone',
      body_text: null,
      ink: null,
      stamps: null,
      voice: null,
      carried_by: 'Petal',
      sent_at: '2026-07-27T12:00:00.000Z',
      deliver_at: '2026-07-27T12:02:00.000Z',
    };
    const drawingOnly: Letter = {
      ...base,
      ink: { strokes: [{ p: [[0, 1000], [500, 250], [1000, 0]] }] },
      stamps: { placed: [{ g: '✿', slot: 2 }] },
    };
    const voiceOnly: Letter = {
      ...base,
      id: 'ow-voice',
      sender: userId('Eli'),
      carried_by: 'Pip',
      voice: { media_id: 'media-voice', seconds: 7 },
    };

    expect(letterLayers(drawingOnly)).toEqual({
      text: null,
      inkLines: ['0,1000 500,250 1000,0'],
      stamps: [{ g: '✿', slot: 2 }],
      voice: null,
    });
    expect(letterLayers(voiceOnly)).toEqual({
      text: null,
      inkLines: [],
      stamps: [],
      voice: { media_id: 'media-voice', seconds: 7 },
    });
  });

  test('voice duration copy is padded from a non-negative whole-second total', () => {
    expect(voiceLength(7.2)).toBe('0:07');
    expect(voiceLength(-3)).toBe('0:00');
    expect(voiceLength(60)).toBe('1:00');
  });

  test('compose recipients exclude the sender, add Everyone, and accept only a valid reply', () => {
    const people = [
      {
        id: 'me',
        name: 'Nora',
        username: 'nora',
        glyph: '🐈',
        role: 'member' as const,
        auth_kind: 'password' as const,
      },
      {
        id: 'maya',
        name: 'Maya',
        username: 'maya',
        glyph: '🦊',
        role: 'member' as const,
        auth_kind: 'password' as const,
      },
    ];

    expect(composeRecipients(people, 'me')).toEqual([
      { id: 'maya', name: 'Maya', glyph: '🦊' },
      { id: 'everyone', name: 'Everyone', glyph: '❧' },
    ]);
    expect(initialAudience(people, 'me', 'maya')).toBe('maya');
    expect(initialAudience(people, 'me', 'everyone')).toBe('everyone');
    expect(initialAudience(people, 'me', 'me')).toBe('');
    expect(initialAudience(people, 'me', 'not-in-the-house')).toBe('');
    expect(initialAudience(people, 'me', null)).toBe('');
  });

  test('finger ink is normalized to integer 0..1000 coordinates and refuses a 100 KiB overflow', () => {
    expect(
      normalizeInkPoint(
        { left: 10, top: 20, width: 200, height: 100 },
        { clientX: 110.4, clientY: 45.6 },
      ),
    ).toEqual([502, 256]);
    expect(
      normalizeInkPoint(
        { left: 10, top: 20, width: 200, height: 100 },
        { clientX: -50, clientY: 500 },
      ),
    ).toEqual([0, 1000]);

    const started = beginInkStroke([], [0, 1]);
    expect(started).toEqual([{ p: [[0, 1]] }]);
    expect(addInkPoint(started, [1000, 999])).toEqual([{ p: [[0, 1], [1000, 999]] }]);

    const oversized = [
      { p: Array.from({ length: 12_000 }, (_, index) => [index % 1001, index % 1001] as [number, number]) },
    ];
    expect(new TextEncoder().encode(JSON.stringify({ strokes: oversized })).byteLength).toBeGreaterThan(
      100 * 1024,
    );
    expect(beginInkStroke(oversized, [1, 1])).toBe(oversized);
    expect(addInkPoint(oversized, [1, 1])).toBe(oversized);
  });

  test('a cap-rejected pointer-down cannot append its move to the previous stroke', () => {
    const nearLimit = [
      {
        p: Array.from({ length: 17_062 }, () => [0, 0] as [number, number]),
      },
    ];
    expect(
      new TextEncoder().encode(JSON.stringify({ strokes: nearLimit })).byteLength,
    ).toBe(102_393);

    const rejected = beginInkGesture(nearLimit, [1, 1]);
    expect(rejected).toEqual({ strokes: nearLimit, accepted: false });
    expect(moveInkGesture(rejected, [1, 1])).toBe(rejected);
    expect(
      new TextEncoder().encode(JSON.stringify({ strokes: rejected.strokes })).byteLength,
    ).toBe(102_393);

    const nextGesture = beginInkGesture([], [2, 2]);
    expect(nextGesture.accepted).toBe(true);
    expect(moveInkGesture(nextGesture, [3, 3]).strokes).toEqual([
      { p: [[2, 2], [3, 3]] },
    ]);
  });

  test('a duplicate normalized ink move is a no-op that keeps the gesture alive', () => {
    const started = beginInkGesture([], [500, 500]);
    const duplicate = moveInkGesture(started, [500, 500]);

    expect(duplicate).toEqual({
      strokes: [{ p: [[500, 500]] }],
      accepted: true,
    });
    expect(moveInkGesture(duplicate, [525, 500])).toEqual({
      strokes: [{ p: [[500, 500], [525, 500]] }],
      accepted: true,
    });
  });

  test('stamps fill the lowest free corner, stop at four, and are removable by slot', () => {
    let stamps = placeStamp([], '★');
    stamps = placeStamp(stamps, '❤');
    stamps = placeStamp(stamps, '✿');
    stamps = placeStamp(stamps, '☀');
    expect(stamps).toEqual([
      { g: '★', slot: 0 },
      { g: '❤', slot: 1 },
      { g: '✿', slot: 2 },
      { g: '☀', slot: 3 },
    ]);
    expect(placeStamp(stamps, '♕')).toBe(stamps);
    expect(removeStamp(stamps, 1)).toEqual([
      { g: '★', slot: 0 },
      { g: '✿', slot: 2 },
      { g: '☀', slot: 3 },
    ]);
    expect(placeStamp(removeStamp(stamps, 1), '✦')).toEqual([
      { g: '★', slot: 0 },
      { g: '✿', slot: 2 },
      { g: '☀', slot: 3 },
      { g: '✦', slot: 1 },
    ]);
  });

  test('send eligibility ignores stamps alone and payloads omit every absent optional field', () => {
    const stamp = { g: '★', slot: 0 };
    const voice = { media_id: 'voice-id', seconds: 12 };

    expect(canSendDraft('', 'words', [], [], null)).toBe(false);
    expect(canSendDraft('maya', '   ', [], [stamp], null)).toBe(false);
    expect(canSendDraft('maya', 'words', [], [], null)).toBe(true);
    expect(canSendDraft('maya', '', [{ p: [[1, 2]] }], [], null)).toBe(true);
    expect(canSendDraft('maya', '', [], [], voice)).toBe(true);

    expect(composePayload('maya', '  hello there  ', [], [], null)).toEqual({
      audience: 'maya',
      body_text: 'hello there',
    });
    expect(composePayload('everyone', '', [{ p: [[1, 2], [3, 4]] }], [stamp], voice)).toEqual({
      audience: 'everyone',
      ink_json: '{"strokes":[{"p":[[1,2],[3,4]]}]}',
      stamps_json: '{"placed":[{"g":"★","slot":0}]}',
      voice_media_id: 'voice-id',
      voice_seconds: 12,
    });
  });

  test('voice warns with a final-ten-second countdown and reaches a hard zero at sixty', () => {
    expect(voiceCountdown(49)).toBeNull();
    expect(voiceCountdown(50)).toBe('0:10');
    expect(voiceCountdown(59)).toBe('0:01');
    expect(voiceCountdown(60)).toBe('0:00');
    expect(voiceCountdown(75)).toBe('0:00');
  });

  test('recorder stop is idempotent and stale completion never owns a newer capture', () => {
    const recording = {
      generation: 7,
      phase: 'recording' as const,
      discarded: false,
    };
    const firstDiscard = requestRecorderStop(recording, true);
    expect(firstDiscard).toEqual({
      lifecycle: { generation: 7, phase: 'stopping', discarded: true },
      shouldStop: true,
    });

    const repeatedDiscard = requestRecorderStop(firstDiscard.lifecycle, true);
    expect(repeatedDiscard).toEqual({
      lifecycle: { generation: 7, phase: 'stopping', discarded: true },
      shouldStop: false,
    });
    expect(recorderCanStart(firstDiscard.lifecycle)).toBe(false);
    expect(recorderCanStart(repeatedDiscard.lifecycle)).toBe(false);
    expect(recorderCompletionOwns(7, 7)).toBe(true);
    expect(recorderCompletionOwns(8, 7)).toBe(false);
    expect(recorderCompletionOwns(null, 7)).toBe(false);
  });

  test('permission requests are single-flight and positioned text cannot escape its parchment', () => {
    expect(recorderCanRequest(false, false, null)).toBe(true);
    expect(recorderCanRequest(true, false, null)).toBe(false);
    expect(recorderCanRequest(false, true, null)).toBe(false);
    expect(
      recorderCanRequest(false, false, {
        generation: 1,
        phase: 'stopping',
        discarded: true,
      }),
    ).toBe(false);
    expect(positionedTextAcceptsGrowth('words', 40, 200, 240)).toBe(true);
    expect(positionedTextAcceptsGrowth('words', 40, 201, 240)).toBe(false);
  });

  test('the additive client API exposes D5 types and every Owlery route', () => {
    const source = client('api.ts');

    for (const typeName of [
      'Owl',
      'LetterStamp',
      'InkStroke',
      'Letter',
      'Mailbox',
      'OutboxLetter',
      'OwleryWidget',
    ]) {
      expect(source).toContain(`export type ${typeName}`);
    }
    expect(source).toContain('owlery?: OwleryWidget');
    expect(source).toContain("call<Mailbox>('/api/m/owlery/mailbox')");
    expect(source).toContain('call<{ letters: OutboxLetter[]; new_reactions?: string }>(');
    expect(source).toContain('`/api/m/owlery/outbox${');
    expect(source).toContain('call<{ letters: Letter[] }>(');
    expect(source).toContain('`/api/m/owlery/chest${');
    expect(source).toContain('`/api/m/owlery/letters/${id}`');
    expect(source).toContain("call<{ id: string }>('/api/m/owlery/letters'");
    expect(source).toContain('`/api/m/owlery/letters/${id}/open`');
    expect(source).toContain("call<{ owl: Owl }>('/api/m/owlery/owl'");
    expect(source).toContain("call<{ owls: Owl[] }>('/api/m/owlery/owls')");
    expect(source.match(/async uploadMedia\(/g)).toHaveLength(1);
  });

  test('the Owlery screen binds mailbox truth, exact copy, claim mutation, and four inline portraits', () => {
    const source = client('screens/Owlery.tsx');

    for (const binding of [
      'api.mailbox()',
      'mailbox.owl_away',
      'mailbox.flying_to',
      'mailbox.flights_in',
      'mailbox.sealed',
      'mailbox.broadcasts',
      'mailbox.chest_count',
      'api.outbox()',
      'api.claimOwl',
    ]) {
      expect(source).toContain(binding);
    }
    for (const copy of [
      'Home.',
      'Ready to take a letter.',
      'Away',
      ', taking your letter to',
      'A letter is on its way to you…',
      "You'll see who it's from when it arrives.",
      'New letters',
      'Open the letter',
      'To everyone',
      '✒ Send a letter',
      "You can send another letter once {mailbox.owl.name} is back.",
      'Sent letters ·',
      'On its way to everyone…',
      'On its way to ${',
      'Delivered ${letter.landed}',
      'not opened yet',
      'Opened ',
      'Sent to everyone',
      'Choose your owl',
      'What is her name?',
      "She delivers every letter you send. You can't change her later.",
      'Choose this owl ❧',
      'After this, you can write letters to anyone in the house.',
    ]) {
      expect(source).toContain(copy);
    }
    expect(source).not.toContain(
      'No one can see when you read a letter — not even the one who sent it.',
    );
    for (const copiedPath of [
      'M16 34 q0 -22 16 -22',
      'M15 35 q0 -23 17 -23',
      'M17 35 q-2 -21 15 -23',
      'M21 29 q3.5 3.5 7 0',
    ]) {
      expect(source).toContain(copiedPath);
    }
    expect(source).not.toContain('<use ');
    expect(source).toContain('disabled={mailbox.owl_away}');
    expect(source).toContain("setView('mailbox')");
    expect(source).toContain('letterLayers(letter)');
    expect(source).toContain('<polyline');
    expect(source).toContain('<audio');
    expect(source).toContain('controls');
    expect(source).toContain('`/api/media/${layers.voice.media_id}`');
    expect(source).toContain('className="ow-voiceblock"');
    expect(source).toContain("aria-label={`Play ${from}'s voice`}");
    expect(source).toContain('Send a letter');
    expect(source).toContain('A letter');
    expect(source).toContain('Saved letters');
    expect(source).toContain('← back');
  });

  test('App wires /owlery and the phase CSS stays isolated under ow- selectors', () => {
    const app = client('App.tsx');
    const css = client('app.css');

    expect(app).toContain("import { Owlery } from './screens/Owlery.tsx'");
    expect(app).toContain("path === '/owlery'");
    expect(app).toContain('<Owlery me={me} />');

    for (const selector of [
      '.ow-owlrow',
      '.ow-ring',
      '.ow-flight',
      '.ow-post',
      '.ow-bcast',
      '.ow-wax',
    ]) {
      expect(css).toContain(selector);
    }
    expect(css).toContain('@keyframes ow-bob');
    expect(css).toContain('@media (min-width: 900px)');
  });

  test('Owlery CSS preserves the approved surface and action hierarchy', () => {
    const css = client('app.css');

    expect(css).toContain('.ow-secondary-actions');
    expect(css).toMatch(
      /\.ow-outbox-status\s*\{[^}]*color:\s*var\(--ink-2\)[^}]*font-family:\s*var\(--hand\)/s,
    );
    expect(css).toMatch(
      /\.ow-back:focus-visible\s*\{[^}]*outline:[^;}]*var\(--on-accent\)[^}]*\}/s,
    );
    expect(css).toMatch(
      /\.ow-seal-button:focus-visible[\s\S]*?\{[^}]*outline:[^;}]*var\(--accent\)[^}]*\}/,
    );
    expect(css).toMatch(
      /\.ow-seal-button\s*\{[^}]*border:[^;}]*var\(--accent\)[^}]*color:\s*var\(--accent-ink\)/s,
    );
    expect(css).toMatch(
      /\.ow-send\s*\{[^}]*border:[^;}]*var\(--accent\)[^}]*box-shadow:\s*var\(--shadow\)/s,
    );
    expect(css).toMatch(
      /\.ow-chest-button\s*\{[^}]*background-color:\s*transparent[^}]*color:\s*var\(--on-bg-2\)[^}]*border[^;}]*var\(--on-bg-3\)/s,
    );
    expect(css).toMatch(
      /\.ow-claim\s*\{[^}]*background-color:\s*var\(--surface\)[^}]*background-image:\s*none/s,
    );
    expect(css).toMatch(
      /\.ow-claim \.field\s*\{[^}]*margin-top:\s*0[^}]*padding:\s*11px 12px[^}]*background-color:\s*var\(--surface-2\)[^}]*border:\s*1px solid var\(--line-soft\)/s,
    );
    expect(css).toMatch(
      /\.ow-voicepill\s*\{[^}]*display:\s*inline-flex[^}]*align-items:\s*center[^}]*gap:\s*8px[^}]*border:[^;}]*var\(--gold-ink\)[^}]*border-radius:\s*999px[^}]*padding:\s*7px 13px/s,
    );
  });

  test('the compose view owns the layered card, send lifecycle, and complete recorder cleanup', () => {
    const source = client('screens/Owlery.tsx');
    const css = client('app.css');

    for (const copy of [
      'Who is it for?',
      '✎ Write',
      '✏ Draw',
      '✪ Stamp',
      '🎙 Voice',
      '🎙 Your recording ·',
      'Mommy and Daddy can read every letter.',
      'Otherwise, only the people you send it to can.',
      'Send with',
      'Delivery takes 2 to 10 minutes.',
    ]) {
      expect(source).toContain(copy);
    }
    for (const stamp of ['★', '❤', '✿', '☀', '♕', '✦']) {
      expect(source).toContain(stamp);
    }

    expect(source).toContain('<ComposeView');
    expect(source).toContain('onPointerDown');
    expect(source).toContain('onPointerMove');
    expect(source).toContain('onPointerUp');
    expect(source).toContain('onLostPointerCapture={endInk}');
    expect(source).toContain('onKeyDown={keyInk}');
    expect(source).toContain('className="ow-inkwrap"');
    expect(source).toContain('function inkPoint(event: ReactPointerEvent<HTMLDivElement>)');
    expect(source).toContain('function keyInk(event: ReactKeyboardEvent<HTMLDivElement>)');
    expect(source).not.toContain('ReactPointerEvent<SVGSVGElement>');
    expect(source).not.toContain('ReactKeyboardEvent<SVGSVGElement>');
    const inkWrap = source.match(/<div\s+className="ow-inkwrap"[^>]*>/)?.[0] ?? '';
    expect(inkWrap).not.toBe('');
    for (const interaction of [
      'role="application"',
      'aria-label="Letter drawing. Press Enter to start or finish, then use arrow keys to draw."',
      "tabIndex={tool === 'draw' && !draftLocked ? 0 : -1}",
      'onPointerDown={startInk}',
      'onPointerMove={moveInk}',
      'onPointerUp={endInk}',
      'onPointerCancel={endInk}',
      'onLostPointerCapture={endInk}',
      'onKeyDown={keyInk}',
    ]) {
      expect(inkWrap).toContain(interaction);
    }
    const inkSvg = source.match(/<svg\s+className="ow-ink ow-inkpad"[^>]*>/)?.[0] ?? '';
    expect(inkSvg).not.toBe('');
    expect(inkSvg).toContain('aria-hidden="true"');
    for (const interaction of [
      'role=',
      'aria-label=',
      'tabIndex=',
      'onPointer',
      'onLostPointerCapture=',
      'onKeyDown=',
    ]) {
      expect(inkSvg).not.toContain(interaction);
    }
    expect(source).toContain("event.key === 'Enter'");
    expect(source).toContain('ArrowLeft: [-25, 0]');
    expect(source).toContain(
      'const accepted = inkGestureAcceptedRef.current;\n    setStrokes((current) => {',
    );
    expect(source).toContain('{ strokes: current, accepted },');
    expect(source).not.toContain(
      '{ strokes: current, accepted: inkGestureAcceptedRef.current },',
    );
    expect(source).toContain('setPointerCapture');
    expect(source).toContain('viewBox="0 0 1000 1000"');
    expect(source).toContain('api.sendLetter(');
    expect(source).toMatch(/await api\.sendLetter\([\s\S]*?await api\.mailbox\(\)/);
    expect(source).toContain("navigator.mediaDevices.getUserMedia({ audio: true })");
    expect(source).toContain('new MediaRecorder(');
    expect(source).toContain('api.uploadMedia(');
    expect(source).toContain('60_000');
    expect(source).toContain('.getTracks().forEach');
    expect(source).toContain('clearInterval(');
    expect(source).toContain('clearTimeout(');
    expect(source).toContain('mountedRef.current = true;');
    expect(source).toContain('letterSentRef.current');
    expect(source).toContain('sentAwaitingMailbox');
    expect(source).toContain('Reload the Owlery');
    expect(source).toContain('Your letter was sent, but the Owlery did not reload.');
    expect(source).toContain('if (!positionedTextAcceptsGrowth(');
    expect(source).not.toContain('scrollHeight > event.currentTarget.clientHeight');
    expect(source).toContain('This letter is full. Send it, or take something off first.');
    expect(source).toContain('requestingVoice');
    expect(source).toContain('Asking for the microphone…');
    expect(source).toContain('your microphone did not open — please ask a grown-up to check it');
    expect(source).toContain('const draftLocked = pending || sentAwaitingMailbox;');
    expect(source).toContain("tabIndex={tool === 'write' && !draftLocked ? 0 : -1}");
    expect(source).toContain("tabIndex={tool === 'draw' && !draftLocked ? 0 : -1}");
    expect(source).toContain('disabled={draftLocked || stamps.length >= 10}');
    expect(source).toContain('disabled={disabled || requesting || uploading}');
    expect(source).toContain('requesting={requestingVoice}');
    expect(source).toContain('uploading={uploadingVoice}');
    expect(source.match(/disabled=\{draftLocked\}/g)?.length ?? 0).toBeGreaterThanOrEqual(8);
    expect(source.match(/if \(draftLocked\) return;/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
    expect(source).not.toContain('disabled={sentAwaitingMailbox}');
    expect(source).not.toContain('!sentAwaitingMailbox ? 0 : -1');
    expect(source).toContain('className="ow-pressed ow-compose-stamp ow-positioned-stamp"');
    expect(source).toContain("aria-label={`Remove ${stamp.g} stamp`}");
    expect(source).toContain("She'll be home when the letter is delivered.");
    expect(source).toContain('You can send your next one then.');
    expect(css).toMatch(
      /\.ow-inkwrap\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0[^}]*z-index:\s*2[^}]*pointer-events:\s*none/s,
    );
    expect(css).toMatch(
      /\.ow-tool-draw \.ow-inkwrap\s*\{[^}]*pointer-events:\s*auto[^}]*touch-action:\s*none[^}]*cursor:\s*crosshair/s,
    );
    expect(css).toMatch(
      /\.ow-inkwrap:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)[^}]*outline-offset:\s*-2px/s,
    );
    expect(css).not.toMatch(/\.ow-inkpad[^}]*touch-action/s);
    expect(css).not.toMatch(/\.ow-tool-draw \.ow-inkpad/);
    expect(css).toMatch(/\.ow-letter-text\s*\{[^}]*font-family:\s*var\(--hand\)/s);
    expect(css).toMatch(/\.ow-letter-text\s*\{[^}]*overflow:\s*hidden/s);
    expect(css).toMatch(/\.ow-tools\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(css).toMatch(/\.ow-voicepill\s*\{[^}]*flex-wrap:\s*wrap/s);
    expect(css).toContain('.ow-tray');
    expect(css).toContain('.ow-chip');
  });

  test('chest people are roster-ordered senders with letters, excluding me and absent people', () => {
    const people = [
      {
        id: 'me',
        name: 'Nora',
        username: 'nora',
        glyph: '🐈',
        role: 'member' as const,
        auth_kind: 'password' as const,
      },
      {
        id: 'maya',
        name: 'Maya',
        username: 'maya',
        glyph: '🦊',
        role: 'member' as const,
        auth_kind: 'password' as const,
      },
      {
        id: 'leo',
        name: 'Leo',
        username: 'leo',
        glyph: '🦡',
        role: 'member' as const,
        auth_kind: 'password' as const,
      },
    ];
    const letter = (sender: string): Letter => ({
      id: `ow-${sender}`,
      sender,
      audience: 'me',
      body_text: 'hello',
      ink: null,
      stamps: null,
      voice: null,
      carried_by: `${sender}'s owl`,
      sent_at: '2026-07-27T12:00:00.000Z',
      deliver_at: '2026-07-27T12:02:00.000Z',
    });

    expect(chestPeople([letter('leo'), letter('me'), letter('leo')], people, 'me')).toEqual([
      people[2],
    ]);
    expect(chestPeople([letter('maya'), letter('leo')], people, 'me')).toEqual([
      people[1],
      people[2],
    ]);
  });

  test('the seal and chest views use server truth, every layer, voice playback, and reply addressing', () => {
    const source = client('screens/Owlery.tsx');

    for (const copy of [
      'For ',
      'from ',
      'brought by',
      'Open the letter ❧',
      'will be able to see that you opened it.',
      'Delivered by',
      'Write back ❧',
      'This letter is kept in your saved letters.',
      'Saved letters',
      'All',
      'From Mommy & Daddy',
      'Sent by you',
      'They are kept for good.',
    ]) {
      expect(source).toContain(copy);
    }
    expect(source).toContain('await api.openLetter(letter.id)');
    expect(source).toMatch(
      /await api\.openLetter\(letter\.id\)[\s\S]*?api\.letter\(letter\.id\)[\s\S]*?api\.mailbox\(\)/,
    );
    expect(source).toContain('api.chest()');
    expect(source).toContain('api.chest(nextFilter)');
    expect(source).toContain('<LayeredLetter');
    expect(source).toContain('<audio');
    expect(source).toContain('controls');
    expect(source).toContain("setReplyTo(letter.sender)");
    expect(source).toContain("setView('compose')");
    expect(source).not.toContain('reply_to');
    expect(source).not.toContain('deleteLetter');
    expect(source).not.toContain('method: \'DELETE\'');
  });

  test('Home and the public panel render only truthful Owlery state in their approved positions', () => {
    const apiSource = client('api.ts');
    const home = client('screens/Home.tsx');
    // The 1920x1080 wall (run ISA burrow-wall-command-center) draws the post
    // behind THE DAY: WallDay.tsx is where the old Panel's post section lives.
    const panel = client('wall/views/WallDay.tsx');
    const contract = client('wall/contract.ts');

    expect(apiSource).toContain('export type OwleryPanelBlock');
    expect(apiSource).toContain('owlery?: OwleryPanelBlock');

    // Since the 2026-09-26 redesign Home draws the Owlery as one line of the day
    // plan: present only while a letter is sealed for this person, and never
    // "done", because reading is private and no payload says a letter was opened.
    const plan = client('home-plan.ts');
    expect(home).toContain('planDay({ role: me.role, userId: me.id, widgets');
    expect(plan).toContain('lettersLine(widgets.owlery)');
    expect(plan).toContain('if (!widget || widget.sealed <= 0) return {};');
    expect(plan).toContain("one ? 'A letter is waiting for you' : `${widget.sealed} letters are waiting for you`");
    expect(plan).not.toMatch(/letters[^\n]*done:/);
    expect(plan).not.toContain('opened_at');

    expect(panel).toContain('<WallPost key="post" post={blocks.owlery} />,');
    expect(panel).toContain('>Letters<');
    expect(panel).toContain('A letter is on its way to {flight.to}…');
    expect(panel).toContain('post.broadcasts.map');
    expect(panel).toContain('<LayeredLetter');
    expect(panel).toContain('Only letters to everyone show here. The rest are private.');
    // Its approved position: one tap from the home board, behind THE DAY; since 2026-11-22 the home board also
    // carries the family's note from this block (run ISA wall-kit F6, mockup beats-1-home).
    expect(contract).toContain("owlery: ['home', 'day'],");
    expect(panel.indexOf('className="ow-panel-post"')).toBeGreaterThan(-1);
    expect(panel).not.toContain('/api/media/');
    expect(panel).not.toContain('<audio');
  });

  test('the remaining Owlery CSS covers the envelope, chest, and panel with the right ink scales', () => {
    const css = client('app.css');

    for (const selector of [
      '.ow-env',
      '.ow-flap',
      '.ow-open-letter',
      '.ow-chest',
      '.ow-chest-card',
      '.ow-filter',
      '.ow-panel-post',
      '.ow-panel-flight',
      '.ow-panel-broadcasts',
    ]) {
      expect(css).toContain(selector);
    }
    expect(css).toMatch(
      /\.ow-env\s*\{[^}]*background-color:\s*var\(--surface\)[^}]*color:\s*var\(--ink\)/s,
    );
    expect(css).toMatch(
      /\.ow-panel-post\s*\{[^}]*color:\s*var\(--on-bg-2\)/s,
    );
    expect(css).toMatch(
      /\.ow-chest-card\s*\{[^}]*background-color:\s*var\(--surface\)[^}]*color:\s*var\(--ink\)/s,
    );
  });
});
