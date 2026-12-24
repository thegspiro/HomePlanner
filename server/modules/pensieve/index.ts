/**
 * PENSIEVE — the family's photos, in the house, in the Burrow.
 *
 * Machine id `pensieve`. A read-only window onto the family photo library in
 * the house Immich: today's memories on the home row and
 * the kitchen wall, and a page where anyone in the family finds a photo by
 * what is in it. Run ISA: `MEMORY/WORK/burrow-pensieve/ISA.md`.
 *
 * THE SHAPE OF THIS MODULE, against the house rule that shared content
 * carries per-person interaction: the shared content is Immich's and stays
 * there. The Burrow owns one thing, who is who (`pensieve_people`), and that
 * is the only thing it exports. Removing this module loses no photo.
 *
 * The key lives only in the server's environment (`deploy/pensieve-key.sh`);
 * `immich.ts` is the one file that uses it, and only in a header.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getUser } from '../../actor.ts';
import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { badRequest, forbidden, json, notFound } from '../../lib/http.ts';
import { firstPanelAnswer, laneFiles, laneList, unclaimedFiles, withLaneFields } from '../../lib/lane-seams.ts';
import { inNets } from '../../lib/nets.ts';
import type { TextNormalization } from '../../lib/text.ts';
import type { BurrowModule, Ctx, ExportFile, PanelApiCtx, RestorePeople } from '../../module.ts';
import * as faces from './faces.ts';
import * as front from './front.ts';
import * as wall from './wall-sources.ts';
import * as servers from './servers.ts';
import * as wallRoutes from './wall-routes.ts';
import * as motion from './motion.ts';
import { assetImageResponse, faceResponse, videoResponse } from './bytes.ts';
import { itemRef, uuid } from './items.ts';
import { PRIMARY_SERVER, serverParam } from './servers.ts';
import { exportMapping, familyPerson, mappingRows, MIGRATIONS as MAPPING_MIGRATIONS, requireParent, restoreMapping, setMapping } from './mapping.ts';
import { MIGRATIONS as SYNC_MIGRATIONS, startPensieve } from './sync.ts';
import {
  dayView, libraryView, mappingView, memberView, memoriesView, panelView, peopleList, peopleView, personView, searchView, slidesView, standInsView, todayView, wallDayHolds,
  wallDayView, wallImageIds, widgetView, yearView,
} from './view.ts';
import { demoFacePath, demoImageResponse, demoPhotoPath, isPensieveDemo } from '../../demo/index.ts';

/**
 * Pensieve is for the family (C2). The router already refuses a guest, who
 * can never hold `pensieve:read`; this is the same answer inside the handler,
 * for a person or for the agent bound to one, read live on every request.
 */
function familyViewer(ctx: Ctx): string {
  const id = ctx.actor.kind === 'user' ? ctx.actor.user.id : ctx.actor.kind === 'agent' ? ctx.actor.user_id : null;
  const person = id ? getUser(ctx.db, id) : null;
  if (!person || person.disabled_at || person.role === 'guest') throw forbidden('Pensieve is for the family.');
  return person.id;
}

const now = () => Date.now();

/**
 * The wall's doors, all GET, none with a login.
 *
 * Anyone the wall answers gets a preview of a photo in today's slide set,
 * or of a stand-in while today has none, and nothing else (C22). The wall's own networks, the ones named in
 * `BURROW_WALL_NETS`, also get the memories viewer (wall memories ISA,
 * ISC-20, ISC-21, ISC-30): the stored set's photos by year, a preview or a
 * thumbnail of any of them, and, one year at a time, every photo of that
 * year's day (ISC-31, ISC-36) with its bytes. Unset, or from any other
 * address, those answer 404 and the viewer works on the slides. Every picture is still
 * visibility-checked, so a photo archived since the last poll stays hidden,
 * and a video's poster is never served as a photo.
 *
 * A photo's address names its server (`/asset/<server>/<id>/…`; the older
 * `/asset/<id>/…` means `primary`). It answers only when that server's own
 * set holds the id, so another server's id is a 404 before any Immich is asked.
 */
async function wallPhotosApi({ db, req, ip, method, subPath }: PanelApiCtx): Promise<Response | null> {
  if (method !== 'GET') return null;
  const demo = isPensieveDemo(db);
  const wide = demo || inNets(ip, process.env.BURROW_WALL_NETS);
  if (subPath === '/memories') return wide ? json(memoriesView(db, now())) : null;
  const wholeDay = /^\/memories\/(\d{4})$/.exec(subPath);
  if (wholeDay) return wide ? json(await wallDayView(db, wholeDay[1], now())) : null;
  const match = /^\/asset\/(?:([^/]+)\/)?([^/]+)\/(preview|thumb)$/.exec(subPath);
  if (!match) return null;
  const server = match[1] === undefined ? PRIMARY_SERVER : serverParam(match[1]);
  if (demo && server === PRIMARY_SERVER) {
    const p = demoPhotoPath(match[2]!);
    if (p) return demoImageResponse(p);
  }
  const id = uuid(match[2]);
  if (!server || !id) throw notFound('no such photo');
  const size = match[3] === 'thumb' ? 'thumbnail' : 'preview';
  const slide = size === 'preview' && (slidesView(db).ids.has(itemRef(server, id)) || standInsView(db).ids.has(itemRef(server, id)));
  if (!(slide || (wide && (wallImageIds(db, server).has(id) || await wallDayHolds(db, server, id, now()))))) throw notFound('no such photo');
  return assetImageResponse(db, server, id, size, req.signal, { wall: true });
}

/** A family read of a photo's thumbnail or preview; demo photos stand in for `primary`'s. */
function imageRoute(ctx: Ctx, server: string | undefined, size: 'thumbnail' | 'preview'): Promise<Response> | Response {
  familyViewer(ctx);
  if (isPensieveDemo(ctx.db) && serverParam(server) === PRIMARY_SERVER) {
    const p = demoPhotoPath(ctx.params.id ?? '');
    if (p) return demoImageResponse(p);
  }
  return assetImageResponse(ctx.db, server, ctx.params.id, size, ctx.req.signal);
}

/** A family read of a person's face; demo faces stand in for `primary`'s. */
function faceRoute(ctx: Ctx, server: string | undefined): Promise<Response> | Response {
  familyViewer(ctx);
  if (isPensieveDemo(ctx.db) && serverParam(server) === PRIMARY_SERVER) {
    const p = demoFacePath(ctx.params.id ?? '');
    if (p) return demoImageResponse(p);
  }
  return faceResponse(ctx.db, server, ctx.params.id, ctx.req.signal);
}

type MappingChange = { server: string; personId: string; target: string | null; immichName: string };

/**
 * A parent's link of an Immich person on one server to someone in the family,
 * or its clearing (`{ userId: null }`), checked: the person must be one that
 * server names now, or one already linked there (so a link can be cleared
 * while Immich is away). The handler writes it and audits it with the server.
 */
async function mappingChange(ctx: Ctx, rawServer: unknown): Promise<MappingChange> {
  requireParent(ctx);
  const server = serverParam(rawServer);
  const personId = uuid(ctx.params.personId);
  if (!server || !personId) throw notFound('no such person');
  const body = await ctx.body<unknown>();
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join(',') !== 'userId') {
    throw badRequest('Send { userId }: someone in the family, or null to clear.');
  }
  const wanted = (body as { userId: unknown }).userId;
  const target = wanted === null ? null : familyPerson(ctx.db, wanted)?.id;
  if (target === undefined) throw badRequest('Choose someone in the family.');
  const immichName = peopleList(ctx.db, null, server).find(person => person.id === personId)?.immichName
    ?? mappingRows(ctx.db).find(row => row.server === server && row.person_id === personId)?.immich_name;
  if (!immichName) throw notFound('no such person');
  return { server, personId, target, immichName };
}

/**
 * THE SEAMS (run ISA wall-kit, foundation A-R1). Faces
 * (`faces.ts`), the front page's settings (`front.ts`) and the moving half of
 * a Live Photo (`motion.ts`) are lane stubs, each off until its lane sets
 * `READY` (`server/lib/lane-seams.ts`). Off, they add no migration, route,
 * panel field, wall route or export file, and Pensieve answers as before.
 */
function exportPensieve(db: DB, text?: TextNormalization): ExportFile[] {
  return [
    ...exportMapping(db),
    ...(faces.READY ? faces.exportFaces(db, text) : []),
    ...(front.READY ? front.exportFront(db, text) : []),
    ...wall.exportWall(db),
    ...servers.exportServers(db),
  ];
}

/** Each lane reads exactly the files it names, the people list reads the rest, all in one transaction. */
function restorePensieve(db: DB, files: readonly ExportFile[], people: RestorePeople, text: TextNormalization): void {
  const faceFiles = laneFiles(files, faces, faces.FILES);
  const frontFiles = laneFiles(files, front, front.FILES);
  const wallFiles = files.filter((f) => wall.FILES.includes(f.path));
  const serverFiles = files.filter((f) => servers.FILES.includes(f.path));
  const rest = unclaimedFiles(files, [faceFiles, frontFiles, wallFiles, serverFiles]);
  db.transaction(() => {
    restoreMapping(db, rest, people);
    servers.restoreServers(db, serverFiles, people);
    if (faces.READY) faces.restoreFaces(db, faceFiles, people, text);
    if (front.READY) front.restoreFront(db, frontFiles, people, text);
    wall.restoreWall(db, wallFiles, people);
  })();
}

export const pensieve: BurrowModule = {
  id: 'pensieve',
  title: 'Pensieve',
  nav: { label: 'Pensieve', glyph: '🌀', href: '/pensieve', order: 77 },
  migrations: [
    { name: 'pensieve/001_schema.sql', sql: readFileSync(join(import.meta.dir, 'schema.sql'), 'utf8') },
    ...laneList(faces, faces.MIGRATIONS),
    ...laneList(front, front.MIGRATIONS),
    ...wall.MIGRATIONS,
    ...servers.MIGRATIONS,
    ...SYNC_MIGRATIONS,
    ...MAPPING_MIGRATIONS,
    ...laneList(motion, motion.MIGRATIONS),
  ],
  routes: [
    { method: 'GET', path: '/today', scope: 'pensieve:read', handler: ctx => {
      return todayView(ctx.db, now(), familyViewer(ctx));
    } },
    // "+N more" on a chapter: every photo of that year on the day (C43).
    { method: 'GET', path: '/today/:year', scope: 'pensieve:read', handler: ctx => {
      return dayView(ctx.db, ctx.params.year, now(), familyViewer(ctx), ctx.req.signal);
    } },
    // The year rail: every year in the library, from the last sync (C42).
    { method: 'GET', path: '/years', scope: 'pensieve:read', handler: ctx => {
      familyViewer(ctx);
      return libraryView(ctx.db, now());
    } },
    // One year of the library, newest first, a page at a time across every server (C42): `?cursor=`, or `?page=` in a house of `.env` alone.
    { method: 'GET', path: '/year/:year', scope: 'pensieve:read', handler: ctx => {
      return yearView(ctx.db, ctx.params.year, ctx.url.searchParams.get('page'), familyViewer(ctx), ctx.req.signal, ctx.url.searchParams.get('cursor'));
    } },
    { method: 'GET', path: '/search', scope: 'pensieve:read', handler: ctx => {
      return searchView(ctx.db, ctx.url.searchParams.get('q'), familyViewer(ctx), ctx.req.signal);
    } },
    { method: 'GET', path: '/people', scope: 'pensieve:read', handler: ctx => {
      return peopleView(ctx.db, now(), familyViewer(ctx));
    } },
    // A person and their face, on the server the address names. The older addresses mean `primary`.
    { method: 'GET', path: '/person/:id', scope: 'pensieve:read', handler: ctx => {
      return personView(ctx.db, PRIMARY_SERVER, ctx.params.id, familyViewer(ctx), ctx.req.signal);
    } },
    // Before `/person/:server/:id`, which has as many segments: first match wins.
    { method: 'GET', path: '/person/:id/face', scope: 'pensieve:read', handler: ctx => faceRoute(ctx, PRIMARY_SERVER) },
    { method: 'GET', path: '/person/:server/:id', scope: 'pensieve:read', handler: ctx => {
      return personView(ctx.db, ctx.params.server, ctx.params.id, familyViewer(ctx), ctx.req.signal);
    } },
    { method: 'GET', path: '/person/:server/:id/face', scope: 'pensieve:read', handler: ctx => faceRoute(ctx, ctx.params.server) },
    // A family member's page: every person linked to them on every server, newest first, a page at a time (`?cursor=`).
    { method: 'GET', path: '/member/:userId', scope: 'pensieve:read', handler: ctx => {
      return memberView(ctx.db, ctx.params.userId, ctx.url.searchParams.get('cursor'), familyViewer(ctx), ctx.req.signal);
    } },
    // A photo's or video's bytes, from the server its address names; the older addresses mean `primary`.
    { method: 'GET', path: '/asset/:id/thumb', scope: 'pensieve:read', handler: ctx => imageRoute(ctx, PRIMARY_SERVER, 'thumbnail') },
    { method: 'GET', path: '/asset/:id/preview', scope: 'pensieve:read', handler: ctx => imageRoute(ctx, PRIMARY_SERVER, 'preview') },
    { method: 'GET', path: '/asset/:id/video', scope: 'pensieve:read', handler: ctx => {
      familyViewer(ctx);
      return videoResponse(ctx.db, PRIMARY_SERVER, ctx.params.id, ctx.req);
    } },
    { method: 'GET', path: '/asset/:server/:id/thumb', scope: 'pensieve:read', handler: ctx => imageRoute(ctx, ctx.params.server, 'thumbnail') },
    { method: 'GET', path: '/asset/:server/:id/preview', scope: 'pensieve:read', handler: ctx => imageRoute(ctx, ctx.params.server, 'preview') },
    { method: 'GET', path: '/asset/:server/:id/video', scope: 'pensieve:read', handler: ctx => {
      familyViewer(ctx);
      return videoResponse(ctx.db, ctx.params.server, ctx.params.id, ctx.req);
    } },
    { method: 'GET', path: '/mapping', scope: 'pensieve:read', admin: true, handler: ctx => {
      requireParent(ctx);
      return mappingView(ctx.db);
    } },
    // The older address means `primary`, so a page open from before servers keeps working.
    { method: 'PUT', path: '/mapping/:personId', scope: 'pensieve:write', admin: true, handler: async ctx => {
      const { server, personId, target, immichName } = await mappingChange(ctx, PRIMARY_SERVER);
      ctx.db.transaction(() => {
        setMapping(ctx.db, server, personId, target, immichName);
        audit(ctx.db, ctx.actor, 'pensieve.mapping.set', personId, { server, userId: target });
      }).immediate();
      return { ok: true };
    } },
    { method: 'PUT', path: '/mapping/:server/:personId', scope: 'pensieve:write', admin: true, handler: async ctx => {
      const { server, personId, target, immichName } = await mappingChange(ctx, ctx.params.server);
      ctx.db.transaction(() => {
        setMapping(ctx.db, server, personId, target, immichName);
        audit(ctx.db, ctx.actor, 'pensieve.mapping.set', personId, { server, userId: target });
      }).immediate();
      return { ok: true };
    } },
    ...laneList(faces, faces.ROUTES),
    ...laneList(front, front.ROUTES),
    ...wallRoutes.ROUTES,
  ],
  widget: ctx => widgetView(ctx.db, ctx.today.getTime(), ctx.userId),
  panel: ctx => withLaneFields(panelView(ctx.db, ctx.today.getTime()), [
    ['people', faces, () => faces.panelPeople(ctx)],
    ['front', front, () => front.panelFront(ctx)],
  ]),
  /** The wall's photo doors (`wallPhotosApi`), then each lane's that is on: the face read, the motion read. */
  panelApi: ctx => firstPanelAnswer(ctx, wallPhotosApi, [
    [faces, faces.facesPanelApi],
    [motion, motion.motionPanelApi],
  ]),
  exportContent: exportPensieve,
  restore: restorePensieve,
  start: startPensieve,
};
