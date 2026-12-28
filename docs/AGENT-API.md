---
type: reference
title: The Burrow Agent API
created: 2026-08-12
updated: 2026-11-28
tags:
  - burrow
  - api
  - agents
---

# The Burrow Agent API

Agents use the same HTTP API the family interface uses. A raw token is shown once
at mint time, stored only as a hash, and sent in the `Authorization` header:

```bash
curl -H "Authorization: Bearer $BURROW_TOKEN" "$BURROW_URL/api/m/grocery/state"
```

**Never put a token in a URL.** Examples below assume `BURROW_URL` is set.

Every starter module (`scriptorium`, `owlery`, `grocery`, `calendar`, `music`,
`pensieve`, `tasks`, `map`) is mounted at `/api/m/<id>`; the house's own routes
live directly under `/api`. This document lists the routes for the eight starter
modules, including the human-only and LAN panel doors.

---

## Person binding — what a token IS

A Keeper mints a token with a set of scopes and a `user_id`. The token then acts
AS that person:

- **Scopes are capped by the person's live access on every request.** Demote or
  disable the person and their tokens go silent the same moment; restoring access
  restores the token without re-minting.
- **A request cannot name somebody else**, except where a Keeper could name them
  through the same route as a signed-in person. Those exceptions are listed per
  module below, and nowhere else.
- **An agent is never admin.** `*` and `admin` cannot be minted. An `admin: true`
  route is reachable by a token only through a hand-enumerated
  `<module>:keeper` scope (`server/auth.ts` → `KEEPER_SCOPES`), and only while
  the bound person is an enabled admin AT THAT INSTANT — re-read from the users
  row on every request, never decided at mint time.
- **A guest may hold a token, only for her own rooms** (for Pat, the house's
  voice agent). The mint refuses any scope the guest does not hold that day
  (`a guest's token carries only that guest's own rooms, and <scope> is not one`),
  so no keeper scope and no ungranted room. At request time the token is capped by
  her live grants like any bound token.
- Every mutation is audited as `agent:<token-id>` with the bound person in
  `meta.user`. The audit names the AGENT, never the Keeper it acts for.

### Minting

```bash
curl -X POST "$BURROW_URL/api/admin/tokens" \
  -H 'Content-Type: application/json' \
  -b "$BURROW_KEEPER_COOKIE" \
  --data '{"name":"Butler house","user_id":"user_…","scopes":[
    "core:read","core:write",
    "scriptorium:read","scriptorium:write",
    "owlery:read","owlery:write",
    "grocery:read","grocery:write",
    "calendar:read","calendar:write",
    "music:read","music:write",
    "pensieve:read","pensieve:write",
    "tasks:read","tasks:write",
    "map:read","map:write"]}'
```

The response carries `{"token":"bt_…"}` once. `GET /api/admin/tokens` lists
names, scopes, bindings and use timestamps without secrets;
`POST /api/admin/tokens/:id/revoke` kills one.

A token that should pass one module's grown-up gate also carries that module's
keeper-by-proxy scope — `scriptorium:keeper`, `owlery:keeper`, `grocery:keeper`,
`calendar:keeper`, `music:keeper`, `pensieve:keeper`, `tasks:keeper`,
`map:keeper`. Each opens exactly the module it names. A token's requested scopes
are fixed at mint: add a new module by re-minting the house token, not by
assuming the old token inherits its scopes.
The mint refuses any of them on a token not bound to a Keeper, so a token cannot
be armed months early against a member who is later promoted, and the gate
re-reads the person's role on every request regardless.

### Error contract

Errors are JSON, `{"error":"<code>","message":"<words>"}`, with the status that
matches the refusal:

| Status | Means |
|--------|-------|
| `400` | the body is invalid, or the write would change an immutable journal |
| `401` | the token is unknown or revoked |
| `403` | scope, binding, a grown-up gate, or a switch that is off |
| `404` | no such thing — sometimes deliberately, so a sibling's id leaks nothing |
| `409` | a state conflict (already approved, or a stale draft revision) |
| `421` | the Host header is not on the allowlist |
| `429` | too many failed sign-ins from this identity or address |

**A refusal is the contract.** Print the server's own `message`; never soften it
into "something went wrong", and never retry the same request.

---

## The house — `/api`

| Route | Scope | Notes |
|-------|-------|-------|
| `GET /api/session` | — | a person's cookie returns identity and navigation; a bearer token receives `{ user: null }` |
| `GET /api/home` | `core:read` | the bound person's home screen; `?user=` must be the bound person |
| `GET /api/perch` | `core:read` | same identity rule |
| `POST /api/perch/seen` | `core:write` | body `{ channel: string }` |
| `GET /api/people` | `core:read` | the roster, guests excluded, no secret hashes |
| `POST /api/media` | `core:write` | **multipart**, field `file`; type decided by magic bytes |
| `GET /api/media/:id` | `core:read` | raw bytes; every module votes on who may fetch them |
| `GET /api/me/activity` | `core:read` | the bound person's own activity — there is no `?user=` |

Nobody, Keeper included, reads another person's home screen or perch, so the
agent lane gets no wider reach there either. A media id is the sha256 of the
bytes, so re-uploading the same file is idempotent.

---

## The Remembrall — `/api/m/scriptorium`

Scopes `scriptorium:read` / `scriptorium:write`. The family name is The
Remembrall; the module id is `scriptorium` everywhere machine-readable, and
renaming it bricks the database on boot.

`?user=` on the study lanes (`/queue`, `/review`, `/undo`, `/cards/:id/act`,
`/verses/:noteId/act`, `/prefs`, `/stats`, `/stuck`, `/ladder`,
`/decks/:slug/study`) may name another person **from a Keeper-bound token**.
`GET /decks` is the exception: a token always answers for its own person.

**A verse is scheduled; a rung is rendered.** One FSRS schedule per
(verse, person), plus a `level` saying how hard the next prompt is:
level 0 is the read-through — the passage whole, nothing asked — then every
available, unomitted `scr:<verse>` prompt in verse order, then the cloze
rungs from the fewest blanks to the most, then first letters, then saying the
whole passage from the reference. The rungs themselves are computed from the
note's masks on every read and stored nowhere, and a verse never meets a rung
more than one above the last one that person got right. Inside one sitting a
verse climbs at most **3 times and is shown at most 6 times**, and **only the
first graded answer of a family day moves the FSRS schedule** — the later ones
move the level only. The catechism and `basic_reversed` twins are scheduled per
CARD and use `/cards/:id/act`.

| Route | Body / query |
|-------|--------------|
| `GET /queue` | `?limit` (default 40, cap 200), `?deck`, `?user` |
| `POST /review` | a verse: `{ note_id, rating: 0–4, duration_ms? }` · a card: `{ card_id, rating: 1–4, duration_ms? }` — one or the other, never both |
| `POST /undo` | — |
| `POST /cards/:id/act` | `{ action: suspend\|unsuspend\|bury\|due\|forget\|unleech, days? }` — a verse's card is refused, naming the verse route |
| `POST /verses/:noteId/act` | `{ action: suspend\|unsuspend\|bury\|due\|forget\|unleech, days? }` |
| `GET /prefs` · `PATCH /prefs` | `{ desired_retention?, new_per_day?, new_verses_per_day?, max_reviews_per_day?, easy_days?, leech_threshold?, gate_days?, params_id? }` |
| `GET /stats` · `GET /stuck` · `GET /ladder` · `GET /progress` | `?user` where noted |
| `GET /decks` · `POST /decks` | `{ name, description?, set? }`; the list holds the decks of the sets in use, and a new deck joins the set in use unless `set` names another |
| `GET /sets` | what the house can memorize, and `using`: a set's id, `all`, or null once the new Remembrall is on |
| `POST /sets` [admin] | `{ name, one }` — `one` is the word for one piece, such as `line`; makes the set and its first deck |
| `PUT /sets/using` [admin] | `{ set }` — a set's id, or `all` |
| `PATCH /decks/:slug` [admin] | `{ learn_in_order: boolean }`; needs `scriptorium:keeper` for a Keeper-bound token |
| `POST /decks/:slug/study` | `{ studying?: boolean }` — anything but literal `false` subscribes |
| `GET /decks/:slug/notes` | `?q` |
| `POST /preview` | a note shape plus `masks?`, `extras?` |
| `POST /decks/:slug/notes` | `{ kind?: basic\|basic_reversed\|cloze\|verse, text, prompt?, reference?, tags?, media?, source?, sort? }` |
| `GET /notes/:id` · `PATCH /notes/:id` · `DELETE /notes/:id` | the patch merges onto the current note |
| `POST /decks/:slug/members` [admin] | `{ user_id }` |
| `GET /overview` [admin] · `GET /ai-status` [admin] | — |
| `GET /passage` [admin] | `?ref=` |
| `POST /generate-set` [admin] | `{ ref }` (409 if that passage is already a note) · for a deck outside Bible verses, `{ ref: "Title · Author", text, deck }` with the words themselves |
| `POST /illustrate` [admin] | `{ prompt, model: nano-banana-2\|gpt-image-2.6-sunburst, raw? }` |
| `PATCH /draft/:id` [admin] | `{action:'regenerate'}` · `{action:'illustrate', model?, prompt?}` · `{component_id, set_aside?, prompt?, answer?}` · `{user_id, checked}` |
| `POST /draft/:id/approve` [admin] | `{ user_ids: string[] }`, each already studying the draft's deck (`family-verses` for scripture) |
| `DELETE /draft/:id` [admin] | drafts only; an approved draft is part of the record |
| `POST /bulk` [admin] | `{ user, action: forget-deck\|forget-all\|unsuspend-all\|clear-leeches\|unbury-all, deck? }` |

A cloze note needs a `{{c1::…}}` blank; a verse note needs a reference; a basic
note needs a prompt.

---

## The Owlery — `/api/m/owlery`

Scopes `owlery:read` / `owlery:write`. Delivery is knowable; reading is not.
There is no `reply_to` column, so threads are unbuildable, and no response
carries `opened_at`. A letter with reactions carries
`reactions: [{ user_id, name, reaction }]`.

| Route | Body / query |
|-------|--------------|
| `GET /mailbox` | — |
| `GET /outbox` | `?to=`; without it, `new_reactions` is the time of the newest reaction the writer has not been shown |
| `GET /chest` | `?with=sent\|grownups\|<person id>` |
| `GET /letters/:id` | readable by sender, or recipient after delivery |
| `POST /letters` | `{ audience: <person id>\|"everyone", body_text?, ink_json?, stamps_json?, objects_json?, voice_media_id? + voice_seconds? }` |
| `POST /letters/:id/open` | addressed letters only — a broadcast never "opens" |
| `POST /letters/:id/reaction` | `{ reaction: "heart"\|"thumbs_up"\|"laugh"\|"party"\|"wow"\|null }`; readers only, one each, an addressed letter must be opened first, null takes it back |
| `POST /reactions/seen` | `{ through: <new_reactions from GET /outbox> }`; the writer has been shown those reactions |
| `POST /owl` | `{ portrait: 1–4, name: 1–40 chars }`, once per person |
| `PATCH /owl/:userId` [admin] | `{ portrait?, name? }` |
| `POST /owl/feed` · `POST /owl/preen` | — |
| `GET /owls` | — |
| `GET /note` · `POST /note` | shared kitchen wall finger-drawn Note Board (`owlery_note_sheets`) |

A letter needs words, a drawing, or a voice. A voice needs both its media id and
its length (≤60 s, ≤5 MB, and the media must be `kind: audio`). An owl carries one
letter at a time; while she is away the next send is refused.

---

## Groceries — `/api/m/grocery`

Scopes `grocery:read` / `grocery:write`. One list for the house. Every call carries
`Authorization: Bearer <token>`; a token never rides in a URL.

| Route | Body |
|-------|------|
| `GET /state` | — |
| `POST /items` | `{ name, qty_note? }` — an existing active name BUMPS that row |
| `POST /items/:id/done` | resolves it for everybody |
| `POST /print` | — sends the list to the receipt printer; one already waiting there is answered as it is; an empty list is 400 |
| `GET /dinner` | `{ today, days: [{ day, dish \| null, via: phone\|voice\|null }] (today and the next 7), recent }` |
| `PUT /dinner/:day` [admin] | `{ dish }` — one line, 1–60 letters, no emoji; today to 7 days ahead; needs `grocery:keeper` |
| `DELETE /dinner/:day` [admin] | clears that day's dinner |
| `POST /dinner/voice` | `{ dish, day? }` — Pat's door: `day` is `today`, `tomorrow`, a weekday's name or YYYY-MM-DD (default today); answers `{ day, dish, said }` |

Dinner is one line a day for the whole house. `POST /dinner/voice` is one of Pat's
voice doors and answers only Pat's own named house token (`BURROW_PAT_TOKEN_ID`,
bound to the guest `BURROW_PAT_USERNAME`, its scopes in `PAT_HOUSE_SCOPES` in
`server/lib/pat.ts`), from inside `BURROW_WALL_NETS`, never through a public proxy
(404); either setting unset closes it. A parent's own agent sets dinner with
`PUT /dinner/:day`. The audit row names the day and how it was set, never the dish.

---

## The Calendar — `/api/m/calendar`

Scopes `calendar:read` / `calendar:write`. Supports standalone local SQLite
events (`calendar_events`) when Google Calendar credentials are unset, and
mirrors Google calendars when they are connected: `family` is the house calendar,
`work` is the one set by `WORK_CALENDAR_*`, and any others chosen on the
Connections page have ids of `c` plus eight hex digits.

| Route | Body / query |
|-------|--------------|
| `GET /state` | feeds and the pill |
| `GET /today` | — |
| `GET /events` | `?from=YYYY-MM-DD&to=YYYY-MM-DD`, capped span |
| `POST /events` | standalone local event creation when Google Calendar env vars are unset |
| `GET /countdowns` · `POST /countdowns` [admin] · `DELETE /countdowns/:id` [admin] | durable household countdowns (`calendar_countdowns`) |
| `POST /countdowns/voice` | `{ name, day? }` — Pat's voice countdown door |
| `GET /keeper` [admin] | the feeds with their errors |
| `POST /feeds/:id/pause` [admin] | **clears that feed's events**, so a paused feed says it does not know |
| `POST /feeds/:id/resume` [admin] | re-syncs |
| `POST /feeds/:id/sync` [admin] | does NOT wake a paused feed |

### Pat's voice add — `POST /api/m/calendar/events/voice`

The one way an agent adds to the family calendar: "Hey Pat, add the dentist on
Saturday at nine". Like `POST /dinner/voice` it is one of Pat's voice doors and
answers only Pat's own named house token (`BURROW_PAT_TOKEN_ID`, bound to the
guest `BURROW_PAT_USERNAME`, its scopes exactly `PAT_HOUSE_SCOPES` in
`server/lib/pat.ts`), from inside `BURROW_WALL_NETS`, never through the public
door (404); either setting unset closes it. The add is the wall's own: the
wall's Google account writes it (the family key stays read-only), only while a
parent has switched adding on, inside the wall's shared limit of 10 adds an
hour, and the wall shows it with Undo for 10 seconds.

| Field | |
|-------|---|
| `key` | **required.** 16 to 64 letters, digits, `-` or `_`. **Unique per spoken request, and the same on every retry of that request.** Never a conversation id or a fixed string: a key used again for another event adds nothing and answers 409. |
| `title` | one line, 1 to 120 letters |
| `day` | `YYYY-MM-DD`, today to 60 days ahead |
| `start`, `end` | `HH:MM`, 24-hour. A start with no end lasts an hour (to 23:59 at the latest). No time at all is an all-day event; a time sent as `null` or `""` counts as no time. |
| `all_day`, `days` | optional: `true` with `days` 1 to 14 for an all-day event over several days; either sent as `null` counts as not sent |

The answer is `{ state, id, words, say, event? }`. `say` is what Pat says back;
it is never stored. `event` is there only when `state` is `saved`.

| Status | `state` | What happened |
|--------|---------|---------------|
| 200 | `saved` | on the family calendar; `say` starts "Added", and ends "you can tap Undo there" only while the wall offers Undo for that event (not on a retry after its window, nor for an add Google answered too late to have one). A retry of the same key and body answers this again with no second event; a retry whose first answer can no longer be compared says "That one is already on the calendar." |
| 200 | `not_saved` | Google said a definite no; nothing was added; `say` starts "I couldn't add that". |
| 200 | `removed` | this key's event was added and then removed (Undo, or a parent) |
| 202 | `not_sure` | the answer from Google was lost; the wall checks with Google for that id. Retry with the same key, or leave it. |
| 409 | `not_saved` | adding is switched off, the family feed is down, the wall's account is not ready, or the key was already used for another event |
| 429 | `not_saved` | the hour's 10 adds are used; `reopens_at` says when |
| 400, 403, 404 | — | the body is wrong (400), the token, the address or the settings are wrong (403), or it came through the public door (404). These carry an `error`, **not** `say`: Home Assistant says its own words. |

An add can take up to 24 seconds when Google is slow (four calls of 6 s), and
the Burrow allows this route 35 s. **The caller's timeout must be above 35 s**,
and a call that timed out is retried with the same key.

Undo and the wall's "it is shown" call for a voice add
(`POST /api/panel/m/calendar/wall/events/:id/undo` and `…/shown`) take no PIN:
any device inside `BURROW_WALL_NETS` can undo a voice add inside its window or
close the window early, because that is the house network already trusted for
the wall's writes. They are the wall's own routes, not an agent's.

---

## Music — `/api/m/music`

Scopes `music:read` / `music:write`. Connects to Music Assistant / Home Assistant
media players when configured, or uses the in-memory demo provider in zero-key
mode.

| Route | Body / query |
|-------|--------------|
| `GET /state` | rooms, active playback, saved hearts (`music_hearts`), and per-person default home speaker (`music_home_speakers`) |
| `GET /library` | `?offset=`; playlists from the catalogue |
| `GET /search` | `?q=&offset=`; search tracks and playlists |
| `POST /heart` | toggle a favorite playlist or track in `music_hearts` |
| `PUT /home-speaker` | set the caller's default speaker in `music_home_speakers` |
| `POST /play` | start playback on a room or group |
| `POST /control` | play, pause, next, previous, volume, shuffle, repeat |

---

## Pensieve — `/api/m/pensieve`

Scopes `pensieve:read` / `pensieve:write`. Serves On-This-Day family photo
memories, face rings (`pensieve_faces`), and The Daily Burrow front page.

| Route | Body / query |
|-------|--------------|
| `GET /today` | On-This-Day photo memories grouped by year |
| `GET /library` | year counts across the photo archive |
| `GET /faces` [admin] | family members and their mapped face ids (`pensieve_faces`) |
| `PUT /faces/:userId` [admin] | update a family member's mapped face id and nicknames |
| `POST /sync` [admin] | trigger an immediate Immich On-This-Day sync |

---

## Tasks — `/api/m/tasks`

Tasks is family-only and uses `tasks:read` / `tasks:write`; parent controls also
require a live Keeper and the bound agent's explicit `tasks:keeper` scope. A
child's own token reads and marks only their list.

| Route | Purpose |
|---|---|
| `GET /today` | Bound person's list; parent may name `?user=` |
| `GET /keeper?user=`, `GET /record?user=` | Parent's week ahead and two-week record |
| `POST /tasks`, `PATCH /tasks/:id` | Parent adds or edits a task |
| `POST /tasks/:id/assign`, `POST /tasks/:id/archive` | Parent assignment and retirement |
| `POST /marks`, `POST /steps` | Person's own task/step check or undo (`tasks_events`); a Keeper may tick for someone |
| `POST /send-backs`, `POST /pardons`, `DELETE /pardons` | Parent correction and forgiveness |
| `POST /people/:id/pin`, `PATCH /people/:id` | Parent PIN and read-aloud setting |
| `POST /zone-mode/start` | Starts whole-house Zone Mode chore timers (uses a parent-bound `tasks:keeper` token with `{"via": "voice"}` when triggered by voice, alongside Pat's 3 voice webhook doors) |

The kitchen wall board is read-only until a short server-side PIN session is
opened through `X-Burrow-Wall-Session`, held only in page memory. Burrow Koin
(`tasks_koin`) is an append-only ledger settled inside `mark()` transactions.

---

## The Map — `/api/m/map`

Scopes `map:read` / `map:write`. Driven by Home Assistant in live mode or the
two-floor in-memory sample house in zero-key demo mode.

| Route | Body |
|-------|------|
| `GET /state` | two-floor house geometry, entities (`map_entities`), spells (`map_spells`), and weather |
| `GET /controls` | device capabilities, current state, spells, environment, music topology and control holders |
| `POST /controls/claim` | `{ device_ids, client_id, kind: switch\|remote\|music\|book, anchor_id?, control_token? }`; acquire a control lease |
| `POST /controls/renew` | `{ client_id, control_token }`; renew the caller's lease |
| `POST /controls/release` | `{ client_id, control_token }`; release the caller's lease |
| `POST /power` | `{ entity_id, state: on\|off, client_id?, control_token? }`; light or switch |
| `POST /light` | `{ entity_id, state?, brightness?, rgb_color?, color_temp_kelvin?, client_id?, control_token? }` |
| `POST /media/settings` | `{ entity_id, client_id?, control_token?, power?: on\|off, volume_level?: 0..1, is_volume_muted?: boolean }` |
| `GET /artwork/:entityId` | artwork bytes for a visible media device |
| `GET /music/library` | `?offset=`; paged playlists with selection tokens |
| `GET /music/search` | `?q=&offset=`; tracks and playlists with selection tokens; query 1–120 characters |
| `POST /music/play` | `{ entity_id, topology, selection, target: room\|all, include_tv?, client_id?, control_token? }` |
| `POST /music/control` | `{ entity_id, topology, action: play\|pause, include_tv?, client_id?, control_token? }` |
| `POST /toggle` | `{ entity_id }` — lights and switches only |
| `POST /media` | `{ entity_id, action: play\|pause }` — the media PLAYER, not a file upload |
| `POST /device` | a lock, garage door, fan or thermostat: `{ entity_id, action, client_id?, control_token? }` with `lock`; `close` or `stop`; `on`, `off` or `speed` + `percentage: 1..100`; `mode` + `mode`, or `temperature` + `temperature` (or `low` and `high`). `unlock`, `open`, and `stop` on a door that is `closed`, also need `confirmed: true` and a grown-up's own sign-in: a token is always refused |
| `POST /remote` | `{ entity_id, command: up\|down\|left\|right\|select\|menu\|home\|play_pause }` |
| `GET /snapshot/:entityId` | raw image bytes from a camera |
| `GET /stream/:entityId` | a live video feed |
| `GET /mapping` [admin] | every entity, hidden included, plus castable spell candidates |
| `POST /mapping` [admin] | `{ entity_id, room?, floor?, x?, y?, room_x?, room_y?, hidden?, display_name?, hero?: 0\|1, drive_by?: adults\|all }` |
| `POST /mapping/refresh` [admin] | — |
| `POST /spells` [admin] | `{ entity_id, display_name?, glyph?, cast_by?: adults\|all, zone? }` |
| `POST /spells/cast` | exactly `{ entity_id, verb }` |
| `PATCH /spells/:id` [admin] | `{ display_name?, glyph?, cast_by?, sort?, zone? }` |
| `DELETE /spells/:id` [admin] | — |

**The cast verb is the entity's own domain verb** and nothing else:
`scene.turn_on`, `script.turn_on`, `automation.trigger`. An adults-only spell or
remote refuses a caller who is not a grown-up. A floor that disagrees with its
room is a 400 naming the room's real floor.

---

## Login and wall panel — `/api`

Login and logout operate on a person's cookie. The wall panel is unauthenticated
and LAN only; requests carrying untrusted reverse-proxy headers (`cf-connecting-ip`,
`x-forwarded-for`, `x-real-ip`, `forwarded`, `true-client-ip`) return 404 unless
`BURROW_TRUST_PROXY=1`.

| Route | Body / behavior |
|-------|-----------------|
| `POST /api/session` | sign in with `{ username, secret }`; creates a person's cookie |
| `DELETE /api/session` | end that cookie session |
| `GET /api/panel` | ambient house panel payload (`tz`, `branding`, and all 8 module blocks) |
| `ANY /api/panel/m/grocery/…` | grocery panel API prefix; LAN only |
| `GET /api/panel/m/calendar/month?month=YYYY-MM` | the kitchen wall's whole month; LAN only, writes nothing |
| `GET /api/panel/m/calendar/week?from=YYYY-MM-DD` | the kitchen wall's Week page: seven days from `from`; LAN only, writes nothing |
| `GET /api/panel/m/pensieve/asset/:id/preview` | a photo of today's wall slide set; LAN only. For networks named in `BURROW_WALL_NETS` it also answers any photo of today's stored set |
| `GET /api/panel/m/pensieve/memories` | the kitchen wall's memories viewer: today's stored photos by year; answers only networks named in `BURROW_WALL_NETS`, 404 anywhere else |
| `ANY /api/panel/m/tasks/…` | Tasks board and PIN-session API prefix; LAN only |
| `ANY /api/panel/m/map/…` | Map and Timer panel API prefix; LAN only. Outside `BURROW_WALL_NETS`, `state` (and the map block of `GET /api/panel`) answers `closed: true` with no rooms, devices or spells, and `plan` and `snapshot` answer 404 |
| `ANY /api/panel/m/owlery/…` | Wall Note Board read/write API prefix; writes gated by `BURROW_WALL_NETS` |
| `ANY /api/panel/m/music/…` | Wall Music player state and controls; LAN only |

---

## What an agent cannot reach, at all

Core administration — people, passwords, lockouts, sessions, impersonation, the
token mint itself, and the audit log — is behind `isAdmin`, which no token can
satisfy. A `<module>:keeper` scope opens exactly the ONE module it names and
nothing else. Agents log and read; grown-ups steer.

These need a signed-in Keeper's cookie, not a bearer token:

| Route | Body / behavior |
|-------|-----------------|
| `GET /api/audit` | core audit log |
| `GET /api/admin/stats/overview` | family activity overview |
| `GET /api/admin/stats/log` | paged activity log; `?page=&limit=` |
| `GET /api/admin/people` | Keeper's people list |
| `POST /api/admin/people` | create a person with profile and `secret` |
| `PATCH /api/admin/people/:id` | update a person's profile |
| `POST /api/admin/people/:id/secret` | `{ secret }`; replace the person's password |
| `POST /api/admin/people/:id/unlock` | clear sign-in lockout |
| `PUT /api/admin/people/:id/grants` | `{ grants }`; change guest module access |
| `POST /api/admin/people/:id/disable` | disable a person |
| `POST /api/admin/people/:id/enable` | enable a person |
| `GET /api/admin/illuminator` | image usage and daily cap |
| `PATCH /api/admin/illuminator` | `{ image_daily_cap }`; set the image cap |
| `GET /api/admin/sessions` | active sessions |
| `DELETE /api/admin/sessions/:id` | end a session |
| `POST /api/admin/impersonate/:userId` | act as that person through the Keeper's cookie |
| `DELETE /api/admin/impersonate` | leave impersonation |
| `GET /api/admin/audit` | audit log; `?limit=&action=&actor=` |
| `GET /api/admin/tokens` | token metadata, with no raw tokens |
| `POST /api/admin/tokens` | `{ name, scopes, user_id? }`; show the minted raw token once |
| `POST /api/admin/tokens/:id/revoke` | revoke a token |
| `GET /api/admin/scopes` | mintable scopes and their labels |
