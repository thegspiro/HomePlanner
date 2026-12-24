# What we memorize: design

Approved on 2026-12-24 from a mockup.

**Why.** The Remembrall and the wall's "This week" card are built around Bible
verses. The house wants to keep them and be able to swap in something else, all at
once: poems and famous lines first, and sets of the house's own later.

**What.** Every deck belongs to a set. The Keeper's Desk, House tab, picks one set
or all of them. Only decks of a set in use reach practice, the wall, the daily
task and the counts. The shipped state is "Bible verses", unchanged.

- Two sets ship: `verses` and `poems`. The 12 poems are written to a deck the
  first time the set is picked, so a house that never switches stores nothing.
- "Add a set" takes a name and the word for one piece, and makes its deck. Those
  who study a deck already are put on it.
- Leaving a set stamps `paused_at`. Coming back moves its due dates on by the time
  it was away, so nothing is overdue that was not overdue then.
- With all sets in use, the wall's card takes a different set each week.
- Labels come from the set: "Your verses" or "Your lines". A deck made from the
  shelf joins the set in use, or the one chosen while all are.
- A piece that is not scripture is named "Title · Author". The Illuminator takes its
  pasted words, as it cannot look them up. Only questions and the picture can be
  set aside there, because the verse-by-verse cards need the Bible text.

**Storage.** `scriptorium/015_memory_sets.sql` adds `memory_sets` and
`decks.set_id` (default `verses`). Nothing is dropped. The export writes
`scriptorium/sets.json` only once something differs from the shipped state.

**Out of scope.** The dormant second card store (`study/`) keeps its own decks. If
a house is on it, the setting is not offered.

**Approaches.** Sets own decks (chosen: one place to filter, progress stays put).
A tag on each card (every query and screen has to know it). Swapping the content
of one deck (loses the schedules, which hang from the notes).

**Rollback.** Pick "Bible verses", then run the older version: it ignores the new
table and column. Its shelf then lists every deck, poems included.
