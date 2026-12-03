# The Burrow

A locally hosted family operating system. Its words for the family's durable record and how it survives the app.

## Language

### Features (The 8 Starter Modules)

**Module**:
One family feature (`scriptorium`, `owlery`, `grocery`, `calendar`, `music`, `pensieve`, `tasks`, `map`), owning its own shared content and each person's interaction with it.
_Avoid_: app, plugin, section

**The Remembrall** (`scriptorium`):
The scripture-, quote-, and catechism-memory module; every person keeps their own FSRS-6.0 schedule over the shared verses and cards. It studies the way Anki does, by design: Anki's deck list, study screen, words, and scheduling, in The Burrow's look.
_Avoid_: scriptorium (its machine name only), flashcards

**Deck**:
A named set of cards the family shares, such as Family Verses or Catechism, carrying study options (new cards a day, reviews a day, learning steps). A person studies the decks they are a member of; their deck list shows each with its New, Learn, and Due numbers.
_Avoid_: course, set, collection

**Card**:
One prompt and its answer that a person studies on its own: the front, Show Answer, the back, then Again, Hard, Good, or Easy. Shared by the family; each person keeps an independent schedule for it.
_Avoid_: flashcard, item, level

**Pile**:
All the cards of one verse in its deck, in their order: single words hidden, then phrases, then the whole verse from its reference, then the verse back to its reference, then meaning cards. Adding a verse builds a pile for a parent to check before it is saved.
_Avoid_: ladder, lesson, set

**Meaning card**:
A card that asks what a verse means, in a parent's words. The Burrow may draft one; nobody studies it until a parent has read and approved it.
_Avoid_: question note, quiz, comprehension check

**The Owlery** (`owlery`):
The family mail and kitchen wall Note Board module (`owlery_letters`, `owlery_note_sheets`). Delivery is known; reading is private.

**Groceries & Dinner** (`grocery`):
The shared household shopping list (`grocery_items`) and daily dinner line (`grocery_dinners`).

**The Calendar** (`calendar`):
The shared household schedule (`calendar_events`) and countdowns (`calendar_countdowns`, `calendar_countdown_hidden`).

**Music** (`music`):
Shared household favorite tracks and playlists (`music_hearts`) and per-person default room speakers (`music_home_speakers`).

**Pensieve & The Daily Burrow** (`pensieve`):
On-This-Day family photo memories, face rings (`pensieve_faces`), and the moving-photo broadsheet front page on the kitchen wall.

**The Marauder's Map** (`map`):
The two-floor etched-ink architectural house map (`map_entities`, `map_spells`), room candles, timers, and header weather.

### Tasks & Burrow Koin (`tasks`)

**Task**:
A shared piece of family work (`tasks_tasks`), assigned to one or more people with a schedule and optional steps.
_Avoid_: chore, job

**Occurrence**:
One person's task on one due day and one part of that day. Several parts share one day's habit result.

**Mark**:
A dated decision (`tasks_events`) that an occurrence or one of its steps is done or undone. A correction preserves the earlier decision.
_Avoid_: score

**Burrow Koin**:
The household's configurable append-only reward currency ledger (`tasks_koin`). Every earn, hold, spend, give, or take is an immutable row; a child's balance is `SUM(amount)` over their rows.

**Pardon**:
A parent's dated forgiveness (`tasks_pardons`) of a missed due day so that the person's habit streak continues.

**Send-back**:
A parent's dated request to redo an occurrence or a named step, optionally with a short note.

**Part of day**:
Morning, afternoon, or evening. A task without a part is available any time that day.

**Take turns**:
One person does each due day's task, following the parent's chosen roster order.
_Avoid_: shared check

**Each does it**:
Every assigned person does the task independently and keeps their own marks and habit streak.

**Wall session**:
The brief period after a person enters their PIN when the kitchen wall can act as them.

### The durable record

**Export**:
The set of plain files, readable by a person without the app, that holds everything the family would want to keep if The Burrow stopped running.
_Avoid_: backup, dump, snapshot

**Snapshot**:
A verified copy of the live database file, taken while the server runs.
_Avoid_: backup, export

**Restore**:
Rebuilding a working Burrow database from an export alone.
_Avoid_: import, recovery, reload

**Round trip**:
Restoring an export and exporting the result again; the export survives when the second export is byte-identical to the first.
_Avoid_: re-export, regeneration

**Golden export**:
The family's most recent real export, used as the reference a round trip must reproduce.
_Avoid_: fixture, sample export

**Restore drill**:
A rehearsal that restores an export into a throwaway database and proves nothing was lost against the live one.
_Avoid_: restore test, recovery check
