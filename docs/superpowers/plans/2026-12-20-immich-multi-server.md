# More than one Immich server — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pensieve reads up to four Immich servers, set up by a parent on the Keeper's Desk with encrypted keys, and every photo surface shows them merged.

**Architecture:** A core sealed-secrets store (AES-256-GCM under `BURROW_SECRET_KEY`) holds page-added keys. A Pensieve server registry lists the `.env` server (`primary`) plus page servers. The sync stores one set per server; views merge the servers' sets when read; every photo, face and clip carries its server.

**Tech Stack:** Bun + TypeScript, `bun:sqlite`, WebCrypto (`crypto.subtle`), React + Vite, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-20-immich-multi-server-design.md` — read it first; this plan argues from it.

## Global Constraints

- Up to **4** servers in all, counting the `.env` one (`MAX_SERVERS = 4`).
- The `.env` server's id is `primary`; page servers get slugs `s2`, `s3`, … never reused (next = 1 + highest ever issued, kept in a counter row).
- Server name: 1 to 40 characters after trim; `.env` server named by `BURROW_IMMICH_NAME`, else `"Immich"`.
- Master key: `BURROW_SECRET_KEY`, base64 or hex, decoding to ≥ 32 bytes; AES key derived with HKDF-SHA256 (info `"burrow connection secrets v1"`); 96-bit random IV per row; row id as AES-GCM additional data.
- A key never appears in an API answer, export, audit row, log line, error message or URL. Audit rows carry server id, name and address host only.
- `.env` servers keep working exactly as today with no action; the old asset/person URLs keep meaning `primary`.
- Wall fail-closed rules stand, per server: a server whose plan cannot be computed shows none of its photos on the wall.
- Year cap after merging: `YEAR_ITEMS` (12) via `rankYear`; counts add.
- `MAX_PICKS` (20) stays house-wide.
- House rules (`AGENTS.md`): audit every mutation; bodies via `ctx.body`; CSS tokens only, no background transitions; every durable table exported/restored or in `NOT_IN_THE_EXPORT`; mockup approved before React.
- Never call Immich outside `server/modules/pensieve/immich.ts` (C10 allowlist test).

## Review Focus

1. **A server's key becomes unreadable** (master key changed) → that server drops out of the sync and the views, the Connections card says "Key can't be read, enter it again", the other servers keep working. Test in Task 2.
2. **A byte request names server B with server A's photo id** → 404, never fetched from either. Test in Task 5.
3. **A server is removed while its photos are on an open wall** → its photos 404 at once and leave the merged views at once (not at the next sync). Test in Task 5.
4. **An upgraded single-server house with an open wall from before** → old `/asset/:id/preview` URLs and old `PUT /wall-sources` bodies still work. Tests in Tasks 5 and 8.
5. **One server times out during the sync** → its last good set stands with its own error; the other server's set updates in the same run. Test in Task 4.

---

## Phase boundaries

Tasks 1–3 can merge as one PR (no visible change), 4–6 as a second (merged photos), 7–9 as a third (people, wall picks, setup page). Each phase ends with the full verification gates green.

### Task 0: Mockup, then stop for approval

**Files:** Create `var/mockup-multi-server.html` (gitignored), screenshot `var/mockup-multi-server.png`.

- [ ] **Step 1:** Build a standalone HTML mockup with tokens copied from `design/tokens.css`, at 1280×800 (Keeper's Desk) and 390×844 (phone), showing:
  - **Connections tab:** two Immich cards (one marked "Set in .env", one page server), an "Add an Immich server" button, and the add/edit form (Name, Address, Key as a password field with "Key is set · Replace", Test, Save, Remove with its confirm wording).
  - **Its states:** test result (version, albums, tags, people counts); no `BURROW_SECRET_KEY` ("Set BURROW_SECRET_KEY in .env to add servers here."); unreadable key ("Key can't be read, enter it again."); server offline; four servers (Add disabled).
  - **Wall photos page:** one section per server, each with its own mode switch, Show and Keep off groups.
  - **People page:** a merged family member, plus unlinked people under a server heading.
- [ ] **Step 2:** Screenshot it and send it to the human. **Stop until they approve.** No React work in Tasks 7–9 before approval; Tasks 1–6 may proceed meanwhile.

### Task 1: Sealed secrets store (core)

**Files:**
- Create: `server/migrations/015_connection_secrets.sql`, `server/secrets.ts`, `test/secrets.test.ts`
- Modify: `server/restore-drill.ts` (`NOT_IN_THE_EXPORT`), `.env.example`

**Interfaces:**
- Produces:
  - `secretsReady(): boolean` — `BURROW_SECRET_KEY` set and valid.
  - `sealSecret(db: DB, id: string, kind: string, plain: string, setBy: string, at: string): Promise<void>` — upsert; throws `badRequest` when not ready.
  - `openSecret(db: DB, id: string): Promise<string | 'unreadable' | null>` — null when no row.
  - `dropSecret(db: DB, id: string): void`.
- Table `connection_secrets(id TEXT PK, kind TEXT NOT NULL, ciphertext BLOB NOT NULL, iv BLOB NOT NULL, key_check TEXT NOT NULL, set_by TEXT NOT NULL REFERENCES users(id), set_at TEXT NOT NULL)`.

- [ ] **Step 1: Write failing tests** in `test/secrets.test.ts`:
  - `seal then open returns the plain key`
  - `without BURROW_SECRET_KEY: secretsReady() is false and sealSecret throws`
  - `a key shorter than 32 bytes is not ready`
  - `a different master key opens as 'unreadable'` (and the row is kept)
  - `ciphertext copied to another row id opens as 'unreadable'`
  - `the plain key appears nowhere in the stored row` (scan every column as text and hex)
  - `connection_secrets is listed in NOT_IN_THE_EXPORT`
- [ ] **Step 2:** `bun test test/secrets.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement. `key_check` = base64 HMAC-SHA256 of `"burrow key check"` under an HKDF sibling key (info `"burrow key check v1"`); a mismatch means `'unreadable'` without attempting decrypt. Cache derived keys per process keyed by a hash of the env value. Add the `NOT_IN_THE_EXPORT` entry: `'encrypted connection keys; a restore asks a parent to enter them again'`. Snapshots are unchanged (spec §1). Document `BURROW_SECRET_KEY` in `.env.example` (what it protects, `openssl rand -base64 32`, losing it means re-entering stored keys).
- [ ] **Step 4:** `bun test test/secrets.test.ts` → PASS; `bun run verify-custom` → PASSED.
- [ ] **Step 5:** Commit `feat(secrets): a sealed store for connection keys`.

### Task 2: Immich server registry

**Files:**
- Create: `server/modules/pensieve/006_servers.sql`, `server/modules/pensieve/servers.ts`, `test/pensieve-servers.test.ts`
- Modify: `server/modules/pensieve/index.ts` (migration, export/restore claim `pensieve/servers.json`), `server/demo/index.ts` (`isPensieveDemo` false when any page server row exists), `server/restore-drill.ts` (comparators), `.env.example` (`BURROW_IMMICH_NAME`)

**Interfaces:**
- Consumes: Task 1's `sealSecret`, `openSecret`, `dropSecret`, `secretsReady`.
- Produces:
  - `type ImmichServer = ImmichConfig & { id: string; name: string; source: 'env' | 'page' }`
  - `type ServerProblem = { id: string; name: string; problem: 'unreadable' | 'no_key' }`
  - `PRIMARY_SERVER = 'primary'` (re-exported from `wall-sources.ts`), `MAX_SERVERS = 4`
  - `immichServers(db: DB): Promise<ImmichServer[]>` — env first, then `position`; skips problem rows.
  - `serverRows(db: DB): { id: string; name: string; url: string; position: number; problem: ServerProblem['problem'] | null }[]` — every row, for the page (no key).
  - `serverById(db: DB, id: string): Promise<ImmichServer | null>`
  - `addServer(db, input: { name: string; url: string; key: string }, setBy: string): Promise<string>` (returns new id)
  - `editServer(db, id, input: { name?: string; url?: string }, setBy): void`
  - `replaceKey(db, id, key: string, setBy): Promise<void>`
  - `removeServer(db, id): void` — deletes the row, its secret, and every per-server row in Pensieve tables that exist at that point (Tasks 3, 4, 7 each add their table to this function and its test).
  - `onServersChanged(fn: (db: DB) => void): void` — called after add/edit/key/remove; the sync registers a nudge.
  - `exportServers(db): ExportFile[]` / `restoreServers(db, files, people)` — name, url, position, set_by username; no key.
- Table `pensieve_servers(id TEXT PK CHECK (id GLOB 's[0-9]*'), name TEXT NOT NULL, url TEXT NOT NULL, position INTEGER NOT NULL, set_by TEXT NOT NULL REFERENCES users(id), set_at TEXT NOT NULL)` plus `pensieve_server_seq(id INTEGER PK CHECK (id = 1), last INTEGER NOT NULL)`.
- URL rule: `http(s)://host[:port][/path]`, no credentials, no query/fragment, trailing slashes trimmed; stored as given (the client appends `/api` as `immichConfig()` does today).

- [ ] **Step 1: Write failing tests:**
  - `no rows and no .env: immichServers is empty`
  - `.env only: one server, id 'primary', name 'Immich' or BURROW_IMMICH_NAME`
  - `add assigns s2, then s3; a removed s2 is never reissued`
  - `a fifth server (counting .env) is refused` → badRequest containing `"4"`
  - `name over 40 characters, an empty name, a URL with user:pass@, a non-http URL are refused`
  - `an unreadable key leaves the server out of immichServers and reports it in serverRows` (Review Focus 1)
  - `restore brings servers back keyless; serverRows reports 'no_key'`
  - `exportServers carries no key` (sweep the JSON for the plain key)
  - `isPensieveDemo is false once a page server exists`
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Leave `immichConfig()` in `immich.ts` as the `.env` reader; only `servers.ts` calls it after this task's later callers migrate (Tasks 4–8).
- [ ] **Step 4:** `bun test test/pensieve-servers.test.ts` → PASS; `bun run seed && bun run export && bun run restore-drill && bun run roundtrip` → PASSED; `rm -rf export`.
- [ ] **Step 5:** Commit `feat(pensieve): a registry of Immich servers`.

### Task 3: Wall mode per server (storage)

**Files:**
- Create: `server/modules/pensieve/007_wall_mode_per_server.sql`
- Modify: `server/modules/pensieve/wall-sources.ts`, `server/modules/pensieve/servers.ts` (`removeServer`), `server/restore-drill.ts`, `test/pensieve-wall-sources.test.ts`

**Interfaces:**
- Produces (replacing the single-mode forms):
  - `wallSettings(db: DB, server: string): WallSettings` — that server's mode and picks.
  - `allWallSettings(db: DB): Map<string, WallSettings>`
  - `saveWallSettings(db, server: string, s: WallSettings, setBy, at)` — replaces only that server's mode and picks.
  - `wallFingerprint(s: WallSettings)` unchanged (per server by construction).
  - `wall.json`: `{ servers: { [server]: { mode, set_by, set_at, picks } } }`; restore also accepts the old `{ mode, set_by, set_at, picks }` as `primary`'s.
- Migration: rebuild `pensieve_wall_mode` as `(server TEXT PK, mode, set_by, set_at)`, copying the `id = 1` row to `server = 'primary'`. Idempotent (guarded by the column check the house's migration runner allows; follow `011_retire_house_zones.sql`'s pattern).

- [ ] **Step 1: Write failing tests:** `the old single row migrates to primary`; `saving s2's settings leaves primary's mode, picks and fingerprint untouched`; `an old-shape wall.json restores as primary's`; `removeServer deletes its mode and picks`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; update existing call sites to pass `PRIMARY_SERVER` so behaviour is unchanged.
- [ ] **Step 4:** `bun test test/pensieve-wall-sources.test.ts` → PASS; drill + roundtrip → PASSED.
- [ ] **Step 5:** Commit `feat(pensieve): the wall's photo mode is kept per server`.

### Task 4: The sync, per server

**Files:**
- Create: `server/modules/pensieve/008_sync_per_server.sql`
- Modify: `server/modules/pensieve/sync.ts`, `server/modules/pensieve/servers.ts` (`removeServer`), `test/pensieve-server.test.ts`, `test/fixtures/pensieve-immich.ts` (two fakes side by side)

**Interfaces:**
- Produces:
  - `storedToday(db: DB, server: string)` and `storedPeople(db: DB, server: string)` (same return types as today).
  - `storedTodays(db: DB): { server: string; day: string; asOf: string; payload: TodayPayload }[]` — every server's row in registry order, skipping servers no longer registered.
  - `storedPeoples(db: DB): { server: string; asOf: string; people: StoredPerson[] }[]`
  - `serverSyncState(db: DB): { server: string; asOf: string | null; error: string | null }[]` — for the Connections cards.
  - `SyncOutcome` gains `servers: { id: string; result: 'synced' | 'failed'; error?: string }[]`; top-level `result` is `'synced'` when any server synced.
- Migration: rebuild `pensieve_sync` with `server TEXT NOT NULL`, PK `(server, kind)`; existing rows become `primary`.
- `syncPensieve` loops `await immichServers(db)` one after another; each server's lane is today's body with `cfg = server` and `wallSettings(db, server.id)`. A thrown server records its own `error`/`attempted_at` and the loop goes on. `onServersChanged` → `nudgePensieve`.

- [ ] **Step 1: Write failing tests:** `two servers: each server's set is stored under its own row`; `server s2 times out: primary updates, s2 keeps its last set and its error` (Review Focus 5); `s2's wall picks change only s2's wallFingerprint`; `a single-server house migrates its sync rows to primary and keeps serving`; `removeServer deletes its sync rows`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; existing readers call `storedToday(db, PRIMARY_SERVER)` until Task 6 merges them.
- [ ] **Step 4:** `bun test test/pensieve-server.test.ts test/pensieve-wall-sources.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(pensieve): sync each Immich server on its own`.

### Task 5: Photos carry their server (URLs, bytes, cache, clips)

**Files:**
- Modify: `server/modules/pensieve/items.ts`, `index.ts` (portal and wall routes), `bytes.ts`, `cache.ts`, `motion.ts`, `faces.ts` (face src), `test/pensieve-server.test.ts`

**Interfaces:**
- Produces:
  - `StoredItem.server?: string` — set by the merge (Task 6); absent means `primary`.
  - `PensieveItem.server: string`, `PensieveWallPhoto.server: string`.
  - `assetPath(mount: string, server: string, id: string, part: 'thumb' | 'preview' | 'video'): string` → `${mount}/asset/${server}/${id}/${part}`.
  - `facePath(mount: string, server: string, personId: string): string` → `${mount}/person/${server}/${personId}/face`.
  - Routes: `/asset/:server/:id/thumb|preview|video`, `/person/:server/:id`, `/person/:server/:id/face`, and the wall's `/asset/:server/:id/preview|thumb`; the unprefixed forms stay, meaning `primary`.
  - `cacheKey(kind: CacheKind, server: string, id: string): string` — `primary` keeps today's key, so existing cache entries stay valid (the builder's call in the spec, taken here).
  - `assetImageResponse(db, server, id, size, signal)`, `videoResponse(db, server, id, req)`, `faceResponse(db, server, id, signal)`, `wallShowsPhoto(db, server, id, signal)`.
  - Motion: `SLIDE_SRC` matches both forms; clip files for non-primary servers are named `<server>-<uuid>.mp4` (primary keeps `<uuid>.mp4`); `CLIP` parses both.
- Rule: a byte route answers only when that server is registered and that server's stored set (or its verdict cache) holds the id; it fetches only from that server.

- [ ] **Step 1: Write failing tests:** `server B's URL with server A's photo id is 404 and calls neither server` (Review Focus 2); `the old /asset/:id/preview URL still serves primary's photo` (Review Focus 4); `removing s2 makes its photo URLs 404 at once` (Review Focus 3); `s2's thumb is cached under its own key`; `a non-primary Live Photo's clip is named with its server and served`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Unknown server segments are 404 (validate against the registry, `GLOB 's[0-9]*'` or `primary`).
- [ ] **Step 4:** `bun test test/pensieve-server.test.ts` → PASS; `bunx tsc --noEmit` → no output.
- [ ] **Step 5:** Commit `feat(pensieve): every photo, face and clip carries its server`.

### Task 6: Views merge the servers

**Files:**
- Create: `server/modules/pensieve/merge.ts`, `test/pensieve-merge.test.ts`
- Modify: `server/modules/pensieve/view.ts`, `client/src/api.ts` (types gain `server`; year-page cursor)

**Interfaces:**
- Consumes: Task 4's `storedTodays`, Task 5's `StoredItem.server`.
- Produces (pure, in `merge.ts`):
  - `mergeYears(sets: { server: string; years: StoredYear[] }[]): StoredYear[]` — per year: items tagged with their server, ranked again by `rankYear`, cut to `YEAR_ITEMS`; `count` and `videos` add; `live` concatenated.
  - `mergeLibrary(sets: { server: string; library: LibraryYear[] }[]): LibraryYear[]` — union, counts add.
  - `interleave<T>(lists: T[][]): T[]` — round-robin, for search.
  - `type YearCursor = Record<string, number>`; `encodeCursor(c): string` (base64url JSON), `decodeCursor(raw: string | null): YearCursor | null` (rejects anything not `{server: non-negative int}`).
- `view.ts`: `storedView` merges every server's set (wall views merge each server's wall pool, with each server's fingerprint checked against `wallSettings(db, server)` alone); `yearView` takes `?cursor=` and returns `nextCursor: string | null` (keep `page` for `primary`-only houses so old clients work); `dayView`, `wallDayView`, `searchView` ask each server and merge; status is `'ok'` while any server is current.

- [ ] **Step 1: Write failing tests** (`test/pensieve-merge.test.ts` for the pure functions; `test/pensieve-server.test.ts` end to end with two fakes): `a year on both servers is one year with up to 12 items and added counts`; `a year on one server only appears`; `a server whose wall fingerprint mismatches contributes no wall photos, the other still does`; `year paging walks both servers newest first with no repeats or gaps`; `a forged cursor is a 400`; `search interleaves both servers' results`; `"+N more" lists both servers' whole day`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `bun test` (full) → 0 fail; `bun run build` → OK.
- [ ] **Step 5:** Commit `feat(pensieve): every view merges the house's Immich servers`.

### Task 7: People and faces per server

**Files:**
- Create: `server/modules/pensieve/009_people_per_server.sql`
- Modify: `mapping.ts`, `faces.ts`, `view.ts`, `index.ts` (`/member/:userId`, `/mapping/:server/:personId`), `servers.ts` (`removeServer`), `client/src/api.ts`, the Pensieve People screen and mapping screen in `client/src/screens/`, `test/pensieve-server.test.ts`, `test/pensieve-screens.test.ts`

**Interfaces:**
- Produces:
  - `pensieve_people` and `pensieve_faces` gain `server TEXT NOT NULL DEFAULT 'primary'`; `pensieve_people` PK becomes `(server, person_id)`; `pensieve_faces` keeps PK `user_id` with `(server, person_id)` naming the chosen face.
  - `setMapping(db, server, personId, userId | null, immichName)`; `mappedNames(db, viewerId): Map<string, string>` keyed `server:personId`.
  - `memberView(db, userId, rawCursor, viewerId, signal): Promise<{ member: { userId: string; name: string; face: string | null }; items: PensieveItem[]; nextCursor: string | null }>` — every linked person on every server, newest first, cursor as Task 6.
  - `peopleView` lists each linked family member once (`href: /pensieve/member/<userId>`) and unlinked people per server with `serverName`.
  - Exports `people.md` / `faces.json` carry `server`; restore reads old files as `primary`.

- [ ] **Step 1: Write failing tests:** `Maya linked on both servers is listed once and her page has both servers' photos`; `an unlinked person on s2 is listed under s2's name`; `old people.md and faces.json restore as primary`; `removeServer deletes its mappings and resets a face chosen on it`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement, client screens from the approved mockup (Task 0).
- [ ] **Step 4:** `bun test` → 0 fail; drill + roundtrip → PASSED; `rm -rf export`.
- [ ] **Step 5:** Commit `feat(pensieve): people and faces across servers`.

### Task 8: Wall photos page per server

**Files:**
- Modify: `server/modules/pensieve/wall-routes.ts`, `client/src/screens/wall-settings/WallPhotosSection.tsx`, `wall-photos.css`, `test/pensieve-wall-sources.test.ts`, `test/wall-photos-section.test.tsx`

**Interfaces:**
- Produces:
  - `GET /wall-sources` → `{ maxPicks, picksUsed, servers: WallSourcesServer[] }` where `WallSourcesServer` is today's `WallSourcesPage` minus `maxPicks`, plus `{ server: string; name: string }`.
  - `PUT /wall-sources` body `{ server, mode, picks }` saves that server's section only; the old body `{ mode, picks }` is still accepted as `primary`'s (Review Focus 4). All today's rules (offline, version gate, step-back) apply per server; `MAX_PICKS` counts all servers.
  - Client: one section per server headed by its name; with one server the page renders as today.

- [ ] **Step 1: Write failing tests:** `saving s2's section leaves primary's untouched`; `an old-shape PUT saves primary's`; `s2 offline blocks adding s2's albums only`; `the 20-pick cap counts both servers`; `one server renders exactly as today's page` (client).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement from the approved mockup.
- [ ] **Step 4:** `bun test test/pensieve-wall-sources.test.ts test/wall-photos-section.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat(pensieve): the wall photos page has a section per server`.

### Task 9: Setting up servers on the Connections tab

**Files:**
- Modify: `server/connections.ts`, `server/admin.ts`, `client/src/api.ts`, `client/src/screens/ConnectionsKeeper.tsx`, `client/src/screens/connections-keeper.css`, `test/connections.test.ts`, `test/connections-keeper.test.tsx`, `test/admin.test.ts`

**Interfaces:**
- Consumes: Task 2's registry functions, Task 4's `serverSyncState`.
- Produces (under the Keeper's Desk gate, parents only, every write audited):
  - `ConnectionsOverview.connections` holds one `immich` card per server: `Connection` gains `server?: { id: string; name: string; source: 'env' | 'page'; problem: 'unreadable' | 'no_key' | null }`; plus `immichSetup: { secretsReady: boolean; canAdd: boolean; max: number }`.
  - `POST /admin/connections/immich/test` `{ url, key?, server? }` → `{ ok: true; version: string; albums: number; tags: number | null; people: number } | { ok: false; problem: string }` — with `server` and no `key`, tests the stored key. Not audited (no write).
  - `POST /admin/connections/immich` `{ name, url, key }` → `{ id }`; audit `pensieve.server.add` `{ id, name, host }`.
  - `PATCH /admin/connections/immich/:id` `{ name?, url? }`; audit `pensieve.server.edit`.
  - `PUT /admin/connections/immich/:id/key` `{ key }`; audit `pensieve.server.key` `{ id }`.
  - `DELETE /admin/connections/immich/:id`; audit `pensieve.server.remove` `{ id, name, host }`.
  - `.env` server (`primary`): edit, key and delete answer 400 "This server is set in .env."
  - Copy: no master key → "Set BURROW_SECRET_KEY in .env to add servers here."; unreadable → "Key can't be read, enter it again."; four servers → Add disabled with "The Burrow reads up to 4 Immich servers."; remove confirm → "Remove <name>? Its photos leave the house's screens, and its face links and wall choices are deleted."

- [ ] **Step 1: Write failing tests:** `a parent adds, tests, renames, replaces the key of and removes a server, each audited without the key` (sweep every answer and audit row for the plain key); `a child and a guest get 403`; `test with a wrong key reports the refusal and saves nothing`; `the .env server cannot be edited here`; `without BURROW_SECRET_KEY add is refused with the copy above`; client: cards, form states and copy from the mockup.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement from the approved mockup; bodies via `ctx.body`/`readRequestBody`, exact-key checks as `wall-routes.ts` does.
- [ ] **Step 4:** Full gates: `bun run verify-custom`, `bunx tsc --noEmit`, `bun run build`, `bun test`, `bun run seed && bun run export && bun run restore-drill && bun run roundtrip`, then `rm -rf export`.
- [ ] **Step 5:** Commit `feat(admin): set up Immich servers on the Connections tab`.
