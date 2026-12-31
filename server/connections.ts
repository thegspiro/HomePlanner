/**
 * THE KEEPER'S DESK — Connections (spec docs/superpowers/specs/2026-12-20-connections-tab-design.md).
 *
 * One read of how each outside connection, and the two in-app systems the house leans on, stand right now: live,
 * demo, not set up, a problem, or (the printer) a slip left waiting. Everything here is read from what The Burrow
 * already keeps, or asked of the connection as the tab is read. Nothing is stored and nothing is written here: the
 * Immich servers a parent sets up on the tab are written by `server/modules/pensieve/servers.ts`, from the audited
 * routes in `server/admin.ts`. Immich has one card per server, the `.env` one first.
 *
 * It never returns a key, a token or any other value from `.env`: only each variable's name and whether it is set,
 * and an address cut down to its scheme, host and port, so a secret written into a URL cannot show.
 */
import { houseWords } from './lib/house-words.ts';
import type { DB } from './db.ts';
import type { Actor } from './auth.ts';
import { isCalendarDemo, isMapDemo, isMusicDemo, isPensieveDemo } from './demo/index.ts';
import { sharedHomeAssistant, type HASync, type HomeAssistantClient } from './ha.ts';
import { feedConfig, viewFeeds, wallConfig } from './modules/calendar/feeds.ts';
import { addsAllowed } from './modules/calendar/write/store.ts';
import type { PageWall } from './modules/calendar/write/sign-in.ts';
import { isStandaloneCalendar } from './modules/calendar/write/add.ts';
import { calendarPage, type CalendarPage, type PageCalendar } from './modules/calendar/connect.ts';
import { anyCalendarSetting, CONNECTING_SETTINGS, settingName } from './modules/calendar/settings.ts';
import { clockLabel, dayOf } from './modules/calendar/time.ts';
import { musicSetupMessage } from './modules/map/music.ts';
import { musicLibraryAnswers } from './modules/music/catalogue.ts';
import {
  immichConfig, ImmichError, listAlbums, listPeople, listTags, serverVersion, timelineBuckets, type ImmichConfig,
} from './modules/pensieve/immich.ts';
import {
  cleanKey, cleanUrl, immichServers, MAX_SERVERS, PRIMARY_SERVER, registeredIds, serverById, serverParam, serverRows, type ImmichServer,
} from './modules/pensieve/servers.ts';
import { badRequest, notFound } from './lib/http.ts';
import { serverPeopleErrors, serverSyncState } from './modules/pensieve/sync.ts';
import { secretsReady } from './secrets.ts';
import { helperProblem, needsKey, reachHelper } from './ai-check.ts';
import { aiHelper, claudeKeyProblem, envClaudeKey, HELPER_NAME, helperWriter, type AiHelper, type HelperProvider, type HelperUse, type Writer } from './ai-helper.ts';
import { family, tasksIn } from './modules/tasks/model.ts';
import { isAdult } from './modules/tasks/ahead.ts';
import { troubleWith, vikunjaAccount, vikunjaProblem, type VikunjaConfig } from './modules/tasks/vikunja/client.ts';
import { openConnection, vikunjaRows, type VikunjaRow } from './modules/tasks/vikunja/connection.ts';
import { waitingFor } from './modules/tasks/vikunja/links.ts';
import { syncStatus } from './modules/tasks/vikunja/sync.ts';
import { forecastReady, forecastStanding, foundWeather, houseWeather, panelWeather, placeStanding, weatherEntity } from './modules/map/weather.ts';
import { skyWord } from '../shared/sky.ts';
import { placeProblem, weatherPlace } from './weather-place.ts';
import { savedSampleDevices, type SavedSample } from './modules/map/samples.ts';
import { earnsKoin } from './modules/tasks/koin-pay.ts';
import { parentAsks } from './modules/tasks/koin-shop.ts';
import { isProvidedHabit } from './daily-habits.ts';
import { CLAIM_TIMEOUT_MS, lastPrinted, pendingJobs, printPeople, type PrintJob } from './printer/store.ts';
import { homeAssistantHelper, printTimes, type HelperReader } from './printer/schedule.ts';

export type ConnectionId = 'calendar' | 'immich' | 'home-assistant' | 'weather' | 'music' | 'printer' | 'ai' | 'tasks' | 'vikunja';
export type ConnectionState = 'live' | 'demo' | 'off' | 'problem' | 'waiting' | 'house';
export type ConnectionFact = { label: string; value: string };
export type ConnectionVar = { name: string; set: boolean };
export type Connection = {
  id: ConnectionId;
  state: ConnectionState;
  /** Scheme, host and port of the configured server; null when the connection has none or none is set. */
  address: string | null;
  facts: ConnectionFact[];
  /** What is wrong, in the house's words, when the state is a problem. */
  problem: string | null;
  /** The `.env` names this connection reads, shown when it is not live. Never a value. */
  vars: ConnectionVar[];
  /** On an Immich card, which server it is: one card per server. Absent on the one card shown when there is none. */
  server?: {
    id: string; name: string; source: 'env' | 'page'; problem: 'unreadable' | 'no_key' | null;
    /** The `.env` server only: the names that set it, where it is renamed or removed (the client names no Immich setting itself). */
    settings?: string[];
    /** On a problem card: Immich is not answering, refused the key, or something else is wrong. */
    trouble?: 'offline' | 'refused' | 'other';
  };
  /** On a Vikunja card: whose it is. One card per adult, connected or not (server/modules/tasks/vikunja/connection.ts). */
  vikunja?: {
    user_id: string; name: string; connected: boolean;
    /** Another adult's address, to start an unconnected person's form from. */
    suggested: { url: string; from: string } | null;
    /** A token is to be entered again: none is saved, it cannot be opened, or Vikunja refused it. */
    needs_token: boolean;
    trouble?: 'offline' | 'refused' | 'other';
  };
  /** On the AI helper's card: which AI, and what it is switched on for (server/ai-helper.ts). Never the key. */
  ai?: {
    /** Set up on the page, a Claude key in `.env` alone, or neither. */
    source: 'page' | 'env' | null;
    provider: HelperProvider | null;
    model: string | null;
    uses: Record<HelperUse, boolean> | null;
    /** A Claude key is sealed here, in use or not. */
    key_saved: boolean;
    /** The key is to be entered again: none is saved, it cannot be opened, or Anthropic refused it. */
    needs_key: boolean;
  };
  /** On the weather's card: the town a parent set, or null; and whether Home Assistant's forecast is the one shown. */
  weather?: { place: string | null; from_house: boolean };
  /** On Home Assistant's card: the sample house's devices saved on the Map as real ones, to clear (server/modules/map/samples.ts). */
  samples?: SavedSample[];
  /** On the calendar's card: signing in and choosing calendars on the page (server/modules/calendar/connect.ts). */
  page?: Omit<CalendarPage, 'calendars'> & { calendars: (PageCalendar & { synced: string | null })[] };
};
/** Whether a parent can add an Immich server here, and why not. */
export type ImmichSetup = {
  /** BURROW_SECRET_KEY is set and valid, so page keys can be sealed. */
  secretsReady: boolean;
  /** BURROW_SECRET_KEY is set at all, valid or not (never its value). */
  secretKeySet: boolean;
  canAdd: boolean;
  max: number;
};
export type ConnectionsOverview = {
  checked_at: string;
  /** The person signed in, for Print my day; null for an agent key. */
  me: { user_id: string; name: string } | null;
  connections: Connection[];
  immichSetup: ImmichSetup;
};

/** What the tab asks of Home Assistant. */
type House = Pick<HomeAssistantClient, 'getSync' | 'getStates'>;

/** The outside calls, injected so tests run with no network. */
export type ConnectionDeps = {
  probeImmich: (cfg: ImmichConfig) => Promise<void>;
  homeAssistant: () => Promise<House | undefined>;
  /** Null when the AI helper answers and has its model, or what is missing; throws when it does not answer. */
  probeAi: (writer: Writer) => Promise<string | null>;
  /** Resolves when Vikunja answers to the token. */
  probeVikunja: (cfg: VikunjaConfig) => Promise<void>;
  /** Resolves when Home Assistant's Music Assistant integration answers a one-item library read. */
  probeMusic: () => Promise<void>;
  readHelper: HelperReader;
};

/** How long an Immich answer stands before the tab asks again (Check again always asks). */
export const IMMICH_PROBE_TTL_MS = 60_000;
const PROBE_TIMEOUT_MS = 5_000;
/** How long the printer card waits, in all, for people's Home Assistant print times before their fallbacks stand in. */
export const HELPER_DEADLINE_MS = 2_000;

const DEFAULT_DEPS: ConnectionDeps = {
  probeImmich: async (cfg) => { await timelineBuckets(cfg, AbortSignal.timeout(PROBE_TIMEOUT_MS)); },
  probeVikunja: async (cfg) => { await vikunjaAccount(cfg, AbortSignal.timeout(PROBE_TIMEOUT_MS)); },
  probeAi: (writer) => reachHelper(writer, AbortSignal.timeout(PROBE_TIMEOUT_MS)),
  homeAssistant: () => sharedHomeAssistant(AbortSignal.timeout(PROBE_TIMEOUT_MS)),
  probeMusic: async () => {
    const client = await sharedHomeAssistant(AbortSignal.timeout(PROBE_TIMEOUT_MS));
    if (!client) throw new Error('Home Assistant is not configured');
    await musicLibraryAnswers(client, AbortSignal.timeout(PROBE_TIMEOUT_MS));
  },
  readHelper: homeAssistantHelper,
};

const env = (name: string): string => process.env[name]?.trim() ?? '';
const vars = (...names: string[]): ConnectionVar[] => names.map((name) => ({ name, set: env(name) !== '' }));

/** A configured URL as scheme, host and port only; null when unset; a value that is not an http(s) URL says so. */
export function addressOf(raw: string | undefined): string | null {
  const value = raw?.trim() ?? '';
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Not a valid address';
    return `${url.protocol}//${url.host}`;
  } catch {
    return 'Not a valid address';
  }
}

/** "just now", "4 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string | null, at: Date): string {
  const then = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return 'never';
  const seconds = Math.max(0, Math.round((at.getTime() - then) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function when(iso: string, at: Date): string {
  const ms = Date.parse(iso);
  const day = dayOf(ms);
  const word = day === dayOf(at.getTime()) ? 'Today' : day === dayOf(at.getTime() - 86_400_000) ? 'Yesterday' : day;
  return `${word} ${clockLabel(ms)}`;
}

const addressFact = (address: string | null): ConnectionFact => ({ label: 'Address', value: address ?? 'Not set' });

const card = (id: ConnectionId, state: ConnectionState, rest: Partial<Omit<Connection, 'id' | 'state'>> = {}): Connection =>
  ({ id, state, address: null, facts: [], problem: null, vars: [], ...rest });

/** The calendar's settings, each under the name this house uses. */
const calendarVars = () => vars(...CONNECTING_SETTINGS.map((name) => settingName(name)));

async function calendar(db: DB, at: Date): Promise<Connection> {
  const page = await calendarPage(db, at.getTime());
  const signedIn = page.signed_in ? signedInCalendar(db, page, at) : null;
  if (signedIn) return signedIn;
  const own = envCalendar(db, at);
  // With nothing of the calendar's own in .env, what is still to set is only what signing in here needs.
  return { ...own, page: { ...page, calendars: [] }, ...(anyCalendarSetting() ? {} : { vars: page.needs }) };
}

const WALL_WORDS: Record<PageWall['state'], string> = { off: 'Off', on: 'On', paused: 'Off in Wall settings', trouble: 'Not working' };

/** The card once the house has signed in on the page: its account, its calendars and what is wrong with them. */
function signedInCalendar(db: DB, page: CalendarPage, at: Date): Connection {
  const facts = [
    { label: 'Account', value: page.account ?? 'Not known until you sign in again' },
    { label: 'Wall adds', value: isStandaloneCalendar(db) ? `Saved in ${houseWords(db).house.name}` : page.wall ? WALL_WORDS[page.wall.state] : 'Off' },
  ];
  const work = feedConfig('work').configured ? viewFeeds(db, at.getTime()).find((feed) => feed.id === 'work') : undefined;
  if (work) {
    const state = work.state === 'connected' ? `synced ${ago(work.last_synced_at, at)}` : work.state === 'paused' ? 'paused' : work.last_error ?? 'not connected yet';
    facts.push({ label: `${work.label} feed`, value: `${state} · set in .env` });
  }
  const shown = { ...page, calendars: page.calendars.map((one) => ({ ...one, synced: one.last_synced_at && ago(one.last_synced_at, at) })) };
  const make = (state: ConnectionState, problem: string | null = null) => card('calendar', state, { facts, problem, page: shown });
  if (page.sign_in_trouble) return make('problem', page.sign_in_trouble);
  if (page.calendars.length === 0) return make('waiting');
  if (page.calendars.every((one) => one.paused)) return make('problem', 'Every calendar is paused, so nothing new comes in. Resume it on the Calendar desk.');
  const broken = page.calendars.some((one) => !one.paused && (one.trouble || (one.last_synced_at && one.stale))) || work?.state === 'disconnected';
  return make(broken ? 'problem' : 'live');
}

function envCalendar(db: DB, at: Date): Connection {
  if (isCalendarDemo(db)) return card('calendar', 'demo', { vars: calendarVars() });
  // Only feeds set in .env: a row left behind after its settings were removed is not a connection any more.
  const shown = viewFeeds(db, at.getTime()).filter((feed) => feedConfig(feed.id, db).configured);
  const wall = wallConfig();
  // With no Google account the wall saves new events in the house itself, and needs no wall token.
  const wallFact = { label: 'Wall adds', value: isStandaloneCalendar(db) ? `Saved in ${houseWords(db).house.name}`
    : !wall.refreshToken ? 'Not set up' : addsAllowed(db) ? `On · ${wall.account ?? 'no account named'}` : 'Off' };
  if (shown.length === 0) return card('calendar', 'off', { facts: [wallFact], vars: calendarVars() });
  const facts = shown.map((feed) => {
    const account = feed.account_email ?? 'no account yet';
    const state = feed.state === 'connected' ? `synced ${ago(feed.last_synced_at, at)}`
      : feed.state === 'disconnected' ? 'disconnected' : feed.state === 'paused' ? 'paused' : 'not connected yet';
    return { label: `${feed.label} feed`, value: `${account} · ${state}` };
  });
  const broken = shown.find((feed) => feed.state === 'disconnected' || (feed.state === 'connected' && feed.stale) || feed.state === 'not_connected');
  if (!broken && shown.every((feed) => feed.state === 'paused')) {
    return card('calendar', 'problem', { facts: [...facts, wallFact], problem: 'Every feed is paused, so nothing new comes in. Resume it on the Calendar desk.', vars: calendarVars() });
  }
  if (!broken) return card('calendar', 'live', { facts: [...facts, wallFact] });
  const problem = broken.last_error
    ?? (broken.state === 'not_connected' ? `The ${broken.label} feed is set in .env but has not connected yet.` : `The ${broken.label} feed has not synced in over 2 hours.`);
  return card('calendar', 'problem', { facts: [...facts, wallFact], problem, vars: calendarVars() });
}

/** What each server last answered, by server id and the address it was asked at. */
type Trouble = 'offline' | 'refused' | 'other';
type Answer = { problem: string; trouble: Trouble } | null;
const immichAnswers = new Map<string, { at: number; base: string; answer: Answer }>();
/** What each person's Vikunja last answered, and the address it was asked at. */
const vikunjaAnswers = new Map<string, { at: number; base: string; answer: Answer }>();
/** What the AI helper last answered; `asked` is the setup it was asked for. */
let aiAnswer: { at: number; asked: string; answer: Answer } | null = null;
/** Forget the last Immich, Vikunja and AI helper answers (tests). */
export function resetConnectionsCache(): void { immichAnswers.clear(); vikunjaAnswers.clear(); aiAnswer = null; }
/** Forget what the AI helper last answered: it was set up again, or is gone. */
export function forgetAiAnswer(): void { aiAnswer = null; }
/** Forget what one person's Vikunja last answered: its address, token or account changed, or it is gone. */
export function forgetVikunjaAnswer(user: string): void { vikunjaAnswers.delete(user); }
/** Forget what one server last answered: its key, address or name changed, or it is gone, so the next read asks again. */
export function forgetImmichAnswer(id: string): void { immichAnswers.delete(id); }

function troubleOf(error: unknown): Trouble {
  const status = error instanceof ImmichError ? error.status : null;
  return status === null ? 'offline' : status === 401 || status === 403 ? 'refused' : 'other';
}

/** An Immich failure in the house's words. Never the key: an ImmichError names a status and a path only. */
function immichProblem(error: unknown, envNamed: boolean): string {
  const status = error instanceof ImmichError ? error.status : null;
  return status === null ? 'Immich could not be reached. The server may be off, or the address may be wrong.'
    : status >= 200 && status < 300 ? `That address answered, but not as Immich.${envNamed ? ' Check BURROW_IMMICH_URL.' : ' Check the address.'}`
    : status === 401 || status === 403 ? `Immich answered ${status}: the API key was refused. It may have been deleted or lost a permission.`
    : `Immich answered ${status}.`;
}

async function probe(deps: ConnectionDeps, server: ImmichServer, at: Date, fresh: boolean): Promise<Answer> {
  const last = immichAnswers.get(server.id);
  if (!fresh && last && last.base === server.base && at.getTime() - last.at < IMMICH_PROBE_TTL_MS) return last.answer;
  let answer: Answer = null;
  try {
    await deps.probeImmich(server);
  } catch (error) {
    answer = { problem: immichProblem(error, server.source === 'env'), trouble: troubleOf(error) };
  }
  immichAnswers.set(server.id, { at: at.getTime(), base: server.base, answer });
  return answer;
}

const UNREADABLE = 'Key can\'t be read, enter it again.';
const NO_KEY = 'No key is saved for this server, enter it again.';
const pastCap = (db: DB) => `${houseWords(db).house.name} reads up to ${MAX_SERVERS} Immich servers, so this one is not read.`;

/**
 * One Immich card per server: the `.env` one first, then the page's. With none at all, the one card of before (demo,
 * not set up, or half set in `.env`). A page server's identity and key problem come from its row, not the sync state:
 * a server whose key cannot be read is not in the sync at all.
 */
async function immichCards(db: DB, deps: ConnectionDeps, at: Date, fresh: boolean): Promise<Connection[]> {
  const names = vars('BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY');
  const envAddress = addressOf(process.env.BURROW_IMMICH_URL);
  const rows = serverRows(db);
  const cfg = immichConfig();
  const out: Promise<Connection>[] = [];
  if (!cfg) {
    const facts = [addressFact(envAddress)];
    if (names.some((v) => v.set)) {
      out.push(Promise.resolve(card('immich', 'problem', { address: envAddress, facts, problem: 'Both BURROW_IMMICH_URL and BURROW_IMMICH_KEY are needed.', vars: names })));
    } else if (rows.length === 0) {
      out.push(Promise.resolve(card('immich', isPensieveDemo(db) ? 'demo' : 'off', { address: envAddress, facts, vars: names })));
    }
  }
  const readable = await immichServers(db);
  const byId = new Map(readable.map((s) => [s.id, s]));
  const synced = new Map(serverSyncState(db).map((s) => [s.server, s]));
  const peopleErrors = serverPeopleErrors(db);
  const lastSync = (id: string) => {
    const asOf = synced.get(id)?.asOf ?? null;
    return asOf ? ago(asOf, at) : 'Never';
  };
  const reach = async (server: ImmichServer, address: string | null): Promise<Connection> => {
    const identity = { id: server.id, name: server.name, source: server.source, problem: null,
      ...(server.source === 'env' ? { settings: ['BURROW_IMMICH_NAME', 'BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY'] } : {}) };
    const facts = [addressFact(address), { label: 'Last sync', value: lastSync(server.id) }];
    const answered = await probe(deps, server, at, fresh);
    const state = synced.get(server.id);
    const syncError = state?.error ?? peopleErrors.get(server.id) ?? null;
    const envVars = server.source === 'env' ? names : [];
    if (answered) {
      const words = answered.trouble === 'offline' && state?.asOf
        ? `Immich isn't answering. Showing the last photos it sent, from ${ago(state.asOf, at)}.` : answered.problem;
      return card('immich', 'problem', { address, facts, problem: words, vars: envVars, server: { ...identity, trouble: answered.trouble } });
    }
    if (syncError) {
      return card('immich', 'problem', { address, facts, problem: `The last sync did not finish: ${syncError}`, vars: envVars, server: { ...identity, trouble: 'other' } });
    }
    return card('immich', 'live', { address, facts, server: identity });
  };
  const env = byId.get(PRIMARY_SERVER);
  if (env) out.push(reach(env, envAddress));
  // The page's rows past the cap are not read, as immichServers cuts them.
  const room = MAX_SERVERS - (cfg ? 1 : 0);
  rows.forEach((r, i) => {
    // A page server's address is kept already checked (no user, password, query or fragment), path and all: the
    // edit form starts from it.
    const address = r.url;
    const server = byId.get(r.id);
    const base = { id: r.id, name: r.name, source: 'page' as const };
    if (i >= room) {
      out.push(Promise.resolve(card('immich', 'problem', { address, facts: [addressFact(address)], problem: pastCap(db), server: { ...base, problem: null } })));
      return;
    }
    if (!server) {
      // Left out for its key: no row, or one that will not open (a key check that matches over a damaged ciphertext too).
      const problem = r.problem === 'no_key' ? 'no_key' : 'unreadable';
      const facts = [addressFact(address), { label: 'Last sync', value: problem === 'no_key' ? 'Not until a key is entered' : 'Not since the key changed' }];
      out.push(Promise.resolve(card('immich', 'problem', { address, facts, problem: problem === 'no_key' ? NO_KEY : UNREADABLE, server: { ...base, problem } })));
      return;
    }
    out.push(reach(server, address));
  });
  return Promise.all(out);
}

export type ImmichTest =
  | { ok: true; version: string; albums: number; tags: number | null; people: number }
  | { ok: false; problem: string };

/**
 * Test asks one server for its version, albums, tags and people with the address entered, before anything is saved.
 * With no key it uses the stored key of `server`, and then only at that server's own host: a stored key is never
 * sent to a host a parent has just typed. Writes nothing.
 */
export async function testImmich(db: DB, input: { url: unknown; key?: unknown; server?: unknown }): Promise<ImmichTest> {
  const url = cleanUrl(input.url);
  let key: string;
  if (input.key !== undefined) {
    key = cleanKey(input.key);
  } else {
    const id = serverParam(input.server);
    if (!id) throw badRequest('enter the Immich API key');
    const stored = id === PRIMARY_SERVER ? (process.env.BURROW_IMMICH_URL ?? '').trim() : serverRows(db).find((r) => r.id === id)?.url;
    if (!stored || (id === PRIMARY_SERVER && !immichConfig())) throw notFound('no such server');
    // Scheme, host and port: a stored key is not sent to another host, nor to its own host over plain http.
    if (new URL(url).origin !== new URL(stored).origin) throw badRequest('Enter the key again to test a new address.');
    const server = await serverById(db, id);
    if (!server) {
      const row = serverRows(db).find((r) => r.id === id);
      // Inside the cap with no key problem on its row is a key that will not open (a damaged ciphertext).
      const problem = row?.problem === 'no_key' ? NO_KEY : !row || row.problem === 'unreadable' || registeredIds(db).includes(id) ? UNREADABLE : pastCap(db);
      return { ok: false, problem };
    }
    // Again against the address read with the key: the server may have moved while its key was opened.
    if (new URL(url).origin !== new URL(server.base).origin) throw badRequest('Enter the key again to test a new address.');
    key = server.key;
  }
  const cfg: ImmichConfig = { base: url.endsWith('/api') ? url : `${url}/api`, key };
  const signal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  try {
    const [version, albums, tags, people] = await Promise.all([
      serverVersion(cfg, signal), listAlbums(cfg, signal), listTags(cfg, signal), listPeople(cfg, signal),
    ]);
    return { ok: true, version: `${version.major}.${version.minor}.${version.patch}`, albums: albums.length, tags: tags ? tags.length : null, people: people.length };
  } catch (error) {
    return { ok: false, problem: immichProblem(error, false) };
  }
}

/** The Add an Immich server line: whether keys can be sealed here and whether there is room for another. */
export function immichSetup(db: DB): ImmichSetup {
  const ready = secretsReady();
  const count = (immichConfig() ? 1 : 0) + serverRows(db).length;
  return { secretsReady: ready, secretKeySet: env('BURROW_SECRET_KEY') !== '', canAdd: ready && count < MAX_SERVERS, max: MAX_SERVERS };
}

/** Where the wall's and the slips' weather comes from, or what to do when it comes from nowhere. */
function weatherFact(house: House, at: Date): ConnectionFact {
  const label = 'Weather';
  const named = env('BURROW_WEATHER_ENTITY');
  const all = houseWeather(house);
  if (named && !weatherEntity()) return { label, value: named.toLowerCase() === 'off' ? 'Off' : 'BURROW_WEATHER_ENTITY is not a weather entity' };
  if (named && !all.includes(named)) return { label, value: `Home Assistant has no ${named}` };
  const entity = named || foundWeather(house);
  if (!entity) return { label, value: all.length ? `Set BURROW_WEATHER_ENTITY to one of: ${all.join(', ')}` : 'Home Assistant has no weather service' };
  const standing = forecastStanding(house, entity);
  if (!standing) return { label, value: entity };
  return { label, value: `${entity} · ${standing.ok ? `forecast read ${ago(standing.fetched_at, at)}` : 'the last forecast read failed'}` };
}

/** The weather's own card: the place asked about when Home Assistant gives no forecast (server/weather-place.ts). */
async function weatherCard(db: DB, house: House | undefined, at: Date): Promise<Connection> {
  const place = weatherPlace(db);
  // Opening the page reads what is due, so the card says how it stands now.
  if (place) await forecastReady(db, at);
  const named = weatherEntity();
  const entity = house && (named ?? (env('BURROW_WEATHER_ENTITY') ? null : foundWeather(house)));
  const from_house = !!(house && entity && forecastStanding(house, entity)?.ok);
  const weather = { place: place?.name ?? null, from_house };
  const facts: ConnectionFact[] = place ? [{ label: 'Place', value: place.name }] : [];
  if (from_house) {
    facts.push({ label: 'Source', value: 'Home Assistant' }, { label: 'Forecast', value: `Read ${ago(forecastStanding(house, entity!)!.fetched_at, at)}` });
    return card('weather', 'live', { facts, weather });
  }
  if (!place) return card('weather', isMapDemo() ? 'demo' : 'off', { facts, weather });
  facts.push({ label: 'Source', value: 'Open-Meteo' });
  const standing = placeStanding(db, place);
  if (standing?.fetched_at) facts.push({ label: 'Forecast', value: `Read ${ago(standing.fetched_at, at)}` });
  const sky = panelWeather(db, undefined, at);
  const today = sky?.forecast.find((one) => one.day === dayOf(at.getTime()));
  const degrees = (n: number | null) => (n === null ? '--' : String(Math.round(n)));
  if (today) facts.push({ label: 'Today', value: `${skyWord(today.condition) ?? 'No sky given'}, ${degrees(today.high)} / ${degrees(today.low)} \u00b0${place.unit}` });
  return standing?.ok ? card('weather', 'live', { facts, weather })
    : card('weather', 'problem', { facts, weather, problem: `${placeProblem(standing?.refused ?? null)} The planner also asks again by itself.` });
}

async function homeAssistant(db: DB, deps: ConnectionDeps, at: Date): Promise<{ card: Connection; client: House | undefined }> {
  const rawUrl = env('BURROW_HASS_URL') || env('BURROW_HA_URL');
  const rawToken = env('BURROW_HASS_TOKEN') || env('BURROW_HA_TOKEN');
  // The older BURROW_HA_* names still work, so either spelling counts as set.
  const names = [{ name: 'BURROW_HASS_URL', set: rawUrl !== '' }, { name: 'BURROW_HASS_TOKEN', set: rawToken !== '' }];
  const address = addressOf(rawUrl);
  const facts = [addressFact(address)];
  if (!rawUrl && !rawToken) {
    return { card: card('home-assistant', isMapDemo() ? 'demo' : 'off', { facts, vars: names }), client: undefined };
  }
  if (!rawUrl || !rawToken) {
    return { card: card('home-assistant', 'problem', { address, facts, problem: 'Both BURROW_HASS_URL and BURROW_HASS_TOKEN are needed.', vars: names }), client: undefined };
  }
  let client: House | undefined;
  try {
    client = await deps.homeAssistant();
  } catch (error) {
    const words = error instanceof Error ? error.message : 'Home Assistant could not be started.';
    return { card: card('home-assistant', 'problem', { address, facts, problem: words, vars: names }), client: undefined };
  }
  const sync = client?.getSync() ?? { mode: 'offline', fresh: false, last_success: null };
  const heard = `last heard ${ago(sync.last_success, at)}`;
  if (sync.mode === 'offline' || !sync.fresh) {
    facts.push({ label: 'Connection', value: `Not answering · ${heard}` });
    return { card: card('home-assistant', 'problem', { address, facts, problem: 'Home Assistant is not answering. It may be restarting, or the token may have been revoked.', vars: names }), client };
  }
  facts.push({ label: 'Connection', value: `${sync.mode === 'push' ? 'Live updates' : 'Checking every 15 s'} · ${heard}` });
  if (client) facts.push(weatherFact(client, at));
  const samples = savedSampleDevices(db, client);
  return { card: { ...card('home-assistant', 'live', { address, facts }), ...(samples.length ? { samples } : {}) }, client };
}

const MUSIC_VARS = ['BURROW_MUSIC_ASSISTANT_URL', 'BURROW_MUSIC_ASSISTANT_TOKEN', 'BURROW_MUSIC_ASSISTANT_ENTRY', 'BURROW_MUSIC_ASSISTANT_PROVIDER', 'BURROW_SONOS_INDEPENDENT_VERIFIED'];

/**
 * The Music screen plays and browses through Home Assistant's Music Assistant service (with its own defaults for the
 * entry and provider), so music is live while Home Assistant answers. Starting music from the Map also needs the item
 * resolver and the speaker house test; its own check is shown as a fact, never as the card's state.
 */
async function music(deps: ConnectionDeps, client: { getSync(): HASync } | undefined, house: ConnectionState): Promise<Connection> {
  const names = vars(...MUSIC_VARS);
  const address = addressOf(process.env.BURROW_MUSIC_ASSISTANT_URL);
  const facts = [addressFact(address)];
  if (isMusicDemo()) return card('music', 'demo', { address, facts, vars: names });
  if (house === 'off' || house === 'demo') return card('music', 'off', { address, facts, vars: names });
  if (!client?.getSync().fresh) {
    return card('music', 'problem', { address, facts, problem: 'Music plays through Home Assistant, which is not answering.', vars: names });
  }
  const map = musicSetupMessage(client);
  facts.push({ label: 'Map playback', value: map ?? 'Ready' });
  // A fresh Home Assistant does not prove its Music Assistant integration is there: ask it for one playlist.
  try {
    await deps.probeMusic();
  } catch {
    return card('music', 'problem', { address, facts, problem: 'Home Assistant answers, but its Music Assistant integration did not. Check that it is installed and running in Home Assistant.', vars: names });
  }
  // Until the Map can play, show the settings its message points at.
  return card('music', 'live', { address, facts, vars: map ? names : [] });
}

/**
 * A helper reader that gives up, for everyone together, at HELPER_DEADLINE_MS: past it each read is no answer, and
 * the person's fallback time stands in, as it would for a print.
 */
function boundedReader(read: HelperReader): HelperReader {
  const deadline = Date.now() + HELPER_DEADLINE_MS;
  return async (entityId) => {
    const left = deadline - Date.now();
    if (left <= 0) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), left); });
    try {
      return await Promise.race([read(entityId).catch(() => undefined), late]);
    } finally {
      clearTimeout(timer);
    }
  };
}
const noAnswer: HelperReader = async () => undefined;

async function printer(db: DB, deps: ConnectionDeps, at: Date, houseLive: boolean): Promise<Connection> {
  const names = new Map(family(db).map((p) => [p.id, p.name]));
  const nameOf = (id: string) => names.get(id) ?? 'Someone';
  const slipOf = (job: PrintJob, person: (name: string) => string) => (job.reason === 'grocery' ? 'the grocery list' : person(nameOf(job.user_id)));
  // Home Assistant is asked for print times only while it answers, and never for longer than HELPER_DEADLINE_MS.
  const times = await printTimes(db, houseLive ? boundedReader(deps.readHelper) : noAnswer);
  const on = printPeople(db).filter((p) => p.enabled && names.has(p.user_id));
  const slips = on.map((p) => {
    const time = times.get(p.user_id);
    return time ? `${nameOf(p.user_id)} ${time.time}${time.from === 'home-assistant' ? ' (from HA)' : ''}` : nameOf(p.user_id);
  });
  const pending = pendingJobs(db);
  const last = lastPrinted(db);
  const facts: ConnectionFact[] = [{ label: 'Daily slips', value: slips.length ? slips.join(' · ') : 'Off for everyone' }];
  if (pending.length) {
    const oldest = pending[0]!;
    facts.push({ label: 'Waiting', value: `${pending.length} ${pending.length === 1 ? 'slip' : 'slips'} · ${slipOf(oldest, (name) => `${name}'s day`)}, asked ${ago(oldest.requested_at, at)}` });
  }
  facts.push({ label: 'Last printed', value: last?.printed_at ? `${when(last.printed_at, at)} · ${slipOf(last, (name) => name)}` : 'Nothing in the last 2 days' });
  const stuck = pending.some((job) => at.getTime() - Date.parse(job.requested_at) > CLAIM_TIMEOUT_MS);
  // Nothing printed in two days and nothing on its way: no printer has shown it is there, whoever is switched on.
  const state: ConnectionState = stuck ? 'waiting' : !last && pending.length === 0 ? 'off' : 'live';
  return card('printer', state, { facts });
}

function tasks(db: DB, at: Date): Connection {
  const count = tasksIn(db).filter((t) => !t.archived_at && !isProvidedHabit(t.id)).length;
  const earners = family(db).filter((p) => earnsKoin(db, p.id)).map((p) => p.name);
  const asks = parentAsks(db, at.getTime()).waiting.length;
  const facts: ConnectionFact[] = [
    { label: 'Tasks', value: count ? String(count) : 'None yet' },
    { label: 'Earning Koin', value: earners.length ? earners.join(', ') : 'Nobody yet' },
  ];
  if (asks) facts.push({ label: 'Waiting asks', value: String(asks) });
  return card('tasks', 'house', { facts });
}

const AI_KEY_GONE = 'No key is saved for Claude. Enter it again.';
const AI_KEY_UNREADABLE = 'The key can\'t be read, because BURROW_SECRET_KEY changed. Enter it again.';

/** When the helper last wrote something since it was set up as it is now. */
function lastAiAnswer(db: DB, since: string): string | null {
  return db.query<{ at: string }, [string]>("SELECT at FROM audit_log WHERE action IN ('ai.questions.ok', 'ai.summary.ok') AND at >= ? ORDER BY at DESC LIMIT 1").get(since)?.at ?? null;
}

/** The AI helper: the one set up here, else a Claude key in `.env`, which still writes the study questions. */
async function ai(db: DB, deps: ConnectionDeps, at: Date, fresh: boolean): Promise<Connection> {
  const helper = aiHelper(db);
  const key_saved = claudeKeyProblem(db) === null;
  const key = envClaudeKey();
  if (!helper && !key) return card('ai', 'off', { ai: { source: null, provider: null, model: null, uses: null, key_saved, needs_key: false } });
  const provider = helper?.provider ?? 'claude';
  const local = helper !== null && helper.provider !== 'claude';
  const last = lastAiAnswer(db, helper?.set_at ?? '');
  const facts: ConnectionFact[] = [
    { label: 'AI', value: HELPER_NAME[provider] },
    ...(local ? [addressFact(helper.url), { label: 'Model', value: helper.model! }] : []),
    ...(helper ? [] : [{ label: 'Key', value: 'Set in .env, for study questions' }]),
    { label: 'Last answer', value: last ? when(last, at) : 'None yet' },
  ];
  const about = { source: helper ? 'page' as const : 'env' as const, provider, model: helper?.model ?? null, uses: helper?.uses ?? null, key_saved };
  const make = (state: ConnectionState, problem: string | null, needs_key: boolean) =>
    card('ai', state, { address: helper?.url ?? null, facts, problem, vars: helper ? [] : vars('BURROW_ANTHROPIC_KEY'), ai: { ...about, needs_key } });
  const writer = helper ? await helperWriter(db, helper) : { kind: 'claude' as const, key };
  if (writer.kind === 'none') return make('problem', claudeKeyProblem(db) === 'no_key' ? AI_KEY_GONE : AI_KEY_UNREADABLE, true);
  const answer = await probeAi(deps, provider, writer, helper, at, fresh);
  return make(answer ? 'problem' : 'live', answer?.problem ?? null, provider === 'claude' && answer?.trouble === 'refused');
}

async function probeAi(deps: ConnectionDeps, provider: HelperProvider, writer: Writer, helper: AiHelper | null, at: Date, fresh: boolean): Promise<Answer> {
  const asked = helper ? `page ${helper.set_at}` : 'env';
  if (!fresh && aiAnswer?.asked === asked && at.getTime() - aiAnswer.at < IMMICH_PROBE_TTL_MS) return aiAnswer.answer;
  let answer: Answer = null;
  try {
    const problem = await deps.probeAi(writer);
    if (problem) answer = { problem, trouble: 'other' };
  } catch (error) {
    answer = { problem: helperProblem(provider, error), trouble: needsKey(error) ? 'refused' : 'other' };
  }
  aiAnswer = { at: at.getTime(), asked, answer };
  return answer;
}

const TOKEN_GONE = 'No token is saved for this connection. Enter it again.';
const TOKEN_UNREADABLE = 'The token can\'t be read, because BURROW_SECRET_KEY changed. Enter it again.';

/** One card per adult, in the family's order, then any connection left by someone who is no longer an adult here. */
async function vikunjaCards(db: DB, deps: ConnectionDeps, at: Date, fresh: boolean): Promise<Connection[]> {
  const rows = new Map(vikunjaRows(db).map((r) => [r.user_id, r]));
  const people = family(db).filter((p) => isAdult(db, p.id) || rows.has(p.id));
  return Promise.all(people.map(async (person): Promise<Connection> => {
    const r = rows.get(person.id);
    const whose = { user_id: person.id, name: person.name, connected: !!r, suggested: null, needs_token: false };
    if (!r) {
      const other = people.find((p) => rows.has(p.id));
      return card('vikunja', 'off', { vikunja: { ...whose, suggested: other ? { url: rows.get(other.id)!.url, from: other.name } : null } });
    }
    const status = syncStatus(db, person.id);
    const facts = [...vikunjaFacts(r), ...(r.projects.length ? syncFacts(db, r, status?.at ?? null, at) : [])];
    const failed = (problem: string, trouble: Trouble, needs_token: boolean) =>
      card('vikunja', 'problem', { address: r.url, facts, problem, vikunja: { ...whose, needs_token, trouble } });
    if (r.problem) return failed(r.problem === 'no_token' ? TOKEN_GONE : TOKEN_UNREADABLE, 'refused', true);
    const answer = await probeVikunja(db, deps, r, at, fresh);
    if (answer) return failed(answer.problem, answer.trouble, answer.trouble === 'refused');
    // Vikunja answers now, but the last round found something of its own wrong: a project gone, or an error.
    if (status?.trouble === 'other' && status.problem) return failed(status.problem, 'other', false);
    return card('vikunja', r.projects.length ? 'live' : 'waiting', { address: r.url, facts, vikunja: whose });
  }));
}

function vikunjaFacts(r: VikunjaRow): ConnectionFact[] {
  const target = r.projects.find((p) => p.id === r.new_project);
  return [
    addressFact(r.url),
    { label: 'Account', value: r.account },
    { label: 'Shows', value: r.projects.length ? r.projects.map((p) => p.title).join(', ') : 'Nothing until you choose projects' },
    ...(r.projects.length ? [{ label: 'New tasks go to', value: target?.title ?? 'Nowhere, these projects are read only' }] : []),
  ];
}

function syncFacts(db: DB, r: VikunjaRow, last: string | null, at: Date): ConnectionFact[] {
  const waiting = waitingFor(db, r);
  return [
    { label: 'Last sync', value: last ? ago(last, at) : 'Not since the server started' },
    { label: 'Waiting', value: waiting ? `${waiting} ${waiting === 1 ? 'change' : 'changes'} to send` : 'Nothing' },
  ];
}

async function probeVikunja(db: DB, deps: ConnectionDeps, r: VikunjaRow, at: Date, fresh: boolean): Promise<Answer> {
  const last = vikunjaAnswers.get(r.user_id);
  if (!fresh && last && last.base === r.url && at.getTime() - last.at < IMMICH_PROBE_TTL_MS) return last.answer;
  const cfg = await openConnection(db, r.user_id);
  // A key check that matches over a damaged ciphertext: the token is there and will not open.
  if (!cfg) return { problem: TOKEN_UNREADABLE, trouble: 'refused' };
  let answer: Answer = null;
  try {
    await deps.probeVikunja(cfg);
  } catch (error) {
    answer = { problem: vikunjaProblem(error), trouble: troubleWith(error) };
  }
  vikunjaAnswers.set(r.user_id, { at: at.getTime(), base: r.url, answer });
  return answer;
}

/** The Connections tab's one read. `fresh` asks Immich again even inside IMMICH_PROBE_TTL_MS. */
export async function connectionsOverview(
  db: DB,
  actor: Actor,
  deps: ConnectionDeps = DEFAULT_DEPS,
  { fresh = false, at = new Date() }: { fresh?: boolean; at?: Date } = {},
): Promise<ConnectionsOverview> {
  // Immich runs beside Home Assistant; music and the printer lean on Home Assistant's answer and start the moment it
  // comes, side by side, without waiting on Immich. The worst case is two 5 s waits (requestTimeoutSeconds allows 25 s).
  const houseSide = homeAssistant(db, deps, at).then(async (house) => {
    const [sky, tunes, slips] = await Promise.all([weatherCard(db, house.client, at), music(deps, house.client, house.card.state), printer(db, deps, at, house.card.state === 'live')]);
    return { house, sky, tunes, slips };
  });
  const [dates, photos, { house, sky, tunes, slips }, lists, helper] = await Promise.all([
    calendar(db, at), immichCards(db, deps, at, fresh), houseSide, vikunjaCards(db, deps, at, fresh), ai(db, deps, at, fresh),
  ]);
  return {
    checked_at: at.toISOString(),
    me: actor.kind === 'user' ? { user_id: actor.user.id, name: actor.user.name } : null,
    connections: [dates, ...photos, house.card, sky, tunes, slips, helper, tasks(db, at), ...lists],
    immichSetup: immichSetup(db),
  };
}
