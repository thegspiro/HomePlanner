# Daily printout UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the existing receipt printer in the app: task headings on the slip, a Keeper's Desk "Daily printout" tab, and a Print button on the kitchen wall.

**Architecture:** The server half (`server/printer/`, migration 014) is unchanged apart from a pure change to how tasks print and two additive read-only fields on `GET /api/admin/printer`. The Keeper's tab is a new client file beside `KeeperMap.tsx`, mounted as one more area in `Admin.tsx`. The wall button is a new header place `print` with its own lane folder and `READY` switch, following `timer-start/`.

**Tech Stack:** Bun + TypeScript, `bun:sqlite`, React 19, `bun test` with `react-dom/server` rendering, Playwright for the wall fit check.

**Spec:** `docs/superpowers/specs/2026-12-09-daily-printout-ui-design.md`

## Global Constraints

- No migration, no new table, no `.env` change; queue, schedule, claim protocol and Pi scripts unchanged.
- Every receipt line ≤ `RECEIPT_COLUMNS` (32).
- `GET /api/admin/printer` keeps every current field; adds `zone` and per-person `effective: { time, from: 'home-assistant' | 'fallback' } | null`.
- Admin routes keep the Keeper gate; `/api/panel/print/*` keeps the `BURROW_WALL_NETS` check.
- Wall: stage stays 1920×1080 with no scroll; touch targets ≥ 64 px; body text ≥ 20 px.
- Client CSS: tokens only, no raw hex, no `transition` on any background; SVGs are presentational inside HTML buttons.
- Ink scales: anything painted on the ground uses `--on-*`; on a card, `--ink*`. Head pill uses `--on-bg-2` / `--on-accent`; the HA warning uses `--gold-ink`.
- Event fields are read into `const`s before any `setState` updater.

## Review Focus

1. A double tap on a wall picker face sends one request: the control's in-flight ref blocks the second (test in Task 4).
2. Turning off the last section in More is impossible in the UI (test in Task 3: `toggleSection` never returns `[]`).
3. Clearing the helper field sends `ha_entity: ""`, and the server's patch maps that to null (test in Task 3 for the payload; the server already accepts `""`, confirmed by `printPersonPatch`).
4. A wall with no people list (`pensieve` block withheld) draws no Print button (test in Task 4).
5. A helper set but silent shows the fallback warning, not "from Home Assistant" (test in Task 2 for `effective`, Task 3 for the summary line).

---

### Task 1: Task headings on the slip

**Files:**
- Modify: `server/printer/sheet.ts`
- Test: `test/printer.test.ts`

**Interfaces:**
- Produces: `SheetData.tasks[]` is `{ name: string; done: boolean; part?: 'morning' | 'afternoon' | 'evening' | 'anytime' }`.

- [ ] **Step 1: Write the failing tests** in `describe('the receipt')`:
  - `'tasks across parts print under part headings, in part order'`: `SAMPLE` with tasks `[{name:'Read', done:false, part:'evening'}, {name:'Make the bed', done:true, part:'morning'}, {name:'Feed the dogs', done:false}]` → the TASKS block reads exactly `['TASKS',' Morning',' [x] Make the bed',' Evening',' [ ] Read',' Anytime',' [ ] Feed the dogs']` and every line ≤ 32.
  - `'tasks in a single part print with no heading'`: two tasks both `part:'morning'` → no line equals `' Morning'`.
  - The existing `'the sheet reads as designed'` test stays byte-identical (its tasks have no `part`).
- [ ] **Step 2:** `bun test test/printer.test.ts` → the two new tests FAIL.
- [ ] **Step 3:** In `taskLines`, stable-sort by `PART_ORDER = ['morning','afternoon','evening','anytime']` (missing → `anytime`); print `' Morning'` etc. at each change only when the distinct parts number ≥ 2. Task rows keep their current `' [ ] '` form. In `gatherSheet`, map `part: item.part`.
- [ ] **Step 4:** `bun test test/printer.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(printer): task headings on the slip when tasks span parts`.

### Task 2: Admin overview carries zone and each person's effective time

**Files:**
- Modify: `server/admin.ts`
- Test: `test/printer.test.ts`

**Interfaces:**
- Consumes: `printTimes(db, readHelper)` and `homeAssistantHelper` from `server/printer/schedule.ts`; `tz()` from `server/modules/calendar/time.ts`.
- Produces: `export async function printerOverview(db: DB, readHelper: HelperReader = homeAssistantHelper): Promise<{ zone: string; pending: number; people: { user_id; name; enabled; fallback_time; ha_entity; sections; effective: { time: string; from: 'home-assistant' | 'fallback' } | null }[] }>`.

- [ ] **Step 1: Write the failing test** `'the overview names the house zone and each person\'s time now'` calling `printerOverview` directly with a reader: Alex on + helper answering `'06:45:00'` → `effective {time:'06:45', from:'home-assistant'}`; Sam on + helper whose reader returns `undefined` → `{time: Sam's fallback, from:'fallback'}`; Nora off → `null`; `zone` equals `tz()`. The existing route test still passes.
- [ ] **Step 2:** Run → FAIL (not exported / fields missing).
- [ ] **Step 3:** Make `printerOverview` exported and async as above; the route `return printerOverview(db)` awaits it.
- [ ] **Step 4:** Run `bun test test/printer.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(printer): admin overview adds zone and effective time`.

### Task 3: Keeper's Desk "Daily printout" tab

**Files:**
- Modify: `client/src/api.ts` (types + 4 calls), `client/src/screens/Admin.tsx` (area + mount), `client/src/app.css` (`.pr-*` rules)
- Create: `client/src/screens/PrinterKeeper.tsx`
- Test: `test/printer-keeper.test.tsx`

**Interfaces:**
- Produces in `api.ts`: `type PrintSection = 'weather' | 'calendar' | 'tasks'`; `type AdminPrinterPerson` (fields of Task 2); `type AdminPrinter = { zone; pending; people: AdminPrinterPerson[] }`; `api.adminPrinter()`, `api.adminPrinterPatch(id, patch: Partial<{ enabled: boolean; fallback_time: string; ha_entity: string; sections: PrintSection[] }>)`, `api.adminPrinterTest(id)`, `api.adminPrinterPreview(id) → { text: string; sections: PrintSection[] }`.
- Produces in `PrinterKeeper.tsx`: `export function PrinterKeeperArea()`; pure helpers `toggleSection(current: readonly PrintSection[], s: PrintSection): PrintSection[]` (never returns empty: returns `current` unchanged when removing the last), `helperPatch(value: string): { ha_entity: string }` (trimmed; empty string clears), `personSummary(p: AdminPrinterPerson): { text: string; warn: boolean }`.

- [ ] **Step 1: Write the failing tests:**
  - `toggleSection(['tasks'],'tasks')` → `['tasks']`; `toggleSection(['weather','tasks'],'weather')` → `['tasks']`; adding keeps `PRINT_SECTIONS` order.
  - `helperPatch('  ')` → `{ ha_entity: '' }`; `helperPatch(' input_datetime.x ')` → `{ ha_entity: 'input_datetime.x' }`.
  - `personSummary`: off → `{text:'Off', warn:false}`; on with `effective.from==='home-assistant'` → sections joined `' · '`; on with `ha_entity` set and `from==='fallback'` → text starts `'⚠ Home Assistant didn’t answer · printing at 07:00 instead'`, `warn:true`.
  - Render `PrinterKeeperArea` is not mounted in tests (it fetches); instead render the exported row view `PrinterRowView` with a fixture and assert: `role="switch"` with `aria-checked`, time `<input type="time">` disabled when off, the HA read-only text when `from==='home-assistant'`.
  - `adminViewFromHash('#printer')` → `'printer'`.
- [ ] **Step 2:** `bun test test/printer-keeper.test.tsx` → FAIL.
- [ ] **Step 3:** Implement per spec §3 and the approved mockup: section head (label "Daily printout", h1 "A slip for each person, every morning", status pill "Nothing waiting" / "N waiting for the printer"), intro naming the house zone, one card of rows; More panel with section chips (`aria-pressed`), helper field (save on blur/change), **Print a test now**, preview `<pre>` loaded on open. Each change saves on its own and reloads the overview; errors show the server message beside the row. Add `{ id: 'printer', label: 'Daily printout', note: 'slips each morning' }` after House and mount `<PrinterKeeperArea />`. CSS: `.pr-*` rules from the mockup, ≤600 px stacking.
- [ ] **Step 4:** Run the test file, then `bunx tsc --noEmit` → PASS / no output.
- [ ] **Step 5:** Commit `feat(printer): Keeper's Desk daily printout tab`.

### Task 4: Wall Print button and picker

**Files:**
- Create: `client/src/wall/print/PrintControl.tsx` (`READY`, control, portal), `client/src/wall/print/PrintSheet.tsx` (pure views), `client/src/wall/print/flow.ts` (states), `client/src/wall/print/calls.ts`, `client/src/wall/print/wall-print.css`
- Modify: `client/src/wall/home/places.ts` (`'print'` id, READY, `WALL_PLACES.print = { lane: 'P', in: 'header', width: 80, height: 80 }`, `wallPlacesToday`: `print` only with a non-empty people list), `client/src/wall/home/WallHeader.tsx` (place after timer, only while `room.weather` — i.e. QUIET or ONE), `client/src/wall/wall-places.css` (80×80 box), `client/src/api.ts` (`api.panelPrintRequest(user_id)`)
- Test: `test/wall-print.test.tsx`

**Interfaces:**
- Produces: `type PrintSheetState = { open: false } | { open: true; step: 'pick' } | { open: true; step: 'sending'; person: string } | { open: true; step: 'sent' | 'waiting'; person: string } | { open: true; step: 'failed'; reason: string | null }`; `printAnswer(person, tappedAt: number, job: { requested_at: string }): 'sent' | 'waiting'` (waiting when `requested_at` is earlier than `tappedAt` − 1 s); `sendPrintRequest(userId) → { ok: true; job } | { ok: false; reason: string | null }`.

- [ ] **Step 1: Write the failing tests:**
  - `wallPlacesOn()` contains `'print'`; `WALL_PLACES.print` is 80×80.
  - `wallPlacesToday(['print'], …, people=[])` → `[]`; with one person → `['print']`.
  - Header markup (`renderToStaticMarkup(WallHeader …)`) has `data-place="print"` after `data-place="timer"` in the quiet room, and none in the FULL room (render inside a `HeaderRoom` provider stub via the exported `headerRoom` helper's FULL value).
  - `PrintSheetView` pick step lists exactly the people given, each a `<button>`; the answers' headings read `"Maya's day is on its way"`, `"Maya's slip is already waiting"`, `"That didn't reach the house"` (+ reason).
  - `printAnswer`: `requested_at` = tap time → `'sent'`; 5 minutes earlier → `'waiting'`.
  - Control: a second pick while the first request is in flight sends nothing (fake `send` counting calls).
  - `wall-print.css`: no hex colour, no `transition` with background, no font-size under 20px.
- [ ] **Step 2:** `bun test test/wall-print.test.tsx` → FAIL.
- [ ] **Step 3:** Implement per spec §4 and the mockup: 80×80 `wall-ts-button`-styled round button with a stroked printer SVG (`aria-label="Print someone's day"`); sheet over the stage (portal like `TimerStartControl`, `useWallHold`, closes after `WALL_IDLE_MS` idle); 4-column grid of `PersonMark shape="avatar"` faces sized up in CSS; sent closes after 4 s; failed stays until Close.
- [ ] **Step 4:** Run the test file and the wall suites that pin places: `bun test test/wall-touch-timer.test.tsx test/wall-weather.test.tsx test/wall-countdowns.test.tsx test/wall-dinner.test.tsx test/wall-note.test.tsx test/wall-faces-client.test.tsx test/wall-memories.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat(wall): Print button and picker in the header`.

### Task 5: Verification gates and fit check

- [ ] **Step 1:** Playwright at 1920×1080 on `/panel`, quiet room and one running timer: `scrollWidth/scrollHeight` 1920/1080, no two header children overlap, Print button box 80×80. Two timers: no `[data-place="print"]`.
- [ ] **Step 2:** `bun run verify-custom`, `bunx tsc --noEmit`, `bun run build`, `bun test`, `bun run seed && bun run export && bun run restore-drill && bun run roundtrip` → all pass.
- [ ] **Step 3:** Commit any fixes; push `ccr-bb23d09e-dor3wt`; open a PR.
