/**
 * THE WALL'S OWN EVENTS: lane H's file (run ISA wall-kit F7,
 * ISC-62, ISC-65, ISC-69, ISC-117, ISC-118, ISC-143).
 *
 * Which events the wall added, by id, and the parents' switch. Ids only: no
 * title, location, account or time ever reaches the table or the export, so
 * after a restore the wall still knows its own events from their ids alone and
 * the next sync brings back what they say.
 *
 * The export is `calendar/wall-events.json`, written only once the house has a
 * wall row or the switch is on, so a house holding only the mirror has no
 * `calendar/` folder. The restore checks the whole file before writing a row.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB, Migration } from '../../db.ts';
import { nameFor } from '../../lib/guests.ts';
import type { TextNormalization } from '../../lib/text.ts';
import type { ExportFile, RestorePeople } from '../../module.ts';
import type { CalendarEvent } from './types.ts';
import { isWallId } from './write/ids.ts';

export const READY: boolean = true;

export const MIGRATIONS: Migration[] = [
  { name: 'calendar/002_wall_events.sql', sql: readFileSync(join(import.meta.dir, 'wall-events.sql'), 'utf8') },
];

export const WALL_EVENTS_FILE = 'calendar/wall-events.json';
/** The export paths `restoreWallEvents` reads. */
export const FILES: readonly string[] = [WALL_EVENTS_FILE];

const VIAS = ['wall', 'voice'] as const;
const STATES = ['pending', 'saved', 'removed', 'abandoned'] as const;

/**
 * The same events, each the wall added and proved its own carrying `added_by`
 * named as `viewerId` calls that person (the wall is `''`); every other event
 * is returned untouched, with no `added_by` key.
 */
export function withAddedBy(db: DB, events: CalendarEvent[], viewerId: string | null): CalendarEvent[] {
  const ids = events.filter((e) => e.feed === 'family').map((e) => e.id.slice('family:'.length)).filter(isWallId);
  if (ids.length === 0) return events;
  // guests: filtered by helper: every adder's name goes through nameFor for its viewer (the bare wall is '')
  const rows = db
    .query<{ google_id: string; added_by: string; name: string }, string[]>(
      `SELECT w.google_id, w.added_by, u.name FROM calendar_wall_events w JOIN users u ON u.id = w.added_by
        WHERE w.state = 'saved' AND w.google_id IN (${ids.map(() => '?').join(', ')})`,
    )
    .all(...ids);
  const adders = new Map(rows.map((row) => [row.google_id, nameFor(db, row.added_by, row.name, viewerId)]));
  return events.map((event) => {
    const name = event.feed === 'family' ? adders.get(event.id.slice('family:'.length)) : undefined;
    return name === undefined ? event : { ...event, added_by: { name } };
  });
}

type WallLocalEvent = {
  title: string;
  all_day: boolean;
  start_at: number | null;
  end_at: number | null;
  start_date: string | null;
  end_date: string | null;
  updated_at: string;
};

type WallEventItem = {
  id: string;
  added_by: string;
  via: string;
  state: string;
  local?: WallLocalEvent;
};

type WallFile = { version: 1; allow_adds: boolean; events: WallEventItem[] };

const LOCAL_KEYS = ['title', 'all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'updated_at'] as const;

export function exportWallEvents(db: DB, _text?: TextNormalization): ExportFile[] {
  // guests: export/restore/migration: a row names who added the event, as the house knows them
  const rawEvents = db
    .query<{ id: string; added_by: string; via: string; state: string }, []>(
      `SELECT w.google_id AS id, u.name AS added_by, w.via, w.state
         FROM calendar_wall_events w JOIN users u ON u.id = w.added_by ORDER BY w.google_id`,
    )
    .all();
  const findLocal = db.query<
    {
      title: string;
      all_day: number;
      start_at: number | null;
      end_at: number | null;
      start_date: string | null;
      end_date: string | null;
      updated_at: string;
    },
    [string]
  >(
    `SELECT title, all_day, start_at, end_at, start_date, end_date, updated_at
       FROM calendar_events
      WHERE id = 'family:' || ? AND updated_at LIKE '%+00:00'`,
  );
  const events: WallEventItem[] = rawEvents.map((row) => {
    const local = row.state === 'saved' ? findLocal.get(row.id) : null;
    if (!local) return row;
    return {
      ...row,
      local: {
        title: local.title,
        all_day: local.all_day === 1,
        start_at: local.start_at,
        end_at: local.end_at,
        start_date: local.start_date,
        end_date: local.end_date,
        updated_at: local.updated_at,
      },
    };
  });
  const allowAdds = db.query<{ allow_adds: number }, []>('SELECT allow_adds FROM calendar_wall_setting WHERE id = 1').get()?.allow_adds === 1;
  if (events.length === 0 && !allowAdds) return [];
  const file: WallFile = { version: 1, allow_adds: allowAdds, events };
  return [{ path: WALL_EVENTS_FILE, content: `${JSON.stringify(file, null, 2)}\n` }];
}

function exactKeys(value: unknown, keys: readonly string[], where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${WALL_EVENTS_FILE}: ${where} is not an object`);
  const got = Object.keys(value).sort();
  if (got.join(',') !== [...keys].sort().join(',')) throw new Error(`${WALL_EVENTS_FILE}: ${where} must have exactly ${keys.join(', ')}`);
  return value as Record<string, unknown>;
}

function readLocalEvent(raw: unknown, where: string): WallLocalEvent {
  const local = exactKeys(raw, LOCAL_KEYS, `${where} local`);
  if (typeof local.title !== 'string' || local.title.trim() === '') {
    throw new Error(`${WALL_EVENTS_FILE}: ${where} local title must be a non-empty string`);
  }
  if (typeof local.all_day !== 'boolean') {
    throw new Error(`${WALL_EVENTS_FILE}: ${where} local all_day must be true or false`);
  }
  if (typeof local.updated_at !== 'string' || Number.isNaN(Date.parse(local.updated_at))) {
    throw new Error(`${WALL_EVENTS_FILE}: ${where} local updated_at must be an ISO timestamp`);
  }
  const updatedAt = local.updated_at.endsWith('+00:00')
    ? local.updated_at
    : new Date(local.updated_at).toISOString().replace('Z', '+00:00');
  if (local.all_day) {
    if (local.start_at !== null || local.end_at !== null || typeof local.start_date !== 'string' || typeof local.end_date !== 'string') {
      throw new Error(`${WALL_EVENTS_FILE}: ${where} local all-day dates are malformed`);
    }
    return {
      title: local.title,
      all_day: true,
      start_at: null,
      end_at: null,
      start_date: local.start_date,
      end_date: local.end_date,
      updated_at: updatedAt,
    };
  }
  if (
    typeof local.start_at !== 'number' ||
    !Number.isFinite(local.start_at) ||
    typeof local.end_at !== 'number' ||
    !Number.isFinite(local.end_at) ||
    local.start_date !== null ||
    local.end_date !== null
  ) {
    throw new Error(`${WALL_EVENTS_FILE}: ${where} local timed instants are malformed`);
  }
  return {
    title: local.title,
    all_day: false,
    start_at: local.start_at,
    end_at: local.end_at,
    start_date: null,
    end_date: null,
    updated_at: updatedAt,
  };
}

/** Reads exactly the files named in `FILES`; called inside the calendar's one restore transaction. */
export function restoreWallEvents(db: DB, files: readonly ExportFile[], people: RestorePeople, _text: TextNormalization): void {
  const file = files.find(({ path }) => path === WALL_EVENTS_FILE);
  if (!file) return;
  if (typeof file.content !== 'string') throw new Error(`${WALL_EVENTS_FILE} is not a plain file`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch {
    throw new Error(`${WALL_EVENTS_FILE} is not JSON`);
  }
  const top = exactKeys(parsed, ['version', 'allow_adds', 'events'], 'the file');
  if (top.version !== 1) throw new Error(`${WALL_EVENTS_FILE}: version must be 1`);
  if (typeof top.allow_adds !== 'boolean') throw new Error(`${WALL_EVENTS_FILE}: allow_adds must be true or false`);
  if (!Array.isArray(top.events)) throw new Error(`${WALL_EVENTS_FILE}: events must be a list`);
  const seen = new Set<string>();
  const localEvents: { id: string; local: WallLocalEvent }[] = [];
  const rows = top.events.map((raw, index) => {
    const where = `event ${index + 1}`;
    const hasLocal = raw !== null && typeof raw === 'object' && !Array.isArray(raw) && 'local' in raw;
    const row = exactKeys(raw, hasLocal ? ['id', 'added_by', 'via', 'state', 'local'] : ['id', 'added_by', 'via', 'state'], where);
    if (!isWallId(row.id)) throw new Error(`${WALL_EVENTS_FILE}: ${where} has an id that is not the wall's`);
    if (seen.has(row.id)) throw new Error(`${WALL_EVENTS_FILE}: ${where} repeats an id`);
    seen.add(row.id);
    const person = people.byName(row.added_by);
    if (typeof person !== 'string') throw new Error(`${WALL_EVENTS_FILE}: ${where} names nobody in the house`);
    if (!VIAS.includes(row.via as never)) throw new Error(`${WALL_EVENTS_FILE}: ${where} has no known via`);
    if (!STATES.includes(row.state as never)) throw new Error(`${WALL_EVENTS_FILE}: ${where} has no known state`);
    if (hasLocal) {
      const local = readLocalEvent(row.local, where);
      if (row.state === 'saved') localEvents.push({ id: row.id, local });
    }
    return [row.id, person, row.via as string, row.state as string] as const;
  });
  db.query('UPDATE calendar_wall_setting SET allow_adds = ? WHERE id = 1').run(top.allow_adds ? 1 : 0);
  const insert = db.query('INSERT INTO calendar_wall_events (google_id, added_by, via, state) VALUES (?, ?, ?, ?)');
  for (const row of rows) insert.run(...row);
  if (localEvents.length > 0) {
    const stamp = localEvents[0]!.local.updated_at;
    db.query(
      `INSERT OR IGNORE INTO calendar_feeds
         (id, person_id, label, account_email, state, last_synced_at, last_error, paused_at, attempts, next_attempt_at, updated_at)
       VALUES ('family', NULL, 'Family', NULL, 'not_connected', NULL, NULL, NULL, 0, NULL, ?),
              ('work', NULL, 'Work', NULL, 'not_connected', NULL, NULL, NULL, 0, NULL, ?)`,
    ).run(stamp, stamp);
    const insertEvent = db.query(
      `INSERT OR REPLACE INTO calendar_events
         (id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date, updated_at)
       VALUES (?, 'family', ?, NULL, ?, ?, ?, ?, ?, ?)`,
    );
    for (const { id, local } of localEvents) {
      insertEvent.run(
        `family:${id}`,
        local.title,
        local.all_day ? 1 : 0,
        local.start_at,
        local.end_at,
        local.start_date,
        local.end_date,
        local.updated_at,
      );
    }
  }
}
