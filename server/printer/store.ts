/**
 * The daily printout's settings and queue (core migration 014).
 *
 * People: who gets a printout, their Home Assistant input_datetime helper and
 * the fallback time used when Home Assistant has no answer. Jobs: what the
 * Pi's print agent claims. A claimed job that is not reported printed within
 * CLAIM_TIMEOUT_MS can be claimed again, so a printer that was off or a
 * dropped connection does not lose the day's sheet.
 */
import type { DB } from '../db.ts';
import { badRequest, notFound } from '../lib/http.ts';
import { rid } from '../lib/ids.ts';

/** `summary` is the AI helper's few sentences above the lists (server/printer/summary.ts); a slip never has it alone. */
export const PRINT_SECTIONS = ['summary', 'weather', 'calendar', 'tasks'] as const;
export type PrintSection = (typeof PRINT_SECTIONS)[number];
export const DEFAULT_SECTIONS: readonly PrintSection[] = ['weather', 'calendar', 'tasks'];

export type PrintPerson = { user_id: string; enabled: boolean; fallback_time: string; ha_entity: string | null; sections: PrintSection[] };
/** `note`: a slip that holds only notes sent to that person (server/printer/notes.ts). */
export type PrintReason = 'daily' | 'button' | 'test' | 'note';
type JobRow = { id: string; day: string; requested_at: string; claimed_at: string | null; printed_at: string | null };
/** A slip for one person. */
export type PersonJob = JobRow & { user_id: string; reason: PrintReason };
/** The house's grocery list (core migration 021): nobody's in particular, and written out as the printer takes it. */
export type GroceryJob = JobRow & { user_id: null; reason: 'grocery' };
export type PrintJob = PersonJob | GroceryJob;

export const DEFAULT_PRINT_TIME = '06:30';
/** How late a daily print may still go out after its time (a server restart, Home Assistant moving the time back). */
export const DAILY_GRACE_MS = 2 * 60 * 60 * 1_000;
/** A claim not reported printed within this is offered again. */
export const CLAIM_TIMEOUT_MS = 2 * 60 * 1_000;
/** Jobs older than this are swept, printed or not. */
export const JOB_TTL_MS = 2 * 24 * 60 * 60 * 1_000;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ENTITY = /^input_datetime\.[a-z0-9_]{1,240}$/;

export function isPrintTime(value: unknown): value is string {
  return typeof value === 'string' && TIME.test(value);
}

export function isHelperEntity(value: unknown): value is string {
  return typeof value === 'string' && ENTITY.test(value);
}

type PersonRow = { user_id: string; enabled: number; fallback_time: string; ha_entity: string | null; sections: string };
const person = (row: PersonRow): PrintPerson => ({
  user_id: row.user_id, enabled: row.enabled === 1, fallback_time: row.fallback_time, ha_entity: row.ha_entity,
  sections: parseSections(row.sections) ?? [...DEFAULT_SECTIONS],
});

/** A stored or sent section list: known names, no repeats, at least one besides the summary. Null when it is not one. */
export function parseSections(value: unknown): PrintSection[] | null {
  const list = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(list) || list.length === 0) return null;
  const out: PrintSection[] = [];
  for (const item of list) {
    if (!(PRINT_SECTIONS as readonly unknown[]).includes(item) || out.includes(item as PrintSection)) return null;
    out.push(item as PrintSection);
  }
  return out.some((section) => section !== 'summary') ? out : null;
}

export function printPeople(db: DB): PrintPerson[] {
  return db.query<PersonRow, []>('SELECT user_id, enabled, fallback_time, ha_entity, sections FROM print_people ORDER BY user_id').all().map(person);
}

/** Validate a person's settings patch: only enabled, fallback_time and ha_entity, each well formed, at least one. */
export function printPersonPatch(input: unknown): Partial<Omit<PrintPerson, 'user_id'>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badRequest('send enabled, fallback_time, ha_entity and/or sections');
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0) throw badRequest('send enabled, fallback_time, ha_entity and/or sections');
  const patch: Partial<Omit<PrintPerson, 'user_id'>> = {};
  for (const [key, value] of entries) {
    if (key === 'enabled') {
      if (typeof value !== 'boolean') throw badRequest('enabled is true or false');
      patch.enabled = value;
    } else if (key === 'fallback_time') {
      if (!isPrintTime(value)) throw badRequest('fallback_time is HH:MM, 24-hour');
      patch.fallback_time = value;
    } else if (key === 'ha_entity') {
      if (value !== null && value !== '' && !isHelperEntity(value)) throw badRequest('ha_entity is an input_datetime helper, like input_datetime.gabriel_print_time');
      patch.ha_entity = value === '' ? null : (value as string | null);
    } else if (key === 'sections') {
      const sections = Array.isArray(value) ? parseSections(value) : null;
      if (!sections) throw badRequest(`sections is a list of one or more of ${DEFAULT_SECTIONS.join(', ')}, each once, with or without summary`);
      patch.sections = sections;
    } else {
      throw badRequest(`unknown printer setting: ${key}`);
    }
  }
  return patch;
}

export function setPrintPerson(db: DB, userId: string, patch: Partial<Omit<PrintPerson, 'user_id'>>): PrintPerson {
  // guests: returns no other person's name: identity or authorization lookup
  if (!db.query('SELECT 1 FROM users WHERE id = ?').get(userId)) throw notFound('no such person');
  db.query('INSERT INTO print_people (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING').run(userId);
  if (patch.enabled !== undefined) db.query('UPDATE print_people SET enabled = ? WHERE user_id = ?').run(patch.enabled ? 1 : 0, userId);
  if (patch.fallback_time !== undefined) db.query('UPDATE print_people SET fallback_time = ? WHERE user_id = ?').run(patch.fallback_time, userId);
  if (patch.ha_entity !== undefined) db.query('UPDATE print_people SET ha_entity = ? WHERE user_id = ?').run(patch.ha_entity, userId);
  if (patch.sections !== undefined) db.query('UPDATE print_people SET sections = ? WHERE user_id = ?').run(patch.sections.join(','), userId);
  return printPerson(db, userId)!;
}

export function printPerson(db: DB, userId: string): PrintPerson | null {
  const row = db.query<PersonRow, [string]>('SELECT user_id, enabled, fallback_time, ha_entity, sections FROM print_people WHERE user_id = ?').get(userId);
  return row ? person(row) : null;
}

/**
 * An input_datetime helper's state as HH:MM, when it holds a time of day:
 * "06:45:00" (time only) or "2026-12-04 06:45:00" (date and time). Anything
 * else (unknown, unavailable, a date only) is no answer.
 */
export function helperTime(state: string | undefined | null): string | null {
  if (typeof state !== 'string') return null;
  const m = /^(?:\d{4}-\d{2}-\d{2}[ T])?(\d{2}):(\d{2})(?::\d{2})?$/.exec(state.trim());
  if (!m) return null;
  const hhmm = `${m[1]}:${m[2]}`;
  return isPrintTime(hhmm) ? hhmm : null;
}

/**
 * Whether a person's daily print is due at house clock `nowHHMM` (both HH:MM,
 * same house day): at or after the time, and no more than DAILY_GRACE_MS late.
 */
export function dailyDue(timeHHMM: string, nowHHMM: string): boolean {
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const late = minutes(nowHHMM) - minutes(timeHHMM);
  return late >= 0 && late * 60_000 <= DAILY_GRACE_MS;
}

/** Queue a job. A daily job is made at most once per person per day: returns null if it already was. */
export function enqueue(db: DB, userId: string, reason: PrintReason, day: string, at: Date): PersonJob | null {
  const id = rid('print');
  const result = db
    .query('INSERT INTO print_jobs (id, user_id, reason, day, requested_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .run(id, userId, reason, day, at.toISOString());
  if (result.changes === 0) return null;
  return job(db, id) as PersonJob;
}

/**
 * Queue the grocery list, unless one is already waiting for the printer: that one prints the list as it then stands,
 * so a second would be the same slip twice. `made` is false when it was already waiting.
 */
export function enqueueGroceries(db: DB, day: string, at: Date): { job: GroceryJob; made: boolean } {
  const waiting = pendingJobs(db).find((j): j is GroceryJob => j.reason === 'grocery');
  if (waiting) return { job: waiting, made: false };
  const id = rid('print');
  db.query("INSERT INTO print_jobs (id, user_id, reason, day, requested_at) VALUES (?, NULL, 'grocery', ?, ?)").run(id, day, at.toISOString());
  return { job: job(db, id) as GroceryJob, made: true };
}

export function job(db: DB, id: string): PrintJob | null {
  return db.query<PrintJob, [string]>('SELECT id, user_id, reason, day, requested_at, claimed_at, printed_at FROM print_jobs WHERE id = ?').get(id) ?? null;
}

/** Jobs not yet printed, oldest first. */
export function pendingJobs(db: DB): PrintJob[] {
  return db.query<PrintJob, []>('SELECT id, user_id, reason, day, requested_at, claimed_at, printed_at FROM print_jobs WHERE printed_at IS NULL ORDER BY requested_at, id').all();
}

/** A job handed to the agent; `first` is false when it was handed over before and never reported printed. */
export type ClaimedJob = PrintJob & { first: boolean };

/** The oldest unprinted job that is unclaimed, or whose claim has lapsed; it is claimed as of `at`. Null when there is none. */
export function claimNext(db: DB, at: Date): ClaimedJob | null {
  return db.transaction(() => {
    const lapsed = new Date(at.getTime() - CLAIM_TIMEOUT_MS).toISOString();
    const next = db
      .query<Pick<PrintJob, 'id' | 'claimed_at'>, [string]>(
        `SELECT id, claimed_at FROM print_jobs
          WHERE printed_at IS NULL AND (claimed_at IS NULL OR claimed_at <= ?)
          ORDER BY requested_at, id LIMIT 1`,
      )
      .get(lapsed);
    if (!next) return null;
    db.query('UPDATE print_jobs SET claimed_at = ? WHERE id = ?').run(at.toISOString(), next.id);
    return { ...job(db, next.id)!, first: next.claimed_at === null };
  })();
}

/** Mark a claimed job, and the notes it carried, printed. A job never claimed, or unknown, is refused. */
export function markPrinted(db: DB, id: string, at: Date): PrintJob {
  const found = job(db, id);
  if (!found) throw notFound('no such print job');
  if (found.claimed_at === null) throw badRequest('that print job was never claimed');
  if (found.printed_at === null) {
    db.transaction(() => {
      db.query('UPDATE print_jobs SET printed_at = ? WHERE id = ?').run(at.toISOString(), id);
      db.query('UPDATE print_notes SET printed_at = ? WHERE job_id = ? AND printed_at IS NULL').run(at.toISOString(), id);
    })();
  }
  return job(db, id)!;
}

/** The newest slip the agent reported printed, while it is still kept (JOB_TTL_MS); null when none is. */
export function lastPrinted(db: DB): PrintJob | null {
  return db.query<PrintJob, []>('SELECT id, user_id, reason, day, requested_at, claimed_at, printed_at FROM print_jobs WHERE printed_at IS NOT NULL ORDER BY printed_at DESC, id DESC LIMIT 1').get() ?? null;
}

/** Drop jobs, and notes printed, longer than JOB_TTL_MS ago. A note whose job is dropped unprinted waits for the next daily slip. */
export function sweepJobs(db: DB, at: Date): number {
  const before = new Date(at.getTime() - JOB_TTL_MS).toISOString();
  return db.transaction(() => {
    db.query('DELETE FROM print_notes WHERE printed_at < ?').run(before);
    // Counted by hand: `changes` would also count the notes the foreign key lets go.
    const old = db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM print_jobs WHERE requested_at < ?').get(before)!.n;
    db.query('DELETE FROM print_jobs WHERE requested_at < ?').run(before);
    return old;
  })();
}

export const PRINTER_EXPORT_PATH = 'printer.md';

/** printer.md, people by username, or null when nobody has printout settings. */
export function printerExport(db: DB): string | null {
  // guests: export/restore/migration: printer.md names people by username
  const rows = db
    .query<PersonRow & { username: string }, []>(
      `SELECT p.user_id, p.enabled, p.fallback_time, p.ha_entity, p.sections, u.username
         FROM print_people p JOIN users u ON u.id = p.user_id ORDER BY u.username`,
    )
    .all();
  if (rows.length === 0) return null;
  const body = rows
    .map((r) => `- ${r.username}: ${r.enabled === 1 ? 'on' : 'off'} ${r.fallback_time} ${r.ha_entity ?? '-'} ${r.sections}`)
    .join('\n');
  return `# Daily printout\n\n${body}\n`;
}

/** Restore printer.md as printerExport writes it; people are found by username. Anything else is refused by name. */
export function restorePrinter(db: DB, content: string): void {
  const lines = content.split('\n');
  if (lines[0] !== '# Daily printout') throw new Error(`${PRINTER_EXPORT_PATH}: expected the "# Daily printout" heading`);
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    if (line.trim() === '') continue;
    const m = /^- ([a-z0-9._-]+): (on|off) (\d{2}:\d{2}) (-|input_datetime\.[a-z0-9_]+) ([a-z,]+)$/.exec(line);
    if (!m || !isPrintTime(m[3]) || !parseSections(m[5])) throw new Error(`${PRINTER_EXPORT_PATH}: cannot read line ${JSON.stringify(line)}`);
    const [, username, onOff, time, entity, sections] = m as unknown as [string, string, string, string, string, string];
    if (seen.has(username)) throw new Error(`${PRINTER_EXPORT_PATH}: ${username} appears twice`);
    seen.add(username);
    // guests: export/restore/migration: printer.md finds people by username
    const user = db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get(username);
    if (!user) throw new Error(`${PRINTER_EXPORT_PATH}: nobody is called ${username}`);
    db.query('INSERT INTO print_people (user_id, enabled, fallback_time, ha_entity, sections) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, onOff === 'on' ? 1 : 0, time, entity === '-' ? null : entity, sections);
  }
}
