# Coding standards (read by reviewers)

Lines added after a review found the mistake in this repo. Each names what to check and why.

- **A committed test that reads `export/` asserts only what holds for ANY future nightly export.**
  `export/` is rewritten on `main` every night at 03:40 and the clean check runs before every deploy, so a count, a
  digest, or a fact about one person's live queue read from it fails the clean check the first
  evening the family uses the app, and nothing may deploy until it is fixed. Compare relations (before vs
  after, every table except the one under test), never literals. (Phase 37, three review rounds.)
- **A rehearsal fixture never uses a name the family will really create.** A fixture deck called
  `Recitation` collided with the real `recitation` deck (deterministic id `did('deck', slug)`) the
  night it was loaded. Name fixtures so no Keeper would ever type them. (Phase 37.)
- **A real-data equality test that passes on the target by design says so in the build report**,
  or the merge gate's teeth check refuses it. (Phase 37.)
- **Meaning never rides on colour alone.** A switch's on/off, a status, a waiting state: say it in
  words or a symbol as well. (Phase 37, the Learn-in-order switch.)
