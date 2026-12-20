/**
 * THE KEEPER'S DESK — Connections (spec docs/superpowers/specs/2026-12-20-connections-tab-design.md).
 *
 * One read of how each outside connection, and the two in-app systems the house leans on, stand right now: live,
 * demo, not set up, a problem, or (the printer) a slip left waiting. Everything here is read from what The Burrow
 * already keeps, or asked of the connection as the tab is read. Nothing is stored and nothing is written.
 *
 * It never returns a key, a token or any other value from `.env`: only each variable's name and whether it is set,
 * and an address cut down to its scheme, host and port, so a secret written into a URL cannot show.
 */
import type { DB } from './db.ts';
import type { Actor } from './auth.ts';
import { isCalendarDemo, isMapDemo, isMusicDemo, isPensieveDemo } from './demo/index.ts';
import { sharedHomeAssistant, type HASync } from './ha.ts';
import { feedConfig, viewFeeds, wallConfig } from './modules/calendar/feeds.ts';
import { addsAllowed } from './modules/calendar/write/store.ts';
import { isStandaloneCalendar } from './modules/calendar/write/add.ts';
import { clockLabel, dayOf } from './modules/calendar/time.ts';
import { musicSetupMessage } from './modules/map/music.ts';
import { musicLibraryAnswers } from './modules/music/catalogue.ts';
import { immichConfig, ImmichError, timelineBuckets, type ImmichConfig } from './modules/pensieve/immich.ts';
import { family, tasksIn } from './modules/tasks/model.ts';
import { earnsKoin } from './modules/tasks/koin-pay.ts';
import { parentAsks } from './modules/tasks/koin-shop.ts';
import { isProvidedHabit } from './daily-habits.ts';
import { CLAIM_TIMEOUT_MS, lastPrinted, pendingJobs, printPeople } from './printer/store.ts';
import { homeAssistantHelper, printTimes, type HelperReader } from './printer/schedule.ts';

export type ConnectionId = 'calendar' | 'immich' | 'home-assistant' | 'music' | 'printer' | 'tasks';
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
};
export type ConnectionsOverview = {
  checked_at: string;
  /** The person signed in, for Print my day; null for an agent key. */
  me: { user_id: string; name: string } | null;
  connections: Connection[];
};

/** The outside calls, injected so tests run with no network. */
export type ConnectionDeps = {
  probeImmich: (cfg: ImmichConfig) => Promise<void>;
  homeAssistant: () => Promise<{ getSync(): HASync } | undefined>;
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

const CALENDAR_VARS = ['BURROW_CAL_CLIENT_ID', 'BURROW_CAL_CLIENT_SECRET', 'BURROW_CAL_FAMILY_REFRESH_TOKEN',
  'BURROW_CAL_FAMILY_CALENDAR_ID', 'BURROW_CAL_WORK_REFRESH_TOKEN', 'BURROW_CAL_WALL_REFRESH_TOKEN'];

function calendar(db: DB, at: Date): Connection {
  if (isCalendarDemo(db)) return card('calendar', 'demo', { vars: vars(...CALENDAR_VARS) });
  // Only feeds set in .env: a row left behind after its settings were removed is not a connection any more.
  const shown = viewFeeds(db, at.getTime()).filter((feed) => feedConfig(feed.id).configured);
  const wall = wallConfig();
  // With no Google account the wall saves new events in The Burrow itself, and needs no wall token.
  const wallFact = { label: 'Wall adds', value: isStandaloneCalendar(db) ? 'Saved in The Burrow'
    : !wall.refreshToken ? 'Not set up' : addsAllowed(db) ? `On · ${wall.account ?? 'no account named'}` : 'Off' };
  if (shown.length === 0) return card('calendar', 'off', { facts: [wallFact], vars: vars(...CALENDAR_VARS) });
  const facts = shown.map((feed) => {
    const account = feed.account_email ?? 'no account yet';
    const state = feed.state === 'connected' ? `synced ${ago(feed.last_synced_at, at)}`
      : feed.state === 'disconnected' ? 'disconnected' : feed.state === 'paused' ? 'paused' : 'not connected yet';
    return { label: `${feed.label} feed`, value: `${account} · ${state}` };
  });
  const broken = shown.find((feed) => feed.state === 'disconnected' || (feed.state === 'connected' && feed.stale) || feed.state === 'not_connected');
  if (!broken && shown.every((feed) => feed.state === 'paused')) {
    return card('calendar', 'problem', { facts: [...facts, wallFact], problem: 'Every feed is paused, so nothing new comes in. Resume it on the Calendar desk.', vars: vars(...CALENDAR_VARS) });
  }
  if (!broken) return card('calendar', 'live', { facts: [...facts, wallFact] });
  const problem = broken.last_error
    ?? (broken.state === 'not_connected' ? `The ${broken.label} feed is set in .env but has not connected yet.` : `The ${broken.label} feed has not synced in over 2 hours.`);
  return card('calendar', 'problem', { facts: [...facts, wallFact], problem, vars: vars(...CALENDAR_VARS) });
}

let immichAnswer: { at: number; problem: string | null } | null = null;
/** Forget the last Immich answer (tests). */
export function resetConnectionsCache(): void { immichAnswer = null; }

async function immich(db: DB, deps: ConnectionDeps, at: Date, fresh: boolean): Promise<Connection> {
  const names = vars('BURROW_IMMICH_URL', 'BURROW_IMMICH_KEY');
  const address = addressOf(process.env.BURROW_IMMICH_URL);
  const facts = [addressFact(address)];
  const cfg = immichConfig();
  if (!cfg) {
    if (isPensieveDemo(db)) return card('immich', 'demo', { address, facts, vars: names });
    return names.some((v) => v.set)
      ? card('immich', 'problem', { address, facts, problem: 'Both BURROW_IMMICH_URL and BURROW_IMMICH_KEY are needed.', vars: names })
      : card('immich', 'off', { address, facts, vars: names });
  }
  if (fresh || !immichAnswer || at.getTime() - immichAnswer.at >= IMMICH_PROBE_TTL_MS) {
    let problem: string | null = null;
    try {
      await deps.probeImmich(cfg);
    } catch (error) {
      const status = error instanceof ImmichError ? error.status : null;
      problem = status === null ? 'Immich could not be reached. The server may be off, or the address may be wrong.'
        : status >= 200 && status < 300 ? 'That address answered, but not as Immich. Check BURROW_IMMICH_URL.'
        : status === 401 || status === 403 ? `Immich answered ${status}: the API key was refused. It may have been deleted or lost a permission.`
        : `Immich answered ${status}.`;
    }
    immichAnswer = { at: at.getTime(), problem };
  }
  return immichAnswer.problem
    ? card('immich', 'problem', { address, facts, problem: immichAnswer.problem, vars: names })
    : card('immich', 'live', { address, facts });
}

async function homeAssistant(deps: ConnectionDeps, at: Date): Promise<{ card: Connection; client: { getSync(): HASync } | undefined }> {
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
  let client: { getSync(): HASync } | undefined;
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
  return { card: card('home-assistant', 'live', { address, facts }), client };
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
    facts.push({ label: 'Waiting', value: `${pending.length} ${pending.length === 1 ? 'slip' : 'slips'} · ${nameOf(oldest.user_id)}'s day, asked ${ago(oldest.requested_at, at)}` });
  }
  facts.push({ label: 'Last printed', value: last?.printed_at ? `${when(last.printed_at, at)} · ${nameOf(last.user_id)}` : 'Nothing in the last 2 days' });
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

/** The Connections tab's one read. `fresh` asks Immich again even inside IMMICH_PROBE_TTL_MS. */
export async function connectionsOverview(
  db: DB,
  actor: Actor,
  deps: ConnectionDeps = DEFAULT_DEPS,
  { fresh = false, at = new Date() }: { fresh?: boolean; at?: Date } = {},
): Promise<ConnectionsOverview> {
  // Immich runs beside Home Assistant; music and the printer lean on Home Assistant's answer and start the moment it
  // comes, side by side, without waiting on Immich. The worst case is two 5 s waits (requestTimeoutSeconds allows 25 s).
  const houseSide = homeAssistant(deps, at).then(async (house) => {
    const [tunes, slips] = await Promise.all([music(deps, house.client, house.card.state), printer(db, deps, at, house.card.state === 'live')]);
    return { house, tunes, slips };
  });
  const [photos, { house, tunes, slips }] = await Promise.all([immich(db, deps, at, fresh), houseSide]);
  return {
    checked_at: at.toISOString(),
    me: actor.kind === 'user' ? { user_id: actor.user.id, name: actor.user.name } : null,
    connections: [calendar(db, at), photos, house.card, tunes, slips, tasks(db, at)],
  };
}
