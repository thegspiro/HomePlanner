# Pensieve: more than one Immich server, set up from the Keeper's Desk

Status: for approval · 2026-12-20

## Intent

Two grown-ups in the house each run their own Immich server. Today The Burrow
reads exactly one (`BURROW_IMMICH_URL` / `BURROW_IMMICH_KEY` in `.env`), so
only one person's photos ever reach On This Day, the home strip, the kitchen
wall or The Daily Burrow. The family wants those surfaces to feel like one
family's memories, drawn from both libraries.

At the same time the household wants connection settings on a page rather
than in `.env`. This project builds the first piece of that: a protected
store for connection secrets, and the Immich servers on it. The other
connections (Home Assistant, Music Assistant, Google Calendar, AI keys) move
onto the page later, one project each, reusing the store.

## Goals

1. **Several Immich servers, one family collection.** With two (or more)
   servers connected, every Pensieve surface shows both libraries merged, for
   every viewer: phones, portal, home widget, the wall, "+N more", The Daily
   Burrow, the year rail, a year's pages, search, people. (Decided: "both
   everywhere".)
2. **Servers are set up on a page.** A parent adds, tests, renames, replaces
   the key of, and removes an Immich server from the Connections tab of the
   Keeper's Desk, with no restart. (Decided.)
3. **A secrets store any connection can use later.** Keys are encrypted at rest
   with a master key that lives only in `.env` (`BURROW_SECRET_KEY`), never in
   the database. (Decided: "set once in .env".)
4. **One server down never blanks the other.** Each server's last good set
   stands on its own.
5. **Nothing breaks on upgrade.** A house with `BURROW_IMMICH_URL` /
   `BURROW_IMMICH_KEY` set keeps working unchanged, with no action.

## Non-goals

- **Duplicate detection.** The same file on both servers may show twice. This is
  rare for this family (decided), so the merge stays simple.
- **Moving the other connections onto the page.** Later projects.
- **Per-person libraries.** No viewer sees only "their" server. (Decided.)
- **Writing to Immich.** Still read-only, as today.
- **Key rotation of the master key** (re-encrypting under a new
  `BURROW_SECRET_KEY`). A changed master key shows stored keys as unreadable and
  asks for them again; a rotation tool can come later.

## Anti-goals (would make this a failure even if it works)

- A key, or the master key, appearing anywhere it can be read back: a page, an
  API answer, an export, a snapshot, the audit log, a log line, an error
  message, a URL.
- One server being off or misconfigured blanking or freezing the other's photos.
- An existing single-server house losing its photos, face links, wall choices or
  open wall URLs on upgrade.
- The wall's fail-closed rules from the wall photo sources work weakening: a
  server whose wall filter cannot be computed must show none of its photos on
  the wall, never its whole library.

## Constraints

- House rules in `AGENTS.md`: audit every mutation (counts and ids, never a
  secret); bodies through `ctx.body`; migrations idempotent; every durable
  table exported and restored, or listed in `NOT_IN_THE_EXPORT` with a reason;
  CSS tokens only; mockup first for the new screen; the verification gates.
- The Keeper's Desk is for grown-ups (`server/admin.ts`). Server setup is a
  parent's action there.
- Immich is read through `server/modules/pensieve/immich.ts` only (the C10
  allowlist test pins every path it may call).
- The wall photo sources work already records a `server` on every saved pick
  (`'primary'` today). This project gives that field meaning.
- Must run the same on Unraid, Docker, a Linux host and AWS: the master key is
  an ordinary environment variable; no OS keychain, no root.

## Approaches considered

1. **One stored set per server, merged when shown.** *(Chosen.)* The sync asks
   each server on its own and stores each server's today set (and library
   index) separately; every view merges the servers' sets when it reads them.
   Failure isolation, per-server wall fingerprints and removing a server all
   fall out naturally. Cost: a merge step in each view, cheap at a dozen photos
   per year per server.
2. **One combined set per day.** The sync merges all servers into the one stored
   payload; views barely change. But a failed server's old photos must be
   carried forward by hand, and one server's wall change invalidates the whole
   wall until the next sync. Less work now, fragile exactly where it matters.
3. **A Pensieve module per server.** Rejected: duplicates every surface and
   cannot make one merged On This Day.

For the secrets store, one sensible way: a core table, sealed with AES-256-GCM
under a key derived from `BURROW_SECRET_KEY`. A per-module store was not
considered further, since every later connection needs the same thing.

## The design

### 1. The secrets store (core)

- New core migration `015_connection_secrets.sql`: table `connection_secrets`
  (`id` text PK, `kind` text, `ciphertext` blob, `iv` blob, `key_check` text,
  `set_by`, `set_at`). `kind` names the owner (`'immich'` for now).
- New `server/secrets.ts`: `sealSecret(db, id, kind, plain, actor)`,
  `openSecret(db, id) → string | 'unreadable' | null`, `dropSecret(db, id)`,
  `secretsReady() → boolean`.
  - Master key: `BURROW_SECRET_KEY` from the environment, at least 32 bytes
    of randomness (base64 or hex). The store derives the AES key from it with
    HKDF-SHA256 (Bun's built-in WebCrypto), so the raw env value is never the
    cipher key.
  - Each row has its own random 96-bit IV; the row `id` is bound in as
    additional authenticated data, so a ciphertext copied to another row will
    not open.
  - `key_check` is a short HMAC of a fixed label under the derived key, so the
    store can tell "the master key changed" from "this row is damaged". Both
    read as `'unreadable'` to callers.
  - Plain keys are held in memory only while a request or sync uses them.
- `connection_secrets` goes in `NOT_IN_THE_EXPORT` ("encrypted connection keys;
  a restore asks a parent to enter them again"). Snapshots (`snapshot.ts`,
  `VACUUM INTO`, which checks every table and has no exclusions) keep carrying
  the sealed rows unchanged: they are unreadable without `BURROW_SECRET_KEY`,
  and restoring a snapshot on the same house brings its keys back, which is
  what a snapshot restore is for. (My call, after the review: adding an
  exclusion to the snapshot tooling buys nothing the encryption does not.)
- Without `BURROW_SECRET_KEY` set, `secretsReady()` is false: the page says so
  and will not save a key; servers from `.env` work as today.

### 2. The Immich server registry (Pensieve)

- New Pensieve migration `006_servers.sql`: table `pensieve_servers`
  (`id` text PK, a short slug such as `s2`, never reused; `name` text, the
  label a parent chose, 1 to 40 characters; `url` text; `position` int;
  `set_by`, `set_at`). The key lives in `connection_secrets` under
  `immich:<id>`. Up to **4** servers in all, counting the `.env` one (my call:
  keeps the sync bounded; nothing in the design depends on exactly two).
- **The `.env` server** is server `primary`, as it is to the saved wall picks
  today. It is not a row: it is built from `BURROW_IMMICH_URL` /
  `BURROW_IMMICH_KEY` when they are set, named "Immich" unless
  `BURROW_IMMICH_NAME` is set (new, optional). The page shows it as "Set in
  .env": renaming or removing it there is done in `.env`. (My call.)
- **Moving the `.env` server onto the page** is not offered in this project; the
  parent can add it as a new server and remove the `.env` lines, which starts it
  as a new server id (its face links and wall picks would have to be redone).
  (My call; see Open to the builder.)
- `immichConfig()` becomes `immichServers(db) → ImmichServer[]`, each
  `{ id, name, base, key }`, `.env` first then by `position`. A row whose key
  is unreadable is left out of the list and reported on the page. Every call
  site that took the one config takes a server.
- Exports: `pensieve/servers.json` carries each row's name, address and position
  (no key). Restore brings them back keyless; the page shows each as "Enter the
  key again", and the server is skipped by the sync until a key is entered.

### 3. Photos carry their server

- Every stored and served photo, video and face is identified by
  `(server, id)`. Inside Pensieve a ref is written `server:uuid` where a single
  string is needed (cache keys, maps).
- **URLs** gain a server segment: `/asset/:server/:id/thumb|preview|video`,
  `/person/:server/:id`, `/person/:server/:id/face`, and the same under
  `/api/panel/m/pensieve`. The current unprefixed forms stay and mean
  `primary`, so open walls, cached pages and The Daily Burrow's motion regex
  (`motion.ts` `SLIDE_SRC`) keep working; that regex learns the new form too.
- The byte cache key gains the server (`cacheKey(kind, server, id)`). Existing
  cache entries are `primary`'s; the builder may keep reading them under the
  old key or let them expire.
- Every byte route keeps today's rule: a photo's bytes are served only when the
  stored set (now: that server's stored set) holds that photo, checked against
  that server.

### 4. The sync, per server

- `syncPensieve` runs the existing today and people lanes once per server,
  servers one after another (my call: Immich concurrency limits are per server,
  and sequential keeps the outbound load the same as today per server).
- `pensieve_sync` gains a `server` column; primary key becomes `(server, kind)`.
  The migration moves the existing rows to `server = 'primary'` without loss.
- Each server's row stands alone: a server that fails keeps its last good set
  and its own `error`; the others update. Status shown to the family is the
  merged view's: "ok" while any server is current; the stale and offline
  wording applies per server on the Connections tab.
- The wall filter runs per server: each server's stored set carries its own
  `wallFingerprint`, computed from that server's picks only. A mismatch hides
  that server's wall photos, never the other server's. All of the fail-closed
  rules from the wall photo sources design stand, now per server.
- The Immich version gate (1.135 for filtering) is per server.

### 5. Views merge

- `storedView` returns one entry per server; a single merge function builds what
  every surface reads:
  - **Years**: a year present on any server appears once; its items are the
    servers' items for that year, ranked again together by the existing
    `rankYear` and cut to the same `YEAR_ITEMS` (12), so On This Day looks as
    full as today however many servers there are. Counts and video counts
    add, so "+N more" counts every photo of the day on every server, and
    "+N more" itself merges every server's whole day. (My call.)
  - **Library / year rail**: the union of years; a year page reads each server
    and merges newest first, paging with a cursor that holds one position per
    server.
  - **Search**: each server answers; results interleave round-robin by each
    server's own rank (smart-search scores are not comparable across servers).
  - **Wall pool, live pool, "+N more", slides**: the same merge, over each
    server's wall pool.
- The home strip's eight-year cap and the wall's row budgets apply to the merged
  result, unchanged.

### 6. People and faces

- `pensieve_people` (Immich person to family member) and `pensieve_faces`
  (each family member's face ring) gain a `server` column; existing rows become
  `primary`. A family member can be linked on each server ("Maya" on both).
- The **People** page lists each family member once, combining their linked
  people across servers. Tapping a family member opens a new page keyed by the
  family member (`/member/:userId`), whose photos merge every linked Immich
  person on every server, newest first, paged with the same one-position-per-
  server cursor as a year page. Unlinked Immich people are listed per server,
  with the server's name beside them, and open `/person/:server/:id` as today.
  (My call, after the review.)
- The "who is who" mapping page lists Immich people from every server, grouped
  by server name.
- A face ring uses the face chosen on any one server (the parent picks which).

### 7. Wall photo sources across servers

- **Each server has its own mode** (decided): "Whole library" or "Only
  matching photos" is chosen per server, so one server showing only chosen
  albums never empties another server's photos from the wall.
  - `pensieve_wall_mode` changes from one row (`id = 1`) to one row per
    server (`server` PK, `mode`, `set_by`, `set_at`). The migration turns the
    existing row into `primary`'s row without loss. A server with no row is
    "Whole library", as today.
  - `pensieve/wall.json` carries the modes per server; restore still reads the
    old single-mode shape as `primary`'s, so existing exports restore.
  - Each server's wall fingerprint is built from that server's mode and picks
    only, so saving one server's section never changes another's.
- The parents' Wall photos page has **one section per server**, headed with the
  server's name, each holding its own mode switch, its "Show on the wall"
  (in matching mode) and its "Keep off the wall", listing that server's albums,
  tags and people. With only one server the page looks as it does today.
- The `PUT /wall-sources` body grows to carry a mode per server; the current
  single-server body (`{ mode, picks }`) is still accepted as `primary`'s, so an
  open page from before the upgrade keeps working. (My call.)
- `MAX_PICKS` (20) stays house-wide. Offline and too-old rules apply per server:
  one server being away blocks adding albums or tags of that server only, and a
  too-old server can only step back to its whole library.

### 8. The Connections tab

- The Immich card becomes one card per server, plus **Add an Immich server**
  (disabled, with the reason, when `BURROW_SECRET_KEY` is not set or 4 servers
  exist).
- Add / edit form: Name, Address, Key (a password field, never pre-filled;
  editing shows "Key is set" with **Replace**). **Test** asks that server for
  its version, albums, tags and people with the values entered, and reports
  what it can reach, before anything is saved. **Save** stores the row and seals
  the key; **Remove** asks to confirm and says what goes with it (its photos
  leave the house's screens at the next sync; its face links and wall picks
  are deleted).
- Every write is audited: `pensieve.server.add|edit|key|remove` with the server
  id, name and address host only, never the key.
- Writes are parents only and sit under the Keeper's Desk (grown-ups) gate; the
  page routes live in `server/admin.ts` beside `/connections`, or in Pensieve's
  own admin routes, at the builder's choice.
- The new screen gets an HTML mockup first (house rule), with the filled,
  empty, no-master-key, unreadable-key and server-offline states.

### 9. `.env.example`

- Documents `BURROW_SECRET_KEY` (what it protects, how to generate one:
  `openssl rand -base64 32`, that losing it means re-entering stored keys) and
  `BURROW_IMMICH_NAME`.

## What is left to the builder

- Whether the cache keeps reading old unprefixed entries for `primary` or lets
  them expire.
- Exact merge tie-breaks within the rules above.
- Where the server-setup routes live (admin.ts or Pensieve admin routes).
- Splitting the work into reviewable PRs; a natural order is store → registry
  and per-server sync → server-aware refs and views → people → wall picks →
  Connections page.
- Whether "move the `.env` server onto the page, keeping its links" is worth
  adding as a later step (it would need the `.env` server to adopt a row id
  without changing `primary`).

## Testing

- Secrets: seal/open round trip; wrong master key reads `'unreadable'`; a
  ciphertext moved to another row will not open; no key in export, snapshot,
  audit or any API answer (sweep the answers for the plain key).
- Two fake Immich servers (`test/fixtures/pensieve-immich.ts` already runs
  one per test): merged today, year rail, search and people; one server failing
  keeps its last set while the other updates; per-server wall fingerprints; a
  byte request for server A's id against server B is a 404.
- Upgrade: a single-server house migrates with its sync rows, face links,
  mappings, wall picks and old asset URLs intact.
- Export / restore drill and roundtrip with servers present (keys not carried).
- The full verification gates in `AGENTS.md`.
