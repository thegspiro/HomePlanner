# Kids switch, stage 1: implementation plan

**Spec:** `docs/superpowers/specs/2026-12-21-kids-switch-design.md`

**Constraints:** kids on renders and answers exactly as before; no schema change;
the wall stays 1920x1080 with no scroll, 64px targets and 20px text.

## Task 1: the server asks one question

- Create `server/lib/kids.ts`: `kidsOff(db): boolean`, `takesPart(db): (person: { role: string }) => boolean`.
- `server/modules/tasks/index.ts`: the wall board filters by `takesPart`; `/family` lists everyone in family order; `/keeper` opens the Keeper's own list.
- `server/lib/person-words.ts`: `readsCalledWords` is false while kids are off.
- Test: `test/kids-off.test.ts` (off, on again, guest, disabled person, no new rights, own PIN).

## Task 2: words

- `shared/lexicon.ts`: `LexiconInput.kids`, `Words.kids`; `client/src/words.ts` passes it from the session and the panel.
- Replace kid wording at each screen with words read at render time. Kids on must render the shipped strings.

## Task 3: the switch (after the mockup is approved)

- `client/src/screens/Admin.tsx`, `HouseArea`: a "Children in the house" choice that PATCHes `{ kids }`.

## Task 4: the wall card (after the mockup is approved)

- `client/src/wall/home/TasksCard.tsx`: the approved layout for one or two adults. With three or more, or kids on, the card is as it was.
- `client/src/screens/TasksBoard.tsx`: no "Mommy / Daddy" doors while kids are off; each adult's own PIN opens the family lists.
