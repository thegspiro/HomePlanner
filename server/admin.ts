import type { DB } from './db.ts';
import { audit, type AuditRow } from './audit.ts';
import {
  FAMILY_ONLY_MODULES,
  assertPassword,
  clearLockout,
  createUser,
  endSession,
  getUser,
  hashSecret,
  isLocked,
  listGrants,
  listSessions,
  listTokens,
  listUsers,
  mintableScopes,
  mintToken,
  revokeToken,
  sessionIdFor,
  setDisabled,
  setGrants,
  setSecret,
  updateUser,
  type Actor,
  type CreateUserInput,
  type User,
  type UserPatch,
} from './auth.ts';
import { aiImageUsage } from './ai.ts';
import { badRequest, forbidden, matchPath, notFound } from './lib/http.ts';
import { now } from './lib/ids.ts';
import { MODULES } from './modules/index.ts';
import { dayKey } from './modules/scriptorium/day.ts';
import { effort } from './modules/scriptorium/stats.ts';
import { houseSettings, houseSettingsPatch, setHouseSettings } from './house-settings.ts';
import { houseWords } from './lib/house-words.ts';
import { DEFAULT_PRINT_TIME, DEFAULT_SECTIONS, enqueue, pendingJobs, printPeople, printPerson, printPersonPatch, setPrintPerson } from './printer/store.ts';
import { dailySheet, gatherSheetReady } from './printer/sheet.ts';
import { findPlaces, placeChoice, placeProblem, placeQuery, PlaceRefusal, removeWeatherPlace, setWeatherPlace } from './weather-place.ts';
import { summariesOn, summaryNow, writeSummary } from './printer/summary.ts';
import { waitingNotes } from './printer/notes.ts';
import { receiptText } from './printer/receipt.ts';
import { dayOf, tz } from './modules/calendar/time.ts';
import { homeAssistantHelper, printTimes, type HelperReader } from './printer/schedule.ts';
import {
  calendarChoices, cancelSignIn, disconnect, finishSignIn, replaceAccount, saveChoices, startSignIn, startWallSignIn,
} from './modules/calendar/connect.ts';
import { helperChoice, helperModels, removeHelper, saveHelper, setHelperUses, testHelper } from './ai-check.ts';
import { connectionsOverview, forgetAiAnswer, forgetImmichAnswer, forgetVikunjaAnswer, immichSetup, testImmich } from './connections.ts';
import { forgetServerVerdicts } from './modules/pensieve/bytes.ts';
import { exactKeys } from './lib/restore.ts';
import { isAdult } from './modules/tasks/ahead.ts';
import { chooseProjects, connectVikunja, projectChoices, removeVikunja, testVikunja, vikunjaRow } from './modules/tasks/vikunja/connection.ts';
import { nudgeVikunja } from './modules/tasks/vikunja/sync.ts';
import { secretsReady } from './secrets.ts';
import {
  addServer, editServer, editServerWithKey, MAX_SERVERS, PRIMARY_SERVER, removeServer, replaceKey, serverParam, serverRows,
} from './modules/pensieve/servers.ts';

type BodyReader = <T>() => Promise<T>;

const SECRET_KEY_NEEDED = 'Set BURROW_SECRET_KEY in .env to add servers here.';

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Setting up a server is a parent's own act (the row names who set it): an agent key may read the tab, not change it. */
function personOnly(actor: Actor, what = 'Immich servers'): User {
  if (actor.kind !== 'user') throw forbidden(`a parent sets up ${what}`);
  return actor.user;
}

/** The adult a Vikunja connection belongs to. */
function adultId(db: DB, raw: string | undefined): string {
  if (!raw || !isAdult(db, raw)) throw notFound('no such person');
  return raw;
}

/** A Vikunja address, and a token when one was entered. */
function addressAndToken(sent: unknown): { url: unknown; token?: unknown } {
  if (!plainObject(sent) || !(exactKeys(sent, ['url']) || exactKeys(sent, ['url', 'token']))) throw badRequest('send url, and a token when it is new');
  return 'token' in sent ? { url: sent.url, token: sent.token } : { url: sent.url };
}

/** A page server's id from the URL; the `.env` server is changed in `.env`. */
function pageServerId(raw: string | undefined): string {
  const id = serverParam(raw);
  if (!id) throw notFound('no such server');
  if (id === PRIMARY_SERVER) throw badRequest('This server is set in .env.');
  return id;
}

/** An address's host (and port) alone, for an audit row. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

export type ActivityWeek = {
  start: string;
  reviews: number;
  minutes: number;
  letters: number;
  copywork: number;
  map: number;
  other: number;
};

export type ActivityPerson = {
  user_id: string;
  name: string;
  glyph: string;
  weeks: ActivityWeek[];
  totals: Omit<ActivityWeek, 'start'>;
  /** Prayer has a scalar tally and deliberately has no historical dates. */
  prayer_all_time: number;
};

export type ActivityOverview = {
  week_starts: string[];
  people: ActivityPerson[];
};

export type ActivityLogItem = {
  id: string;
  when: string;
  user_id: string;
  name: string;
  glyph: string;
  feature: 'memory' | 'letters' | 'copywork' | 'map' | 'other';
  what: string;
};

export type ActivityLogPage = {
  page: number;
  limit: number;
  has_more: boolean;
  items: ActivityLogItem[];
};

const EMPTY_COUNTS = {
  reviews: 0,
  minutes: 0,
  letters: 0,
  copywork: 0,
  map: 0,
  other: 0,
};

function weekStartForDay(familyDay: string): string {
  const noon = new Date(`${familyDay}T12:00:00.000Z`);
  noon.setUTCDate(noon.getUTCDate() - noon.getUTCDay());
  return noon.toISOString().slice(0, 10);
}

function familyWeekStart(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  return weekStartForDay(dayKey(date));
}

function eightWeekStarts(at: Date): string[] {
  const current = new Date(`${familyWeekStart(at)}T12:00:00.000Z`);
  return Array.from({ length: 8 }, (_, index) => {
    const start = new Date(current);
    start.setUTCDate(start.getUTCDate() - (7 - index) * 7);
    return start.toISOString().slice(0, 10);
  });
}

function ignoredAuditAction(action: string): boolean {
  return (
    action === 'scriptorium.review' ||
    action === 'owlery.letter.send' ||
    action.startsWith('zones.')
  );
}

/**
 * Eight weeks of attributable household activity.
 */
export function activityOverview(
  db: DB,
  at = new Date(),
  _viewerId?: string,
): ActivityOverview {
  const week_starts = eightWeekStarts(at);
  const includedWeeks = new Set(week_starts);
  const people = listUsers(db).map<ActivityPerson>((user) => ({
    user_id: user.id,
    name: user.name,
    glyph: user.glyph,
    weeks: week_starts.map((start) => ({ start, ...EMPTY_COUNTS })),
    totals: { ...EMPTY_COUNTS },
    prayer_all_time: 0,
  }));
  const byUser = new Map(people.map((person) => [person.user_id, person]));

  const weekFor = (userId: string, timestamp: string): ActivityWeek | null => {
    const person = byUser.get(userId);
    if (!person) return null;
    const start = familyWeekStart(timestamp);
    if (!includedWeeks.has(start)) return null;
    return person.weeks.find((week) => week.start === start) ?? null;
  };

  const reviews = db
    .query<{ user_id: string; reviewed_at: string }, []>(
      // Reads are not reviews: a rating of 0 is the verse shown whole with
      // nothing asked, and counting it would put a week of first sightings in
      // the same column as a week of recall.
      `SELECT user_id, reviewed_at
         FROM reviews
        WHERE undone_at IS NULL AND rating >= 1`,
    )
    .all();
  for (const row of reviews) {
    const week = weekFor(row.user_id, row.reviewed_at);
    if (!week) continue;
    week.reviews++;
  }
  // Normalize the helper's clock to UTC noon on the family date. Its daily
  // series steps in 24-hour increments; anchoring near local midnight would
  // otherwise skip spring-forward Sunday even though that day's reviews exist.
  const effortAt = new Date(`${dayKey(at)}T12:00:00.000Z`);
  for (const person of people) {
    for (const row of effort(db, person.user_id, 56, effortAt)) {
      const start = weekStartForDay(row.day);
      const week = person.weeks.find((candidate) => candidate.start === start);
      if (week) week.minutes += row.minutes;
    }
  }

  const letters = db
    .query<{ user_id: string; happened_at: string }, []>(
      'SELECT sender AS user_id, sent_at AS happened_at FROM owlery_letters',
    )
    .all();
  for (const row of letters) {
    const week = weekFor(row.user_id, row.happened_at);
    if (week) week.letters++;
  }

  const audits = db
    .query<{ user_id: string; at: string; action: string }, []>(
      `SELECT substr(actor, 6) AS user_id, at, action
         FROM audit_log
        WHERE actor LIKE 'user:%'`,
    )
    .all();
  for (const row of audits) {
    if (ignoredAuditAction(row.action)) continue;
    const week = weekFor(row.user_id, row.at);
    if (!week) continue;
    if (row.action.startsWith('map.')) week.map++;
    else week.other++;
  }

  for (const person of people) {
    for (const week of person.weeks) {
      week.minutes = Math.round(week.minutes * 100) / 100;
      person.totals.reviews += week.reviews;
      person.totals.minutes += week.minutes;
      person.totals.letters += week.letters;
      person.totals.copywork += week.copywork;
      person.totals.map += week.map;
      person.totals.other += week.other;
    }
    person.totals.minutes = Math.round(person.totals.minutes * 100) / 100;
  }

  return { week_starts, people };
}

export function activityForUser(db: DB, userId: string, at = new Date()): ActivityPerson {
  const person = activityOverview(db, at, userId).people.find(
    (candidate) => candidate.user_id === userId,
  );
  if (!person) throw notFound('no such person');
  return person;
}

function entityWords(target: string | null): string {
  if (!target) return 'house device';
  const [kind, ...parts] = target.split('.');
  const name = parts.join(' ').replaceAll('_', ' ').trim();
  return `${name || 'house'} ${kind === 'light' ? 'light' : 'device'}`;
}

function auditWords(action: string, target: string | null, houseName: string): string {
  if (action === 'map.toggle') return `toggled the ${entityWords(target)}`;
  if (action === 'map.media' || action === 'map.device') return `used the ${entityWords(target)}`;
  if (action === 'session.login') return 'signed in';
  if (action === 'session.logout') return 'signed out';
  if (action.startsWith('scriptorium.')) return 'made a change in The Remembrall';
  if (action.startsWith('owlery.')) return 'made a change in The Owlery';
  if (action.startsWith('ai.') || action.includes('illuminator')) return 'made an illustration';
  if (action.startsWith('admin.')) return "changed a setting on the Keeper's Desk";
  return `changed something in ${houseName}`;
}

/** A merged feed with no raw audit metadata. */
export function activityLog(
  db: DB,
  options: { page?: number; limit?: number } = {},
): ActivityLogPage {
  const page = options.page ?? 1;
  const limit = options.limit ?? 50;
  if (!Number.isSafeInteger(page) || page < 1) throw badRequest('page must be a positive number');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw badRequest('limit must be between 1 and 100');
  }

  const items: ActivityLogItem[] = [];
  const houseName = houseWords(db).house.name;
  const reviews = db
    // guests: Keeper-only route: administrative records and identity management
    .query<
      { id: number; when: string; user_id: string; name: string; glyph: string },
      []
    >(
      // Same reason as the weekly count: "studied a memory card" is a claim
      // about recall, and a read-through is not one.
      `SELECT r.id, r.reviewed_at AS 'when', r.user_id, u.name, u.glyph
         FROM reviews r
         JOIN users u ON u.id = r.user_id
        WHERE r.undone_at IS NULL AND r.rating >= 1`,
    )
    .all();
  items.push(
    ...reviews.map((row) => ({
      ...row,
      id: `review:${row.id}`,
      feature: 'memory' as const,
      what: 'studied a memory card',
    })),
  );

  const letters = db
    // guests: Keeper-only route: administrative records and identity management
    .query<{ id: string; when: string; user_id: string; name: string; glyph: string }, []>(
      `SELECT l.id, l.sent_at AS 'when', l.sender AS user_id, u.name, u.glyph
         FROM owlery_letters l
         JOIN users u ON u.id = l.sender`,
    )
    .all();
  items.push(
    ...letters.map((row) => ({
      ...row,
      id: `letter:${row.id}`,
      feature: 'letters' as const,
      what: 'sent a letter',
    })),
  );

  const audits = db
    // guests: Keeper-only route: administrative records and identity management
    .query<
      {
        id: number;
        when: string;
        user_id: string;
        name: string;
        glyph: string;
        action: string;
        target: string | null;
      },
      []
    >(
      `SELECT a.id, a.at AS 'when', substr(a.actor, 6) AS user_id,
              u.name, u.glyph, a.action, a.target
         FROM audit_log a
         JOIN users u ON u.id = substr(a.actor, 6)
        WHERE a.actor LIKE 'user:%'`,
    )
    .all();
  items.push(
    ...audits
      .filter((row) => !ignoredAuditAction(row.action))
      .map((row) => ({
        id: `audit:${row.id}`,
        when: row.when,
        user_id: row.user_id,
        name: row.name,
        glyph: row.glyph,
        feature: row.action.startsWith('map.') ? 'map' as const : 'other' as const,
        what: auditWords(row.action, row.target, houseName),
      })),
  );

  items.sort((a, b) => b.when.localeCompare(a.when) || b.id.localeCompare(a.id));
  const offset = (page - 1) * limit;
  return {
    page,
    limit,
    has_more: offset + limit < items.length,
    items: items.slice(offset, offset + limit),
  };
}

function adminPerson(db: DB, user: User) {
  const { secret_hash, ...safe } = user;
  return {
    ...safe,
    grants: listGrants(db, user.id),
    has_secret: secret_hash !== null,
    locked: isLocked(db, user),
  };
}

function personOrThrow(db: DB, id: string): User {
  const user = getUser(db, id);
  if (!user) throw notFound('no such person');
  return user;
}

function keepOneActiveAdmin(db: DB, user: User): void {
  if (user.role !== 'admin' || user.disabled_at !== null) return;
  const admins =
    // guests: Keeper-only route: administrative records and identity management
    db.query<{ n: number }, []>(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled_at IS NULL",
    ).get()?.n ?? 0;
  if (admins <= 1) {
    throw badRequest(
      'that would leave nobody holding the keys — make someone else a keeper first',
    );
  }
}

function auditMeta(changed: UserPatch): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changed)) {
    meta[key] = key === 'birthday' || key === 'blurb' ? true : value;
  }
  return meta;
}

function filteredAudit(db: DB, url: URL): AuditRow[] {
  const rawLimit = url.searchParams.get('limit');
  const requested = rawLimit === null ? 100 : Number(rawLimit);
  if (!Number.isFinite(requested) || requested < 1) {
    throw badRequest('limit must be a positive number');
  }
  const limit = Math.min(500, Math.floor(requested));
  const action = url.searchParams.get('action')?.trim();
  const actor = url.searchParams.get('actor')?.trim();
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (action) {
    where.push('action LIKE ?');
    params.push(`${action}%`);
  }
  if (actor) {
    where.push('actor = ?');
    params.push(actor);
  }
  params.push(limit);
  return db
    .query<AuditRow, (string | number)[]>(
      `SELECT id, at, actor, action, target, meta, via
         FROM audit_log
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY id DESC
        LIMIT ?`,
    )
    .all(...params);
}

function scopeOptions(db: DB) {
  const houseName = houseWords(db).house.name;
  const labels = new Map<string, string>([
    ['core:read', `${houseName} (core) — read`],
    ['core:write', `${houseName} (core) — write`],
  ]);
  for (const module of MODULES) {
    labels.set(`${module.id}:read`, `${module.title} — read`);
    labels.set(`${module.id}:write`, `${module.title} — write`);
  }
  // The keeper-by-proxy scopes are enumerated by hand in `auth.ts`, so their
  // labels are written by hand here — one line each, beside the scope that
  // earned it. A scope with no label would render as an unnamed checkbox on a
  // page that hands out access; there is no derivation to fall back on.
  labels.set('scriptorium:keeper', "The Remembrall · admin settings (acts for a Keeper)");
  labels.set('owlery:keeper', "The Owlery · admin settings (acts for a Keeper)");
  labels.set('grocery:keeper', "Groceries · admin settings (acts for a Keeper)");
  labels.set('calendar:keeper', "The Calendar · admin settings (acts for a Keeper)");
  labels.set('music:keeper', "Music · home speakers (acts for a Keeper)");
  labels.set('pensieve:keeper', "Pensieve · who is who in the photos (acts for a Keeper)");
  labels.set('tasks:keeper', `Tasks · admin settings (acts for a Keeper). Cannot set PINs, change a task that pays, or change ${houseWords(db).coinName} gifts, prices, approvals or who earns`);
  labels.set('map:keeper', "The Marauder's Map · admin settings (acts for a Keeper)");
  return mintableScopes().map((scope) => ({
    scope, label: labels.get(scope)!, family_only: FAMILY_ONLY_MODULES.has(scope.split(':')[0]),
  }));
}

function imageDailyCap(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw badRequest('image_daily_cap must be a non-negative whole number');
  }
  return value as number;
}

function illuminatorSettings(db: DB, actor: Actor) {
  const at = new Date();
  const image_daily_cap = aiImageUsage(db, actor, at).cap;
  return {
    image_daily_cap,
    usage: listUsers(db).map((user) => ({
      user_id: user.id,
      name: user.name,
      glyph: user.glyph,
      generated: aiImageUsage(
        db,
        { kind: 'user', user, scopes: [] },
        at,
      ).spent,
    })),
  };
}

/**
 * Everyone who could get a printout (not guests), with their settings or the defaults, the queue's length, the house
 * zone their times are in, and each person's time right now (`effective`): their Home Assistant helper's while it
 * answers, else their fallback; null while they are off. `saved` says whether the person has settings of their own
 * yet: until they do, the first save makes their row, which starts on.
 */
export async function printerOverview(db: DB, readHelper: HelperReader = homeAssistantHelper) {
  const settings = new Map(printPeople(db).map((p) => [p.user_id, p]));
  const times = await printTimes(db, readHelper);
  const people = listUsers(db)
    .filter((u) => u.role !== 'guest' && !u.disabled_at)
    .map((u) => {
      const s = settings.get(u.id);
      return {
        user_id: u.id,
        name: u.name,
        glyph: u.glyph,
        enabled: s?.enabled ?? false,
        fallback_time: s?.fallback_time ?? DEFAULT_PRINT_TIME,
        ha_entity: s?.ha_entity ?? null,
        sections: s?.sections ?? [...DEFAULT_SECTIONS],
        effective: times.get(u.id) ?? null,
        saved: s !== undefined,
      };
    });
  return { zone: tz(), people, pending: pendingJobs(db).length, summaries: summariesOn(db) };
}

/**
 * The Keeper's Desk core surface. The app performs the one admin gate before
 * dispatch; each mutation still owns its audit row here.
 */
export async function handleAdmin(
  db: DB,
  actor: Actor,
  req: Request,
  url: URL,
  body: BodyReader,
): Promise<unknown> {
  const sub = url.pathname.slice('/api/admin'.length) || '/';

  if (sub === '/stats/overview' && req.method === 'GET') {
    return activityOverview(
      db,
      new Date(),
      actor.kind === 'user' ? actor.user.id : undefined,
    );
  }

  if (sub === '/stats/log' && req.method === 'GET') {
    const rawPage = url.searchParams.get('page');
    const rawLimit = url.searchParams.get('limit');
    return activityLog(db, {
      page: rawPage === null ? undefined : Number(rawPage),
      limit: rawLimit === null ? undefined : Number(rawLimit),
    });
  }

  if (sub === '/people' && req.method === 'GET') {
    return listUsers(db).map((user) => adminPerson(db, user));
  }

  if (sub === '/illuminator' && req.method === 'GET') {
    return illuminatorSettings(db, actor);
  }

  if (sub === '/house' && req.method === 'GET') {
    return houseSettings(db);
  }

  if (sub === '/house' && req.method === 'PATCH') {
    const patch = houseSettingsPatch(await body<Record<string, unknown>>());
    return db.transaction(() => {
      const before = houseSettings(db);
      const after = setHouseSettings(db, patch);
      audit(db, actor, 'admin.house.set', 'house_settings', { before, after });
      return after;
    })();
  }

  // ── Connections (server/connections.ts): a read, so no audit row; ?fresh=1 (Check again) asks Immich again ──
  if (sub === '/connections' && req.method === 'GET') {
    return await connectionsOverview(db, actor, undefined, { fresh: url.searchParams.get('fresh') === '1' });
  }

  // ── Google Calendar on the Connections tab (server/modules/calendar/connect.ts): a parent's. Each saved change is
  //    audited there with counts and which key, never a token, a code, a pasted address or a calendar's Google id ──
  if (sub === '/connections/calendar/sign-in' && req.method === 'POST') {
    const user = personOnly(actor, 'Google Calendar');
    const started = startSignIn(db, user);
    audit(db, actor, 'calendar.account.sign_in_start', 'calendar:read', { key: 'read' });
    return started;
  }
  if (sub === '/connections/calendar/wall-sign-in' && req.method === 'POST') {
    const started = await startWallSignIn(db, personOnly(actor, 'Google Calendar'));
    audit(db, actor, 'calendar.account.sign_in_start', 'calendar:write', { key: 'write' });
    return started;
  }
  if (sub === '/connections/calendar/sign-in' && req.method === 'PUT') {
    const user = personOnly(actor, 'Google Calendar');
    const sent = await body<unknown>();
    if (!plainObject(sent) || !exactKeys(sent, ['address'])) throw badRequest('send address');
    return await finishSignIn(db, actor, user, sent.address);
  }
  if (sub === '/connections/calendar/sign-in' && req.method === 'DELETE') {
    if (cancelSignIn(db, personOnly(actor, 'Google Calendar'))) audit(db, actor, 'calendar.account.sign_in_cancel', 'calendar', {});
    return { ok: true };
  }
  if (sub === '/connections/calendar/sign-in/replace' && req.method === 'POST') {
    const user = personOnly(actor, 'Google Calendar');
    return await replaceAccount(db, actor, user);
  }
  if (sub === '/connections/calendar/calendars' && req.method === 'GET') {
    personOnly(actor, 'Google Calendar');
    return await calendarChoices(db);
  }
  if (sub === '/connections/calendar/calendars' && req.method === 'PUT') {
    const user = personOnly(actor, 'Google Calendar');
    await saveChoices(db, actor, user, await body<unknown>());
    return { ok: true };
  }
  if (sub === '/connections/calendar' && req.method === 'DELETE') {
    personOnly(actor, 'Google Calendar');
    disconnect(db, actor);
    return { ok: true };
  }

  // ── Immich servers on the Connections tab (server/modules/pensieve/servers.ts): a parent's, every write audited
  //    with the server's id, name and address host, never its key ──
  if (sub === '/connections/immich/test' && req.method === 'POST') {
    personOnly(actor);
    const sent = await body<unknown>();
    const shaped = plainObject(sent)
      && (exactKeys(sent, ['url', 'key']) || exactKeys(sent, ['url', 'server']) || exactKeys(sent, ['url', 'key', 'server']));
    if (!shaped) throw badRequest('send url, and key or server');
    // A read of Immich: nothing is saved, so nothing is audited.
    return await testImmich(db, { url: sent.url, key: sent.key, server: sent.server });
  }

  if (sub === '/connections/immich' && req.method === 'POST') {
    const user = personOnly(actor);
    const sent = await body<unknown>();
    if (!plainObject(sent) || !exactKeys(sent, ['name', 'url', 'key'])) throw badRequest('send name, url and key');
    if (!secretsReady()) throw badRequest(SECRET_KEY_NEEDED);
    if (!immichSetup(db).canAdd) throw badRequest(`${houseWords(db).house.name} reads up to ${MAX_SERVERS} Immich servers.`);
    const id = await addServer(db, { name: sent.name as string, url: sent.url as string, key: sent.key as string }, user.id);
    const added = serverRows(db).find((r) => r.id === id)!;
    audit(db, actor, 'pensieve.server.add', id, { id, name: added.name, host: hostOf(added.url) });
    return { id };
  }

  const immichKeyRoute = matchPath('/connections/immich/:id/key', sub);
  if (immichKeyRoute && req.method === 'PUT') {
    const user = personOnly(actor);
    const id = pageServerId(immichKeyRoute.id);
    const sent = await body<unknown>();
    if (!plainObject(sent) || !exactKeys(sent, ['key'])) throw badRequest('send key');
    if (!secretsReady()) throw badRequest(SECRET_KEY_NEEDED);
    await replaceKey(db, id, sent.key as string, user.id);
    forgetImmichAnswer(id);
    forgetServerVerdicts(db, id);
    audit(db, actor, 'pensieve.server.key', id, { id });
    return { ok: true };
  }

  const immichServerRoute = matchPath('/connections/immich/:id', sub);
  if (immichServerRoute && req.method === 'PATCH') {
    const user = personOnly(actor);
    const id = pageServerId(immichServerRoute.id);
    const sent = await body<unknown>();
    const keys = plainObject(sent) ? Object.keys(sent) : [];
    if (!plainObject(sent) || !keys.some((k) => k === 'name' || k === 'url') || !keys.every((k) => k === 'name' || k === 'url' || k === 'key')) {
      throw badRequest('send a name or a url, and a key with a new address');
    }
    const change = { name: sent.name as string | undefined, url: sent.url as string | undefined };
    // A new origin needs the key in the same change (the registry refuses one without): the stored key never follows.
    if ('key' in sent) {
      if (!secretsReady()) throw badRequest(SECRET_KEY_NEEDED);
      await editServerWithKey(db, id, { ...change, key: sent.key as string }, user.id);
    } else {
      editServer(db, id, change, user.id);
    }
    forgetImmichAnswer(id);
    forgetServerVerdicts(db, id);
    const edited = serverRows(db).find((r) => r.id === id)!;
    audit(db, actor, 'pensieve.server.edit', id, { id, name: edited.name, host: hostOf(edited.url), ...('key' in sent ? { key: 'replaced' } : {}) });
    return { ok: true };
  }
  if (immichServerRoute && req.method === 'DELETE') {
    personOnly(actor);
    const id = pageServerId(immichServerRoute.id);
    const gone = serverRows(db).find((r) => r.id === id);
    if (!gone) throw notFound('no such server');
    removeServer(db, id);
    forgetImmichAnswer(id);
    forgetServerVerdicts(db, id);
    audit(db, actor, 'pensieve.server.remove', id, { id, name: gone.name, host: hostOf(gone.url) });
    return { ok: true };
  }

  // ── The weather's place on the Connections tab (server/weather-place.ts): a parent's, audited without where it is ──
  if (sub === '/connections/weather/search' && req.method === 'POST') {
    personOnly(actor, 'the weather');
    const query = placeQuery(await body<unknown>());
    // A search of the outside service: nothing is saved, so nothing is audited.
    try {
      return { ok: true, places: await findPlaces(query) };
    } catch (error) {
      console.error('[weather] place search failed', error instanceof Error ? error.message : 'unknown error');
      return { ok: false, problem: placeProblem(error instanceof PlaceRefusal ? error.status : null) };
    }
  }
  if (sub === '/connections/weather' && req.method === 'PUT') {
    personOnly(actor, 'the weather');
    const choice = placeChoice(await body<unknown>());
    db.transaction(() => {
      setWeatherPlace(db, { ...choice, set_at: new Date().toISOString() });
      audit(db, actor, 'weather.place.set', 'weather_place', { unit: choice.unit });
    })();
    return { ok: true };
  }
  if (sub === '/connections/weather' && req.method === 'DELETE') {
    personOnly(actor, 'the weather');
    db.transaction(() => {
      if (!removeWeatherPlace(db)) throw notFound('no place is set');
      audit(db, actor, 'weather.place.remove', 'weather_place', {});
    })();
    return { ok: true };
  }

  // ── The AI helper on the Connections tab (server/ai-check.ts): a parent's, every change audited with which AI, the
  //    address's host and the model, never the key ──
  if (sub === '/connections/ai/models' && req.method === 'POST') {
    personOnly(actor, 'the AI helper');
    // A read of the house's own AI: nothing is saved, so nothing is audited.
    return await helperModels(await body<unknown>());
  }
  if (sub === '/connections/ai/test' && req.method === 'POST') {
    personOnly(actor, 'the AI helper');
    const choice = helperChoice(await body<unknown>());
    const answer = await testHelper(db, choice);
    // Nothing is saved, but Claude charges for the answer.
    audit(db, actor, 'ai.helper.test', 'ai_helper', { provider: choice.provider, ok: answer.ok });
    return answer;
  }
  if (sub === '/connections/ai' && req.method === 'PUT') {
    const user = personOnly(actor, 'the AI helper');
    const choice = helperChoice(await body<unknown>());
    const saved = await saveHelper(db, choice, user.id);
    if (saved.ok) {
      forgetAiAnswer();
      audit(db, actor, 'ai.helper.set', 'ai_helper', choice.provider === 'claude'
        ? { provider: choice.provider, ...(choice.key ? { key: 'replaced' } : {}) }
        : { provider: choice.provider, host: hostOf(choice.url), model: choice.model });
    }
    return saved;
  }
  if (sub === '/connections/ai' && req.method === 'PATCH') {
    personOnly(actor, 'the AI helper');
    const patch = setHelperUses(db, await body<unknown>());
    audit(db, actor, 'ai.helper.uses', 'ai_helper', patch);
    return { ok: true };
  }
  if (sub === '/connections/ai' && req.method === 'DELETE') {
    personOnly(actor, 'the AI helper');
    const provider = removeHelper(db);
    forgetAiAnswer();
    audit(db, actor, 'ai.helper.remove', 'ai_helper', { provider });
    return { ok: true };
  }

  // ── Each adult's Vikunja on the Connections tab (server/modules/tasks/vikunja/connection.ts): a parent's, every
  //    saved change audited with the address's host and counts, never the token or a project's name ──
  const vikunjaStep = matchPath('/connections/vikunja/:id/:step', sub);
  if (vikunjaStep?.step === 'test' && req.method === 'POST') {
    personOnly(actor, 'Vikunja');
    // A read of Vikunja: nothing is saved, so nothing is audited.
    return await testVikunja(db, adultId(db, vikunjaStep.id), addressAndToken(await body<unknown>()));
  }
  if (vikunjaStep?.step === 'projects' && req.method === 'GET') {
    personOnly(actor, 'Vikunja');
    return await projectChoices(db, adultId(db, vikunjaStep.id));
  }
  if (vikunjaStep?.step === 'projects' && req.method === 'PUT') {
    const user = personOnly(actor, 'Vikunja');
    const id = adultId(db, vikunjaStep.id);
    const sent = await body<unknown>();
    if (!plainObject(sent) || !exactKeys(sent, ['projects', 'new_project'])) throw badRequest('send projects and new_project');
    const saved = await chooseProjects(db, id, { projects: sent.projects, new_project: sent.new_project }, user.id);
    if (saved.ok) {
      audit(db, actor, 'tasks.vikunja.projects', id, { projects: saved.count, new_tasks: sent.new_project !== null });
      nudgeVikunja(db);
    }
    return saved;
  }
  const vikunjaPerson = matchPath('/connections/vikunja/:id', sub);
  if (vikunjaPerson && req.method === 'PUT') {
    const user = personOnly(actor, 'Vikunja');
    const id = adultId(db, vikunjaPerson.id);
    const sent = addressAndToken(await body<unknown>());
    const saved = await connectVikunja(db, id, sent, user.id);
    if (saved.ok) {
      forgetVikunjaAnswer(id);
      audit(db, actor, 'tasks.vikunja.connect', id, { host: hostOf(vikunjaRow(db, id)!.url), ...('token' in sent ? { token: 'replaced' } : {}) });
      nudgeVikunja(db);
    }
    return saved;
  }
  if (vikunjaPerson && req.method === 'DELETE') {
    personOnly(actor, 'Vikunja');
    // Anyone's, an adult still or not: a connection left behind can always be taken away.
    const id = vikunjaPerson.id!;
    const gone = vikunjaRow(db, id);
    if (!gone) throw notFound('no Vikunja connection');
    removeVikunja(db, id);
    forgetVikunjaAnswer(id);
    audit(db, actor, 'tasks.vikunja.remove', id, { host: hostOf(gone.url) });
    return { ok: true };
  }

  // ── the daily printout (server/printer) ──
  if (sub === '/printer' && req.method === 'GET') {
    return await printerOverview(db);
  }

  const printerPersonRoute = matchPath('/printer/people/:id', sub);
  if (printerPersonRoute && req.method === 'PATCH') {
    const patch = printPersonPatch(await body<Record<string, unknown>>());
    const id = printerPersonRoute.id!;
    personOrThrow(db, id);
    return db.transaction(() => {
      const saved = setPrintPerson(db, id, patch);
      audit(db, actor, 'admin.printer.person', id, { ...patch });
      return saved;
    })();
  }

  const printerTestRoute = matchPath('/printer/test/:id', sub);
  if (printerTestRoute && req.method === 'POST') {
    const id = printerTestRoute.id!;
    personOrThrow(db, id);
    const at = new Date();
    return db.transaction(() => {
      const queued = enqueue(db, id, 'test', dayOf(at.getTime()), at)!;
      audit(db, actor, 'admin.printer.test', queued.id, { for: id });
      return queued;
    })();
  }

  const printerPreviewRoute = matchPath('/printer/preview/:id', sub);
  if (printerPreviewRoute && req.method === 'GET') {
    const id = printerPreviewRoute.id!;
    personOrThrow(db, id);
    const at = new Date();
    const sections = printPerson(db, id)?.sections ?? [...DEFAULT_SECTIONS];
    const day = dayOf(at.getTime());
    const data = await gatherSheetReady(db, id, day, at, sections);
    const summary = summaryNow(db, id, day, data, sections);
    return { text: receiptText(dailySheet(data, sections, waitingNotes(db, id), summary?.words)), sections, summary: summary?.state ?? null };
  }

  // Today's summary for one slip, for the preview; the ask is audited with whose it is, never what it said.
  const printerSummaryRoute = matchPath('/printer/summary/:id', sub);
  if (printerSummaryRoute && req.method === 'POST') {
    personOnly(actor, 'the morning summary');
    const id = printerSummaryRoute.id!;
    personOrThrow(db, id);
    const at = new Date();
    const written = await writeSummary(db, actor, id, dayOf(at.getTime()), at, { again: true });
    audit(db, actor, 'admin.printer.summary', id, { state: written?.state ?? 'not on this slip' });
    return { state: written?.state ?? null };
  }

  if (sub === '/illuminator' && req.method === 'PATCH') {
    const input = await body<Record<string, unknown>>();
    const cap = imageDailyCap(input?.image_daily_cap);
    const before = aiImageUsage(db, actor).cap;
    db.transaction(() => {
      db.query(
        `INSERT INTO ai_settings (key, value) VALUES ('image_daily_cap', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(String(cap));
      audit(db, actor, 'admin.illuminator.cap', 'image_daily_cap', {
        before,
        after: cap,
      });
    })();
    return illuminatorSettings(db, actor);
  }

  if (sub === '/people' && req.method === 'POST') {
    const input = await body<Record<string, unknown>>();
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw badRequest('say who should live here');
    }
    const secret = input.secret;
    assertPassword(secret);
    const { secret: _drop, ...profile } = input;
    // Hash before the row exists; the initial transactional insert includes it.
    const secretHash = await hashSecret(secret);
    const user = createUser(db, profile as unknown as CreateUserInput, secretHash);
    audit(db, actor, 'admin.person.create', user.id, {
      name: user.name,
      role: user.role,
      auth_kind: user.auth_kind,
      glyph: user.glyph,
    });
    return adminPerson(db, personOrThrow(db, user.id));
  }

  const secretRoute = matchPath('/people/:id/secret', sub);
  if (secretRoute && req.method === 'POST') {
    personOrThrow(db, secretRoute.id!);
    const input = await body<Record<string, unknown>>();
    const secret = input?.secret;
    assertPassword(secret);
    await setSecret(db, secretRoute.id!, secret);
    audit(db, actor, 'admin.secret.reset', secretRoute.id!, {});
    return { ok: true };
  }

  const unlockRoute = matchPath('/people/:id/unlock', sub);
  if (unlockRoute && req.method === 'POST') {
    clearLockout(db, unlockRoute.id!);
    audit(db, actor, 'admin.unlock', unlockRoute.id!, {});
    return { ok: true };
  }

  const grantsRoute = matchPath('/people/:id/grants', sub);
  if (grantsRoute && req.method === 'PUT') {
    const input = await body<Record<string, unknown>>();
    const grants = setGrants(db, grantsRoute.id!, input?.grants);
    audit(db, actor, 'admin.grants.set', grantsRoute.id!, { grants });
    return adminPerson(db, personOrThrow(db, grantsRoute.id!));
  }

  const disableRoute = matchPath('/people/:id/disable', sub);
  if (disableRoute && req.method === 'POST') {
    const user = db.transaction(() => {
      const current = personOrThrow(db, disableRoute.id!);
      keepOneActiveAdmin(db, current);
      return setDisabled(db, current.id, true);
    })();
    audit(db, actor, 'admin.person.disable', user.id, {});
    return adminPerson(db, user);
  }

  const enableRoute = matchPath('/people/:id/enable', sub);
  if (enableRoute && req.method === 'POST') {
    const user = setDisabled(db, enableRoute.id!, false);
    audit(db, actor, 'admin.person.enable', user.id, {});
    return adminPerson(db, user);
  }

  const personRoute = matchPath('/people/:id', sub);
  if (personRoute && req.method === 'PATCH') {
    const patch = await body<UserPatch>();
    const current = personOrThrow(db, personRoute.id!);
    const update = db.transaction(() => {
      if (
        current.role === 'admin'
        && (patch?.role === 'member' || patch?.role === 'guest')
      ) {
        keepOneActiveAdmin(db, current);
      }
      return updateUser(db, current.id, patch);
    })();
    audit(db, actor, 'admin.person.edit', current.id, auditMeta(update.changed));
    return adminPerson(db, update.user);
  }

  if (sub === '/sessions' && req.method === 'GET') {
    return listSessions(db);
  }

  const impersonateRoute = matchPath('/impersonate/:userId', sub);
  if (impersonateRoute && req.method === 'POST') {
    // Impersonation belongs to a person's cookie session. Legacy `admin`/`*`
    // agent scopes still pass the shared Keeper gate by design, but may never
    // use an accompanying cookie to mutate that person's session.
    if (actor.kind !== 'user' || actor.via) {
      throw forbidden("the keeper's desk is for grown-ups");
    }
    const sessionId = sessionIdFor(req);
    if (!sessionId) throw notFound('no such session');

    const target = db.transaction(() => {
      const at = now();
      const session = db
        .query<
          { user_id: string; expires_at: string; acting_as: string | null },
          [string]
        >('SELECT user_id, expires_at, acting_as FROM sessions WHERE id = ?')
        .get(sessionId);
      if (
        !session
        || session.user_id !== actor.user.id
        || session.expires_at <= at
      ) {
        throw notFound('no such session');
      }

      const real = getUser(db, session.user_id);
      if (!real || real.disabled_at || real.role !== 'admin') {
        throw forbidden("the keeper's desk is for grown-ups");
      }
      if (session.acting_as !== null) {
        throw forbidden("the keeper's desk is for grown-ups");
      }

      const currentTarget = personOrThrow(db, impersonateRoute.userId!);
      if (currentTarget.role === 'admin') {
        throw forbidden(`you can only see ${houseWords(db).house.mid} as a member or a guest`);
      }
      if (currentTarget.disabled_at) {
        throw badRequest(`that person cannot use ${houseWords(db).house.mid} right now`);
      }

      const changed = db
        .query(
          `UPDATE sessions SET acting_as = ?
             WHERE id = ? AND user_id = ? AND acting_as IS NULL AND expires_at > ?`,
        )
        .run(currentTarget.id, sessionId, real.id, at).changes;
      if (!changed) throw notFound('no such session');
      audit(
        db,
        { kind: 'user', user: real, scopes: actor.scopes },
        'admin.impersonate.start',
        currentTarget.id,
        {},
      );
      return currentTarget;
    }).immediate();
    return { ok: true, as: { id: target.id, name: target.name } };
  }

  if (sub === '/impersonate' && req.method === 'DELETE') {
    throw forbidden("the keeper's desk is for grown-ups");
  }

  const sessionRoute = matchPath('/sessions/:id', sub);
  if (sessionRoute && req.method === 'DELETE') {
    if (!endSession(db, sessionRoute.id!)) throw notFound('no such session');
    audit(db, actor, 'admin.session.end', sessionRoute.id!, {});
    return { ok: true };
  }

  if (sub === '/audit' && req.method === 'GET') {
    return filteredAudit(db, url);
  }

  if (sub === '/tokens' && req.method === 'GET') {
    return listTokens(db);
  }

  if (sub === '/tokens' && req.method === 'POST') {
    const input = await body<Record<string, unknown>>();
    const minted = mintToken(
      db,
      input?.name as string,
      input?.scopes as string[],
      input?.user_id,
    );
    audit(db, actor, 'admin.token.mint', minted.id, {
      name: minted.name,
      scopes: minted.scopes,
      user: minted.user_id,
    });
    return { token: minted.token };
  }

  const revokeRoute = matchPath('/tokens/:id/revoke', sub);
  if (revokeRoute && req.method === 'POST') {
    if (!revokeToken(db, revokeRoute.id!)) throw notFound('no such token');
    audit(db, actor, 'admin.token.revoke', revokeRoute.id!, {});
    return { ok: true };
  }

  if (sub === '/scopes' && req.method === 'GET') {
    return scopeOptions(db);
  }

  throw notFound('no such admin route');
}
