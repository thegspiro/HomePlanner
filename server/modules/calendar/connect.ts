/**
 * SIGNING IN AND CHOOSING CALENDARS on the Connections page (design 2026-12-21,
 * sections 2, 3 and 7). `server/admin.ts` holds the routes and lets only a
 * signed-in parent reach them; `sources.ts` says what was chosen.
 *
 * The house signs in once, as its own Google account, to see calendars and
 * nothing more. A second sign-in, only when a parent asks for it, lets the wall
 * add events to the house calendar (section 5): its own key, WRITE_KEY, which
 * can change events and cannot read the list or change sharing. Google sends a Desktop client's sign-in back only to the
 * browser's own computer, so the parent copies the address of the page that
 * does not load and pastes it here.
 *
 * Between the link and the paste, the state and the PKCE verifier are held in
 * memory, for the parent who started, for ten minutes, once. The refresh token
 * is sealed as READ_KEY and the account's address beside it as ACCOUNT_KEY.
 * Nothing here returns, logs or audits a token, a code, a pasted address or a
 * calendar's Google id (the page that chooses calendars is sent their ids).
 */

import { randomBytes } from 'node:crypto';
import type { Actor, User } from '../../auth.ts';
import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { houseWords } from '../../lib/house-words.ts';
import { HttpError, badRequest } from '../../lib/http.ts';
import { sha256 } from '../../lib/ids.ts';
import { dropSecret, encryptSecret, openSecret, secretsReady, secretState, writeSealed } from '../../secrets.ts';
import { family } from '../tasks/model.ts';
import { SIGN_IN_STOPPED, UNREADABLE_SIGN_IN, feedConfig, feedRow, seedFeeds, sharedClientFrom, viewFeeds, wallClientFrom } from './feeds.ts';
import { GoogleError, READONLY_SCOPE, accessToken, accountEmail, exchangeCode, listCalendars, type OAuthClient } from './google.ts';
import { DEFAULT_PORT, LOOPBACK_HOST, base64url, consentUrl, pkcePair, redirectOutcome, redirectUri } from './oauth.ts';
import { calendarSetting, envValue, settingName, sharedClientNames } from './settings.ts';
import { moveCountdowns } from './countdowns.ts';
import { HOUSE_SETTINGS, KEPT_HERE, READ_KEY, WRITE_KEY, calendarSources, houseSetInEnv, sourcePeople } from './sources.ts';
import { wakeCalendar } from './sync.ts';
import type { CalendarColor, CalendarFeedId } from './types.ts';
import { WALL_SIGN_IN_SCOPE, pageWall, proveWallCode, recheckWall, setAddsAllowed, type PageWall } from './write/sign-in.ts';

/** The sealed row that holds the signed-in account's address. */
export const ACCOUNT_KEY = 'calendar:account';
const KIND = 'calendar';

const conflict = (message: string) => new HttpError(409, message, 'conflict');

export const SIGN_IN_MS = 10 * 60_000;
/** The house calendar and up to three others. */
export const MAX_CALENDARS = 4;
export const COLORS: readonly CalendarColor[] = ['green', 'plum', 'blue', 'ochre'];
const NAME_MAX = 40;

type Pending = { asks: 'read' | 'write'; state: string; verifier: string; client: OAuthClient; expires: number };
/** A finished sign-in by a different account, waiting for the parent to say it replaces the old one. */
type Held = { account: string; refreshToken: string; expires: number };
type Waiting = { pending: Map<string, Pending>; held: Map<string, Held> };
const waiting = new WeakMap<DB, Waiting>();

function waitingIn(db: DB): Waiting {
  let mine = waiting.get(db);
  if (!mine) waiting.set(db, mine = { pending: new Map(), held: new Map() });
  return mine;
}

/** Take an entry once; null when there is none or its time has passed. */
function take<T extends { expires: number }>(from: Map<string, T>, id: string, at: number): T | null {
  const entry = from.get(id);
  from.delete(id);
  return entry && entry.expires > at ? entry : null;
}

// ── what the card shows ─────────────────────────────────────────────────────

export type PageCalendar = {
  id: CalendarFeedId;
  name: string;
  color: CalendarColor;
  house: boolean;
  /** Whose it is; empty is the whole house. */
  people: string[];
  last_synced_at: string | null;
  paused: boolean;
  stale: boolean;
  /** Why it is not up to date, in the house's words. */
  trouble: string | null;
};
export type CalendarPage = {
  /** The `.env` names that already set the house calendar. While there are any, the page offers no sign-in. */
  env: string[];
  /** What signing in needs from `.env`, by name. */
  needs: { name: string; set: boolean }[];
  /** Why a parent cannot sign in here yet, or null. */
  blocked: string | null;
  signed_in: boolean;
  account: string | null;
  /** The sign-in itself has stopped working: a parent signs in again and keeps the choices. */
  sign_in_trouble: string | null;
  calendars: PageCalendar[];
  /** Adding events at the wall; null until a house calendar is chosen. */
  wall: PageWall | null;
};

function blockedBy(): string | null {
  const [id, secret] = sharedClientNames();
  if (!sharedClientFrom()) {
    const missing = [id, secret].filter((name) => !envValue(name));
    return `${missing.join(' and ') || `${id} and ${secret}`}, from the Google app in the setup guide.`;
  }
  if (secretsReady()) return null;
  return envValue('BURROW_SECRET_KEY')
    ? 'BURROW_SECRET_KEY is set but not valid: it must be at least 32 bytes, base64 or hex.'
    : 'BURROW_SECRET_KEY, which locks the Google sign-in before it is stored.';
}

async function storedAccount(db: DB): Promise<string | null> {
  const account = await openSecret(db, ACCOUNT_KEY);
  if (account && account !== 'unreadable') return account;
  // The key changed: the address the last sync learned still says which account the choices belong to.
  return calendarSources(db).length > 0 ? feedRow(db, 'family')?.account_email ?? null : null;
}

export async function calendarPage(db: DB, at: number): Promise<CalendarPage> {
  const env = houseSetInEnv() ? HOUSE_SETTINGS.filter((name) => calendarSetting(name) !== null).map((name) => settingName(name)) : [];
  const [id, secret] = sharedClientNames();
  const needs = [id, secret, 'BURROW_SECRET_KEY'].map((name) => ({ name, set: envValue(name) !== null }));
  const base = { env, needs, blocked: blockedBy() };
  const key = secretState(db, READ_KEY);
  if (env.length > 0 || key === null) return { ...base, signed_in: false, account: null, sign_in_trouble: null, calendars: [], wall: null };

  const calendars = viewFeeds(db, at).filter((feed) => feedConfig(feed.id, db).source).map((feed): PageCalendar => ({
    id: feed.id,
    name: feed.label,
    color: feed.color!,
    house: feed.id === 'family',
    people: feed.people.map(({ name }) => name),
    last_synced_at: feed.last_synced_at,
    paused: feed.state === 'paused',
    stale: feed.stale,
    trouble: feed.last_error,
  }));
  const stopped = calendars.some(({ trouble }) => trouble === SIGN_IN_STOPPED);
  return {
    ...base,
    signed_in: true,
    account: await storedAccount(db),
    sign_in_trouble: key === 'unreadable' ? UNREADABLE_SIGN_IN : stopped ? SIGN_IN_STOPPED : null,
    calendars,
    wall: calendars.length > 0 ? pageWall(db) : null,
  };
}

// ── signing in ──────────────────────────────────────────────────────────────

function mustBeOpen(): OAuthClient {
  if (houseSetInEnv()) throw conflict('The house calendar is set in .env. Remove those lines first.');
  const blocked = blockedBy();
  const client = sharedClientFrom();
  if (blocked || !client) throw conflict(`Still needed in .env: ${blocked}`);
  return client;
}

export function startSignIn(db: DB, user: User, at = Date.now()): { url: string } {
  const client = mustBeOpen();
  const { challenge, state } = open(db, user, client, 'read', at);
  return { url: consentUrl({ clientId: client.clientId, port: DEFAULT_PORT, challenge, state, scope: READONLY_SCOPE }) };
}

/** The second sign-in, for the wall: only once the house calendar it may add to is chosen. */
export async function startWallSignIn(db: DB, user: User, at = Date.now()): Promise<{ url: string }> {
  const shared = mustBeOpen();
  // A house that gives the wall a Google app of its own in .env signs in through that one.
  const client = wallClientFrom(process.env)?.client ?? shared;
  if (secretState(db, READ_KEY) !== 'sealed') throw conflict('Sign in as the house account first.');
  if (calendarSources(db).length === 0) throw conflict('Choose the house calendar first.');
  const loginHint = await storedAccount(db) ?? undefined;
  const { challenge, state } = open(db, user, client, 'write', at);
  return { url: consentUrl({ clientId: client.clientId, port: DEFAULT_PORT, challenge, state, scope: WALL_SIGN_IN_SCOPE, loginHint }) };
}

/** Hold a new sign-in for this parent, in place of any they had not finished. */
function open(db: DB, user: User, client: OAuthClient, asks: Pending['asks'], at: number): { challenge: string; state: string } {
  const { pending, held } = waitingIn(db);
  for (const map of [pending, held]) for (const [id, entry] of map) if (entry.expires <= at) map.delete(id);
  held.delete(user.id);
  const { verifier, challenge } = pkcePair();
  const state = base64url(randomBytes(24));
  pending.set(user.id, { asks, state, verifier, client, expires: at + SIGN_IN_MS });
  return { challenge, state };
}

/** What became of a pasted address. `paste`: try another address; `start`: a new link is needed. */
export type SignInAnswer =
  | { state: 'signed_in'; account: string }
  | { state: 'wall_allowed' }
  | { state: 'other_account'; account: string; was: string }
  | { state: 'paste' | 'start'; title: string; problem: string };

const again = (title: string, problem: string): SignInAnswer => ({ state: 'start', title, problem });

function pastedUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const url = new URL(raw.trim());
    return url.origin === `http://${LOOPBACK_HOST}:${DEFAULT_PORT}` && url.pathname === '/' ? url : null;
  } catch {
    return null;
  }
}

export async function finishSignIn(db: DB, actor: Actor, user: User, raw: unknown, at = Date.now()): Promise<SignInAnswer> {
  mustBeOpen();
  const { pending, held } = waitingIn(db);
  const entry = pending.get(user.id);
  if (!entry || entry.expires <= at) {
    pending.delete(user.id);
    return again('That sign-in has expired', 'It was used already, or started more than 10 minutes ago. Start again to get a new link.');
  }
  const url = pastedUrl(raw);
  const outcome = url ? redirectOutcome(url, entry.state) : { kind: 'waiting' as const };
  if (outcome.kind === 'waiting') {
    return { state: 'paste', title: "That isn't the address", problem: `Copy the whole address of the page that would not load. It starts with http://${LOOPBACK_HOST}` };
  }
  if (outcome.kind === 'mismatch') {
    return { state: 'paste', title: 'That address is from another sign-in', problem: 'Copy it from the tab this sign-in opened, or start again.' };
  }
  // From here the state is spent, whatever Google says.
  pending.delete(user.id);
  if (outcome.kind === 'error') {
    return again('Google did not finish the sign-in', outcome.error === 'access_denied' ? 'The permission was not approved.' : `Start again, and approve the permission to ${entry.asks === 'write' ? 'change events' : 'see calendars'}.`);
  }
  if (entry.asks === 'write') return await finishWallSignIn(db, actor, user, entry, outcome.code, at);

  let account: string | null;
  let refreshToken: string;
  try {
    const grant = await exchangeCode(entry.client, { code: outcome.code, verifier: entry.verifier, redirectUri: redirectUri() });
    refreshToken = grant.refreshToken;
    account = await accountEmail(grant.token);
  } catch (error) {
    if (!(error instanceof GoogleError)) throw error;
    return error.kind === 'retry' ? again('Google did not answer', 'Check the server\'s internet connection, then start again.')
      : error.kind === 'scope' ? again(`That is not the permission ${houseWords(db).house.name} asked for`, 'It asks only to see calendars. Start again, and leave that one box ticked.')
      : error.kind === 'auth' ? again('Google refused the sign-in', 'Start again. If it happens twice, check the client ID and secret in .env.')
      : again('Google did not finish the sign-in', 'Start again to get a new link.');
  }
  if (!account) return again('Google did not say which account this is', 'Start again to get a new link.');

  const was = await storedAccount(db);
  if (was && was.toLowerCase() !== account.toLowerCase() && calendarSources(db).length > 0) {
    held.set(user.id, { account, refreshToken, expires: at + SIGN_IN_MS });
    audit(db, actor, 'calendar.account.sign_in_other', READ_KEY, { key: 'read' });
    return { state: 'other_account', account, was };
  }
  await keepSignIn(db, actor, user, { account, refreshToken }, false, at);
  return { state: 'signed_in', account };
}

/** The key is proved against the house calendar before it is kept, and kept only while that is still the house calendar. */
async function finishWallSignIn(db: DB, actor: Actor, user: User, entry: Pending, code: string, at: number): Promise<SignInAnswer> {
  const house = () => calendarSources(db).find(({ id }) => id === 'family')?.google_id ?? null;
  const proved = house();
  const moved = again('The house calendar changed', 'Another parent changed it while you signed in. Start again.');
  if (proved === null || secretState(db, READ_KEY) === null) return moved;
  const account = await storedAccount(db);
  if (!account) return again('The house account is not known', 'Sign in as the house account again, then allow wall adds.');
  const proof = await proveWallCode(db, entry.client, account, { code, verifier: entry.verifier, redirectUri: redirectUri() });
  if (house() !== proved) return moved;
  if ('problem' in proof) return again(proof.title, proof.problem);
  const sealed = await encryptSecret(WRITE_KEY, proof.refreshToken);
  const kept = db.transaction(() => {
    if (house() !== proved || secretState(db, READ_KEY) === null) return false;
    writeSealed(db, sealed, KIND, user.id, new Date(at).toISOString());
    // Pressing "Allow wall adds" is the parents' switch, turned on.
    setAddsAllowed(db, true);
    audit(db, actor, 'calendar.account.sign_in', WRITE_KEY, { key: 'write' });
    return true;
  }).immediate();
  return kept ? { state: 'wall_allowed' } : moved;
}

/** The parent said the different account replaces the old one: the choices belonged to that one, so they go. */
export async function replaceAccount(db: DB, actor: Actor, user: User, at = Date.now()): Promise<SignInAnswer> {
  mustBeOpen();
  const entry = take(waitingIn(db).held, user.id, at);
  if (!entry) return again('That sign-in has expired', 'Start again to get a new link.');
  await keepSignIn(db, actor, user, entry, true, at);
  return { state: 'signed_in', account: entry.account };
}

/** Forget a sign-in this parent has not finished; false when there was none. */
export function cancelSignIn(db: DB, user: User): boolean {
  const { pending, held } = waitingIn(db);
  const wasPending = pending.delete(user.id);
  const wasHeld = held.delete(user.id);
  return wasPending || wasHeld;
}

async function keepSignIn(
  db: DB, actor: Actor, user: User, signIn: { account: string; refreshToken: string }, replaced: boolean, at: number,
): Promise<void> {
  const token = await encryptSecret(READ_KEY, signIn.refreshToken);
  const account = await encryptSecret(ACCOUNT_KEY, signIn.account);
  const stamp = new Date(at).toISOString();
  db.transaction(() => {
    if (replaced) {
      forgetChoices(db);
      dropSecret(db, WRITE_KEY);
    }
    writeSealed(db, token, KIND, user.id, stamp);
    writeSealed(db, account, KIND, user.id, stamp);
    retryNow(db);
    audit(db, actor, 'calendar.account.sign_in', READ_KEY, { key: 'read', replaced });
  }).immediate();
  await wakeCalendar(db);
}

// ── choosing calendars ──────────────────────────────────────────────────────

export type CalendarOffer = {
  google_id: string;
  name: string;
  /** How the account has it: its own, shared with it, one of Google's own (holidays), or shared as free/busy only. */
  how: 'owned' | 'shared' | 'google' | 'busy';
};
export type CalendarPick = { google_id: string; name: string; color: CalendarColor; people: string[] };
export type CalendarChoices = {
  account: string | null;
  offers: CalendarOffer[];
  /** What is chosen now, the house calendar first. */
  chosen: CalendarPick[];
  /** Google id of the house calendar, or null before the first save. */
  house: string | null;
  /** `only`: the calendars, by Google id, a person since turned off can stay on. */
  people: { id: string; name: string; only?: string[] }[];
  max: number;
};

async function offers(db: DB): Promise<CalendarOffer[]> {
  const client = mustBeOpen();
  const token = await openSecret(db, READ_KEY);
  if (token === null) throw conflict('Sign in as the house account first.');
  if (token === 'unreadable') throw conflict('The saved Google sign-in can\'t be read. Sign in again.');
  try {
    const listed = await listCalendars((await accessToken(client, token)).token);
    return listed.map(({ id, name, role }) => ({
      google_id: id,
      name,
      how: role === 'owner' ? 'owned' : role !== 'reader' && role !== 'writer' ? 'busy' : id.includes('#') ? 'google' : 'shared',
    }));
  } catch (error) {
    if (!(error instanceof GoogleError)) throw error;
    throw conflict(error.kind === 'auth' || error.kind === 'scope' ? 'Google no longer accepts this sign-in. Sign in again.' : 'Google did not answer. Try again in a minute.');
  }
}

/** Who a calendar can be for: the household, and anyone since turned off, only on the calendars already theirs, so they are shown and can be removed. */
function choosable(db: DB): CalendarChoices['people'] {
  const people: CalendarChoices['people'] = family(db).map(({ id, name }) => ({ id, name }));
  const household = new Set(people.map(({ id }) => id));
  for (const source of calendarSources(db)) {
    for (const { id, name } of sourcePeople(db, source.id)) {
      if (household.has(id)) continue;
      const known = people.find((person) => person.id === id);
      if (known) known.only!.push(source.google_id);
      else people.push({ id, name, only: [source.google_id] });
    }
  }
  return people;
}

export async function calendarChoices(db: DB): Promise<CalendarChoices> {
  const listed = await offers(db);
  const sources = calendarSources(db);
  return {
    account: await storedAccount(db),
    offers: listed,
    chosen: sources.map((source) => ({
      google_id: source.google_id, name: source.name, color: source.color, people: sourcePeople(db, source.id).map(({ id }) => id),
    })),
    house: sources.find(({ id }) => id === 'family')?.google_id ?? null,
    people: choosable(db),
    max: MAX_CALENDARS,
  };
}

function hasExactly(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join() === [...keys].sort().join();
}

function readPicks(db: DB, raw: unknown): { house: string; picks: CalendarPick[] } {
  if (!hasExactly(raw, ['house', 'calendars']) || typeof raw.house !== 'string' || !Array.isArray(raw.calendars)) {
    throw badRequest('send house and calendars');
  }
  if (raw.calendars.length < 1) throw badRequest('Tick at least one calendar.');
  if (raw.calendars.length > MAX_CALENDARS) throw badRequest(`${houseWords(db).house.name} shows up to ${MAX_CALENDARS} calendars.`);
  const known = new Map(choosable(db).map(({ id, only }) => [id, only]));
  const canHave = (id: unknown, googleId: string): id is string =>
    typeof id === 'string' && known.has(id) && (known.get(id)?.includes(googleId) ?? true);
  const picks = raw.calendars.map((item): CalendarPick => {
    if (!hasExactly(item, ['google_id', 'name', 'color', 'people']) || typeof item.google_id !== 'string' || !Array.isArray(item.people)) {
      throw badRequest('a calendar has google_id, name, color and people');
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (name === '' || [...name].length > NAME_MAX || /[\p{Cc}\u2028\u2029]/u.test(name)) throw badRequest(`Give each calendar a name of 1 to ${NAME_MAX} letters.`);
    const color = COLORS.find((one) => one === item.color);
    if (!color) throw badRequest(`a color is ${COLORS.join(', ')}`);
    const people = [...new Set(item.people as unknown[])];
    const googleId = item.google_id;
    if (!people.every((id): id is string => canHave(id, googleId))) throw badRequest('no such person in the house');
    return { google_id: googleId, name, color, people };
  });
  if (new Set(picks.map(({ google_id }) => google_id)).size !== picks.length) throw badRequest('a calendar is chosen once');
  if (!picks.some(({ google_id }) => google_id === raw.house)) throw badRequest('Say which of the ticked calendars is the house calendar.');
  return { house: raw.house, picks };
}

export async function saveChoices(db: DB, actor: Actor, user: User, raw: unknown, at = Date.now()): Promise<void> {
  const { house, picks } = readPicks(db, raw);
  // Only calendars this account can read, asked of Google now: an id is never taken on the page's word.
  const readable = new Set((await offers(db)).filter(({ how }) => how !== 'busy').map(({ google_id }) => google_id));
  const lost = picks.find(({ google_id }) => !readable.has(google_id));
  if (lost) throw badRequest(`The house account can't see the events on ${lost.name}. Refresh the list.`);

  const stamp = new Date(at).toISOString();
  const moved = db.transaction(() => {
    // Read again here: another parent may have disconnected, or .env changed, while Google answered.
    if (secretState(db, READ_KEY) === null) throw conflict('Sign in as the house account first.');
    const before = calendarSources(db);
    const kept = new Map<string, string>(before.filter(({ id }) => id !== 'family').map(({ id, google_id }) => [google_id, id]));
    const was = before.find(({ id }) => id === 'family')?.google_id ?? null;
    const used = new Set(before.map(({ id }) => id));
    const idOf = (googleId: string): string => {
      const id = kept.get(googleId) ?? feedIdFor(googleId, used);
      kept.set(googleId, id);
      return id;
    };
    if (was !== null && was !== house) {
      forgetHouseCopies(db);
      moveCountdowns(db, 'family', idOf(was));
    }
    // Also with no house calendar before: this one may have been another calendar until a disconnect.
    if (was !== house) moveCountdowns(db, idOf(house), 'family');
    db.query('DELETE FROM calendar_sources').run();
    const ordered = [...picks].sort((a, b) => Number(b.google_id === house) - Number(a.google_id === house));
    for (const [position, pick] of ordered.entries()) {
      const id = pick.google_id === house ? 'family' : idOf(pick.google_id);
      db.query('INSERT INTO calendar_sources (id, google_id, name, color, position, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, pick.google_id, pick.name, pick.color, position, user.id, stamp);
      for (const person of pick.people) db.query('INSERT INTO calendar_source_people (source_id, user_id) VALUES (?, ?)').run(id, person);
    }
    retryNow(db);
    audit(db, actor, 'calendar.sources.set', 'calendar_sources', { count: picks.length, before: before.length, house_changed: was !== null && was !== house });
    return was !== null && was !== house;
  }).immediate();
  await wakeCalendar(db);
  if (moved && secretState(db, WRITE_KEY) !== null) await recheckWall(db);
}

/**
 * A calendar's own feed id, made from its Google id: chosen again after a
 * restore, or after being unticked, it gets the same one, so countdowns to its
 * events come back. `used` settles the rare clash of two calendars.
 */
function feedIdFor(googleId: string, used: Set<string>): string {
  let id: string;
  let turn = 0;
  do id = `c${sha256(`calendar:${turn++}:${googleId}`).slice(0, 8)}`; while (used.has(id));
  used.add(id);
  return id;
}

/** A feed that had given up, or was backing off, is asked again; a paused one stays paused. */
function retryNow(db: DB): void {
  db.query(
    `UPDATE calendar_feeds SET attempts = 0, next_attempt_at = NULL, last_error = NULL,
            state = CASE state WHEN 'disconnected' THEN 'not_connected' ELSE state END
      WHERE id <> 'work' AND state <> 'paused'`,
  ).run();
}

/**
 * The house calendar is another one now, or none: its copied events go, and
 * with them the wall's memory of what it added there. Google keeps those. An
 * event The Burrow keeps itself (`+00:00`, `write/add.ts`) is nowhere else, so
 * it and its row stay.
 */
function forgetHouseCopies(db: DB): void {
  const keptHere = `SELECT 1 FROM calendar_events e WHERE e.id = 'family:' || w.google_id AND e.updated_at LIKE '%+00:00'`;
  db.query(`DELETE FROM calendar_events WHERE feed_id = 'family' AND NOT ${KEPT_HERE}`).run();
  db.query(`DELETE FROM calendar_wall_writes AS w WHERE NOT EXISTS (${keptHere})`).run();
  db.query(`DELETE FROM calendar_wall_events AS w WHERE NOT EXISTS (${keptHere})`).run();
  db.query(
    `UPDATE calendar_feeds SET last_synced_at = NULL, account_email = NULL,
            state = CASE state WHEN 'paused' THEN state ELSE 'not_connected' END WHERE id = 'family'`,
  ).run();
}

function forgetChoices(db: DB): void {
  const before = calendarSources(db);
  const house = before.find(({ id }) => id === 'family');
  if (before.length > 0) forgetHouseCopies(db);
  // While it is still known which calendar they belong to: the next house calendar may be another one.
  if (house) moveCountdowns(db, 'family', feedIdFor(house.google_id, new Set(before.map(({ id }) => id))));
  db.query('DELETE FROM calendar_sources').run();
}

/** The sealed rows, the choices and the copied events go; nothing at Google changes. */
export function disconnect(db: DB, actor: Actor, at = Date.now()): void {
  waiting.delete(db);
  db.transaction(() => {
    forgetChoices(db);
    dropSecret(db, READ_KEY);
    dropSecret(db, ACCOUNT_KEY);
    dropSecret(db, WRITE_KEY);
    // The other calendars' feeds and their events go here, as at any start.
    seedFeeds(db, at);
    audit(db, actor, 'calendar.account.disconnect', READ_KEY, { key: 'read' });
  })();
}
