import type { NoteRow } from './content.ts';
import { passageIdentity, resolvePassage } from './esv.ts';
import type { ReviewStateRow } from './scheduler.ts';

export type LadderBand = 1 | 2 | 3;

export type LadderNote = Pick<
  NoteRow,
  'id' | 'deck_id' | 'kind' | 'reference' | 'text' | 'masks'
> & {
  passage_has_verse: boolean;
};

export type LadderCard = {
  card_id: string;
  template: string;
  note: LadderNote;
};

export type LadderReviewState = Pick<
  ReviewStateRow,
  'card_id' | 'state' | 'scheduled_days'
> & {
  leech?: number;
};

export type GateBlocker = {
  card_id: string;
  note_id: string;
  template: string;
  band: LadderBand;
  state: number;
  scheduled_days: number;
  leech: number;
};

export type GateLevelStatus = {
  level: LadderBand;
  unlocked: boolean;
  reason: 'base' | 'bar' | 'ratchet' | 'blocked';
  blocking_cards: GateBlocker[];
};

export type PassageGateStatus = {
  levels: readonly [GateLevelStatus, GateLevelStatus, GateLevelStatus];
};

function clozeOrdinal(template: string): number | null {
  const match = /^cloze:([1-9]\d*)$/.exec(template);
  if (!match) return null;
  const ordinal = Number(match[1]);
  return Number.isSafeInteger(ordinal) ? ordinal : null;
}

function containingVerseWordCount(
  note: Pick<LadderNote, 'reference' | 'text'>,
  hiddenIndices: ReadonlySet<number>,
  fallback: number,
): number {
  if (!note.reference || hiddenIndices.size === 0) return fallback;
  const passage = resolvePassage(note.reference);
  if (passage.kind === 'error') return fallback;
  if (passage.verses.map((verse) => verse.text).join(' ') !== note.text) {
    return fallback;
  }

  let offset = 0;
  let containingVerse: number | null = null;
  for (const verse of passage.verses) {
    const wordCount = verse.text.match(/\S+/g)?.length ?? 0;
    const belongsHere = [...hiddenIndices].some(
      (index) => index >= offset && index < offset + wordCount,
    );
    if (belongsHere) {
      if (containingVerse !== null) return fallback;
      containingVerse = wordCount;
    }
    offset += wordCount;
  }
  return containingVerse ?? fallback;
}

export function hiddenFraction(
  card: Pick<LadderCard, 'template'>,
  note: Pick<LadderNote, 'kind' | 'reference' | 'text' | 'masks'>,
): number {
  const ordinal = clozeOrdinal(card.template);
  if (note.kind !== 'verse' || ordinal === null || !note.masks) return 0;

  const words = note.text.match(/\S+/g) ?? [];
  if (words.length === 0) return 0;

  let parsed: unknown;
  try {
    parsed = JSON.parse(note.masks);
  } catch {
    return 0;
  }
  if (!Array.isArray(parsed)) return 0;
  const mask: unknown = parsed[ordinal - 1];
  if (!Array.isArray(mask)) return 0;

  const hiddenIndices = new Set(
    mask.filter(
      (index): index is number =>
        typeof index === 'number' &&
        Number.isInteger(index) &&
        index >= 0 &&
        index < words.length,
    ),
  );
  const denominator = containingVerseWordCount(
    note,
    hiddenIndices,
    words.length,
  );
  return Math.min(1, Math.max(0, hiddenIndices.size / denominator));
}

export function bandOf(
  card: Pick<LadderCard, 'template'>,
  note: LadderNote,
): LadderBand {
  const { template } = card;
  if (clozeOrdinal(template) !== null) {
    if (note.kind !== 'verse') return 1;
    return hiddenFraction(card, note) <= 1 / 3 ? 1 : 2;
  }
  if (template === 'cloze:0' && note.kind === 'cloze') return 1;
  if (/^scr:[1-9]\d*$/.test(template)) return 1;
  if (/^(?:fl|chain):[1-9]\d*$/.test(template)) return 2;
  if (template === 'basic') {
    return note.kind === 'basic' && note.passage_has_verse ? 1 : 3;
  }
  if (
    template === 'basic_rev' ||
    template === 'ref2text' ||
    template === 'text2ref' ||
    template === 'illum'
  ) {
    return 3;
  }
  throw new Error(`unknown Scriptorium template: ${template}`);
}

export function passageKey(note: LadderNote): string {
  if (!note.passage_has_verse) return `note:${note.id}`;
  const reference = note.reference?.trim();
  if (!reference) return `note:${note.id}`;
  const normalized =
    passageIdentity(reference) ?? reference.replace(/\s+/g, ' ').toLowerCase();
  return `${note.deck_id}|${normalized}`;
}

/** A passage comprehension question travels with the verse but never holds a ladder bar. */
export function barNotRequired(card: Pick<LadderCard, 'template' | 'note'>): boolean {
  return (
    card.template === 'basic' &&
    card.note.kind === 'basic' &&
    card.note.passage_has_verse
  );
}

export function gateStatus(
  cards: readonly LadderCard[],
  states: readonly LadderReviewState[],
  gateDays: number,
): PassageGateStatus {
  if (!Number.isInteger(gateDays) || gateDays < 1 || gateDays > 21) {
    throw new RangeError('gateDays must be an integer from 1 through 21');
  }

  const statesByCard = new Map(states.map((state) => [state.card_id, state]));
  const banded = cards.map((card) => ({ card, band: bandOf(card, card.note) }));

  const statusFor = (level: 2 | 3): GateLevelStatus => {
    const priorBand = (level - 1) as LadderBand;
    const blockingCards = banded
      .filter(
        ({ card, band }) => band === priorBand && !barNotRequired(card),
      )
      .flatMap(({ card, band }) => {
        const state = statesByCard.get(card.card_id);
        const stateValue = state?.state ?? 0;
        const scheduledDays = state?.scheduled_days ?? 0;
        if (stateValue === 2 && scheduledDays >= gateDays) return [];
        return [
          {
            card_id: card.card_id,
            note_id: card.note.id,
            template: card.template,
            band,
            state: stateValue,
            scheduled_days: scheduledDays,
            leech: state?.leech ?? 0,
          },
        ];
      });

    if (blockingCards.length === 0) {
      return { level, unlocked: true, reason: 'bar', blocking_cards: [] };
    }

    const ratcheted = banded.some(
      ({ card, band }) =>
        band === level && (statesByCard.get(card.card_id)?.state ?? 0) !== 0,
    );
    if (ratcheted) {
      return { level, unlocked: true, reason: 'ratchet', blocking_cards: [] };
    }

    return {
      level,
      unlocked: false,
      reason: 'blocked',
      blocking_cards: blockingCards,
    };
  };

  return {
    levels: [
      { level: 1, unlocked: true, reason: 'base', blocking_cards: [] },
      statusFor(2),
      statusFor(3),
    ],
  };
}
