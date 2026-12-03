// Properties of the pile builder (P7a), over every verse the deck file holds and a thousand
// made-up ones with every kind of punctuation: every blank of a built cloze card starts and ends on a
// word boundary (ISC-56), and no built cloze card hides only a joining word (ISC-57).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseSections } from '../server/seed.ts';
import { between, pick, random } from './fixtures/remembrall-study.ts';
import { JOINING_WORDS, buildPile, pileNotes, readPile, type Pile } from '../server/modules/scriptorium/study/pile.ts';
import { nodesText, type CardNode } from '../server/modules/scriptorium/study/sanitize.ts';

const map = {
  verses: parseSections(readFileSync(new URL('../data/family-verses.md', import.meta.url), 'utf8')).map((s) => ({
    reference: s.heading,
    text: s.body,
  })),
};

const CONTENT = ['Lord', 'God', 'heart', 'light', 'salvation', 'Christ', 'new', 'creation', 'steadfast', 'mercy', 'two-edged', "Lord's", 'self-control', 'sword', 'Jerusalem', 'rejoice', 'O', 'I', 'me', 'my', 'soul', 'LORD', 'peace', 'Spirit', 'é', 'naïve', '7', '144,000', 'don’t'];
const JOINERS = [...JOINING_WORDS, 'with', 'is', 'that', 'shall', 'will', 'you', 'he', 'nor', 'so', 'yet', 'an', 'as'];
const BEFORE = ['', '', '', '', '“', '(', '"', "'", '['];
const AFTER = ['', '', '', '', '', ',', ',', ';', '.', ':', '?', '!', '”', '.”', '),', '—', '...', "'s"];

/** A made-up verse: 2 to 40 words, joining words and content words mixed, punctuation on either side. */
function madeUpVerse(rnd: () => number): string {
  const n = between(rnd, 2, 40);
  const words: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const word = rnd() < 0.45 ? pick(rnd, JOINERS) : pick(rnd, CONTENT);
    words.push(`${pick(rnd, BEFORE)}${word}${pick(rnd, AFTER)}`);
    if (rnd() < 0.04) words.push(pick(rnd, ['—', '–', '...']));
  }
  // At least one word the words pass may hide, so ISC-55's passes can exist.
  words[between(rnd, 0, words.length - 1)] = pick(rnd, ['heart', 'salvation', 'Christ']);
  return words.join(rnd() < 0.1 ? '  ' : ' ');
}

const letter = /[\p{L}\p{N}]/u;

type Blank = { hidden: string; before: string; after: string };

/** Each cloze node of a note's Text with the characters on either side of it. */
function blanksOf(text: CardNode[]): Blank[] {
  const flat: Array<string | { hidden: string }> = [];
  const walk = (nodes: CardNode[]) => {
    for (const n of nodes) {
      if (typeof n === 'string') flat.push(n);
      else if (n.t === 'br') flat.push('\n');
      else if (n.t === 'cloze') flat.push({ hidden: nodesText(n.c) });
      else if ('c' in n) walk(n.c);
    }
  };
  walk(text);
  return flat.flatMap((piece, i) => {
    if (typeof piece === 'string') return [];
    const prev = flat[i - 1];
    const next = flat[i + 1];
    const before = typeof prev === 'string' ? prev.slice(-1) : prev ? prev.hidden.slice(-1) : '';
    const after = typeof next === 'string' ? next.slice(0, 1) : next ? next.hidden.slice(0, 1) : '';
    return [{ hidden: piece.hidden, before, after }];
  });
}

/** Every cloze note the pile saves, with its revealed text, against the verse it was built from. */
function clozeNotes(reference: string, text: string, pile: Pile) {
  return pileNotes(reference, text, pile).filter((n) => n.kind === 'cloze').map((n) => (n.fields as { text: CardNode[] }).text);
}

function corpus(): { reference: string; text: string }[] {
  const rnd = random(5617);
  const made = Array.from({ length: 1000 }, (_, i) => ({ reference: `Psalm ${i + 1}:1`, text: madeUpVerse(rnd) }));
  return [...map.verses, ...made];
}

describe('ISC-56 · every blank in a built cloze card starts and ends on a word boundary', () => {
  test('built blanks start and end on word boundaries', () => {
    let blanks = 0;
    for (const { reference, text } of corpus()) {
      const built = buildPile(reference, text);
      for (const note of clozeNotes(built.reference, built.text, built.pile)) {
        // The note gives the verse back whole when every blank is shown: no word was cut.
        expect(nodesText(note), reference).toBe(`${reference}\n\n${built.text}`);
        for (const b of blanksOf(note)) {
          blanks += 1;
          expect(letter.test(b.hidden.slice(0, 1)), `${reference}: "${b.hidden}" starts mid-mark`).toBe(true);
          expect(letter.test(b.hidden.slice(-1)), `${reference}: "${b.hidden}" ends mid-mark`).toBe(true);
          expect(letter.test(b.before), `${reference}: "${b.before}|${b.hidden}" splits a word`).toBe(false);
          expect(letter.test(b.after), `${reference}: "${b.hidden}|${b.after}" splits a word`).toBe(false);
        }
      }
    }
    // Audit the audit: the property looked at a great many blanks.
    expect(blanks).toBeGreaterThan(10_000);
  });

  test('a blank the editor sets anywhere still starts and ends on a word boundary', () => {
    const rnd = random(1789);
    let checked = 0;
    for (const { reference, text } of corpus().slice(0, 300)) {
      const built = buildPile(reference, text);
      const words = built.words.map((w, i) => ({ w, i })).filter(({ w }) => letter.test(w));
      const a = pick(rnd, words).i;
      const b = pick(rnd, words).i;
      const pile = readPile([{ pile: 'phrases', blanks: [{ from: Math.min(a, b), to: Math.max(a, b) }] }], built.text);
      for (const note of clozeNotes(built.reference, built.text, pile)) {
        for (const blank of blanksOf(note)) {
          checked += 1;
          expect(letter.test(blank.before) || letter.test(blank.after), reference).toBe(false);
        }
      }
    }
    expect(checked).toBe(300);
  });
});

describe('ISC-57 · no built cloze card hides only a joining word', () => {
  test('built cards hiding only a joining word: never', () => {
    let cards = 0;
    let joinersSeen = 0;
    for (const { reference, text } of corpus()) {
      const built = buildPile(reference, text);
      joinersSeen += built.words.filter((w) => JOINING_WORDS.has(w.toLowerCase().replace(/[^\p{L}]/gu, ''))).length;
      for (const note of clozeNotes(built.reference, built.text, built.pile)) {
        for (const b of blanksOf(note)) {
          cards += 1;
          const hidden = b.hidden.toLowerCase().split(/[^\p{L}\p{N}'’-]+/u).filter(Boolean);
          expect(hidden.every((w) => JOINING_WORDS.has(w)), `${reference}: a card hides only "${b.hidden}"`).toBe(false);
        }
      }
    }
    // Audit the audit: the verses were full of joining words, so the property had something to refuse.
    expect(joinersSeen).toBeGreaterThan(3000);
    expect(cards).toBeGreaterThan(10_000);
  });

  test('every built pile reads back through the editor\'s check unchanged', () => {
    for (const { reference, text } of corpus().slice(0, 400)) {
      const built = buildPile(reference, text);
      expect(readPile(JSON.parse(JSON.stringify(built.pile)), built.text), reference).toEqual(built.pile);
    }
  });
});

describe('ISC-59 · the builder proposes only piles Save accepts', () => {
  // Review of P7a (2026-11-15): "heart" 61 times built a words note of 61 blanks, which Save refused.
  test('every built pile passes the save check, or the builder refuses the passage', () => {
    const rnd = random(59);
    const texts: string[] = [Array(61).fill('heart').join(' '), Array(400).fill('mercy and peace').join(' '), Array(3000).fill('light').join(' ')];
    for (let i = 0; i < 200; i++) texts.push(Array.from({ length: between(rnd, 1, 12) }, () => madeUpVerse(rnd)).join(' '));
    let built = 0;
    for (const text of texts) {
      let pile: Pile;
      try {
        pile = buildPile('Psalm 1:1', text).pile;
      } catch (e) {
        expect((e as Error).name === 'PileError' || (e as Error).constructor.name === 'PileError', String(e)).toBe(true);
        continue;
      }
      built += 1;
      expect(() => readPile(pile, buildPile('Psalm 1:1', text).text), text.slice(0, 60)).not.toThrow();
    }
    expect(built).toBeGreaterThan(200);
  });
});
