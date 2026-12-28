# People Linking in the Faces Section Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Parents link each family member to the Immich people who are them, on every server, from the Faces section; choosing a portrait links that face too.

**Architecture:** The Faces page (`server/modules/pensieve/faces.ts`, `GET /api/m/pensieve/faces`) becomes the one source: its payload gains links and "linked to" data, and new Faces routes link, unlink and move, each answering with the whole page. All link writes go through the existing `setMapping` (`server/modules/pensieve/mapping.ts`) into the existing `pensieve_people` table. The client section (`client/src/screens/wall-settings/FacesSection.tsx`) grows an "In Immich" block and a Link picker.

**Tech Stack:** Bun + TypeScript, bun:sqlite, React + Vite, bun:test (+ happy-dom client tests as the existing `test/wall-faces-*.test.tsx` do).

**Spec:** `docs/superpowers/specs/2026-12-21-people-linking-design.md`

## Global Constraints

- No schema change. `pensieve_people` (PK `(server, person_id)`) already exists, is exported and restored.
- Every write: `requireParent(ctx)`; body via `ctx.body` with exact keys (the file's `bodyOf`); server ids via `serverParam`, person ids via `uuid`; one `.immediate()` transaction; `audit(...)` inside the handler.
- Audit shape, same as the existing mapping routes: action `pensieve.mapping.set`, target the Immich person id, meta `{ server, userId }` (`userId: null` for an unlink; `movedFrom: <userId>` added on a move). Never names, never keys.
- Each new or changed Faces route answers with the whole `FacesPage`.
- Parents only: a child, a guest and a parent token without `pensieve:keeper` get 403 on every new route (as `test/wall-faces-server.test.ts` "a parent only" checks today).
- Server labels ("· <server name>") show only when `multiServer` is true.
- The existing `GET /mapping`, `PUT /mapping/:personId`, `PUT /mapping/:server/:personId` stay unchanged.
- `FacesPage` in `faces.ts` and its restatement in `client/src/screens/wall-settings/faces-api.ts` stay identical.
- Client: CSS tokens only (`design/tokens.css`), no `transition` on background, no React event reads inside `setState` updaters; copy from the approved mockup (Task 0).
- Adding routes changes the route count in `test/pensieve-server.test.ts` C2 (27 today) and the route list in `test/guests-route-walk.test.ts`; update both with a comment.
- Gates at the end of every task: `bun run verify-custom`, `bunx tsc --noEmit` (no output), `bun test` for touched files; the last task runs the full gates (`bun run build`, full `bun test`, `bun run seed && bun run export && bun run restore-drill && bun run roundtrip`, then `rm -rf export`).

## Review Focus

1. **A stale link (its Immich person no longer listed: server offline, renamed, or key unreadable) is shown on the member card and can be removed**, and its face is not offered in the picker. Pinned in Task 1 (payload) and Task 2 (unlink).
2. **Two parents linking the same Immich person to different members at once:** the second gets 409 unless it says `move: true`; nothing is silently taken. Task 2.
3. **Unlink of a link that belongs to another member answers 404 and changes nothing.** Task 2.
4. **A portrait chosen from a face already linked to someone else leaves that link alone**; one already linked to this member writes no second audit row. Task 2.
5. **One-server house renders exactly as today plus the In Immich block**, with no server labels anywhere. Task 3.

---

### Task 0: Mockup (human approval gate for Task 3)

**Files:**
- Create: `var/mockup-people-linking.html` (gitignored), a PNG screenshot beside it at 390×844 per frame.

Self-contained HTML that inlines `design/tokens.css` and copies the Faces section's existing styles (`client/src/screens/wall-settings/faces.css`). Frames at 390×844:
- A. A member card with two links on two servers, and one with none (multi-server house).
- B. The Link picker, grouped by server, showing a free face, a face "Linked to Nora", and this member's own faces left out.
- C. The "Move to Maya?" confirm.
- D. The one-server house: no server labels anywhere.
- E. The "Not linked yet" count line below the cards, and the portrait chooser with server labels.

Copy is drafted here (empty block, move confirm, unlinked count) and fixed once the human approves. Send the PNG to the human. Task 3 does not start until the human approves. Tasks 1–2 may run meanwhile (they have no UI).

### Task 1: The Faces page carries links

**Files:**
- Modify: `server/modules/pensieve/faces.ts` (`FacesPage`, `facesPage`)
- Modify: `client/src/screens/wall-settings/faces-api.ts` (`FacesPage` restated)
- Test: `test/wall-faces-server.test.ts`

**Interfaces:**
- Produces (added to `FacesPage`; existing fields unchanged):
  - `multiServer: boolean` — more than one registered server (`registeredIds(db).length > 1`).
  - `unlinkedCount: number` — named Immich people, on registered servers, linked to nobody.
  - per `people[i]`: `links: { server: string; serverName: string; personId: string; immichName: string; face: string | null }[]` — every `pensieve_people` row for that member, ordered by registry order then `immichName`; `face` is the face path when the person is in the current list, else `null` (a stale link).
  - per `library[i]`: `immichName: string` and `linkedTo: { userId: string; name: string } | null`.

- [ ] **Step 1: Write the failing tests** in `test/wall-faces-server.test.ts`, new `describe('links on the Faces page')`:
  - `each member lists their links, across servers, in registry order`: link Maya to one person on `primary` and one on `s2`; `GET /faces` → Maya's `links` has two entries with `server` `primary` then `s2`, each `serverName`, `immichName`, non-null `face`; `multiServer` is `true`.
  - `a library face says who it is linked to`: the linked face has `linkedTo: { userId: <maya>, name: 'Maya' }`; an unlinked face has `linkedTo: null`.
  - `unlinkedCount counts named people linked to nobody`: 3 named people, 1 linked → `2`.
  - `a stale link still shows, with no face, and is not in the library` (Review Focus 1): link a person, then store a people set without them → Maya's link is listed with `face: null` and stored `immichName`; `library` does not contain them.
  - `one server: multiServer is false`.
- [ ] **Step 2:** `bun test test/wall-faces-server.test.ts` → the new tests FAIL (fields missing).
- [ ] **Step 3:** Implement in `facesPage(db, viewerId)`, reading `mappingRows(db)`, `peopleList(db, viewerId)`, `registeredIds(db)` and `serverNames`. Restate the type in `faces-api.ts`.
- [ ] **Step 4:** `bun test test/wall-faces-server.test.ts test/wall-faces-page.test.tsx` → PASS; `bunx tsc --noEmit` → no output.
- [ ] **Step 5:** Commit `feat(pensieve): the Faces page carries each member's Immich links`.

### Task 2: Link, unlink, move, and the portrait's auto-link

**Files:**
- Modify: `server/modules/pensieve/faces.ts` (`ROUTES`)
- Test: `test/wall-faces-server.test.ts`, `test/pensieve-server.test.ts` (C2 count 27 → 29), `test/guests-route-walk.test.ts` (route list)

**Interfaces:**
- Consumes: Task 1's `FacesPage`; `setMapping(db, server, personId, userId | null, immichName)`, `mappingRows`, `knownPerson(db, server, personId, null)`, `familyPerson`, `requireParent`.
- Produces:
  - `PUT /faces/:id/links` body `{ server, personId }` or `{ server, personId, move: true }` → `FacesPage`.
    - Person must be `knownPerson` on that server, else 400 "Choose a face the photo library knows."
    - Linked to `:id` already → 200, no write, no audit.
    - Linked to another member and no `move` → 409 "Linked to <name>." (name as the page shows it), nothing written.
    - With `move: true` → relink, audit meta `{ server, userId: <id>, movedFrom: <other> }`.
  - `DELETE /faces/:id/links/:server/:personId` → `FacesPage`. Only a row linked to `:id` (stale or not) is removed, else 404; audit `{ server, userId: null }`.
  - `PUT /faces/:id/photo` (existing): when a face is chosen and its Immich person is linked to nobody, link it to `:id` in the same transaction and add a `pensieve.mapping.set` audit row. Linked to `:id` or to someone else → portrait only. Clearing never unlinks.

- [ ] **Step 1: Write the failing tests** in `test/wall-faces-server.test.ts`, `describe('a parent links people')`:
  - `link, then unlink, each answers with the page and is audited`: PUT → Maya's `links` holds it; audit row `pensieve.mapping.set` with meta exactly `{ server: 's2', userId: <maya> }`; DELETE → gone; audit meta `{ server: 's2', userId: null }`.
  - `linking someone linked to another member is refused without move, and moves with it` (RF2): link to Nora; PUT for Maya → 409, body message `Linked to Nora.`, Nora still linked; PUT with `move: true` → Maya linked, Nora not; audit meta has `movedFrom: <nora>`.
  - `linking a person already linked to this member writes nothing`: second PUT → 200, audit count unchanged.
  - `unlinking another member's link is 404` (RF3): Nora's link, DELETE under Maya → 404; Nora still linked.
  - `a stale link can be unlinked` (RF1): link, drop the person from the stored set, DELETE → 200, gone.
  - `only a known face, a real member, the exact shapes`: unknown uuid → 400; bad server `S2` → 400 or 404 as `serverParam` does today; unknown member → 404; extra key → 400.
  - `choosing a portrait links a free face` : PUT photo → `links` holds it; two audit rows (`pensieve.face.chosen` and `pensieve.mapping.set`).
  - `choosing a portrait linked to someone else leaves that link` (RF4): Nora linked; Maya's portrait from that face → Maya's portrait set, Nora still linked, no `pensieve.mapping.set` row.
  - `clearing a portrait keeps the link`.
  - extend the existing `a parent only` test to the two new routes (child, guest, token without keeper scope → 403).
- [ ] **Step 2:** `bun test test/wall-faces-server.test.ts` → the new tests FAIL (routes missing / no auto-link).
- [ ] **Step 3:** Add the two routes and the auto-link to `ROUTES` in `faces.ts`; update C2's count to 29 with a comment and the guests route walk list.
- [ ] **Step 4:** `bun test test/wall-faces-server.test.ts test/pensieve-server.test.ts test/guests-route-walk.test.ts test/burrow.test.ts` → PASS (burrow sweeps that every mutating handler audits); `bunx tsc --noEmit` → no output.
- [ ] **Step 5:** Commit `feat(pensieve): parents link, unlink and move Immich people from the Faces page`.

### Task 3: The In Immich block and the Link picker (after Task 0 is approved)

**Files:**
- Modify: `client/src/screens/wall-settings/FacesSection.tsx`, `client/src/screens/wall-settings/faces.css`, `client/src/screens/wall-settings/faces-api.ts` (calls)
- Create (builder's call, if `FacesSection.tsx` would pass ~400 lines): `client/src/screens/wall-settings/LinkPicker.tsx`
- Test: `test/wall-faces-page.test.tsx` (or a new `test/wall-faces-links.test.tsx`)

**Interfaces:**
- Consumes: Task 1's `FacesPage`, Task 2's routes.
- Produces in `facesApi`: `link(userId, { server, personId }, move?: boolean) => Promise<FacesPage>`; `unlink(userId, server, personId) => Promise<FacesPage>`. A 409 surfaces as an `ApiError` with status 409.

- [ ] **Step 1: Write the failing client tests**:
  - `each card lists its links with a remove button, and server labels only in a multi-server house` (RF5).
  - `Link opens a picker grouped by server that leaves out this member's own faces`.
  - `a face linked to someone else says so, and tapping it asks before moving`: shows "Linked to Nora"; tap → the approved move confirm; confirm → `link(..., true)`; cancel → no call.
  - `a free face links in one tap and the page redraws from the answer`.
  - `remove unlinks without a confirm`.
  - `the Not linked yet count shows when unlinkedCount > 0`.
  - `the portrait chooser labels faces with their server in a multi-server house`.
  - `a one-server house renders no server labels anywhere` (RF5).
  - `every copy string matches the approved mockup` (exact strings from Task 0).
- [ ] **Step 2:** run the client test file → FAIL.
- [ ] **Step 3:** Implement from the approved mockup, following the section's existing patterns (`createAnswerOrder` for answers, `Ring` for faces).
- [ ] **Step 4:** Full gates: `bun run verify-custom`, `bunx tsc --noEmit`, `bun run build`, `bun test`, `bun run seed && bun run export && bun run restore-drill && bun run roundtrip`, then `rm -rf export` → all pass.
- [ ] **Step 5:** Commit `feat(wall-settings): link family members to Immich people in Faces`.
