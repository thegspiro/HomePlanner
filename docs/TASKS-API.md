# Tasks server contract (Leg A)

Tasks replaces the Chore Chart at registry index 14 (after pensieve and christmas), immediately before copywork. It is family-only. The screen implementation is Leg B.

## Identity and permission

All signed-in routes use `/api/m/tasks`. `tasks:read` reads the person's list; `tasks:write` marks it. Parent controls additionally require a live parent role, and a parent's agent needs `tasks:keeper` as well as the route's read/write scope. No guest grants or tokens can include Tasks.

## Routes

| Method and path | Input / output |
|---|---|
| `GET /today` | Own `Today`; a parent may use `?user=<person id>` |
| `GET /keeper?user=<id>` | Parent: `{ people, user_id, today, week, tasks, read_aloud, pin_set }` |
| `GET /record?user=<id>` | Parent: `{ user_id, days, tasks }`, 14 dates ending today |
| `POST /tasks` | Parent: new task input → saved task |
| `PATCH /tasks/:id` | Parent: partial task input → saved task |
| `POST /tasks/:id/assign` | Parent: `{ who, mode?, start_person? }` → saved task |
| `POST /tasks/:id/archive` | Parent: archives it without erasing its record |
| `POST /tasks/:id/when` | Parent: `{ date: 'YYYY-MM-DD' }` (today or later) or `{ date: null }` for no date; one-time tasks only → refreshed `Today` |
| `POST /marks` | `{ task_id, user_id?, part?, day?, done }` → refreshed `Today` plus `user` and `task_id` |
| `POST /steps` | Same, with `step_id` → refreshed `Today` |
| `POST /send-backs` | Parent: `{ task_id, user_id, day?, part?, step_id?, note? }`; day may be within the two-week record → refreshed `Today` |
| `POST /pardons` | Parent: `{ task_id, user_id, day }`; `{ ok: true }` |
| `DELETE /pardons` | Parent: same keys, deletes only that pardon |
| `POST /people/:id/pin` | Parent: `{ pin: "four digits" }`; `{ ok: true }` |
| `PATCH /people/:id` | Parent: `{ read_aloud: boolean }`; `{ ok: true }` |
| `POST /tasks/:id/narration` | Read scope, read-aloud enabled and task on own list → `{ state, tts_live, audio?, message? }` |
| `GET /tasks/:id/audio` | Same access as narration; cached `audio/mpeg`, private/no-store |

`Today` is `{ day, current_part, user_id, read_aloud, items }`. Each item is one task part:

```ts
{
  id, name, picture, part, day,
  done: boolean,
  state: 'done' | 'sent_back' | 'to_do',
  steps: [{ id, name, done }], note: string | null,
  habit: boolean, streak: number | null,
  your_turn: boolean, repeat: string
}
```

Items sort unfinished first, then the current part first. All today's parts remain tickable until the next Chicago day. Ordinary marking of another date is refused; a parent may send back a day within the two-week record. A big check marks every step; unchecking appends an undo decision. Completing the last step finishes that part. The server supplies the streak; clients never calculate it.

An adult's own `Today` also has `ahead: { tomorrow, later, no_date }`, each a list of `{ id, name, picture, date, repeat, once, part }`. None of them is in `items`. `tomorrow` includes repeating tasks due tomorrow that are not on today. An adult can mark a one-time task from `ahead` before its day when `part` is not null; it then counts on the day it was ticked. An overdue one-time item in `items` carries `overdue_since`. A child's `Today` has neither `ahead` nor this early tick.

An item, or an item in `ahead`, whose task follows one in Vikunja carries `from`, such as `"Vikunja, Home"`. The login-free board never does.

`week` holds seven `{ day, items }` rows starting today. The record's `tasks` hold `{ id, name, picture, habit, streak, cells }`; each cell has `{ day, state, parts, pardon? }`. States are `done`, `not_done`, `pardoned`, `sent_back`, `not_due`. Parts contain effective step states and the send-back note. Not-due cells have empty parts. Current-day open work is `not_done`, with no overdue label.

## Task input

`{ name, picture?, parts?, rule?, who?, mode?, steps?, habit?, worth?, start_person? }`.

- `name`: 1–120 characters; picture defaults by keyword with an emoji fallback.
- `parts`: bitmask morning=1, afternoon=2, evening=4; zero means `anytime`.
- `rule`: plain words or a validated `TaskRule` from `shared/tasks-words.ts`. Default `every day`. Daily interval, weekly weekdays/interval, monthly day or ordinal weekday/interval, optional end date, and once with an optional date are supported. `no date` (`{ freq: 'once', someday: true }`) is a one-time task that is never due until it is given a day. Weekly intervals use Monday-based weeks. Monthly day 31 falls to the last day of short months.
- `who`: ordered unique family person IDs; empty stays on the parent page only.
- `mode`: `each` (default) or `turns`. One turn covers all parts of a due day. `start_person` names the first person. A roster edit reanchors today, retaining today's due person if still on the roster. On a non-due day it advances past the last served turn, so that person does not get the next due day again. Before the first due day the chosen starting person remains first; if the old person was removed, the new roster's first person starts.
- `steps`: ordered strings, or existing `{ id, name }` objects to preserve identity while editing. Maximum 30; no nesting. A step ID returned by the server is sent to `/steps`.
- `habit`: boolean; once cannot be a habit.
- `worth`: optional nonnegative stored number. It is exported and withheld from all API payloads.

The saved task returns all fields except `worth`, plus `id`, `anchor`, `turn_anchor`, `turn_offset`, `archived_at`, `created_at`. Schedule and roster edits are day-effective; each ledger event also names its exact definition version so same-day edits cannot reinterpret a completed one-off or erase an archived day's record. An interval's anchor survives name/parts/steps edits and equivalent structured rules with a different property or weekday order.

## Kitchen wall

The existing LAN-only panel boundary applies to `/api/panel/m/tasks`. No cookie is issued.

| Method and path | Behavior |
|---|---|
| `GET /today` | Board `{ day, current_part, lists }`, six member lists, each `{ id, name, glyph, items }` |
| `POST /open` | `{ user_id, pin }` → `{ state: 'open', wall_session, expires_in: 60, parent, user_id }`, or `{ state: 'wrong_pin' | 'wait', wait_seconds }` |
| `POST /tick` | No session: `{ task_id, user_id, day, part, done }` ticks or resets a whole task and answers the board. Only straight from `BURROW_WALL_NETS` (404 elsewhere, and through any proxy); `GET /api/panel` carries `taps: true` to a caller it would accept, and only while the house settings are kids off and PIN off (403 otherwise). The tick counts as the named person's; its audit row is anonymous and carries `pin: 'off'` |
| `GET /list` | Opened person's `Today` plus `parent` |
| `POST /touch` | Refreshes server idle expiry; `{ expires_in: 60 }` |
| `DELETE /close` | Revokes the wall session |
| Other Tasks paths | Same routes and inputs as above; child session restricted to its own reads/marks/steps/narration, parent session opens editing controls |

Hold `wall_session` only in page memory and send it in `X-Burrow-Wall-Session`. The database holds its hash and expires it after 60 seconds of inactivity. Only human-input `/touch` keepalives and non-GET actions renew it; reads, including `/list` polling and audio fetches, never extend the deadline. The client coalesces keepalives to at most one per 10 seconds of input, and `/touch` writes no audit row. A parent PIN may open any girl's list; tick requests should carry that girl's `user_id` in parent mode. The audit names the parent actor and records `for`. Changing a PIN revokes that person's sessions; disabling or demoting a parent closes the existing parent session. Different people require different PINs, so a child's PIN cannot match a parent PIN.

Board items replace `streak` with `flame: boolean`. The board keeps the current part first, including its completed rows; a personal list places unfinished work before its done fold. No board payload contains streak numbers, totals across sisters, ranks or percentages. Wall narration returns a wall audio URL that also requires the session header. Playback must fetch that URL with the header and play the resulting blob; an `<audio src>` cannot send the header itself.

Wrong-PIN attempts count against the target and every parent PIN candidate. Three misses impose a ten-second wait across every list that can use that candidate PIN. A successful child PIN clears only that child's budget, so it cannot reset a parent's failed guesses. Attempts already awaiting password verification still obey a wait imposed by other completed attempts.

## Durable files

`tasks/list.md` is the readable list. `tasks/tasks.json`, `versions.json`, `ledger.json`, `pardons.json`, `people.json`, `state.json` preserve the complete definitions, ordered decisions (including `version_seq`), pardons, read-aloud preferences and first-boot marker. Historical identities survive a later guest demotion; runtime routes still refuse that guest. PIN hashes, wall sessions and PIN waits never export. Audio uses the existing local narration cache and monthly spending cap, outside the export. The module owns its restore and rejects malformed/incomplete rows atomically, including populated tasks with a missing first-boot marker.
