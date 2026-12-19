/**
 * WHICH PHOTOS MAY REACH THE WALL: the pure rules.
 *
 * `wallPlan` turns the saved setting plus what Immich lists today into a plan
 * (tags expanded to their descendants, vanished picks set aside as missing);
 * `eligibleImages` applies the plan to one day's stored items and the
 * album/tag membership Immich reported for that day. No I/O, no clock.
 */

import type { ImmichAlbum, ImmichTag } from './immich.ts';
import type { StoredItem } from './items.ts';
import { wallFingerprint, type WallMode, type WallPick, type WallSettings } from './wall-sources.ts';

export type WallPlan = {
  fingerprint: string;
  mode: WallMode;
  includeAlbums: string[];
  includeTags: string[]; // already expanded to descendants
  excludeAlbums: string[];
  excludeTags: string[];
  includePeople: ReadonlySet<string>;
};

/** Whether the plan narrows the library at all. */
export function filtering(plan: WallPlan): boolean {
  return plan.fingerprint !== 'all|';
}

/** The ids plus every descendant tag, deduped. Cycles in bad data end. */
export function expandTags(ids: readonly string[], tags: readonly ImmichTag[]): string[] {
  const children = new Map<string, string[]>();
  for (const t of tags) {
    if (t.parentId === null) continue;
    const list = children.get(t.parentId);
    if (list) list.push(t.id);
    else children.set(t.parentId, [t.id]);
  }
  const seen = new Set<string>();
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return [...seen];
}

/** The plan for a setting, and the album and tag picks Immich no longer lists. */
export function wallPlan(
  s: WallSettings,
  albums: readonly ImmichAlbum[],
  tags: readonly ImmichTag[] | null,
): { plan: WallPlan; missing: WallPick[] } {
  const albumIds = new Set(albums.map(a => a.id));
  const tagIds = new Set((tags ?? []).map(t => t.id));
  const missing: WallPick[] = [];
  const ids = { includeAlbums: [] as string[], includeTags: [] as string[], excludeAlbums: [] as string[], excludeTags: [] as string[] };
  const people = new Set<string>();
  for (const p of s.picks) {
    if (s.mode === 'all' && p.role === 'include') continue;
    if (p.kind === 'person') {
      if (p.role === 'include') people.add(p.id);
      continue;
    }
    if (!(p.kind === 'album' ? albumIds : tagIds).has(p.id)) {
      missing.push(p);
      continue;
    }
    const key = `${p.role}${p.kind === 'album' ? 'Albums' : 'Tags'}` as keyof typeof ids;
    ids[key].push(p.id);
  }
  const plan: WallPlan = {
    fingerprint: wallFingerprint(s),
    mode: s.mode,
    includeAlbums: ids.includeAlbums,
    includeTags: expandTags(ids.includeTags, tags ?? []),
    excludeAlbums: ids.excludeAlbums,
    excludeTags: expandTags(ids.excludeTags, tags ?? []),
    includePeople: people,
  };
  return { plan, missing };
}

export type DayMembership = { included: ReadonlySet<string>; excluded: ReadonlySet<string> };

/** Images the wall may show, in input order; Keep off beats include, videos never. */
export function eligibleImages(items: readonly StoredItem[], plan: WallPlan, m: DayMembership): StoredItem[] {
  return items.filter(item => {
    if (item.kind !== 'image' || m.excluded.has(item.id)) return false;
    if (plan.mode === 'all') return true;
    return m.included.has(item.id) || item.people.some(p => plan.includePeople.has(p.id));
  });
}
