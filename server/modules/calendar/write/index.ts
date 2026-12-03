/**
 * ADDING AN EVENT AT THE WALL: lane H's folder (F7, ISC-61 to ISC-69, ISC-117, ISC-141 to
 * ISC-146; plan `calendar-write-plan-v3.md`, release H1).
 *
 * H1 is the server with no screen, shipped dormant: with no wall key set and
 * the parents' switch off, nothing here calls Google and the calendar answers
 * as it did. `writer.ts` is the only file that writes; `index.ts` mounts:
 *
 *   - `POST /api/panel/m/calendar/wall/events`, the wall's add: only inside
 *     `BURROW_WALL_NETS` (404 outside it or when it is unset), then a family
 *     PIN's open wall session (Tasks' `wallActor`; a guest is refused there);
 *   - `GET /wall`, `POST /wall/switch`, `POST /wall/check` under
 *     `/api/m/calendar`, for a parent. `admin: true` also admits a parent's
 *     bound agent holding `calendar:keeper` (`keeperByProxy`, rule of
 *     2026-09-06); one bound to anyone else is refused.
 *
 * H3 adds Pat's voice add (`voice.ts`): `POST /api/m/calendar/events/voice`
 * behind her one gate (`patDoor`), and, fenced like every wall write but with
 * no PIN, the wall's `POST …/wall/events/:id/shown` and `…/:id/undo` for it.
 */

import { audit } from '../../../audit.ts';
import type { DB } from '../../../db.ts';
import { HttpError, badRequest, json, matchPath, notFound } from '../../../lib/http.ts';
import type { Ctx, PanelApiCtx, Route, ViewCtx } from '../../../module.ts';
import { wallActor } from '../../tasks/pin.ts';
import { syncWindow } from '../sync.ts';
import { dayOf, tz } from '../time.ts';
import type { CalendarVoiceAdd, CalendarWallAdds, CalendarWallState, WallMonthEvent } from '../types.ts';
import { eventsBetween } from '../view.ts';
import { addEvent, isStandaloneCalendar, readAddBody, readEventFields, whyNot } from './add.ts';
import { changeEvent } from './change.ts';
import { removeEvent } from './remove.ts';
import { wallNetsOnly } from './fence.ts';
import { ADDS_PER_HOUR, addsAllowed, capUse, notSureCount, setAddsAllowed } from './store.ts';
import { patDoor } from '../../../lib/pat.ts';
import { namePeople } from '../../../lib/guests.ts';
import { markShown, readVoiceBody, undoVoiceAdd, voiceAddNow, voiceAnswer, voiceUndoOffered } from './voice.ts';
import { WallRefusal, wallToken, writerStatus } from './writer.ts';

export const READY: boolean = true;

/** Every wall route that writes; `test/wall-write-nets.test.ts` asks each one from inside and outside the fence. */
export const WALL_WRITE_ROUTES: readonly { method: string; path: string }[] = [
  { method: 'POST', path: '/wall/events' },
  { method: 'PATCH', path: '/wall/events/:id' },
  { method: 'DELETE', path: '/wall/events/:id' },
  // Pat's voice add (H3): its Undo and the wall's word that it drew the bar. No PIN: Undo is the voice add's guard.
  { method: 'POST', path: '/wall/events/:id/undo' },
  { method: 'POST', path: '/wall/events/:id/shown' },
];
/** The two of those that take no PIN. */
const NO_PIN = new Set(['/wall/events/:id/undo', '/wall/events/:id/shown']);

/** One family member the Add page offers for a PIN. */
export type WallPerson = { id: string; name: string; initial: string; parent: boolean };

function wallAdds(db: DB, at: number): CalendarWallAdds {
  const why = whyNot(db, at);
  return {
    allowed: why === null,
    left_this_hour: Math.max(0, ADDS_PER_HOUR - capUse(db, at).used),
    not_sure: notSureCount(db),
    why_not: why?.words ?? null,
  };
}

/** The parents' view: the wall's adding and its Google account. Never an address or a key. */
function wallState(db: DB): CalendarWallState {
  return { ...wallAdds(db, Date.now()), switch_on: addsAllowed(db), writer: writerStatus(db) };
}

async function switchAdds(ctx: Ctx): Promise<CalendarWallState> {
  const body = await ctx.body<unknown>();
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'on' || typeof (body as { on: unknown }).on !== 'boolean') {
    throw badRequest('the switch takes { "on": true } or { "on": false }');
  }
  const on = (body as { on: boolean }).on;
  ctx.db.transaction(() => {
    setAddsAllowed(ctx.db, on);
    audit(ctx.db, ctx.actor, 'calendar.wall.switch', 'wall', { via: 'phone', outcome: on ? 'on' : 'off' });
  }).immediate();
  return wallState(ctx.db);
}

/** Runs the grant check and the access proof again now. */
async function checkWriter(ctx: Ctx): Promise<CalendarWallState> {
  try {
    await wallToken(ctx.db, true);
  } catch (error) {
    if (!(error instanceof WallRefusal)) throw error;
  }
  audit(ctx.db, ctx.actor, 'calendar.wall.check', 'wall', { via: 'phone', outcome: writerStatus(ctx.db).state });
  return wallState(ctx.db);
}

/** The parents' switch and the writer's state. */
export const ROUTES: Route[] = [
  { method: 'GET', path: '/wall', scope: 'calendar:read', admin: true, handler: (ctx) => wallState(ctx.db) },
  { method: 'POST', path: '/wall/switch', scope: 'calendar:write', admin: true, handler: switchAdds },
  { method: 'POST', path: '/wall/check', scope: 'calendar:write', admin: true, handler: checkWriter },
  // Pat's door (H3, voice.ts): not a parent's route, so the router does not gate it on a grown-up; `patDoor` does,
  // first. The add is the wall's own; its one audit row is written here, by Pat's token, with the via and the
  // outcome only. The answer carries what Pat says back, never stored.
  {
    method: 'POST', path: '/events/voice', scope: 'calendar:write',
    handler: async (ctx) => {
      const by = patDoor(ctx);
      const at = Date.now();
      const fields = readVoiceBody(await ctx.body<unknown>(), at, ctx.db);
      const answer = await addEvent(ctx.db, {
        ...fields, adder: by, via: 'voice', actor: ctx.actor,
        record: (db, id, outcome) => audit(db, ctx.actor, 'calendar.wall.add', id, { via: 'voice', outcome }),
      });
      // A key used again for another event adds nothing and says so (voiceAnswer, review M1). Pat names Undo only
      // when the wall offers it for this event now, read after the add (a retry past the window, a late settle: no).
      const undo = answer.body.state === 'saved' && voiceUndoOffered(ctx.db, answer.body.id, Date.now());
      const reply = voiceAnswer(answer, fields, at, undo);
      return json(reply.body, { status: reply.status });
    },
  },
];

const hasTasks = (db: DB) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks_wall_sessions'").get() !== null;

/** The wall's two reads for the Add page, fenced like its writes: who may add, and what the wall added. */
export const WALL_READ_ROUTES: readonly { method: string; path: string }[] = [
  { method: 'GET', path: '/wall/people' },
  { method: 'GET', path: '/wall/events' },
];

/** The family who may hold a PIN at the wall, in the house's order: never a guest. */
function wallPeople(db: DB): WallPerson[] {
  // guests: filtered by helper: SQL role clause, and every name handed out goes through namePeople for the bare wall
  const family = db
    .query<{ id: string; name: string; role: string }, []>(
      "SELECT id, name, role FROM users WHERE role <> 'guest' AND disabled_at IS NULL ORDER BY sort, name",
    )
    .all();
  return namePeople(db, family, '')
    .map(({ id, name, role }) => ({ id, name, initial: Array.from(name)[0]?.toUpperCase() ?? '?', parent: role === 'admin' }));
}

/** Events the wall added and proved its own, from today to the mirror's far edge: what the wall may change or remove. */
function wallAdded(db: DB, at: number): WallMonthEvent[] {
  const zone = tz();
  return eventsBetween(db, dayOf(at, zone), syncWindow(at, zone).toDay, zone, '')
    .filter((event) => event.added_by !== undefined)
    .map(({ location: _location, ...event }) => event);
}

/** The wall's add, change and removal, and the Add page's two reads; null passes the request on. */
export async function writePanelApi(ctx: PanelApiCtx): Promise<Response | null> {
  const read = WALL_READ_ROUTES.find((route) => route.method === ctx.method && route.path === ctx.subPath);
  const write = WALL_WRITE_ROUTES.find((route) => route.method === ctx.method && matchPath(route.path, ctx.subPath));
  if (!read && !write) return null;
  if (!wallNetsOnly(ctx.ip)) throw notFound('no such panel route');
  if (read?.path === '/wall/people') return json({ people: wallPeople(ctx.db) });
  if (read) return json({ events: wallAdded(ctx.db, Date.now()) });
  if (NO_PIN.has(write!.path)) {
    // Pat's voice add, from the wall that shows it: no PIN, only inside its window (voice.ts). Accepted, not
    // changed (voice-add review S3, the lead's ruling of 2026-11-23): any device inside BURROW_WALL_NETS can undo a
    // voice add inside its window or close the window early with `shown`. That is the house network already
    // trusts for the wall's writes; a wall-only address belongs to F14's fence, not to this one setting.
    const payloadId = matchPath(write!.path, ctx.subPath)!.id;
    if (write!.path.endsWith('/shown')) {
      return json(markShown(ctx.db, payloadId, Date.now(), (id) => audit(ctx.db, { kind: 'anon', scopes: [] }, 'calendar.wall.shown', id, { via: 'voice', outcome: 'shown' })));
    }
    // A closed Undo writes nothing at all; an open one is audited inside the removal (remove.ts, via `undo`).
    const answer = await undoVoiceAdd(ctx.db, payloadId, Date.now());
    return json(answer.body, { status: answer.status });
  }
  if (!hasTasks(ctx.db)) throw new HttpError(409, 'adding needs the family PINs', 'conflict');
  const wall = wallActor(ctx.db, ctx.req);
  if (wall.actor.kind !== 'user') throw notFound('no such panel route');
  const editor = { actor: wall.actor, userId: wall.actor.user.id, parent: wall.parent };
  const params = matchPath(write!.path, ctx.subPath)!;
  if (ctx.method === 'POST') {
    const fields = readAddBody(await ctx.body(), Date.now(), { db: ctx.db });
    const answer = await addEvent(ctx.db, { ...fields, adder: wall.actor.user.id, via: 'wall', actor: wall.actor });
    return json(answer.body, { status: answer.status });
  }
  const answer = ctx.method === 'PATCH'
    ? await changeEvent(ctx.db, params.id!, readEventFields(await ctx.body(), Date.now()), editor)
    : await removeEvent(ctx.db, params.id!, editor);
  return json(answer.body, { status: answer.status });
}

/** The wall panel's `adds`; no key at all until the wall's Google account is set up (or standalone mode is active), so the panel is as it was. */
export function panelAdds(ctx: ViewCtx): CalendarWallAdds | undefined {
  if (!isStandaloneCalendar(ctx.db) && writerStatus(ctx.db).state === 'not_set_up') return undefined;
  return wallAdds(ctx.db, ctx.today.getTime());
}

/**
 * The wall panel's `voice_add` (H3): Pat's newest voice add while its Undo
 * stands, or null. No key at all until the wall's Google account is set up (or standalone mode is active), so
 * a dormant panel is as it was.
 */
export function panelVoiceAdd(ctx: ViewCtx): CalendarVoiceAdd | null | undefined {
  if (!isStandaloneCalendar(ctx.db) && writerStatus(ctx.db).state === 'not_set_up') return undefined;
  return voiceAddNow(ctx.db, ctx.today.getTime());
}
