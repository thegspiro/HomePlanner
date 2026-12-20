# The Keeper's Desk — Connections tab

Status: approved 2026-12-20. Approved mockup: `var/mockup-draft.html` (revised 2026-12-14).

## What it is

A read-only tab in the Keeper's Desk (`/admin#connections`, admins only). It shows, for each outside connection
and the two in-app systems the household leans on, whether it is live, in demo mode, not set up, or has a problem.
It also links to the settings screens that already exist. It never shows a key, token or secret: only whether each
`.env` variable is set.

Cards, in order: Google Calendar, Immich photos, Home Assistant, Music Assistant, Receipt printer,
Tasks & Burrow Koin.

## What each card knows

Every fact is something The Burrow already keeps, or can ask for when the tab is read. Nothing new is stored.

| Card | States | Facts |
|---|---|---|
| Google Calendar | demo (`isCalendarDemo`), off (no feed configured, demo mode off), problem (a configured feed is disconnected, stale or not yet connected; or every feed is paused), live. Only feeds set in `.env` are shown | Each configured feed: its Google account and how long since it last synced (or Disconnected / Paused / Not connected yet). Wall adds: Saved in The Burrow (no Google account), On · account, Off, or Not set up. |
| Immich photos | demo (`isPensieveDemo`), off, problem, live | Address. When configured, a live probe (`timelineBuckets`, 5 s timeout) decides live or problem: unreachable, key refused (401/403), or another answer. |
| Home Assistant | demo (`isMapDemo`), off, problem (only one of URL/token set; the client could not start; offline; not fresh), live | Address. Connection: Live updates or Checking every 15 s, with when it was last heard. |
| Music Assistant | demo (`isMusicDemo`), off (no Home Assistant), problem (Home Assistant not answering, since the Music screen plays through it; or its Music Assistant integration not answering a one-playlist library read, 5 s limit), live | Address of the item resolver. Map playback: Ready, or the Map's own setup message (its settings are listed until it is ready). |
| Receipt printer | off (nothing printed in 2 days and nothing queued), waiting (a slip unclaimed for more than `CLAIM_TIMEOUT_MS`), live | Daily slips (each person on, their time, "from HA" when the helper answered; helpers are asked only while Home Assistant is live, and for at most 2 s in all). Waiting (count, the oldest person's day and how long ago). Last printed (when and whose). |
| Tasks & Burrow Koin | always in the app | Task count, who earns Koin, waiting asks. |

**Address** means the scheme, host and port of the configured URL (`new URL(raw)`: `protocol//host`), never a
path, query or user info, so no secret placed in a URL can show. A value that is not an http(s) URL reads
"Not a valid address". Google Calendar has no address; it shows the account each feed reads. The printer has no
address: the server does not know the printer's or the Pi's.

**Variables:** each card in demo, off or problem lists its `.env` variable names with set / not set. The older `BURROW_HA_*` names count as set for Home Assistant.

## Behaviour

- The tab reads the first time it is shown, not on every visit to `/admin` (the desk keeps every tab mounted). A read takes at most about 10 s: Immich (5 s) runs beside Home Assistant (5 s), and the Music Assistant library (5 s) and the printer helpers (2 s in all) start as soon as Home Assistant answers. The route is allowed 25 s before the server drops it (`requestTimeoutSeconds`).
- `GET /api/admin/connections` returns `{ checked_at, me, connections }`. It is a read, so it writes no audit row
  and changes no table. The Immich probe's answer is kept in memory for 60 s. `?fresh=1` (the Check again button)
  asks again. `me` is the signed-in person (`{ user_id, name }`), or null for an agent key.
- **Print my day** calls the existing `POST /api/admin/printer/test/:id` with `me.user_id`. It is shown only when
  `me` is set. After it, the card says "Your day is in the queue. It prints as soon as the print agent collects it."
  and the tab reads again.
- The summary line counts live, demo, need attention (problem + waiting) and not set up, and gives the clock time
  the tab was checked ("Checked at 3:07 PM"), which stays true while the page sits open.
- Links to other Keeper's Desk tabs switch the tab in place. Links to other screens are ordinary links. Setup
  guides link to the repository's docs on GitHub, because the app does not serve `docs/`.

## Out of scope

Storing a history of connection health; probing the printer; editing any setting from this tab.

## Deployment

No migration and no `.env` change. Rebuild and restart the container.
