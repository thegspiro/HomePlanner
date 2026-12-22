// The wall's note sent to a person's slip (server/printer/notes.ts, ink-raster.ts; migration 016): the handwriting
// as dots, who gets it and when, which slip carries it, taking it back, the LAN fence, the export, and the upgrade.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { coreMigrations, openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { claimOwl } from '../server/modules/owlery/index.ts';
import { addStroke } from '../server/modules/owlery/note.ts';
import { inkImage, type InkImage } from '../server/printer/ink-raster.ts';
import {
  MAX_WAITING_NOTES, notePeople, printLetter, printNoteNow, printNotesExport, restorePrintNotes, sendNote, takeNoteBack, takeNotes, timeLabel, waitingNotes,
} from '../server/printer/notes.ts';
import { receiptBytes, receiptText, RECEIPT_COLUMNS, RECEIPT_DOTS } from '../server/printer/receipt.ts';
import { dailySheet, MAX_WORD_LINES, noteSheet } from '../server/printer/sheet.ts';
import { claimNext, CLAIM_TIMEOUT_MS, enqueue, job, JOB_TTL_MS, markPrinted, pendingJobs, setPrintPerson, sweepJobs } from '../server/printer/store.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';

const ALEX = userId('Alex');
const SAM = userId('Sam');
const DAY = '2026-12-22';
const AT = new Date('2026-12-22T20:00:00Z');
const later = (ms: number) => new Date(AT.getTime() + ms);
const noHelper = async () => undefined;

let tmp: string;
const kept = { nets: process.env.BURROW_WALL_NETS, zone: process.env.BURROW_TZ };
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'print-notes-'));
  process.env.BURROW_WALL_NETS = '127.0.0.1,::1';
  process.env.BURROW_TZ = 'America/New_York';
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  if (kept.nets === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = kept.nets;
  if (kept.zone === undefined) delete process.env.BURROW_TZ; else process.env.BURROW_TZ = kept.zone;
});

const LINE = { p: [[100, 100], [400, 100]] as [number, number][], c: 'blue' as const, w: 2 as const };
function written(path = ':memory:') {
  const db = openDb(path, allMigrations());
  seedUsers(db);
  addStroke(db, { id: 'lineAAAA1', ...LINE }, AT);
  return db;
}
let n = 0;
const send = (db: ReturnType<typeof written>, to: string, now = false, at = AT) => {
  const id = `send_${String(++n).padStart(6, '0')}`;
  sendNote(db, { id, to, now }, at);
  return id;
};
const dots = (image: InkImage) => [...image.rows].reduce((sum, byte) => sum + byte.toString(2).replaceAll('0', '').length, 0);

describe('the handwriting as dots', () => {
  test('a wide note fills the paper, a small one is not blown up, and no dot passes the edge', () => {
    const wide = inkImage([{ ...LINE, p: [[0, 0], [1000, 1000]] }], RECEIPT_DOTS)!;
    expect(wide.width).toBeLessThanOrEqual(RECEIPT_DOTS);
    expect(wide.width).toBeGreaterThan(RECEIPT_DOTS - 8);
    const small = inkImage([{ ...LINE, p: [[500, 500], [550, 500]] }], RECEIPT_DOTS)!;
    expect(small.width).toBeLessThan(70);
    expect(wide.rows).toHaveLength(Math.ceil(wide.width / 8) * wide.height);
  });

  test('the eraser takes only what came before it; a note rubbed out is no picture', () => {
    const rub = { p: LINE.p, c: 'erase' as const, w: 3 as const };
    expect(inkImage([], RECEIPT_DOTS)).toBeNull();
    expect(inkImage([LINE, rub], RECEIPT_DOTS)).toBeNull();
    expect(dots(inkImage([rub, LINE], RECEIPT_DOTS)!)).toBeGreaterThan(0);
  });

  test('what an eraser nearly took prints as ink or is refused, never as an empty picture', () => {
    for (let y = 508; y <= 518; y++) {
      for (const long of [30, 900]) {
        const image = inkImage([{ p: [[50, 498], [50 + long, 498]], c: 'black', w: 1 }, { p: [[50, y], [50 + long, y]], c: 'erase', w: 1 }], RECEIPT_DOTS);
        if (image) expect(dots(image)).toBeGreaterThan(0);
        if (y >= 516) expect(image).not.toBeNull();
      }
    }
  });

  test('a single point is a dot, and a fine line stays unbroken', () => {
    expect(dots(inkImage([{ ...LINE, p: [[500, 500]] }], RECEIPT_DOTS)!)).toBeGreaterThan(0);
    const fine = inkImage([{ p: [[0, 100], [1000, 700]], c: 'black', w: 1 }], RECEIPT_DOTS)!;
    const across = Math.ceil(fine.width / 8);
    const empty = Array.from({ length: fine.height }, (_, y) => fine.rows.subarray(y * across, (y + 1) * across).every((b) => b === 0));
    expect(empty.slice(2, -2)).not.toContain(true);
  });

  test('the printer gets GS v 0 in bands of at most 64 rows, every row once', () => {
    const image: InkImage = { width: 16, height: 100, rows: new Uint8Array(200).fill(0xaa) };
    const bytes = [...receiptBytes([{ kind: 'image', image, alt: 'x' }], 0)];
    expect(bytes.slice(0, 10)).toEqual([0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 2, 0, 64, 0]);
    expect(bytes.slice(10 + 128, 10 + 128 + 8)).toEqual([0x1d, 0x76, 0x30, 0, 2, 0, 36, 0]);
    expect(bytes.filter((b) => b === 0xaa)).toHaveLength(200);
  });
});

describe('the slip', () => {
  const data = { house: 'The Burrow', person: 'Sam', dateLine: 'Wednesday, December 23, 2026', weather: [], unit: 'F', events: [], tasks: [] };
  test('notes come first on a daily slip, each with when it was sent; a note slip holds nothing else', () => {
    const db = written();
    send(db, SAM);
    send(db, SAM, false, later(60_000));
    const notes = waitingNotes(db, SAM);
    const text = receiptText(dailySheet(data, ['tasks'], notes));
    expect(text.split('\n').slice(4, 15)).toEqual([
      '='.repeat(RECEIPT_COLUMNS), 'NOTE FROM THE WALL', ' Tuesday 3:00 PM', ' (handwriting)',
      '-'.repeat(RECEIPT_COLUMNS), 'NOTE FROM THE WALL', ' Tuesday 3:01 PM', ' (handwriting)',
      '-'.repeat(RECEIPT_COLUMNS), 'TASKS', ' No tasks today.',
    ]);
    expect(receiptText(noteSheet(data, notes.slice(0, 1)))).not.toContain('TASKS');
  });
});

describe('sending', () => {
  let db: ReturnType<typeof written>;
  beforeEach(() => { db = written(); });
  /** Queue today's daily slip for Sam, with their slip turned on, and hand it to the agent. */
  const claimed = (day = DAY, at = AT) => {
    setPrintPerson(db, SAM, { enabled: true });
    enqueue(db, SAM, 'daily', day, at);
    return claimNext(db, at)!;
  };

  test('a copy waits for the next daily slip, prints on it once, and not on a button or test slip', () => {
    send(db, SAM);
    for (const reason of ['button', 'test'] as const) expect(takeNotes(db, { ...enqueue(db, SAM, reason, DAY, AT)!, first: true })).toEqual([]);
    setPrintPerson(db, ALEX, { enabled: true });
    expect(takeNotes(db, { ...enqueue(db, ALEX, 'daily', DAY, AT)!, first: true })).toEqual([]);
    db.exec('DELETE FROM print_jobs');
    const slip = claimed();
    expect(takeNotes(db, slip)).toHaveLength(1);
    // Offered again after a lapse: the same note, and not one sent meanwhile.
    send(db, SAM);
    const again = claimNext(db, later(CLAIM_TIMEOUT_MS))!;
    expect(again).toMatchObject({ id: slip.id, first: false });
    expect(takeNotes(db, again)).toHaveLength(1);
    markPrinted(db, slip.id, later(1));
    expect(waitingNotes(db, SAM)).toHaveLength(1);
    expect(takeNotes(db, claimed('2026-12-23', later(2)))).toHaveLength(1);
  });

  test('a slip that went out with no note is offered again with none', () => {
    expect(takeNotes(db, claimed())).toEqual([]);
    send(db, SAM);
    expect(takeNotes(db, claimNext(db, later(CLAIM_TIMEOUT_MS))!)).toEqual([]);
    expect(waitingNotes(db, SAM)).toHaveLength(1);
  });

  test('a note kept while the slip is off does not go on one queued before it was turned off', () => {
    setPrintPerson(db, SAM, { enabled: true });
    enqueue(db, SAM, 'daily', DAY, AT);
    setPrintPerson(db, SAM, { enabled: false });
    send(db, SAM);
    const slip = claimNext(db, AT)!;
    expect(takeNotes(db, slip)).toEqual([]);
    markPrinted(db, slip.id, AT);
    expect(waitingNotes(db, SAM)).toHaveLength(1);
    expect(takeNotes(db, claimed('2026-12-23'))).toHaveLength(1);
  });

  test('the same send twice is one send; everyone is a copy each', () => {
    const ask = { id: 'send_same', to: 'everyone', now: false };
    expect(sendNote(db, ask, AT)).not.toBeNull();
    expect(sendNote(db, ask, AT)).toBeNull();
    expect(waitingNotes(db, SAM)).toHaveLength(1);
    expect(waitingNotes(db, ALEX)).toHaveLength(1);
    // guests: test reads the household it seeded
    const household = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users WHERE role <> 'guest' AND disabled_at IS NULL").get()!.n;
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM print_notes').get()!.n).toBe(household);
  });

  test('an empty note, a stranger, a malformed send and an eleventh waiting note are refused', () => {
    for (const bad of [null, [], {}, { id: 'send_1234', to: SAM }, { id: 'short', to: SAM, now: false }, { id: 'send_1234', to: 'user_nobody', now: false }, { id: 'send_1234', to: SAM, now: 'yes' }]) {
      expect(() => sendNote(db, bad, AT)).toThrow();
    }
    for (let i = 0; i < MAX_WAITING_NOTES; i++) send(db, SAM);
    expect(() => send(db, SAM)).toThrow('10 notes are already waiting for Sam');
    // Everyone or nobody: Alex got no copy of the refused one.
    expect(() => send(db, 'everyone')).toThrow();
    expect(waitingNotes(db, ALEX)).toHaveLength(0);
    db.exec('DELETE FROM owlery_note_strokes');
    expect(() => send(db, ALEX)).toThrow('there is nothing written on the note');
  });

  test('print now is a slip of its own, once, and the daily slip does not repeat it', () => {
    const id = send(db, SAM);
    expect(printNoteNow(db, id, AT)).toBe(true);
    expect(printNoteNow(db, id, AT)).toBe(false);
    expect(pendingJobs(db).map((j) => j.reason)).toEqual(['note']);
    expect(waitingNotes(db, SAM)).toEqual([]);
    const slip = claimNext(db, AT)!;
    expect(takeNotes(db, slip)).toHaveLength(1);
    expect(() => takeNoteBack(db, id)).toThrow('already at the printer');
    markPrinted(db, slip.id, AT);
    expect(() => takeNoteBack(db, id)).toThrow('already printed');
    expect(() => printNoteNow(db, 'send_unknown', AT)).toThrow('no such note');
  });

  test('taken back, it is gone with any slip of its own', () => {
    takeNoteBack(db, send(db, 'everyone', true));
    expect(pendingJobs(db)).toEqual([]);
    expect(db.query('SELECT 1 FROM print_notes').get()).toBeNull();
  });

  test('a slip swept unprinted gives its note back; a printed note is swept with its slip', () => {
    send(db, SAM, true);
    expect(sweepJobs(db, later(JOB_TTL_MS + 1))).toBe(1);
    expect(waitingNotes(db, SAM)).toHaveLength(1);
    const slip = claimed();
    takeNotes(db, slip);
    markPrinted(db, slip.id, AT);
    expect(sweepJobs(db, later(JOB_TTL_MS + 1))).toBe(1);
    expect(db.query('SELECT 1 FROM print_notes').get()).toBeNull();
  });

  test('when each person\'s next slip is: off, later today, tomorrow, or already waiting', async () => {
    const next = async (at: Date) => (await notePeople(db, at, noHelper)).find((p) => p.user_id === SAM)!.next;
    expect(await next(AT)).toBeNull();
    setPrintPerson(db, SAM, { fallback_time: '18:30' }); // AT is 3:00 PM in the house
    expect(await next(AT)).toEqual({ day: 'today', time: '6:30 PM' });
    setPrintPerson(db, SAM, { fallback_time: '03:00' });
    expect(await next(AT)).toEqual({ day: 'tomorrow', time: '3:00 AM' });
    const slip = enqueue(db, SAM, 'daily', DAY, AT)!;
    expect(await next(AT)).toEqual({ day: 'waiting', time: null });
    claimNext(db, AT);
    markPrinted(db, slip.id, AT);
    expect(await next(AT)).toEqual({ day: 'tomorrow', time: '3:00 AM' });
    expect([timeLabel('00:05'), timeLabel('12:00')]).toEqual(['12:05 AM', '12:00 PM']);
  });
});

describe('the wall\'s routes', () => {
  const fresh = () => {
    const app = createApp(join(tmp, `${rid('app')}.sqlite`));
    seedUsers(app.db);
    addStroke(app.db, { id: 'lineAAAA1', ...LINE }, new Date());
    return app;
  };
  const call = (app: ReturnType<typeof createApp>, path: string, body?: unknown, ip = '127.0.0.1') => app.fetch(
    new Request(`http://burrow.local/api/panel/print/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin: 'http://burrow.local', host: 'burrow.local', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), ip);

  test('send, print now, and the agent is handed the handwriting on a slip with no tasks', async () => {
    const app = fresh();
    const people = (await (await call(app, 'notes')).json() as { people: { name: string; next: unknown }[] }).people;
    expect(people.find((p) => p.name === 'Sam')).toMatchObject({ user_id: SAM, next: null });
    expect((await call(app, 'notes', { id: 'send_route1', to: SAM, now: false })).status).toBe(200);
    expect((await call(app, 'claim', {})).status).toBe(204);
    expect((await call(app, 'notes/send_route1/now', {})).status).toBe(200);
    const claim = await call(app, 'claim', {});
    const text = Buffer.from(await claim.arrayBuffer()).toString('latin1');
    expect(text).toContain('NOTE FROM THE WALL');
    expect(text).toContain('\x1dv0\x00');
    expect(text).not.toContain('TASKS');
    expect((await call(app, 'notes/send_route1/back', {})).status).toBe(409);
    expect((await call(app, `${claim.headers.get('x-print-job')}/done`, {})).status).toBe(200);
    const actions = app.db.query<{ action: string }, []>("SELECT action FROM audit_log WHERE action LIKE 'printer.%' ORDER BY rowid").all().map((r) => r.action);
    expect(actions).toEqual(['printer.note.send', 'printer.note.now', 'printer.claim', 'printer.done']);
  });

  test('off the house network, every one is refused and nothing is sent', async () => {
    const app = fresh();
    for (const [path, body] of [['notes', undefined], ['notes', { id: 'send_route2', to: SAM, now: true }], ['notes/send_route2/now', {}], ['notes/send_route2/back', {}]] as const) {
      expect((await call(app, path, body, '203.0.113.9')).status).toBe(403);
    }
    expect(app.db.query('SELECT 1 FROM print_notes').get()).toBeNull();
  });
});

describe('a letter printed too', () => {
  const data = { house: 'The Burrow', person: 'Sam', dateLine: 'Wednesday, December 23, 2026', weather: [], unit: 'F', events: [], tasks: [] };
  const letter = (over: Partial<Parameters<typeof printLetter>[1]> = {}) => ({ id: rid('ow'), sender: ALEX, audience: SAM, words: 'Home by six.\n\nLove you', strokes: [], ...over });

  test('its words print under its writer\'s name, line breaks kept, with its drawing after them', () => {
    const db = written();
    printLetter(db, letter({ strokes: [{ p: LINE.p }] }), AT);
    expect(receiptText(noteSheet(data, waitingNotes(db, SAM))).split('\n').slice(5, -2)).toEqual([
      'LETTER FROM ALEX', ' Tuesday 3:00 PM', ' Home by six.', '', ' Love you', ' (handwriting)',
    ]);
  });

  test('a very long letter stops and says where the rest is; every line fits the paper', () => {
    const db = written();
    printLetter(db, letter({ words: 'word after word after word '.repeat(300) }), AT);
    const lines = receiptText(noteSheet(data, waitingNotes(db, SAM))).split('\n');
    expect(lines).toContain(' (the rest is in the Owlery)');
    expect(lines.length).toBeLessThan(MAX_WORD_LINES + 12);
    expect(lines.every((line) => line.length <= RECEIPT_COLUMNS)).toBe(true);
  });

  test('words the printer has no letters for are owned up to on the slip', () => {
    const slip = (words: string) => {
      const db = written();
      printLetter(db, letter({ words }), AT);
      return receiptText(noteSheet(data, waitingNotes(db, SAM))).split('\n').slice(7, -2);
    };
    const owned = [" (? is what can't print: read it", ' in the Owlery)'];
    expect(slip('また')).toEqual([' ??', ...owned]);
    expect(slip('Love you ❤️')).toEqual([' Love you ?', ...owned]);
    expect(slip('Café at six?')).toEqual([' Cafe at six?']);
  });

  test('the wall can neither cancel nor hurry a letter, though it knows its id', () => {
    const db = written();
    const sent = letter({ audience: 'everyone' });
    printLetter(db, sent, AT);
    const before = db.query('SELECT * FROM print_notes').all();
    expect(() => takeNoteBack(db, sent.id)).toThrow('no such note');
    expect(() => printNoteNow(db, sent.id, AT)).toThrow('no such note');
    expect(db.query('SELECT * FROM print_notes').all()).toEqual(before);
    expect(pendingJobs(db)).toEqual([]);
  });

  test('everyone is a copy each, never the writer; a voice alone is refused', () => {
    const db = written();
    printLetter(db, letter({ audience: 'everyone' }), AT);
    expect(waitingNotes(db, SAM)).toHaveLength(1);
    expect(waitingNotes(db, ALEX)).toEqual([]);
    expect(() => printLetter(db, letter({ words: null }), AT)).toThrow('a voice cannot be printed');
  });

  test('the route prints only when asked, and a letter refused by the printer does not fly', async () => {
    const app = createApp(join(tmp, `${rid('app')}.sqlite`));
    const { db } = app;
    seedUsers(db);
    claimOwl(db, ALEX, 1, 'Hedy');
    const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
    db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(sha256(raw), ALEX, new Date().toISOString(), '2099-01-01T00:00:00Z');
    const call = (path: string, body?: unknown) => app.fetch(new Request(`http://burrow.local/api/m/owlery/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin: 'http://burrow.local', host: 'burrow.local', 'content-type': 'application/json', cookie: `${COOKIE}=${raw}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), '203.0.113.9');
    const landed = () => db.exec("UPDATE owlery_letters SET deliver_at = '2020-01-01T00:00:00.000Z'");
    const { people } = await (await call('slips')).json() as { people: { user_id: string }[] };
    expect(people.map((p) => p.user_id)).toContain(SAM);
    expect(people.map((p) => p.user_id)).not.toContain(ALEX);
    expect((await call('letters', { audience: SAM, body_text: 'Plain' })).status).toBe(200);
    expect(waitingNotes(db, SAM)).toEqual([]);
    landed();
    expect((await call('letters', { audience: SAM, body_text: 'On paper', print: 'yes' })).status).toBe(400);
    expect((await call('letters', { audience: SAM, body_text: 'On paper', print: true, ink_json: JSON.stringify({ strokes: [{ p: [[0, 0], [100, 100]] }], offset: [200, 300] }) })).status).toBe(200);
    expect(waitingNotes(db, SAM).map((note) => [note.title, note.words])).toEqual([['LETTER FROM ALEX', 'On paper']]);
    expect(JSON.parse(db.query<{ ink: string }, []>('SELECT ink FROM print_notes').get()!.ink)[0].p).toEqual([[200, 300], [300, 400]]);
    landed();
    for (let i = 1; i < MAX_WAITING_NOTES; i++) printLetter(db, letter(), AT);
    const before = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_letters').get()!.n;
    expect((await call('letters', { audience: SAM, body_text: 'One too many', print: true })).status).toBe(400);
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM owlery_letters').get()!.n).toBe(before);
  });
});

describe('export, restore and upgrade', () => {
  test('a waiting note survives a restore, and waits for the next slip', () => {
    const live = written(join(tmp, `${rid('live')}.sqlite`));
    send(live, SAM);
    send(live, ALEX, true);
    printLetter(live, { id: 'ow_letter01', sender: ALEX, audience: SAM, words: 'Two\nlines', strokes: [{ p: LINE.p }] }, AT);
    const files = collectExport(live);
    const before = printNotesExport(live);
    const dir = join(tmp, rid('export'));
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.bytes ?? f.content ?? '');
    }
    expect(readFileSync(join(dir, 'printer-notes.json'), 'utf8')).toBe(before!);
    const target = join(tmp, `${rid('restored')}.sqlite`);
    restore(dir, target, join(tmp, rid('media')));
    const back = openDb(target, allMigrations());
    expect(printNotesExport(back)).toBe(before);
    expect(back.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM print_notes WHERE job_id IS NULL').get()!.n).toBe(3);
    back.close();
    live.close();
  });

  test('nothing sent exports no file, and a malformed one is refused', () => {
    const db = written();
    expect(printNotesExport(db)).toBeNull();
    send(db, SAM);
    const good = JSON.parse(printNotesExport(db)!) as { notes: Record<string, unknown>[] };
    db.exec('DELETE FROM print_notes');
    const row = good.notes[0]!;
    // An export made before letters could be printed names no writer and no words.
    const { from: _from, words: _words, ...older } = row;
    restorePrintNotes(db, JSON.stringify({ notes: [older] }));
    expect(JSON.parse(printNotesExport(db)!)).toEqual(good);
    db.exec('DELETE FROM print_notes');
    for (const bad of [{ notes: 1 }, { notes: [{ ...row, extra: 1 }] }, { notes: [{ ...row, to: 'nobody' }] }, { notes: [{ ...row, from: 'nobody' }] }, { notes: [{ ...row, words: ' ' }] }, { notes: [{ ...row, sent_at: 'today' }] }, { notes: [{ ...row, ink: [{ p: [[5000, 1]], c: 'blue', w: 2 }] }] }]) {
      expect(() => restorePrintNotes(db, JSON.stringify(bad))).toThrow();
    }
  });

  test('an older queue keeps every job through the rebuild, and still makes one daily job a day', () => {
    const path = join(tmp, `${rid('old')}.sqlite`);
    const old = new Database(path, { create: true });
    old.exec('CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of coreMigrations().filter((one) => one.name < 'core/016')) {
      if (m.name !== 'core/001_core.sql' && m.name !== 'core/014_printer.sql') continue;
      old.exec(m.sql);
    }
    old.exec("INSERT INTO print_jobs VALUES ('print_old', 'u1', 'daily', '2026-12-22', '2026-12-22T08:00:00.000Z', '2026-12-22T08:00:05.000Z', NULL)");
    old.exec(coreMigrations().find((m) => m.name === 'core/016_print_notes.sql')!.sql);
    expect(old.query('SELECT * FROM print_jobs').all()).toEqual([
      { id: 'print_old', user_id: 'u1', reason: 'daily', day: '2026-12-22', requested_at: '2026-12-22T08:00:00.000Z', claimed_at: '2026-12-22T08:00:05.000Z', printed_at: null },
    ]);
    expect(() => old.exec("INSERT INTO print_jobs VALUES ('print_two', 'u1', 'daily', '2026-12-22', 'x', NULL, NULL)")).toThrow();
    old.close();
    const db = written();
    expect(job(db, enqueue(db, SAM, 'note', DAY, AT)!.id)?.reason).toBe('note');
  });
});
