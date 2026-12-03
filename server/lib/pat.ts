/**
 * PAT'S VOICE DOORS: ONE GATE (wall beats Skylight, run ISA F13 ISC-123; the
 * lead's call of 2026-11-22 15:24).
 *
 * Pat is the house's voice assistant. When someone speaks to her, Home
 * Assistant calls the Burrow with Pat's own token. Her doors are dinner's
 * (`POST /api/m/grocery/dinner/voice`), countdowns' (`POST
 * /api/m/calendar/countdowns/voice`) and, later, the calendar's voice add.
 * Every one of them calls `patDoor` first, and it answers yes only when all of
 * these hold:
 *
 * - the request did not come through the public door: any `cf-connecting-ip`
 *   is a 404, as on every wall route;
 * - both settings are set: `BURROW_PAT_TOKEN_ID` (the id of Pat's token) and
 *   `BURROW_PAT_USERNAME` (her house account's username). Unset, every door is
 *   closed;
 * - the request's source address is inside the wall's own networks
 *   (`BURROW_WALL_NETS`, through `inNets`; unset means closed), because Home
 *   Assistant lives on the house network;
 * - the caller is the agent token with exactly that id, bound to an enabled
 *   guest account with exactly that username;
 * - that token's STORED scopes are exactly `PAT_HOUSE_SCOPES`, no more and no
 *   fewer, so a token minted wider than her doors need opens none of them.
 *
 * A parent's own agent reaches the same controls through the parents' routes
 * (the Dinner page's `PUT /dinner/:day`, `POST /countdowns`), so these doors
 * are Pat's alone. Pat's Zone Mode token is a different token, bound to a
 * parent, and nothing here reads or changes it.
 */
import type { Ctx } from '../module.ts';
import { getUser } from '../actor.ts';
import { forbidden, notFound } from './http.ts';
import { hasUntrustedProxyHeader, inNets } from './nets.ts';

/**
 * The write scopes of the modules Pat's three voice doors live in (dinner in
 * Grocery; countdowns and the voice add in the Calendar), and nothing else.
 * Her token holds exactly these. Every one of her doors is a POST whose route
 * asks for the write scope alone, and a door answers her from the database
 * itself, so she needs no read scope: a token that could read the calendar or
 * the list on the ordinary routes, which no network fence covers, would be
 * wider than her doors (the lead's call, 2026-11-22 18:34).
 */
export const PAT_HOUSE_SCOPES: readonly string[] = Object.freeze([
  'calendar:write',
  'grocery:write',
]);

/** Exactly the same list of scopes, in any order, with nothing repeated. */
function sameScopes(stored: string[]): boolean {
  const want = [...PAT_HOUSE_SCOPES].sort();
  const have = [...stored].sort();
  return have.length === want.length && have.every((scope, index) => scope === want[index]);
}

/**
 * The one gate for Pat's voice doors. Returns Pat's house account id, or
 * throws: 404 for the public door, 403 for everything else.
 */
export function patDoor(ctx: Ctx): string {
  if (ctx.req.headers.has('cf-connecting-ip') || hasUntrustedProxyHeader(ctx.req)) throw notFound();
  const tokenId = process.env.BURROW_PAT_TOKEN_ID?.trim();
  const username = process.env.BURROW_PAT_USERNAME?.trim();
  if (!tokenId || !username) throw forbidden("Pat's voice doors are not switched on");
  if (!inNets(ctx.ip, process.env.BURROW_WALL_NETS)) throw forbidden("Pat's voice doors answer only the house's own network");
  if (ctx.actor.kind !== 'agent' || ctx.actor.id !== tokenId || !ctx.actor.user_id) throw forbidden("this is Pat's door");
  const pat = getUser(ctx.db, ctx.actor.user_id);
  if (!pat || pat.disabled_at || pat.role !== 'guest' || pat.username !== username) throw forbidden("this is Pat's door");
  const row = ctx.db
    .query<{ scopes: string }, [string]>('SELECT scopes FROM agent_tokens WHERE id = ? AND revoked_at IS NULL')
    .get(ctx.actor.id);
  if (!row || !sameScopes(row.scopes.split(/\s+/).filter(Boolean))) throw forbidden("Pat's token holds other scopes than her doors need");
  return pat.id;
}

/**
 * Refuses Pat's house token (`BURROW_PAT_TOKEN_ID`, or an agent token bound to
 * the guest `BURROW_PAT_USERNAME`) with 403 on any route outside her voice doors.
 */
export function refusePatHouseToken(ctx: Ctx): void {
  if (ctx.actor.kind !== 'agent') return;
  const tokenId = process.env.BURROW_PAT_TOKEN_ID?.trim();
  if (tokenId && ctx.actor.id === tokenId) {
    throw forbidden("Pat's token opens only her voice doors");
  }
  const username = process.env.BURROW_PAT_USERNAME?.trim();
  if (username && ctx.actor.user_id) {
    const user = getUser(ctx.db, ctx.actor.user_id);
    if (user && user.role === 'guest' && user.username === username) {
      throw forbidden("Pat's token opens only her voice doors");
    }
  }
}
