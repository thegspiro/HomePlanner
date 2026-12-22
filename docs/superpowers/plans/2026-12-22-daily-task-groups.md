# Daily task groups: implementation plan

**Spec:** `docs/superpowers/specs/2026-12-22-vikunja-two-way-design.md` (the first of its four pull requests)

**Constraints:** no schema change; a child's list and the wall answer exactly as before; a one-time task with no date
keeps its meaning.

## Task 1: the rule

- `shared/tasks-words.ts`: `{ freq: 'once'; date?: string; someday?: true }`; `someday` with a date is refused; words are
  "no date"; `ruleSignature` differs from a plain once. `server/modules/tasks/rules.ts`: never due.
- Test: `test/tasks-ahead.test.ts`.

## Task 2: the groups

- `server/modules/tasks/ahead.ts`: `aheadFor(db, user, day): TasksAhead` with `tomorrow`, `later`, `no_date`.
- `todayPayload` carries `ahead` for an adult; an overdue item carries `overdue_since`.
- `POST /tasks/:id/when` `{ date: 'YYYY-MM-DD' | null }`: a parent moves a one-time task; today or later only.
- An adult's one-time task can be ticked before its day; it counts on the day it was ticked.
- Test: groups, early tick and untick, moving, refusals, a child's answer unchanged.

## Task 3: the slip

- `server/printer/sheet.ts`: `SheetData.tomorrow`, printed last when the sheet has Tasks; five names, then "+N more".

## Task 4: the screens

- `client/src/screens/TasksAhead.tsx` on the Tasks page only; `TaskRepeat.tsx` offers No date.
- Verify in a browser at 1280 and 390 wide.
