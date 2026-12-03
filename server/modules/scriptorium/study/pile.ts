import { maskEligibleWordIndices } from '../content.ts';
import { faceText, type StoredFields } from './import.ts';
import type { CardNode } from './sanitize.ts';
import { PILE_PLACE, type NoteKind, type PileKind } from './store.ts';

/**
 * The pile builder of Add a verse (P7a; ISC-55 to ISC-59).
 *
 * Paste a reference and its text and the Burrow proposes the verse's pile in the Family Verses
 * pattern, the way Alex built it by hand for years:
 *
 * - **words**: one cloze note, each content word its own card;
 * - **phrases**: one cloze note, each short phrase its own card;
 * - **clauses**: one more cloze note (also a `phrases` note), each clause or half-sentence a card;
 * - **whole**: the reference (with a painted picture, when the adder keeps one) and the verse on the
 *   back, with its reverse card (Anki's "Basic (and reversed card)");
 * - **reversed**: "What verse is this?" with part of the verse, the reference on the back.
 *
 * Meaning cards are drafted and approved apart (P7b); the first-letter card in the old deck is not
 * built (ISA Decisions 2026-11-14 11:40: the Burrow's first-letter prompts are not part of a pile).
 *
 * A pile is a list of items in pile order (words, phrases, whole, reversed: Alex's 14:00 order).
 * Every blank and every shown part is a run of the verse's words by position, never characters, so
 * a blank always starts and ends on a word boundary (ISC-56) whatever the editor does with it. The
 * words are the existing tokenizer's: the verse split on white space, as `content.ts` and
 * `generate.ts` split it, with each word's leading and trailing punctuation outside its blank.
 *
 * Pure: no database, no clock. `pileNotes` turns a pile into exactly the notes Save writes, and
 * `pileFaces` into exactly the faces those notes show, so the editor shows what is saved (ISC-59).
 */

// ── words ────────────────────────────────────────────────────────────────────

export type Word = {
  /** The token as written, punctuation included. */
  raw: string;
  /** Punctuation before the word. */
  lead: string;
  /** From the first letter or digit to the last: what a blank hides. Empty for a lone mark. */
  core: string;
  /** Punctuation after the word. */
  trail: string;
  /** The core in lower case, apostrophes and hyphens kept. */
  lower: string;
};

/** The verse as stored: NFC, one space between words, no space at either end. */
export function verseText(text: string): string {
  return text.normalize('NFC').split(/\s+/).filter(Boolean).join(' ');
}

/** The existing tokenizer (the verse split on white space), each token cut into lead, core, trail. */
export function verseWords(text: string): Word[] {
  return verseText(text)
    .split(' ')
    .filter(Boolean)
    .map((raw) => {
      const first = raw.search(/[\p{L}\p{N}]/u);
      if (first < 0) return { raw, lead: raw, core: '', trail: '', lower: '' };
      let last = raw.length - 1;
      while (last > first && !/[\p{L}\p{N}]/u.test(raw[last]!)) last -= 1;
      const core = raw.slice(first, last + 1);
      return { raw, lead: raw.slice(0, first), core, trail: raw.slice(last + 1), lower: core.toLowerCase() };
    });
}

/** The joining words no built card may hide on their own (ISC-57). */
export const JOINING_WORDS = new Set(['the', 'of', 'and', 'a', 'to', 'in', 'for', 'but', 'or']);

/** Words that start a new phrase, as `generate.ts` splits phrases. */
const CONJUNCTIONS = new Set(['and', 'but', 'or', 'nor', 'for', 'so', 'yet']);

/** Words a phrase or clause blank does not start or end on: joining words and their kin. */
const EDGE_WORDS = new Set([
  ...JOINING_WORDS,
  ...CONJUNCTIONS,
  'an', 'with', 'at', 'by', 'from', 'on', 'into', 'upon', 'unto', 'as', 'that', 'than', 'then', 'is', 'are',
]);

/** Where a long phrase may be split: before a joining word or a preposition. */
const SPLIT_WORDS = new Set(['of', 'to', 'in', 'for', 'with', 'at', 'by', 'from', 'on', 'into', 'upon', 'unto', 'that', 'than', 'as']);

/**
 * Short and grammatical words the words pass leaves alone, on top of the shared content-word rule
 * (`maskEligibleWordIndices`, four letters and not a common word).
 */
const NOT_A_WORD_CARD = new Set([
  'all', 'any', 'own', 'may', 'can', 'not', 'nor', 'yet', 'who', 'whom', 'whose', 'why', 'how', 'our', 'out',
  'now', 'too', 'its', 'his', 'her', 'him', 'she', 'you', 'thy', 'thee', 'thou', 'art', 'hast', 'doth', 'unto',
  'upon', 'into', 'also', 'thus', 'very', 'even', 'every', 'does', 'would', 'could', 'should', 'might', 'must',
  'ever', 'shall', 'will', 'has', 'had', 'was', 'are', 'the', 'and', 'for', 'but', 'off', 'yes', 'nay', 'lest',
]);

const hasLetter = (w: Word) => /\p{L}/u.test(w.core);
const isWord = (w: Word) => w.core.length > 0;

// ── the pile ─────────────────────────────────────────────────────────────────

/** A run of the verse's words by position, both ends included. */
export type Span = { from: number; to: number };

export type ClozeItem = { pile: 'words' | 'phrases'; blanks: Span[] };
export type WholeItem = { pile: 'whole'; picture: string | null; reverse: boolean };
export type ReversedItem = { pile: 'reversed'; shows: Span };
export type PileItem = ClozeItem | WholeItem | ReversedItem;
export type Pile = PileItem[];

/** The words of the pile's verse, for the editor to show and pick from. */
export type BuiltPile = { reference: string; text: string; words: string[]; pile: Pile };

/** "What verse is this?" — the front of a reversed card, as in the Family Verses deck. */
export const REVERSED_PROMPT = 'What verse is this?';

const span = (from: number, to: number): Span => ({ from, to });
const sameSpan = (a: Span, b: Span) => a.from === b.from && a.to === b.to;

/** Shrinks a run until it starts and ends on a word that is not in `edge` (and not a lone mark). */
function trim(words: Word[], s: Span, edge: Set<string> | null): Span | null {
  let { from, to } = s;
  const skip = (w: Word) => !isWord(w) || (edge !== null && edge.has(w.lower));
  while (from <= to && skip(words[from]!)) from += 1;
  while (to >= from && skip(words[to]!)) to -= 1;
  return from <= to ? span(from, to) : null;
}

/** A clause ends after a word whose trailing marks hold one of these. */
const strongEnd = (w: Word) => /[;:.?!—–]/u.test(w.trail) || (!isWord(w) && /[—–]/u.test(w.raw));
const commaEnd = (w: Word) => w.trail.includes(',');

/** Cuts the verse after every word `end` says ends a piece. */
function cut(words: Word[], end: (w: Word, i: number) => boolean, within: Span = span(0, words.length - 1)): Span[] {
  const out: Span[] = [];
  let start = within.from;
  for (let i = within.from; i <= within.to; i += 1) {
    if (end(words[i]!, i) || i === within.to) {
      out.push(span(start, i));
      start = i + 1;
    }
  }
  return out;
}

/** A blank must hide more than joining words (ISC-57): at least one word that is not one. */
const hidesMore = (words: Word[], s: Span) => words.slice(s.from, s.to + 1).some((w) => isWord(w) && !JOINING_WORDS.has(w.lower));

const wordCount = (words: Word[], s: Span) => {
  let n = 0;
  for (let i = s.from; i <= s.to; i += 1) if (isWord(words[i]!)) n += 1;
  return n;
};

/** The words pass: every content word its own card, in the verse's order. */
function wordsPass(words: Word[], text: string): Span[] {
  const shared = new Set(maskEligibleWordIndices(text));
  const picked = words.flatMap((w, i) => {
    if (!hasLetter(w) || NOT_A_WORD_CARD.has(w.lower) || JOINING_WORDS.has(w.lower)) return [];
    const short = w.lower.replace(/['’-]/g, '').length === 3 && !EDGE_WORDS.has(w.lower);
    return shared.has(i) || short ? [span(i, i)] : [];
  });
  if (picked.length > 0) return picked;
  // A verse of short words still gets a words card: its longest word that is not a joining word.
  let best = -1;
  words.forEach((w, i) => {
    if (hasLetter(w) && !JOINING_WORDS.has(w.lower) && (best < 0 || w.core.length > words[best]!.core.length)) best = i;
  });
  return best < 0 ? [] : [span(best, best)];
}

/** Splits a run at the edge word nearest its middle until every piece is at most `most` words. */
function split(words: Word[], s: Span, most: number): Span[] {
  if (wordCount(words, s) <= most) return [s];
  const middle = (s.from + s.to) / 2;
  let at = -1;
  for (let i = s.from + 1; i < s.to; i += 1) {
    if (SPLIT_WORDS.has(words[i]!.lower) && (at < 0 || Math.abs(i - middle) < Math.abs(at - middle))) at = i;
  }
  if (at < 0) return [s];
  return [...split(words, span(s.from, at - 1), most), ...split(words, span(at, s.to), most)];
}

/** The phrases pass: the verse cut at its punctuation and its joining words, each piece trimmed. */
function phrasesPass(words: Word[]): Span[] {
  const pieces: Span[] = [];
  let start = 0;
  for (let i = 0; i < words.length; i += 1) {
    if (i > start && CONJUNCTIONS.has(words[i]!.lower)) {
      pieces.push(span(start, i - 1));
      start = i;
    }
    if (strongEnd(words[i]!) || commaEnd(words[i]!) || i === words.length - 1) {
      pieces.push(span(start, i));
      start = i + 1;
    }
  }
  const out: Span[] = [];
  for (const piece of pieces) {
    for (const part of split(words, piece, 6)) {
      const t = trim(words, part, EDGE_WORDS);
      if (t && hidesMore(words, t) && !out.some((o) => sameSpan(o, t))) out.push(t);
    }
  }
  if (out.some((s) => wordCount(words, s) >= 2)) return out;
  // Every piece one word: the phrase is the verse itself.
  const whole = trim(words, span(0, words.length - 1), null);
  return whole && wordCount(words, whole) >= 2 && hidesMore(words, whole) ? [whole] : [];
}

/**
 * Halves a run after the word `end` marks that is nearest its middle by word count; null when no
 * such word leaves words on both sides.
 */
function halveAfter(words: Word[], within: Span, end: (w: Word) => boolean): [Span, Span] | null {
  const total = wordCount(words, within);
  let seen = 0;
  let best = -1;
  let gap = Infinity;
  for (let i = within.from; i < within.to; i += 1) {
    if (isWord(words[i]!)) seen += 1;
    if (!end(words[i]!) || seen === 0 || seen === total) continue;
    if (Math.abs(seen - total / 2) < gap) {
      gap = Math.abs(seen - total / 2);
      best = i;
    }
  }
  if (best < 0) return null;
  const first = trim(words, span(within.from, best), null);
  const second = trim(words, span(best + 1, within.to), null);
  return first && second ? [first, second] : null;
}

/** Halves a run before the word `starts` marks that is nearest its middle, two words or more before it. */
function halveBefore(words: Word[], within: Span, starts: (w: Word) => boolean): [Span, Span] | null {
  const middle = (within.from + within.to) / 2;
  let at = -1;
  for (let i = within.from + 2; i <= within.to; i += 1) {
    if (starts(words[i]!) && (at < 0 || Math.abs(i - middle) < Math.abs(at - middle))) at = i;
  }
  if (at < 0) return null;
  const first = trim(words, span(within.from, at - 1), null);
  const second = trim(words, span(at, within.to), null);
  return first && second ? [first, second] : null;
}

/** The clause pass: sentences and their halves, at most about fourteen words a card. */
function clausePass(words: Word[]): Span[] {
  const MOST = 14;
  const all = span(0, words.length - 1);
  // A long sentence is halved at its commas until each part is short enough or has no comma left.
  const parts = (s: Span): Span[] => {
    if (wordCount(words, s) <= MOST) return [s];
    const h = halveAfter(words, s, commaEnd);
    return h ? [...parts(h[0]), ...parts(h[1])] : [s];
  };
  let clauses: Span[] = cut(words, strongEnd).flatMap(parts);
  if (clauses.length < 2) {
    // One short sentence: its halves at the comma nearest the middle or, with no comma and eight
    // words or more, before the joining word or preposition nearest the middle.
    const h =
      halveAfter(words, all, commaEnd) ??
      (wordCount(words, all) >= 8 ? halveBefore(words, all, (w) => SPLIT_WORDS.has(w.lower) || CONJUNCTIONS.has(w.lower)) : null);
    if (h) clauses = h;
  }
  return clauses
    .map((c) => trim(words, c, null))
    .filter((c): c is Span => c !== null && wordCount(words, c) >= 2 && hidesMore(words, c));
}

/** What the reversed cards show: the two halves of the verse, or all but its last word. */
function reversedPass(words: Word[]): Span[] {
  const all = trim(words, span(0, words.length - 1), null);
  if (!all) return [];
  const strong = halveAfter(words, all, strongEnd);
  if (strong) return strong;
  if (wordCount(words, all) >= 12) {
    const commas = halveAfter(words, all, commaEnd);
    if (commas) return commas;
  }
  if (wordCount(words, all) >= 4) {
    // The verse without its last word, as Alex's short verses show it.
    let end = all.to - 1;
    while (end > all.from && !isWord(words[end]!)) end -= 1;
    return [span(all.from, end)];
  }
  return [all];
}

/** The most notes one pile holds, and the most blanks one cloze note holds (the editor's check and the builder share them). */
const MAX_ITEMS = 40;
const MAX_BLANKS = 60;

/** A verse needs two words to make a pile from. */
export class PileError extends Error {}

/**
 * Builds the proposed pile for a verse (ISC-55): the words pass, the phrases pass, the clause pass
 * (when the verse has more than one clause), the whole verse with its reverse, and the reversed
 * cards. Deterministic: the same verse always gets the same pile.
 */
export function buildPile(reference: string, text: string, picture: string | null = null): BuiltPile {
  const clean = verseText(text);
  const words = verseWords(clean);
  if (words.filter(isWord).length < 2) throw new PileError('a verse needs at least two words');
  const pile: Pile = [];
  // A pass longer than one note may hold is split into notes of at most MAX_BLANKS blanks, so the
  // builder never proposes a pile that Save refuses (review of P7a, 2026-11-15).
  const cloze = (kind: ClozeItem['pile'], blanks: Span[]) => {
    for (let i = 0; i < blanks.length; i += MAX_BLANKS) pile.push({ pile: kind, blanks: blanks.slice(i, i + MAX_BLANKS) });
  };
  const single = wordsPass(words, clean);
  cloze('words', single);
  const phrases = phrasesPass(words);
  cloze('phrases', phrases);
  const clauses = clausePass(words);
  const repeats = clauses.length === phrases.length && clauses.every((c, i) => sameSpan(c, phrases[i]!));
  if (clauses.length >= 2 && !repeats) cloze('phrases', clauses);
  pile.push({ pile: 'whole', picture, reverse: true });
  for (const shows of reversedPass(words)) pile.push({ pile: 'reversed', shows });
  if (pile.length > MAX_ITEMS) throw new PileError(`this passage would need more than ${MAX_ITEMS} notes; add it a few verses at a time`);
  return { reference: reference.trim(), text: clean, words: words.map((w) => w.raw), pile };
}

// ── checking a pile from the editor ──────────────────────────────────────────

const MEDIA_ID = /^[0-9a-f]{64}$/;

function spanOf(v: unknown, words: Word[], where: string, problems: string[]): Span | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    problems.push(`${where} is not a run of words`);
    return null;
  }
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'from,to') problems.push(`${where} has fields other than from and to`);
  const { from, to } = o;
  if (!Number.isInteger(from) || !Number.isInteger(to)) {
    problems.push(`${where} needs whole-number word positions`);
    return null;
  }
  const s = span(from as number, to as number);
  if (s.from < 0 || s.to >= words.length || s.from > s.to) {
    problems.push(`${where} runs outside the verse's ${words.length} words`);
    return null;
  }
  if (!isWord(words[s.from]!) || !isWord(words[s.to]!)) {
    problems.push(`${where} starts or ends on a mark, not a word`);
    return null;
  }
  return s;
}

/**
 * Reads a pile the editor sent and checks it against the verse: known items with exactly their
 * fields, every run inside the verse and starting and ending on a word, no two blanks of one note
 * overlapping, pictures named by media id, and the items in pile order. Throws `PileError` with every
 * problem it found; returns the pile as read (the same values, nothing added).
 */
export function readPile(value: unknown, text: string): Pile {
  const words = verseWords(text);
  const problems: string[] = [];
  if (!Array.isArray(value)) throw new PileError('the pile is a list of cards');
  if (value.length === 0) throw new PileError('the pile has no cards');
  if (value.length > MAX_ITEMS) throw new PileError(`a pile holds at most ${MAX_ITEMS} notes`);
  const pile: Pile = [];
  value.forEach((raw, i) => {
    const where = `card ${i + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      problems.push(`${where} is not a card`);
      return;
    }
    const o = raw as Record<string, unknown>;
    const keys = Object.keys(o).sort().join(',');
    if (o.pile === 'words' || o.pile === 'phrases') {
      if (keys !== 'blanks,pile') problems.push(`${where} has fields other than pile and blanks`);
      if (!Array.isArray(o.blanks) || o.blanks.length === 0 || o.blanks.length > MAX_BLANKS) {
        problems.push(`${where} needs between 1 and ${MAX_BLANKS} blanks`);
        return;
      }
      const blanks = o.blanks.map((b, j) => spanOf(b, words, `${where}, blank ${j + 1}`, problems));
      if (blanks.some((b) => b === null)) return;
      const sorted = [...(blanks as Span[])].sort((a, b) => a.from - b.from);
      for (let j = 1; j < sorted.length; j += 1) {
        if (sorted[j]!.from <= sorted[j - 1]!.to) problems.push(`${where} has two blanks over the same word`);
      }
      pile.push({ pile: o.pile, blanks: blanks as Span[] });
    } else if (o.pile === 'whole') {
      if (keys !== 'picture,pile,reverse') problems.push(`${where} has fields other than pile, picture and reverse`);
      if (o.picture !== null && !(typeof o.picture === 'string' && MEDIA_ID.test(o.picture))) {
        problems.push(`${where}'s picture is not a stored picture`);
      }
      if (typeof o.reverse !== 'boolean') problems.push(`${where}'s reverse is true or false`);
      pile.push({ pile: 'whole', picture: (o.picture as string | null) ?? null, reverse: o.reverse === true });
    } else if (o.pile === 'reversed') {
      if (keys !== 'pile,shows') problems.push(`${where} has fields other than pile and shows`);
      const shows = spanOf(o.shows, words, `${where}'s shown words`, problems);
      if (shows) pile.push({ pile: 'reversed', shows });
    } else {
      problems.push(`${where} is not a words, phrases, whole or reversed card`);
    }
  });
  for (let i = 1; i < pile.length; i += 1) {
    if (PILE_PLACE[pile[i - 1]!.pile] > PILE_PLACE[pile[i]!.pile]) {
      problems.push(`card ${i + 1} (${pile[i]!.pile}) sits after a ${pile[i - 1]!.pile} card; a pile runs words, phrases, whole, reversed`);
    }
  }
  if (problems.length) throw new PileError(problems.join('; '));
  return pile;
}

// ── what a pile saves as ─────────────────────────────────────────────────────

export type PileNote = { pile: PileKind; kind: NoteKind; fields: StoredFields; cards: number; media: string[] };

function joined(words: Word[], from: number, to: number): string {
  return words.slice(from, to + 1).map((w) => w.raw).join(' ');
}

/** The verse with the item's blanks as cloze nodes, numbered in the item's order (c1, c2, ...). */
function clozeVerse(words: Word[], blanks: Span[]): CardNode[] {
  const numbered = blanks.map((b, i) => ({ ...b, n: i + 1 })).sort((a, b) => a.from - b.from);
  const out: CardNode[] = [];
  const text = (s: string) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (typeof last === 'string') out[out.length - 1] = last + s;
    else out.push(s);
  };
  let i = 0;
  for (const b of numbered) {
    if (b.from > i) text(`${joined(words, i, b.from - 1)} `);
    const first = words[b.from]!;
    const last = words[b.to]!;
    text(first.lead);
    const hidden =
      b.from === b.to
        ? first.core
        : `${first.core}${first.trail} ${b.to - b.from > 1 ? `${joined(words, b.from + 1, b.to - 1)} ` : ''}${last.lead}${last.core}`;
    out.push({ t: 'cloze', n: b.n, c: [hidden] });
    text(last.trail);
    if (b.to < words.length - 1) text(' ');
    i = b.to + 1;
  }
  if (i < words.length) text(joined(words, i, words.length - 1));
  return out;
}

/** The notes Save writes for a pile, in pile order: their kind, fields and card count. */
export function pileNotes(reference: string, text: string, pile: Pile): PileNote[] {
  const words = verseWords(text);
  const ref = reference.trim();
  const head: CardNode[] = [ref, { t: 'br' }, { t: 'br' }];
  return pile.map((item): PileNote => {
    if (item.pile === 'words' || item.pile === 'phrases') {
      return { pile: item.pile, kind: 'cloze', fields: { text: [...head, ...clozeVerse(words, item.blanks)], extra: [] }, cards: item.blanks.length, media: [] };
    }
    if (item.pile === 'whole') {
      const front: CardNode[] = item.picture ? [ref, { t: 'br' }, { t: 'br' }, { t: 'img', m: item.picture }] : [ref];
      return {
        pile: 'whole',
        kind: item.reverse ? 'basic_reversed' : 'basic',
        fields: { front, back: [verseText(text)] },
        cards: item.reverse ? 2 : 1,
        media: item.picture ? [item.picture] : [],
      };
    }
    const { from, to } = (item as ReversedItem).shows;
    const last = words.length - 1;
    const shown = `${from > 0 ? '...' : ''}${joined(words, from, to)}${to < last ? '...' : ''}`;
    return { pile: 'reversed', kind: 'basic', fields: { front: [REVERSED_PROMPT, { t: 'br' }, { t: 'br' }, shown], back: [ref] }, cards: 1, media: [] };
  });
}

/** Each card's two faces as text, note by note: what the editor shows and what Save stores (ISC-59). */
export function pileFaces(reference: string, text: string, pile: Pile): Array<Array<{ front: string; back: string }>> {
  return pileNotes(reference, text, pile).map((note) =>
    Array.from({ length: note.cards }, (_, ord) => faceText(note.kind, note.fields, ord)),
  );
}

/** The plain text of the words a blank or a shown part covers, punctuation at its ends left out. */
export function spanText(text: string, s: Span): string {
  const words = verseWords(text);
  if (s.from === s.to) return words[s.from]!.core;
  return `${words[s.from]!.core}${words[s.from]!.trail} ${s.to - s.from > 1 ? `${joined(words, s.from + 1, s.to - 1)} ` : ''}${words[s.to]!.lead}${words[s.to]!.core}`;
}

