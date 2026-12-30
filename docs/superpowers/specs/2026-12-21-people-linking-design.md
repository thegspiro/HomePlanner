# People linking in the Faces section — design

Date: 2026-12-21. Status: approved in conversation (placement, auto-link, approach); mockup to follow.

## Intent

Parents say which named Immich person, on which server, is which family member. Today the server can store
these links (`pensieve_people`, `setMapping` in `server/modules/pensieve/mapping.ts`, `GET /mapping`,
`PUT /mapping/:server/:personId`), but no screen writes them, so the People page's family rows and the member
page (`/pensieve/member/:userId`, merged across servers) can't be reached, and photos never carry family names.
This screen closes that gap.

## Goals

- Each family member's card in the Faces section (wall settings, `client/src/screens/wall-settings/FacesSection.tsx`)
  shows who they are in Immich, and lets a parent link, unlink and move Immich people.
- A member may be linked to several Immich people, on one server or several (Immich often splits one human).
- Choosing a portrait from an Immich face also links that Immich person to the member (decided by the human).
- The portrait chooser and the link picker label each face with its server when the house has more than one
  server (fixes the deferred "two Maya Reeds" minor).

## Non-goals

- No change to how Immich people are synced, named or hidden in Immich itself.
- No linking for unnamed Immich face clusters (the stored list holds named, unhidden people only).
- No linking surface outside the Faces section (not on the People page, not on the Connections tab).
- No photo counts per person.

## Anti-goals

- A tap silently taking an Immich person away from another member.
- A portrait chosen with its link half-saved.
- Children or guests seeing or changing links.

## Decided by the human

- Placement: the Faces section (not a separate "Who is who" section, not the People page).
- Auto-link: choosing a portrait from an Immich face links that person to the member, **unless that person is
  already linked to someone else** (then the portrait is chosen and the existing link stays).
- Approach A (below): the Faces page is the one source.

## Approaches

- **A. The Faces page is the one source (picked).** The Faces page payload gains each member's links and, per
  library face, who it is linked to. Link, unlink and move are new Faces routes that each answer with the whole
  page (the section's existing pattern: no second read that could land out of order). Portrait choice and its
  auto-link are one transaction. Under the hood they call `setMapping`.
- **B. Reuse the existing mapping routes.** The client fetches `/faces` and `/mapping` and stitches them; less
  server code, but two reads can disagree after a tap, and auto-link becomes two browser saves that can half-fail.
  Rejected for those reasons.

## Design

### What a parent sees

Each member card keeps its portrait, Choose/Change and names line, and gains an "In Immich" block:

```
(M)  Maya                     [ Change ]
     Photo
     Names: Maya, Mayday
     In Immich: Maya Reed · Upstairs   ✕
                Maya · Downstairs      ✕
                                 [ Link ]
```

- With one server, the "· <server name>" label is left off (here and in both pickers).
- No links yet: the block says so in one line and shows Link.
- **Link** opens a picker that looks like the portrait chooser: every named Immich person as a face, grouped
  under its server's name when there is more than one server. A face linked to this member is not offered.
  A face linked to another member shows "Linked to <name>"; tapping it asks "Move to <member>?" and only then
  moves it. One tap on a free face links it.
- **✕** unlinks that one Immich person (no confirm; re-linking is one tap).
- Below the family cards: a short "Not linked yet" line counting named Immich people linked to nobody, so a
  parent knows work is left. (Exact copy comes from the mockup.)
- The portrait chooser labels faces with their server (multi-server houses only).
- Copy, sizes and tokens follow the existing Faces section and `design/tokens.css`; the HTML mockup
  (house rule) is approved before React is touched.

### Data and routes (all under the Faces routes, parents only)

- `GET /faces` (existing) adds:
  - per member `links: { server, serverName, personId, immichName, face }[]`;
  - per library face `linkedTo: { userId, name } | null` and `immichName`;
  - `unlinkedCount` (named Immich people linked to nobody, registered servers only);
  - `multiServer: boolean`.
  Existing fields keep their meaning (`client/src/screens/wall-settings/faces-api.ts` restates `FacesPage`; keep the two the same).
- `PUT /faces/:id/links` body `{ server, personId }` → link that Immich person to member `:id`. If it is linked to
  another member, refuse with 409 unless the body carries `move: true`. Answers the whole page.
- `DELETE /faces/:id/links/:server/:personId` → unlink, only if it is linked to `:id` (else 404). Answers the page.
- `PUT /faces/:id/photo` (existing): when a face is chosen and that Immich person is linked to nobody, link it to
  `:id` in the same transaction. Already linked to `:id` or to someone else: portrait only, link unchanged.
  Clearing the portrait never unlinks.
- Every write: `requireParent`, body via `ctx.body` with exact keys, ids checked with the shared server-id rule
  and `uuid`, the Immich person must be in `knownPerson` for that server (or already in `pensieve_people`, so a
  stale link can still be removed), one `.immediate()` transaction, and an audit row:
  `pensieve.mapping.set` `{ server, userId }` for a link or move (plus `movedFrom` on a move), and
  `pensieve.mapping.set` `{ server, userId: null }` for an unlink — the same action and shape the existing
  mapping routes use (`server/modules/pensieve/index.ts`). A portrait
  auto-link writes its own `pensieve.mapping.set` row besides `pensieve.face.chosen`.
- The existing `GET /mapping` and `PUT /mapping…` routes stay as they are.

### Edge cases

- A link whose Immich person is no longer in the stored list (Immich offline, renamed, server removed and
  re-added) still shows on the member card with its stored name, so it can be removed.
- A removed server's links are already deleted by `removeServer`.
- Servers whose key can't be read: their links show (from `pensieve_people`) but their faces are not offered in
  the picker.

## Constraints

- AGENTS.md house rules: audit every mutation; bodies via `ctx.body`; CSS tokens only, no `transition` on
  background; no React event reads in `setState` updaters; mockup first; touch targets ≥ 64px only matter on the
  wall (this is a phone page, which follows the Faces section's existing sizes).
- No schema change: `pensieve_people` already has PK `(server, person_id)` and is exported/restored.
- Tests for every new route and client state; full gates (`verify-custom`, `tsc`, build, `bun test`,
  seed/export/restore-drill/roundtrip).

## Left to the builder

- Component split inside `FacesSection.tsx` (it may move the picker to its own file).
- Exact copy for empty states, the move confirm and the unlinked count, from the approved mockup.
- Ordering of links on a card (registry order, then Immich name is a sensible default).
