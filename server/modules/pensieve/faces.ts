/**
 * FACES: lane C's file (run ISA wall-kit F1, ISC-10 to
 * ISC-19, ISC-103).
 *
 * Each of the family has a face mark on the wall: the face the photo library
 * already knows them by, chosen by a parent on a signed-in phone, or their
 * letter when none is chosen. A parent also lists the names an event's title
 * may call each person (their first name always, and the nicknames a parent
 * lists); the wall reads the
 * titles for those names (`client/src/wall/people/match.ts`).
 *
 * What is stored is ids and the listed names only (`pensieve_faces`), exported
 * as `pensieve/faces.json`. The face itself stays in the house Immich: it is
 * served from there, through the cache Pensieve already keeps, on two doors
 * only: the wall's login-free read from inside `BURROW_WALL_NETS` (refused
 * when that setting is unset), and the signed-in family's existing
 * `/person/:id/face`. Never in an export, an audit row or a commit.
 */

import { audit } from '../../audit.ts';
import { demoFacePath, demoImageResponse, isPensieveDemo } from '../../demo/index.ts';
import type { DB, Migration } from '../../db.ts';
import { badRequest, HttpError, notFound } from '../../lib/http.ts';
import type { PanelAnswer } from '../../lib/lane-seams.ts';
import { inNets } from '../../lib/nets.ts';
import { nameFor } from '../../lib/guests.ts';
import { exactKeys, fileText, jsonRows } from '../../lib/restore.ts';
import { hasLineBreak, type TextNormalization } from '../../lib/text.ts';
import type { Ctx, ExportFile, PanelApiCtx, RestorePeople, Route, ViewCtx } from '../../module.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { faceResponse } from './bytes.ts';
import { facePath, itemRef, uuid } from './items.ts';
import { familyPerson, mappingRows, requireParent, setMapping } from './mapping.ts';
import { storedPeoples } from './sync.ts';
import { immichConfig } from './immich.ts';
import { PRIMARY_SERVER, registeredIds, serverNames, serverParam, serverRows } from './servers.ts';
import { knownPerson, peopleList, type PensievePerson } from './view.ts';

export const READY: boolean = true;

export const MIGRATIONS: Migration[] = [
  { name: 'pensieve/002_faces.sql', sql: readFileSync(join(import.meta.dir, '002_faces.sql'), 'utf8') },
];

const FILE = 'pensieve/faces.json';

/** The export paths `restoreFaces` reads. */
export const FILES: readonly string[] = [FILE];

/** One family member as the wall draws them: shaped like `WallPerson` in `client/src/api.ts`. */
export type WallPersonView = { id: string; name: string; names: string[]; face: string | null };

// ── the names a title may call someone ──────────────────────────────────────

/** The most names one person may go by. */
export const MAX_NAMES = 8;
/** The longest one name may be. */
export const MAX_NAME = 24;

/**
 * Words that name a parent by their role. They are everyone's mom or dad, so a
 * title holding one says nothing about whose event it is, and no parent may
 * list one (ISC-103). The wall's reader refuses them too.
 */
export const NO_FACE_WORDS: readonly string[] = ['mom', 'dad', 'mommy', 'daddy'];

/** Letters, joined by a single space, apostrophe, full stop (with or without a space after) or hyphen; it may end in a full stop. */
const NAME = /^[\p{L}\p{M}]+(?:(?:\. |[ '’.-])[\p{L}\p{M}]+)*\.?$/u;

const fold = (name: string) => name.normalize('NFC').toLocaleLowerCase('en-US');
/** Mom, Dad, Mommy or Daddy, in any case, with or without the full stop a name may end in. */
const roleWord = (name: string) => NO_FACE_WORDS.includes(fold(name).replace(/\.$/, ''));

/** A person's first name, the name they go by when a parent has listed none. */
export function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return NAME.test(first) ? first : '';
}

/**
 * The names a parent typed, cleaned: each trimmed, its spaces folded to one,
 * letters only (with a space, apostrophe, full stop or hyphen between them), at
 * most 24 long, never Mom, Dad, Mommy or Daddy; the same name twice is kept
 * once; at most eight. Throws a 400 that says which rule a name broke.
 */
export function cleanNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw badRequest('Send { names }: a list of the names this person goes by.');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string') throw badRequest('Each name must be words.');
    if (hasLineBreak(value)) throw badRequest('Each name is one line.');
    const name = value.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!name) continue;
    if (name.length > MAX_NAME) throw badRequest(`"${name.slice(0, MAX_NAME)}..." is longer than ${MAX_NAME} letters.`);
    if (!NAME.test(name)) throw badRequest(`"${name}" can hold only letters, with a space, apostrophe or hyphen between them.`);
    if (roleWord(name)) throw badRequest(`"${name}" is everyone's ${fold(name).startsWith('m') ? 'mom' : 'dad'}, so it never picks out one person.`);
    if (seen.has(fold(name))) continue;
    seen.add(fold(name));
    out.push(name);
  }
  if (out.length > MAX_NAMES) throw badRequest(`One person can go by at most ${MAX_NAMES} names.`);
  return out;
}

// ── the stored rows ──────────────────────────────────────────────────────────

type FaceRow = { user_id: string; server: string; person_id: string | null; names: string };
type Member = { id: string; name: string; username: string | null };
/** A chosen face: the person on one server (the parent picks which), or none. */
type Chosen = { server: string; personId: string } | null;

function faceRows(db: DB): Map<string, { face: Chosen; names: string[] }> {
  const rows = db.query<FaceRow, []>('SELECT user_id, server, person_id, names FROM pensieve_faces ORDER BY user_id').all();
  return new Map(rows.map((row) => [row.user_id, {
    face: row.person_id ? { server: row.server, personId: row.person_id } : null,
    names: JSON.parse(row.names) as string[],
  }]));
}

/** Everyone in the family, in family order: enabled, never a guest. */
function members(db: DB): Member[] {
  return db.query<Member, []>(
    // guests: filtered by helper: SQL role clause; every name handed out goes through nameFor for its viewer
    "SELECT id, name, username FROM users WHERE role <> 'guest' AND disabled_at IS NULL ORDER BY sort, name",
  ).all();
}

/**
 * The names a title may call this person: always their own first name, then
 * the nicknames a parent listed, each once. The list a parent types only adds
 * names, so no saved list can stop a title saying their first name from
 * wearing their face (the lead's call, 2026-11-22 14:01). Mom, Dad, Mommy and
 * Daddy are never among them.
 */
function namesOf(member: Member, listed: readonly string[] | undefined): string[] {
  const first = firstName(member.name);
  const out = first && !roleWord(first) ? [first] : [];
  for (const name of listed ?? []) if (!out.some((kept) => fold(kept) === fold(name))) out.push(name);
  return out;
}

/** True when a person goes by no name but their first: no nickname is listed beyond it. */
function firstNameOnly(member: Pick<Member, 'name'>, listed: readonly string[] | undefined): boolean {
  const first = fold(firstName(member.name));
  return (listed ?? []).every((name) => fold(name) === first);
}

/** Who already goes by `name`, other than `except`: the second person may not take it. */
function takenBy(db: DB, name: string, except: string): Member | null {
  const rows = faceRows(db);
  const wanted = fold(name);
  return members(db).find((member) => member.id !== except && namesOf(member, rows.get(member.id)?.names).some((n) => fold(n) === wanted)) ?? null;
}

function write(db: DB, userId: string, face: Chosen, names: readonly string[]): void {
  if (face === null && names.length === 0) {
    db.query('DELETE FROM pensieve_faces WHERE user_id = ?').run(userId);
    return;
  }
  // A row with no face is `primary`'s: the server names only where a chosen face lives.
  db.query(
    `INSERT INTO pensieve_faces (user_id, server, person_id, names) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET server = excluded.server, person_id = excluded.person_id, names = excluded.names`,
  ).run(userId, face?.server ?? PRIMARY_SERVER, face?.personId ?? null, JSON.stringify(names));
}

/** A chosen face its server still knows; a face it has since hidden or forgotten, or a server gone, is no face at all. */
function knownFace(db: DB, face: Chosen | undefined): Chosen {
  return face && knownPerson(db, face.server, face.personId, null) ? face : null;
}

/**
 * The wall's own address for a person's face, naming the server the face is
 * on. `v` names the chosen face, so a new pick is never an old cached picture.
 */
export function wallFaceSrc(server: string, userId: string, personId: string): string {
  return `/api/panel/m/pensieve/face/${server}/${encodeURIComponent(userId)}?v=${personId.slice(0, 8)}`;
}

// ── the wall ─────────────────────────────────────────────────────────────────

/** The wall panel's `people`, in family order (ISC-10, ISC-12). */
export function panelPeople(ctx: ViewCtx): WallPersonView[] | undefined {
  const rows = faceRows(ctx.db);
  const demo = isPensieveDemo(ctx.db);
  return members(ctx.db).map((member) => {
    const row = rows.get(member.id);
    const face = knownFace(ctx.db, row?.face);
    return {
      id: member.id,
      name: nameFor(ctx.db, member.id, member.name, null),
      names: namesOf(member, row?.names),
      face: face ? wallFaceSrc(face.server, member.id, face.personId) : demo ? wallFaceSrc(PRIMARY_SERVER, member.id, '00000000') : null,
    };
  });
}

/** `/face/<server>/<user>`, or the older `/face/<user>`, which means `primary`. */
const WALL_FACE = /^\/face\/(?:([^/]+)\/)?([A-Za-z0-9_-]{1,64})$/;

export function facesPanelApi({ db, req, ip, method, subPath }: PanelApiCtx): PanelAnswer {
  const match = WALL_FACE.exec(subPath);
  if (method !== 'GET' || !match) return null;
  const server = match[1] === undefined ? PRIMARY_SERVER : serverParam(match[1]);
  if (isPensieveDemo(db) && server === PRIMARY_SERVER) {
    const p = demoFacePath(match[2]!);
    if (p) return demoImageResponse(p);
  }
  if (!inNets(ip, process.env.BURROW_WALL_NETS)) return null;
  // The address names the server the face was chosen on; any other server's address has none.
  const member = server ? familyPerson(db, match[2]) : null;
  const face = member ? knownFace(db, faceRows(db).get(member.id)?.face) : null;
  if (!face || face.server !== server) throw notFound('no such face');
  return faceResponse(db, face.server, face.personId, req.signal);
}

// ── the parents' page ───────────────────────────────────────────────────────

/** What the parents' Faces page reads, and what every change answers with. */
export type FacesPage = {
  /** Whether the photo library can be asked for faces at all. */
  library_connected: boolean;
  people: {
    id: string;
    name: string;
    /** The names a title may call them. */
    names: string[];
    /** True when no nickname is listed and they go by their first name alone. */
    first_name_only: boolean;
    /** The chosen face's library id, or null for the letter. */
    photo: string | null;
    /** The server the chosen face is on, or null for the letter. */
    server: string | null;
    /** The chosen face for a signed-in phone, or null. */
    face: string | null;
    /**
     * Every Immich person linked to them, on every server, in registry order then Immich name. `face` is null for a
     * stale link: its person is not in the current list (server offline, renamed away, or its key unreadable).
     */
    links: { server: string; serverName: string; personId: string; immichName: string; face: string | null }[];
  }[];
  /**
   * The faces every server's photo library knows, by the name the family uses, each with its server, the name
   * Immich gives it, and the family member it is linked to, or null.
   */
  library: { id: string; server: string; serverName: string; name: string; immichName: string; face: string; linkedTo: { userId: string; name: string } | null }[];
  /**
   * More than one server is configured (the `.env` one, if set, and every page server, a broken key or one past the
   * cap included): server labels show, so a stale link on a server that cannot be read keeps its label.
   */
  multiServer: boolean;
  /** Named Immich people, on registered servers, linked to nobody. */
  unlinkedCount: number;
};

type Link = FacesPage['people'][number]['links'][number];

/**
 * Every member's links, by member: each `pensieve_people` row, with its face while the person is in the current
 * list, else none (a stale link, kept so it can be removed). Registry order, then Immich name; a row on a server
 * not registered now (its key is missing or unreadable, it is past the cap, or it is `primary` with `.env` unset)
 * comes last, never dropped.
 */
function memberLinks(db: DB, library: readonly PensievePerson[]): Map<string, Link[]> {
  const listed = new Map(library.map((person) => [itemRef(person.server, person.id), person]));
  const serverName = serverNames(db);
  const order = registeredIds(db);
  const rank = (server: string) => (order.includes(server) ? order.indexOf(server) : order.length);
  const out = new Map<string, Link[]>();
  for (const row of mappingRows(db)) {
    const person = listed.get(itemRef(row.server, row.person_id));
    const list = out.get(row.user_id) ?? [];
    list.push({
      server: row.server,
      serverName: serverName.get(row.server) ?? row.server,
      personId: row.person_id,
      immichName: person?.immichName ?? row.immich_name,
      face: person?.face ?? null,
    });
    out.set(row.user_id, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => rank(a.server) - rank(b.server) || a.server.localeCompare(b.server) || a.immichName.localeCompare(b.immichName));
  }
  return out;
}

function facesPage(db: DB, viewerId: string): FacesPage {
  const rows = faceRows(db);
  const library = peopleList(db, viewerId);
  const links = memberLinks(db, library);
  const shown = new Map<string, string>();
  const people = members(db).map((member) => {
    const row = rows.get(member.id);
    const face = knownFace(db, row?.face);
    const name = nameFor(db, member.id, member.name, viewerId);
    shown.set(member.id, name);
    return {
      id: member.id,
      name,
      names: namesOf(member, row?.names),
      first_name_only: firstNameOnly(member, row?.names),
      photo: face?.personId ?? null,
      server: face?.server ?? null,
      face: face ? facePath('/api/m/pensieve', face.server, face.personId) : null,
      links: links.get(member.id) ?? [],
    };
  });
  return {
    library_connected: storedPeoples(db).length > 0,
    people,
    library: library.map((person) => {
      const linkedName = person.userId === null ? undefined : shown.get(person.userId);
      return {
        id: person.id,
        server: person.server,
        serverName: person.serverName,
        name: person.name,
        immichName: person.immichName,
        face: person.face,
        linkedTo: person.userId !== null && linkedName !== undefined ? { userId: person.userId, name: linkedName } : null,
      };
    }),
    multiServer: (immichConfig() ? 1 : 0) + serverRows(db).length > 1,
    unlinkedCount: library.filter((person) => person.userId === null).length,
  };
}

/**
 * Who holds the link to `server`'s `personId`, if anyone: `live` while they are still in the family. A link held by
 * someone disabled (or since made a guest) is free to take; the write that takes it names them as `movedFrom`.
 */
function linkHolder(db: DB, server: string, personId: string): { userId: string; live: { id: string; name: string } | null } | null {
  const row = db.query<{ user_id: string }, [string, string]>('SELECT user_id FROM pensieve_people WHERE server = ? AND person_id = ?').get(server, personId);
  return row ? { userId: row.user_id, live: familyPerson(db, row.user_id) } : null;
}

/** The audit meta of a link written for `userId`, naming who held it before when someone did. */
function linkMeta(server: string, userId: string, held: { userId: string } | null): Record<string, unknown> {
  return held ? { server, userId, movedFrom: held.userId } : { server, userId };
}

function target(ctx: Ctx): { id: string; name: string } {
  const member = familyPerson(ctx.db, ctx.params.id);
  if (!member) throw notFound('no such person in the family');
  return member;
}

function bodyOf(raw: unknown, keys: string[], message: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !exactKeys(raw as Record<string, unknown>, keys)) throw badRequest(message);
  return raw as Record<string, unknown>;
}

/** A parent's face pick and clear, the names each person goes by, and the Immich people linked to them, on a phone (ISC-11, ISC-12). */
export const ROUTES: Route[] = [
  { method: 'GET', path: '/faces', scope: 'pensieve:read', admin: true, handler: ctx => {
    const viewer = requireParent(ctx);
    return facesPage(ctx.db, viewer);
  } },
  // Choose a face a server's photo library knows (`{ server, personId }`; `{ personId }` alone means `primary`), or
  // null to go back to the letter.
  { method: 'PUT', path: '/faces/:id/photo', scope: 'pensieve:write', admin: true, handler: async ctx => {
    const viewer = requireParent(ctx);
    const member = target(ctx);
    const message = 'Send { server, personId }: a face a photo library knows, or null for the letter.';
    const raw = await ctx.body<unknown>();
    const withServer = !!raw && typeof raw === 'object' && !Array.isArray(raw) && 'server' in raw;
    const wanted = bodyOf(raw, withServer ? ['server', 'personId'] : ['personId'], message);
    let face: Chosen = null;
    let immichName = '';
    if (wanted.personId !== null) {
      const server = withServer ? serverParam(wanted.server) : PRIMARY_SERVER;
      const personId = uuid(wanted.personId);
      const person = server && personId ? knownPerson(ctx.db, server, personId, null) : null;
      if (!server || !personId || !person) throw badRequest('Choose a face the photo library knows.');
      face = { server, personId };
      immichName = person.immichName;
    }
    ctx.db.transaction(() => {
      write(ctx.db, member.id, face, faceRows(ctx.db).get(member.id)?.names ?? []);
      audit(ctx.db, ctx.actor, face ? 'pensieve.face.chosen' : 'pensieve.face.cleared', member.id, face ? { server: face.server } : {});
      // A face nobody holds (no `pensieve_people` row) is linked to them too. One with any row, theirs, another
      // member's, or a disabled member's or guest's, is the portrait alone: a portrait never moves anyone's photos,
      // so a member disabled for a while gets theirs back when re-enabled. Clearing never unlinks.
      if (face && !linkHolder(ctx.db, face.server, face.personId)) {
        setMapping(ctx.db, face.server, face.personId, member.id, immichName);
        audit(ctx.db, ctx.actor, 'pensieve.mapping.set', face.personId, { server: face.server, userId: member.id });
      }
    }).immediate();
    return facesPage(ctx.db, viewer);
  } },
  // Link an Immich person to this member (`{ server, personId }`). One linked to someone else in the family is a
  // 409 naming them, unless the body says `move: true`; one already theirs writes nothing.
  { method: 'PUT', path: '/faces/:id/links', scope: 'pensieve:write', admin: true, handler: async ctx => {
    const viewer = requireParent(ctx);
    const member = target(ctx);
    const message = 'Send { server, personId }, with move: true to take them from someone else.';
    const raw = await ctx.body<unknown>();
    const withMove = !!raw && typeof raw === 'object' && !Array.isArray(raw) && 'move' in raw;
    const wanted = bodyOf(raw, withMove ? ['server', 'personId', 'move'] : ['server', 'personId'], message);
    if (withMove && wanted.move !== true) throw badRequest(message);
    const server = serverParam(wanted.server);
    if (!server) throw badRequest(message);
    const person = knownPerson(ctx.db, server, wanted.personId, null);
    if (!person) throw badRequest('Choose a face the photo library knows.');
    ctx.db.transaction(() => {
      const held = linkHolder(ctx.db, server, person.id);
      if (held?.userId === member.id) return;
      if (held?.live && !withMove) {
        throw new HttpError(409, `Linked to ${nameFor(ctx.db, held.live.id, held.live.name, viewer)}.`, 'linked');
      }
      setMapping(ctx.db, server, person.id, member.id, person.immichName);
      audit(ctx.db, ctx.actor, 'pensieve.mapping.set', person.id, linkMeta(server, member.id, held));
    }).immediate();
    return facesPage(ctx.db, viewer);
  } },
  // Unlink one of this member's Immich people, stale or not; a link that is not theirs is a 404.
  { method: 'DELETE', path: '/faces/:id/links/:server/:personId', scope: 'pensieve:write', admin: true, handler: ctx => {
    const viewer = requireParent(ctx);
    const member = target(ctx);
    const server = serverParam(ctx.params.server);
    const personId = uuid(ctx.params.personId);
    if (!server || !personId) throw notFound('no such link');
    ctx.db.transaction(() => {
      if (linkHolder(ctx.db, server, personId)?.userId !== member.id) throw notFound('no such link');
      setMapping(ctx.db, server, personId, null, '');
      audit(ctx.db, ctx.actor, 'pensieve.mapping.set', personId, { server, userId: null });
    }).immediate();
    return facesPage(ctx.db, viewer);
  } },
  // The nicknames an event's title may call this person, beside their first name, which always counts; an empty list leaves the first name alone.
  { method: 'PUT', path: '/faces/:id/names', scope: 'pensieve:write', admin: true, handler: async ctx => {
    const viewer = requireParent(ctx);
    const member = target(ctx);
    const names = cleanNames(bodyOf(await ctx.body<unknown>(), ['names'], 'Send { names }: a list of the names this person goes by.').names);
    ctx.db.transaction(() => {
      const effective = namesOf({ ...member, username: null }, names);
      for (const name of effective) {
        const other = takenBy(ctx.db, name, member.id);
        if (other) throw new HttpError(409, `${nameFor(ctx.db, other.id, other.name, viewer)} already goes by "${name}", so a title saying it would not know whose it is.`, 'name_taken');
      }
      write(ctx.db, member.id, faceRows(ctx.db).get(member.id)?.face ?? null, firstNameOnly(member, names) ? [] : names);
      audit(ctx.db, ctx.actor, 'pensieve.face.names', member.id, { count: names.length });
    }).immediate();
    return facesPage(ctx.db, viewer);
  } },
];

// ── the export ───────────────────────────────────────────────────────────────

type FaceExportRow = { person: string; server: string; photo: string | null; names: string[] };

/**
 * `pensieve/faces.json`: one row per person a parent set something for, named
 * by username, with the server and library id of the chosen face and the
 * listed names. No file when no one has a row, so an older house exports
 * exactly as before. A row without `server` (an export from before servers)
 * restores as `primary`'s.
 */
export function exportFaces(db: DB, text?: TextNormalization): ExportFile[] {
  const rows = db.query<FaceRow & { who: string }, []>(
    // guests: export/restore/migration: a row names its person by username
    `SELECT f.user_id, f.server, f.person_id, f.names, COALESCE(u.username, u.name) AS who
       FROM pensieve_faces f JOIN users u ON u.id = f.user_id ORDER BY who, f.user_id`,
  ).all();
  if (!rows.length) return [];
  const out: FaceExportRow[] = rows.map((row) => ({
    person: row.who,
    server: row.server,
    photo: row.person_id,
    names: (JSON.parse(row.names) as string[]).map((name, index) => (text ? text.line(name, `${FILE}:${row.who}:${index}`) : name)),
  }));
  return [{ path: FILE, content: `${JSON.stringify(out, null, 2)}\n` }];
}

/** Reads exactly the files named in `FILES`; called inside Pensieve's one restore transaction. */
export function restoreFaces(db: DB, files: readonly ExportFile[], people: RestorePeople, _text: TextNormalization): void {
  const content = fileText(files, FILE);
  if (content === undefined) return;
  const seen = new Set<string>();
  const rows = jsonRows(content, FILE).map((row, index) => {
    const where = `${FILE} row ${index}`;
    const old = !('server' in row);
    if (!exactKeys(row, old ? ['person', 'photo', 'names'] : ['person', 'server', 'photo', 'names'])) throw new Error(`${where} is malformed`);
    const server = old ? PRIMARY_SERVER : serverParam(row.server);
    if (!server) throw new Error(`${where} names no Immich server`);
    const userId = people.byUsername(row.person) ?? people.byName(row.person) ?? undefined;
    // A member a parent later made a guest keeps her row (the live table does), so it restores whatever her role is now.
    if (!userId) throw new Error(`${where} names no one in the family`);
    if (seen.has(userId)) throw new Error(`${where} repeats a person`);
    seen.add(userId);
    const photo = row.photo === null ? null : uuid(row.photo);
    if (row.photo !== null && photo !== row.photo) throw new Error(`${where} names no face in the photo library`);
    let names: string[];
    try {
      names = cleanNames(row.names);
    } catch {
      throw new Error(`${where} has a name a parent could not have listed`);
    }
    if (JSON.stringify(names) !== JSON.stringify(row.names)) throw new Error(`${where} has a name a parent could not have listed`);
    if (photo === null && names.length === 0) throw new Error(`${where} says nothing`);
    return { userId, server, photo, names };
  });
  for (const row of rows) {
    db.query('INSERT INTO pensieve_faces (user_id, server, person_id, names) VALUES (?, ?, ?, ?)').run(row.userId, row.server, row.photo, JSON.stringify(row.names));
  }
}
