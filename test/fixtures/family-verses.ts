import type { VerseExtras } from '../../server/modules/scriptorium/generate.ts';

/**
 * TWO REAL VERSES, copied verbatim out of the family's own export.
 *
 * Source: `export/scriptorium/family-verses.md` as it stood on 2026-09-11 — the
 * SECOND note under each heading, which is the live Illuminator-prepared twin
 * carrying both the pre-8/24 fat rungs and the deep ladder appended behind
 * them. The masks are that note's base64url `masks:` payload decoded, unedited.
 *
 * Fixtures sampled from real geometry rather than authored from a spec, because
 * authoring them from the spec is how five blockers shipped green three times on
 * the script/board sync. Hebrews 1:3-4 in particular could not be invented: two
 * verses of very different lengths (44 words and 18) mean a mask's difficulty
 * depends on WHICH verse it sits in, its sixteen rungs are badly out of order,
 * and two of them land on exactly the same difficulty.
 */

export type VerseFixture = {
  kind: 'verse';
  reference: string;
  text: string;
  masks: number[][];
  extras: VerseExtras;
};

/** 17 words, one verse, eight masks. */
export const ONE_CORINTHIANS_10_31: VerseFixture = {
  kind: 'verse',
  reference: '1 Corinthians 10:31',
  text:
    'Whether therefore ye eat or drink, or whatsoever ye do, do all to the glory of God.',
  masks: [
    [1, 5, 7, 9, 14],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16],
    [5],
    [5, 14],
    [1, 5, 14],
    [1, 5, 7, 14],
    [8, 9, 10, 11, 12, 13, 14, 15, 16],
    [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  ],
  extras: {
    fl: [
      { label: 'v31', letters: 'W t y e o d, o w y d, d a t t g o G.', verse: 31 },
    ],
    chain: [],
    scr: [
      {
        verse: 31,
        slips: [
          'Whether',
          'do all to the glory of God.',
          'or drink,',
          'or whatsoever ye do,',
          'therefore ye eat',
        ],
      },
    ],
  },
};

/** 62 words over two verses (v3 is 44 words, v4 is 18), sixteen masks. */
export const HEBREWS_1_3_4: VerseFixture = {
  kind: 'verse',
  reference: 'Hebrews 1:3-4',
  text:
    'Who being the brightness of his glory, and the express image of his person, and upholding all things by the word of his power, when he had by himself purged our sins, he sat down on the right hand of the Majesty on high; Being made so much better than the angels, as he hath by inheritance obtained a more excellent name.',
  masks: [
    [3, 11, 15, 20, 26, 28, 31, 37, 43],
    [3, 6, 11, 12, 15, 18, 20, 23, 26, 27, 28, 31, 37, 43],
    [0, 3, 4, 6, 8, 11, 12, 15, 17, 18, 20, 23, 26, 27, 28, 29, 30, 31, 34, 37, 38, 41, 42, 43],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 18, 20, 22, 23, 26, 27, 28, 29, 30, 31, 34, 35, 37, 38, 39, 41, 42, 43],
    [44, 47, 50, 61],
    [44, 45, 47, 50, 56, 61],
    [44, 45, 47, 48, 50, 53, 56, 58, 59, 61],
    [44, 45, 46, 47, 48, 50, 52, 53, 55, 56, 58, 59, 60, 61],
    [26],
    [26, 43],
    [3, 26, 43],
    [33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43],
    [22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43],
    [50],
    [50, 61],
    [48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61],
  ],
  extras: {
    fl: [
      { label: 'v3', letters: 'W b t b o h g, a t e i o h p, a u a t b t w o h p, w h h b h p o s, h s d o t r h o t M o h;', verse: 3 },
      { label: 'v4', letters: 'B m s m b t t a, a h h b i o a m e n.', verse: 4 },
    ],
    chain: [
      { from: 3, to: 4, tail: 'the right hand of the Majesty on high;' },
    ],
    scr: [
      {
        verse: 3,
        slips: [
          'Who being the brightness of his glory,',
          'and upholding all things by the word of his power, when he had by himself purged',
          'and the express image of his person,',
          'our sins,',
          'he sat down on the right hand of the Majesty on high;',
        ],
      },
    ],
  },
};

export const REAL_VERSES: VerseFixture[] = [ONE_CORINTHIANS_10_31, HEBREWS_1_3_4];

/** The note row shape the ladder reads, with masks and extras as stored. */
export function noteRowFor(fixture: VerseFixture): {
  kind: 'verse';
  reference: string;
  text: string;
  masks: string;
  extras: string;
} {
  return {
    kind: 'verse',
    reference: fixture.reference,
    text: fixture.text,
    masks: JSON.stringify(fixture.masks),
    extras: JSON.stringify(fixture.extras),
  };
}
