/**
 * THE ONLY FILE THAT WRITES TO GOOGLE (F7,
 * ISC-66, ISC-67, ISC-143).
 *
 * The wall writes through a third key, on a wall-only Google account shared on
 * the family calendar, and through nothing else. The family and work keys stay
 * exactly `calendar.readonly` (`google.ts`, unchanged). Three things are held
 * in code here:
 *
 *   1. one private `send`, the only call to `googleFetch()`, computes the
 *      allowed requests fresh from the configuration before every fetch and
 *      refuses anything else: the token POST, the access proof, an insert into
 *      the family calendar, and a get, a patch or a delete (H2, each patch and
 *      delete with `If-Match`) of one id of the wall's shape there;
 *   2. the family destination is refused before any request when it is unset,
 *      the alias `primary`, the wall account's own calendar, or the work
 *      calendar (compared without case against the id the work sync resolved);
 *   3. the grant is checked on every refresh: exactly `calendar.events`, then
 *      the account's role on the family calendar must be one that can write and
 *      cannot manage sharing (2026-11-22: shared "as a writer").
 *
 * A house set up on the Connections page (design 2026-12-21, section 5) signs
 * in twice as one account, and that account may own the house calendar: this
 * key is the second sign-in, sealed as WRITE_KEY. Everything above holds for it
 * but the owner refusal, because `calendar.events` cannot change sharing in any
 * role.
 *
 * The access token lives in memory only, keyed by the credential, and is never
 * persisted or logged.
 */

import type { DB } from '../../../db.ts';
import { sha256 } from '../../../lib/ids.ts';
import { openSealed } from '../../../secrets.ts';
import { resolvedWorkId, wallConfig, type WallConfig } from '../feeds.ts';
import { CALENDAR_API, TOKEN_URL, WRITE_SCOPES, googleFetch, type OAuthClient } from '../google.ts';
import { settingName, sharedClientNames } from '../settings.ts';
import { isWallId, wallSourceUrl } from './ids.ts';

/** The one permission the wall's key may hold: "View and edit events on all your calendars". */
export const WALL_SCOPE = WRITE_SCOPES[1]!;
/** Roles that can write and cannot manage sharing (Google's ACL page). `owner` is refused for a key set in .env. */
export const WALL_ROLES: readonly string[] = ['writerWithoutPrivateAccess', 'writer'];
const PAGE_ROLES: readonly string[] = [...WALL_ROLES, 'owner'];
export const WRITER_TIMEOUT_MS = 6_000;
let timeoutMs = WRITER_TIMEOUT_MS;

export type WriterState = 'not_set_up' | 'unchecked' | 'ready' | 'refused' | 'busy';
export type WriterStatus = { state: WriterState; reason: string | null; role: string | null };

/** A definite no before any events request was sent: nothing can have landed. */
export class WallRefusal extends Error {
  constructor(
    readonly state: 'not_set_up' | 'refused' | 'busy',
    message: string,
    /** A refusal of the destination is worked out afresh each time and never remembered. */
    readonly live = false,
    /** Set where a sign-in on the page needs to say what to do about it. */
    readonly about: 'scope' | 'role' | 'account' | null = null,
  ) {
    super(message);
    this.name = 'WallRefusal';
  }
}

/** A request whose answer never came back: it may still have landed. */
export class LostAnswer extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LostAnswer';
  }
}

export type Reply = { status: number; body: Record<string, unknown> };

/** Exactly `{calendar.events}`: an allowlist, compared as whole tokens. */
export function assertWallScope(scope: unknown): string {
  if (typeof scope !== 'string' || scope.trim() === '') {
    throw new WallRefusal('refused', "Google did not say what the wall's key may do, so it is not used", false, 'scope');
  }
  const granted = [...new Set(scope.split(/\s+/).filter(Boolean))];
  if (granted.length !== 1 || granted[0] !== WALL_SCOPE) {
    throw new WallRefusal('refused', `the wall's key must hold exactly ${WALL_SCOPE}; it holds ${granted.join(' ')}`, false, 'scope');
  }
  return scope;
}

type Destination = { events: string; proof: string };
/** The house account a key being signed in must belong to. */
type SigningIn = { account: string };

const eventsOf = (calendar: string) => `${CALENDAR_API}/calendars/${encodeURIComponent(calendar)}/events`;
const proofOf = (calendar: string) => `${eventsOf(calendar)}?maxResults=1&fields=accessRole`;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Where the wall may write, or why it may not; worked out fresh from the configuration. */
export function wallDestination(db: DB): Destination {
  const config = wallConfig(db);
  if (!config.refreshToken && !config.page?.key) throw new WallRefusal('not_set_up', "the wall's Google account is not set up", true);
  if (config.page && !config.page.readable) throw new WallRefusal('refused', "the wall's saved sign-in can't be read; allow wall adds again on the Connections page", true);
  return destinationOf(db, config);
}

/** The house calendar's addresses, once nothing says it is the wrong calendar to write to. */
function destinationOf(db: DB, config: WallConfig): Destination {
  if (!config.client) {
    throw new WallRefusal('refused', `the wall has no OAuth client: set ${sharedClientNames().join(' and ')}, or the wall's own BURROW_CAL_WALL_CLIENT_ID and BURROW_CAL_WALL_CLIENT_SECRET`, true);
  }
  const family = config.familyCalendarId;
  if (!family) throw new WallRefusal('refused', `${settingName('HOUSE_CALENDAR_ID')} is not set`, true);
  if (same(family, 'primary')) throw new WallRefusal('refused', 'the family calendar must be named by its id, never "primary"', true);
  if (config.account && same(family, config.account)) {
    throw new WallRefusal('refused', "the family calendar id names the wall account's own calendar", true);
  }
  const work = resolvedWorkId(db);
  if (work.unresolved) throw new WallRefusal('refused', 'cannot yet tell the work calendar apart; wait for its first sync', true);
  if (work.id && same(family, work.id)) throw new WallRefusal('refused', 'the family calendar id names the work calendar', true);
  return { events: eventsOf(family), proof: proofOf(family) };
}

function allowed(dest: Destination, method: string, url: string): boolean {
  if (method === 'POST') return url === TOKEN_URL || url === dest.events;
  if (method === 'GET' && url === dest.proof) return true;
  // One event of the wall's own shape: read, changed (H2) or removed (H2), and nothing else.
  if (method !== 'GET' && method !== 'PATCH' && method !== 'DELETE') return false;
  return url.startsWith(`${dest.events}/`) && isWallId(url.slice(dest.events.length + 1));
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body = (await response.json()) as unknown;
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The one place a request leaves for Google. `gate` runs after the allowed
 * list and before the fetch with no `await` between, so a switch turned off a
 * moment ago is seen.
 */
async function send(
  db: DB,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  init: { headers: Record<string, string>; body?: string },
  gate?: () => void,
  /** A key being signed in, not yet kept: the same calendar and the same allowed list, and one read that says whose it is. */
  signingIn: SigningIn | null = null,
): Promise<Reply> {
  const dest = signingIn ? destinationOf(db, wallConfig(db)) : wallDestination(db);
  const whose = signingIn !== null && method === 'GET' && url === proofOf(signingIn.account);
  if (!whose && !allowed(dest, method, url)) throw new WallRefusal('refused', 'that request is outside what the wall may send', true);
  gate?.();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new LostAnswer('Google did not answer in time'));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([googleFetch()(url, { method, ...init, signal: controller.signal }), deadline]);
    const body = await Promise.race([readJson(response), deadline]);
    return { status: response.status, body };
  } catch (error) {
    throw error instanceof LostAnswer ? error : new LostAnswer('could not reach Google');
  } finally {
    clearTimeout(timer);
  }
}

type Held = { key: string; token: string | null; expiresAt: number; status: WriterStatus; refreshing: Promise<string> | null };
let held: Held | null = null;

/** The credential's own slot: a new key, client or family calendar starts unchecked. */
function slot(db: DB): Held | null {
  const config = wallConfig(db);
  const sealed = config.page?.key;
  const credential = sealed ? `page:${Buffer.from(sealed.iv).toString('base64')}:${Buffer.from(sealed.ciphertext).toString('base64')}` : config.refreshToken;
  if (!credential || !config.client) return null;
  const key = sha256([credential, config.client.clientId, config.familyCalendarId ?? ''].join('\n'));
  if (held?.key !== key) held = { key, token: null, expiresAt: 0, status: { state: 'unchecked', reason: null, role: null }, refreshing: null };
  return held;
}

/** What the writer can do now, read without any request. */
export function writerStatus(db: DB): WriterStatus {
  try {
    wallDestination(db);
  } catch (error) {
    if (error instanceof WallRefusal) return { state: error.state, reason: error.message, role: null };
    throw error;
  }
  return slot(db)!.status;
}

/** A refusal Google gave to an events request that says the key no longer reaches the calendar. */
export function markRefused(db: DB, reason: string): void {
  const h = slot(db);
  if (!h) return;
  h.token = null;
  h.status = { state: 'refused', reason, role: null };
}

const busy = (status: number, body: Record<string, unknown>) => {
  if (status === 429 || status >= 500) return true;
  const errors = (body.error as { errors?: { reason?: unknown }[] } | undefined)?.errors;
  return status === 403 && Array.isArray(errors) && errors.some((e) => typeof e?.reason === 'string' && /ratelimit/i.test(e.reason));
};

async function proveAccess(db: DB, token: string, signingIn: SigningIn | null = null): Promise<string> {
  const config = wallConfig(db);
  const { proof } = signingIn ? destinationOf(db, config) : wallDestination(db);
  const reply = await send(db, 'GET', proof, { headers: { authorization: `Bearer ${token}` } }, undefined, signingIn);
  if (reply.status === 200) {
    const role = reply.body.accessRole;
    if (typeof role === 'string' && (config.page ? PAGE_ROLES : WALL_ROLES).includes(role)) return role;
    if (config.page) throw new WallRefusal('refused', 'the house account can see the house calendar but not change it; share it with that account again with "Make changes and see event details"', false, 'role');
    throw new WallRefusal('refused', `the wall account's role on the family calendar is ${typeof role === 'string' ? role : 'unknown'}; share it with "Make changes", never "Make changes and manage sharing"`);
  }
  if (busy(reply.status, reply.body)) throw new WallRefusal('busy', 'Google is busy; try again in a minute');
  throw new WallRefusal('refused', `Google refused the wall account on the family calendar (${reply.status}); check the share`, false, 'role');
}

/**
 * Whose key it is. `calendar.events` cannot ask Google for an address, but an
 * account's own calendar has its address as id, and the account is its owner.
 * Another account passes only if the house account let it manage sharing there.
 */
async function proveAccount(db: DB, token: string, signingIn: SigningIn): Promise<void> {
  const reply = await send(db, 'GET', proofOf(signingIn.account), { headers: { authorization: `Bearer ${token}` } }, undefined, signingIn);
  if (busy(reply.status, reply.body)) throw new WallRefusal('busy', 'Google is busy; try again in a minute');
  if (reply.status !== 200 || reply.body.accessRole !== 'owner') throw new WallRefusal('refused', 'that sign-in belongs to another account', false, 'account');
}

async function refresh(db: DB, h: Held): Promise<string> {
  const config = wallConfig(db);
  h.token = null;
  try {
    const refreshToken = config.page?.key ? await openSealed(config.page.key) : config.refreshToken!;
    if (refreshToken === 'unreadable' && config.page) throw new WallRefusal('refused', "the wall's saved sign-in can't be read; allow wall adds again on the Connections page");
    const reply = await send(db, 'POST', TOKEN_URL, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: config.client!.clientId,
        client_secret: config.client!.clientSecret,
      }).toString(),
    });
    if (reply.status !== 200) {
      if (busy(reply.status, reply.body)) throw new WallRefusal('busy', 'Google is busy; try again in a minute');
      const code = typeof reply.body.error === 'string' ? reply.body.error : `http ${reply.status}`;
      throw new WallRefusal('refused', ['invalid_client', 'unauthorized_client'].includes(code)
        ? "the wall's key was made with a different OAuth client"
        : `Google refused the wall's key (${code}); ${config.page ? 'allow wall adds again on the Connections page' : 'make a new one with tools/calendar-auth.ts --wall'}`);
    }
    const token = reply.body.access_token;
    if (typeof token !== 'string' || token === '') throw new WallRefusal('busy', 'Google returned no access token; try again in a minute');
    assertWallScope(reply.body.scope);
    const role = await proveAccess(db, token);
    const seconds = Number(reply.body.expires_in);
    h.token = token;
    h.expiresAt = Date.now() + (Number.isFinite(seconds) && seconds > 120 ? seconds * 1000 - 60_000 : 60_000);
    h.status = { state: 'ready', reason: null, role };
    return token;
  } catch (error) {
    const refusal = error instanceof LostAnswer ? new WallRefusal('busy', 'Google did not answer; try again in a minute') : error;
    if (refusal instanceof WallRefusal && !refusal.live && held === h) h.status = { state: refusal.state, reason: refusal.message, role: null };
    throw refusal;
  }
}

/**
 * The wall's access token: the cached one, or a refresh with its grant check
 * and access proof. One refresh in flight is joined. A refused key stays
 * refused until a parent's check (`force`) or a new key.
 */
export async function wallToken(db: DB, force = false): Promise<string> {
  wallDestination(db);
  const h = slot(db)!;
  if (!force && !h.refreshing) {
    if (h.status.state === 'refused') throw new WallRefusal('refused', h.status.reason ?? "the wall's key was refused");
    if (h.token && Date.now() < h.expiresAt) return h.token;
  }
  h.refreshing ??= refresh(db, h).finally(() => {
    h.refreshing = null;
  });
  return h.refreshing;
}

/**
 * Trade the second sign-in's one-time code (`connect.ts`) for the wall's lasting
 * key, and prove it before anything is kept: exactly `calendar.events`, a role
 * on the house calendar that can change events, and the house account's own key. The key goes back to
 * `connect.ts` to be sealed; nothing here holds it.
 */
export async function exchangeWallCode(
  db: DB, client: OAuthClient, account: string, sent: { code: string; verifier: string; redirectUri: string },
): Promise<string> {
  const signingIn = { account };
  const reply = await send(db, 'POST', TOKEN_URL, {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: sent.code, code_verifier: sent.verifier, redirect_uri: sent.redirectUri,
      client_id: client.clientId, client_secret: client.clientSecret,
    }).toString(),
  }, undefined, signingIn);
  if (busy(reply.status, reply.body)) throw new WallRefusal('busy', 'Google is busy; try again in a minute');
  if (reply.status !== 200) throw new WallRefusal('refused', 'Google refused this sign-in');
  const { access_token: token, refresh_token: refreshToken, scope } = reply.body;
  if (typeof token !== 'string' || token === '' || typeof refreshToken !== 'string' || refreshToken === '') {
    throw new WallRefusal('refused', 'Google did not return a lasting sign-in');
  }
  assertWallScope(scope);
  await proveAccess(db, token, signingIn);
  await proveAccount(db, token, signingIn);
  return refreshToken;
}

/** events.insert into the family calendar: the body is `{id, summary, start, end, source}` and nothing else. */
export function insertWallEvent(db: DB, token: string, body: Record<string, unknown>, gate: () => void): Promise<Reply> {
  return send(db, 'POST', wallDestination(db).events, {
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }, gate);
}

/** events.get of one id of the wall's shape, with the wall's key: the only read that can see `source`. */
/**
 * events.patch of one wall event: `summary`, `start` and `end` only, sent with
 * `If-Match` so a change made on a phone since the wall's read answers 412.
 */
export function patchWallEvent(db: DB, token: string, id: string, body: Record<string, unknown>, etag: string, gate: () => void): Promise<Reply> {
  return send(db, 'PATCH', `${wallDestination(db).events}/${id}`, {
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'if-match': etag },
    body: JSON.stringify(body),
  }, gate);
}

/** events.delete of one wall event, with `If-Match` (Google's versioning guide: 412 when it changed). */
export function deleteWallEvent(db: DB, token: string, id: string, etag: string, gate: () => void): Promise<Reply> {
  return send(db, 'DELETE', `${wallDestination(db).events}/${id}`, {
    headers: { authorization: `Bearer ${token}`, 'if-match': etag },
  }, gate);
}

export function getWallEvent(db: DB, token: string, id: string): Promise<Reply> {
  return send(db, 'GET', `${wallDestination(db).events}/${id}`, { headers: { authorization: `Bearer ${token}` } });
}

/**
 * True only when an event the WALL'S key read back carries the wall's own
 * mark: the same id and the `source` only its creator can see. That mark
 * proves this key made the event, whoever the account is (review finding 2);
 * `wrongAccount` says when the creator is not `HOUSE_CALENDAR_WRITE_ACCOUNT`.
 */
export function ownedByWall(body: Record<string, unknown>, id: string): boolean {
  if (body.id !== id) return false;
  const source = body.source as { url?: unknown } | null | undefined;
  return !!source && typeof source === 'object' && source.url === wallSourceUrl(id);
}

/** Google names a creator, the wall account is set, and they differ: the key belongs to another account. */
export function wrongAccount(db: DB, body: Record<string, unknown>): boolean {
  const account = wallConfig(db).account;
  const creator = (body.creator as { email?: unknown } | null | undefined)?.email;
  return !!account && typeof creator === 'string' && !same(creator, account);
}

export const wrongAccountReason = () => `the wall's key belongs to a different account than ${settingName('HOUSE_CALENDAR_WRITE_ACCOUNT')}; run wall-key.sh again with the right address, or mint the key signed in as the wall account`;

/** Forget the cached access token, so the next request runs the grant check and the access proof again. */
export function dropToken(db: DB): void {
  const h = slot(db);
  if (h) h.token = null;
}

/** Tests only: forget the cached key and its state, and set the per-call budget. */
export function resetWallWriter(ms = WRITER_TIMEOUT_MS): void {
  held = null;
  timeoutMs = ms;
}
