# Tasks screens

The Tasks UI reads the server's due membership, turns, day, parts, marks, steps, notes and streaks. It computes no schedules or streaks. It groups the supplied items in the approved part order and counts only a person's own remaining checkable items. The approved reference is `design/tasks-wall-mockup.html`; the server contract is [TASKS-API.md](TASKS-API.md).

| Reference state | App entry |
|---|---|
| `rest` | `/panel/tasks`: six equal-height read-only lists filling the wall, grouped by part, with own left/today counts and completed rows last. `/panel` has a non-scrolling face/name/left/next summary and an Open board link. |
| `pin` | Tap a girl's face on either wall board. The parent faces ask for a parent PIN and open the family editor. |
| `open&who=nora` | Tap Nora's face and enter her PIN. A parent PIN also opens her list, with Change family lists available. |
| `phone-girl` | `/tasks` while signed in as that person. Home `/` includes the same Yours today list. |
| `phone-parent` | `/tasks/keeper` as a parent; also Keeper desk → Tasks. Pick the person, then any day in the seven-day strip. |
| `phone-add` | Parent page → Add a task. Name, picture, people, each/turns, recurrence, parts, steps and habit are editable. Tap a task to change or archive it. Unassigned and other tasks are in the settings fold. |
| `phone-record` | Parent page → See the last two weeks. Tap ×/↩ to pardon, P to undo, or ✓ to send back a completed part. |

All screens use the app's selected theme, including Halloween. The mockup's `state` and `theme` query parameters belong to the reference file; they do not bypass authentication or PIN entry in the app. Select a theme through the existing family settings.

The personal list shows Up next, Still to do and Done today (closed initially), with a weekday/own-left subtitle. Parts display current first, later parts, any time, then earlier parts. A flame and number appear only for a positive streak. Tick/untick controls and steps use the returned state; pictures play Dad's cached narration when that person's Read it out loud preference is enabled. Private audio is fetched with the ordinary session or the in-memory wall header, then played from an object URL. If a phone blocks playback after asynchronous preparation, the ready player is retained and a message asks for another picture tap; that tap plays immediately without another generation or fetch. Closing, locking or leaving the screen stops playback, aborts an unfinished audio fetch and revokes the URL. A missing voice/configuration or cap refusal is shown as a status message.

Wall sessions stay in component memory, never browser storage or a cookie. Pointer, touch-move/end, wheel and keyboard input reset a 60-second client deadline and touch the server session. Scroll-position events and data refreshes do not reset that deadline, so a layout adjustment cannot keep a list open. Visibility/pageshow checks catch an expired deadline after a suspended browser. Closing discards the token and asks the server to revoke it; late responses cannot reopen a closed list. A parent can add/edit through the same editor after a parent PIN.

A new task defaults to the chosen person, every day, any time. After typing the name, Save is the only required tap. The default picture follows the name unless explicitly chosen. Existing step IDs and an unchanged rotation survive edits; new steps are sent as names so the server creates their IDs. Read-aloud is a separate preference for the selected person's whole list.

The parent list has one row per task and combines parts in chronological words (Morning + Evening). Its day chips show weekday, date and the number of distinct tasks due, on separate lines. A chevron opens the task sheet, where each due part has tick/untick and per-part send-back controls, with an optional note/step. Send back on a fully finished parent row is one tap and reopens every displayed part; the existing per-part API writes remain separate. The record's five states have different symbols and words. Its day controls stay touch sized, so the fourteen columns scroll sideways on a phone. Own left/today and due counts are allowed by the fix-round brief; household totals, comparisons and ranking remain absent. The public flame has no number. Done uses a filled box, check and strike.

Automated evidence covers static renderings over real payloads, editor/API compatibility, the idle deadline, audio cleanup, token-only styles and declared text-token contrast. Browser interaction, actual contrast after the cascade, overflow, panel height, exact mockup geometry, audible playback and principal approval remain separate device-verification gates. No screenshot or live-device claim is made by these tests.
