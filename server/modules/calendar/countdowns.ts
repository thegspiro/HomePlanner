/**
 * COUNTDOWNS: lane D4's file (run ISA wall-kit F4, ISC-34 to
 * ISC-39, ISC-106, ISC-107; approved mockups beats-1-home and beats-9-parents).
 *
 * Four kids, six birthdays and Christmas. What counts down:
 *
 * - by itself, never stored: Christmas Day, each family member's stored
 *   birthday, and a coming event whose title holds "birthday", "bday" or
 *   "b day" and names a family member (read by the wall's one title reader,
 *   `client/src/wall/people/match.ts`, against the names a parent listed in
 *   Faces). A guest's or a stranger's birthday never does (ISC-107). Each
 *   shows from AUTO_HORIZON_DAYS before it, the mirror's own reach ahead.
 * - added by a parent on a signed-in phone, or by Pat when someone says
 *   "Hey Pat, count down to" a named thing: an event on the calendar (stored
 *   by the mirror's event id, never its title) or a name and a day (stored as
 *   typed). A parent may remove one, or hide one that came by itself.
 *
 * A birthday reads "<name>'s birthday" and never an age or a year, whatever
 * the event's title says (ISC-106): a filmed date plus an age is a child's
 * birth date. Every day is a house day (BURROW_TZ, `time.ts`), so the count
 * changes at the house's midnight (ISC-39), and a countdown is gone the day
 * after its date (ISC-38). Nothing here reads the clock but the request's own
 * instant: the panel's `today`, or the moment a phone route is answered.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit } from '../../audit.ts';
import { getUser, keeperPerson } from '../../actor.ts';
import type { DB, Migration } from '../../db.ts';
import { nameFor } from '../../lib/guests.ts';
import { badRequest, HttpError, notFound } from '../../lib/http.ts';
import { rid } from '../../lib/ids.ts';
import { patDoor } from '../../lib/pat.ts';
import { exactKeys, fileText, validDay as isDay } from '../../lib/restore.ts';
import { hasLineBreak, type TextNormalization } from '../../lib/text.ts';
import type { Ctx, ExportFile, RestorePeople, Route, ViewCtx } from '../../module.ts';
import { peopleInTitle, type NamedPerson } from '../../../client/src/wall/people/match.ts';
import * as faces from '../pensieve/faces.ts';
import { dayOf, daySpan, shiftDay, tz } from './time.ts';
import { KEPT_HERE } from './sources.ts';
import type { CalendarCountdown } from './types.ts';
import { eventsBetween, toEvent, validDay } from './view.ts';
import { isCalendarDemo } from '../../demo/index.ts';

export const READY: boolean = true;

export const MIGRATIONS: Migration[] = [
  { name: 'calendar/003_countdowns.sql', sql: readFileSync(join(import.meta.dir, '003_countdowns.sql'), 'utf8') },
];

const FILE = 'calendar/countdowns.json';

/** The export paths `restoreCountdowns` reads. */
export const FILES: readonly string[] = [FILE];

/** A countdown that comes by itself shows this many days ahead: as far as the mirror reads the calendar. */
export const AUTO_HORIZON_DAYS = 60;
/** The furthest day a parent or Pat may count to, so the time left is never more than "366 days". */
export const MAX_DAYS_AHEAD = 366;
/** The most countdowns the wall's panel carries; the home board turns through them. */
export const PANEL_MAX = 12;
/** The longest name a parent may type or Pat may hear. */
export const NAME_MAX = 40;

// ── the words ───────────────────────────────────────────────────────────────

/** The time left in words (ISC-37). */
export function countdownWords(daysLeft: number): string {
  if (daysLeft <= 0) return 'Today!';
  if (daysLeft === 1) return 'Tomorrow';
  return `${daysLeft} days`;
}

/** Whole house days from `today` to `date`, both YYYY-MM-DD: 0 is today (ISC-39). */
export function daysLeft(today: string, date: string): number {
  return daySpan(today, date) - 1;
}

/** The house day an instant falls on. */
export function houseDay(at: number): string {
  return dayOf(at, tz());
}

const fold = (text: string) => text.normalize('NFC').toLocaleLowerCase('en-US');
const squash = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();

/** "birthday", "birthdays", "bday", "b-day" or "b day", as a whole word in any case (ISC-34). */
const BIRTHDAY_WORD = /(?<![\p{L}\p{M}\p{N}])(?:birthdays?|b-?days?|b days?)(?![\p{L}\p{M}\p{N}])/iu;

export function isBirthdayTitle(title: string): boolean {
  return BIRTHDAY_WORD.test(title);
}

const birthdayOf = (name: string) => `${name}'s birthday`;

const NUMBER_WORDS = [
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty',
  'sixty', 'seventy', 'eighty', 'ninety', 'hundred',
];
const ORDINAL_WORDS = [
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh',
  'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth',
  'twentieth', 'thirtieth', 'fortieth', 'fiftieth', 'sixtieth', 'seventieth', 'eightieth', 'ninetieth', 'hundredth',
];
const AGE_TOKEN = new RegExp(
  String.raw`(?<![\p{L}\p{M}\p{N}])(?:turn(?:s|ing)\s+)?(?:\p{N}+(?:st|nd|rd|th)?|(?:${[...NUMBER_WORDS, ...ORDINAL_WORDS].join('|')})(?:[-\s](?:${[...NUMBER_WORDS, ...ORDINAL_WORDS].join('|')}))*)(?![\p{L}\p{M}\p{N}])`,
  'giu',
);

/**
 * A birthday's title with every age and year taken out (ISC-106): digits,
 * ordinals and number words, and a "turns" before them. Used only for a
 * birthday a parent picked that names no one in the family; a family
 * member's birthday is always "<name>'s birthday".
 */
export function withoutAge(title: string): string {
  const out = squash(title.replace(AGE_TOKEN, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+([,.!?:;'’])/g, '$1'));
  return out.replace(/^[\s,.:;!?-]+|[\s,:;-]+$/g, '') || 'A birthday';
}

/** No emoji on the wall: the Pi has no font to draw one. */
const PICTOGRAPH = /\p{Extended_Pictographic}/u;

/** A name a parent typed or Pat heard: one line, trimmed, 1 to 40 letters, no emoji. Throws a 400 saying which rule it broke. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') throw badRequest('Send a name for the countdown.');
  if (hasLineBreak(raw)) throw badRequest('A countdown name is one line.');
  const name = squash(raw);
  if (!name) throw badRequest('Send a name for the countdown.');
  if (name.length > NAME_MAX) throw badRequest(`A countdown name is at most ${NAME_MAX} letters.`);
  if (PICTOGRAPH.test(name)) throw badRequest('A countdown name is words only: the wall cannot draw pictures in it.');
  return name;
}

// ── the family, and the names a title may call them ─────────────────────────

type Member = NamedPerson & { name: string; birthday: string | null };

function hasTable(db: DB, name: string): boolean {
  return !!db.query<{ n: number }, [string]>("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

/**
 * Everyone in the family, never a guest (ISC-107): the names a title may call
 * them come from Faces (`pensieve/faces.ts`, the same names the wall's faces
 * read) when Pensieve is in the house, and their first name otherwise.
 */
function family(db: DB, at: number): Member[] {
  const rows = db.query<{ id: string; name: string; birthday: string | null }, []>(
    // guests: filtered by helper: SQL role clause; every name handed out goes through nameFor for its viewer
    "SELECT id, name, birthday FROM users WHERE role <> 'guest' AND disabled_at IS NULL ORDER BY sort, name",
  ).all();
  const listed = faces.READY && hasTable(db, 'pensieve_faces')
    ? new Map((faces.panelPeople({ db, userId: '', today: new Date(at) }) ?? []).map((person) => [person.id, person.names]))
    : null;
  return rows.map((row) => {
    const first = faces.firstName(row.name);
    // A countdown names a person as the wall does, by the first word of the name the house calls them.
    const called = nameFor(db, row.id, row.name, null);
    return {
      id: row.id,
      name: faces.firstName(called) || called,
      birthday: row.birthday,
      names: listed?.get(row.id) ?? (first ? [first] : []),
    };
  });
}

// ── what counts down ────────────────────────────────────────────────────────

type Source = 'christmas' | 'birthday' | 'event' | 'date';

/** One countdown before its words, with what the parents' page needs to say about it. */
type Item = {
  id: string;
  label: string;
  date: string;
  source: Source;
  /** A birthday's person; null otherwise. */
  person: string | null;
  added_by: string | null;
  via: 'phone' | 'voice' | null;
  event: string | null;
};

/** The next time a month and day comes round, today included. February 29 falls on February 28 in other years. */
export function nextYearly(today: string, monthDay: string): string {
  const year = Number(today.slice(0, 4));
  const on = (y: number) => {
    const day = `${y}-${monthDay}`;
    return isDay(day) ? day : `${y}-${monthDay === '02-29' ? '02-28' : monthDay}`;
  };
  const thisYear = on(year);
  return thisYear >= today ? thisYear : on(year + 1);
}

const birthdayId = (person: string, date: string) => `birthday:${person}:${date}`;
const christmasId = (date: string) => `christmas:${date}`;

/** The countdowns that come by themselves, hidden ones included, within AUTO_HORIZON_DAYS of `today`. */
function autoItems(db: DB, today: string, people: readonly Member[]): Item[] {
  const last = shiftDay(today, AUTO_HORIZON_DAYS);
  const out: Item[] = [];
  const auto = (source: 'christmas' | 'birthday', id: string, label: string, date: string, person: string | null) => {
    if (date < today || date > last || out.some((item) => item.id === id)) return;
    out.push({ id, label, date, source, person, added_by: null, via: null, event: null });
  };
  const christmas = nextYearly(today, '12-25');
  auto('christmas', christmasId(christmas), 'Christmas', christmas, null);
  for (const member of people) {
    if (!member.birthday || !isDay(member.birthday)) continue;
    const date = nextYearly(today, member.birthday.slice(5));
    auto('birthday', birthdayId(member.id, date), birthdayOf(member.name), date, member.id);
  }
  for (const event of eventsBetween(db, today, last)) {
    if (!isBirthdayTitle(event.title)) continue;
    // Anchor multiday birthday events to their start date so hiding Friday never reappears on Saturday.
    const date = event.days[0];
    if (!date) continue;
    for (const id of peopleInTitle(event.title, people)) {
      const member = people.find((entry) => entry.id === id)!;
      auto('birthday', birthdayId(member.id, date), birthdayOf(member.name), date, member.id);
    }
  }
  return out;
}

type HiddenRow = { kind: 'birthday' | 'christmas'; person_id: string | null; day: string };

function hiddenIds(db: DB): Set<string> {
  const rows = db.query<HiddenRow, []>('SELECT kind, person_id, day FROM calendar_countdown_hidden').all();
  return new Set(rows.map((row) => (row.kind === 'christmas' ? christmasId(row.day) : birthdayId(row.person_id!, row.day))));
}

type CountdownRow = { id: string; kind: 'event' | 'date'; event_id: string | null; name: string | null; day: string; added_by: string; via: 'phone' | 'voice' };
type EventRow = Parameters<typeof toEvent>[0];

function eventById(db: DB, id: string) {
  const row = db.query<EventRow, [string]>(
    'SELECT id, feed_id, title, location, all_day, start_at, end_at, start_date, end_date FROM calendar_events WHERE id = ?',
  ).get(id);
  return row ? toEvent(row) : null;
}

/** How an event reads on a countdown: a family member's birthday by their name, any other birthday with no age, else its title. */
function eventLabel(title: string, people: readonly Member[]): string {
  if (!isBirthdayTitle(title)) return squash(title) || 'An event';
  const named = peopleInTitle(title, people)[0];
  const member = named ? people.find((entry) => entry.id === named) : undefined;
  return member ? birthdayOf(member.name) : withoutAge(title);
}

/** The countdowns a parent or Pat added that are still coming: an event's day and words are read from the mirror. */
function addedItems(db: DB, today: string, people: readonly Member[]): Item[] {
  const rows = db.query<CountdownRow, []>('SELECT id, kind, event_id, name, day, added_by, via FROM calendar_countdowns ORDER BY day, id').all();
  if (rows.length === 0 && isCalendarDemo(db)) {
    return [
      {
        id: 'demo-cd-roadtrip',
        label: 'Summer Road Trip',
        date: shiftDay(today, 14),
        source: 'date',
        person: null,
        added_by: people[0]?.id ?? null,
        via: 'phone',
        event: null,
      },
    ];
  }
  const out: Item[] = [];
  for (const row of rows) {
    const base = { id: row.id, person: null, added_by: row.added_by, via: row.via, event: row.event_id };
    if (row.kind === 'date') {
      // A name typed or said reads by the same rule as an event's title, so a birthday never shows the age it was given.
      if (row.day >= today) out.push({ ...base, label: eventLabel(row.name!, people), date: row.day, source: 'date' });
      continue;
    }
    // An event the mirror no longer holds cannot be named: it is not shown until it is back.
    const event = eventById(db, row.event_id!);
    const date = event?.days.find((day) => day >= today);
    if (event && date) out.push({ ...base, label: eventLabel(event.title, people), date, source: 'event' });
  }
  return out;
}

/** Nearest first; the same name on the same day once, an added one before one that came by itself. */
function arrange(items: readonly Item[]): Item[] {
  const seen = new Set<string>();
  const kept: Item[] = [];
  for (const item of items) {
    const key = `${fold(item.label)}|${item.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(item);
  }
  return kept.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.label.localeCompare(b.label, 'en-US')));
}

type Coming = { item: Item; hidden: boolean };

/** Every coming item before label+day deduplication, with hidden ids resolved. */
function rawItems(db: DB, at: number): { today: string; people: Member[]; hidden: Set<string>; items: Item[] } {
  const today = houseDay(at);
  const people = family(db, at);
  const hidden = hiddenIds(db);
  return { today, people, hidden, items: [...addedItems(db, today, people), ...autoItems(db, today, people)] };
}

/** Everything coming from `today`, hidden ones marked, nearest first. */
function coming(db: DB, at: number): { today: string; people: Member[]; list: Coming[] } {
  const { today, people, hidden, items } = rawItems(db, at);
  const list = arrange(items).map((item) => ({ item, hidden: hidden.has(item.id) }));
  return { today, people, list };
}

function toCountdown(item: Item, today: string): CalendarCountdown {
  const left = daysLeft(today, item.date);
  return { id: item.id, label: item.label, date: item.date, days_left: left, words: countdownWords(left), auto: item.source === 'christmas' || item.source === 'birthday' };
}

/** The wall panel's `countdowns`: every one still coming and not hidden, nearest first (ISC-37, ISC-38). */
export function panelCountdowns(ctx: ViewCtx): CalendarCountdown[] | undefined {
  const { today, list } = coming(ctx.db, ctx.today.getTime());
  return list.filter(({ hidden }) => !hidden).slice(0, PANEL_MAX).map(({ item }) => toCountdown(item, today));
}

// ── the parents' page ───────────────────────────────────────────────────────

export type CountdownsPageRow = CalendarCountdown & {
  /** A countdown that came by itself and a parent hid; it shows on the wall again once shown here. */
  hidden: boolean;
  /** Who added it, by the name the viewer calls them; null for one that came by itself. */
  added_by: string | null;
  via: 'phone' | 'voice' | null;
};

/** What the parents' Countdowns page reads, and what every change answers with. */
export type CountdownsPage = {
  today: string;
  countdowns: CountdownsPageRow[];
  /** Coming events a parent may count down to, from the mirror, without one already counted. */
  events: { id: string; title: string; date: string }[];
};

/** The most coming events the page offers to pick from. */
export const PICK_MAX = 40;

function countdownsPage(db: DB, viewerId: string, at = Date.now()): CountdownsPage {
  const { today, list } = coming(db, at);
  const counted = new Set(db.query<{ event_id: string }, []>('SELECT event_id FROM calendar_countdowns WHERE event_id IS NOT NULL').all().map((row) => row.event_id));
  const named = (id: string) => {
    const user = getUser(db, id);
    return user ? nameFor(db, user.id, user.name, viewerId) : null;
  };
  const seen = new Set<string>();
  const events: CountdownsPage['events'] = [];
  for (const event of eventsBetween(db, today, shiftDay(today, AUTO_HORIZON_DAYS), tz(), viewerId)) {
    const date = event.days.find((day) => day >= today);
    const key = `${fold(squash(event.title))}|${date}`;
    if (!date || counted.has(event.id) || seen.has(key) || events.length >= PICK_MAX) continue;
    seen.add(key);
    events.push({ id: event.id, title: squash(event.title), date });
  }
  return {
    today,
    countdowns: list.map(({ item, hidden }) => ({
      ...toCountdown(item, today),
      hidden,
      added_by: item.added_by ? named(item.added_by) : null,
      via: item.via,
    })),
    events: events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
  };
}

// ── writes ──────────────────────────────────────────────────────────────────

/** Countdowns gone by, and hides of days gone by, are dropped whenever anything is written (ISC-38). */
function prune(db: DB, today: string): void {
  db.query("DELETE FROM calendar_countdowns WHERE kind = 'date' AND day < ?").run(today);
  const stale = db.query<{ id: string; event_id: string; day: string }, [string]>(
    "SELECT id, event_id, day FROM calendar_countdowns WHERE kind = 'event' AND day < ?",
  ).all(today);
  for (const row of stale) {
    const event = eventById(db, row.event_id);
    if (!event || !event.days.some((day) => day >= today)) db.query('DELETE FROM calendar_countdowns WHERE id = ?').run(row.id);
  }
  db.query('DELETE FROM calendar_countdown_hidden WHERE day < ?').run(today);
}

/** A day a countdown may count to: today up to MAX_DAYS_AHEAD days ahead. */
function comingDay(raw: unknown, today: string, field = 'day'): string {
  const day = validDay(raw, field);
  if (day < today) throw badRequest('That day has gone by.');
  if (daysLeft(today, day) > MAX_DAYS_AHEAD) throw badRequest(`Pick a day within ${MAX_DAYS_AHEAD} days.`);
  return day;
}

type Added = { id: string; added: boolean };
type What = { event: string; day: string } | { name: string; day: string };

/**
 * One countdown, written once: the same event, or the same name on the same
 * day, is never added twice. Runs inside its handler's transaction, which
 * writes the audit row beside it.
 */
function insertCountdown(db: DB, by: string, via: 'phone' | 'voice', what: What, today: string): Added {
  prune(db, today);
  const same = 'event' in what
    ? db.query<{ id: string }, [string]>('SELECT id FROM calendar_countdowns WHERE event_id = ?').get(what.event)
    : db.query<{ id: string }, [string, string]>("SELECT id FROM calendar_countdowns WHERE kind = 'date' AND day = ? AND lower(name) = lower(?)").get(what.day, what.name);
  if (same) return { id: same.id, added: false };
  const id = rid('cd');
  db.query('INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'event' in what ? 'event' : 'date', 'event' in what ? what.event : null, 'name' in what ? what.name : null, what.day, by, via);
  return { id, added: true };
}

const kindOf = (what: What) => ('event' in what ? 'event' : 'date');

function objectBody(raw: unknown, keys: string[][], message: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest(message);
  const body = raw as Record<string, unknown>;
  if (!keys.some((shape) => exactKeys(body, shape))) throw badRequest(message);
  return body;
}

/** A coming event in the mirror, by its id, and the first of its days still to come. */
function comingEvent(db: DB, raw: unknown, today: string): { id: string; day: string } {
  if (typeof raw !== 'string') throw badRequest('Send the event to count down to.');
  const event = eventById(db, raw);
  const day = event?.days.find((d) => d >= today);
  if (!event || !day) throw notFound('That event is not coming on the calendar.');
  if (daysLeft(today, day) > MAX_DAYS_AHEAD) throw badRequest(`Pick an event within ${MAX_DAYS_AHEAD} days.`);
  return { id: event.id, day };
}

/** An id of a countdown that comes by itself and is coming now: what a parent may hide or show again. */
function autoTarget(db: DB, id: string, at: number): Item {
  const today = houseDay(at);
  const item = autoItems(db, today, family(db, at)).find((entry) => entry.id === id);
  if (!item) throw notFound('No countdown that comes by itself has that id.');
  return item;
}

// ── Pat's door ──────────────────────────────────────────────────────────────
// Who may knock is the one gate all of Pat's voice doors share, `patDoor` in
// server/lib/pat.ts: her named token holding exactly PAT_HOUSE_SCOPES, bound to
// her house account, from the wall's own networks, never the public door.

const ARTICLE = /^(?:the|a|an|my|our)\s+/i;
const plain = (text: string) => fold(squash(text)).replace(/[’]/g, "'").replace(ARTICLE, '').replace(/[.!?]+$/, '');

/** Whether a spoken name means this title: the same words, or one holding the other as whole words. */
function means(said: string, title: string): boolean {
  const a = plain(said);
  const b = plain(title);
  if (!a || !b) return false;
  if (a === b) return true;
  const within = (outer: string, inner: string) => new RegExp(`(?<![\\p{L}\\p{N}])${inner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(outer);
  return within(b, a) || within(a, b);
}

/** What Pat says back: what she counts down to and the time left. Never stored. */
export function saidBack(label: string, left: number, added: boolean): string {
  const when = left <= 0 ? "it's today!" : left === 1 ? "it's tomorrow." : `${left} days to go.`;
  return `${added ? 'Counting down to' : 'Already counting down to'} ${label}, ${when}`;
}

function exact(said: string, title: string): boolean {
  const a = plain(said);
  const b = plain(title);
  return Boolean(a && b && a === b);
}

/**
 * What "Hey Pat, count down to …" means (ISC-36): a name with the day said is
 * a new countdown on that day; otherwise check exact normalized matches across
 * visible countdowns and upcoming events before partial containment ("School
 * play" before "School play rehearsal"), then Christmas, else 404.
 */
function voicePlan(db: DB, name: string, day: unknown, at: number): { write: What } | { id: string } {
  const today = houseDay(at);
  if (day !== undefined) return { write: { name, day: comingDay(day, today) } };
  const visible = coming(db, at).list.filter(({ hidden }) => !hidden);
  const upcoming = eventsBetween(db, today, shiftDay(today, AUTO_HORIZON_DAYS))
    .map((event) => ({ event, first: event.days.find((d) => d >= today) }))
    .filter((entry): entry is { event: typeof entry.event; first: string } => entry.first !== undefined);

  const exactShown = visible.find(({ item }) => exact(name, item.label));
  if (exactShown) return { id: exactShown.item.id };
  const exactEvent = upcoming.find(({ event }) => exact(name, event.title));
  if (exactEvent) return { write: { event: exactEvent.event.id, day: exactEvent.first } };

  const partialShown = visible.find(({ item }) => means(name, item.label));
  if (partialShown) return { id: partialShown.item.id };
  const partialEvent = upcoming.find(({ event }) => means(name, event.title));
  if (partialEvent) return { write: { event: partialEvent.event.id, day: partialEvent.first } };

  if (plain(name) === 'christmas' || plain(name) === 'christmas day') return { write: { name: 'Christmas', day: nextYearly(today, '12-25') } };
  throw new HttpError(404, `I couldn't find ${name} on the calendar. Say the day too, or add it on a phone.`, 'not_found');
}

/** Pat's answer: look up by exact id before label+date deduplication, and build the words she says back. */
function voiceAnswer(db: DB, id: string, added: boolean, name: string, at: number) {
  const { today, items } = rawItems(db, at);
  const found = items.find((item) => item.id === id);
  if (!found) throw notFound(`I couldn't find ${name} coming up.`);
  const countdown = toCountdown(found, today);
  return { countdown, added, said: saidBack(countdown.label, countdown.days_left, added) };
}

// ── routes ──────────────────────────────────────────────────────────────────

/** A parent's add, remove, hide and show on a signed-in phone (or a parent's agent holding calendar:keeper), and Pat's one voice route. */
export const ROUTES: Route[] = [
  { method: 'GET', path: '/countdowns', scope: 'calendar:read', admin: true, handler: (ctx) => countdownsPage(ctx.db, keeperPerson(ctx.db, ctx.actor)) },
  {
    method: 'POST', path: '/countdowns', scope: 'calendar:write', admin: true,
    handler: async (ctx) => {
      const parent = keeperPerson(ctx.db, ctx.actor);
      const today = houseDay(Date.now());
      const body = objectBody(await ctx.body<unknown>(), [['event'], ['name', 'day']], 'Send { event } for something on the calendar, or { name, day }.');
      const what = body.event !== undefined
        ? (({ id, day }) => ({ event: id, day }))(comingEvent(ctx.db, body.event, today))
        : { name: cleanName(body.name), day: comingDay(body.day, today) };
      ctx.db.transaction(() => {
        const { id, added } = insertCountdown(ctx.db, parent, 'phone', what, today);
        if (added) audit(ctx.db, ctx.actor, 'calendar.countdown.add', id, { kind: kindOf(what) });
      }).immediate();
      return countdownsPage(ctx.db, parent);
    },
  },
  {
    method: 'DELETE', path: '/countdowns/:id', scope: 'calendar:write', admin: true,
    handler: (ctx) => {
      const parent = keeperPerson(ctx.db, ctx.actor);
      ctx.db.transaction(() => {
        const gone = ctx.db.query('DELETE FROM calendar_countdowns WHERE id = ?').run(ctx.params.id ?? '').changes;
        if (!gone) throw notFound('No countdown a parent or Pat added has that id.');
        audit(ctx.db, ctx.actor, 'calendar.countdown.remove', ctx.params.id ?? null, {});
      }).immediate();
      return countdownsPage(ctx.db, parent);
    },
  },
  {
    method: 'PUT', path: '/countdowns/hidden/:id', scope: 'calendar:write', admin: true,
    handler: (ctx) => {
      const parent = keeperPerson(ctx.db, ctx.actor);
      const at = Date.now();
      ctx.db.transaction(() => {
        const item = autoTarget(ctx.db, ctx.params.id ?? '', at);
        prune(ctx.db, houseDay(at));
        ctx.db.query('INSERT OR IGNORE INTO calendar_countdown_hidden (kind, person_id, day, hidden_by) VALUES (?, ?, ?, ?)')
          .run(item.source, item.person, item.date, parent);
        // The audit row names what kind it hid, never whose birthday or its day.
        audit(ctx.db, ctx.actor, 'calendar.countdown.hide', null, { kind: item.source });
      }).immediate();
      return countdownsPage(ctx.db, parent, at);
    },
  },
  {
    method: 'DELETE', path: '/countdowns/hidden/:id', scope: 'calendar:write', admin: true,
    handler: (ctx) => {
      const parent = keeperPerson(ctx.db, ctx.actor);
      const at = Date.now();
      ctx.db.transaction(() => {
        const item = autoTarget(ctx.db, ctx.params.id ?? '', at);
        ctx.db.query("DELETE FROM calendar_countdown_hidden WHERE kind = ? AND COALESCE(person_id, '') = ? AND day = ?")
          .run(item.source, item.person ?? '', item.date);
        audit(ctx.db, ctx.actor, 'calendar.countdown.show', null, { kind: item.source });
      }).immediate();
      return countdownsPage(ctx.db, parent, at);
    },
  },
  // Pat's door: not a parent's route, so the router does not gate it on a grown-up; `patDoor` does.
  {
    method: 'POST', path: '/countdowns/voice', scope: 'calendar:write',
    handler: async (ctx) => {
      const by = patDoor(ctx);
      const at = Date.now();
      const body = objectBody(await ctx.body<unknown>(), [['name'], ['name', 'day']], 'Send { name } and, when a day was said, { day }.');
      const name = cleanName(body.name);
      const plan = voicePlan(ctx.db, name, body.day, at);
      if (!('write' in plan)) return voiceAnswer(ctx.db, plan.id, false, name, at);
      const { id, added } = ctx.db.transaction(() => {
        const result = insertCountdown(ctx.db, by, 'voice', plan.write, houseDay(at));
        // The audit row names the countdown's id and kind, never what was said or its day.
        if (result.added) audit(ctx.db, ctx.actor, 'calendar.countdown.voice', result.id, { kind: kindOf(plan.write) });
        return result;
      }).immediate();
      return voiceAnswer(ctx.db, id, added, name, at);
    },
  },
];

/**
 * A calendar became the house calendar, or stopped being it, so its events'
 * ids start with another feed: their countdowns follow. Ones to an event The
 * Burrow keeps itself stay. One event has one countdown, so where the new id
 * is already counted to, that countdown is the one kept. Inside the caller's
 * transaction.
 */
export function moveCountdowns(db: DB, from: string, to: string): void {
  const moving = `kind = 'event' AND substr(event_id, 1, length(?1) + 1) = ?1 || ':'
        AND NOT EXISTS (SELECT 1 FROM calendar_events WHERE calendar_events.id = event_id AND ${KEPT_HERE})`;
  db.query(
    `DELETE FROM calendar_countdowns WHERE ${moving}
        AND ?2 || substr(event_id, length(?1) + 1) IN (SELECT event_id FROM calendar_countdowns WHERE kind = 'event')`,
  ).run(from, to);
  db.query(`UPDATE calendar_countdowns SET event_id = ?2 || substr(event_id, length(?1) + 1) WHERE ${moving}`).run(from, to);
}

// ── the export ──────────────────────────────────────────────────────────────

type ExportCountdown = { id: string; kind: 'event' | 'date'; event: string | null; name: string | null; day: string; added_by: string; via: 'phone' | 'voice' };
type ExportHidden = { kind: 'birthday' | 'christmas'; person: string | null; day: string; hidden_by: string };

/**
 * `calendar/countdowns.json`: the countdowns a parent or Pat added (an event
 * by the mirror's id, never its title; a date by the name typed or said) and
 * the hides, people named by username. No file while both are empty.
 */
export function exportCountdowns(db: DB, text?: TextNormalization): ExportFile[] {
  const countdowns = db.query<Omit<ExportCountdown, 'added_by'> & { who: string }, []>(
    // guests: export/restore/migration: a row names its person by username
    `SELECT c.id, c.kind, c.event_id AS event, c.name, c.day, c.via, COALESCE(u.username, u.name) AS who
       FROM calendar_countdowns c JOIN users u ON u.id = c.added_by ORDER BY c.day, c.id`,
  ).all().map(({ who, ...row }): ExportCountdown => ({
    id: row.id, kind: row.kind, event: row.event, name: row.name === null || !text ? row.name : text.line(row.name, `${FILE}:${row.id}`),
    day: row.day, added_by: who, via: row.via,
  }));
  const hidden = db.query<ExportHidden, []>(
    // guests: export/restore/migration: a row names its person by username
    `SELECT h.kind, COALESCE(p.username, p.name) AS person, h.day, COALESCE(b.username, b.name) AS hidden_by
       FROM calendar_countdown_hidden h JOIN users b ON b.id = h.hidden_by LEFT JOIN users p ON p.id = h.person_id
      ORDER BY h.day, h.kind, person`,
  ).all();
  if (!countdowns.length && !hidden.length) return [];
  return [{ path: FILE, content: `${JSON.stringify({ countdowns, hidden }, null, 2)}\n` }];
}

function personOf(people: RestorePeople, value: unknown): string | undefined {
  return people.byUsername(value) ?? people.byName(value) ?? undefined;
}

/** Reads exactly the files named in `FILES`; called inside the calendar's one restore transaction. */
export function restoreCountdowns(db: DB, files: readonly ExportFile[], people: RestorePeople, _text: TextNormalization): void {
  const content = fileText(files, FILE);
  if (content === undefined) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`${FILE} must contain valid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !exactKeys(parsed as Record<string, unknown>, ['countdowns', 'hidden'])) {
    throw new Error(`${FILE} must hold { countdowns, hidden }`);
  }
  const { countdowns, hidden } = parsed as { countdowns: unknown; hidden: unknown };
  if (!Array.isArray(countdowns) || !Array.isArray(hidden)) throw new Error(`${FILE} must hold two lists`);
  // Who added, hid or has a birthday is checked only to be someone: a parent may change a role later, and the row stays as written.
  const ids = new Set<string>();
  const events = new Set<string>();
  const rows = countdowns.map((raw, index) => {
    const where = `${FILE} countdown ${index}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where} is malformed`);
    const row = raw as Record<string, unknown>;
    if (!exactKeys(row, ['id', 'kind', 'event', 'name', 'day', 'added_by', 'via'])) throw new Error(`${where} is malformed`);
    if (typeof row.id !== 'string' || !/^cd_[0-9a-f]{20}$/.test(row.id) || ids.has(row.id)) throw new Error(`${where} has no id of its own`);
    ids.add(row.id);
    if (!isDay(row.day)) throw new Error(`${where} has no day`);
    if (row.via !== 'phone' && row.via !== 'voice') throw new Error(`${where} says neither phone nor voice`);
    const by = personOf(people, row.added_by);
    if (!by) throw new Error(`${where} names no one who could have added it`);
    if (row.kind === 'event') {
      if (row.name !== null || typeof row.event !== 'string' || !/^(?:family|work|c[0-9a-f]{8}):\S+$/.test(row.event) || events.has(row.event)) throw new Error(`${where} names no event`);
      events.add(row.event);
    } else if (row.kind === 'date') {
      let name: string;
      try {
        name = cleanName(row.name);
      } catch {
        throw new Error(`${where} has a name no one could have typed`);
      }
      if (row.event !== null || name !== row.name) throw new Error(`${where} has a name no one could have typed`);
    } else {
      throw new Error(`${where} is neither an event nor a date`);
    }
    return [row.id, row.kind, row.event, row.name, row.day, by, row.via] as const;
  });
  const keys = new Set<string>();
  const hides = hidden.map((raw, index) => {
    const where = `${FILE} hide ${index}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where} is malformed`);
    const row = raw as Record<string, unknown>;
    if (!exactKeys(row, ['kind', 'person', 'day', 'hidden_by'])) throw new Error(`${where} is malformed`);
    if (!isDay(row.day)) throw new Error(`${where} has no day`);
    const by = personOf(people, row.hidden_by);
    if (!by) throw new Error(`${where} names no parent who hid it`);
    let person: string | null = null;
    if (row.kind === 'birthday') {
      person = personOf(people, row.person) ?? null;
      if (!person) throw new Error(`${where} names no one in the family`);
    } else if (row.kind !== 'christmas' || row.person !== null) {
      throw new Error(`${where} hides nothing that comes by itself`);
    }
    const key = `${row.kind}|${person ?? ''}|${row.day}`;
    if (keys.has(key)) throw new Error(`${where} repeats a hide`);
    keys.add(key);
    return [row.kind, person, row.day, by] as const;
  });
  for (const row of rows) db.query('INSERT INTO calendar_countdowns (id, kind, event_id, name, day, added_by, via) VALUES (?, ?, ?, ?, ?, ?, ?)').run(...row);
  for (const row of hides) db.query('INSERT INTO calendar_countdown_hidden (kind, person_id, day, hidden_by) VALUES (?, ?, ?, ?)').run(...row);
}
