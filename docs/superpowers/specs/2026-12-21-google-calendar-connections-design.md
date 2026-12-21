# Google Calendar: one house account, set up from the Connections page

Status: for approval · 2026-12-21

## Intent

The house has a Google account of its own. That account owns a "house"
calendar, and the grown-ups share their own calendar(s) with it. The Burrow
should sign in once, as the house account, and show every calendar a parent
picks from there.

Today that layout does not fit. The Burrow knows exactly two feeds, "family"
and one person's "work", each with its own token and calendar ID in `.env`,
minted by a command-line tool on another computer. A calendar two people share
would be labeled as one person's work and drive the "is busy" line. And the
wall refuses to add to a calendar its account owns, which is precisely what a
house-owned calendar is.

## Goals

1. **One sign-in, on a page.** A parent connects the house Google account from
   the Connections tab of the Keeper's Desk. No tool to run, no token to copy
   into `.env`, no restart.
2. **Pick calendars by name.** The page lists what the house account can see.
   A parent ticks the ones to show, names each, and says whose it is.
3. **One is the house calendar.** It is the only one the wall ever writes to,
   and the house account may own it.
4. **Every upgrade is quiet.** A house using `BURROW_CAL_*` today keeps working,
   unchanged, with no action.

## Non-goals

- Writing to any calendar but the house one.
- More than one Google account on the page. Sharing with the house account
  replaces that.
- A "busy until" line for the page's calendars. That stays with the `.env` work
  feed.
- Merging an event that appears on two calendars. If someone shares a calendar
  *and* invites the house account to an event on it, it shows twice, as today.
  The guide says to do one or the other.
- Moving `.env` feeds onto the page automatically.

## Anti-goals

- A token, the client secret or a sign-in code readable back from a page, an
  API answer, the audit log, a server log, an error or an export.
- The reading key gaining write access, or the writing key reaching any
  calendar other than the house one.
- Someone else's sign-in being attached to the house by a forged link.

## Constraints

- House rules in `AGENTS.md`: audit every mutation, `ctx.body`, export or
  explain every table, tokens-only CSS, mockup first, the verification gates.
- Google sends a sign-in back only to an HTTPS address on a public domain, or to
  the browser's own computer
  ([rules](https://developers.google.com/identity/protocols/oauth2/web-server)).
  A home address like `http://192.168.1.20:7780` is refused.
- Google's TV-style "enter this code" sign-in
  [does not allow calendar access](https://developers.google.com/identity/protocols/oauth2/limited-input-device).
- Works the same on Unraid, Docker, a Linux host and AWS.

## Approaches considered

1. **Set up on the Connections page.** *(Chosen.)* Reuses the sealed key store
   and card layout the Immich servers introduced. Most work, and the only one
   that removes token copying.
2. **A clearer `.env`.** One house token and a list of calendars. Less to build;
   still a command-line tool, opaque IDs and a restart per change.
3. **Instructions only.** No code. The second calendar stays labeled as work,
   and the wall cannot add to a house-owned calendar.

For the sign-in itself, given the constraints: the parent opens Google's page,
approves, and lands on a `http://127.0.0.1` address that does not load. They
copy that address from the browser and paste it into the card. An HTTPS
callback would be smoother but needs a public domain, which most homes lack.

## The design

### 1. What stays in `.env`

`HOUSE_CALENDAR_CLIENT_ID`, `HOUSE_CALENDAR_CLIENT_SECRET` (the "Desktop app"
client from the setup guide) and `BURROW_SECRET_KEY`, which keeps its name because
it also protects the Immich keys. Without all three the card says which is
missing and offers no sign-in.

The people's own calendars need no `.env` lines. They are shared with the house
account and named on the page.

**Clearer names.** (Asked for.) The settings are named for the calendar they
belong to. Each old name keeps working, so no house has to edit anything:

| New name | Old name, still read |
|---|---|
| `HOUSE_CALENDAR_CLIENT_ID` | `BURROW_CAL_CLIENT_ID` |
| `HOUSE_CALENDAR_CLIENT_SECRET` | `BURROW_CAL_CLIENT_SECRET` |
| `HOUSE_CALENDAR_ID` | `BURROW_CAL_FAMILY_CALENDAR_ID` |
| `HOUSE_CALENDAR_READ_TOKEN` | `BURROW_CAL_FAMILY_REFRESH_TOKEN` |
| `HOUSE_CALENDAR_WRITE_TOKEN` | `BURROW_CAL_WALL_REFRESH_TOKEN` |
| `HOUSE_CALENDAR_WRITE_ACCOUNT` | `BURROW_CAL_WALL_ACCOUNT` |
| `WORK_CALENDAR_ID` | `BURROW_CAL_WORK_CALENDAR_ID` |
| `WORK_CALENDAR_READ_TOKEN` | `BURROW_CAL_WORK_REFRESH_TOKEN` |
| `WORK_CALENDAR_PERSON` | `BURROW_CAL_WORK_PERSON` |
| `WORK_CALENDAR_LABEL` | `BURROW_CAL_WORK_LABEL` |

- Only the first two are needed with the page. The rest are for the `.env`-only
  route.
- One function reads both names. A non-empty new name wins. The client ID and
  secret are taken as a pair from one naming, never one half from each.
- Messages and the card show the new name, or the old one when that is what the
  house has set.
- The rarely used per-feed client pairs and `BURROW_CAL_POLL_MS` keep their
  names.

Setting only the client pair must not switch off the demo calendar or the
calendar The Burrow keeps itself. Today it does, because any calendar
value counts as "connected to Google". That test becomes "a feed is set up".

### 2. Signing in

- **Connect** starts a sign-in: the server makes a one-time state and PKCE
  verifier, holds them in memory for 10 minutes against that parent, and returns
  Google's link. It asks for `calendar.readonly` only.
- The parent pastes the address back. The server checks the state, exchanges
  the code, checks the grant is exactly read-only with the existing
  `assertReadOnlyScope`, and seals the refresh token as `calendar:read`.
- The pasted address travels in a request body, is never logged, and each
  state works once.
- **Sign in again** repeats this. If a different account answers, the page says
  so and asks before replacing, since the calendar choices belong to the old one.

### 3. Choosing calendars

- The page lists the account's calendars from Google, including shared ones.
  Those shared as free/busy only are shown but cannot be ticked, with the
  reason.
- Each ticked calendar has a **name** (1 to 40 characters, Google's name to
  start), **whose** it is (the whole house, or one or more people), and a color.
- Exactly one is the **house calendar**. Up to three others.
- New table `calendar_sources`: `id` (`family` for the house calendar, else
  `c1`, `c2`, … never reused), `google_id`, `name`, `color`, `position`,
  `set_by`, `set_at`; and `calendar_source_people` (`source_id`, `user_id`).
- Unticking a calendar deletes its copied events. Google is not touched.
- Changing which calendar is the house one drops the wall's memory of events it
  added to the old one. They stay in Google and can no longer be changed from
  the wall. The page says so before saving.

### 4. Feeds become a list

- The house calendar is feed `family`, so event ids, wall events and countdowns
  keep working as they are.
- `calendar_feeds` drops its two-id check. This rebuilds the table by migration
  and copies its rows and `calendar_events`. Both hold only copies of Google
  data, plus the wall's own locally kept events, which must survive.
- `CalendarFeedId` widens from `'family' | 'work'` to a string, and a feed gains
  `kind` (`house`, `people`, `work`), `color` and `people`. Existing fields and
  values stay.
- Every surface that asks "is this work?" uses `kind`. Events from a people
  calendar carry its name and color, and its people's faces on the wall.
- Names go through the existing guest and per-person name rules. Account
  addresses and Google calendar ids stay off every family and wall surface.
- Each calendar syncs, backs off and fails alone, as feeds do now.

### 5. The wall adding events

- Off until a parent presses **Let the wall add events**, a second sign-in as
  the house account asking for `calendar.events` only, sealed as
  `calendar:write`. Two keys keep today's rule that the key which reads
  everything can never write.
- The writer keeps its fixed destination and allowed-request list. One rule
  changes: for a page sign-in, the account may be the calendar's **owner**, and
  the house calendar may be that account's own main calendar. The refusal
  existed so the wall's key could not manage sharing. `calendar.events` does not
  permit that in any role
  ([Google's list](https://developers.google.com/workspace/calendar/api/v3/reference/acl/insert)).
- The `.env` wall account keeps the old rule.
- The existing parents' switch and hourly cap stay in charge.

### 6. Living beside `.env`

- If the `.env` family or wall settings are present, `.env` wins for the family
  feed and the page offers no sign-in. It names the lines to remove first.
- The `.env` work feed runs beside the page's calendars, unchanged.

### 7. Disconnecting

**Disconnect** asks first, then deletes both sealed keys, the choices and the
copied events. Google's own grant remains until removed at
<https://myaccount.google.com/connections>, which the page links. We do not
revoke it ourselves, because Google's revocation
[covers every client in the project](https://developers.google.com/identity/protocols/oauth2/native-app)
and could end an `.env` work feed.

### 8. Export and restore

`calendar_sources` and `calendar_source_people` join `NOT_IN_THE_EXPORT`: Google
ids are often email addresses, and a restore must sign in again anyway. Database
snapshots carry them, with the keys still sealed.

### 9. Routes and audit

Under `/api/admin/connections/calendar`, for a signed-in parent only (agent keys
may read the tab, not change it): start and finish a sign-in, list calendars,
save choices, disconnect. Audit rows record ids, counts and which key. They
never hold a token, a code, an address or a calendar's Google id.

### 10. Documentation

`.env.example` puts the three settings above first, under their new names, and
moves the rest under "Advanced: without the page". The README, agent guide and
the sign-in and wall-key tools use the new names and accept the old ones. `docs/CALENDAR-SETUP.md` leads with the
house account: make it, share calendars with it as "See event details", accept
the share from its email, create the Google client, connect on the page.

## First step: prove two things with a real account

1. Google accepts the pasted `127.0.0.1` sign-in from a phone or another
   computer.
2. Two sign-ins by one account through one client keep separate permissions. If
   the write sign-in widens the read key, the read check refuses it. The fallback
   is a second Google client for the wall (`BURROW_CAL_WALL_CLIENT_ID`, which
   exists today).

Neither can be tested without a Google account, so this needs a parent's help.

## Order of work

1. The clearer setting names, then feeds as a list, with no other visible change.
2. Sign-in, choices and the Connections card.
3. Names, colors and faces across the calendar and wall.
4. The wall's write key and the owner rule.
5. The guide and `.env.example`.

Each is its own pull request with its own rollback notes.

## Testing

- Sign-in: wrong, reused and expired state; refused consent; too-wide grant; a
  different account; sweep every answer, audit row and log for the token and code.
- Migration from a house with both `.env` feeds, wall events and countdowns, and
  from one whose calendar is kept only in The Burrow.
- Setting names: old only, new only, both set, a client pair split across the two,
  and a blank new name beside a filled old one.
- Several calendars: one failing leaves the rest; unticking removes only its own.
- Writer: owner accepted for a page sign-in, refused for `.env`; no other
  calendar reachable.
- Export, restore drill, roundtrip, wall geometry, and all gates in `AGENTS.md`.

## Left to the builder

Exact color tokens per theme (each must read on both a card and the ground),
route names, and how calendars are shared between the sync's requests.
