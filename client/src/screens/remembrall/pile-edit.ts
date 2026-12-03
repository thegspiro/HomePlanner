import type { StudyPileItem, StudySpan } from '../../api.ts';
import { words as houseWords } from '../../words.ts';

/**
 * The editing model of Add a verse (P8c; ISA F5, ISC-58 to ISC-61): the pile the builder
 * proposed, held as notes the adder can change before Save. Pure: no React, no request.
 *
 * The pile is the server's (study/pile.ts): a list of notes in pile order (words, phrases, whole,
 * reversed). A words or phrases note is one cloze note whose every blank is a card; the whole-verse
 * note is "Basic (and reversed card)", so two cards; each reversed note is one card. A blank is a run
 * of the verse's words by position, never characters, so it always starts and ends on a word
 * boundary (ISC-56) whatever the adder taps.
 *
 * The three edits ISC-58 names:
 * - **delete a card**: a blank leaves its note (the note goes when it has none left); the whole-verse
 *   card's reverse can go on its own; the whole-verse card takes its reverse with it;
 * - **change the words a card hides**: the blank's run changes; if the new run would cover another
 *   blank of the same note, the card moves into a note of its own, which shows exactly the same two
 *   faces (each cloze card shows only its own blank as `[...]`);
 * - **add a card**: a blank of the adder's own, in a note of its own at the end of its kind.
 *
 * `toPile` turns the notes back into exactly the pile Save sends, and the faces on screen are the
 * server's faces for that same pile (ISC-59).
 */

/** The joining words no card may hide on their own (ISC-57), the list study/pile.ts holds. */
export const JOINING_WORDS: readonly string[] = ['the', 'of', 'and', 'a', 'to', 'in', 'for', 'but', 'or'];
const JOINING = new Set(JOINING_WORDS);

/** One word of the verse: the token as written, and what a blank hides (punctuation left out). */
export type Word = { raw: string; core: string; lower: string };

/** Cuts a token as study/pile.ts `verseWords` does: from the first letter or digit to the last. */
export function wordOf(raw: string): Word {
  const first = raw.search(/[\p{L}\p{N}]/u);
  if (first < 0) return { raw, core: '', lower: '' };
  let last = raw.length - 1;
  while (last > first && !/[\p{L}\p{N}]/u.test(raw[last]!)) last -= 1;
  const core = raw.slice(first, last + 1);
  return { raw, core, lower: core.toLowerCase() };
}

export type EditCard = { span: StudySpan; changed: boolean; added: boolean };
export type EditNote =
  | { key: number; pile: 'words' | 'phrases'; cards: EditCard[] }
  | { key: number; pile: 'whole'; picture: string | null; reverse: boolean }
  | { key: number; pile: 'reversed'; shows: StudySpan };
export type Draft = { notes: EditNote[]; next: number; deleted: number };

/** The four groups the editor shows, in pile order. */
export type Group = 'words' | 'phrases' | 'whole' | 'reversed';
export const GROUPS: ReadonlyArray<{ id: Group; title: string; why: string }> = [
  { id: 'words', title: 'Cloze: single words', why: 'One word hidden on each card, the words that carry the verse. Joining words (the, of, and, a, to, in, for, but, or) are never hidden alone.' },
  { id: 'phrases', title: 'Cloze: phrases', why: 'A run of words on each card, cut where the verse pauses, then half the verse at a time.' },
  { id: 'whole', title: 'Whole verse', why: 'The reference and its picture on the front, the whole verse on the back, and the same card the other way round.' },
  { id: 'reversed', title: 'Reversed', why: 'Part of the verse on the front; the reference on the back.' },
];
const PLACE: Record<Group, number> = { words: 0, phrases: 1, whole: 2, reversed: 3 };

/** A card of the pile on screen: which note and which card of it, and where its faces are. */
export type PileCard = {
  key: string;
  note: number;
  /** The note's index in the pile, the index of its faces in the server's reply. */
  at: number;
  /** The card's index inside its note: the blank, or the whole-verse note's card (0, then 1 the reverse). */
  ord: number;
  group: Group;
  kind: 'cloze' | 'whole' | 'whole_reverse' | 'reversed';
  span: StudySpan | null;
  changed: boolean;
  added: boolean;
};

const copySpan = (s: StudySpan): StudySpan => ({ from: s.from, to: s.to });

export function fromPile(pile: StudyPileItem[]): Draft {
  let next = 0;
  const notes = pile.map((item): EditNote => {
    next += 1;
    if (item.pile === 'words' || item.pile === 'phrases') {
      return { key: next, pile: item.pile, cards: item.blanks.map((span) => ({ span: copySpan(span), changed: false, added: false })) };
    }
    if (item.pile === 'whole') return { key: next, pile: 'whole', picture: item.picture, reverse: item.reverse };
    return { key: next, pile: 'reversed', shows: copySpan((item as { shows: StudySpan }).shows) };
  });
  return { notes, next, deleted: 0 };
}

/** Exactly the pile Save sends (the server's field names and order). */
export function toPile(d: Draft): StudyPileItem[] {
  return d.notes.map((n): StudyPileItem => {
    if (n.pile === 'words' || n.pile === 'phrases') return { pile: n.pile, blanks: n.cards.map((c) => copySpan(c.span)) };
    if (n.pile === 'whole') return { pile: 'whole', picture: n.picture, reverse: n.reverse };
    return { pile: 'reversed', shows: copySpan((n as { shows: StudySpan }).shows) };
  });
}

/** One string per pile, so the faces on screen can be matched to the pile they were made for. */
export const pileKey = (d: Draft) => JSON.stringify(toPile(d));

/** Every card of the pile, in pile order. */
export function cardsOf(d: Draft): PileCard[] {
  const out: PileCard[] = [];
  d.notes.forEach((n, at) => {
    if (n.pile === 'words' || n.pile === 'phrases') {
      n.cards.forEach((c, ord) =>
        out.push({ key: `${n.key}:${ord}`, note: n.key, at, ord, group: n.pile, kind: 'cloze', span: c.span, changed: c.changed, added: c.added }),
      );
    } else if (n.pile === 'whole') {
      out.push({ key: `${n.key}:0`, note: n.key, at, ord: 0, group: 'whole', kind: 'whole', span: null, changed: false, added: false });
      if (n.reverse) out.push({ key: `${n.key}:1`, note: n.key, at, ord: 1, group: 'whole', kind: 'whole_reverse', span: null, changed: false, added: false });
    } else {
      out.push({ key: `${n.key}:0`, note: n.key, at, ord: 0, group: 'reversed', kind: 'reversed', span: (n as { shows: StudySpan }).shows, changed: false, added: false });
    }
  });
  return out;
}

export const wholeNote = (d: Draft) => d.notes.find((n): n is Extract<EditNote, { pile: 'whole' }> => n.pile === 'whole') ?? null;

/** The pile with one card gone (ISC-58). */
export function deleteCard(d: Draft, card: Pick<PileCard, 'note' | 'ord'>): Draft {
  const notes: EditNote[] = [];
  for (const n of d.notes) {
    if (n.key !== card.note) {
      notes.push(n);
    } else if (n.pile === 'words' || n.pile === 'phrases') {
      const cards = n.cards.filter((_, i) => i !== card.ord);
      if (cards.length) notes.push({ ...n, cards });
    } else if (n.pile === 'whole' && card.ord === 1) {
      notes.push({ ...n, reverse: false });
    }
    // The whole-verse card (it takes its reverse with it) and a reversed card leave the pile.
  }
  const out = { ...d, notes };
  return { ...out, deleted: d.deleted + cardsOf(d).length - cardsOf(out).length };
}

const overlaps = (a: StudySpan, b: StudySpan) => a.from <= b.to && b.from <= a.to;

/** The pile with one cloze card hiding a different run of words (ISC-58). */
export function changeCard(d: Draft, card: Pick<PileCard, 'note' | 'ord'>, span: StudySpan): Draft {
  const at = d.notes.findIndex((n) => n.key === card.note);
  const n = d.notes[at];
  if (!n || (n.pile !== 'words' && n.pile !== 'phrases')) return d;
  const was = n.cards[card.ord];
  if (!was || (was.span.from === span.from && was.span.to === span.to)) return d;
  const moved: EditCard = { span: copySpan(span), changed: true, added: was.added };
  const clash = n.cards.some((c, i) => i !== card.ord && overlaps(c.span, span));
  const notes = [...d.notes];
  if (!clash) {
    notes[at] = { ...n, cards: n.cards.map((c, i) => (i === card.ord ? moved : c)) };
    return { ...d, notes };
  }
  // Another card of this note already hides one of these words: the card gets a note of its own,
  // right after this one, and shows the same two faces there.
  notes[at] = { ...n, cards: n.cards.filter((_, i) => i !== card.ord) };
  notes.splice(at + 1, 0, { key: d.next + 1, pile: n.pile, cards: [moved] });
  return { ...d, notes, next: d.next + 1 };
}

/** The pile with one cloze card of the adder's own, at the end of its kind (ISC-58). */
export function addCard(d: Draft, span: StudySpan): Draft {
  const pile: 'words' | 'phrases' = span.from === span.to ? 'words' : 'phrases';
  let at = 0;
  d.notes.forEach((n, i) => {
    if (PLACE[n.pile] <= PLACE[pile]) at = i + 1;
  });
  const notes = [...d.notes];
  notes.splice(at, 0, { key: d.next + 1, pile, cards: [{ span: copySpan(span), changed: false, added: true }] });
  return { ...d, notes, next: d.next + 1 };
}

/** The whole-verse card's picture set (a painting's media id) or taken off (null). */
export function setPicture(d: Draft, picture: string | null): Draft {
  return { ...d, notes: d.notes.map((n) => (n.pile === 'whole' ? { ...n, picture } : n)) };
}

/** The words a run covers, punctuation at its two ends left out. */
export function spanWords(words: Word[], s: StudySpan): string {
  return words
    .slice(s.from, s.to + 1)
    .map((w, i, all) => {
      if (all.length === 1) return w.core;
      if (i === 0) return w.raw.slice(w.raw.indexOf(w.core));
      if (i === all.length - 1) return w.raw.slice(0, w.raw.indexOf(w.core) + w.core.length);
      return w.raw;
    })
    .join(' ');
}

export const spanPicks = (s: StudySpan): number[] => Array.from({ length: s.to - s.from + 1 }, (_, i) => s.from + i);

/**
 * What is wrong with the words picked for a card, in the adder's words, or null when they make a
 * card: at least one word, words that sit next to each other (a blank is one run), and not only
 * joining words (ISC-57).
 */
export function pickProblem(words: Word[], picks: number[]): string | null {
  if (!picks.length) return 'Tap the words this card hides.';
  const sorted = [...picks].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] !== sorted[i - 1]! + 1) return 'A card hides words that sit next to each other. Tap a run of neighbouring words.';
  }
  const hidden = sorted.map((i) => words[i]).filter((w): w is Word => !!w && w.core !== '');
  if (hidden.length !== sorted.length || !hidden.length) return 'Tap the words this card hides.';
  if (hidden.every((w) => JOINING.has(w.lower))) {
    return `A card can't hide only “${hidden.map((w) => w.core).join(' ')}”. Hide a word that carries the verse too.`;
  }
  return null;
}

export function notReached(): string {
  return `That did not reach ${houseWords().house.mid}. Try again.`;
}

/** A failed request in the family's words: the server's own refusal, or that it never arrived. */
export function problemOf(error: unknown): string {
  const e = error as { status?: unknown; message?: unknown } | null;
  if (e && typeof e.status === 'number' && typeof e.message === 'string' && e.message) return e.message;
  return notReached();
}

/** The run the picked words make (call only when `pickProblem` says nothing). */
export function pickSpan(picks: number[]): StudySpan {
  return { from: Math.min(...picks), to: Math.max(...picks) };
}
