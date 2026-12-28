# Print the grocery list: design

Approved by Gabriel on 2026-12-28, from a mockup.

**Why.** The grocery list lives on a screen. It should go to the store on paper, from
the receipt printer that prints the daily slips.

**What.**

- The wall's Print button asks **Print what?** and offers the grocery list after the people,
  with how many items it holds. An empty list is shown but cannot be tapped.
- The Groceries page has **Print the list** over the list while something is on it.
- The slip: a box to tick by each thing still needed, in the list's order, with its
  quantity or note. Printing changes nothing on the list.

**Rules.**

- The list is read when the printer takes the slip, not when it was asked for.
- One grocery slip waits at a time. A second ask, from the wall or a phone, is that one.
- The wall's route answers `BURROW_WALL_NETS` only, as all wall printing does. The
  phone's needs someone signed in, or an agent with `grocery:write`.

**Data.** Core migration 021 rebuilds the transient `print_jobs` queue, rows kept, for a
job that names nobody (`grocery`, `user_id` null). The Pi's print agent does not change.

**Approaches.** A job for the house (chosen: it goes through the queue the printer already
reads). A job in the asker's name (the wall does not know who asks). Printing the web page
from a browser (needs a printer set up on each phone, and not this one).

**Not chosen.** A Groceries section on each person's morning slip.
