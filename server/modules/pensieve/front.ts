/**
 * THE DAILY BURROW'S SETTINGS: lane F's file (F5, ISC-49, ISC-113, ISC-154).
 *
 * The front page takes the kitchen wall after five quiet minutes, but never in
 * the night hours (ISC-49): from `rest_from` until `wake_at`, house time, each
 * night. A parent sets the two times on a signed-in phone (the parents' wall
 * settings, "Night hours"); until one does, they are 9 PM to 6 AM. They are
 * stored as one row (`pensieve_front`, migration `pensieve/003_front.sql`),
 * exported as `pensieve/front.json` with the setter by username, and read back
 * by Pensieve's own restore.
 *
 * The wall reads them in its panel's Pensieve block (`front`), beside `live`:
 * which of today's slides move: a Live Photo whose silent H.264 clip
 * `motion.ts` has made and kept (ISC-162). With none of those the page shows
 * today's slides as drifting stills, and on a day with no slides either, the
 * photos in `library`: a few from the rest of the library (`standInsView`).
 * Nothing here serves a photograph.
 *
 * Every write is audited in its handler; the audit row carries the two times,
 * which are the house's settings and no one's content.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from '../../audit.ts';
import type { DB, Migration } from '../../db.ts';
import { badRequest } from '../../lib/http.ts';
import { now } from '../../lib/ids.ts';
import { inNets } from '../../lib/nets.ts';
import { exactKeys, fileText, jsonRows, validIso } from '../../lib/restore.ts';
import type { TextNormalization } from '../../lib/text.ts';
import type { ExportFile, RestorePeople, Route, ViewCtx } from '../../module.ts';
import { requireParent } from './mapping.ts';
import * as motion from './motion.ts';
import { standInsView, type PensieveStandIn } from './view.ts';
import { isPensieveDemo } from '../../demo/index.ts';

export const READY: boolean = true;

export const MIGRATIONS: Migration[] = [
  { name: 'pensieve/003_front.sql', sql: readFileSync(join(import.meta.dir, '003_front.sql'), 'utf8') },
];

const FILE = 'pensieve/front.json';

/** The export paths `restoreFront` reads. */
export const FILES: readonly string[] = [FILE];

/** The night hours nobody has set yet: 9 PM to 6 AM (ISC-49). */
export const REST_DEFAULT = { from: '21:00', to: '06:00' } as const;

/** Demo weather summary on The Daily Burrow front page. */
export type FrontWeather = { temp: number; summary: string; high: number; low: number };

/** The front page's settings as the wall reads them: shaped like `PensieveFront` in `client/src/api.ts`. */
export type FrontView = {
  rest: { from: string; to: string };
  live: motion.MotionLiveEntry[];
  weather?: FrontWeather | null;
  /** Photos from other days, only while the wall has none of this day. */
  library?: PensieveStandIn[];
};

/** A time as the night hours take it: HH:MM, 00:00 to 23:45, on a quarter hour. */
const QUARTER = /^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/;

export function restTime(value: unknown, what: string): string {
  if (typeof value !== 'string' || !QUARTER.test(value)) throw badRequest(`${what} is a time on a quarter hour, written HH:MM`);
  return value;
}

/** The two times, checked as a write checks them: each on a quarter hour, never the same. */
export function restHours(from: unknown, to: unknown): { from: string; to: string } {
  const rest = { from: restTime(from, 'when the wall rests'), to: restTime(to, 'when it wakes') };
  if (rest.from === rest.to) throw badRequest('the wall cannot rest and wake at the same time');
  return rest;
}

type FrontRow = { rest_from: string; wake_at: string; set_by: string; set_at: string };

function frontRow(db: DB): FrontRow | null {
  return db.query<FrontRow, []>('SELECT rest_from, wake_at, set_by, set_at FROM pensieve_front WHERE id = 1').get() ?? null;
}

/** The night hours the wall keeps now: the parent's, or the default until one sets them. */
export function restOf(db: DB): { from: string; to: string } {
  const row = frontRow(db);
  return row ? { from: row.rest_from, to: row.wake_at } : { ...REST_DEFAULT };
}

/**
 * The wall panel's `front`: the night hours, and which of today's slides move
 * (`motion.ts`): those whose silent clip is ready. Asking also queues the
 * making of the rest, in the background; this never waits for it.
 */
export function panelFront(ctx: ViewCtx): FrontView | undefined {
  const { slides } = standInsView(ctx.db);
  const library = slides.length ? { library: slides } : {};
  if (!motion.READY) return { rest: restOf(ctx.db), live: [], ...library };
  if (isPensieveDemo(ctx.db)) {
    return {
      rest: restOf(ctx.db),
      live: motion.motionLive(ctx.db),
      weather: { temp: 72, summary: 'Clear skies', high: 75, low: 54 },
    };
  }
  if (ctx.ip && inNets(ctx.ip, process.env.BURROW_WALL_NETS)) {
    return { rest: restOf(ctx.db), live: motion.motionLive(ctx.db), ...library };
  }
  motion.warmMotion(ctx.db);
  return { rest: restOf(ctx.db), live: [], ...library };
}

/** The parents' page: the two times, and whether a parent has set them. */
function frontPage(db: DB) {
  return { rest: restOf(db), set: frontRow(db) !== null };
}
export type FrontPage = ReturnType<typeof frontPage>;

/** The night hours, on a parent's phone (ISC-49). A parent's own agent reaches them through pensieve:keeper. */
export const ROUTES: Route[] = [
  { method: 'GET', path: '/front', scope: 'pensieve:read', admin: true, handler: ctx => {
    requireParent(ctx);
    return frontPage(ctx.db);
  } },
  { method: 'PUT', path: '/front', scope: 'pensieve:write', admin: true, handler: async ctx => {
    const parent = requireParent(ctx);
    const body = await ctx.body<unknown>();
    const sent = body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body) || !(exactKeys(sent, ['from', 'to']) || exactKeys(sent, ['from']) || exactKeys(sent, ['to']))) {
      throw badRequest('Send { from, to }, or only the one you changed: when the wall rests and when it wakes, HH:MM.');
    }
    ctx.db.transaction(() => {
      // An end not sent stays as the house has it, so two parents moving different ends never undo each other.
      const held = restOf(ctx.db);
      const rest = restHours('from' in sent ? sent.from : held.from, 'to' in sent ? sent.to : held.to);
      ctx.db.query(
        `INSERT INTO pensieve_front (id, rest_from, wake_at, set_by, set_at) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET rest_from = excluded.rest_from, wake_at = excluded.wake_at,
           set_by = excluded.set_by, set_at = excluded.set_at`,
      ).run(rest.from, rest.to, parent, now());
      // The house's two times; no one's content.
      audit(ctx.db, ctx.actor, 'pensieve.front.rest', 'night', { from: rest.from, to: rest.to });
    }).immediate();
    return frontPage(ctx.db);
  } },
];

// ── the export ───────────────────────────────────────────────────────────────

const KEYS = ['from', 'to', 'set_by', 'set_at'];

/** `pensieve/front.json`: the night hours a parent set, with who and when. No file until one does. */
export function exportFront(db: DB, _text?: TextNormalization): ExportFile[] {
  const row = db.query<FrontRow & { who: string }, []>(
    // guests: export/restore/migration: the setter is a parent, named by username
    `SELECT f.rest_from, f.wake_at, f.set_by, f.set_at, COALESCE(u.username, u.name) AS who
       FROM pensieve_front f JOIN users u ON u.id = f.set_by WHERE f.id = 1`,
  ).get();
  if (!row) return [];
  const out = [{ from: row.rest_from, to: row.wake_at, set_by: row.who, set_at: row.set_at }];
  return [{ path: FILE, content: `${JSON.stringify(out, null, 2)}\n` }];
}

/** Reads exactly the files named in `FILES`; called inside Pensieve's one restore transaction. */
export function restoreFront(db: DB, files: readonly ExportFile[], people: RestorePeople, _text: TextNormalization): void {
  const content = fileText(files, FILE);
  if (content === undefined) return;
  const rows = jsonRows(content, FILE);
  if (rows.length !== 1) throw new Error(`${FILE} holds the house's one pair of night hours`);
  const row = rows[0]!;
  const where = `${FILE} row 0`;
  if (!exactKeys(row, KEYS) || !validIso(row.set_at)) throw new Error(`${where} is malformed`);
  let rest: { from: string; to: string };
  try {
    rest = restHours(row.from, row.to);
  } catch {
    throw new Error(`${where} has night hours a parent could not have set`);
  }
  // The setter was a parent when they set them; a later change to their role leaves the row as written.
  const setBy = people.byUsername(row.set_by) ?? people.byName(row.set_by) ?? undefined;
  if (!setBy) throw new Error(`${where} names no parent`);
  db.query('INSERT INTO pensieve_front (id, rest_from, wake_at, set_by, set_at) VALUES (1, ?, ?, ?, ?)')
    .run(rest.from, rest.to, setBy, row.set_at as string);
}
