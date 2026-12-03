import { parseVerseMasks, type NoteRow } from './content.ts';
import { hiddenFraction } from './ladder.ts';

/**
 * A VERSE is the thing being scheduled. A RUNG is how hard the prompt is.
 *
 * That sentence is the whole design . Today every blank of one verse
 * is its own FSRS card, so a verse Leo has never met is six to nine unknown
 * facts to the scheduler, served back to back — measured on the family's own
 * export: Maya met 2 Cor 5:17 at 1, 2, 3, 4, 5 and 7 blanks inside ninety
 * seconds, and Leo's "eight new cards" on 9/03 were all John 15:5.
 *
 * This file answers one question and holds no state: for a verse note, what is
 * the ORDER of prompts from easiest to hardest, and which card renders each?
 *
 * The order is:
 *
 *   read → scrambles in verse order → clozes → first letters → recite
 *
 * `chain:`, `text2ref` and `illum` remain authoring/preview cards, outside the
 * scheduled ladder. There is no automatic top-rung rotation.
 *
 * Everything here is PURE and DETERMINISTIC — no clock, no database, no random
 * source. The same note and the same cards always produce the same ladder, so a
 * replayed review log lands on the same rung it did the first time.
 */

/** Two clozes this close in difficulty are the same question twice. */
export const RUNG_FRACTION_GAP = 0.04;

export type RungKind = 'read' | 'scr' | 'cloze' | 'fl' | 'ref2text';

export type Rung = {
  /** Position in the ladder. `0` is always the read-through. */
  index: number;
  kind: RungKind;
  /**
   * The card template that renders this rung, or `null` for the read.
   *
   * The read-through is virtual: it shows the passage whole and asks nothing,
   * so no card exists for it and none is minted. A review row for a read is
   * written against the note's `ref2text` card with rating 0 (the design's §F),
   * which is a storage detail of the log and deliberately NOT reflected here —
   * giving the read rung a card id would make two rungs share one card and
   * destroy the card → rung mapping that replaying a legacy log depends on.
   */
  template: string | null;
  card_id: string | null;
  /** Share of the verse hidden at this rung: 0 for the read, 1 for a recital. */
  fraction: number;
  /** What a nine-year-old should read above the prompt. */
  label: string;
};

export type VariantKind = 'chain' | 'text2ref' | 'illum';

export type Variant = {
  kind: VariantKind;
  template: string;
  card_id: string;
  label: string;
};

/**
 * Only the note fields the ladder reads.
 *
 * `extras` is accepted as the raw column so the omission list travels with the
 * note; it is parsed leniently here, because a ladder must still be computable
 * for a note whose reference no longer resolves.
 */
export type LadderOrderNote = Pick<
  NoteRow,
  'kind' | 'reference' | 'text' | 'masks'
> & { extras?: string | null };

export type LadderOrderCard = { card_id: string; template: string };

const CLOZE = /^cloze:([1-9]\d*)$/;
const FL = /^fl:([1-9]\d*)$/;
const SCR = /^scr:([1-9]\d*)$/;
const CHAIN = /^chain:([1-9]\d*)$/;

function ordinalOf(template: string, pattern: RegExp): number | null {
  const match = pattern.exec(template);
  if (!match) return null;
  const ordinal = Number(match[1]);
  return Number.isSafeInteger(ordinal) ? ordinal : null;
}

/**
 * Templates the Illuminator desk deliberately set aside.
 *
 * Parsed by hand rather than through `parseVerseExtras`, which validates the
 * whole prepared payload against a freshly resolved passage and returns null
 * for anything it cannot re-derive. That is the right gate for authoring and
 * the wrong one here: a note whose reference has drifted must still produce a
 * ladder, and its omissions are still the family's stated intent.
 */
function omittedTemplates(note: LadderOrderNote): Set<string> {
  if (!note.extras) return new Set();
  let parsed: unknown;
  try {
    parsed = JSON.parse(note.extras);
  } catch {
    return new Set();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return new Set();
  }
  const omit = (parsed as { omit?: unknown }).omit;
  if (!Array.isArray(omit)) return new Set();
  return new Set(omit.filter((value): value is string => typeof value === 'string'));
}

/** How many words a cloze rung hides — the number the label says out loud. */
export function hiddenWordsFor(note: LadderOrderNote, template: string): number {
  const ordinal = ordinalOf(template, CLOZE);
  if (ordinal === null || note.kind !== 'verse') return 0;
  try {
    return parseVerseMasks(note.masks)[ordinal - 1]?.length ?? 0;
  } catch {
    return 0;
  }
}

function clozeLabel(hidden: number): string {
  return hidden === 1 ? '1 blank' : `${hidden} blanks`;
}

/** Cards that exist, are not set aside, and are not duplicated. */
function usableCards(
  note: LadderOrderNote,
  cards: readonly LadderOrderCard[],
): LadderOrderCard[] {
  const omitted = omittedTemplates(note);
  const seen = new Set<string>();
  // Choose a duplicated template's representative by id, so even malformed
  // inventories retain the same card-to-rung mapping in either input order.
  return [...cards].sort((a, b) => a.card_id < b.card_id ? -1 : a.card_id > b.card_id ? 1 : 0).filter((card) => {
    if (omitted.has(card.template) || seen.has(card.template)) return false;
    seen.add(card.template);
    return true;
  });
}

/**
 * Every rung of one verse, easiest first.
 *
 * A note of any other kind returns an EMPTY ladder — the catechism and the
 * Japanese deck keep the card path exactly as it is, and an empty ladder is how
 * a caller tells the two apart without knowing the note kinds by heart.
 */
export function rungsFor(
  note: LadderOrderNote,
  cards: readonly LadderOrderCard[],
): Rung[] {
  if (note.kind !== 'verse') return [];

  const usable = usableCards(note, cards);

  const clozes = usable
    .flatMap((card) => {
      const ordinal = ordinalOf(card.template, CLOZE);
      if (ordinal === null) return [];
      return [
        {
          card,
          ordinal,
          fraction: hiddenFraction({ template: card.template }, note),
        },
      ];
    })
    // A total order: never the engine's sort stability, which is not a promise
    // this file is allowed to make on someone else's behalf.
    .sort((a, b) => a.fraction - b.fraction || a.ordinal - b.ordinal);

  // Two blanks a hair apart are the same question asked twice, and the whole
  // complaint this design answers is being asked the same question twice.
  const kept: typeof clozes = [];
  for (const cloze of clozes) {
    const previous = kept.at(-1);
    if (previous && cloze.fraction - previous.fraction <= RUNG_FRACTION_GAP) {
      continue;
    }
    kept.push(cloze);
  }

  const firstLetters = usable
    .flatMap((card) => {
      const ordinal = ordinalOf(card.template, FL);
      return ordinal === null ? [] : [{ card, ordinal }];
    })
    .sort((a, b) => a.ordinal - b.ordinal);

  const recital = usable.find((card) => card.template === 'ref2text');
  const scrambles = usable
    .flatMap((card) => {
      const ordinal = ordinalOf(card.template, SCR);
      return ordinal === null ? [] : [{ card, ordinal }];
    })
    .sort((a, b) => a.ordinal - b.ordinal);

  const ordered: Omit<Rung, 'index'>[] = [
    {
      kind: 'read',
      template: null,
      card_id: null,
      fraction: 0,
      label: 'Read it through',
    },
    ...scrambles.map(({ card, ordinal }) => ({
      kind: 'scr' as const,
      template: card.template,
      card_id: card.card_id,
      fraction: 0,
      label: `Put v${ordinal} back in order`,
    })),
    ...kept.map((cloze) => ({
      kind: 'cloze' as const,
      template: cloze.card.template,
      card_id: cloze.card.card_id,
      fraction: cloze.fraction,
      label: clozeLabel(hiddenWordsFor(note, cloze.card.template)),
    })),
    ...firstLetters.map((item) => ({
      kind: 'fl' as const,
      template: item.card.template,
      card_id: item.card.card_id,
      // First letters hide every word; the initials are a cue, not a word left
      // standing. Same for the recital below, which is why the ladder's
      // fractions are non-decreasing all the way to the top.
      fraction: 1,
      label: `First letters · v${item.ordinal}`,
    })),
    ...(recital
      ? [
          {
            kind: 'ref2text' as const,
            template: recital.template,
            card_id: recital.card_id,
            fraction: 1,
            label: 'Say it from the reference',
          },
        ]
      : []),
  ];

  return ordered.map((rung, index) => ({ index, ...rung }));
}

/**
 * Where a cloze card that is NOT a rung lands, for reading the OLD log.
 *
 * The 0.04 collapse drops a blank that asks the same question as the one below
 * it — 418 of the family's 888 cloze cards — and sixty-six answers were given
 * on those cards before any of this existed. Read literally, a Good on one of
 * them names no rung and earns nothing: four verses that are genuinely in
 * flight, Maya's 2 Corinthians 5:21 among them, derive to level 0 and she
 * meets them again as if for the first time.
 *
 * So a dropped card maps to the nearest kept rung AT OR BELOW its difficulty —
 * never above, because the claim a legacy Good supports is "she managed this
 * much", and rounding that upward would credit her with a harder prompt than
 * she ever saw. Returns card ids that are not rungs; a card that IS one is
 * already in the ladder and is deliberately absent here.
 */
export function collapsedRungs(
  note: LadderOrderNote,
  cards: readonly LadderOrderCard[],
): Map<string, number> {
  const out = new Map<string, number>();
  if (note.kind !== 'verse') return out;

  const clozes = usableCards(note, cards)
    .flatMap((card) => {
      const ordinal = ordinalOf(card.template, CLOZE);
      if (ordinal === null) return [];
      return [{ card, ordinal, fraction: hiddenFraction({ template: card.template }, note) }];
    })
    .sort((a, b) => a.fraction - b.fraction || a.ordinal - b.ordinal);

  // Use the actual rung indices: any number of scramble rungs may precede the
  // first cloze, and omissions may change that offset.
  const keptRungs = new Map(rungsFor(note, cards).map((rung) => [rung.card_id, rung.index]));
  let keptIndex = 0;
  let lastKept: (typeof clozes)[number] | null = null;
  for (const cloze of clozes) {
    if (lastKept && cloze.fraction - lastKept.fraction <= RUNG_FRACTION_GAP) {
      out.set(cloze.card.card_id, keptIndex);
      continue;
    }
    lastKept = cloze;
    keptIndex = keptRungs.get(cloze.card.card_id)!;
  }
  return out;
}

/** The top rung's index. `0` for a verse with nothing but its read-through. */
export function maxLevelFor(rungs: readonly Rung[]): number {
  return Math.max(0, rungs.length - 1);
}

/**
 * Unscheduled authoring/preview cards. They do not rotate into reviews.
 */
export function variantsFor(
  note: LadderOrderNote,
  cards: readonly LadderOrderCard[],
): Variant[] {
  if (note.kind !== 'verse') return [];
  const usable = usableCards(note, cards);

  const byOrdinal = (kind: VariantKind, pattern: RegExp, label: (n: number) => string) =>
    usable
      .flatMap((card) => {
        const ordinal = ordinalOf(card.template, pattern);
        return ordinal === null ? [] : [{ card, ordinal }];
      })
      .sort((a, b) => a.ordinal - b.ordinal)
      .map(({ card, ordinal }) => ({
        kind,
        template: card.template,
        card_id: card.card_id,
        label: label(ordinal),
      }));

  const plain = (kind: VariantKind, template: string, label: string) => {
    const card = usable.find((candidate) => candidate.template === template);
    return card ? [{ kind, template, card_id: card.card_id, label }] : [];
  };

  return [
    ...byOrdinal('chain', CHAIN, (n) => `From v${n} into the next verse`),
    ...plain('text2ref', 'text2ref', 'Name the passage'),
    ...plain('illum', 'illum', 'Say it from the picture'),
  ];
}
