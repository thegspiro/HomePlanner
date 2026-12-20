# Connections tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A read-only Connections tab in the Keeper's Desk showing each integration's state, address and set/unset
variables, with Check again and Print my day.

**Architecture:** One server module (`server/connections.ts`) builds the overview from existing readers, with its
outside calls (Immich probe, Home Assistant client, printer helper reads) injected so tests run offline. One admin
GET route serves it. One client area (`ConnectionsKeeper.tsx`) renders it as cards.

**Tech Stack:** Bun, TypeScript, bun:sqlite, React 19, bun:test with renderToStaticMarkup.

**Spec:** `docs/superpowers/specs/2026-12-20-connections-tab-design.md`

## Global Constraints

- Never return an env value; only names with set / not set, and addresses as `protocol//host`.
- GET only: no audit row, no table writes (do not call `ensureFeeds`).
- Client CSS: tokens only, no `transition` on background, `--ink*` inside cards, `--on-*` on the ground.
- Tap targets ≥ 44px (`--tap-target`), as on the rest of the desk.

## Review Focus

1. A URL holding user info or a token in its path or query shows only scheme, host and port.
2. Immich slow or unreachable: the probe times out at 5 s and the card says so; the rest of the tab still answers.
3. Home Assistant with only one of URL or token set: problem, not a crash.
4. An agent key (no person) reads the tab: no Print my day.
5. Check again within 60 s still asks Immich again.

---

### Task 1: Server overview

**Files:** Create `server/connections.ts`, `test/connections.test.ts`. Modify `server/modules/map/music.ts`
(export `musicSetupMessage(client)`, used by `musicStatus`, no behaviour change), `server/printer/store.ts`
(add `lastPrinted(db): PrintJob | null`), `server/admin.ts` (route `GET /connections`).

**Produces:** `addressOf(raw: string | undefined): string | null`;
`connectionsOverview(db, actor, deps?, opts?: { fresh?: boolean; at?: Date }): Promise<ConnectionsOverview>`;
types `ConnectionState = 'live' | 'demo' | 'off' | 'problem' | 'waiting' | 'house'`,
`Connection = { id; state; address: string | null; facts: { label: string; value: string }[]; problem: string | null; vars: { name: string; set: boolean }[] }`.

Tests (written first, each watched failing): addresses strip user info, path, query; invalid reads
"Not a valid address"; each card's states from the spec table using injected deps and env; Immich cache 60 s and
`fresh` bypass; route admin-only, no audit row; `me` null for agents.

### Task 2: Client tab

**Files:** Create `client/src/screens/ConnectionsKeeper.tsx`, `client/src/screens/connections-keeper.css`,
`test/connections-keeper.test.tsx`. Modify `client/src/api.ts` (types, `adminConnections(fresh?)`),
`client/src/screens/Admin.tsx` (area `connections` after `printer`; pass `onOpenArea`).

Tests: summary counts and grammar; each state's pill; vars shown only for demo/off/problem; Print my day only
with `me`; desk links call `onOpenArea`; `/admin#connections` opens the tab; CSS has no hex and no background
transition.

### Task 3: Verify

All gates in AGENTS.md §6, then the real app in Playwright at 1280×800 and 390×844.
