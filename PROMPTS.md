# The Burrow — AI Customization Prompt Playbook (`PROMPTS.md`)

Software is personal. You don't need to use our family names, our chore list, our floorplan, our hardware, or even the same smart-home and photo apps we use.

Open **Claude Code**, **OpenAI Codex**, **Cursor**, or **Antigravity** inside this repository (your AI agent will automatically load [`AGENTS.md`](AGENTS.md) / [`CLAUDE.md`](CLAUDE.md)), then copy and paste any of the six prompts below.

---

## Prompt 1: Interview Me & Customize Our Family Portal

Copy and paste this prompt first to have your AI interview you one question at a time and configure The Burrow for your family:

```text
Read AGENTS.md and data/family.json first. I want you to customize The Burrow for my family.

Interview me ONE question at a time (wait for my answer before asking the next):
1. Ask what we want to call our house portal (houseName, e.g. "The Smith House"), our moving-photo newspaper (dailyTitle, e.g. "The Daily Smith"), and our kids' chore reward currency (coinName, e.g. "Smith Stars" or "Burrow Koin").
2. Ask me to list each person in our household (name, whether they are a parent or child, birthday YYYY-MM-DD for automatic 60-day countdowns, pronouns her/him, and a 4-digit wall PIN for the kitchen dashboard).
3. Ask what screen(s) we plan to use (e.g. an iPad on the counter, a browser tab, an Android tablet, or a 1080p wall touchscreen) and what daily chores and coin rewards we want seeded for the kids.
4. Ask which features we want to use right away in standalone local mode vs. any external apps we eventually want to connect.

After I answer all four questions:
- Write our personal family roster, titles, coinName, and default starter tasks/rewards to `data/family.local.json` (which is gitignored and preferred by `server/seed.ts` so public GitHub forks never commit real children's names, birthdays, or PINs!). Leave tracked `data/family.json` as the generic demo template.
- Stop the running Burrow server if it is currently running, then run `bun run reset-family --yes` so our old demo database is checkpointed, archived, and reseeded cleanly with our new family accounts and PINs.
- Validate everything by running:
bun run verify-custom
```

---

## Prompt 2: Swap or Remove External Integrations (Use Whatever You Own)

Don't use Immich, Google Calendar, Home Assistant, or Music Assistant? Paste this prompt to tell your AI agent to swap in whatever tools you actually own—or strip the dashboard down to a pure local calendar and chore board:

```text
Read AGENTS.md, client/src/wall/contract.ts, and client/src/wall/home/places.ts. I want to adapt The Burrow's integrations to match what I actually run at home instead of the default external services.

First, ask me which of these changes I want to make:
- Option A (Photos): Replace Immich in `server/modules/pensieve/` with a local directory of family photos/MP4s on disk (e.g. `var/family-photos/`) or Apple iCloud Shared Album feed.
- Option B (Calendar): Replace the Google Calendar OAuth mirror in `server/modules/calendar/` with a standard iCal (`.ics`) feed URL, CalDAV server, or pure local SQLite family calendar events editable from the portal.
- Option C (Simplify the Wall): Hide or remove the Smart Home Map (`THE HOUSE`) and/or `Music` card from the 1920x1080 wall home board so we have a pure, zero-dependency Family Calendar + Chores + Dinner + Note Pad dashboard.
- Option D (Custom Integration): Connect a different tool I tell you about.

Once I pick my options:
- Implement the changes cleanly while preserving the 1920x1080 no-scroll wall geometry contract and durable SQLite export/restore rules in `server/restore-drill.ts`.
- Update or add unit tests for the new provider.
- Verify everything compiles and passes all guardrails by running:
bun run verify-custom
```

---

## Prompt 3: Draw Our House Map from a Floorplan Image

Want The Marauder's Map (`THE HOUSE`) on `/panel` and `/map` to show your actual home? Hand your AI a photo, screenshot, or hand-drawn sketch of your floorplan along with this prompt:

```text
Read AGENTS.md, docs/HOUSE-PACK.md, server/modules/map/house.ts, server/modules/map/plan.ts, and server/modules/map/plan-v2.ts, and inspect the existing sample room SVGs in client/public/map/plan/rooms/. Write every house-pack file into the gitignored local/overlay/ at its repo path, never over the tracked sample house.

I am providing an image or sketch of our home's floorplan (1 or 2 floors). I want you to redraw The Burrow's Marauder's Map to match our house:
1. List the rooms you see in my floorplan and ask me to confirm their labels, floor numbers (1 or 2), and (optionally) any Home Assistant light/media_player entity IDs we want mapped to each room.
2. Compute clean polygon coordinates, centers, and bounding crops on the 1067x1067 canvas in `server/modules/map/plan.ts` and `server/modules/map/plan-v2.ts` for each room.
3. Update `HOUSE_ROOM_LABELS` and the rest of the house pack in `server/modules/map/house.ts` (areas, Home Assistant room maps, den and children's rooms, camera spots, label hints, scribbles) so every room ID matches.
4. Generate a matching etched-ink architectural SVG file at `client/public/map/plan/rooms/<id>.svg` for every single room in `ROOMS` (using warm parchment/ink stroke styling, doorways, and subtle furniture outlines, with `pointer-events: none` on SVG elements so HTML touch targets stay responsive).
5. Update the demo state fallback in `server/modules/map/` so every new room has working demo candles/switches when Home Assistant is not connected.
6. Run the map and customization validator to confirm every room in `ROOMS` has matching `MAP_PLAN` geometry and an SVG on disk:
bun run verify-custom
```

---

## Prompt 4: Build a Brand-New Module

Want to add a Family Recipe Book, Reading Log, Pet Care Tracker, or Workout Leaderboard? Paste this prompt to build a first-class module using the one-line registry contract:

```text
Read AGENTS.md (specifically Section 2: "The module contract" and Section 5: "CSS & React Traps").

I want to build a brand-new module for our Burrow called: [DESCRIBE YOUR MODULE IDEA HERE].

Follow the module contract step by step:
1. Design the SQLite schema following the "shared content, per-person state" pattern (shared items in one table, per-person interactions keyed by `user_id`, e.g. `tasks_events`, `tasks_koin`, `music_hearts`, `music_home_speakers`, `owlery_note_sheets`).
2. Create `server/modules/<id>/index.ts` implementing `BurrowModule` (`id`, `title`, `nav`, `migrations`, `routes`, `panelApi`, `widget`, `panel`, `exportContent`, `restore`).
3. Ensure every non-GET mutating handler calls `audit(db, ...)` and reads request bodies through `ctx.body` (`readRequestBody`).
4. Register the module in `server/modules/index.ts` (`MODULES`), add `'<id>:keeper'` to `KEEPER_SCOPES` in `server/auth.ts` and `scopeOptions` in `server/admin.ts`, and place its door in `client/src/nav.ts` (`NAV_GROUPS` + `NAV_ICON`).
5. Wire the client screen in `client/src/App.tsx`, the home widget in `client/src/screens/Home.tsx`, and any wall panel block in `client/src/screens/Panel.tsx` using only semantic colour tokens from `design/tokens.css` (`--ink*` on cream cards, `--on-*` on jewel ground, zero `transition: background`).
6. Ensure `bun run restore-drill` and `bun run roundtrip` pass with full export/restore coverage for every new durable table, then run:
bun run verify-custom
```

---

## Prompt 5: Mockup a New Screen First

Before changing how the wall or portal looks, use the Mockup-First workflow so you can inspect a self-contained HTML mockup in your browser before touching React code:

```text
Read AGENTS.md (Section 3: "1920x1080 No-Scroll Wall Geometry", Section 4: "The Mockup-First Workflow", and Section 5: "CSS & React Traps") and `design/tokens.css`.

Before you edit any React components in `client/src/`, I want you to design a standalone HTML mockup for: [DESCRIBE THE SCREEN OR CARD IDEA HERE].

Requirements for the mockup:
1. Write a self-contained HTML file at `var/mockup-draft.html` that uses the exact CSS custom properties from `design/tokens.css` (`--ink*` on cream cards, `--on-*` on jewel ground, zero raw hex literals in component rules, zero `transition: background`).
2. If this is for the kitchen wall (`/panel`), frame it at an exact 1920x1080 stage with zero scrollbars, minimum 64x64px touch targets, and minimum 20px body text. Include a toggle in the corner of the mockup to switch between `?state=fullest` and `?state=empty`.
3. Stop after creating `var/mockup-draft.html` and tell me how to open it in my browser so I can inspect the look and give you feedback before you port it into `client/src/`.
4. Once I approve the mockup and you port it into `client/src/`, run:
bun run verify-custom
```

---

## Prompt 6: Optional Voice Assistant & Home Assistant Wiring

If you want to connect Home Assistant, whole-house Zone Mode chore timers, or a local voice satellite ("Hey Pat"), paste this prompt:

```text
Read docs/VIDEO-577-BUILD.md, examples/video-577-pi-and-ha/home-assistant/pat-and-zone-mode.yaml, and .env.example.

I want to wire up optional Home Assistant and/or voice assistant controls for our Burrow.

Interview me briefly to ask:
1. What is our Burrow server's LAN IP/port and our Home Assistant URL?
2. Which Home Assistant entities do we want to connect first (e.g. our weather entity for `BURROW_WEATHER_ENTITY`, room lights/media players for the Map, speaker entities for `script.zone_mode`, or an Assist voice satellite for Pat's 3 voice webhooks and Zone Mode start)?

Then:
- Generate a customized copy of `examples/video-577-pi-and-ha/home-assistant/pat-and-zone-mode.yaml` (in `var/ha-burrow-package.yaml`) pre-filled with my Burrow LAN URL and my Home Assistant speaker/light entity IDs.
- Show me the exact `.env` variables to uncomment in `.env` (including `BURROW_WALL_NETS`, `BURROW_HASS_URL`, `BURROW_WEATHER_ENTITY`, `BURROW_ZONE_MODE_SCRIPT`, `BURROW_PAT_USERNAME`, and `BURROW_PAT_TOKEN_ID`).
- If I am setting up a Raspberry Pi kiosk, verify the Pi scripts with `bash examples/video-577-pi-and-ha/wall/setup-pi.sh --dry-run` and run:
bun run verify-custom
```
