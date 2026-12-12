# Daily printout: Keeper's Desk settings, wall Print button, task headings on the slip

Status: approved · 2026-12-09, re-mocked and approved again 2026-12-12

## Why

The receipt printer already works end to end on the server (`server/printer/`,
migration 014) and on the Pi (`examples/pi-kiosk/print-agent.sh`), but nothing
in the app reaches it. A grown-up can only turn on the daily slip or set its
time with `curl` against `/api/admin/printer`. The wall endpoint
`/api/panel/print/request` exists, but no wall control calls it. This change
puts both in the app, so a family can run the printer without a terminal.

## Goals

1. **Keeper's Desk → "Daily printout" tab:** for each person, turn the daily
   slip on or off and set its time. Choose what prints (weather, calendar,
   tasks) and optionally name a Home Assistant `input_datetime` helper. Print a
   test and preview today's slip.
2. **Kitchen wall → Print button:** anyone at the wall can print someone's day
   with two taps.
3. **Slip fix:** tasks print under **Morning / Afternoon / Evening / Anytime**
   headings, so a task done twice a day no longer reads as a duplicate.

## Non-goals

- No change to the queue, the schedule, the claim/print protocol, the Pi
  scripts or migration 014. No new tables.
- No printer-online detection. The server can't know whether the printer is on,
  and the wording says so.
- No change to who may print. Every route keeps its existing checks: a Keeper
  for `/api/admin/printer*`; `BURROW_WALL_NETS` for `/api/panel/print/*`.

## Anti-goals

- The wall must never scroll or overflow 1920×1080, and no existing header
  element may be pushed out of its room.
- The wall must not print two slips for one tap or a double tap. The server
  already returns the waiting `button` job for that person instead of queuing a
  second one; the wall relies on that.

## Approaches considered (wall button)

| | Where | Trade-off |
|---|---|---|
| **A, chosen** | 80×80 round button in the header, right after the Timer control | Nothing else on the board moves. Icon only. Competes for header room with the timer pills. |
| B | Fifth dock door, "PRINT · my day on paper" | Labelled and easy to find, but every door narrows and tightens its lettering. |
| C | Inside each person's own view | That view is behind their PIN. Too many steps for "print my day". |

Chosen by the human on 2026-12-09: **A**, the picker lists **everyone except
guests**, and the task-headings fix is **included**. The approved mockup is
`var/mockup-printer.html` (not committed: `var/` is gitignored). It was lost
with its workspace and redrawn into the running app on 2026-12-12, then
approved again with two colour corrections, now part of this design:

- The section head's status pill sits on the ground, so it takes the ground
  inks (`--on-bg-2`, and `--on-accent` while slips are waiting), never the
  card inks `.ad-state` uses inside a card.
- The "Home Assistant didn't answer" line is `--gold-ink`, the desk's notice
  ink, not the action colour (which some looks paint green).

## Design

### 1. Slip: task headings (server)

- `SheetData.tasks[]` gains an optional `part: 'morning' | 'afternoon' |
  'evening' | 'anytime'`. `gatherSheet` fills it from `listFor`'s `part`. A
  missing value counts as `anytime`.
- `taskLines` sorts tasks by part (morning, afternoon, evening, anytime) and
  otherwise keeps `listFor`'s order. It prints a heading line (` Morning`) at
  each change of part, **only when the list spans two or more parts**. A list
  with a single part prints exactly as it does today, so the existing
  "reads as designed" test passes unchanged.
- Every line stays within `RECEIPT_COLUMNS`.

### 2. Admin API: one additive field set (server)

`GET /api/admin/printer` keeps every current field, and adds:

- `zone`: the house time zone (`tz()`), shown on the tab as "house time (…)".
- For each person, `effective: { time: 'HH:MM', from: 'home-assistant' |
  'fallback' } | null`. It comes from the existing `printTimes(db,
  homeAssistantHelper)` and is null when that person is off.

These fields are purely additive, so existing callers are unaffected. The tab
shows "from Home Assistant" when `from === 'home-assistant'`. When
`ha_entity` is set but `from === 'fallback'`, it shows "⚠ Home Assistant didn't
answer · printing at HH:MM instead".

No other server route changes. The tab uses the existing `PATCH
/api/admin/printer/people/:id`, `POST /api/admin/printer/test/:id` and `GET
/api/admin/printer/preview/:id`.

### 3. Keeper's Desk tab (client)

- `Admin.tsx`: a new area `{ id: 'printer', label: 'Daily printout', note:
  'slips each morning' }`, placed after House, so `/admin#printer` opens it.
- Layout as in the mockup: a heading, a status pill ("Nothing waiting" / "N
  waiting for the printer"), an intro, then one row per person with a glyph,
  their name and summary, a time field (24-hour `HH:MM` sent; the browser's
  native time input), an on/off switch (`role="switch"`) and More. The time
  field is disabled while that person is off. When a helper is answering, it is
  replaced by a read-only "HH:MM from HA".
- **More** opens a panel: section toggles (at least one must stay on, enforced
  in the UI, and the server already refuses an empty list); the helper field
  (an empty value clears it); **Print a test now**; and the preview text from
  the preview route, in a monospace slip. Each change saves on its own (switch
  and toggles on tap, time and helper on change/blur). Server errors appear as
  the server's own message beside the row.
- On phones (≤600px) rows stack: name and More, then time and switch.
- `client/src/api.ts`: types `AdminPrinter`, `AdminPrinterPerson`, and calls
  `adminPrinter`, `adminPrinterPatch`, `adminPrinterTest`,
  `adminPrinterPreview`.

### 4. Wall Print button and picker (client)

- A new header place `print` (80×80) after the Timer control, added to
  `WALL_PLACE_IDS` / `WALL_PLACES` with its own `READY` switch, like the
  other lanes. While it is off, the header is exactly as it is today.
- **Room rule (my call):** the button shows while the header room is QUIET or
  ONE (no timers, or one running). In the FULL room (two or more timers, or the
  quiet notice), it steps out the same way the weather does, so the timer pills
  keep their measured room. It is also hidden when the wall has no people list.
- **Picker:** a sheet over the board in the Timer sheet's style. "Print whose
  day?", then one button per person from the panel's existing `people` list
  (pensieve block, already non-guest and not disabled), with `PersonMark`
  faces, a grid of 4 columns, and targets well above 64×64. One tap sends
  `POST /api/panel/print/request {user_id}`. Tapping the scrim or Cancel
  closes it.
- **Answers, in the same sheet:**
  - New job: "‹Name›'s day is on its way". The body says it waits if the
    printer is off. It closes by itself after 4 s; Done closes it sooner.
  - Already waiting (response `requested_at` older than the tap): "‹Name›'s
    slip is already waiting".
  - Network failure or any refusal: "That didn't reach the house", with the
    server's message where there is one. Stays until Close.
- Body text ≥20px and targets ≥64px. No `transition` on backgrounds, tokens
  only, and the SVG is presentational inside the `<button>`.

## Tests

- `test/printer.test.ts`: headings appear only when tasks span parts, in part
  order, with every line ≤32 columns; the existing sheet test is unchanged; the
  admin overview carries `zone` and `effective` (helper answering, helper
  silent → fallback, person off → null).
- Client tests (beside the existing `test/wall-*.test.tsx`): the place's
  geometry and its READY switch; it steps out in the FULL room; the picker
  lists non-guests only and posts the chosen id once; the three answers; the
  admin tab's patch payloads (time, switch, sections never empty, helper
  cleared with "").
- Gates: `bun run verify-custom`, `bunx tsc --noEmit`, `bun run build`, `bun
  test`, and the export/restore-drill line from AGENTS.md (no new tables, so
  parity must hold as is).
- A Playwright check at 1920×1080 in each header room (quiet, one timer, full):
  `scrollWidth`/`scrollHeight` stay 1920/1080 and no header element overlaps
  another.

## Deploy

No migration and no `.env` change. On Unraid: `git pull && docker compose
build && docker compose up -d`. The Pi needs nothing.

## Left to the builder

The exact icon path, the CSS class names (`wall-pr-*`, `pr-*` as in the
mockup), and how each saving row shows its brief "saved" state.
