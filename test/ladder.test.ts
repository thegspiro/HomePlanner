import { describe, expect, test } from 'bun:test';
import {
  bandOf,
  gateStatus,
  hiddenFraction,
  passageKey,
  type LadderBand,
  type LadderCard,
  type LadderNote,
  type LadderReviewState,
} from '../server/modules/scriptorium/ladder.ts';
import { templatesFor } from '../server/modules/scriptorium/content.ts';
import { resolvePassage } from '../server/modules/scriptorium/esv.ts';

const VERSE: LadderNote = {
  id: 'note_psalm_23',
  deck_id: 'deck_family',
  kind: 'verse',
  reference: 'Psalm 23',
  text: 'The Lord is my shepherd I shall not want',
  masks: JSON.stringify([[1, 2], [1, 2, 3, 4]]),
  passage_has_verse: true,
};

function note(overrides: Partial<LadderNote> = {}): LadderNote {
  return { ...VERSE, ...overrides };
}

function card(
  cardId: string,
  template: string,
  cardNote: LadderNote = VERSE,
): LadderCard {
  return { card_id: cardId, template, note: cardNote };
}

function state(
  cardId: string,
  reviewState: number,
  scheduledDays: number,
  leech?: number,
): LadderReviewState {
  return {
    card_id: cardId,
    state: reviewState,
    scheduled_days: scheduledDays,
    ...(leech === undefined ? {} : { leech }),
  };
}

describe('ladder bands', () => {
  test('every current template family maps to exactly one ratified band', () => {
    const lightVerse = note({ masks: JSON.stringify([[0, 1], [0, 1, 2, 3]]) });
    const question = note({
      id: 'note_question',
      kind: 'basic',
      text: 'Who is the shepherd?',
      masks: null,
      passage_has_verse: true,
    });
    const standaloneBasic = note({
      id: 'note_basic',
      kind: 'basic',
      reference: null,
      text: 'Question',
      masks: null,
      passage_has_verse: false,
    });
    const standaloneReversed = note({
      id: 'note_basic_reversed',
      kind: 'basic_reversed',
      reference: null,
      text: 'Question',
      masks: null,
      passage_has_verse: false,
    });
    const authoredCloze = note({
      id: 'note_authored_cloze',
      kind: 'cloze',
      reference: null,
      text: '{{c1::Every word is authored}}',
      masks: null,
      passage_has_verse: false,
    });

    const cases: Array<{
      template: string;
      note: LadderNote;
      band: LadderBand;
    }> = [
      { template: 'cloze:1', note: lightVerse, band: 1 },
      { template: 'cloze:2', note: lightVerse, band: 2 },
      { template: 'scr:1', note: lightVerse, band: 1 },
      { template: 'fl:1', note: lightVerse, band: 2 },
      { template: 'chain:1', note: lightVerse, band: 2 },
      { template: 'ref2text', note: lightVerse, band: 3 },
      { template: 'text2ref', note: lightVerse, band: 3 },
      { template: 'illum', note: lightVerse, band: 3 },
      { template: 'basic', note: question, band: 1 },
      { template: 'basic', note: standaloneBasic, band: 3 },
      { template: 'basic', note: standaloneReversed, band: 3 },
      { template: 'basic_rev', note: standaloneReversed, band: 3 },
      { template: 'cloze:1', note: authoredCloze, band: 1 },
    ];

    expect(
      cases.map(({ template, note: cardNote }) =>
        bandOf({ template }, cardNote),
      ),
    ).toEqual(cases.map(({ band }) => band));
  });

  test('the hidden-fraction boundary belongs to L1 at exactly one third', () => {
    const boundary = note({
      text: 'one two three four five six',
      masks: JSON.stringify([[0, 1], [0, 1, 2]]),
    });

    expect(hiddenFraction({ template: 'cloze:1' }, boundary)).toBe(1 / 3);
    expect(bandOf({ template: 'cloze:1' }, boundary)).toBe(1);
    expect(hiddenFraction({ template: 'cloze:2' }, boundary)).toBe(1 / 2);
    expect(bandOf({ template: 'cloze:2' }, boundary)).toBe(2);
  });

  test('a multi-verse rung is measured against its containing verse', () => {
    const passage = resolvePassage('Philippians 4:6-7');
    if (passage.kind === 'error') throw new Error(passage.message);
    const verseWords = passage.verses[0]!.text.split(/\s+/).filter(Boolean);
    const passageText = passage.verses.map((verse) => verse.text).join(' ');
    const passageWords = passageText.split(/\s+/).filter(Boolean);
    const hiddenCount = Math.floor(verseWords.length / 3) + 1;
    const masks = [Array.from({ length: hiddenCount }, (_, index) => index)];
    const multiVerse = note({
      reference: passage.canonical,
      text: passageText,
      masks: JSON.stringify(masks),
    });

    expect(hiddenCount / passageWords.length).toBeLessThanOrEqual(1 / 3);
    expect(hiddenCount / verseWords.length).toBeGreaterThan(1 / 3);
    expect(hiddenFraction({ template: 'cloze:1' }, multiVerse)).toBe(
      hiddenCount / verseWords.length,
    );
    expect(bandOf({ template: 'cloze:1' }, multiVerse)).toBe(2);
  });

  test('a non-exact passage falls back deterministically to its whole-note denominator', () => {
    const passage = resolvePassage('Philippians 4:6-7');
    if (passage.kind === 'error') throw new Error(passage.message);
    const exactText = passage.verses.map((verse) => verse.text).join(' ');
    const nonExactText = `${exactText} editorial words`;
    const masks = JSON.stringify([[0, 1, 2]]);
    const nonExact = note({
      reference: passage.canonical,
      text: nonExactText,
      masks,
    });

    expect(hiddenFraction({ template: 'cloze:1' }, nonExact)).toBe(
      3 / nonExactText.split(/\s+/).filter(Boolean).length,
    );
  });

  test('hidden fraction uses the requested mask ordinal and counts distinct in-range words', () => {
    const ordinal = note({
      text: 'one two three four five six',
      masks: JSON.stringify([
        [0],
        [1, 1, -1, 6, 2.5, 5],
      ]),
    });

    expect(hiddenFraction({ template: 'cloze:2' }, ordinal)).toBe(1 / 3);
    expect(hiddenFraction({ template: 'cloze:3' }, ordinal)).toBe(0);
    expect(
      hiddenFraction(
        { template: 'cloze:1' },
        note({ text: '   ', masks: JSON.stringify([[0]]) }),
      ),
    ).toBe(0);
    expect(
      hiddenFraction(
        { template: 'cloze:1' },
        note({ masks: '{not-json' }),
      ),
    ).toBe(0);
    expect(hiddenFraction({ template: 'illum' }, ordinal)).toBe(0);
  });

  test('a basic question is L1 only when its passage group contains a verse', () => {
    const grouped = note({
      id: 'question_grouped',
      kind: 'basic',
      masks: null,
      passage_has_verse: true,
    });
    const ungrouped = note({
      id: 'question_ungrouped',
      kind: 'basic',
      masks: null,
      passage_has_verse: false,
    });

    expect(bandOf({ template: 'basic' }, grouped)).toBe(1);
    expect(bandOf({ template: 'basic' }, ungrouped)).toBe(3);
  });

  test('an authored c0 cloze remains an L1 card through the real template inventory', () => {
    const authored = note({
      id: 'authored_c0',
      kind: 'cloze',
      reference: null,
      text: '{{c0::Zero is a real authored ordinal}}',
      masks: null,
      passage_has_verse: false,
    });
    const templates = templatesFor(authored);

    expect(templates).toEqual(['cloze:0']);
    expect(bandOf({ template: templates[0]! }, authored)).toBe(1);
    expect(() => bandOf({ template: 'cloze:0' }, VERSE)).toThrow(
      'unknown Scriptorium template: cloze:0',
    );
  });

  test('unknown templates fail closed instead of silently entering a band', () => {
    for (const template of [
      'mystery',
      'scr:nope',
      'scr:',
      'fl:0',
      'chain:-1',
      'cloze:nope',
    ]) {
      expect(() => bandOf({ template }, VERSE)).toThrow(
        `unknown Scriptorium template: ${template}`,
      );
    }
  });
});

describe('passage identity', () => {
  test('canonical aliases share a passage within a deck but not across decks', () => {
    const full = note({ reference: 'Psalm 23' });
    const alias = note({ id: 'note_alias', reference: 'Ps 23:1-6' });
    const otherDeck = note({
      id: 'note_other_deck',
      deck_id: 'deck_other',
      reference: 'Ps 23:1-6',
    });

    expect(passageKey(alias)).toBe(passageKey(full));
    expect(passageKey(otherDeck)).not.toBe(passageKey(full));
  });

  test('unparseable references receive a stable normalized fallback', () => {
    expect(passageKey(note({ reference: '  Family   Saying  ' }))).toBe(
      'deck_family|family saying',
    );
  });

  test('empty references and non-verse groups fall back to their own note id', () => {
    expect(passageKey(note({ id: 'empty', reference: '   ' }))).toBe(
      'note:empty',
    );
    expect(passageKey(note({ id: 'null', reference: null }))).toBe(
      'note:null',
    );
    expect(
      passageKey(
        note({
          id: 'standalone',
          kind: 'basic',
          masks: null,
          reference: 'Psalm 23',
          passage_has_verse: false,
        }),
      ),
    ).toBe('note:standalone');
  });
});

describe('passage gate status', () => {
  test('L1 is the base and every below-bar L1 shape blocks L2 in input order', () => {
    const cards = [
      card('missing', 'cloze:1'),
      card('new', 'cloze:1'),
      card('learning', 'cloze:1'),
      card('relearning', 'scr:1'),
      card('review_below', 'cloze:1'),
      card('review_at_bar', 'cloze:1'),
      card('level_2', 'fl:1'),
    ];
    const states = [
      state('new', 0, 20),
      state('learning', 1, 8),
      state('relearning', 3, 8),
      state('review_below', 2, 4, 9),
      state('review_at_bar', 2, 5),
    ];

    expect(gateStatus(cards, states, 5)).toEqual({
      levels: [
        {
          level: 1,
          unlocked: true,
          reason: 'base',
          blocking_cards: [],
        },
        {
          level: 2,
          unlocked: false,
          reason: 'blocked',
          blocking_cards: [
            {
              card_id: 'missing',
              note_id: 'note_psalm_23',
              template: 'cloze:1',
              band: 1,
              state: 0,
              scheduled_days: 0,
              leech: 0,
            },
            {
              card_id: 'new',
              note_id: 'note_psalm_23',
              template: 'cloze:1',
              band: 1,
              state: 0,
              scheduled_days: 20,
              leech: 0,
            },
            {
              card_id: 'learning',
              note_id: 'note_psalm_23',
              template: 'cloze:1',
              band: 1,
              state: 1,
              scheduled_days: 8,
              leech: 0,
            },
            {
              card_id: 'relearning',
              note_id: 'note_psalm_23',
              template: 'scr:1',
              band: 1,
              state: 3,
              scheduled_days: 8,
              leech: 0,
            },
            {
              card_id: 'review_below',
              note_id: 'note_psalm_23',
              template: 'cloze:1',
              band: 1,
              state: 2,
              scheduled_days: 4,
              leech: 9,
            },
          ],
        },
        {
          level: 3,
          unlocked: false,
          reason: 'blocked',
          blocking_cards: [
            {
              card_id: 'level_2',
              note_id: 'note_psalm_23',
              template: 'fl:1',
              band: 2,
              state: 0,
              scheduled_days: 0,
              leech: 0,
            },
          ],
        },
      ],
    });
  });

  test('the exact gate-day threshold unlocks the next level by the bar', () => {
    const cards = [
      card('l1_a', 'cloze:1'),
      card('l1_b', 'scr:1'),
      card('l2', 'fl:1'),
    ];
    const states = [state('l1_a', 2, 5), state('l1_b', 2, 6)];

    expect(gateStatus(cards, states, 5).levels[1]).toEqual({
      level: 2,
      unlocked: true,
      reason: 'bar',
      blocking_cards: [],
    });
  });

  test('a grouped comprehension question never blocks the next level', () => {
    const question = note({
      id: 'question_new',
      kind: 'basic',
      text: 'What comes after prayer?',
      masks: null,
      passage_has_verse: true,
    });
    const cards = [
      card('light_blank', 'cloze:1'),
      card('question', 'basic', question),
      card('level_2', 'fl:1'),
    ];

    expect(gateStatus(cards, [state('light_blank', 2, 5)], 5).levels[1]).toEqual({
      level: 2,
      unlocked: true,
      reason: 'bar',
      blocking_cards: [],
    });
  });

  test('an introduced card ratchets its own level open after the prior band slips', () => {
    const cards = [
      card('l1', 'cloze:1'),
      card('l2', 'fl:1'),
      card('l3', 'ref2text'),
    ];
    const slipped = state('l1', 3, 1);

    expect(gateStatus(cards, [slipped, state('l2', 1, 0)], 5).levels[1]).toEqual({
      level: 2,
      unlocked: true,
      reason: 'ratchet',
      blocking_cards: [],
    });
    expect(
      gateStatus(cards, [slipped, state('l3', 2, 1)], 5).levels[2],
    ).toEqual({
      level: 3,
      unlocked: true,
      reason: 'ratchet',
      blocking_cards: [],
    });
  });

  test('L3 remains blocked while any L2 card is below the bar', () => {
    const cards = [
      card('l1', 'cloze:1'),
      card('l2_ready', 'fl:1'),
      card('l2_low', 'chain:1'),
      card('l3', 'text2ref'),
    ];
    const status = gateStatus(
      cards,
      [
        state('l1', 2, 5),
        state('l2_ready', 2, 5),
        state('l2_low', 2, 4),
      ],
      5,
    );

    expect(status.levels[1]).toMatchObject({
      level: 2,
      unlocked: true,
      reason: 'bar',
    });
    expect(status.levels[2]).toEqual({
      level: 3,
      unlocked: false,
      reason: 'blocked',
      blocking_cards: [
        {
          card_id: 'l2_low',
          note_id: 'note_psalm_23',
          template: 'chain:1',
          band: 2,
          state: 2,
          scheduled_days: 4,
          leech: 0,
        },
      ],
    });
  });

  test('an empty prior band meets the bar vacuously', () => {
    expect(gateStatus([card('l3', 'illum')], [], 5)).toEqual({
      levels: [
        {
          level: 1,
          unlocked: true,
          reason: 'base',
          blocking_cards: [],
        },
        {
          level: 2,
          unlocked: true,
          reason: 'bar',
          blocking_cards: [],
        },
        {
          level: 3,
          unlocked: true,
          reason: 'bar',
          blocking_cards: [],
        },
      ],
    });
  });

  test('gate days must be an integer from 1 through 21', () => {
    for (const invalid of [0, 22, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => gateStatus([], [], invalid)).toThrow(RangeError);
    }
  });

  test('all helpers preserve their inputs', () => {
    const cards = [card('l1', 'cloze:1'), card('l2', 'fl:1')];
    const states = [state('l1', 2, 5, 3)];
    const noteBefore = structuredClone(VERSE);
    const cardsBefore = structuredClone(cards);
    const statesBefore = structuredClone(states);

    hiddenFraction(cards[0]!, VERSE);
    bandOf(cards[0]!, VERSE);
    passageKey(VERSE);
    gateStatus(cards, states, 5);

    expect(VERSE).toEqual(noteBefore);
    expect(cards).toEqual(cardsBefore);
    expect(states).toEqual(statesBefore);
  });
});
