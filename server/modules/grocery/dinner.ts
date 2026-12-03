/**
 * DINNER: ONE LINE A DAY (run ISA wall-kit F10, ISC-91 to
 * ISC-94; Alex, Q14: "One line a day").
 *
 * A dinner is shared, like the grocery list it rides: one row per house day
 * (`grocery_dinners`), for the whole family. It is set in two ways only:
 *
 * - typed on a signed-in phone by a parent (the parents' wall settings,
 *   `PUT /dinner/:day`, `DELETE /dinner/:day`; a parent's own agent reaches
 *   the same routes through `grocery:keeper`, as every grown-up route allows);
 * - said to Pat, "Hey Pat, dinner tonight is tacos": Home Assistant calls
 *   `POST /dinner/voice` with Pat's own house account's token. That route is
 *   one of Pat's voice doors and calls their one gate first (`patDoor` in
 *   `server/lib/pat.ts`): Pat's named token holding exactly her scopes, from
 *   the wall's own networks, never through the public door. A parent's own
 *   agent sets dinner through the parents' routes above instead.
 *
 * Today and the next seven days may be set; a day gone by or past that is
 * refused. The wall reads the same window in its panel block (`dinner`), and
 * a day with no row is simply absent, so a day with no dinner says nothing
 * about dinner and yesterday's line is never today's (the panel counts from
 * its own instant, and the wall's one day rule, `todaysPanel`, withholds the
 * field from a panel held from another house day).
 *
 * Every write is audited in its handler; the audit row names the day and how
 * it was set, never the dish.
 */
import type { DB } from '../../db.ts';
import { audit } from '../../audit.ts';
import { agentPerson } from '../../actor.ts';
import { badRequest } from '../../lib/http.ts';
import { patDoor } from '../../lib/pat.ts';
import { isDemoMode } from '../../demo/index.ts';
import { now } from '../../lib/ids.ts';
import { encodeMarker } from '../../lib/marker.ts';
import { exactKeys, markerRowsByLine, remapUser, validDay, validIso } from '../../lib/restore.ts';
import type { Ctx, ExportFile, RestorePeople, Route, ViewCtx } from '../../module.ts';
import { houseTimeZone } from '../calendar/time.ts';

/** The days a dinner may be set for: today and the next seven (ISC-91). */
export const DINNER_DAYS_AHEAD = 7;
/** The longest line, in characters; the wall's place fits it at its smallest type with an ellipsis past that. */
export const DISH_MAX = 60;
/** How many dishes the phone offers as "had before". */
export const RECENT_DISHES = 8;

export type DinnerVia = 'phone' | 'voice';
export type GroceryDinner = { day: string; dish: string };

// ---------------------------------------------------------------- the house day

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** The house day an instant falls on, YYYY-MM-DD, in the family's zone (the calendar's BURROW_TZ rule). */
export function houseDayOf(at: Date): string {
  const zone = houseTimeZone();
  let format = dayFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(zone, format);
  }
  return format.format(at);
}

/** A YYYY-MM-DD day `n` days on (or back), by the calendar alone: no clock, no zone, no 24-hour assumption. */
export function addDays(day: string, n: number): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
}

/** Today and the next DINNER_DAYS_AHEAD days, in order. */
export function dinnerWindow(today: string): string[] {
  return Array.from({ length: DINNER_DAYS_AHEAD + 1 }, (_, index) => addDays(today, index));
}

let clock: () => Date = () => new Date();
/** Tests only: the instant the routes read as now. Pass nothing to go back to the real clock. */
export function setDinnerClock(next?: () => Date): void {
  clock = next ?? (() => new Date());
}

// ---------------------------------------------------------------- the line

const PICTURE = /[\p{Extended_Pictographic}\u{FE0F}\u{1F1E6}-\u{1F1FF}]/u;
const INVISIBLE = /[\p{Cc}\p{Cf}]/u;

/**
 * One dinner line from what was typed or said: spaces collapsed and trimmed,
 * at least one character and at most DISH_MAX. The kitchen wall has no emoji
 * font, so a picture character is refused in words rather than drawn as an
 * empty box; so is anything invisible.
 */
export function dishText(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('dinner needs a line of words');
  const dish = value.replace(/\s+/g, ' ').trim();
  if (!dish) throw badRequest('dinner needs a line of words');
  if (PICTURE.test(dish)) throw badRequest('dinner is words only: the kitchen wall cannot draw emoji');
  if (INVISIBLE.test(dish)) throw badRequest('dinner is words only');
  // The export writes a dish on its own line beside its `<!-- grocery-dinner:… -->` marker, so a dish may never open a comment.
  if (dish.includes('<!--')) throw badRequest('dinner is words only');
  if ([...dish].length > DISH_MAX) throw badRequest(`dinner is one short line: ${DISH_MAX} letters at most`);
  return dish;
}

/** A day a dinner may be set for, against today's house day; refused in words otherwise. */
export function dinnerDay(value: unknown, today: string): string {
  if (!validDay(value)) throw badRequest('a dinner day is written YYYY-MM-DD');
  if (value < today) throw badRequest('that day has gone by');
  if (value > addDays(today, DINNER_DAYS_AHEAD)) throw badRequest(`dinner can be set ${DINNER_DAYS_AHEAD} days ahead at most`);
  return value;
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const weekdayOf = (day: string) => new Date(`${day}T00:00:00.000Z`).getUTCDay();

/**
 * The day Pat heard: nothing, "today" or "tonight" is today; "tomorrow" is
 * tomorrow; a weekday's name is the next such day, today included; a
 * YYYY-MM-DD is itself. Each is then held to the window.
 */
export function spokenDay(value: unknown, today: string): string {
  if (value === undefined || value === null || value === '') return today;
  if (typeof value !== 'string') throw badRequest('a dinner day is a word or YYYY-MM-DD');
  const word = value.trim().toLowerCase();
  if (word === 'today' || word === 'tonight') return today;
  if (word === 'tomorrow') return addDays(today, 1);
  const weekday = WEEKDAYS.indexOf(word as (typeof WEEKDAYS)[number]);
  if (weekday !== -1) return addDays(today, (weekday - weekdayOf(today) + 7) % 7);
  return dinnerDay(word, today);
}

/** What Pat says back: "Dinner tonight is tacos." */
export function saidBack(day: string, today: string, dish: string): string {
  const ahead = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const name = WEEKDAYS[weekdayOf(day)]!;
  const when = ahead === 0 ? 'tonight'
    : ahead === 1 ? 'tomorrow'
      : ahead === 7 ? `next ${name[0]!.toUpperCase()}${name.slice(1)}`
        : `on ${name[0]!.toUpperCase()}${name.slice(1)}`;
  return `Dinner ${when} is ${dish}.`;
}

// ---------------------------------------------------------------- the store

type DinnerRow = { day: string; dish: string; via: DinnerVia; set_by: string; set_at: string };

/** The dinners set for today and the next seven days, by day; a day with none is absent. */
export function dinnersAhead(db: DB, today: string): GroceryDinner[] {
  const rows = db
    .query<GroceryDinner, [string, string]>(
      'SELECT day, dish FROM grocery_dinners WHERE day >= ? AND day <= ? ORDER BY day',
    )
    .all(today, addDays(today, DINNER_DAYS_AHEAD));
  if (rows.length === 0 && isDemoMode()) {
    const anyRow = db.query<{ one: number }, []>('SELECT 1 AS one FROM grocery_dinners LIMIT 1').get();
    if (!anyRow) {
      return [
        { day: today, dish: 'Crispy beef tacos with cilantro lime rice' },
        { day: addDays(today, 1), dish: 'Wood-fired margherita pizza night' },
        { day: addDays(today, 2), dish: 'Lemon herb roast chicken and potatoes' },
      ];
    }
  }
  return rows;
}

/** The wall's `dinner` field: the window's dinners, or nothing at all when none is set. */
export function panelDinner(ctx: ViewCtx): GroceryDinner[] | undefined {
  const dinners = dinnersAhead(ctx.db, houseDayOf(ctx.today));
  return dinners.length ? dinners : undefined;
}

/**
 * Writes a day's line and, in the same transaction, `record`: the handler's own
 * audit call (the repo's audit sweep reads `audit(` in each mutating handler).
 */
function writeDinner(db: DB, row: DinnerRow, record: () => void): void {
  db.transaction(() => {
    db.query(
      `INSERT INTO grocery_dinners (day, dish, via, set_by, set_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET dish = excluded.dish, via = excluded.via,
         set_by = excluded.set_by, set_at = excluded.set_at`,
    ).run(row.day, row.dish, row.via, row.set_by, row.set_at);
    record();
  }).immediate();
}

/** Who set it: the signed-in parent, or the person an agent's token is bound to. */
function setter(ctx: Ctx): string {
  return ctx.actor.kind === 'user' ? ctx.actor.user.id : agentPerson(ctx.db, ctx.actor, null);
}

/** The phone's view: the window, each day with its line or none, and the dishes had before. */
function dinnerState(db: DB, today: string) {
  const set = new Map(
    db
      .query<{ day: string; dish: string; via: DinnerVia }, [string, string]>(
        'SELECT day, dish, via FROM grocery_dinners WHERE day >= ? AND day <= ?',
      )
      .all(today, addDays(today, DINNER_DAYS_AHEAD))
      .map((row) => [row.day, row]),
  );
  const before = db
    .query<{ dish: string }, [string]>('SELECT dish FROM grocery_dinners WHERE day < ? ORDER BY day DESC')
    .all(today)
    .map(({ dish }) => dish);
  const recent: string[] = [];
  const seen = new Set<string>();
  for (const dish of before) {
    const key = dish.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recent.push(dish);
    if (recent.length === RECENT_DISHES) break;
  }
  return {
    today,
    days: dinnerWindow(today).map((day) => {
      const row = set.get(day);
      return { day, dish: row?.dish ?? null, via: row?.via ?? null };
    }),
    recent,
  };
}

export type DinnerState = ReturnType<typeof dinnerState>;

async function objectBody(ctx: Ctx): Promise<Record<string, unknown>> {
  const body = await ctx.body<unknown>();
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('dinner needs a line of words');
  return body as Record<string, unknown>;
}

export const dinnerRoutes: Route[] = [
  {
    method: 'GET',
    path: '/dinner',
    scope: 'grocery:read',
    handler: (ctx) => dinnerState(ctx.db, houseDayOf(clock())),
  },
  {
    method: 'PUT',
    path: '/dinner/:day',
    scope: 'grocery:write',
    admin: true,
    handler: async (ctx) => {
      const body = await objectBody(ctx);
      const today = houseDayOf(clock());
      const day = dinnerDay(ctx.params.day, today);
      const dish = dishText(body.dish);
      // The day and the way it was set; never the dish.
      writeDinner(ctx.db, { day, dish, via: 'phone', set_by: setter(ctx), set_at: now() },
        () => audit(ctx.db, ctx.actor, 'grocery.dinner.set', day, { via: 'phone' }));
      return dinnerState(ctx.db, today);
    },
  },
  {
    method: 'DELETE',
    path: '/dinner/:day',
    scope: 'grocery:write',
    admin: true,
    handler: (ctx) => {
      const today = houseDayOf(clock());
      const day = dinnerDay(ctx.params.day, today);
      ctx.db.transaction(() => {
        const cleared = ctx.db.query('DELETE FROM grocery_dinners WHERE day = ?').run(day).changes;
        audit(ctx.db, ctx.actor, 'grocery.dinner.clear', day, { cleared: cleared > 0 });
      }).immediate();
      return dinnerState(ctx.db, today);
    },
  },
  {
    method: 'POST',
    path: '/dinner/voice',
    scope: 'grocery:write',
    handler: async (ctx) => {
      // Pat's voice doors share one gate (server/lib/pat.ts).
      const person = patDoor(ctx);
      const body = await objectBody(ctx);
      const today = houseDayOf(clock());
      const dish = dishText(body.dish);
      const day = spokenDay(body.day, today);
      // The day and the way it was set; never the dish.
      writeDinner(ctx.db, { day, dish, via: 'voice', set_by: person, set_at: now() },
        () => audit(ctx.db, ctx.actor, 'grocery.dinner.set', day, { via: 'voice' }));
      return { day, dish, said: saidBack(day, today, dish) };
    },
  },
];

// ---------------------------------------------------------------- export and restore

export const DINNER_FILE = 'grocery/dinner.md';
const DINNER_KEYS = ['day', 'dish', 'set_at', 'set_by', 'via'];

/** `grocery/dinner.md`: every dinner the house has set, by day, each with its marker. None set, no file. */
export function exportDinners(db: DB): ExportFile[] {
  const rows = db
    // guests: export/restore/migration: household-readable durable content preserves authors
    .query<DinnerRow, []>(
      `SELECT d.day, d.dish, d.via, u.name AS set_by, d.set_at
         FROM grocery_dinners d JOIN users u ON u.id = d.set_by
        ORDER BY d.day`,
    )
    .all();
  if (rows.length === 0) return [];
  const inline = (value: string) => value.replace(/\s+/g, ' ').trim();
  const body = rows.map((row) =>
    `## ${row.day}\n\n${inline(row.dish)}\n\n` +
    `- Set by: ${inline(row.set_by)}, ${row.via === 'voice' ? 'said to Pat' : 'typed on a phone'}\n` +
    `- Set: ${row.set_at}\n\n` +
    `<!-- grocery-dinner:${encodeMarker(row)} -->`,
  ).join('\n\n');
  return [{ path: DINNER_FILE, content: `# Dinner\n\nOne line a day, the family's own record of what was for dinner.\n\n${body}\n` }];
}

/** The reader of `exportDinners`: every row checked as a write would check it, before any is written. */
export function readDinners(content: string, people: RestorePeople): DinnerRow[] {
  const rows = markerRowsByLine(content, 'grocery-dinner', (index) => `grocery dinner marker ${index} is malformed`);
  const days = new Set<string>();
  return rows.map((row, index) => {
    const malformed = `grocery dinner marker ${index} is malformed`;
    if (!exactKeys(row, DINNER_KEYS) || !validDay(row.day) || typeof row.dish !== 'string'
      || (row.via !== 'phone' && row.via !== 'voice') || !validIso(row.set_at)) {
      throw new Error(malformed);
    }
    let dish: string;
    try {
      dish = dishText(row.dish);
    } catch {
      throw new Error(malformed);
    }
    if (dish !== row.dish || days.has(row.day)) throw new Error(malformed);
    days.add(row.day);
    const setBy = remapUser(people, row.set_by, malformed);
    if (!setBy) throw new Error(malformed);
    return { day: row.day, dish, via: row.via, set_by: setBy, set_at: row.set_at as string };
  });
}

/** Writes rows `readDinners` returned; the caller holds the transaction. */
export function insertDinners(db: DB, rows: readonly DinnerRow[]): void {
  for (const row of rows) {
    db.query('INSERT INTO grocery_dinners (day, dish, via, set_by, set_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.day, row.dish, row.via, row.set_by, row.set_at);
  }
}
