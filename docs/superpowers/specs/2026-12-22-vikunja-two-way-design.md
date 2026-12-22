# Vikunja for two people, and a daily list that stays short

Status: approved by Gabriel 2026-12-22 (mockup, plus tomorrow on the printed slip)

## Intent

Two adults each keep tasks in Vikunja. The Burrow should show each person their own, and either app should be able to
finish, rename or move a task. Long-term tasks and tasks with no date must not pile up on the day.

## Goals

1. **A short day.** Today holds what is due today or overdue. Tomorrow, Later and No date are groups under it on the
   Tasks page. The wall shows today only. The slip shows today, then a short Tomorrow list.
2. **Two connections.** Each adult has one Vikunja connection of their own: address, API token, the projects that show,
   and the project their new Burrow tasks go to. Set up on the Connections page, no restart.
3. **Two-way sync.** Tasks made on either side appear on the other. A tick, a name or a date changed on one side
   reaches the other.

## Non-goals

- Labels, priorities, descriptions, comments, attachments and subtasks. They stay in Vikunja, untouched.
- Webhooks. The Burrow asks on a timer, so Vikunja never needs to reach the house.
- Vikunja older than 2.4.0. It has no `/api/v2` (https://vikunja.io/docs/api-v2), and v1 is frozen.

## Anti-goals

- A token readable back from a page, an API answer, the audit log, a server log, an error or an export.
- A task lost because a server was off, a token was refused or a project stopped being shared.
- A project that was not ticked showing its tasks anywhere, the wall above all.
- Kids on, or a child's list, changing in any way.

## Approaches

- **Show Vikunja only (one copy).** Simplest, but Burrow tasks never reach Vikunja. Not picked.
- **Read only.** Safest, but nothing can be finished here. Not picked.
- **Full two-way.** Picked. Each linked task has one row that remembers both ids and what both sides last agreed on, so
  a change is the side that differs from it, and a change on both sides goes to the newest.

## The day's groups

| Group | Holds |
|---|---|
| Today | Due today, or overdue ("From Sunday") |
| Tomorrow | One-time tasks dated tomorrow, and repeating tasks due tomorrow that are not on today |
| Later | One-time tasks dated after tomorrow, soonest first |
| No date | One-time tasks marked No date |

- No date is a new choice for a one-time task: `{ freq: 'once', someday: true }`. It needs no schema change.
- A one-time task saved without a date keeps its old meaning: on today until it is done.
- A one-time task in any group can be ticked early, or moved with Today, Tomorrow or Pick a date.
- The groups are for adults' own lists. A child's list and its answers are unchanged.

## Sync rules

- **From Vikunja:** open tasks in the ticked projects. A task assigned to people shows only for a connected person among
  them; an unassigned one shows for each connected person who ticked that project. In a project both share, one task is
  one Burrow task, and either person finishing it finishes it.
- **To Vikunja:** a Burrow task goes to the project its person chose. A task each does is one copy each; a turn goes to
  whoever's turn it is. A repeating task is one Vikunja task whose date moves on when it is done. Parts of a day are one
  task there; finishing it finishes the parts. Points, streaks and steps stay here, and a tick there still counts.
- **Conflicts:** the newest change wins, field by field.
- **Deleting:** archived here goes to Vikunja's trash; deleted there is archived here. A task counts as deleted only when
  Vikunja answers 404 for it while its project still answers.
- **Offline:** changes wait and are sent when Vikunja is back. A refused token stops that connection only.
- **Removing a connection** stops the sync and deletes nothing on either side.
- Tasks another module keeps (the Remembrall review) are not sent.

## Delivery

Four pull requests: the day's groups and the slip; the connections; from Vikunja; to Vikunja.
