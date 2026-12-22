/**
 * Notes sent to a person's slip (core migration 016; design
 * docs/superpowers/specs/2026-12-22-note-to-morning-slip-design.md).
 *
 * The wall sends a copy of its note to one person or to everyone. Each copy waits
 * for that person's next *daily* slip and prints at its top, once; or it goes on a
 * slip of its own (`now`, a job whose reason is `note`). A slip takes its notes as
 * the agent first claims it, and they count as printed when the agent reports it
 * printed (`markPrinted`), so a slip offered again carries the same notes and no more.
 *
 * A letter from the Owlery can go the same way (`printLetter`), under its writer's name.
 *
 * Sending twice under one id is one send. A copy can be taken back, or moved to a
 * slip of its own, until a slip carrying it is claimed.
 */
import { getUser } from '../actor.ts';
import { listUsers } from '../auth.ts';
import type { DB } from '../db.ts';
import { badRequest, HttpError, notFound } from '../lib/http.ts';
import { rid } from '../lib/ids.ts';
import { exactKeys } from '../lib/restore.ts';
import { clockLabel, dayOf, tz } from '../modules/calendar/time.ts';
import { noteView, strokeBody, type NoteStroke } from '../modules/owlery/note.ts';
import { inkImage, LETTER_SHEET, NOTE_SHEET } from './ink-raster.ts';
import { RECEIPT_DOTS } from './receipt.ts';
import { houseClock, printTimes, type HelperReader } from './schedule.ts';
import { dailyDue, enqueue, printPerson, type ClaimedJob, type PrintJob } from './store.ts';
import type { SheetNote } from './sheet.ts';

/** The most notes that wait for one person at a time, so nobody can fill the roll from the wall. */
export const MAX_WAITING_NOTES = 10;
export const EVERYONE = 'everyone';
const conflict = (message: string) => new HttpError(409, message, 'conflict');
const SEND_ID = /^[A-Za-z0-9_-]{8,64}$/;

type Line = Omit<NoteStroke, 'id'>;
type NoteRow = { id: string; send_id: string; user_id: string; ink: string; sent_at: string; job_id: string | null; printed_at: string | null; sender: string | null; words: string | null };

/**
 * When a person's next daily slip prints: at `time` today or tomorrow, or with
 * today's slip, already made and waiting for the printer.
 */
export type NextSlip = { day: 'today' | 'tomorrow'; time: string } | { day: 'waiting'; time: null };
/** Someone a note can go to; `next` is null while their daily slip is off. */
export type NotePerson = { user_id: string; name: string; next: NextSlip | null };

/** "06:30" → "6:30 AM". */
export function timeLabel(hhmm: string): string {
  const hour = Number(hhmm.slice(0, 2));
  return `${hour % 12 || 12}:${hhmm.slice(3, 5)} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** Everyone a note can go to, in family order: never a guest, nobody disabled. */
export async function notePeople(db: DB, at: Date, readHelper: HelperReader): Promise<NotePerson[]> {
  const times = await printTimes(db, readHelper);
  const day = dayOf(at.getTime());
  const now = houseClock(at);
  return listUsers(db)
    .filter((user) => user.role !== 'guest' && !user.disabled_at)
    .map((user) => {
      const set = times.get(user.id);
      if (!set) return { user_id: user.id, name: user.name, next: null };
      const made = db
        .query<Pick<PrintJob, 'claimed_at' | 'printed_at'>, [string, string]>(
          "SELECT claimed_at, printed_at FROM print_jobs WHERE user_id = ? AND day = ? AND reason = 'daily'",
        )
        .get(user.id, day);
      if (made && !made.claimed_at && !made.printed_at) return { user_id: user.id, name: user.name, next: { day: 'waiting', time: null } };
      const today = !made && (set.time > now || dailyDue(set.time, now));
      return { user_id: user.id, name: user.name, next: { day: today ? 'today' : 'tomorrow', time: timeLabel(set.time) } };
    });
}

/** A wall send's waiting notes. Never a letter's: the wall signs nobody in, so it can neither cancel nor hurry one. */
const waiting = (db: DB, sendId: string): NoteRow[] =>
  db.query<NoteRow, [string]>('SELECT * FROM print_notes WHERE send_id = ? AND sender IS NULL AND printed_at IS NULL ORDER BY user_id').all(sendId);

/** Whether the slip carrying this note has gone to the printer. */
function gone(db: DB, note: NoteRow): boolean {
  return note.job_id !== null
    && db.query('SELECT 1 FROM print_jobs WHERE id = ? AND claimed_at IS NOT NULL').get(note.job_id) !== null;
}

/** Put a send's notes on slips of their own, one per person. */
function ownSlips(db: DB, sendId: string, at: Date): void {
  for (const note of waiting(db, sendId)) {
    if (note.job_id !== null) continue;
    const job = enqueue(db, note.user_id, 'note', dayOf(at.getTime()), at)!;
    db.query('UPDATE print_notes SET job_id = ? WHERE id = ?').run(job.id, note.id);
  }
}

function sendId(value: unknown): string {
  if (typeof value !== 'string' || !SEND_ID.test(value)) throw badRequest("a send's id must be 8 to 64 letters, digits, - or _");
  return value;
}

/** One waiting row a person, all of them or none (the caller's transaction). */
function keep(db: DB, people: readonly { id: string; name: string }[], note: Pick<NoteRow, 'send_id' | 'ink' | 'sender' | 'words'>, at: Date): void {
  for (const person of people) {
    const held = db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM print_notes WHERE user_id = ? AND printed_at IS NULL').get(person.id)!.n;
    if (held >= MAX_WAITING_NOTES) throw badRequest(`${MAX_WAITING_NOTES} notes are already waiting for ${person.name}`);
    db.query('INSERT INTO print_notes (id, send_id, user_id, ink, sent_at, job_id, printed_at, sender, words) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)')
      .run(rid('pnote'), note.send_id, person.id, note.ink, at.toISOString(), note.sender, note.words);
  }
}

/** A letter as its slip needs it: its strokes already moved to where they lie on the parchment. */
export type PrintLetter = { id: string; sender: string; audience: string; words: string | null; strokes: readonly { p: [number, number][] }[] };

/**
 * Print a letter on its reader's next daily slip as well: a copy for each of them
 * when it is for everyone, never for its writer. Refused when it has neither words
 * nor a drawing, since a voice cannot be printed.
 */
export function printLetter(db: DB, letter: PrintLetter, at: Date): void {
  if (!letter.words && letter.strokes.length === 0) throw badRequest('a voice cannot be printed: add words or a drawing');
  const people = listUsers(db).filter((user) =>
    user.role !== 'guest' && !user.disabled_at && user.id !== letter.sender && (letter.audience === EVERYONE || user.id === letter.audience));
  const lines: Line[] = letter.strokes.map(({ p }) => ({ p, c: 'black', w: 2 }));
  keep(db, people, { send_id: letter.id, ink: JSON.stringify(lines), sender: letter.sender, words: letter.words }, at);
}

/**
 * Send the wall's note, as the house holds it now, to a person or to everyone.
 * Returns who it went to, or null when this send already landed.
 */
export function sendNote(db: DB, input: unknown, at: Date): { id: string; to: string; now: boolean } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !exactKeys(input as Record<string, unknown>, ['id', 'to', 'now'])) {
    throw badRequest('a send is exactly id, to and now');
  }
  const { id: rawId, to, now } = input as Record<string, unknown>;
  const id = sendId(rawId);
  if (typeof to !== 'string' || typeof now !== 'boolean') throw badRequest('say who the note is for, and whether it prints now');
  return db.transaction(() => {
    if (db.query('SELECT 1 FROM print_notes WHERE send_id = ?').get(id)) return null;
    const household = listUsers(db).filter((user) => user.role !== 'guest' && !user.disabled_at);
    const people = to === EVERYONE ? household : household.filter((user) => user.id === to);
    if (people.length === 0) throw badRequest('choose who the note is for');
    const lines: Line[] = (noteView(db)?.ink.strokes ?? []).map(({ p, c, w }) => ({ p, c, w }));
    if (!inkImage(lines, RECEIPT_DOTS)) throw badRequest('there is nothing written on the note');
    const ink = JSON.stringify(lines);
    keep(db, people, { send_id: id, ink, sender: null, words: null }, at);
    if (now) ownSlips(db, id, at);
    return { id, to, now };
  }).immediate();
}

/** The send's notes still here to change; refused when it is unknown, printed, or on its way out of the printer. */
function changeable(db: DB, id: string): NoteRow[] {
  const notes = waiting(db, id);
  if (notes.length === 0) {
    if (db.query('SELECT 1 FROM print_notes WHERE send_id = ? AND sender IS NULL').get(id)) throw conflict('the note has already printed');
    throw notFound('no such note');
  }
  if (notes.some((note) => gone(db, note))) throw conflict('the note is already at the printer');
  return notes;
}

/** Print a sent note now, on a slip of its own. False when it already is on one. */
export function printNoteNow(db: DB, rawId: string, at: Date): boolean {
  const id = sendId(rawId);
  return db.transaction(() => {
    if (changeable(db, id).every((note) => note.job_id !== null)) return false;
    ownSlips(db, id, at);
    return true;
  }).immediate();
}

/** Take a sent note back, with any slip of its own. */
export function takeNoteBack(db: DB, rawId: string): void {
  const id = sendId(rawId);
  db.transaction(() => {
    for (const note of changeable(db, id)) {
      db.query('DELETE FROM print_notes WHERE id = ?').run(note.id);
      if (note.job_id !== null) db.query("DELETE FROM print_jobs WHERE id = ? AND reason = 'note'").run(note.job_id);
    }
  }).immediate();
}

/** "Tuesday 8:14 PM", in the house's time. */
function whenLabel(iso: string): string {
  const at = Date.parse(iso);
  return `${new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: tz() }).format(at)} ${clockLabel(at)}`;
}

function onSheet(db: DB, rows: readonly NoteRow[]): SheetNote[] {
  return rows.map((row) => ({
    title: row.sender ? `LETTER FROM ${(getUser(db, row.sender)?.name ?? 'the house').toUpperCase()}` : 'NOTE FROM THE WALL',
    when: whenLabel(row.sent_at),
    words: row.words,
    image: inkImage(JSON.parse(row.ink) as Line[], RECEIPT_DOTS, row.sender ? LETTER_SHEET : NOTE_SHEET),
  }));
}

/** The notes the next daily slip will carry, for a preview. */
export function waitingNotes(db: DB, userId: string): SheetNote[] {
  return onSheet(db, db
    .query<NoteRow, [string]>('SELECT * FROM print_notes WHERE user_id = ? AND printed_at IS NULL AND job_id IS NULL ORDER BY sent_at, id')
    .all(userId));
}

/**
 * The notes a slip just claimed carries. A daily slip takes every note waiting for its
 * person the first time it is claimed, unless their slip was turned off after it was
 * queued: those notes were kept for when it is turned on again.
 */
export function takeNotes(db: DB, job: ClaimedJob): SheetNote[] {
  if (job.reason === 'daily' && job.first && printPerson(db, job.user_id)?.enabled) {
    db.query('UPDATE print_notes SET job_id = ? WHERE user_id = ? AND printed_at IS NULL AND job_id IS NULL').run(job.id, job.user_id);
  }
  return onSheet(db, db.query<NoteRow, [string]>('SELECT * FROM print_notes WHERE job_id = ? ORDER BY sent_at, id').all(job.id));
}

// ── export and restore ────────────────────────────────────────────────────────

export const PRINT_NOTES_EXPORT_PATH = 'printer-notes.json';
const FIELDS = ['from', 'id', 'ink', 'printed_at', 'send_id', 'sent_at', 'to', 'words'];
/** As exported before letters could be printed: every row is the wall's note. */
const WALL_FIELDS = FIELDS.filter((field) => field !== 'from' && field !== 'words');

/** printer-notes.json, people by username, or null when no note was sent lately. Which slip carries a note does not travel. */
export function printNotesExport(db: DB): string | null {
  // guests: export/restore/migration: printer-notes.json names people by username
  const rows = db
    .query<Omit<NoteRow, 'user_id' | 'job_id' | 'sender'> & { to: string; from: string | null }, []>(
      `SELECT n.id, n.send_id, u.username AS "to", w.username AS "from", n.words, n.ink, n.sent_at, n.printed_at
         FROM print_notes n JOIN users u ON u.id = n.user_id LEFT JOIN users w ON w.id = n.sender ORDER BY n.sent_at, n.id`,
    )
    .all();
  if (rows.length === 0) return null;
  return JSON.stringify({ notes: rows.map((row) => ({ ...row, ink: JSON.parse(row.ink) as Line[] })) }, null, 2) + '\n';
}

const isIso = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;

/** Restore printer-notes.json as printNotesExport writes it. Anything else is refused by name. */
export function restorePrintNotes(db: DB, content: string): void {
  const parsed = JSON.parse(content) as { notes?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.notes)) throw new Error(`${PRINT_NOTES_EXPORT_PATH} must hold { notes: [...] }`);
  for (const [i, value] of parsed.notes.entries()) {
    const where = `${PRINT_NOTES_EXPORT_PATH} note ${i}`;
    if (!value || typeof value !== 'object' || ![FIELDS, WALL_FIELDS].some((fields) => exactKeys(value as Record<string, unknown>, fields))) {
      throw new Error(`${where} must contain exactly ${FIELDS.join(', ')}`);
    }
    const row: Record<string, unknown> = { from: null, words: null, ...value };
    if (
      !(row.from === null || typeof row.from === 'string') || !(row.words === null || (typeof row.words === 'string' && row.words.trim())) ||
      typeof row.id !== 'string' || !row.id || typeof row.send_id !== 'string' || !SEND_ID.test(row.send_id) ||
      typeof row.to !== 'string' || !isIso(row.sent_at) || !(row.printed_at === null || isIso(row.printed_at)) || !Array.isArray(row.ink)
    ) {
      throw new Error(`${where} is malformed`);
    }
    const ink = row.ink.map((line: unknown) => {
      if (!line || typeof line !== 'object' || !exactKeys(line as Record<string, unknown>, ['c', 'p', 'w'])) throw new Error(`${where} has a malformed line`);
      return strokeBody(line as Record<string, unknown>);
    });
    const named = (username: string): string => {
      // guests: export/restore/migration: printer-notes.json finds people by username
      const user = db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get(username);
      if (!user) throw new Error(`${where}: nobody is called ${username}`);
      return user.id;
    };
    db.query('INSERT INTO print_notes (id, send_id, user_id, ink, sent_at, job_id, printed_at, sender, words) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)')
      .run(row.id, row.send_id, named(row.to), JSON.stringify(ink), row.sent_at, row.printed_at as string | null,
        row.from === null ? null : named(row.from as string), row.words as string | null);
  }
}
