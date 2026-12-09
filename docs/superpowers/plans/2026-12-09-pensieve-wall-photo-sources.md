# Pensieve Wall Photo Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a parent choose which Immich photos may reach the kitchen wall: the whole library (default), the whole library minus "Keep off" albums/tags, or only photos matching chosen albums/tags/people minus "Keep off".

**Architecture:**
- **Storage:** a durable setting lives in two new Pensieve tables and is exported as `pensieve/wall.json`.
- **Sync:** when the setting filters anything, the sync asks Immich which of each year's day assets are in each picked album and tag. It stores a separate, ranked **wall pool** per year (plus the eligible id list), stamped with a settings fingerprint, inside the existing `today` payload.
- **Wall reads:** every wall surface reads through one new `wallView()`, which:
  - returns the stored set unchanged when unfiltered;
  - returns the wall pool when the fingerprint matches;
  - returns no years when it doesn't (fail-closed).
- **Portal:** portal surfaces are untouched.

**Tech Stack:** Bun + TypeScript, `bun:sqlite`, React + Vite, `bun test` with the fake Immich in `test/fixtures/pensieve-immich.ts`.

**Spec:** `docs/superpowers/specs/2026-12-09-pensieve-wall-photo-sources-design.md`

## Global Constraints

- **Default and legacy behaviour:** no row means mode `all`, and that is exactly today's behaviour. A payload without `wallFingerprint` reads as fingerprint `all|`.
- **Pick cap:** 20 picks in total (`MAX_PICKS = 20`). People can only be `include`.
- **Server field:** `server` is `TEXT NOT NULL DEFAULT 'primary'`. Any value other than `'primary'` is rejected until the multi-server project lands.
- **"Any of":** a photo matches if it is in any chosen album, has any chosen tag (child tags included), or shows any chosen person. Never AND.
- **Precedence:** "Keep off" wins in both modes.
- **Wall only:** the filter applies to wall surfaces only. `/today`, the widget, year, day, search and person routes are unchanged.
- **Fail-closed:**
  - A membership read failure fails the whole `today` sync (last good set keeps serving).
  - A fingerprint mismatch makes every wall surface show no photos.
  - Never fall back to the unfiltered library.
- **Missing picks:** a pick Immich no longer lists contributes nothing, does not fail the sync, and is flagged `missing`.
- **Reads stay off Immich:** wall reads never call Immich except `wallDayView`'s existing whole-day pull.
- **Immich access:** only `immich.ts` calls `fetch`. New Immich calls are GET only: `GET /albums` and `GET /tags`. The membership search is the existing `POST /search/metadata`.
- **House rules:**
  - Every mutating handler calls `audit(...)` and reads its body through `ctx.body`.
  - Client CSS uses `design/tokens.css` variables only, with no `transition` on `background`.
  - No new frontend dependency.
- **Mockup first:** a 390×844 HTML mockup of the settings section is approved by the human before any React (AGENTS.md §4).

## Review Focus

1. **A photo added to a "Keep off" album after the last sync shows up in the wall's whole-day viewer.** Expected: hidden, because the live pull is intersected with the stored eligible ids. The test is in Task 5.
2. **A server restart (in-memory whole-day cache gone), then the whole-day viewer.** Expected: still filtered, from the persisted `wallIds`. The test is in Task 5.
3. **Mode `matching` with no include picks.** Expected: the wall shows no photos, and the settings screen says why. Tests are in Task 3 (eligibility) and Task 7 (screen copy).
4. **The same album or tag sent as both include and exclude,** in a PUT or in a restored `wall.json`. Expected: refused with a message. Tests are in Task 1 (restore) and Task 6 (PUT).
5. **The setting is saved while a sync is already running.** Expected: a second sync runs after it, so the wall doesn't sit on a stale-fingerprint empty state for 15 minutes. The test is in Task 4.

---

### Task 1: The durable setting (table, read/write, fingerprint, export/restore)

**Files:**
- Create: `server/modules/pensieve/004_wall_sources.sql`
- Create: `server/modules/pensieve/wall-sources.ts`
- Modify: `server/modules/pensieve/index.ts`: add the migration to `migrations`, the export to `exportPensieve`, and claim `wall.FILES` in `restorePensieve` the way `front` is claimed (always on; no `READY` flag)
- Modify: `server/restore-drill.ts`: add `pensieve_wall_mode` to `NOT_COMPARED_COLUMNS` (`id: 'always 1: the house has one wall setting'`), add carried columns for both tables, and add comparators `wallModeOf` / `wallSourcesOf` beside `frontOf`, wired where `pensieve_front` is (around line 856)
- Modify: `test/pensieve-server.test.ts`: the C27 table list gains `pensieve_wall_mode` and `pensieve_wall_sources`, both counted and neither in `NOT_IN_THE_EXPORT`
- Test: `test/pensieve-wall-sources.test.ts` (new)

**Interfaces:**
- Produces (from `wall-sources.ts`):
  ```ts
  export const PRIMARY_SERVER = 'primary';
  export const MAX_PICKS = 20;
  export const FILES: readonly string[]; // ['pensieve/wall.json']
  export type WallMode = 'all' | 'matching';
  export type PickKind = 'album' | 'tag' | 'person';
  export type PickRole = 'include' | 'exclude';
  export type WallPick = { server: string; kind: PickKind; role: PickRole; id: string; name: string };
  export type WallSettings = { mode: WallMode; picks: WallPick[] };
  export function wallSettings(db: DB): WallSettings;            // no row → { mode: 'all', picks: [...saved] }
  export function wallSettingsSet(db: DB): boolean;              // a parent has saved at least once
  export function saveWallSettings(db: DB, s: WallSettings, setBy: string, at: string): void; // caller holds the transaction
  export function checkPicks(s: WallSettings): string | null;    // shape rules below; null when fine
  export function wallFingerprint(s: WallSettings): string;
  export function exportWall(db: DB): ExportFile[];
  export function restoreWall(db: DB, files: readonly ExportFile[], people: RestorePeople): void;
  ```

- [ ] **Step 1: Write the failing tests** in `test/pensieve-wall-sources.test.ts`, using `openDb(':memory:', allMigrations())` + `seedUsers`:
  - `defaults: no row reads as whole library with no picks` → `wallSettings(db)` equals `{ mode: 'all', picks: [] }`, and `wallSettingsSet(db)` is `false`.
  - `fingerprint: whole library ignores include picks; excludes and matching count; order does not matter`:
    - `wallFingerprint({mode:'all',picks:[]})` is `'all|'`.
    - The same with one include album is still `'all|'`.
    - Adding an exclude album changes it.
    - `matching` with picks [A,B] equals `matching` with [B,A].
  - `checkPicks refuses`:
    - 21 picks;
    - `server: 'other'`;
    - `kind: 'person', role: 'exclude'`;
    - a non-UUID id;
    - the same `kind`+`id` as both include and exclude.

    Each returns a non-null string. A valid set returns `null`.
  - `save replaces the whole set and the mode in one call` → save, then save a different set, then read back exactly the second.
  - `export/restore round-trips pensieve/wall.json; the setter is written by username`:
    - `exportWall` yields one file `pensieve/wall.json` whose JSON is `{ mode, set_by: 'alex', set_at, picks: [{server,kind,role,id,name}] }`.
    - Restoring it into a fresh DB reproduces the same rows.
    - No saved row and no picks → `exportWall` returns `[]`.
  - `restore refuses a malformed wall.json by name`:
    - unknown key;
    - a bad mode;
    - a pick that fails `checkPicks`;
    - an unknown setter.

    Each throws `/pensieve\/wall\.json/` and leaves both tables empty.

- [ ] **Step 2: Run** `bun test test/pensieve-wall-sources.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Write the migration** `004_wall_sources.sql`, with a header comment like `003_front.sql`'s:
  ```sql
  CREATE TABLE IF NOT EXISTS pensieve_wall_mode (
    id     INTEGER PRIMARY KEY CHECK (id = 1),
    mode   TEXT NOT NULL CHECK (mode IN ('all', 'matching')),
    set_by TEXT NOT NULL REFERENCES users(id),
    set_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pensieve_wall_sources (
    server      TEXT NOT NULL DEFAULT 'primary',
    kind        TEXT NOT NULL CHECK (kind IN ('album', 'tag', 'person')),
    role        TEXT NOT NULL CHECK (role IN ('include', 'exclude')),
    immich_id   TEXT NOT NULL,
    immich_name TEXT NOT NULL,
    CHECK (kind <> 'person' OR role = 'include'),
    PRIMARY KEY (server, kind, role, immich_id)
  );
  ```
  Register it as `{ name: 'pensieve/004_wall_sources.sql', ... }` after the lane migrations in `index.ts`.

- [ ] **Step 4: Implement `wall-sources.ts`** to the interface above:
  - **Fingerprint:** `` `${mode}|` `` followed by the sorted `server:kind:role:id` keys joined with `,`. Only exclude picks count in `all` mode; every pick counts in `matching`.
  - **Export/restore:** follow `front.ts`'s pattern (`exactKeys`, `jsonRows`, `people.byUsername ?? people.byName`, `validIso`). The file holds a one-element array.
  - **Wiring:** in `index.ts`, claim `wall.FILES` with a plain `files.filter(f => wall.FILES.includes(f.path))` (no lane flag). Add it to `unclaimedFiles`' claimed list, and call `restoreWall` inside the existing restore transaction.

- [ ] **Step 5: Update `restore-drill.ts`** and the C27 test as listed under Files.

- [ ] **Step 6: Run the tests.** Run `bun test test/pensieve-wall-sources.test.ts test/pensieve-server.test.ts`, then `bun run seed && bun run export && bun run restore-drill && bun run roundtrip`. Expected: all PASS, and the drill reports no unclassified columns.

- [ ] **Step 7: Commit:** `feat(pensieve): durable wall photo sources setting with export and restore`.

---

### Task 2: The Immich door learns albums and tags; the fake Immich answers them

**Files:**
- Modify: `server/modules/pensieve/immich.ts`
- Modify: `test/fixtures/pensieve-immich.ts`
- Modify: `test/pensieve-server.test.ts`: in the C10 `allowed` list add `/^\/albums$/` and `/^\/tags$/`
- Modify: `.env.example`: the Immich key permission line becomes `asset.read, asset.view, person.read, timeline.read, album.read, tag.read (plus asset.download if videos don't play)`
- Test: `test/pensieve-wall-sources.test.ts`

**Interfaces:**
- Produces (from `immich.ts`):
  ```ts
  export type ImmichAlbum = { id: string; name: string; assetCount: number };
  export type ImmichTag = { id: string; name: string; value: string; parentId: string | null };
  export function listAlbums(cfg: ImmichConfig, signal?: AbortSignal): Promise<ImmichAlbum[]>;          // GET /albums
  export function listTags(cfg: ImmichConfig, signal?: AbortSignal): Promise<ImmichTag[] | null>;       // GET /tags; null when Immich answers 404
  ```
- Produces (from the fixture): `Options` gains `albums?: { id: string; albumName: string; assetIds: string[] }[]` and `tags?: { id: string; name: string; value: string; parentId?: string | null; assetIds: string[] }[]`.
  - `/api/search/metadata` honours `albumIds` (AND: asset in every listed album) and `tagIds` (asset tagged with each listed tag or one of its descendants, as Immich's tag closure does).
  - An unknown album or tag id in a search answers `400`.
  - `GET /api/albums` and `GET /api/tags` return the Immich shapes (`albumName`, `assetCount`; `name`, `value`, `parentId`).

- [ ] **Step 1: Write the failing tests:**
  - `listAlbums reads id, name and count, and drops entries without a UUID or a name`.
  - `listTags reads the full path as value and the parent; a 404 reads as null (tags unsupported)`, using `fail: (p) => p === '/api/tags' ? new Response('', {status: 404}) : null`.
  - `listTags on a 500 throws ImmichError` (not null).

- [ ] **Step 2: Run** `bun test test/pensieve-wall-sources.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** both functions with the existing `readJson`, validating each entry with `uuid()` and trimming names the way `items.ts`' `text()` does. In `listTags`, catch an `ImmichError` with `status === 404` and return `null`. Extend the fixture as described.

- [ ] **Step 4: Run** `bun test test/pensieve-wall-sources.test.ts test/pensieve-server.test.ts`. Expected: PASS, including C9/C10.

- [ ] **Step 5: Commit:** `feat(pensieve): read Immich albums and tags`.

---

### Task 3: Eligibility (pure)

**Files:**
- Create: `server/modules/pensieve/wall-filter.ts`
- Test: `test/pensieve-wall-sources.test.ts`

**Interfaces:**
- Consumes: `WallSettings`, `WallPick`, `wallFingerprint` (Task 1); `ImmichAlbum`, `ImmichTag` (Task 2); `StoredItem` (`items.ts`).
- Produces:
  ```ts
  export type WallPlan = {
    fingerprint: string;
    mode: WallMode;
    includeAlbums: string[]; includeTags: string[];   // tags already expanded to descendants
    excludeAlbums: string[]; excludeTags: string[];
    includePeople: ReadonlySet<string>;
  };
  export function filtering(plan: WallPlan): boolean;                       // fingerprint !== 'all|'
  export function expandTags(ids: readonly string[], tags: readonly ImmichTag[]): string[]; // ids + every descendant, deduped
  export function wallPlan(s: WallSettings, albums: readonly ImmichAlbum[], tags: readonly ImmichTag[] | null): { plan: WallPlan; missing: WallPick[] };
  export type DayMembership = { included: ReadonlySet<string>; excluded: ReadonlySet<string> };
  export function eligibleImages(items: readonly StoredItem[], plan: WallPlan, m: DayMembership): StoredItem[]; // images only, input order kept
  ```

- [ ] **Step 1: Write the failing tests:**
  - `expandTags: Family covers Family/Holidays and Family/Holidays/2019`, built from `parentId` links. Cycles in bad data don't loop.
  - `wallPlan: an album or tag Immich no longer lists is missing and contributes nothing`:
    - `missing` holds that pick;
    - the plan's arrays don't contain it;
    - `tags === null` makes every tag pick missing;
    - person picks are never missing here.
  - `wallPlan: in whole-library mode include picks are ignored`: `includeAlbums`, `includeTags` and `includePeople` are empty, and `fingerprint === wallFingerprint(s)`.
  - `eligibleImages: all mode keeps every image not excluded; videos never`.
  - `eligibleImages: matching keeps an image in an included album OR with an included tag OR showing an included person`. Three images, each matching by one route, all kept; a fourth matching none, dropped.
  - `eligibleImages: Keep off beats include`: an image both included and excluded is dropped.
  - `eligibleImages: matching with no include picks keeps nothing`.

- [ ] **Step 2: Run** the file. Expected: FAIL.

- [ ] **Step 3: Implement `wall-filter.ts`.** People matching uses `item.people.some(p => plan.includePeople.has(p.id))`.

- [ ] **Step 4: Run** the file. Expected: PASS.

- [ ] **Step 5: Commit:** `feat(pensieve): wall photo eligibility rules`.

---

### Task 4: The sync stores a fingerprinted wall pool, fails closed, and can be nudged

**Files:**
- Modify: `server/modules/pensieve/sync.ts`
- Test: `test/pensieve-wall-sources.test.ts`, using the `house()`-style harness from `test/pensieve-server.test.ts` (copy the minimal pieces it needs: `isolateEnv`, `fakeImmich`, `createApp`, `seedUsers`)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  ```ts
  // StoredYear gains:
  wall?: StoredItem[];      // rankImages(eligible).slice(0, YEAR_ITEMS)
  wallLive?: StoredItem[];  // rankImages(eligible with livePhotoVideoId).slice(0, 24)
  wallIds?: string[];       // every eligible image id of the year's whole day
  // TodayPayload gains:
  wallFingerprint?: string; // present only when filtering
  export function pullToday(cfg, day, zone?, signal?, plan?: WallPlan): Promise<TodayPayload>; // plan optional; absent or !filtering → payload exactly as today
  export function dayMembership(cfg: ImmichConfig, key: string, plan: WallPlan, zone: string, signal?: AbortSignal): Promise<DayMembership>;
  export function nudgePensieve(db: DB): void; // no-op unless startPensieve's lane is running
  ```

- [ ] **Step 1: Write the failing tests**, with a library where 2024 holds a photo in album "Wall", one tagged `Family/Holidays` with tag pick `Family`, one showing Maya, one screenshot in album "Not wall", and one of nothing:
  - `whole library, no picks: the payload is byte-for-byte what it was` (no `wallFingerprint`, no `wall*` fields) and no `albumIds`/`tagIds` search was sent.
  - `matching: each year's wall pool holds exactly the album, tag and person photos; wallIds lists them; the portal items are unchanged`.
  - `whole library + Keep off: the screenshot is absent from wall and wallIds and still present in items`.
  - `membership asks are one per album or tag id per year, each with that year's day window` (inspect `fake.seen` bodies).
  - `a membership read that fails keeps the last good set and its fingerprint` (`fail` returns 500 for searches carrying `albumIds`). `pensieve_sync.error` is set and the payload is unchanged.
  - `a picked album Immich no longer lists is skipped, not fatal`: the sync succeeds.
  - `nudge after a save runs another sync, even when one is in flight`: start the lane (as the C13 test does, with `setInterval` spied), hold a sync in flight with a slow `fail` hook, save new settings, call `nudgePensieve`, then wait. The stored `wallFingerprint` equals the new `wallFingerprint(settings)`.

- [ ] **Step 2: Run** the file. Expected: FAIL.

- [ ] **Step 3: Implement the sync changes:**
  - **`dayMembership`:** for each id in the plan's four arrays, send `searchMetadataAll(cfg, { ...dayWindow(key, zone), albumIds: [id] /* or tagIds */, size: DAY_SIZE }, signal)`. Union the returned item ids into `included` / `excluded`. Run the asks through `pooled(..., 4, ...)`.
  - **`pullToday`:** when `plan && filtering(plan)`, compute `dayMembership` for each year's key, then `eligibleImages(items, plan, m)`, and set `wall`, `wallLive`, `wallIds` and the payload's `wallFingerprint = plan.fingerprint`.
  - **`syncPensieve`:**
    - read `wallSettings(db)` before `pullToday`;
    - only when `wallFingerprint(settings) !== 'all|'`, call `listAlbums`, and `listTags` only if there are tag picks;
    - build the plan with `wallPlan`;
    - any error in this step goes to the existing `today` failure path.
  - **`nudgePensieve`:** keep the lane's `run` in `Runtime`. A nudge runs `run` once the current `flight` (if any) settles.
  - **Header comment:** update C13 to say the lane may also be nudged by a settings save.

- [ ] **Step 4: Run** `bun test test/pensieve-wall-sources.test.ts test/pensieve-server.test.ts`. Expected: PASS, including C13 (reads still never reach Immich).

- [ ] **Step 5: Commit:** `feat(pensieve): sync a fingerprinted wall pool from albums, tags and people`.

---

### Task 5: Every wall surface reads through `wallView`

**Files:**
- Modify: `server/modules/pensieve/view.ts`
- Test: `test/pensieve-wall-sources.test.ts`

**Interfaces:**
- Consumes: Task 4's payload fields; `wallSettings`, `wallFingerprint` (Task 1).
- Produces:
  ```ts
  function wallView(db: DB): StoredView | null; // module-private
  ```
  - **Demo, or stored fingerprint (`payload.wallFingerprint ?? 'all|'`) is `'all|'` and current is `'all|'`:** the result is `storedView(db)`.
  - **Fingerprints differ:** the result is `storedView(db)` with `years: []`.
  - **Fingerprints match and are not `'all|'`:** each year has `items = wall ?? []`, `live = wallLive`, `count = wallIds.length` and `videos = 0`. Years with an empty `wall` are dropped.

- [ ] **Step 1: Write the failing tests**, with a synced house in matching mode and the Task 4 library:
  - `the wall's slides, memories and live pool hold only eligible photos`: `/api/panel` slides, `/api/panel/m/pensieve/memories`, and `bothSlidesView(db).live`.
  - `the portal still shows the whole day`: `/api/m/pensieve/today` contains the screenshot.
  - `an ineligible photo's preview and thumb on the wall are 404` (from a `BURROW_WALL_NETS` address).
  - `settings changed and no sync since: every wall surface is empty, the portal is unchanged`.
  - `the whole-day viewer hides a photo added to the day after the sync`: add an asset to the fake after the sync, then `/api/panel/m/pensieve/memories/2024` doesn't list it.
  - `after a restart the whole-day viewer is still filtered`: `forgetWallDays(db)`, then the same call lists only `wallIds`.
  - `whole library with no picks: every wall answer equals what it was before this change`. Run the existing wall memories tests unchanged.

- [ ] **Step 2: Run** the file. Expected: FAIL.

- [ ] **Step 3: Implement `wallView`:**
  - Switch `slidesView`, `liveSlidesView`, `bothSlidesView`, `memoriesView`, `wallImageIds`, and `wallDayView` (including its `stillShown` and `held` lookups) and `wallDayHolds` from `storedView` to `wallView`.
  - In `wallDayView`, when filtered, intersect the pulled items with `new Set(year.wallIds)` before `storedFirst`.
  - `todayView`, `widgetView`, `libraryView`, `dayView` and `yearView` keep `storedView`.

- [ ] **Step 4: Run** `bun test test/pensieve-wall-sources.test.ts test/pensieve-server.test.ts test/wall-*.test.ts*`. Expected: PASS.

- [ ] **Step 5: Commit:** `feat(pensieve): wall surfaces show only eligible photos, fail-closed`.

---

### Task 6: Parents' API: `GET` / `PUT /api/m/pensieve/wall-sources`

**Files:**
- Modify: `server/modules/pensieve/wall-sources.ts`: add `ROUTES` and the page builder
- Modify: `server/modules/pensieve/index.ts`: spread `wall.ROUTES` into `routes`
- Test: `test/pensieve-wall-sources.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5; `requireParent` (`mapping.ts`), `storedPeople` (`sync.ts`), `forgetWallDays` (`view.ts`), `nudgePensieve` (`sync.ts`).
- Produces the response of both routes (`WallSourcesPage`):
  ```ts
  {
    immich: 'ok' | 'offline' | 'not_connected';
    mode: WallMode; set: boolean; maxPicks: 20;
    picks: (WallPick & { missing: boolean })[];        // missing is false when Immich is offline (unknown)
    albums: { id: string; name: string; count: number }[] | null;   // null unless immich === 'ok'
    tags: { id: string; name: string }[] | null;                    // name = full path (`value`); null when offline or unsupported
    tagsSupported: boolean | null;                                  // null when offline
    people: { id: string; name: string }[];                         // stored people list, mapped Burrow name over Immich name
  }
  ```
- PUT body: exactly `{ mode, picks: [{ server, kind, role, id }] }`. Names come from the live lists, or from the saved row for picks already saved.

- [ ] **Step 1: Write the failing tests:**
  - `only a parent reads or writes`: Nora and the guest get 403, Alex gets 200, as the C28 test does.
  - `GET lists albums, tags by full path, people, and marks a saved pick Immich no longer has as missing`.
  - `PUT saves mode and picks, audited as pensieve.wall_sources.set with counts and ids`. Check the `audit` row's action and that its detail has no names.
  - `PUT refuses`: extra keys, 21 picks, `server: 'other'`, a person exclude, the same album as include and exclude, and a new album id not in Immich. Each is 400 with a message, and nothing changes.
  - `PUT keeps a saved missing pick`.
  - `Immich offline: a mode-only or remove-only PUT succeeds; adding an album or tag is refused with a message naming the outage`.
  - `not connected: PUT is refused` ("Connect Immich first").
  - `a save clears the wall's whole-day cache`: the next `/memories/:year` asks Immich again.

- [ ] **Step 2: Run** the file. Expected: FAIL.

- [ ] **Step 3: Implement the routes:**
  - `{ method: 'GET', path: '/wall-sources', scope: 'pensieve:read', admin: true }` and `{ method: 'PUT', path: '/wall-sources', scope: 'pensieve:write', admin: true }`, both calling `requireParent(ctx)` first.
  - **PUT order:**
    1. Validate shape with `exactKeys`, then `checkPicks`.
    2. Find the new picks: keys not in the saved set.
    3. If any new album or tag pick exists, fetch the lists. Offline → `badRequest("Immich can't be reached, so new albums and tags can't be added right now. You can still switch modes or remove picks.")`.
    4. Resolve names.
    5. In one `.immediate()` transaction, `saveWallSettings` + `audit(ctx.db, ctx.actor, 'pensieve.wall_sources.set', 'wall', { mode, include: n, exclude: n, ids })`.
    6. Then `forgetWallDays(ctx.db)` and `nudgePensieve(ctx.db)`.
    7. Return the page.

- [ ] **Step 4: Run** `bun test test/pensieve-wall-sources.test.ts test/burrow.test.ts`. Expected: PASS, including the audit sweep in `burrow.test.ts`.

- [ ] **Step 5: Commit:** `feat(pensieve): parents choose the wall's photo sources`.

---

### Task 7: HTML mockup of the "Wall photos" settings section (human gate)

**Files:**
- Create: `var/mockup-wall-photos.html` (gitignored scratch, as AGENTS.md §4 suggests)

- [ ] **Step 1: Build the self-contained mockup** at 390×844, copying the tokens from `design/tokens.css` and matching `night-hours.css`'s card style. Show these states side by side:
  1. Whole library, nothing picked (default).
  2. Whole library + Keep off (one album, one tag).
  3. Only matching photos with albums, tags and people chosen, one pick flagged missing.
  4. Matching with no include picks: the line "Nothing is chosen, so the wall shows no photos."
  5. Immich offline: pickers disabled, with "You can still switch modes or remove picks."
  6. Tags unsupported: "This Immich doesn't support tags."

  Every state carries the line "Phones still see every photo."

- [ ] **Step 2: Screenshot it** with Playwright at 390×844, `deviceScaleFactor: 2`, and send it to the human.

- [ ] **Step 3: STOP.** Wait for the human's approval or changes before Task 8.

---

### Task 8: The "Wall photos" section in React

**Files:**
- Create: `client/src/screens/wall-settings/WallPhotosSection.tsx`
- Create: `client/src/screens/wall-settings/wall-photos.css`
- Modify: `client/src/screens/wall-settings/sections.ts`: add `{ id: 'photos', label: 'Wall photos', lane: 'W', ready: photos.READY, Section: photos.WallPhotosSection }` before `night`
- Test: `test/wall-photos-section.test.tsx` (new), following `test/calendar-wall-ui.test.tsx`'s render pattern

**Interfaces:**
- Consumes: Task 6's `WallSourcesPage`. Declare its type locally in the section file, as `NightHoursSection.tsx` declares `NightPage`.
- Produces (pure, exported for tests):
  ```ts
  export const READY: boolean = true;
  export const PHOTOS_PATH = '/api/m/pensieve/wall-sources';
  export type SentPick = { server: 'primary'; kind: 'album' | 'tag' | 'person'; role: 'include' | 'exclude'; id: string };
  export function togglePick(picks: readonly SentPick[], pick: SentPick): SentPick[]; // adds or removes; adding to one role removes the same kind+id from the other
  export function sentBody(mode: 'all' | 'matching', picks: readonly SentPick[]): { mode: 'all' | 'matching'; picks: SentPick[] };
  export function sectionNotice(page: WallSourcesPage, mode: 'all' | 'matching', picks: readonly SentPick[]): string | null; // the state lines from the mockup
  ```

- [ ] **Step 1: Write the failing tests:**
  - `togglePick adds, removes, and moves an album from Show to Keep off`.
  - `the cap: an add past 20 is refused` and returns the same array.
  - `sectionNotice gives the approved line for each mockup state`, using the exact strings from Task 7.
  - `renders the approved states`, with pickers disabled when `albums === null`.
  - `the section is listed on /wall-settings for a parent only` (`wallSettingsPage('/wall-settings/photos', 'admin')` is `'photos'`, and `'member'` gives `null`).

- [ ] **Step 2: Run** `bun test test/wall-photos-section.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Implement the section** to the approved mockup, with `call()` from `client/src/api.ts`. Each change sends the whole `sentBody` and renders the returned page. Use `createAnswerOrder`, as `NightHoursSection` does, so a slow earlier answer never overwrites a newer one.

- [ ] **Step 4: Run** `bun test test/wall-photos-section.test.tsx`, then `bun run verify-custom`. Expected: PASS, with no hex colours and no background transitions.

- [ ] **Step 5: Commit:** `feat(wall-settings): Wall photos section`.

---

### Task 9: Verification gates

- [ ] **Step 1: Run each gate in turn** and read the output:
  - `bun run verify-custom`: exit 0.
  - `bunx tsc --noEmit`: exit 0, no output.
  - `bun run build`: exit 0.
  - `bun test`: 0 fail.
  - `bun run seed && bun run export && bun run restore-drill && bun run roundtrip`: all pass.
- [ ] **Step 2:** If any gate fails, fix the cause in the owning task's files, rerun that gate, and commit as `fix(pensieve): <what>`.
- [ ] **Step 3:** Push `claude/zealous-thompson-xa851r`.
