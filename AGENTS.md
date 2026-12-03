# The Burrow — AI Agent Operating Manual (`AGENTS.md` / `CLAUDE.md`)

Welcome! When you open **Claude Code**, **OpenAI Codex**, **Cursor**, or **Antigravity** in this repository, this file is loaded automatically (`CLAUDE.md` is a symlink to `AGENTS.md`).

The Burrow is a local-first, self-hosted family command center and 1920×1080 kitchen wall dashboard built with **Bun + TypeScript**, **React + Vite**, and **SQLite (`bun:sqlite`)**. It runs on any computer, NAS, Docker host, VM, or Raspberry Pi and opens on any iPad, tablet, browser, or touchscreen monitor.

Follow the six sections below whenever you customize this repository for a family, draw their house floorplan, swap integrations, or build new modules.

---

## 1. Architecture: Shared Content, Per-Person State

The one load-bearing idea across the entire database is: **shared household content, per-person interaction state.**

- **The Remembrall (`scriptorium`)**: `notes` and `cards` are shared (one row per memory verse, quote, or flashcard for the whole family), while `verse_state` and `review_state` are keyed by `(note_id, user_id)` / `(card_id, user_id)`. Every person carries an independent FSRS-6.0 spaced-repetition schedule over the same shared material.
- **Tasks & Household Coins (`tasks`)**: task definitions (`tasks_tasks`) and chore zones are shared across the household, while task completion marks (`tasks_events`) and the coin ledger (`tasks_koin`) are append-only per person. Coin rows are immutable (enforced by SQLite triggers); a child's balance is always `SUM(amount)` over their `tasks_koin` rows, never a mutable column.
- **The Owlery (`owlery`)**: `owlery_letters` and the kitchen wall's finger-drawn Note Board (`owlery_note_sheets`) are shared household surfaces with per-recipient mail delivery.
- **Groceries & Tonight's Dinner (`grocery`)**: shared shopping list items (`grocery_items`) plus one shared dinner line per house day (`grocery_dinners`).
- **The Calendar (`calendar`)**: shared household schedule (`calendar_events`) and durable countdowns (`calendar_countdowns`, `calendar_countdown_hidden`), with automatic 60-day birthday and holiday countdowns.
- **Pensieve & The Daily Burrow (`pensieve`)**: On-This-Day family photo memories, face rings (`pensieve_faces`), and the Harry Potter–style moving-photo front page (`The Daily Burrow`).
- **The Marauder's Map (`map`)**: two-floor interactive SVG house floorplan (`server/modules/map/rooms.ts`, `server/modules/map/plan-v2.ts`, `client/public/map/plan/rooms/<id>.svg`), room candles (lights), house spells (`map_spells`), timers, and header weather.
- **Music (`music`)**: shared household favorites (`music_hearts`) and per-person default speakers (`music_home_speakers`).

### Configurable Family Profile & Zero-Key Demo Mode

- **Personal Family Profile (`data/family.local.json`) vs. Demo Defaults (`data/family.json`)**: `data/family.json` ships the tracked demo family (`houseName`: `"The Burrow"`, `dailyTitle`: `"The Daily Burrow"`, `coinName`: `"Burrow Koin"`, and sample members). When customizing for a real family, **always write personal family rosters to `data/family.local.json`** (which is gitignored and preferred automatically by `server/seed.ts` so public GitHub forks never commit real children's names, birthdays, or PINs!). After writing `data/family.local.json`, run `bun run reset-family --yes` to checkpoint WAL frames, archive any existing `var/burrow.sqlite`, and reseed cleanly (avoiding append-only `tasks_koin` trigger conflicts).
- **In-Memory Demo Providers**: when `.env` credentials for Google Calendar, Immich, Home Assistant, or Music Assistant are unset, each module falls back independently to an in-memory demo provider so `/panel` and `/` work out of the box in 30 seconds.
- **Hard Rule for Demo Providers**: demo providers must **never** write fake events, photos, or smart-home states into durable SQLite tables. They compute and serve demo responses in memory only, so setting a live `.env` key switches that single integration to live data cleanly.

---

## 2. The module contract

A module in The Burrow is **one `BurrowModule` object** registered in `MODULES` inside `server/modules/index.ts`. That single registry entry automatically wires six surfaces:

1. **Schema migrations** (`migrations`)
2. **Authenticated portal API routes** (`/api/m/<id>/*`) and **Wall panel API routes** (`/api/panel/m/<id>/*`)
3. **Navigation entry** (`nav`)
4. **Home screen widget** (`widget`)
5. **1920×1080 Wall panel block** (`panel`)
6. **Durable Markdown/JSON export and restore** (`exportContent` and `restore`)

Deleting a module's entry from `MODULES` removes all six surfaces cleanly.

### Files a New Module Must Touch

When adding or removing a module, update this exact checklist:

| File | What to Update |
|---|---|
| `server/modules/<id>/index.ts` | Export the `BurrowModule` implementation (`id`, `title`, `nav`, `migrations`, `routes`, `panelApi`, `widget`, `panel`, `exportContent`, `restore`). |
| `server/modules/index.ts` | Import the module and add it to the `MODULES` array. |
| `server/auth.ts` | Add `'<id>:keeper'` to `KEEPER_SCOPES` (hand-written by design so registering a module never silently opens an admin-by-proxy lane). If the module is family-only or parents-only, add `'<id>'` to `FAMILY_ONLY_MODULES` or `PARENTS_ONLY_MODULES`. |
| `server/admin.ts` | Add a human-readable label for `'<id>:keeper'` in `scopeOptions`. |
| `client/src/nav.ts` | Add the module's `href` (`/<id>`) to its group in `NAV_GROUPS` and map its icon in `NAV_ICON`. |
| `client/src/api.ts`, `client/src/App.tsx`, `client/src/screens/Home.tsx`, `client/src/screens/Panel.tsx` | Add TypeScript response types, the route screen in `client/src/App.tsx`, the home widget card in `client/src/screens/Home.tsx`, and (if shown on the kitchen wall) the wall place in `client/src/screens/Panel.tsx` / `client/src/wall/contract.ts` (`WALL_BLOCK_PLACES`). |
| `server/restore-drill.ts` | If your module creates any intentionally transient or cache tables, list each one in `NOT_IN_THE_EXPORT` with a clear explanation. Every durable table **must** be exported in `module.exportContent()` and restored in `module.restore()`. |

### Server Handler Invariants

- **Audit Every Mutation**: every non-GET route handler that mutates state must call `audit(db, ...)` inside the handler body (`test/burrow.test.ts` sweeps handler sources to enforce this).
- **One Request Body Guard**: always read JSON, multipart, or binary request bodies through `ctx.body` / `readRequestBody` (`server/lib/request-body.ts`), never raw `req.json()`. It validates malformed Unicode before any SQLite write.
- **Magic-Byte Media Validation**: never trust a filename extension for uploaded files; verify media types via magic bytes.

---

## 3. The 1920×1080 No-Scroll Wall Geometry Contract

The kitchen wall (`/panel`) is a fixed **1920×1080** stage (`WALL_W = 1920`, `WALL_H = 1080` in `client/src/wall/contract.ts`). Whether displayed on a 27-inch wall monitor, a TV, or an iPad/tablet scaled to fit, its internal coordinate system is locked:

- **Zero Scrollbars Ever**: at `1920×1080`, `document.documentElement.scrollWidth` must equal `1920` and `scrollHeight` must equal `1080`. Content inside cards must budget its row counts (like `TODAY_BUDGET` in `client/src/wall/home/places.ts`) rather than overflowing the stage.
- **Fixed Card & Place Boxes (`client/src/wall/home/places.ts`)**: `WALL_CARDS` (`header`, `today`, `music`, `tasks`, `photo`, `verse`, `dock`) and `WALL_PLACES` (`weather`, `timer`, `note`, `dinner`, `countdown`, `koin`, `people`) define exact pixel bounding boxes so features never collide.
- **Arm's-Length Touch Ergonomics**:
  - Interactive touch targets on the wall must be at least **`64×64px`**.
  - Readable body text on wall cards must be at least **`20px`**.
- **LAN-Only Wall Security**:
  - Every `/api/panel` and `/api/panel/*` route returns **HTTP `404`** if the request carries untrusted reverse-proxy headers (`cf-connecting-ip`, `x-forwarded-for`, `x-real-ip`, `forwarded`, `true-client-ip`) unless `BURROW_TRUST_PROXY=1`.
  - Wall writes (such as Note pad saves, Timer starts, Burrow Koin reward requests, or wall calendar event adds) and full photo album reads require the client IP to match `BURROW_WALL_NETS` (which defaults to `127.0.0.1,::1` when unset).

---

## 4. The Mockup-First Workflow

Whenever a human asks for a new screen, a new wall card, or a visual layout redesign:

1. **Build a Standalone HTML Mockup First**: before editing React components in `client/src/`, create a self-contained HTML mockup file (for example in `var/mockup-draft.html`) that inline-imports or copies the CSS tokens from `design/tokens.css`.
2. **Include Realistic States**: render the screen at its real target dimensions (`1920×1080` for the kitchen wall, `390×844` for mobile phones, `1280×800` for desktop portal) including fullest-data and empty-data states.
3. **Get Human Approval Before Wiring React**: once the human confirms the layout, typography, and contrast in the HTML mockup, port the markup and styles into `client/src/` and verify with `bun run verify-custom`.

---

## 5. CSS & React Traps That Have Actually Bitten

Read these carefully before writing a single line of CSS or React in `client/src/`:

1. **Two Ink Scales (`--ink*` vs `--on-*`)**:
   - `--ink`, `--ink-2`, and `--ink-muted` are dark ink tokens for text painted **on a cream/parchment card** (`background: var(--paper)` or `var(--card)`).
   - `--on-ground` and `--on-ground-muted` are light cream/gold tokens for text painted **directly on the dark crimson/jewel ground**.
   - Which scale applies depends on **whether the element paints its own card background**, never where it sits in the component hierarchy. Mixing them up produces unreadable `1.2:1` contrast.
2. **Never Transition a `var()` Background Colour Across `[data-theme]`**:
   - Do **not** write `transition: background ...` or `transition: background-color ...` anywhere in client CSS. When `[data-theme]` or `[aria-pressed]` swaps a CSS custom property (`var(--paper)`), browsers can pin the computed value at the old colour permanently.
   - `grep -nE 'transition:[^;]*background'` over `client/src/` must return **0 matches** (enforced by `bun run verify-custom`).
3. **No Raw Hex Colours in Component CSS**:
   - Every colour in `client/src/**/*.css` must use a semantic token from `design/tokens.css` (`var(--ink)`, `var(--paper)`, `var(--gold)`, `var(--crimson)`, etc.).
4. **Never Read a React Event (or Mutable Ref) Inside a `setState` Updater**:
   - React nulls `event.currentTarget` as soon as the event handler returns, while `setState(prev => ...)` updater functions run asynchronously during flush.
   - **Always capture event fields (`clientX`, `clientY`, `value`, `getBoundingClientRect()`) into local `const` variables at the top of the event handler**, and use only `prev` and those local constants inside the state updater.
5. **Interactive Touch Surfaces Must Be HTML Elements, Never `<svg>` Roots**:
   - WebKit on iPads and touch monitors does not reliably honor `touch-action` or pointer events on `<svg>` roots. Keep `<svg>` elements purely presentational (`pointer-events: none`) inside interactive HTML `<button>` or `<div>` hit targets.
6. **Use `overflow-x: clip` (Not `hidden`) and `100dvh` (Not `100%`)**:
   - `overflow-x: hidden` turns an ancestor into a scroll container and silently breaks `position: sticky` headers. Use `overflow-x: clip`.
   - `min-height: 100%` cannot resolve against a `min-height` parent; use `100dvh`.

---

## 6. Verification Gates

Never claim a customization or feature is complete without running these verification commands and reading their output:

```bash
# 1. Validate family.json / family.local.json, Map ROOMS/MAP_PLAN/SVG parity, CSS token rules, AGENTS.md, and TypeScript types:
bun run verify-custom

# 2. Run the TypeScript compiler check directly (must exit 0 with zero output):
bunx tsc --noEmit

# 3. Build the production Vite client bundle:
bun run build

# 4. Run the automated test suite (size to the test file you touched while iterating, then full suite):
bun test

# 5. Verify durable export and restore-drill parity across all SQLite tables:
bun run seed && bun run export && bun run restore-drill && bun run roundtrip
```
