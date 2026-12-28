import { afterAll, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { sha256, rid } from '../server/lib/ids.ts';
import {
  claimOwl,
  owlery,
  sendLetter,
  serializeLetter,
  type LetterRow,
} from '../server/modules/owlery/index.ts';
import { allMigrations } from '../server/modules/index.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { composePayload } from '../client/src/screens/Owlery.tsx';

const LIVE_COPY = '/tmp/sample-user/code/burrow/var/live-copy-20260803.sqlite';
const FIXED_NOW = new Date('2026-08-03T18:00:00.000Z');
const M = '/api/m/owlery';
let tmp: string;

type App = ReturnType<typeof createApp>;

function request(path: string, cookie: string): Request {
  return new Request(`http://burrow.local${path}`, {
    headers: {
      cookie,
      host: 'burrow.local',
      origin: 'http://burrow.local',
    },
  });
}

function cookieFor(app: App, person: string): string {
  const raw = rid('sid') + crypto.randomUUID().replaceAll('-', '');
  app.db
    .query(
      'INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    )
    .run(
      sha256(raw),
      userId(person),
      FIXED_NOW.toISOString(),
      new Date(FIXED_NOW.getTime() + 60_000).toISOString(),
      'owlery-objects-test',
    );
  return `${COOKIE}=${raw}`;
}

function freshDb(): DB {
  return openDb(join(tmp, `${rid('objects')}.sqlite`), allMigrations());
}

function preparedSender(): { db: DB; sender: string; recipient: string } {
  const db = freshDb();
  seedUsers(db);
  const sender = userId('Maya');
  claimOwl(db, sender, 1, 'Athena', FIXED_NOW);
  return { db, sender, recipient: userId('Leo') };
}

function objectsJson(objects: unknown[]): string {
  return JSON.stringify({ objects });
}

function stamp(id: string, overrides: Record<string, unknown> = {}) {
  return { id, type: 'stamp', x: 500, y: 500, g: '✿', ...overrides };
}

function textBox(id: string, text: string, overrides: Record<string, unknown> = {}) {
  return { id, type: 'text', x: 500, y: 500, text, ...overrides };
}

function digest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-owlery-objects-'));
});

afterAll(() => {
  setSystemTime();
  rmSync(tmp, { recursive: true, force: true });
});

describe('owlery objects migration', () => {
  test('002 adds one nullable column while preserving every pre-migration value', () => {
    const path = join(tmp, `${rid('migration-slice')}.sqlite`);
    const before002 = allMigrations().filter(
      (migration) => migration.name !== 'owlery/002_objects.sql',
    );
    const pre = openDb(path, before002);
    seedUsers(pre);
    const sender = userId('Maya');
    const recipient = userId('Leo');
    pre.query(
      'INSERT INTO owlery_owls (user_id, portrait, name, claimed_at) VALUES (?, ?, ?, ?)',
    ).run(sender, 3, 'Sable', '2026-08-03T10:00:00.000Z');
    pre.query(
      `INSERT INTO owlery_letters
         (id, sender, audience, body_text, ink_json, stamps_json, voice_media_id,
          voice_seconds, sent_at, deliver_at, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
    ).run(
      'ow_before_objects',
      sender,
      recipient,
      'old words stay byte-for-byte',
      '{"strokes":[{"p":[[1,2],[3,4]]}]}',
      '{"placed":[{"g":"✿","slot":2}]}',
      '2026-08-03T10:00:00.000Z',
      '2026-08-03T10:02:00.000Z',
      '2026-08-03T10:03:00.000Z',
    );
    const oldColumns = [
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
    ];
    const before = pre.query(`SELECT ${oldColumns.join(', ')} FROM owlery_letters`).get();
    expect(
      pre
        .query<{ name: string }, []>('PRAGMA table_info(owlery_letters)')
        .all()
        .map((column) => column.name),
    ).not.toContain('objects_json');
    pre.close();

    const post = openDb(path, allMigrations());
    expect(
      post
        .query<{ name: string }, []>('PRAGMA table_info(owlery_letters)')
        .all()
        .map((column) => column.name),
    ).toContain('objects_json');
    expect(post.query(`SELECT ${oldColumns.join(', ')} FROM owlery_letters`).get()).toEqual(before);
    expect(
      post
        .query<{ objects_json: string | null }, []>(
          'SELECT objects_json FROM owlery_letters WHERE id = \'ow_before_objects\'',
        )
        .get(),
    ).toEqual({ objects_json: null });
    post.close();
  });
});

describe('owlery positioned-object validation and canonical storage', () => {
  test('a plain one-box client draft stores its object and identical durable body text', () => {
    const { db, sender, recipient } = preparedSender();
    const plain = {
      id: 'text_plain',
      type: 'text' as const,
      x: 500,
      y: 80,
      text: 'just type',
    };
    const payload = composePayload(recipient, '', [], [], null, [plain]);
    const id = sendLetter(db, sender, payload, FIXED_NOW, 120);

    expect(
      db
        .query<{ body_text: string; objects_json: string }, [string]>(
          'SELECT body_text, objects_json FROM owlery_letters WHERE id = ?',
        )
        .get(id),
    ).toEqual({
      body_text: 'just type',
      objects_json: JSON.stringify({ objects: [plain] }),
    });
    db.close();
  });

  test('accepts the exact coordinate, count, text, glyph, and rotation boundaries', () => {
    const { db, sender, recipient } = preparedSender();
    const objects = [
      ...Array.from({ length: 10 }, (_, index) =>
        stamp(`stamp_${index}`, {
          x: index === 0 ? 0 : 1000,
          y: index === 0 ? 1000 : 0,
          ...(index === 0 ? { rotation: -180 } : index === 1 ? { rotation: 180 } : {}),
        }),
      ),
      ...Array.from({ length: 8 }, (_, index) =>
        textBox(`text_${index}`, index === 0 ? 'x'.repeat(2_000) : `box ${index}`, {
          x: index,
          y: 900 - index,
        }),
      ),
    ];
    const id = sendLetter(
      db,
      sender,
      { audience: recipient, body_text: 'ignored', objects_json: objectsJson(objects) },
      FIXED_NOW,
      120,
    );
    const row = db
      .query<{ objects_json: string; body_text: string }, [string]>(
        'SELECT objects_json, body_text FROM owlery_letters WHERE id = ?',
      )
      .get(id)!;
    expect(JSON.parse(row.objects_json)).toEqual({ objects });
    // All eight are drawn on one line of the paper, so they read left to right (shared/letter-rows.ts).
    expect(row.body_text.startsWith('xxx')).toBe(true);
    expect(row.body_text.endsWith('box 6\n\nbox 7')).toBe(true);
  });

  test('rejects malformed, oversized, unknown, duplicate, out-of-bounds, and extra payloads', () => {
    const invalid: [string, unknown][] = [
      ['non-string', { objects: [] }],
      ['malformed JSON', '{'],
      ['wrong root', JSON.stringify([])],
      ['unknown root key', JSON.stringify({ objects: [], extra: true })],
      ['wrong objects value', JSON.stringify({ objects: {} })],
      ['eleven stamps', objectsJson(Array.from({ length: 11 }, (_, i) => stamp(`s_${i}`)))],
      ['nine text boxes', objectsJson(Array.from({ length: 9 }, (_, i) => textBox(`t_${i}`, 'x')))],
      ['unknown type', objectsJson([{ id: 'thing', type: 'shape', x: 1, y: 1 }])],
      ['missing id', objectsJson([{ type: 'stamp', x: 1, y: 1, g: '✿' }])],
      ['empty id', objectsJson([stamp('')])],
      ['long id', objectsJson([stamp('x'.repeat(65))])],
      ['unsafe id', objectsJson([stamp('not safe')])],
      ['duplicate id', objectsJson([stamp('same'), textBox('same', 'words')])],
      ['negative x', objectsJson([stamp('x_low', { x: -1 })])],
      ['large x', objectsJson([stamp('x_high', { x: 1001 })])],
      ['negative y', objectsJson([stamp('y_low', { y: -1 })])],
      ['large y', objectsJson([stamp('y_high', { y: 1001 })])],
      ['non-number coordinate', objectsJson([stamp('coord', { x: '500' })])],
      ['unknown glyph', objectsJson([stamp('glyph', { g: 'X' })])],
      ['missing glyph', objectsJson([{ id: 'glyph', type: 'stamp', x: 1, y: 1 }])],
      ['rotation string', objectsJson([stamp('rotation', { rotation: '10' })])],
      ['rotation below bound', objectsJson([stamp('rotation', { rotation: -181 })])],
      ['rotation above bound', objectsJson([stamp('rotation', { rotation: 181 })])],
      ['stamp extra payload', objectsJson([stamp('extra', { text: 'no' })])],
      ['blank text', objectsJson([textBox('blank', '   ')])],
      ['long text', objectsJson([textBox('long', 'x'.repeat(2_001))])],
      ['text extra payload', objectsJson([textBox('extra', 'yes', { g: '✿' })])],
      [
        'over 100 KiB',
        JSON.stringify({ objects: [], padding: 'x'.repeat(100 * 1024) }),
      ],
    ];

    for (const [label, value] of invalid) {
      const { db, sender, recipient } = preparedSender();
      expect(
        () =>
          sendLetter(
            db,
            sender,
            { audience: recipient, body_text: 'legacy words', objects_json: value },
            FIXED_NOW,
            120,
          ),
        label,
      ).toThrow();
      expect(
        db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_letters').get()!.n,
        label,
      ).toBe(0);
      db.close();
    }
  });

  test('empty objects become NULL and object-free letters retain legacy storage', async () => {
    const path = join(tmp, `${rid('legacy-route')}.sqlite`);
    const app = createApp(path);
    const db = app.db;
    seedUsers(db);
    const sender = userId('Maya');
    const recipient = userId('Leo');
    claimOwl(db, sender, 1, 'Athena', FIXED_NOW);
    const empty = sendLetter(
      db,
      sender,
      { audience: recipient, body_text: '  legacy words  ', objects_json: '{ "objects" : [] }' },
      FIXED_NOW,
      120,
    );
    expect(
      db
        .query<{ body_text: string; objects_json: string | null }, [string]>(
          'SELECT body_text, objects_json FROM owlery_letters WHERE id = ?',
        )
        .get(empty),
    ).toEqual({ body_text: 'legacy words', objects_json: null });

    db.query('UPDATE owlery_letters SET deliver_at = ? WHERE id = ?').run(
      new Date(FIXED_NOW.getTime() - 1).toISOString(),
      empty,
    );
    const cookie = cookieFor(app, 'Leo');
    setSystemTime(FIXED_NOW);
    const response = await app.fetch(request(`${M}/letters/${empty}`, cookie));
    const expected = JSON.stringify({
      id: empty,
      sender,
      audience: recipient,
      body_text: 'legacy words',
      ink: null,
      stamps: null,
      voice: null,
      sent_at: FIXED_NOW.toISOString(),
      deliver_at: new Date(FIXED_NOW.getTime() - 1).toISOString(),
      carried_by: 'Athena',
    });
    expect(await response.text()).toBe(expected);
  });

  test('derives body text top-to-bottom, left-to-right, then by id and canonicalizes JSON', () => {
    const { db, sender, recipient } = preparedSender();
    const raw = `{
      "objects": [
        { "text": "same B", "y": 200, "x": 300, "type": "text", "id": "b" },
        { "g": "★", "y": 0, "x": 0, "type": "stamp", "id": "seal", "rotation": 12 },
        { "id": "bottom", "type": "text", "x": 1, "y": 900, "text": "bottom" },
        { "id": "a", "type": "text", "x": 300, "y": 200, "text": "  same A  " },
        { "id": "left", "type": "text", "x": 10, "y": 200, "text": "left" },
        { "id": "top", "type": "text", "x": 900, "y": 10, "text": "top" }
      ]
    }`;
    const id = sendLetter(
      db,
      sender,
      { audience: recipient, body_text: 'must be replaced', objects_json: raw },
      FIXED_NOW,
      120,
    );
    const row = db
      .query<{ body_text: string; objects_json: string }, [string]>(
        'SELECT body_text, objects_json FROM owlery_letters WHERE id = ?',
      )
      .get(id)!;
    expect(row.body_text).toBe('top\n\nleft\n\nsame A\n\nsame B\n\nbottom');
    expect(row.objects_json).toBe(
      objectsJson([
        textBox('b', 'same B', { x: 300, y: 200 }),
        stamp('seal', { x: 0, y: 0, g: '★', rotation: 12 }),
        textBox('bottom', 'bottom', { x: 1, y: 900 }),
        textBox('a', 'same A', { x: 300, y: 200 }),
        textBox('left', 'left', { x: 10, y: 200 }),
        textBox('top', 'top', { x: 900, y: 10 }),
      ]),
    );

    const stampOnlyDb = preparedSender();
    const stampOnlyId = sendLetter(
      stampOnlyDb.db,
      stampOnlyDb.sender,
      {
        audience: stampOnlyDb.recipient,
        body_text: 'legacy body remains',
        objects_json: objectsJson([stamp('only_stamp')]),
      },
      FIXED_NOW,
      120,
    );
    expect(
      stampOnlyDb.db
        .query<{ body_text: string }, [string]>(
          'SELECT body_text FROM owlery_letters WHERE id = ?',
        )
        .get(stampOnlyId)!.body_text,
    ).toBe('legacy body remains');
  });

  test('serializes positioned objects and exports raw objects_json additively', () => {
    const { db, sender, recipient } = preparedSender();
    const legacy = sendLetter(
      db,
      sender,
      { audience: recipient, body_text: 'legacy' },
      new Date(FIXED_NOW.getTime() - 600_000),
      120,
    );
    const positionedRaw = objectsJson([textBox('words', 'positioned', { x: 25, y: 75 })]);
    const positioned = sendLetter(
      db,
      sender,
      { audience: 'everyone', objects_json: positionedRaw },
      new Date(FIXED_NOW.getTime() - 300_000),
      120,
    );
    const legacyRow = db
      .query<LetterRow, [string]>(
        `SELECT l.*, o.name AS carried_by FROM owlery_letters l
          JOIN owlery_owls o ON o.user_id = l.sender WHERE l.id = ?`,
      )
      .get(legacy)!;
    const positionedRow = db
      .query<LetterRow, [string]>(
        `SELECT l.*, o.name AS carried_by FROM owlery_letters l
          JOIN owlery_owls o ON o.user_id = l.sender WHERE l.id = ?`,
      )
      .get(positioned)!;
    expect(serializeLetter(db, legacyRow, recipient, FIXED_NOW)).not.toHaveProperty('objects');
    expect(serializeLetter(db, positionedRow, recipient, FIXED_NOW)).toEqual(
      expect.objectContaining({
        body_text: 'positioned',
        objects: { objects: [textBox('words', 'positioned', { x: 25, y: 75 })] },
      }),
    );

    const exported = JSON.parse(
      owlery.exportContent(db).find((file) => file.path === 'owlery/letters.json')!.content!,
    ) as { id: string; objects_json: string | null }[];
    expect(exported.find((letter) => letter.id === legacy)).not.toHaveProperty('objects_json');
    expect(exported.find((letter) => letter.id === positioned)?.objects_json).toBe(positionedRaw);

    const panel = owlery.panel!({ db, userId: '', today: FIXED_NOW }) as {
      broadcasts: Record<string, unknown>[];
    };
    expect(panel.broadcasts.find((letter) => letter.body_text === 'positioned')).toEqual(
      expect.objectContaining({ objects: JSON.parse(positionedRaw) }),
    );
  });
});

describe('owlery movable ink storage', () => {
  test('stores one additive group offset without changing the stroke points', () => {
    const { db, sender } = preparedSender();
    const strokes = [
      { p: [[100, 200], [300, 400]] },
      { p: [[500, 600], [700, 800]] },
    ];
    const id = sendLetter(
      db,
      sender,
      {
        audience: 'everyone',
        ink_json: JSON.stringify({ strokes, offset: [125, -75] }),
      },
      FIXED_NOW,
      120,
    );
    const stored = db
      .query<{ ink_json: string }, [string]>(
        'SELECT ink_json FROM owlery_letters WHERE id = ?',
      )
      .get(id)!;

    expect(JSON.parse(stored.ink_json)).toEqual({ strokes, offset: [125, -75] });
    expect(JSON.parse(stored.ink_json).strokes).toEqual(strokes);
    const panel = owlery.panel!({
      db,
      userId: '',
      today: new Date(FIXED_NOW.getTime() + 120_000),
    }) as { broadcasts: { ink: unknown }[] };
    expect(panel.broadcasts[0]?.ink).toEqual({ strokes, offset: [125, -75] });
    const exported = JSON.parse(
      owlery.exportContent(db).find((file) => file.path === 'owlery/letters.json')!
        .content!,
    ) as { id: string; ink_json: string | null }[];
    expect(exported.find((letter) => letter.id === id)?.ink_json).toBe(
      stored.ink_json,
    );
    db.close();
  });

  test('rejects malformed or out-of-range ink offsets', () => {
    const invalid = [
      'not an array',
      [0],
      [0, 0, 0],
      ['0', 0],
      [Number.NaN, 0],
      [-1_001, 0],
      [0, 1_001],
      [-2, 0],
      [998, 0],
      [0, -3],
      [0, 997],
    ];

    for (const offset of invalid) {
      const { db, sender, recipient } = preparedSender();
      expect(() =>
        sendLetter(db, sender, {
          audience: recipient,
          ink_json: JSON.stringify({ strokes: [{ p: [[1, 2], [3, 4]] }], offset }),
        }),
      ).toThrow('the drawing offset is malformed');
      db.close();
    }
  });

  test('legacy ink remains byte-identical when no offset is present', () => {
    const { db, sender, recipient } = preparedSender();
    const legacy = '{"strokes":[{"p":[[1,2],[3,4]]}]}';
    const id = sendLetter(
      db,
      sender,
      { audience: recipient, ink_json: legacy },
      FIXED_NOW,
      120,
    );
    const stored = db
      .query<{ ink_json: string }, [string]>(
        'SELECT ink_json FROM owlery_letters WHERE id = ?',
      )
      .get(id)!;

    expect(stored.ink_json).toBe(legacy);
    db.close();
  });
});
