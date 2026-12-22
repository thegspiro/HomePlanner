# Send a note to someone's morning slip: design

Approved by Gabriel on 2026-12-22, from a mockup, together with phone letters.

**Why.** A note written on the kitchen wall is only kept and shown there. It should
reach a person: on paper, at the top of their next daily slip.

**What (update 1, the wall).**

- The note board gets **Send**. It asks who (each person with the time of their next
  slip, or everyone) and sends a copy. The note stays on the wall until cleared.
- The answer offers **Take it back** and **Print it now** (a slip with only the note).
- If someone's slip is off, nothing is sent until the person at the wall picks
  **Keep it** (for the first slip after it is turned on) or **Print it now**.
- The handwriting prints as drawn, in black, above the first section, once.

**Update 2, the phone.** A letter in the Owlery can also print on its reader's next
slip: a tick box under the parchment, off unless ticked. Words print under the writer's name, then the drawing; a voice cannot print. At most 60 lines of a letter print. Characters the printer has no letters for print as ?, and both the composer and the slip say so. The wall's take back and print now never reach a letter. Core migration 018 adds the writer and the words to `print_notes`.

**Rules.**

- Only a *daily* slip carries waiting notes. The wall's Print button and a Keeper's
  test print do not use them up. The Keeper's preview names them.
- A note is printed when the Pi reports its slip printed. A slip offered again carries
  the same notes. A job swept unprinted after two days gives its notes back to the next slip.
- The wall does not know who writes, so the slip says "note from the wall" and when.
- Sending, taking back and printing answer `BURROW_WALL_NETS` only, as printing does.
  A send repeated under the same id is one send. At most 10 notes wait per person.

**Data.** Core migration 016 adds `print_notes` (durable: `printer-notes.json`) and
rebuilds the transient `print_jobs` queue, rows kept, to allow the reason `note`.
The Pi's print agent does not change: it copies bytes to the printer.

**Printing ink.** ESC/POS `GS v 0` raster, 384 dots wide, in short bands. This is the
first graphic the house printer is sent, so it needs one test print on the real one.

**Approaches.** A server-side bitmap (chosen: one place, no browser needed at 3 AM).
The wall uploading a picture (the Pi's browser would decide what prints). Handwriting
to text (unreliable, and loses the drawing).
