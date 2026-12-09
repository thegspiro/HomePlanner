# Pensieve: choosing which photos reach the kitchen wall

Date: 2026-12-09 · Status: draft, awaiting approval

## Intent

Pensieve shows the whole Immich library today. On the kitchen wall that puts
screenshots, receipts and throwaway snaps in front of the family. In the
owner's words: "just because I took a photo doesn't mean it needs to be on
the wall." The whole library must stay an option. On top of it, a parent can
choose which photos are allowed on the wall and which are always kept off.

## Goals

- **Three ways to run the wall, set by one setting:**
  1. **Whole library**: the default, and exactly today's behaviour.
  2. **Whole library, minus "Keep off" picks** (option B).
  3. **Only matching photos, minus "Keep off" picks** (option C).
- **What counts as matching:** a photo matches if it is in **any** chosen
  album, has **any** chosen tag, or shows **any** chosen person. This is
  "any of", not "all of".
- **What "Keep off" covers:** chosen albums and/or tags. "Keep off" always
  wins, in both modes.
- **Where it's set:** a parent sets it from a signed-in phone on the existing
  wall settings page (`/wall-settings`), choosing from lists read live from
  Immich.
- **Backup:** the setting survives export → restore like every other durable
  Burrow setting.

## Non-goals

- **The portal pages are not filtered.** `/pensieve`, its home widget, year
  browser, search and person pages keep showing the whole library.
- **No per-photo "hide from wall" button** in the Burrow. Hiding a single
  photo is done in Immich, with a "Keep off" album or tag.
- **"Keep off" does not take people,** because it would hide every photo of
  that person.
- **No writes to Immich.** Pensieve stays read-only (C10).
- **Demo mode is unchanged.** The setting only applies to a live Immich.
- **More than one Immich server is out of scope here.** The owner and their
  partner each run a separate Immich server, and Burrow should read both
  eventually. That is a separate, later project with its own design: it
  touches every Pensieve surface (asset URLs, cache keys, people mapping,
  merged sync). This design only reserves a `server` field on saved picks
  for it.

## Anti-goals (a failure even if it "works")

- **Junk leaking on.** A photo outside the chosen sources, or in "Keep off",
  reaching the wall by any route: slides, Memories, the whole-day viewer,
  the Daily Burrow, motion clips, or a direct `/api/panel/m/pensieve/asset/...`
  byte request.
- **Fail-open.** When Immich can't answer a membership question, the
  wall must keep its last good filtered set or show its empty state. It must
  never fall back to the unfiltered library.
- **Slowing the wall down.** Wall reads stay served from stored data, as
  today (sync.ts header).

## Constraints (from the code as it is)

- **One stored set feeds two audiences.** The single stored "today" set
  (`pensieve_sync`, kind `today`) feeds both the portal (`todayView`,
  `widgetView`) and the wall (`slidesView`, `liveSlidesView`,
  `memoriesView`, `wallImageIds`, motion via `bothSlidesView`). So the wall
  filter cannot replace that set.
- **The stored set keeps too few photos to filter later.** It keeps at most
  12 ranked items per year (`rankYear`). If the wall filtered those 12 after
  the fact, it would often empty a year that does hold eligible photos. The
  wall therefore needs its own eligible pool, chosen at sync time from the
  year's whole day.
- **One wall route reads Immich live.** `wallDayView` (the wall's "every
  photo of that year's day" viewer) pulls the day straight from Immich, and
  `wallDayHolds` gates its bytes. Both must apply the same filter.
- **Immich's people filter is an AND.** `POST /search/metadata` with
  `personIds: [a, b]` returns only photos showing both. That is why people
  are matched locally (below).
- **Tags may not exist on older servers.** Tags (`/tags`, `tagIds`) and
  album filtering in metadata search depend on the Immich version. The
  minimum version has to be confirmed against the Immich API, and the
  admin screen must say plainly when tags aren't available.
- **House rules apply to the new code:**
  - every mutation is audited
  - bodies are read via `ctx.body`
  - durable tables are exported and restored
  - transient tables are listed in `NOT_IN_THE_EXPORT`
  - the API key stays only in `immich.ts`
  - a new screen gets an HTML mockup approved before React (AGENTS.md §4)

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Albums only (opt-in) | Safest, but no "whole library" option, and new photos wait for filing. |
| B | Whole library minus an exclusion album | No curation up front, but junk appears before anyone excludes it. |
| C | Opt-in by albums/tags/people, with exclusions | Flexible, but more Immich reads per sync. |
| **Chosen: B + C** | One mode setting (whole / matching), plus a "Keep off" list that works in both modes | Covers every option the owner asked for. They can start with B and switch to C without losing picks. |

The people filter was first set aside as too loose (a blurry snap of a child
matches). The owner asked for people and tags back in as sources. Their
looseness is accepted, with "Keep off" as the escape hatch.

## Design

### Stored setting (durable)

New migration `pensieve/004_wall_sources.sql`, idempotent
(`CREATE TABLE IF NOT EXISTS`):

- `pensieve_wall_mode`: a single row holding `mode` ∈ {`all`, `matching`},
  `set_by` (user id) and `set_at`. No row means `all`.
- `pensieve_wall_sources`: one row per pick, holding `kind` ∈ {`album`,
  `tag`, `person`}, `role` ∈ {`include`, `exclude`}, `server`, `immich_id`
  (uuid) and `immich_name`. The name is kept so an export stays readable, as
  `pensieve_people` does. Primary key (`server`, `kind`, `role`,
  `immich_id`).
  - `server` is `TEXT NOT NULL DEFAULT 'primary'`. Today there is one Immich,
    and every pick is saved as `primary`. It exists so the planned
    multi-server project (below) does not have to migrate saved picks. The
    API takes and returns it; any value other than `primary` is rejected
    until that project lands.
  - CHECK: `person` only with `include`.
  - Cap: 20 picks total, enforced in the handler.
- Exported as `pensieve/wall.json`, with the setter by username as in
  `front.ts`, and read back by Pensieve's restore. The restore drill must
  cover it.

### Sync (`sync.ts`)

Membership is resolved **once per sync**, and only when mode is `matching`
or there is at least one exclude pick:

- **Album and tag picks:** fetch the asset-id set for each pick from Immich,
  following pages as `searchMetadataAll` does, under the same shared
  deadline. The exact endpoint (`/search/metadata` with `albumIds`/`tagIds`,
  or `GET /albums/:id`) is the builder's call, against the confirmed API.
- **People picks:** matched locally. Day assets are already fetched with
  `withPeople: true`, so no extra request is needed.
- **Eligibility:** for each year, from the year's **whole fetched day**
  (before `rankYear` trims it), keep photos that are allowed and not
  excluded. Allowed means `all` mode, or `matching` mode and a match on any
  include pick. Rank those with the existing ranking and store them as a
  separate wall pool per year in the `today` payload (e.g. `wall`, `wallLive`
  beside `items`, `live`). A payload without the field (stored before this
  change) reads as "unfiltered".
- **Fail-closed:** if any membership read fails, the whole today sync counts
  as failed (`recordFailure`), so the last good set, already filtered,
  keeps serving.
- **A pick Immich no longer knows** (album deleted, tag removed) contributes
  nothing and is flagged on the settings screen. It does not fail the sync.
- **Tags include their child tags** *(builder's call, for the owner to check)*.
  Picking `Family` also covers `Family/Holidays`, matching how Immich's tag
  view behaves as folders. Descendants are expanded from `/tags` rather than
  relying on version-specific `tagIds` behaviour. The picker shows each
  tag's full path.
- **Settings fingerprint, fail-closed** *(builder's call, for the owner to
  check)*:
  - Each sync stamps the wall pool with a fingerprint of the mode and picks
    it was computed from, and keeps the album/tag membership id sets for
    the stored day in the same payload. They are bounded to that day's
    assets, so they stay small and survive a restart.
  - If the current settings' fingerprint doesn't match the stored pool's
    (the setting was changed and no sync has succeeded since), every wall
    surface shows its empty photo state until the next good sync. This
    includes the whole-day viewer.
  - Trade-off accepted: changing the setting during an Immich outage blanks
    the wall's photos rather than risk showing something just excluded.
  - A payload stored before this change has no fingerprint. It is treated
    as matching only while the mode is `all` with no picks, which is the
    only state that could have existed before.

### Wall reads (`view.ts`, `index.ts`, `motion.ts`)

- **Wall surfaces read the wall pool instead of `items`/`live`:**
  `slidesFromStored`, `liveSlidesFromStored`, `memoriesView`,
  `wallImageIds` and `bothSlidesView`. The existing "named people first"
  rule (C41) applies on top.
- **`wallDayView` applies the same filter** to its live pull, using the
  membership sets kept in memory from the last good sync (not refetched per
  request). As a result, `wallDayHolds` and byte access follow automatically.
- **Portal surfaces keep reading `items` unchanged.**
- **Changing the setting clears the wall's in-memory day cache**
  (`forgetWallDays`) and triggers a re-sync, so the wall updates within one
  sync rather than 15 minutes later.

### API (portal, parents only, `requireParent`)

- `GET /api/m/pensieve/wall-sources` returns:
  - the current mode and picks
  - live lists of albums and tags from Immich (names + ids), with a
    `tagsSupported` flag
  - people from the stored people list
  - each pick marked `missing` if Immich no longer has it
- `PUT /api/m/pensieve/wall-sources` replaces the mode and the full pick list
  in one transaction. It validates uuids, kinds, roles, `server` and the cap.
  *Lenient validation (builder's call, for the owner to check):*
  - **New picks** must be found in the live Immich lists, which is also where
    their names come from.
  - **Picks already saved** are accepted even if Immich no longer has them
    (they stay flagged `missing`).
  - **If Immich is unreachable,** saves that only change the mode or remove
    picks still succeed. Saves that add a pick are refused with a clear
    message. It is audited
  (`pensieve.wall_sources.set`) with counts and ids, never photo content.
- These are new routes, so nothing existing changes. No new keeper scope is
  needed: the routes use the module's existing `pensieve:read` /
  `pensieve:write` scopes, like `/mapping`.

### Settings screen

A new "Wall photos" section on `/wall-settings`, beside Night hours:

- a mode switch (Whole library / Only matching photos)
- three pickers (Albums, Tags, People) for "Show"
- two pickers (Albums, Tags) for "Keep off"
- missing picks flagged
- a one-line note that phones still see everything

**An HTML mockup at 390×844 is approved before any React work** (AGENTS.md §4).

### Testing

- **Unit tests for eligibility:** each mode, an exclude beating an include,
  people "any of", child tags, a missing pick, and a legacy payload without
  the wall pool.
- **Fingerprint tests:** setting changed and the re-sync fails → the wall
  is empty; after a restart the whole-day viewer is still filtered.
- **PUT tests:** a saved missing pick is kept; with Immich offline, a
  mode-only or remove-only save succeeds and adding a pick is refused.
- **Sync against the fake Immich fixture** (`test/fixtures/pensieve-immich.ts`),
  extended with albums and tags: a membership read failure keeps the last
  good set.
- **Wall route tests:** an excluded photo is absent from slides, memories
  and the whole-day viewer, and its preview/thumb request returns 404.
- **Route tests:** parent-only access, validation, the cap, and the audit
  row.
- **Export → restore → roundtrip** including `pensieve/wall.json`.
- **All gates in AGENTS.md §6.**

## Left to the builder

- The exact Immich endpoints and minimum version for album/tag membership,
  confirmed against the Immich API docs.
- The payload field names and the in-memory shape of the membership sets.
- How a re-sync is triggered after a settings change, within the existing
  start-hook pattern (C13: only the start hook polls).
- Picker UI details within the approved mockup.
