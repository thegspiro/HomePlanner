/**
 * THE PARENTS' PAGE FOR THE WALL'S PHOTO SOURCES: `GET` / `PUT /wall-sources`.
 *
 * A parent reads what each Immich server offers (albums, tags by full path,
 * people) beside what the house has saved for it, one section per server, and
 * saves one server's mode and picks at a time; MAX_PICKS counts every server's. Names
 * come from the live lists (or the saved row for a pick already kept), never
 * from the request. A saved pick Immich no longer lists is kept and flagged
 * `missing`; Immich being away never stops a parent switching modes or
 * removing picks, only adding an album or tag, which must be seen to exist.
 *
 * This is the routes file; `wall-sources.ts` stays storage only.
 */

import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { badRequest, notFound } from '../../lib/http.ts';
import { now } from '../../lib/ids.ts';
import { exactKeys } from '../../lib/restore.ts';
import type { Route } from '../../module.ts';
import { immichConfig, listAlbums, listTags, MIN_FILTER_VERSION, serverVersion, versionAtLeast, type ImmichAlbum, type ImmichTag } from './immich.ts';
import { requireParent } from './mapping.ts';
import { immichServers, registeredIds, serverById, serverParam, type ImmichServer } from './servers.ts';
import { nudgePensieve } from './sync.ts';
import { forgetWallDays, peopleList } from './view.ts';
import {
  checkPicks, MAX_PICKS, PRIMARY_SERVER, saveWallSettings, wallFingerprint, wallSettings, wallSettingsSet, type WallMode, type WallPick, type WallSettings,
} from './wall-sources.ts';

type Lists = { albums: ImmichAlbum[]; tags: ImmichTag[] | null; supported: boolean };

/** One server's section of the page: what is saved for it beside what it lists now. */
export type WallSourcesServer = {
  server: string;
  name: string;
  immich: 'ok' | 'offline' | 'not_connected';
  mode: WallMode;
  set: boolean;
  picks: (WallPick & { missing: boolean })[];
  albums: { id: string; name: string; count: number }[] | null;
  tags: { id: string; name: string }[] | null;
  tagsSupported: boolean | null;
  /** Whether this Immich is new enough to filter wall photos; null when it cannot be asked. */
  filterSupported: boolean | null;
  people: { id: string; name: string }[];
};

/** The page: a section per server Pensieve reads, and the house-wide pick count. */
export type WallSourcesPage = { maxPicks: number; picksUsed: number; servers: WallSourcesServer[] };

const keyOf = (p: { kind: string; id: string }) => `${p.kind}:${p.id}`;

/** What one server lists now, asked with its own key, or null when it cannot be reached. */
async function liveLists(server: ImmichServer, signal: AbortSignal): Promise<Lists | null> {
  try {
    const [albums, tags, version] = await Promise.all([listAlbums(server, signal), listTags(server, signal), serverVersion(server, signal)]);
    return { albums, tags, supported: versionAtLeast(version, MIN_FILTER_VERSION) };
  } catch {
    return null;
  }
}

function people(db: DB, parent: string, server: string): { id: string; name: string }[] {
  return peopleList(db, parent, server).map(p => ({ id: p.id, name: p.name }));
}

/**
 * The servers the page has a section for: those Pensieve reads (`registeredIds`, the same set and order
 * `immichServers` gives), or `primary` alone when there is none. Picks saved for any other server (a
 * `.env` server since unset, one past the cap, one whose key cannot be read) are not shown, so they do
 * not count toward the cap either.
 */
function sectionIds(db: DB): string[] {
  const ids = registeredIds(db);
  return ids.length ? ids : [PRIMARY_SERVER];
}

/** The picks the page's servers hold together, but `except`'s when named: MAX_PICKS is the house's, so a save shares it with the rest. */
function picksSaved(db: DB, except?: string): number {
  let n = 0;
  for (const server of sectionIds(db)) if (server !== except) n += wallSettings(db, server).picks.length;
  return n;
}

/**
 * Whether a save of `count` picks under `server` is refused by the house cap: only one that adds picks.
 * A house already over the cap (a restore checks each server alone) may still remove picks, one step at a time.
 */
function overCap(db: DB, server: string, count: number): boolean {
  return count > wallSettings(db, server).picks.length && picksSaved(db, server) + count > MAX_PICKS;
}

async function section(db: DB, parent: string, server: ImmichServer | null, signal: AbortSignal): Promise<WallSourcesServer> {
  const id = server?.id ?? PRIMARY_SERVER;
  const settings = wallSettings(db, id);
  const base = {
    // With no server at all the one section is primary's, not connected; the page shows no heading for it.
    server: id, name: server?.name ?? 'Immich',
    mode: settings.mode, set: wallSettingsSet(db, id), people: people(db, parent, id),
  };
  const flat = (gone: (p: WallPick) => boolean) => settings.picks.map(p => ({ ...p, missing: gone(p) }));
  const never = () => false;
  if (!server) {
    return { ...base, immich: 'not_connected', picks: flat(never), albums: null, tags: null, tagsSupported: null, filterSupported: null };
  }
  const lists = await liveLists(server, signal);
  if (!lists) return { ...base, immich: 'offline', picks: flat(never), albums: null, tags: null, tagsSupported: null, filterSupported: null };
  const albumIds = new Set(lists.albums.map(a => a.id));
  const tagIds = new Set((lists.tags ?? []).map(t => t.id));
  const personIds = new Set(base.people.map(p => p.id));
  // Every saved pick, whatever the mode: is it still in what Immich lists (people: in the stored list)?
  const gone = (p: WallPick) => !(p.kind === 'album' ? albumIds : p.kind === 'tag' ? tagIds : personIds).has(p.id);
  return {
    ...base,
    immich: 'ok',
    picks: flat(gone),
    albums: lists.albums.map(a => ({ id: a.id, name: a.name, count: a.assetCount })),
    tags: lists.tags ? lists.tags.map(t => ({ id: t.id, name: t.value })) : null,
    tagsSupported: lists.tags !== null,
    filterSupported: lists.supported,
  };
}

/** A section per server Pensieve reads, in registry order; with none, `primary`'s alone, not connected. */
async function page(db: DB, parent: string, signal: AbortSignal): Promise<WallSourcesPage> {
  const servers = await immichServers(db);
  const sections = await Promise.all(servers.length ? servers.map(s => section(db, parent, s, signal)) : [section(db, parent, null, signal)]);
  return { maxPicks: MAX_PICKS, picksUsed: picksSaved(db), servers: sections };
}

const SHAPE = 'Send { server, mode, picks: [{ server, kind, role, id }] }.';
const PICK_KEYS = ['server', 'kind', 'role', 'id'];
const OVER_CAP = `Those picks cannot be kept: at most ${MAX_PICKS} picks.`;

export const ROUTES: Route[] = [
  { method: 'GET', path: '/wall-sources', scope: 'pensieve:read', admin: true, handler: ctx => {
    const parent = requireParent(ctx);
    return page(ctx.db, parent, ctx.req.signal);
  } },
  { method: 'PUT', path: '/wall-sources', scope: 'pensieve:write', admin: true, handler: async ctx => {
    const parent = requireParent(ctx);
    const body = await ctx.body<unknown>();
    const sent = body as Record<string, unknown>;
    const shaped = !!body && typeof body === 'object' && !Array.isArray(body) && Array.isArray(sent.picks)
      && (exactKeys(sent, ['mode', 'picks']) || exactKeys(sent, ['server', 'mode', 'picks']));
    if (!shaped || !(sent.picks as unknown[]).every((p: unknown) => p && typeof p === 'object' && !Array.isArray(p) && exactKeys(p as Record<string, unknown>, PICK_KEYS))) {
      throw badRequest(SHAPE);
    }
    // A body without `server` is the one-server page's, from before there were more: it means primary's.
    const id = 'server' in sent ? serverParam(sent.server) : PRIMARY_SERVER;
    if (!id) throw badRequest('That is not a server id.');
    // Names are filled in below; until then a pick carries an empty one so the shape rules can run.
    const asked: WallSettings = {
      mode: sent.mode as WallMode,
      picks: (sent.picks as Record<string, unknown>[]).map((p) => ({ ...p, name: '' }) as WallPick),
    };
    const refusal = checkPicks(asked, id);
    if (refusal) throw badRequest(`Those picks cannot be kept: ${refusal}.`);
    const server = await serverById(ctx.db, id);
    if (!server) {
      if (id === PRIMARY_SERVER && !immichConfig()) throw badRequest('Connect Immich first.');
      throw notFound('No such Immich server.');
    }
    if (overCap(ctx.db, id, asked.picks.length)) throw badRequest(OVER_CAP);

    const slot = (p: WallPick) => `${keyOf(p)}:${p.role}`;
    const savedNow = () => new Map(wallSettings(ctx.db, id).picks.map(p => [slot(p), p]));
    const fresh = asked.picks.filter(p => !savedNow().has(slot(p)));
    // Settings that filter need an Immich that honours albumIds and tagIds; an older one would make every sync
    // refuse. When the version is known to be too old nothing may filter more than before: no new pick and no
    // switch to matching. Removing picks and going back to the whole library always save, one step at a time.
    const filters = wallFingerprint(asked) !== 'all|';
    const widens = fresh.length > 0 || (asked.mode === 'matching' && wallSettings(ctx.db, id).mode !== 'matching');
    let lists: Lists | null = null;
    if ((filters && widens) || fresh.some(p => p.kind !== 'person')) {
      lists = await liveLists(server, ctx.req.signal);
      if (!lists && fresh.some(p => p.kind !== 'person')) {
        throw badRequest("Immich can't be reached, so new albums and tags can't be added right now. You can still switch modes or remove picks.");
      }
      if (lists && filters && widens && !lists.supported) {
        throw badRequest('Choosing photos for the wall needs Immich 1.135 or newer. You can still remove picks and go back to the whole library.');
      }
    }
    const known = people(ctx.db, parent, id);
    const named = new Map(fresh.map((p): [string, string | undefined] => [slot(p), p.kind === 'album' ? lists!.albums.find(a => a.id === p.id)?.name
      : p.kind === 'tag' ? lists!.tags?.find(t => t.id === p.id)?.value
      : known.find(x => x.id === p.id)?.name]));
    let settings!: WallSettings;
    let picks!: WallPick[];
    ctx.db.transaction(() => {
      // Kept or new is decided against the set current at commit, not the one read before the Immich ask.
      const saved = savedNow();
      picks = asked.picks.map((p): WallPick => {
        const name = saved.get(slot(p))?.name ?? named.get(slot(p));
        if (!name) throw badRequest(`Immich does not list that ${p.kind}.`);
        return { ...p, name };
      });
      settings = { mode: asked.mode, picks };
      // The cap is counted again against the other servers' picks as they stand at commit.
      if (overCap(ctx.db, id, picks.length)) throw badRequest(OVER_CAP);
      saveWallSettings(ctx.db, id, settings, parent, now());
      // The server's id, counts and ids only: no album, tag or person names in the audit trail.
      audit(ctx.db, ctx.actor, 'pensieve.wall_sources.set', 'wall', {
        server: id,
        mode: settings.mode,
        include: picks.filter(p => p.role === 'include').length,
        exclude: picks.filter(p => p.role === 'exclude').length,
        ids: picks.map(p => p.id),
      });
    }).immediate();
    forgetWallDays(ctx.db);
    nudgePensieve(ctx.db);
    return page(ctx.db, parent, ctx.req.signal);
  } },
];
