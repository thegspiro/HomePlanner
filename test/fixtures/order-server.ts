import type { DB } from '../../server/db.ts';
import { addMember, saveNote, setPrefs, upsertDeck } from '../../server/modules/scriptorium/index.ts';
import { userId } from '../../server/seed.ts';

export const DAY_ONE = new Date('2026-09-28T17:00:00.000Z');
export const DAY_TWO = new Date('2026-09-29T17:00:00.000Z');
export const STANZAS = [
  "She walks in beauty, like the night\nOf cloudless climes and starry skies;\nAnd all that's best of dark and bright\nMeet in her aspect and her eyes;\nThus mellowed to that tender light\nWhich heaven to gaudy day denies.",
  "One shade the more, one ray the less,\nHad half impaired the nameless grace\nWhich waves in every raven tress,\nOr softly lightens o'er her face;\nWhere thoughts serenely sweet express,\nHow pure, how dear their dwelling-place.",
  "And on that cheek, and o'er that brow,\nSo soft, so calm, yet eloquent,\nThe smiles that win, the tints that glow,\nBut tell of days in goodness spent,\nA mind at peace with all below,\nA heart whose love is innocent!",
];

export function recitation(db: DB, person = userId('Maya')) {
  const deck = upsertDeck(db, 'Order-server rehearsal fixture');
  addMember(db, deck, person);
  const notes = STANZAS.map((text, sort) => saveNote(db, deck, {
    kind: 'verse', text, sort, reference: `She Walks in Beauty · stanza ${sort + 1}`,
  }, { id: `note_order_${sort}` }));
  return { deck, notes, me: person };
}

/** Two ordinary decks, deterministic ids: the family's verse wins the sort tie. */
export function ordinaryFixture(db: DB) {
  const s = recitation(db);
  const family = upsertDeck(db, 'Family');
  addMember(db, family, s.me);
  const f = saveNote(db, family, {
    kind: 'verse', text: 'In the beginning God created the heaven and the earth.',
    reference: 'Genesis 1:1', sort: 0,
  }, { id: 'note_aaa_family' });
  setPrefs(db, s.me, { new_verses_per_day: 1, max_reviews_per_day: 200 });
  return { ...s, family, f };
}
