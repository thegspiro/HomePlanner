/**
 * The family's note board, its server half (run ISA wall-kit
 * F6: ISC-54, ISC-55, ISC-57, ISC-115; the network rule for every new wall
 * write). Made-up lines only: nothing here is the family's.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { contentDifferences, restore as drillRestore } from '../server/restore-drill.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { owlery } from '../server/modules/owlery/index.ts';
import {
  addStroke,
  clearNote,
  MAX_NOTE_BYTES,
  MAX_NOTE_STROKES,
  MAX_STROKE_POINTS,
  noteView,
  restoreCleared,
  RESTORE_FOR_MS,
  unclearNote,
  undoStroke,
  WALL_UNCLEAR_MS,
} from '../server/modules/owlery/note.ts';
import { RESERVED_MIGRATIONS } from '../server/modules/reserved-migrations.ts';
import { seedContent, seedUsers, userId } from '../server/seed.ts';
import { TextNormalization } from '../server/lib/text.ts';

type App = ReturnType<typeof createApp>;

const HOUSE = '192.0.2.42';
const STUDIO = '198.51.100.204';
const NETS = '192.0.2.0/24';
const WALL = '/api/panel/m/owlery/note';
let tmp: string;
const before = process.env.BURROW_WALL_NETS;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-owlery-note-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => {
  if (before === undefined) delete process.env.BURROW_WALL_NETS;
  else process.env.BURROW_WALL_NETS = before;
});

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('note')}.sqlite`));
  seedUsers(app.db);
  return app;
}
function freshDb(): DB {
  return openDb(join(tmp, `${rid('note-db')}.sqlite`), allMigrations());
}

/** A login-free wall request from one address. */
function wall(app: App, ip: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.fetch(new Request(`http://burrow.local${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { host: 'burrow.local', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), ip);
}
function cookieFor(app: App, name: string): string {
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(sha256(raw), userId(name), at.toISOString(), new Date(at.getTime() + 60_000).toISOString(), 'owlery-note-test');
  return `${COOKIE}=${raw}`;
}
function phone(app: App, name: string, path: string, body?: unknown) {
  return app.fetch(new Request(`http://burrow.local/api/m/owlery${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie: cookieFor(app, name), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), HOUSE);
}
const line = (id: string, c = 'blue', w = 2, p: [number, number][] = [[10, 20], [30, 40]]) => ({ id, p, c, w });
const ids = (db: DB) => noteView(db)?.ink.strokes.map((stroke) => stroke.id) ?? null;
const audits = (db: DB) => db.query<{ actor: string; action: string; target: string | null; meta: string | null }, []>(
  "SELECT actor, action, target, meta FROM audit_log WHERE action LIKE 'owlery.note.%' ORDER BY id").all();

describe('the note board: its table and its name', () => {
  test('owlery/004_note.sql is the name the foundation held for lane E', () => {
    expect(Object.keys(RESERVED_MIGRATIONS)).toContain('owlery/004_note.sql');
    expect(owlery.migrations.at(-1)!.name).toBe('owlery/004_note.sql');
    const db = freshDb();
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'owlery_note%' ORDER BY name").all();
    expect(tables.map((t) => t.name)).toEqual(['owlery_note_sheets', 'owlery_note_strokes']);
    // No column names a person: the note is the house's.
    const columns = ['owlery_note_sheets', 'owlery_note_strokes'].flatMap((table) =>
      db.query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)').all(table).map((c) => c.name));
    expect(columns.length).toBeGreaterThan(8);
    for (const column of columns) expect(column).not.toMatch(/user|by|person|author|who/);
  });
});

describe('the wall writes the note (ISC-54, ISC-115)', () => {
  test('a line saved when the finger lifts is on the wall panel, in Owlery ink with its pen, in the order drawn', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    expect((await (await app.fetch(new Request('http://burrow.local/api/panel'))).json()).blocks.owlery.note).toBeNull();
    for (const [i, id] of ['lineAAAA1', 'lineBBBB2', 'lineCCCC3'].entries()) {
      const answer = await wall(app, HOUSE, `${WALL}/strokes`, line(id, ['black', 'red', 'erase'][i]!, [1, 2, 3][i]!));
      expect(answer.status).toBe(200);
      expect((await answer.json()).note.ink.strokes.at(-1).id).toBe(id);
    }
    const panel = (await (await app.fetch(new Request('http://burrow.local/api/panel'))).json()).blocks.owlery.note;
    expect(panel.ink.strokes).toEqual([
      { id: 'lineAAAA1', p: [[10, 20], [30, 40]], c: 'black', w: 1 },
      { id: 'lineBBBB2', p: [[10, 20], [30, 40]], c: 'red', w: 2 },
      { id: 'lineCCCC3', p: [[10, 20], [30, 40]], c: 'erase', w: 3 },
    ]);
    expect(typeof panel.updated_at).toBe('string');
    expect(panel.rev).toBeGreaterThan(0);
    expect((await (await wall(app, STUDIO, WALL)).json()).note).toEqual(panel);
  });

  test('a line sent twice (a retry, a reload with lines owed) is one line, and the note stays where it was', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineAAAA1'));
    const first = noteView(app.db)!;
    const again = await wall(app, HOUSE, `${WALL}/strokes`, line('lineAAAA1'));
    expect(again.status).toBe(200);
    expect(noteView(app.db)).toEqual(first);
    expect(audits(app.db).filter((row) => row.action === 'owlery.note.stroke')).toHaveLength(1);
  });

  test('every change raises the note\'s revision, so the wall tells an older answer from a newer', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    const revs: number[] = [];
    addStroke(db, line('lineAAAA1'), at); revs.push(noteView(db)!.rev);
    addStroke(db, line('lineBBBB2'), at); revs.push(noteView(db)!.rev);
    clearNote(db, 'clearOp01', at); revs.push(noteView(db)!.rev);
    unclearNote(db, 'clearOp01', 'undoOp001', at); revs.push(noteView(db)!.rev);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
    expect(new Set(revs).size).toBe(revs.length);
  });

  test('Undo takes back the named line only, once; a stale undo of a line already gone changes nothing', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    for (const id of ['lineAAAA1', 'lineBBBB2']) await wall(app, HOUSE, `${WALL}/strokes`, line(id));
    expect((await wall(app, HOUSE, `${WALL}/undo`, { stroke: 'lineBBBB2' })).status).toBe(200);
    expect(ids(app.db)).toEqual(['lineAAAA1']);
    const rev = noteView(app.db)!.rev;
    expect((await wall(app, HOUSE, `${WALL}/undo`, { stroke: 'lineBBBB2' })).status).toBe(200);
    expect(noteView(app.db)!.rev).toBe(rev);
    expect(audits(app.db).filter((row) => row.action === 'owlery.note.undo')).toHaveLength(1);
  });

  test('a delayed duplicate stroke retry after Undo does not re-insert the undone stroke, and a delayed duplicate clear retry after unclear does not re-clear', async () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    expect(addStroke(db, line('lineAAAA1'), at).added).toBe(true);
    expect(undoStroke(db, 'lineAAAA1', at)).toBe(true);
    expect(ids(db)).toEqual([]);
    // Delayed duplicate retry of the undone stroke must be ignored.
    expect(addStroke(db, line('lineAAAA1'), new Date(at.getTime() + 1000))).toEqual({ added: false, id: 'lineAAAA1' });
    expect(ids(db)).toEqual([]);

    expect(addStroke(db, line('lineBBBB2'), at).added).toBe(true);
    expect(clearNote(db, 'clearOp01', at)).toBe(true);
    expect(unclearNote(db, 'clearOp01', 'undoOp001', at)).toBe(true);
    expect(ids(db)).toEqual(['lineBBBB2']);
    // Delayed duplicate retry of the undone clear must not re-clear the restored sheet.
    expect(clearNote(db, 'clearOp01', new Date(at.getTime() + 1000))).toBe(false);
    expect(ids(db)).toEqual(['lineBBBB2']);

    // And through HTTP endpoints as well:
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineHTTP1'));
    await wall(app, HOUSE, `${WALL}/undo`, { stroke: 'lineHTTP1' });
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineHTTP1'));
    expect(ids(app.db)).toEqual([]);
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineHTTP2'));
    await wall(app, HOUSE, `${WALL}/clear`, { id: 'clearHTTP1' });
    await wall(app, HOUSE, `${WALL}/unclear`, { id: 'undoHTTP1', clear: 'clearHTTP1' });
    await wall(app, HOUSE, `${WALL}/clear`, { id: 'clearHTTP1' });
    expect(ids(app.db)).toEqual(['lineHTTP2']);
  });

  test('the note has a stated size: lines, points in a line, and ink in all; a full note refuses in words', async () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    for (let i = 0; i < MAX_NOTE_STROKES; i++) addStroke(db, line(`line${String(i).padStart(5, '0')}`), at);
    expect(() => addStroke(db, line('oneTooMany'), at)).toThrow('the note is full: clear it to write more');
    expect(noteView(db)!.ink.strokes).toHaveLength(MAX_NOTE_STROKES);

    const heavy = freshDb();
    const long: [number, number][] = Array.from({ length: MAX_STROKE_POINTS }, (_, i) => [i % 1001, 1000 - (i % 1001)]);
    let n = 0;
    let refused = '';
    while (!refused) {
      try { addStroke(heavy, line(`heavy${String(n++).padStart(4, '0')}`, 'blue', 2, long), at); } catch (error) { refused = (error as Error).message; }
    }
    expect(refused).toBe('the note is full: clear it to write more');
    const bytes = heavy.query<{ b: number }, []>('SELECT SUM(length(CAST(stroke AS BLOB))) AS b FROM owlery_note_strokes').get()!.b;
    expect(bytes).toBeLessThanOrEqual(MAX_NOTE_BYTES);
    expect(bytes).toBeGreaterThan(MAX_NOTE_BYTES - 40_000);

    expect(() => addStroke(db, line('tooLong01', 'blue', 2, Array.from({ length: MAX_STROKE_POINTS + 1 }, () => [1, 1] as [number, number])), at))
      .toThrow(`one line holds at most ${MAX_STROKE_POINTS} points`);
  });

  test('a malformed line is refused and saves nothing: its keys, its id, its ink, its width, its points', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    for (const bad of [
      { ...line('lineAAAA1'), who: 'x' },
      { p: [[1, 1]], c: 'blue', w: 2 },
      line('short'),
      line('has space 1'),
      line('lineAAAA1', 'purple'),
      line('lineAAAA1', 'blue', 4),
      line('lineAAAA1', 'blue', 2, [[1.5, 2]]),
      line('lineAAAA1', 'blue', 2, [[1001, 2]]),
      line('lineAAAA1', 'blue', 2, []),
      'not an object',
    ]) {
      expect((await wall(app, HOUSE, `${WALL}/strokes`, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(noteView(app.db)).toBeNull();
    expect(audits(app.db)).toEqual([]);
  });
});

describe('the wall\'s writes answer only the wall\'s own networks', () => {
  const writes: [string, unknown][] = [
    [`${WALL}/strokes`, line('lineAAAA1')],
    [`${WALL}/undo`, { stroke: 'lineAAAA1' }],
    [`${WALL}/clear`, { id: 'clearOp01' }],
    [`${WALL}/unclear`, { id: 'undoOp001', clear: 'clearOp01' }],
  ];

  test('the public door\'s refusal comes first: a request carrying cf-connecting-ip is a 404 from the house too', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    for (const [path, body] of writes) {
      expect((await wall(app, HOUSE, path, body, { 'cf-connecting-ip': HOUSE })).status, path).toBe(404);
    }
    expect((await wall(app, HOUSE, WALL, undefined, { 'cf-connecting-ip': HOUSE })).status).toBe(404);
    expect(noteView(app.db)).toBeNull();
  });

  test('outside BURROW_WALL_NETS every write is refused and nothing changes; inside it each one answers', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    for (const [path, body] of writes) {
      const refused = await wall(app, STUDIO, path, body);
      expect(refused.status, path).toBe(403);
      expect((await refused.json()).message).toBe('the note is written only at the kitchen wall');
    }
    expect(noteView(app.db)).toBeNull();
    for (const [path, body] of writes) expect((await wall(app, HOUSE, path, body)).status, path).toBe(200);
    expect((await wall(app, `::ffff:${HOUSE}`, `${WALL}/strokes`, line('lineBBBB2'))).status).toBe(200);
  });

  test('with BURROW_WALL_NETS unset nobody writes, the house and the server itself included', async () => {
    delete process.env.BURROW_WALL_NETS;
    const app = freshApp();
    for (const ip of [HOUSE, '127.0.0.1', STUDIO]) {
      for (const [path, body] of writes) expect((await wall(app, ip, path, body)).status, `${ip} ${path}`).toBe(403);
    }
    expect(noteView(app.db)).toBeNull();
    // Reading is the panel's, open as the panel is.
    expect((await wall(app, STUDIO, WALL)).status).toBe(200);
  });

  test('a GET is the only read, and every other verb or path answers no route', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    for (const [method, path] of [['PUT', `${WALL}/strokes`], ['DELETE', WALL], ['GET', `${WALL}/strokes`], ['POST', WALL], ['POST', `${WALL}/everything`]] as const) {
      const response = await app.fetch(new Request(`http://burrow.local${path}`, { method, headers: { host: 'burrow.local' } }), HOUSE);
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });
});

describe('Clear, its Undo, and a parent\'s phone (ISC-55)', () => {
  test('Clear starts a clean sheet; the wall\'s Undo brings the note back; a second Undo changes nothing', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    for (const id of ['lineAAAA1', 'lineBBBB2']) await wall(app, HOUSE, `${WALL}/strokes`, line(id));
    const cleared = await (await wall(app, HOUSE, `${WALL}/clear`, { id: 'clearOp01' })).json();
    expect(cleared.note.ink.strokes).toEqual([]);
    // The clear sent twice is one clear: the clean sheet is not cleared again.
    expect((await (await wall(app, HOUSE, `${WALL}/clear`, { id: 'clearOp01' })).json()).note).toEqual(cleared.note);
    const back = await (await wall(app, HOUSE, `${WALL}/unclear`, { id: 'undoOp001', clear: 'clearOp01' })).json();
    expect(back.note.ink.strokes.map((s: { id: string }) => s.id)).toEqual(['lineAAAA1', 'lineBBBB2']);
    const again = await (await wall(app, HOUSE, `${WALL}/unclear`, { id: 'undoOp002', clear: 'clearOp01' })).json();
    expect(again.note).toEqual(back.note);
    expect(audits(app.db).map((row) => row.action)).toEqual([
      'owlery.note.stroke', 'owlery.note.stroke', 'owlery.note.clear', 'owlery.note.unclear',
    ]);
  });

  test('a clear with no line on the note does nothing, and its Undo finds nothing', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    expect(clearNote(db, 'clearOp01', at)).toBe(false);
    expect(noteView(db)).toBeNull();
    expect(unclearNote(db, 'clearOp01', 'undoOp001', at)).toBe(false);
  });

  test('the wall\'s Undo is refused once the clear landed more than its window ago; the phone still has it', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    addStroke(db, line('lineAAAA1'), at);
    clearNote(db, 'clearOp01', at);
    expect(() => unclearNote(db, 'clearOp01', 'undoOp001', new Date(at.getTime() + WALL_UNCLEAR_MS + 1)))
      .toThrow('too late to undo the clear here: a parent can bring the note back from a phone today');
    expect(noteView(db)!.ink.strokes).toEqual([]);
    expect(unclearNote(db, 'clearOp01', 'undoOp001', new Date(at.getTime() + WALL_UNCLEAR_MS))).toBe(true);
    expect(noteView(db)!.ink.strokes.map((s) => s.id)).toEqual(['lineAAAA1']);
  });

  test('the wall\'s Undo of a clear changes nothing once the clean sheet is written on: both notes are kept (#45)', async () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    addStroke(db, line('lineAAAA1'), at);
    clearNote(db, 'clearOp01', at);
    addStroke(db, line('lineBBBB2'), at);
    // Writing ended the offer: a late Undo leaves the new line on the note and the old note where a parent finds it.
    expect(unclearNote(db, 'clearOp01', 'undoOp001', at)).toBe(false);
    expect(noteView(db)!.ink.strokes.map((s) => s.id)).toEqual(['lineBBBB2']);
    expect(db.query<{ id: string }, []>("SELECT s.id FROM owlery_note_strokes s JOIN owlery_note_sheets h ON h.id = s.sheet WHERE h.state = 'cleared'").all())
      .toEqual([{ id: 'lineAAAA1' }]);
    // Through the wall's door: the note as it stands comes back, and no Undo is audited.
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineCCCC3'));
    await wall(app, HOUSE, `${WALL}/clear`, { id: 'clearOp02' });
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineDDDD4'));
    const late = await wall(app, HOUSE, `${WALL}/unclear`, { id: 'undoOp002', clear: 'clearOp02' });
    expect(late.status).toBe(200);
    expect((await late.json()).note.ink.strokes.map((s: { id: string }) => s.id)).toEqual(['lineDDDD4']);
    expect(audits(app.db).map((row) => row.action)).not.toContain('owlery.note.unclear');
  });

  test('bringing a note back never loses the one it replaces: lines drawn since become the last cleared note', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    addStroke(db, line('lineAAAA1'), at);
    clearNote(db, 'clearOp01', at);
    addStroke(db, line('lineBBBB2'), at);
    // A parent's phone brings the cleared note back over lines written since (the wall's Undo no longer can, #45).
    const sheet = db.query<{ id: string }, []>("SELECT id FROM owlery_note_sheets WHERE state = 'cleared'").get()!.id;
    restoreCleared(db, sheet, at);
    expect(noteView(db)!.ink.strokes.map((s) => s.id)).toEqual(['lineAAAA1']);
    const kept = db.query<{ state: string; clear_op: string | null }, []>('SELECT state, clear_op FROM owlery_note_sheets ORDER BY rev').all();
    expect(kept).toEqual([{ state: 'cleared', clear_op: expect.stringMatching(/^nrs/) }, { state: 'current', clear_op: null }]);
    expect(db.query<{ id: string }, []>("SELECT s.id FROM owlery_note_strokes s JOIN owlery_note_sheets h ON h.id = s.sheet WHERE h.state = 'cleared'").all())
      .toEqual([{ id: 'lineBBBB2' }]);
  });

  test('a second clear replaces the last cleared note; never more than one note and one cleared note are kept', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    for (let i = 0; i < 5; i++) {
      addStroke(db, line(`line${i}AAAAA`), at);
      clearNote(db, `clearOp0${i}`, at);
    }
    expect(db.query<{ state: string; n: number }, []>('SELECT state, COUNT(*) AS n FROM owlery_note_sheets GROUP BY state ORDER BY state').all())
      .toEqual([{ state: 'cleared', n: 1 }, { state: 'current', n: 1 }]);
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_note_strokes').get()!.n).toBe(1);
  });

  test('a parent reads the last cleared note on a phone and brings it back; a girl cannot', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineAAAA1'));
    await wall(app, HOUSE, `${WALL}/clear`, { id: 'clearOp01' });
    expect((await phone(app, 'Nora', '/note')).status).toBe(403);
    expect((await phone(app, 'Nora', '/note/restore', { sheet: 'x' })).status).toBe(403);
    const read = await (await phone(app, 'Sam', '/note')).json();
    expect(read.note.ink.strokes).toEqual([]);
    expect(read.cleared.ink.strokes.map((s: { id: string }) => s.id)).toEqual(['lineAAAA1']);
    expect(Date.parse(read.cleared.until) - Date.parse(read.cleared.cleared_at)).toBe(RESTORE_FOR_MS);
    expect((await phone(app, 'Sam', '/note/restore', { sheet: 'not-that-one' })).status).toBe(404);
    const back = await phone(app, 'Sam', '/note/restore', { sheet: read.cleared.sheet });
    expect(back.status).toBe(200);
    const after = await back.json();
    expect(after.note.ink.strokes.map((s: { id: string }) => s.id)).toEqual(['lineAAAA1']);
    expect(after.cleared).toBeNull();
    const row = audits(app.db).at(-1)!;
    expect(row).toEqual({ actor: `user:${userId('Sam')}`, action: 'owlery.note.restore', target: read.cleared.sheet, meta: '{}' });
  });

  test('after a day the cleared note is no longer offered and cannot be brought back', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    addStroke(db, line('lineAAAA1'), at);
    clearNote(db, 'clearOp01', at);
    const sheet = db.query<{ id: string }, []>("SELECT id FROM owlery_note_sheets WHERE state = 'cleared'").get()!.id;
    expect(() => restoreCleared(db, sheet, new Date(at.getTime() + RESTORE_FOR_MS + 1))).toThrow('there is no cleared note to bring back');
    restoreCleared(db, sheet, new Date(at.getTime() + RESTORE_FOR_MS));
    expect(noteView(db)!.ink.strokes.map((s) => s.id)).toEqual(['lineAAAA1']);
  });

  test('no audit row of the note carries a line\'s ink or anyone\'s name; a wall row names the wall', async () => {
    process.env.BURROW_WALL_NETS = NETS;
    const app = freshApp();
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineAAAA1'));
    await wall(app, HOUSE, `${WALL}/undo`, { stroke: 'lineAAAA1' });
    await wall(app, HOUSE, `${WALL}/strokes`, line('lineBBBB2'));
    await wall(app, HOUSE, `${WALL}/clear`, { id: 'clearOp01' });
    await wall(app, HOUSE, `${WALL}/unclear`, { id: 'undoOp001', clear: 'clearOp01' });
    const rows = audits(app.db);
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.actor).toBe('agent:panel');
      expect(row.meta).toBe('{}');
      expect(row.target).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    }
  });
});

describe('the note is durable: it exports and restores with the Burrow (ISC-57)', () => {
  const sheetsAndLines = (db: DB) => ({
    sheets: db.query('SELECT * FROM owlery_note_sheets ORDER BY id').all(),
    strokes: db.query('SELECT * FROM owlery_note_strokes ORDER BY id').all(),
  });

  test('both sheets come back exactly, every column, and export again to the same bytes', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    addStroke(db, line('lineAAAA1', 'gold', 3), at);
    addStroke(db, line('lineBBBB2', 'erase', 2, [[500, 500]]), new Date(at.getTime() + 1000));
    clearNote(db, 'clearOp01', new Date(at.getTime() + 2000));
    addStroke(db, line('lineCCCC3', 'green', 1), new Date(at.getTime() + 3000));
    const files = owlery.exportContent(db);
    const note = files.find((file) => file.path === 'owlery/note.json');
    expect(note).toBeDefined();
    expect(note!.content).not.toMatch(/Alex|Sam|Nora|user/);

    const fresh = freshDb();
    seedUsers(fresh);
    owlery.restore!(fresh, files.filter((file) => file.content !== undefined), { byUsername: () => undefined, byName: () => undefined, hasId: (id: unknown): id is string => false } as never, new TextNormalization());
    expect(sheetsAndLines(fresh)).toEqual(sheetsAndLines(db));
    expect(sheetsAndLines(fresh).strokes.length).toBe(3);
    expect(owlery.exportContent(fresh).find((file) => file.path === 'owlery/note.json')!.content).toBe(note!.content);
  });

  test('the restore drill compares the note line by line, every column: a changed, lost or moved line is named', () => {
    // The keeper's lines in server/restore-drill.ts (NOTE_CARRIED): before them the drill only counted the note's rows.
    const live = freshDb();
    seedUsers(live);
    seedContent(live);
    const at = new Date('2026-11-22T15:00:00.000Z');
    addStroke(live, line('lineAAAA1', 'gold', 3), at);
    addStroke(live, line('lineBBBB2', 'blue', 2), new Date(at.getTime() + 1000));
    clearNote(live, 'clearOp01', new Date(at.getTime() + 2000));
    addStroke(live, line('lineCCCC3', 'green', 1), new Date(at.getTime() + 3000));
    const dir = join(tmp, rid('note-drill'));
    writeExport(live, dir);
    const target = join(tmp, `${rid('note-drill-restored')}.sqlite`);
    drillRestore(dir, target);
    const restored = openDb(target, allMigrations());
    const named = () => contentDifferences(live, restored).filter((text) => text.startsWith('owlery_note'));
    // A faithful restore: nothing named, over a corpus that is not empty.
    expect(contentDifferences(live, restored)).toEqual([]);
    expect(restored.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_note_strokes').get()!.n).toBe(3);
    // The same number of rows with a line's ink changed: a count would pass it; the drill names it.
    restored.query('UPDATE owlery_note_strokes SET stroke = ? WHERE id = ?').run(JSON.stringify({ p: [[1, 1], [2, 2]], c: 'red', w: 2 }), 'lineAAAA1');
    expect(named()).toHaveLength(1);
    expect(named()[0]).toContain('lineAAAA1');
    // A sheet's state and a line's order are compared too.
    restored.query('UPDATE owlery_note_sheets SET rev = rev + 5 WHERE state = ?').run('current');
    restored.query('UPDATE owlery_note_strokes SET drawn_at = ? WHERE id = ?').run('2026-11-22T16:00:00.000Z', 'lineCCCC3');
    expect(named()).toHaveLength(3);
    restored.close();
    live.close();
  });

  test('with no note there is no note file, and an export from before the note restores no note', () => {
    const db = freshDb();
    expect(owlery.exportContent(db).map((file) => file.path)).not.toContain('owlery/note.json');
    const fresh = freshDb();
    owlery.restore!(fresh, [], { byUsername: () => undefined, byName: () => undefined, hasId: (id: unknown): id is string => false } as never, new TextNormalization());
    expect(sheetsAndLines(fresh)).toEqual({ sheets: [], strokes: [] });
  });

  test('a malformed note file is refused by name', () => {
    const db = freshDb();
    const at = new Date('2026-11-22T15:00:00.000Z');
    addStroke(db, line('lineAAAA1'), at);
    const good = JSON.parse(owlery.exportContent(db).find((file) => file.path === 'owlery/note.json')!.content!);
    const people = { byUsername: () => undefined, byName: () => undefined, hasId: (id: unknown): id is string => false } as never;
    const cases: [string, (file: any) => void][] = [
      ['an extra key on a sheet', (file) => { file.sheets[0].who = 'x'; }],
      ['a third state', (file) => { file.sheets[0].state = 'draft'; }],
      ['two current sheets', (file) => { file.sheets.push({ ...file.sheets[0], id: 'other', strokes: [] }); }],
      ['a cleared sheet with no clear time', (file) => { file.sheets[0].state = 'cleared'; }],
      ['a line in a colour with no name', (file) => { file.sheets[0].strokes[0].stroke.c = 'purple'; }],
      ['a line off the sheet', (file) => { file.sheets[0].strokes[0].stroke.p = [[2000, 1]]; }],
      ['a repeated line', (file) => { file.sheets[0].strokes.push({ ...file.sheets[0].strokes[0], seq: 2 }); }],
      ['a time that is not a time', (file) => { file.sheets[0].strokes[0].drawn_at = 'Tuesday'; }],
    ];
    for (const [name, spoil] of cases) {
      const file = structuredClone(good);
      spoil(file);
      const fresh = freshDb();
      expect(() => fresh.transaction(() => owlery.restore!(fresh, [{ path: 'owlery/note.json', content: JSON.stringify(file) }], people, new TextNormalization()))(), name)
        .toThrow(/owlery\/note\.json/);
    }
  });
});
