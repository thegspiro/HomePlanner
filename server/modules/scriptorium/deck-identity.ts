import { did, slugify } from '../../lib/ids.ts';

/**
 * A deck's slug and id, both derived from its name.
 *
 * Different names can share them (`Café` and `Cafe`, `ひらがな 1` and
 * `カタカナ 1`, a name typed as another deck's hashed slug), so every writer
 * checks the id before it takes it. Restore's pre-check derives ids here too.
 *
 * Its own file, importing nothing but ids, so the pre-check can load it
 * without pulling in the module registry (whose import cycle crashes a
 * process that loads the pre-check first).
 */
export function deckIdentity(name: string): { slug: string; id: string } {
  const slug = slugify(name) || did('deck', name).replace('_', '-');
  return { slug, id: did('deck', slug) };
}
