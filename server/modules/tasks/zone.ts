/**
 * ZONE MODE (Phase 48): a timed whole-house zones sprint inside Tasks.
 *
 * The Burrow keeps the clock and the truth; Home Assistant runs the house.
 * Every moment is ONE call to the script named by `BURROW_ZONE_MODE_SCRIPT`
 * (`script.turn_on` with `{ cue, message, music }`), the dinner call's shape:
 * HA owns the speakers, Pat's voice, the light effect and the music.
 *
 * The clock is in the database: a session row holds its end, and every moment
 * that has ever been claimed holds a row keyed so it can fire only once. One
 * in-process timer is armed to the next due moment, re-armed on every change,
 * and rebuilt from those rows when the module starts. A house call never
 * blocks or fails a session: it runs after the commit, bounded, and its result
 * lands on the session as which parts did or did not fire.
 */
import type { DB } from '../../db.ts';
import type { Actor } from '../../auth.ts';
import { actorPerson } from '../../actor.ts';
import { audit } from '../../audit.ts';
import { badRequest } from '../../lib/http.ts';
import { kidsOff, takesPart } from '../../lib/kids.ts';
import { rid } from '../../lib/ids.ts';
import { sharedHomeAssistant, type HomeAssistantClient } from '../../ha.ts';
import { dayOf } from '../calendar/time.ts';
import { currentPart, family, listFor } from './model.ts';

export const ZONE_CUES = ['start', 'finished', 'fifteen', 'five', 'one', 'sweep', 'buzzer', 'extend', 'stop', 'restart'] as const;
export type ZoneCue = typeof ZONE_CUES[number];
export type ZoneVia = 'home' | 'wall' | 'voice' | 'agent';
export type ZonePart = 'morning' | 'evening' | 'anytime';
export type ZoneOutcome = 'swept' | 'buzzer' | 'stopped';
/** What a house call came back with: stored on the session and on each moment. */
export type HouseResult = 'ok' | 'failed' | 'off';
/**
 * What a screen is told about one part of the house. `pending` means a cue is
 * out to Home Assistant (or waiting its turn) and has not answered yet, so the
 * part is never reported done before the house said so (C20).
 */
export type HousePart = HouseResult | 'pending';
export type ZoneLines = Record<ZoneCue, string>;
export type ZoneSettings = { minutes: number; music: string | null; lines: ZoneLines };
export type ZoneAction = 'start' | 'stop' | 'restart' | 'extend';
export type ZoneRefusal = 'already_running' | 'not_running' | 'no_zones' | 'not_allowed' | 'not_locked';
/**
 * The two house-lock cues (F6). They go through the same script call and the
 * same queue as the spoken cues, but carry no spoken line of their own, so they
 * are not settings lines: Home Assistant decides how the TV and the computers
 * lock; the Burrow decides whether the house is locked.
 */
export const ZONE_LOCK_CUES = ['lock', 'unlock'] as const;
export type ZoneLockCue = typeof ZONE_LOCK_CUES[number];
export type HouseCue = ZoneCue | ZoneLockCue;
export const HOUSE_CUES: readonly HouseCue[] = [...ZONE_CUES, ...ZONE_LOCK_CUES];
/** Why a lock lifted: the zones were swept, done after the buzzer, the session was stopped, a parent unlocked, or a newer session took it over. */
export type ZoneLockReason = 'swept' | 'all_done' | 'stopped' | 'parent' | 'superseded';
export const ZONE_LOCK_REASONS: readonly ZoneLockReason[] = ['swept', 'all_done', 'stopped', 'parent', 'superseded'];
/**
 * The house lock, for every viewer. `open` names whose zones still keep it
 * locked, and is filled only while the house is locked after its session ended
 * (a buzzer). `house` is what the house said to the last lock or unlock cue.
 */
export type ZoneLockView = {
  state: 'locked' | 'lifted' | 'none';
  since: string | null;
  lifted_at: string | null;
  reason: ZoneLockReason | null;
  lifted_by_name: string | null;
  /** `user_id` lets the wall open her list from her face; `zones` are room names ("Stairs"), as Pat says them. */
  open: { user_id: string; name: string; glyph: string; zones: string[] }[];
  house: HousePart;
};

export type ZoneModeView = {
  active: boolean;
  session: null | {
    id: string;
    part: ZonePart;
    /** The configured length, so a screen places the calls exactly where `zoneSchedule` does. */
    minutes: number;
    started_at: string;
    ends_at: string;
    now: string;
    seconds_left: number;
    started_by_name: string;
    via: ZoneVia;
    girls: { user_id: string; name: string; glyph: string; finished_at: string | null; open: { task_id: string; name: string }[]; done_count: number; total: number }[];
    house: { lights: HousePart; voice: HousePart; music: HousePart };
  };
  /**
   * `ends_at` is where the clock stood when it ended, so a swept screen can say
   * how early. Each girl carries her glyph and the zones still open for her now.
   */
  last: null | {
    id: string; ended_at: string; ends_at: string; outcome: ZoneOutcome; ended_by_name: string | null;
    /** `user_id` tells two people of one name apart. Always sent by the server; optional in the type only so older literal views still type-check. */
    girls: { user_id?: string; name: string; glyph: string; finished_at: string | null; open: { task_id: string; name: string }[] }[];
  };
  can_control: boolean;
  /** The house lock (F6). Always sent by the server; optional in the type only so older literal views still type-check. */
  lock?: ZoneLockView;
};

export const DEFAULT_ZONE_MINUTES = 30;
export const ZONE_EXTEND_MS = 5 * 60_000;
/** A moment found more than this late (a restart mid-session) is skipped, never replayed. */
export const ZONE_OVERDUE_MS = 60_000;
export const DEFAULT_ZONE_LINES: ZoneLines = {
  start: 'Zone mode is starting. Kids, get your zones done. {minutes} minutes.',
  finished: '{name} finished their zones!',
  fifteen: '{minutes} minutes left. {open}',
  five: 'Five minutes left. {open}',
  one: 'Last call! One minute left. {open}',
  sweep: 'Every zone is done. Zone mode is over!',
  buzzer: "Time's up! Zone mode is over. {open}",
  extend: 'Five more minutes!',
  stop: 'Zone mode is off.',
  restart: 'Zone mode is starting over. Kids, get your zones done. {minutes} minutes.',
};
/** The shipped lines that name the kids, as a house with the kids switch off hears them. */
const ADULT_ZONE_LINES: Partial<ZoneLines> = {
  start: 'Zone mode is starting. Get your zones done. {minutes} minutes.',
  restart: 'Zone mode is starting over. Get your zones done. {minutes} minutes.',
};
/**
 * One set of lines with the shipped words in `from` swapped for those in `to`.
 * Only a line nobody rewrote matches, so the house's own words always stay.
 */
function swapLines(lines: ZoneLines, from: Partial<ZoneLines>, to: Partial<ZoneLines>): ZoneLines {
  const next = { ...lines };
  for (const key of Object.keys(ADULT_ZONE_LINES) as ZoneCue[]) if (next[key] === from[key]) next[key] = to[key]!;
  return next;
}

/** Read on each call, so configuring the house does not require a restart. */
export function zoneScript(): string | null {
  const entity = process.env.BURROW_ZONE_MODE_SCRIPT?.trim();
  return entity && /^script\.[a-z0-9_]+$/.test(entity) ? entity : null;
}

/**
 * Whether a new session takes the house lock (F6), read on each start. Off
 * until the house's zone script knows the `lock` and `unlock` cues, so a house
 * that does not is never sent them. A lock already held still lifts, and its
 * unlock is still sent, whatever this says: a lock never sticks (C46).
 */
export function zoneLockOn(): boolean {
  return /^(1|on|true|yes)$/i.test(process.env.BURROW_ZONE_MODE_LOCK?.trim() ?? '');
}

// ── runtime: the one clock per database ──────────────────────────────────────

type TimerHandle = unknown;
export type ZoneClockOptions = {
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
  /** Finds the house client; the signal is the call's own, aborted at its bound or when a terminal cue supersedes it. */
  house?: (signal: AbortSignal) => Promise<HomeAssistantClient | undefined>;
  houseTimeoutMs?: number;
  /** How long a control waits for the house before it answers with what it knows (pending, if nothing yet). */
  briefMs?: number;
};
type InFlight = { cue: Cue; controller: AbortController; sent: boolean };
type Runtime = Required<ZoneClockOptions> & {
  armed: boolean; timer?: TimerHandle;
  /** The house worker's current run; it resolves once the queue is empty. */
  chain: Promise<void>;
  /** Cues waiting their turn, oldest first, and the one call out to the house now. */
  queue: Cue[]; inflight?: InFlight; working: boolean;
};

const MAX_DELAY = 2 ** 31 - 1;
const runtimes = new WeakMap<DB, Runtime>();

function realTimer(callback: () => void, ms: number): TimerHandle {
  const handle = setTimeout(callback, ms);
  // Never keep a test process or a stopping server alive for a countdown.
  (handle as unknown as { unref?: () => void }).unref?.();
  return handle;
}

function runtime(db: DB): Runtime {
  let rt = runtimes.get(db);
  if (!rt) {
    rt = {
      now: () => Date.now(),
      setTimer: realTimer,
      clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
      house: sharedHomeAssistant,
      houseTimeoutMs: 6_000,
      briefMs: 2_500,
      armed: false,
      chain: Promise.resolve(),
      queue: [],
      working: false,
    };
    runtimes.set(db, rt);
  }
  return rt;
}

/** Tests inject a clock, timers and a house; production uses the defaults. */
export function configureZoneMode(db: DB, options: ZoneClockOptions): void {
  const rt = runtime(db);
  for (const [key, value] of Object.entries(options)) if (value !== undefined) (rt as Record<string, unknown>)[key] = value;
}

export function zoneNow(db: DB): number { return runtime(db).now(); }

/**
 * Module start: rebuild the clock from the database (C15). Called only by the
 * server entry point through `startModules`, never by `createApp`.
 */
export function startZoneClock(db: DB, options: ZoneClockOptions = {}): void {
  configureZoneMode(db, options);
  const rt = runtime(db);
  rt.armed = true;
  // A claim left pending was cut off by the stop; it did not reach the house,
  // and the running session's house parts say so instead of an older answer.
  // (The lock cues drive no light, voice or music, so they never mark those parts.)
  db.query(`UPDATE tasks_zone_sessions SET house_lights=CASE house_lights WHEN 'off' THEN 'off' ELSE 'failed' END,
    house_voice=CASE house_voice WHEN 'off' THEN 'off' ELSE 'failed' END, house_music=CASE house_music WHEN 'off' THEN 'off' ELSE 'failed' END
    WHERE ended_at IS NULL AND id IN (SELECT session_id FROM tasks_zone_moments WHERE result='pending' AND cue NOT IN ('lock','unlock'))`).run();
  // The house is put back in step with the NEWEST session only (review rounds 2 and 3,
  // C15): if it ended and its ending never reached the house, that ending is sent
  // again; if it is still running and its latest start or restart never reached the
  // house, that is sent again. Either is sent once with no words, so nothing stale is
  // spoken. Every other cue left pending belongs to the past, so it is marked failed
  // and never replayed: an older session's stop can never undo a newer session.
  // The same rule holds the house lock in step (C46): if the newest session is locked
  // and its lock never reached the house, lock is sent once; if its lock lifted and the
  // unlock never reached the house, unlock is sent once. An older session's lock or
  // unlock is never replayed, and a lock a newer session took over sends nothing.
  const newest = db.query<ZoneSessionRow, []>('SELECT * FROM tasks_zone_sessions ORDER BY started_at DESC, rowid DESC LIMIT 1').get();
  const resend: Cue[] = [];
  if (newest) {
    const ending = db.query<{ key: string; cue: ZoneCue }, [string]>(
      `SELECT key, cue FROM tasks_zone_moments WHERE result='pending' AND session_id=? AND cue IN (${
        newest.ended_at ? "'sweep','buzzer','stop'" : "'start','restart'"}) ORDER BY due_at DESC, key DESC LIMIT 1`).get(newest.id);
    if (ending) resend.push({ session_id: newest.id, key: ending.key, cue: ending.cue, message: '', music: newest.ended_at ? null : newest.music });
  }
  // The lock follows the newest session that ever TOOK a lock, not simply the newest
  // session: a later session started with the lock switched off took no lock, so it
  // must not discard an older session's owed unlock (review round on a85281c, C46).
  const holder = db.query<ZoneSessionRow, []>(
    'SELECT * FROM tasks_zone_sessions WHERE lock_state IS NOT NULL ORDER BY started_at DESC, rowid DESC LIMIT 1').get();
  const lock = holder ? lockOwed(db, holder) : null;
  if (lock) resend.push(lock);
  const keep = resend.flatMap(c => [c.session_id, c.key]);
  db.query(`UPDATE tasks_zone_moments SET result='failed' WHERE result='pending'${
    resend.map(() => ' AND NOT (session_id=? AND key=?)').join('')}`).run(...keep);
  for (const cue of resend.filter(isLockCue)) {
    if (!claim(db, cue.session_id, cue.key, cue.cue, rt.now()))
      db.query("UPDATE tasks_zone_moments SET result='pending' WHERE session_id=? AND key=?").run(cue.session_id, cue.key);
  }
  fire(db, resend);
  tick(db);
}

/**
 * The lock cue the house is owed by this session, or none: `lock` while it is
 * locked, `unlock` once it lifted (never for a lock a newer session took over),
 * unless its latest such cue reached the house.
 */
function lockOwed(db: DB, s: ZoneSessionRow): Cue | null {
  const cue: ZoneLockCue | null = s.lock_state === 'locked' ? 'lock' : s.lock_state === 'lifted' && s.lock_reason !== 'superseded' ? 'unlock' : null;
  if (!cue) return null;
  const last = db.query<{ key: string; result: string }, [string, string]>(
    'SELECT key, result FROM tasks_zone_moments WHERE session_id=? AND cue=? ORDER BY due_at DESC, key DESC LIMIT 1').get(s.id, cue);
  if (last?.result === 'ok') return null;
  return { session_id: s.id, key: last?.key ?? (cue === 'lock' ? `${s.round}:lock` : 'unlock'), cue, message: '', music: null };
}

export function stopZoneClock(db: DB): void {
  const rt = runtimes.get(db);
  if (!rt) return;
  rt.armed = false;
  if (rt.timer !== undefined) rt.clearTimer(rt.timer);
  rt.timer = undefined;
}

/** For tests and diagnostics: is the clock running, and what timer does it hold? */
export function zoneClockState(db: DB): { armed: boolean; timer: unknown } {
  const rt = runtimes.get(db);
  return { armed: !!rt?.armed, timer: rt?.timer };
}

/** Resolves once every house call queued so far has landed its result. */
export async function zoneSettled(db: DB): Promise<void> {
  const rt = runtime(db);
  let seen: Promise<void> | undefined;
  while (seen !== rt.chain) { seen = rt.chain; await seen; }
}

// ── rows ─────────────────────────────────────────────────────────────────────

export type ZoneSessionRow = {
  id: string; day: string; part: ZonePart; minutes: number; music: string | null; round: number;
  started_at: string; ends_at: string; started_by: string | null; started_label: string; via: ZoneVia;
  ended_at: string | null; outcome: ZoneOutcome | null; ended_by: string | null; ended_label: string | null;
  ended_via: string | null; house_lights: HouseResult; house_voice: HouseResult; house_music: HouseResult;
  /** The house lock (F6): null when this session never took it. */
  lock_state: 'locked' | 'lifted' | null; locked_at: string | null; lock_lifted_at: string | null;
  lock_reason: ZoneLockReason | null; lock_lifted_by: string | null; lock_lifted_label: string | null;
};
type GirlRow = { session_id: string; user_id: string; finished_at: string | null };
type Cue = { session_id: string; key: string; cue: HouseCue; message: string; music: string | null };

const iso = (ms: number) => new Date(ms).toISOString();
const ms = (value: string) => Date.parse(value);

function running(db: DB): ZoneSessionRow | null {
  return db.query<ZoneSessionRow, []>('SELECT * FROM tasks_zone_sessions WHERE ended_at IS NULL').get() ?? null;
}
function girlsOf(db: DB, id: string): GirlRow[] {
  // guests: already filters guests: session girls are chosen only from family() (whoever takes part, no guests) at start.
  return db.query<GirlRow, [string]>(`SELECT g.* FROM tasks_zone_girls g JOIN users u ON u.id=g.user_id
    WHERE g.session_id=? ORDER BY u.sort,u.name`).all(id);
}
function claimed(db: DB, id: string, key: string): boolean {
  return !!db.query('SELECT 1 FROM tasks_zone_moments WHERE session_id=? AND key=?').get(id, key);
}
function claim(db: DB, id: string, key: string, cue: HouseCue, dueAt: number, result: 'pending' | 'skipped' | 'folded' = 'pending'): boolean {
  return db.query('INSERT OR IGNORE INTO tasks_zone_moments(session_id,key,cue,due_at,result) VALUES (?,?,?,?,?)')
    .run(id, key, cue, iso(dueAt), result).changes > 0;
}

// ── settings ─────────────────────────────────────────────────────────────────

export function zoneSettings(db: DB): ZoneSettings {
  const row = db.query<{ minutes: number; music: string | null; lines: string }, []>('SELECT minutes,music,lines FROM tasks_zone_settings WHERE id=1').get();
  const lines: ZoneLines = { ...DEFAULT_ZONE_LINES, ...(row ? JSON.parse(row.lines) : {}) };
  return { minutes: row?.minutes ?? DEFAULT_ZONE_MINUTES, music: row?.music ?? null, lines: kidsOff(db) ? swapLines(lines, DEFAULT_ZONE_LINES, ADULT_ZONE_LINES) : lines };
}

const PLACEHOLDER = /\{([^}]*)\}/g;
function validLine(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 400) return false;
  return [...value.matchAll(PLACEHOLDER)].every(m => ['name', 'minutes', 'open'].includes(m[1]!));
}

/** Parents edit minutes, music and the ten lines; an empty music runs voice and lights only (C25). */
export function saveZoneSettings(db: DB, body: Record<string, unknown>, at: number): ZoneSettings {
  if (!Object.keys(body).length || Object.keys(body).some(k => !['minutes', 'music', 'lines'].includes(k)))
    throw badRequest('change minutes, music or lines');
  const next = zoneSettings(db);
  if (body.minutes !== undefined) {
    if (!Number.isInteger(body.minutes) || Number(body.minutes) < 5 || Number(body.minutes) > 120)
      throw badRequest('minutes must be a whole number from 5 to 120');
    next.minutes = Number(body.minutes);
  }
  if (body.music !== undefined) {
    if (body.music !== null && (typeof body.music !== 'string' || body.music.length > 500))
      throw badRequest('music is a playlist name or link, or empty');
    next.music = typeof body.music === 'string' && body.music.trim() ? body.music.trim() : null;
  }
  if (body.lines !== undefined) {
    const lines = body.lines;
    if (!lines || typeof lines !== 'object' || Array.isArray(lines))
      throw badRequest('lines are the ten spoken lines');
    for (const [key, value] of Object.entries(lines)) {
      if (!(ZONE_CUES as readonly string[]).includes(key)) throw badRequest(`there is no ${key} line`);
      if (!validLine(value)) throw badRequest(`the ${key} line needs words (up to 400 characters) and only {name}, {minutes} or {open}`);
      next.lines[key as ZoneCue] = value.trim();
    }
  }
  // A line left at the adults' words is stored as the shipped one, so it follows the kids switch back.
  const stored = kidsOff(db) ? swapLines(next.lines, ADULT_ZONE_LINES, DEFAULT_ZONE_LINES) : next.lines;
  db.query(`INSERT INTO tasks_zone_settings(id,minutes,music,lines,updated_at) VALUES (1,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET minutes=excluded.minutes,music=excluded.music,lines=excluded.lines,updated_at=excluded.updated_at`)
    .run(next.minutes, next.music, JSON.stringify(stored), iso(at));
  return next;
}

// ── the girls and their zones ────────────────────────────────────────────────

/** Morning before noon; from noon on, the evening's zones. Anytime zones count in both. */
export function sessionPart(at: number): ZonePart {
  return currentPart(at) === 'morning' ? 'morning' : 'evening';
}

const zoneName = (name: string) => name.replace(/\s+zone$/i, '').trim();

function zoneItems(db: DB, user: string, day: string, part: ZonePart, at: number) {
  return listFor(db, user, day, at).filter(item => / zone$/i.test(item.name) && (item.part === part || item.part === 'anytime'));
}

function names(db: DB): Map<string, { name: string; glyph: string }> {
  // guests: returns no other person's name: looked up only by the ids of a session's girls or its recorded actors.
  return new Map(db.query<{ id: string; name: string; glyph: string }, []>('SELECT id,name,glyph FROM users').all().map(u => [u.id, u]));
}

function andList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function render(line: string, values: { name?: string; minutes?: number; open?: string }): string {
  return line
    .replaceAll('{name}', values.name ?? '')
    .replaceAll('{minutes}', values.minutes === undefined ? '' : String(values.minutes))
    .replaceAll('{open}', values.open ?? '')
    .replace(/\s+/g, ' ').trim();
}

/** "Maya still has Kitchen. Leo still has Study." */
function openText(db: DB, s: ZoneSessionRow, at: number): string {
  const who = names(db);
  return girlsOf(db, s.id).filter(g => !g.finished_at).map(g => {
    const open = [...new Set(zoneItems(db, g.user_id, s.day, s.part, at).filter(i => !i.done).map(i => zoneName(i.name)))];
    return open.length ? `${who.get(g.user_id)?.name ?? 'Someone'} still has ${andList(open)}.` : '';
  }).filter(Boolean).join(' ');
}

/** The buzzer's roll call: who finished, then who still has what. */
function rollCall(db: DB, s: ZoneSessionRow, at: number): string {
  const who = names(db);
  const done = girlsOf(db, s.id).filter(g => g.finished_at).map(g => who.get(g.user_id)?.name ?? 'Someone');
  return [done.length ? `${andList(done)} finished.` : '', openText(db, s, at)].filter(Boolean).join(' ');
}

// ── moments ──────────────────────────────────────────────────────────────────

type Moment = { key: string; cue: ZoneCue; at: number };

/**
 * The timed moments of one round. Halftime is fixed by the session's length
 * (on 30 minutes it IS "15 left", D5); a separate 15-left moment exists only on
 * longer sessions. The 5- and 1-minute moments are keyed to the current end,
 * so +5 re-arms them against the new end (C14).
 */
export function zoneSchedule(s: Pick<ZoneSessionRow, 'round' | 'minutes' | 'started_at' | 'ends_at'>): Moment[] {
  const start = ms(s.started_at), end = ms(s.ends_at), r = s.round;
  const list: Moment[] = [];
  const five = end - 5 * 60_000, one = end - 60_000, fifteen = end - 15 * 60_000, half = start + s.minutes * 30_000;
  if (s.minutes > 30 && fifteen > start) list.push({ key: `${r}:fifteen`, cue: 'fifteen', at: fifteen });
  if (five > start) list.push({ key: `${r}:five@${s.ends_at}`, cue: 'five', at: five });
  if (one > start) list.push({ key: `${r}:one@${s.ends_at}`, cue: 'one', at: one });
  if (half > start && half < end && list.every(m => Math.abs(m.at - half) >= ZONE_OVERDUE_MS))
    list.push({ key: `${r}:half`, cue: 'fifteen', at: half });
  return list.sort((a, b) => a.at - b.at);
}

function momentCue(db: DB, s: ZoneSessionRow, m: Moment, settings: ZoneSettings): Cue {
  const minutes = Math.max(1, Math.round((ms(s.ends_at) - m.at) / 60_000));
  const line = settings.lines[m.cue];
  return { session_id: s.id, key: m.key, cue: m.cue, message: render(line, { minutes, open: openText(db, s, m.at) }), music: s.music };
}

type Who = { person: string | null; label: string; via: string };
/** Who lifted a lock: a person (or a parent's agent, by its label), or nobody named. */
type Lifter = { person: string | null; label: string | null };

/**
 * Ends the session. A sweep or a stop lifts the house lock too, its unlock cue
 * right after the ending's own; the buzzer never does (C44). `lifter` is who
 * lifted the lock (for a sweep, whoever ticked the last zone).
 */
function endSession(db: DB, s: ZoneSessionRow, at: number, outcome: ZoneOutcome, who: Who | null, message: string, lifter: Lifter | null = who): Cue[] {
  db.query('UPDATE tasks_zone_sessions SET ended_at=?,outcome=?,ended_by=?,ended_label=?,ended_via=? WHERE id=? AND ended_at IS NULL')
    .run(iso(at), outcome, who?.person ?? null, who?.label ?? null, who?.via ?? (outcome === 'buzzer' ? 'clock' : 'mark'), s.id);
  const cue: ZoneCue = outcome === 'swept' ? 'sweep' : outcome === 'buzzer' ? 'buzzer' : 'stop';
  const cues: Cue[] = claim(db, s.id, 'end', cue, at) ? [{ session_id: s.id, key: 'end', cue, message, music: s.music }] : [];
  if (outcome !== 'buzzer') cues.push(...liftLock(db, s.id, at, outcome === 'swept' ? 'swept' : 'stopped', lifter));
  return cues;
}

// ── the house lock (F6) ──────────────────────────────────────────────────────

const LOCKED_SQL = "SELECT * FROM tasks_zone_sessions WHERE lock_state='locked'";

/**
 * Lifts this session's lock if it holds it, recording when, why and by whom,
 * and returns the one unlock cue to send. A lock a newer session took over is
 * lifted without one: the house stays locked, now for the newer session.
 */
function liftLock(db: DB, id: string, at: number, reason: ZoneLockReason, by: Lifter | null): Cue[] {
  const lifted = db.query(`UPDATE tasks_zone_sessions SET lock_state='lifted',lock_lifted_at=?,lock_reason=?,lock_lifted_by=?,lock_lifted_label=?
    WHERE id=? AND lock_state='locked'`).run(iso(at), reason, by?.person ?? null, by?.label ?? null, id).changes > 0;
  if (!lifted || reason === 'superseded') return [];
  return claim(db, id, 'unlock', 'unlock', at) ? [{ session_id: id, key: 'unlock', cue: 'unlock', message: '', music: null }] : [];
}

/** The lock cue of one round, sent right after that round's start or restart. */
function lockCue(db: DB, id: string, round: number, at: number): Cue[] {
  const key = `${round}:lock`;
  return claim(db, id, key, 'lock', at) ? [{ session_id: id, key, cue: 'lock', message: '', music: null }] : [];
}

/** The C9 rule over every girl of the session: each of her zones for its part is done and not sent back. */
function allZonesDone(db: DB, s: ZoneSessionRow, at: number): boolean {
  return girlsOf(db, s.id).every(g => zoneItems(db, g.user_id, s.day, s.part, at).every(i => i.done));
}

/** Whose zones still keep an ended session's lock on, in family order. */
function stillOpen(db: DB, s: ZoneSessionRow, at: number): ZoneLockView['open'] {
  const who = names(db);
  return girlsOf(db, s.id).map(g => ({
    user_id: g.user_id, name: who.get(g.user_id)?.name ?? '', glyph: who.get(g.user_id)?.glyph ?? '',
    zones: [...new Set(zoneItems(db, g.user_id, s.day, s.part, at).filter(i => !i.done).map(i => zoneName(i.name)))],
  })).filter(g => g.zones.length);
}

/** Who ticked: the person behind the request, named as the family knows her. */
function markLifter(db: DB, actor: Actor): Lifter | null {
  const person = actorPerson(actor);
  if (!person) return null;
  return { person, label: names(db).get(person)?.name ?? null };
}

/**
 * Who has finished, from the ordinary Tasks marks (C9). A send-back clears her
 * finish; each girl's finish is announced once per session (C16); the last
 * finish ends the session as swept at once (C10), her name folded into the
 * sweep line so the house hears one announcement, not two.
 */
function settle(db: DB, s: ZoneSessionRow, at: number, settings: ZoneSettings, lifter: Lifter | null = null): { cues: Cue[]; swept: boolean } {
  const who = names(db), fresh: string[] = [];
  for (const g of girlsOf(db, s.id)) {
    const done = zoneItems(db, g.user_id, s.day, s.part, at).every(i => i.done);
    if (done && !g.finished_at) {
      db.query('UPDATE tasks_zone_girls SET finished_at=? WHERE session_id=? AND user_id=?').run(iso(at), s.id, g.user_id);
      if (!claimed(db, s.id, `finish:${g.user_id}`)) fresh.push(g.user_id);
    }
    if (!done && g.finished_at) db.query('UPDATE tasks_zone_girls SET finished_at=NULL WHERE session_id=? AND user_id=?').run(s.id, g.user_id);
  }
  const allDone = girlsOf(db, s.id).every(g => g.finished_at);
  const finishedLine = (user: string) => render(settings.lines.finished, { name: who.get(user)?.name ?? 'Someone' });
  const cues: Cue[] = [];
  if (!allDone) {
    for (const user of fresh) {
      claim(db, s.id, `finish:${user}`, 'finished', at);
      cues.push({ session_id: s.id, key: `finish:${user}`, cue: 'finished', message: finishedLine(user), music: s.music });
    }
    return { cues, swept: false };
  }
  // The sweep is terminal: no cue of the ended session follows it to the house
  // (C18), so every girl who finished in this same settle is named in its line.
  for (const user of fresh) claim(db, s.id, `finish:${user}`, 'finished', at, 'folded');
  const message = [...fresh.map(finishedLine), render(settings.lines.sweep, {})].join(' ');
  cues.push(...endSession(db, s, at, 'swept', null, message, lifter));
  return { cues, swept: true };
}

/** Every due moment, decided inside one transaction; the house calls run after it commits. */
function tick(db: DB): void {
  const rt = runtime(db), at = rt.now(), cues: Cue[] = [];
  db.transaction(() => {
    const s = running(db);
    if (!s) return;
    const settings = zoneSettings(db);
    const settled = settle(db, s, at, settings);
    cues.push(...settled.cues);
    if (settled.swept) { audit(db, { kind: 'anon', scopes: [] }, 'tasks.zone.sweep', s.id, { via: 'clock' }); return; }
    const end = ms(s.ends_at);
    if (at >= end) {
      // Past the end: the session ends as buzzer. A buzzer found late (the
      // Burrow was down) still restores the house, but speaks nothing stale.
      const message = at - end > ZONE_OVERDUE_MS ? '' : render(settings.lines.buzzer, { open: rollCall(db, s, at) });
      cues.push(...endSession(db, s, end, 'buzzer', null, message));
      audit(db, { kind: 'anon', scopes: [] }, 'tasks.zone.buzzer', s.id, { via: 'clock' });
      return;
    }
    const due = zoneSchedule(s).filter(m => m.at <= at && !claimed(db, s.id, m.key));
    const latest = due.pop();
    for (const m of due) claim(db, s.id, m.key, m.cue, m.at, 'skipped');
    if (!latest) return;
    if (at - latest.at > ZONE_OVERDUE_MS) { claim(db, s.id, latest.key, latest.cue, latest.at, 'skipped'); return; }
    if (claim(db, s.id, latest.key, latest.cue, latest.at)) cues.push(momentCue(db, s, latest, settings));
  }).immediate();
  fire(db, cues);
  arm(db);
}

function arm(db: DB): void {
  const rt = runtime(db);
  if (rt.timer !== undefined) rt.clearTimer(rt.timer);
  rt.timer = undefined;
  if (!rt.armed) return;
  const s = running(db);
  if (!s) return;
  const at = rt.now();
  const next = Math.min(ms(s.ends_at), ...zoneSchedule(s).filter(m => !claimed(db, s.id, m.key)).map(m => m.at));
  rt.timer = rt.setTimer(() => {
    rt.timer = undefined;
    try { tick(db); } catch { /* a closed database ends its clock */ }
  }, Math.min(MAX_DELAY, Math.max(0, next - at)));
}

// ── the house ────────────────────────────────────────────────────────────────

/** Sweep, buzzer and stop end a session: they restore the house and are never dropped. */
const TERMINAL: readonly HouseCue[] = ['sweep', 'buzzer', 'stop'];
const isTerminal = (cue: Cue) => TERMINAL.includes(cue.cue);
/**
 * Lock and unlock follow the house lock, not the session: an ending never drops
 * or cuts them off (a buzzer keeps the lock), and each is checked again against
 * the lock when its turn comes.
 */
const isLockCue = (cue: Cue) => cue.cue === 'lock' || cue.cue === 'unlock';
/** The abort reason when a terminal cue cuts off a call still out for an older cue of its session. */
const SUPERSEDED = 'zone-superseded';

/**
 * One bounded call to the house. The bound and a superseding terminal cue both
 * abort ONE signal, which reaches the client acquisition and the script request,
 * and the call is re-checked after the acquisition: a call that was cut off can
 * never reach the house later, after a newer cue (C18). `sent` is set the moment
 * the script request is about to leave.
 */
async function callHouse(rt: Runtime, cue: Cue, flight: InFlight): Promise<HouseResult> {
  const script = zoneScript();
  if (!script) return 'off';
  const { signal } = flight.controller;
  if (signal.aborted) return 'failed';
  const timer = setTimeout(() => flight.controller.abort('zone-timeout'), rt.houseTimeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  try {
    const work = (async (): Promise<HouseResult> => {
      const house = await rt.house(signal);
      if (signal.aborted || !house) return 'failed';
      flight.sent = true;
      const result = await house.runScript(script, { cue: cue.cue, message: cue.message, ...(cue.music ? { music: cue.music } : {}) }, signal);
      return result.ok ? 'ok' : 'failed';
    })().catch((): HouseResult => 'failed');
    // A house that ignores its signal still cannot hold the queue past the abort.
    const cut = new Promise<HouseResult>(resolve => {
      if (signal.aborted) resolve('failed');
      else signal.addEventListener('abort', () => resolve('failed'), { once: true });
    });
    return await Promise.race([work, cut]);
  } catch {
    // Never pass an upstream error, URL, token or response body anywhere (C21).
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/** A non-terminal cue is obsolete once its session has ended or a restart began a newer round. */
function obsolete(db: DB, cue: Cue): boolean {
  // An unlock is owed once its lock lifted, whatever happened since; it is never dropped.
  if (isTerminal(cue) || cue.cue === 'unlock') return false;
  const s = db.query<{ ended_at: string | null; round: number; lock_state: string | null }, [string]>('SELECT ended_at,round,lock_state FROM tasks_zone_sessions WHERE id=?').get(cue.session_id);
  if (!s) return true;
  const round = /^(\d+):/.exec(cue.key);
  const older = !!round && Number(round[1]) < s.round;
  // A lock is obsolete once its lock lifted (or a newer round sent its own), never because the session ended.
  if (cue.cue === 'lock') return s.lock_state !== 'locked' || older;
  return !!s.ended_at || older;
}

/** A cue that never went to the house: its moment says so, and the house parts are untouched. */
function skip(db: DB, cue: Cue): void {
  try { db.query("UPDATE tasks_zone_moments SET result='skipped' WHERE session_id=? AND key=? AND result='pending'").run(cue.session_id, cue.key); }
  catch { /* the database closed */ }
}

function land(db: DB, cue: Cue, result: HouseResult): void {
  try {
    db.query("UPDATE tasks_zone_moments SET result=? WHERE session_id=? AND key=? AND result='pending'").run(result, cue.session_id, cue.key);
    // The lock cues drive no light, voice or music: their answer lives on their moment only.
    if (isLockCue(cue)) return;
    const music: HouseResult = result === 'off' || !cue.music ? 'off' : result;
    db.query('UPDATE tasks_zone_sessions SET house_lights=?,house_voice=?,house_music=? WHERE id=?').run(result, result, music, cue.session_id);
  } catch { /* the database closed under a late reply */ }
}

/**
 * Queue cues for the house, one call at a time, in order. A terminal cue does
 * not wait behind its session's older cues: the queued ones are dropped as
 * skipped and the one still out is cut off, so the stop, sweep or buzzer goes
 * at once (C18). Every other cue is checked again when its turn comes.
 */
function fire(db: DB, cues: Cue[]): void {
  if (!cues.length) return;
  const rt = runtime(db);
  for (const cue of cues) {
    if (isTerminal(cue)) {
      rt.queue = rt.queue.filter(q => {
        if (q.session_id !== cue.session_id || isTerminal(q) || isLockCue(q)) return true;
        skip(db, q);
        return false;
      });
      const out = rt.inflight;
      if (out && out.cue.session_id === cue.session_id && !isTerminal(out.cue) && !isLockCue(out.cue)) out.controller.abort(SUPERSEDED);
    }
    rt.queue.push(cue);
  }
  if (rt.working) return;
  rt.working = true;
  rt.chain = (async () => {
    try {
      for (let cue = rt.queue.shift(); cue; cue = rt.queue.shift()) {
        let stale: boolean;
        try { stale = obsolete(db, cue); } catch { stale = true; }
        if (stale) { skip(db, cue); continue; }
        const flight: InFlight = { cue, controller: new AbortController(), sent: false };
        rt.inflight = flight;
        let result: HouseResult;
        try { result = await callHouse(rt, cue, flight); } finally { rt.inflight = undefined; }
        const signal = flight.controller.signal;
        if (result !== 'ok' && signal.aborted && signal.reason === SUPERSEDED && !flight.sent) skip(db, cue);
        else land(db, cue, result);
      }
    } finally { rt.working = false; }
  })();
}

/** Give the house a moment to answer so the returned view is honest; never wait long. */
export async function zoneBriefly(db: DB, waitMs = runtime(db).briefMs): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([zoneSettled(db), new Promise<void>(resolve => {
    timer = setTimeout(resolve, waitMs);
    (timer as unknown as { unref?: () => void }).unref?.();
  })]);
  clearTimeout(timer);
}

// ── controls ─────────────────────────────────────────────────────────────────

export type ZoneCaller = { person: string | null; label: string; via: ZoneVia };

/** How the caller is recorded: a user is `home`, a wall is `wall`, an agent is Pat's `voice` (C23). */
export function zoneCaller(actor: Actor, person: string, label: string, asked: unknown, wall = false): ZoneCaller {
  if (wall) return { person, label, via: 'wall' };
  if (actor.kind === 'agent') {
    if (asked !== undefined && asked !== 'voice' && asked !== 'agent') throw badRequest('an agent is recorded as voice or agent');
    const name = actor.name.trim() || 'Agent';
    return asked === 'agent'
      ? { person, label: name, via: 'agent' }
      : { person, label: /\(voice\)$/i.test(name) ? name : `${name} (voice)`, via: 'voice' };
  }
  if (asked !== undefined && asked !== 'home') throw badRequest('a signed-in grown-up starts zone mode from home');
  return { person, label, via: 'home' };
}

export type ZoneControlResult = { ok: true; session_id: string } | { ok: false; result: ZoneRefusal; message: string };
/** What POST /zone-mode/{start,stop,restart,extend} answers (API and wall). */
export type ZoneControlResponse = { ok: true; view: ZoneModeView } | { ok: false; result: ZoneRefusal; message: string };

const REFUSALS: Record<ZoneRefusal, string> = {
  already_running: 'Zone mode is already running.',
  not_running: 'Zone mode is not running.',
  no_zones: 'Nobody has a zone open right now.',
  not_allowed: 'That one is for grown-ups.',
  not_locked: 'Nothing is locked.',
};
const refuse = (result: ZoneRefusal): ZoneControlResult => ({ ok: false, result, message: REFUSALS[result] });

export function zoneControl(db: DB, action: ZoneAction, caller: ZoneCaller): ZoneControlResult {
  const rt = runtime(db), at = rt.now(), cues: Cue[] = [];
  const result = db.transaction((): ZoneControlResult => {
    const s = running(db), settings = zoneSettings(db);
    if (action === 'start') {
      if (s) return refuse('already_running');
      const part = sessionPart(at), day = dayOf(at);
      const girls = family(db).filter(takesPart(db))
        .filter(p => zoneItems(db, p.id, day, part, at).some(i => !i.done));
      if (!girls.length) return refuse('no_zones');
      const id = rid('zone'), script = zoneScript();
      // Nothing is confirmed until the house answers: the stored parts start
      // unconfirmed ('failed', what a cut-off call is), and the view reads them
      // as pending while the start cue is out (C20).
      const part0: HouseResult = script ? 'failed' : 'off';
      // The house lock (F6): a new session takes over a lock an older one still
      // holds, with no unlock in between, so the TV and computers never flicker free.
      const lockIt = zoneLockOn();
      if (lockIt) {
        const held = db.query<{ id: string }, []>("SELECT id FROM tasks_zone_sessions WHERE lock_state='locked'").all();
        for (const old of held) liftLock(db, old.id, at, 'superseded', caller);
      }
      db.query(`INSERT INTO tasks_zone_sessions(id,day,part,minutes,music,round,started_at,ends_at,started_by,started_label,via,house_lights,house_voice,house_music,lock_state,locked_at)
        VALUES (?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?)`).run(id, day, part, settings.minutes, settings.music, iso(at), iso(at + settings.minutes * 60_000),
        caller.person, caller.label, caller.via, part0, part0, script && settings.music ? 'failed' : 'off', lockIt ? 'locked' : null, lockIt ? iso(at) : null);
      for (const g of girls) db.query('INSERT INTO tasks_zone_girls(session_id,user_id,finished_at) VALUES (?,?,NULL)').run(id, g.id);
      claim(db, id, '0:start', 'start', at);
      cues.push({ session_id: id, key: '0:start', cue: 'start', message: render(settings.lines.start, { minutes: settings.minutes }), music: settings.music });
      if (lockIt) cues.push(...lockCue(db, id, 0, at));
      return { ok: true, session_id: id };
    }
    if (!s) return refuse('not_running');
    if (action === 'stop') {
      cues.push(...endSession(db, s, at, 'stopped', caller, render(settings.lines.stop, { minutes: s.minutes })));
      return { ok: true, session_id: s.id };
    }
    if (action === 'restart') {
      // Marks are untouched; the clock is a fresh full length from now (C13).
      const round = s.round + 1;
      db.query('UPDATE tasks_zone_sessions SET round=?,started_at=?,ends_at=? WHERE id=?').run(round, iso(at), iso(at + s.minutes * 60_000), s.id);
      claim(db, s.id, `${round}:restart`, 'restart', at);
      cues.push({ session_id: s.id, key: `${round}:restart`, cue: 'restart', message: render(settings.lines.restart, { minutes: s.minutes }), music: s.music });
      // A held lock is sent again after the restart's own cue; one a parent lifted stays lifted.
      if (s.lock_state === 'locked') cues.push(...lockCue(db, s.id, round, at));
      return { ok: true, session_id: s.id };
    }
    const end = ms(s.ends_at) + ZONE_EXTEND_MS, key = `${s.round}:extend@${iso(end)}`;
    db.query('UPDATE tasks_zone_sessions SET ends_at=? WHERE id=?').run(iso(end), s.id);
    claim(db, s.id, key, 'extend', at);
    cues.push({ session_id: s.id, key, cue: 'extend', message: render(settings.lines.extend, { minutes: Math.max(1, Math.round((end - at) / 60_000)) }), music: s.music });
    return { ok: true, session_id: s.id };
  }).immediate();
  fire(db, cues);
  arm(db);
  return result;
}

/**
 * A parent lifts the house lock (POST /zone-mode/unlock, the wall behind a
 * parent wall session, or a parent's agent). A running session keeps running.
 */
export function zoneUnlock(db: DB, caller: ZoneCaller): ZoneControlResult {
  const rt = runtime(db), at = rt.now(), cues: Cue[] = [];
  const result = db.transaction((): ZoneControlResult => {
    const held = db.query<ZoneSessionRow, []>(LOCKED_SQL).get();
    if (!held) return refuse('not_locked');
    cues.push(...liftLock(db, held.id, at, 'parent', caller));
    return { ok: true, session_id: held.id };
  }).immediate();
  fire(db, cues);
  return result;
}

/** What a parent's Done (C47) ticks: the session her zones count for, and each of her zones still open in it. */
export type ZoneGirlOpen =
  | { ok: true; session_id: string; day: string; open: { task_id: string; part: string }[] }
  | { ok: false; result: 'not_running'; message: string };

/**
 * A parent marks a girl done (C47). Her zones count for the session that is
 * running, or else the one still holding the house lock after its buzzer; a
 * girl not in that session is a 400, and with neither there is nothing to
 * mark. The caller ticks each open zone through the ordinary Tasks mark, so
 * her finish, the sweep and the lock lifting all follow exactly as from her
 * own ticks (`zoneAfterMark`). An empty `open` means she has nothing left.
 */
export function zoneGirlOpen(db: DB, user: string): ZoneGirlOpen {
  const at = runtime(db).now();
  const sessions = [running(db), db.query<ZoneSessionRow, []>(`${LOCKED_SQL} AND ended_at IS NOT NULL`).get() ?? null]
    .filter((s): s is ZoneSessionRow => !!s);
  if (!sessions.length) return { ok: false, result: 'not_running', message: REFUSALS.not_running };
  const s = sessions.find(s => girlsOf(db, s.id).some(g => g.user_id === user));
  if (!s) throw badRequest(kidsOff(db) ? 'that person is not in this zone mode' : 'she is not in this zone mode');
  const open = zoneItems(db, user, s.day, s.part, at).filter(i => !i.done).map(i => ({ task_id: i.id, part: i.part }));
  return { ok: true, session_id: s.id, day: s.day, open };
}

/**
 * After any Tasks mark, step or send-back: a finish, an un-finish, or the
 * sweep; and, once a buzzer has ended a session with zones still open, the
 * lock lifts at the tick that leaves none open (the C9 rule, C44).
 */
export function zoneAfterMark(db: DB, actor: Actor): void {
  if (!db.query("SELECT 1 FROM tasks_zone_sessions WHERE ended_at IS NULL OR lock_state='locked'").get()) return;
  const rt = runtime(db), at = rt.now(), cues: Cue[] = [];
  db.transaction(() => {
    const lifter = markLifter(db, actor);
    const s = running(db);
    if (s) {
      const settled = settle(db, s, at, zoneSettings(db), lifter);
      cues.push(...settled.cues);
      if (settled.swept) audit(db, actor, 'tasks.zone.sweep', s.id, { via: 'mark' });
    }
    const held = db.query<ZoneSessionRow, []>(`${LOCKED_SQL} AND ended_at IS NOT NULL`).get();
    if (held && allZonesDone(db, held, at)) {
      const unlock = liftLock(db, held.id, at, 'all_done', lifter);
      cues.push(...unlock);
      audit(db, actor, 'tasks.zone.unlocked', held.id, { reason: 'all_done', via: 'mark' });
    }
  }).immediate();
  fire(db, cues);
  arm(db);
}

// ── the view ─────────────────────────────────────────────────────────────────

/**
 * The house parts a screen is shown: while any cue of the session is still out
 * to the house or waiting its turn, every part it drives reads `pending`; once
 * the last answer lands, that answer (C20). Music is driven only when the
 * session has music.
 */
function houseView(db: DB, s: ZoneSessionRow): { lights: HousePart; voice: HousePart; music: HousePart } {
  const stored = { lights: s.house_lights, voice: s.house_voice, music: s.house_music };
  if (!zoneScript() || !db.query("SELECT 1 FROM tasks_zone_moments WHERE session_id=? AND result='pending' AND cue NOT IN ('lock','unlock')").get(s.id)) return stored;
  return { lights: 'pending', voice: 'pending', music: s.music ? 'pending' : stored.music };
}

export function zoneView(db: DB, canControl: boolean): ZoneModeView {
  const at = runtime(db).now(), who = names(db), s = running(db);
  const session: ZoneModeView['session'] = s ? {
    id: s.id, part: s.part, minutes: s.minutes, started_at: s.started_at, ends_at: s.ends_at, now: iso(at),
    seconds_left: Math.max(0, Math.ceil((ms(s.ends_at) - at) / 1000)),
    started_by_name: s.started_label, via: s.via,
    girls: girlsOf(db, s.id).map(g => {
      const items = zoneItems(db, g.user_id, s.day, s.part, at), person = who.get(g.user_id);
      return {
        user_id: g.user_id, name: person?.name ?? '', glyph: person?.glyph ?? '', finished_at: g.finished_at,
        open: items.filter(i => !i.done).map(i => ({ task_id: i.id, name: i.name })),
        done_count: items.filter(i => i.done).length, total: items.length,
      };
    }),
    house: houseView(db, s),
  } : null;
  // Only today's most recent ended session is ever returned (C17).
  const ended = db.query<ZoneSessionRow, [string]>('SELECT * FROM tasks_zone_sessions WHERE ended_at IS NOT NULL AND day=? ORDER BY ended_at DESC,rowid DESC LIMIT 1').get(dayOf(at));
  const last: ZoneModeView['last'] = ended ? {
    id: ended.id, ended_at: ended.ended_at!, ends_at: ended.ends_at, outcome: ended.outcome!, ended_by_name: ended.ended_label,
    girls: girlsOf(db, ended.id).map(g => ({
      user_id: g.user_id,
      name: who.get(g.user_id)?.name ?? '', glyph: who.get(g.user_id)?.glyph ?? '', finished_at: g.finished_at,
      open: zoneItems(db, g.user_id, ended.day, ended.part, at).filter(i => !i.done).map(i => ({ task_id: i.id, name: i.name })),
    })),
  } : null;
  return { active: !!s, session, last, can_control: canControl, lock: lockView(db, at) };
}

const NO_LOCK: ZoneLockView = { state: 'none', since: null, lifted_at: null, reason: null, lifted_by_name: null, open: [], house: 'off' };

/**
 * The house lock as every screen sees it: the lock held now (by any day's
 * session), else today's most recently lifted one, else none.
 */
function lockView(db: DB, at: number): ZoneLockView {
  const s = db.query<ZoneSessionRow, []>(LOCKED_SQL).get()
    ?? db.query<ZoneSessionRow, [string]>("SELECT * FROM tasks_zone_sessions WHERE lock_state='lifted' AND day=? ORDER BY lock_lifted_at DESC, rowid DESC LIMIT 1").get(dayOf(at));
  if (!s) return { ...NO_LOCK, open: [] };
  const answer = db.query<{ result: string }, [string]>(`SELECT result FROM tasks_zone_moments WHERE session_id=? AND cue IN ('lock','unlock')
    ORDER BY due_at DESC, CASE cue WHEN 'unlock' THEN 1 ELSE 0 END DESC, key DESC LIMIT 1`).get(s.id)?.result;
  const house: HousePart = !answer ? 'off' : answer === 'pending' || answer === 'ok' || answer === 'off' ? answer : 'failed';
  const locked = s.lock_state === 'locked';
  return {
    state: locked ? 'locked' : 'lifted', since: s.locked_at, lifted_at: s.lock_lifted_at, reason: s.lock_reason,
    lifted_by_name: s.lock_lifted_label, open: locked && s.ended_at ? stillOpen(db, s, at) : [], house,
  };
}

// ── export and restore (through the Tasks module, C3) ────────────────────────

export const ZONE_EXPORT_PATH = 'tasks/zone-mode.json';
const SESSION_KEYS = ['id', 'day', 'part', 'minutes', 'music', 'round', 'started_at', 'ends_at', 'started_by', 'started_label', 'via',
  'ended_at', 'outcome', 'ended_by', 'ended_label', 'ended_via', 'house', 'girls', 'moments'];

/** Written only once Zone Mode holds something, so a house that never used it exports as before. */
export function exportZone(db: DB, name: (id: string) => string): { path: string; content: string } | null {
  const settings = db.query<{ minutes: number; music: string | null; lines: string; updated_at: string }, []>('SELECT minutes,music,lines,updated_at FROM tasks_zone_settings WHERE id=1').get();
  const sessions = db.query<ZoneSessionRow, []>('SELECT * FROM tasks_zone_sessions ORDER BY started_at,id').all();
  if (!settings && !sessions.length) return null;
  const data = {
    settings: settings ? { minutes: settings.minutes, music: settings.music, lines: JSON.parse(settings.lines), updated_at: settings.updated_at } : null,
    sessions: sessions.map(s => ({
      id: s.id, day: s.day, part: s.part, minutes: s.minutes, music: s.music, round: s.round,
      started_at: s.started_at, ends_at: s.ends_at, started_by: s.started_by ? name(s.started_by) : null, started_label: s.started_label, via: s.via,
      ended_at: s.ended_at, outcome: s.outcome, ended_by: s.ended_by ? name(s.ended_by) : null, ended_label: s.ended_label, ended_via: s.ended_via,
      house: { lights: s.house_lights, voice: s.house_voice, music: s.house_music },
      girls: db.query<GirlRow, [string]>('SELECT * FROM tasks_zone_girls WHERE session_id=? ORDER BY user_id').all(s.id)
        .map(g => ({ user: name(g.user_id), finished_at: g.finished_at })).sort((a, b) => a.user.localeCompare(b.user)),
      moments: db.query<{ key: string; cue: string; due_at: string; result: string }, [string]>('SELECT key,cue,due_at,result FROM tasks_zone_moments WHERE session_id=? ORDER BY key').all(s.id),
      // Only a session that took the house lock carries one, so older exports stay byte-identical.
      ...(s.lock_state ? { lock: {
        state: s.lock_state, locked_at: s.locked_at, lifted_at: s.lock_lifted_at, reason: s.lock_reason,
        lifted_by: s.lock_lifted_by ? name(s.lock_lifted_by) : null, lifted_label: s.lock_lifted_label,
      } } : {}),
    })),
  };
  return { path: ZONE_EXPORT_PATH, content: JSON.stringify(data, null, 2) + '\n' };
}

/** The reader of `exportZone`. Throws naming the file on anything malformed. */
export function restoreZone(db: DB, content: string, person: (value: unknown) => string | null | undefined, hasId: (id: string) => boolean): void {
  const fail = (): never => { throw new Error(`${ZONE_EXPORT_PATH}: malformed row`); };
  const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const keys = (v: Record<string, unknown>, want: string[]) => Object.keys(v).sort().join() === [...want].sort().join();
  const isoish = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
  const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
  const one = <T extends string>(v: unknown, set: readonly T[]): v is T => typeof v === 'string' && (set as readonly string[]).includes(v);
  const who = (v: unknown): string | null => {
    if (v === null) return null;
    const id = person(v);
    if (!id || !hasId(id)) fail();
    return id!;
  };
  let data: unknown;
  try { data = JSON.parse(content); } catch { throw new Error(`${ZONE_EXPORT_PATH} must contain valid JSON`); }
  if (!obj(data) || !keys(data, ['settings', 'sessions']) || !Array.isArray(data.sessions)) fail();
  const root = data as { settings: unknown; sessions: unknown[] };
  if (root.settings !== null) {
    const st = root.settings;
    if (!obj(st) || !keys(st, ['minutes', 'music', 'lines', 'updated_at']) || !Number.isInteger(st.minutes) || Number(st.minutes) < 5 || Number(st.minutes) > 120
      || !(st.music === null || str(st.music, 500)) || !isoish(st.updated_at) || !obj(st.lines)
      || Object.entries(st.lines).some(([k, v]) => !(ZONE_CUES as readonly string[]).includes(k) || !validLine(v))) fail();
    const s = st as { minutes: number; music: string | null; lines: Record<string, string>; updated_at: string };
    db.query('INSERT INTO tasks_zone_settings(id,minutes,music,lines,updated_at) VALUES (1,?,?,?,?)').run(s.minutes, s.music, JSON.stringify(s.lines), s.updated_at);
  }
  const parts = ['ok', 'failed', 'off'] as const;
  for (const raw of root.sessions) {
    if (!obj(raw) || !(keys(raw, SESSION_KEYS) || keys(raw, [...SESSION_KEYS, 'lock'])) || !str(raw.id, 100) || typeof raw.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.day)
      || !one(raw.part, ['morning', 'evening', 'anytime'] as const) || !Number.isInteger(raw.minutes) || Number(raw.minutes) < 5 || Number(raw.minutes) > 120
      || !(raw.music === null || str(raw.music, 500)) || !Number.isInteger(raw.round) || Number(raw.round) < 0
      || !isoish(raw.started_at) || !isoish(raw.ends_at) || !str(raw.started_label, 200) || !one(raw.via, ['home', 'wall', 'voice', 'agent'] as const)
      || !(raw.ended_at === null || isoish(raw.ended_at)) || !(raw.outcome === null || one(raw.outcome, ['swept', 'buzzer', 'stopped'] as const))
      || (raw.ended_at === null) !== (raw.outcome === null)
      || !(raw.ended_label === null || str(raw.ended_label, 200)) || !(raw.ended_via === null || one(raw.ended_via, ['home', 'wall', 'voice', 'agent', 'mark', 'clock'] as const))
      || !obj(raw.house) || !keys(raw.house, ['lights', 'voice', 'music']) || !one(raw.house.lights, parts) || !one(raw.house.voice, parts) || !one(raw.house.music, parts)
      || !Array.isArray(raw.girls) || !Array.isArray(raw.moments)) fail();
    const s = raw as Record<string, unknown> & { house: Record<string, string>; girls: unknown[]; moments: unknown[] };
    // The house lock (F6), present only on a session that took it.
    let lock: { state: string; locked_at: string; lifted_at: string | null; reason: string | null; lifted_by: string | null; lifted_label: string | null } | null = null;
    if ('lock' in s) {
      const l = s.lock;
      if (!obj(l) || !keys(l, ['state', 'locked_at', 'lifted_at', 'reason', 'lifted_by', 'lifted_label']) || !one(l.state, ['locked', 'lifted'] as const) || !isoish(l.locked_at)
        || (l.state === 'locked'
          ? l.lifted_at !== null || l.reason !== null || l.lifted_by !== null || l.lifted_label !== null
          : !isoish(l.lifted_at) || !one(l.reason, ZONE_LOCK_REASONS) || !(l.lifted_label === null || str(l.lifted_label, 200)))) fail();
      const v = l as Record<string, unknown>;
      lock = { state: String(v.state), locked_at: String(v.locked_at), lifted_at: v.lifted_at as string | null, reason: v.reason as string | null,
        lifted_by: who(v.lifted_by), lifted_label: v.lifted_label as string | null };
    }
    db.query(`INSERT INTO tasks_zone_sessions(id,day,part,minutes,music,round,started_at,ends_at,started_by,started_label,via,ended_at,outcome,ended_by,ended_label,ended_via,house_lights,house_voice,house_music,
      lock_state,locked_at,lock_lifted_at,lock_reason,lock_lifted_by,lock_lifted_label)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(String(s.id), String(s.day), String(s.part), Number(s.minutes), s.music as string | null, Number(s.round),
      String(s.started_at), String(s.ends_at), who(s.started_by), String(s.started_label), String(s.via), s.ended_at as string | null, s.outcome as string | null,
      who(s.ended_by), s.ended_label as string | null, s.ended_via as string | null, s.house.lights!, s.house.voice!, s.house.music!,
      lock?.state ?? null, lock?.locked_at ?? null, lock?.lifted_at ?? null, lock?.reason ?? null, lock?.lifted_by ?? null, lock?.lifted_label ?? null);
    for (const g of s.girls) {
      if (!obj(g) || !keys(g, ['user', 'finished_at']) || !(g.finished_at === null || isoish(g.finished_at))) fail();
      const user = who((g as Record<string, unknown>).user);
      if (!user) fail();
      db.query('INSERT INTO tasks_zone_girls(session_id,user_id,finished_at) VALUES (?,?,?)').run(String(s.id), user, (g as Record<string, unknown>).finished_at as string | null);
    }
    for (const m of s.moments) {
      if (!obj(m) || !keys(m, ['key', 'cue', 'due_at', 'result']) || !str(m.key, 200) || !one(m.cue, HOUSE_CUES) || !isoish(m.due_at)
        || !one(m.result, ['pending', 'ok', 'failed', 'off', 'skipped', 'folded'] as const)) fail();
      const row = m as Record<string, unknown>;
      db.query('INSERT INTO tasks_zone_moments(session_id,key,cue,due_at,result) VALUES (?,?,?,?,?)').run(String(s.id), String(row.key), String(row.cue), String(row.due_at), String(row.result));
    }
  }
}
