/**
 * THE PARENTS' PAGE FOR THE WALL'S PHOTO SOURCES: `GET` / `PUT /wall-sources`.
 *
 * A parent reads what Immich offers (albums, tags by full path, people) beside
 * what the house has saved, and saves a mode with up to MAX_PICKS picks. Names
 * come from the live lists (or the saved row for a pick already kept), never
 * from the request. A saved pick Immich no longer lists is kept and flagged
 * `missing`; Immich being away never stops a parent switching modes or
 * removing picks, only adding an album or tag, which must be seen to exist.
 *
 * This is the routes file; `wall-sources.ts` stays storage only.
 */

import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { badRequest } from '../../lib/http.ts';
import { now } from '../../lib/ids.ts';
import { exactKeys } from '../../lib/restore.ts';
import type { Route } from '../../module.ts';
import { immichConfig, listAlbums, listTags, MIN_FILTER_VERSION, serverVersion, versionAtLeast, type ImmichAlbum, type ImmichTag } from './immich.ts';
import { requireParent } from './mapping.ts';
import { nudgePensieve } from './sync.ts';
import { forgetWallDays, peopleList } from './view.ts';
import {
  checkPicks, MAX_PICKS, PRIMARY_SERVER, saveWallSettings, wallFingerprint, wallSettings, wallSettingsSet, type WallMode, type WallPick, type WallSettings,
} from './wall-sources.ts';

type Lists = { albums: ImmichAlbum[]; tags: ImmichTag[] | null; supported: boolean };

export type WallSourcesPage = {
  immich: 'ok' | 'offline' | 'not_connected';
  mode: WallMode;
  set: boolean;
  maxPicks: number;
  picks: (WallPick & { missing: boolean })[];
  albums: { id: string; name: string; count: number }[] | null;
  tags: { id: string; name: string }[] | null;
  tagsSupported: boolean | null;
  /** Whether this Immich is new enough to filter wall photos; null when it cannot be asked. */
  filterSupported: boolean | null;
  people: { id: string; name: string }[];
};

const keyOf = (p: { kind: string; id: string }) => `${p.kind}:${p.id}`;

/** What Immich lists now, or null when it cannot be reached. */
async function liveLists(signal: AbortSignal): Promise<Lists | null> {
  const cfg = immichConfig();
  if (!cfg) return null;
  try {
    const [albums, tags, version] = await Promise.all([listAlbums(cfg, signal), listTags(cfg, signal), serverVersion(cfg, signal)]);
    return { albums, tags, supported: versionAtLeast(version, MIN_FILTER_VERSION) };
  } catch {
    return null;
  }
}

function people(db: DB, parent: string): { id: string; name: string }[] {
  // The wall page picks `primary`'s people (its picks carry their server; one section per server is Task 8's).
  return peopleList(db, parent, PRIMARY_SERVER).map(p => ({ id: p.id, name: p.name }));
}

async function page(db: DB, parent: string, signal: AbortSignal): Promise<WallSourcesPage> {
  const settings = wallSettings(db, PRIMARY_SERVER);
  const base = { mode: settings.mode, set: wallSettingsSet(db, PRIMARY_SERVER), maxPicks: MAX_PICKS, people: people(db, parent) };
  const flat = (gone: (p: WallPick) => boolean) => settings.picks.map(p => ({ ...p, missing: gone(p) }));
  const never = () => false;
  if (!immichConfig()) {
    return { immich: 'not_connected', ...base, picks: flat(never), albums: null, tags: null, tagsSupported: null, filterSupported: null };
  }
  const lists = await liveLists(signal);
  if (!lists) return { immich: 'offline', ...base, picks: flat(never), albums: null, tags: null, tagsSupported: null, filterSupported: null };
  const albumIds = new Set(lists.albums.map(a => a.id));
  const tagIds = new Set((lists.tags ?? []).map(t => t.id));
  const personIds = new Set(base.people.map(p => p.id));
  // Every saved pick, whatever the mode: is it still in what Immich lists (people: in the stored list)?
  const gone = (p: WallPick) => !(p.kind === 'album' ? albumIds : p.kind === 'tag' ? tagIds : personIds).has(p.id);
  return {
    immich: 'ok',
    ...base,
    picks: flat(gone),
    albums: lists.albums.map(a => ({ id: a.id, name: a.name, count: a.assetCount })),
    tags: lists.tags ? lists.tags.map(t => ({ id: t.id, name: t.value })) : null,
    tagsSupported: lists.tags !== null,
    filterSupported: lists.supported,
    people: base.people,
  };
}

const SHAPE = 'Send { mode, picks: [{ server, kind, role, id }] }.';
const PICK_KEYS = ['server', 'kind', 'role', 'id'];

export const ROUTES: Route[] = [
  { method: 'GET', path: '/wall-sources', scope: 'pensieve:read', admin: true, handler: ctx => {
    const parent = requireParent(ctx);
    return page(ctx.db, parent, ctx.req.signal);
  } },
  { method: 'PUT', path: '/wall-sources', scope: 'pensieve:write', admin: true, handler: async ctx => {
    const parent = requireParent(ctx);
    const body = await ctx.body<unknown>();
    const sent = body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body) || !exactKeys(sent, ['mode', 'picks']) || !Array.isArray(sent.picks)) {
      throw badRequest(SHAPE);
    }
    if (!sent.picks.every((p: unknown) => p && typeof p === 'object' && !Array.isArray(p) && exactKeys(p as Record<string, unknown>, PICK_KEYS))) {
      throw badRequest(SHAPE);
    }
    // Names are filled in below; until then a pick carries an empty one so the shape rules can run.
    const asked: WallSettings = {
      mode: sent.mode as WallMode,
      picks: sent.picks.map((p: Record<string, unknown>) => ({ ...p, name: '' }) as WallPick),
    };
    const refusal = checkPicks(asked);
    if (refusal) throw badRequest(`Those picks cannot be kept: ${refusal}.`);
    if (!immichConfig()) throw badRequest('Connect Immich first.');

    const slot = (p: WallPick) => `${keyOf(p)}:${p.role}`;
    const savedNow = () => new Map(wallSettings(ctx.db, PRIMARY_SERVER).picks.map(p => [slot(p), p]));
    const fresh = asked.picks.filter(p => !savedNow().has(slot(p)));
    // Settings that filter need an Immich that honours albumIds and tagIds; an older one would make every sync
    // refuse. When the version is known to be too old nothing may filter more than before: no new pick and no
    // switch to matching. Removing picks and going back to the whole library always save, one step at a time.
    const filters = wallFingerprint(asked) !== 'all|';
    const widens = fresh.length > 0 || (asked.mode === 'matching' && wallSettings(ctx.db, PRIMARY_SERVER).mode !== 'matching');
    let lists: Lists | null = null;
    if ((filters && widens) || fresh.some(p => p.kind !== 'person')) {
      lists = await liveLists(ctx.req.signal);
      if (!lists && fresh.some(p => p.kind !== 'person')) {
        throw badRequest("Immich can't be reached, so new albums and tags can't be added right now. You can still switch modes or remove picks.");
      }
      if (lists && filters && widens && !lists.supported) {
        throw badRequest('Choosing photos for the wall needs Immich 1.135 or newer. You can still remove picks and go back to the whole library.');
      }
    }
    const known = people(ctx.db, parent);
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
      saveWallSettings(ctx.db, PRIMARY_SERVER, settings, parent, now());
      // Counts and ids only: no album, tag or person names in the audit trail.
      audit(ctx.db, ctx.actor, 'pensieve.wall_sources.set', 'wall', {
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
