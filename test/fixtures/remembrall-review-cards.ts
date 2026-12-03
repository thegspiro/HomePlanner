import type { QueueCard, RenderedCard } from '../../client/src/api.ts';

/**
 * The two rungs the work surface has to survive, as the REAL renderer emits
 * them — not authored from the spec.
 *
 * Provenance: `renderCard(noteRowFor(HEBREWS_1_3_4), 'read')` and
 * `renderCard(…, 'cloze:8')`, where `HEBREWS_1_3_4` is the family's own note
 * copied verbatim out of `export/scriptorium/family-verses.md`. The copy below
 * is frozen so the BROWSER fixture can be bundled without dragging the server's
 * ESV corpus (and `node:fs`) into a browser bundle; `remembrall-verse-ui.test.ts`
 * re-derives both from the renderer and asserts this copy still matches, so it
 * cannot drift silently.
 *
 * Hebrews 1:3-4 is the deliberate choice: at 62 words it is the longest thing
 * the family memorises, so it is the case that overflows a 390px phone if
 * anything will.
 */
const HEBREWS_TEXT =
  'Who being the brightness of his glory, and the express image of his person, ' +
  'and upholding all things by the word of his power, when he had by himself ' +
  'purged our sins, he sat down on the right hand of the Majesty on high; Being ' +
  'made so much better than the angels, as he hath by inheritance obtained a ' +
  'more excellent name.';

export const READ_RENDER: RenderedCard = {
  prompt: HEBREWS_TEXT,
  answer: HEBREWS_TEXT,
  caption: 'Hebrews 1:3-4',
  hidden: [],
  mode: 'read',
  media: {},
};

export const CLOZE_RENDER: RenderedCard = {
  prompt:
    'Who being the brightness of his glory, and the express image of his ' +
    'person, and upholding all things by the word of his power, when he had by ' +
    'himself purged our sins, he sat down on the right hand of the Majesty on ' +
    'high; ———— ———— ———— ———— ———— than ———— angels, ———— ———— hath ———— ' +
    '———— obtained ———— ———— ———— ————.',
  answer: HEBREWS_TEXT,
  caption: 'Hebrews 1:3-4',
  hidden: [
    'Being', 'made', 'so', 'much', 'better', 'the', 'as', 'he',
    'by', 'inheritance', 'a', 'more', 'excellent', 'name.',
  ],
  mode: 'cloze',
  media: {},
};

const PREVIEWS = { again: '1m', hard: '6m', good: '10m', easy: '4d' } as const;

/** The bottom rung: read it whole, one button, no grades. */
export const READ_CARD: QueueCard = {
  card_id: 'card_r2t_hebrews-1-3-4',
  note_id: 'note_hebrews-1-3-4',
  template: 'read',
  deck: 'Family Verses',
  state: 0,
  reps: 0,
  leech: false,
  render: READ_RENDER,
  previews: { ...PREVIEWS },
  kind: 'verse',
  level: 0,
  max_level: 9,
};

/** A blank rung of the same verse: reveal, then the four grades. */
export const CLOZE_CARD: QueueCard = {
  ...READ_CARD,
  card_id: 'card_cloze8_hebrews-1-3-4',
  template: 'cloze:8',
  state: 1,
  reps: 3,
  render: CLOZE_RENDER,
  level: 3,
  max_level: 9,
};

/** A card-path prompt, which has no ladder at all. */
export const PLAIN_CARD: QueueCard = {
  ...CLOZE_CARD,
  card_id: 'card_basic_catechism-1',
  note_id: 'note_catechism-1',
  template: 'basic',
  deck: 'Catechism',
  kind: 'card',
  level: 0,
  max_level: 0,
};
