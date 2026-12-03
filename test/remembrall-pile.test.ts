// The pile builder of Add a verse (P7a): pasting a reference and its text proposes a pile
// holding a whole-verse card, a reversed card, and cloze cards in two passes or more, single words and
// then phrases (ISC-55), in the deck order inside a verse (words, phrases, whole, reversed; meaning cards
// come from P7b). The builder is pure; its route writes no card.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parseSections } from '../server/seed.ts';
import { MAYA, ALEX, routeHouse, studyRowCounts } from './fixtures/remembrall-routes.ts';
import { PILE_PLACE } from '../server/modules/scriptorium/study/store.ts';
import { buildPile, pileFaces, pileNotes, REVERSED_PROMPT, spanText, verseWords } from '../server/modules/scriptorium/study/pile.ts';

const map = {
  verses: parseSections(readFileSync(new URL('../data/family-verses.md', import.meta.url), 'utf8')).map((s) => ({
    reference: s.heading,
    text: s.body,
  })),
};

/** The verses the family already holds, and a few shapes they do not: one short line, two sentences, a list. */
const VERSES: { reference: string; text: string }[] = [
  ...map.verses,
  { reference: 'John 11:35', text: 'Jesus wept.' },
  { reference: '1 Thessalonians 5:16-18', text: 'Rejoice evermore. Pray without ceasing. In every thing give thanks: for this is the will of God in Christ Jesus concerning you.' },
  { reference: 'Galatians 5:22-23', text: 'But the fruit of the Spirit is love, joy, peace, longsuffering, gentleness, goodness, faith, Meekness, temperance: against such there is no law.' },
];

/** The kinds a built pile holds, in its order: whole, reversed, and each cloze note as a pass. */
function shape(reference: string, text: string) {
  const built = buildPile(reference, text);
  const passes = built.pile.flatMap((item) => ('blanks' in item ? [{ pile: item.pile, sizes: item.blanks.map((b) => verseWords(built.text).slice(b.from, b.to + 1).filter((w) => w.core).length) }] : []));
  return { built, passes };
}

describe('ISC-55 · a pasted verse produces a whole-verse card, a reversed card and cloze cards in two passes', () => {
  test('every pile holds a whole-verse card, a reversed card, a single-word pass and then a phrase pass', () => {
    // Audit the audit: the corpus is every verse the deck file holds, and more.
    expect(VERSES.length).toBeGreaterThanOrEqual(12);
    for (const { reference, text } of VERSES) {
      const { built, passes } = shape(reference, text);
      const kinds = built.pile.map((i) => i.pile);
      expect(kinds, reference).toContain('whole');
      expect(kinds, reference).toContain('reversed');
      expect(passes.length, `${reference}: two cloze passes or more`).toBeGreaterThanOrEqual(2);
      // The first pass hides single words, one card each; a later pass hides a phrase of two words or more.
      expect(passes[0]!.pile, reference).toBe('words');
      expect(passes[0]!.sizes.every((n) => n === 1), reference).toBe(true);
      expect(passes.slice(1).some((p) => p.pile === 'phrases' && p.sizes.some((n) => n >= 2)), reference).toBe(true);
      // Alex's order inside a verse (14:00): words, phrases, whole, reversed.
      const places = built.pile.map((i) => PILE_PLACE[i.pile]);
      expect(places, reference).toEqual([...places].sort((a, b) => a - b));
      expect(kinds, reference).not.toContain('meaning');
    }
  });

  test('the whole-verse card is the reference, then the verse, with its reverse card', () => {
    const v = map.verses[0]!;
    const built = buildPile(v.reference, v.text);
    const whole = built.pile.findIndex((i) => i.pile === 'whole');
    const notes = pileNotes(built.reference, built.text, built.pile);
    expect(notes[whole]!.kind).toBe('basic_reversed');
    const [card, reverse] = pileFaces(built.reference, built.text, built.pile)[whole]!;
    expect(card!.front).toBe(v.reference);
    expect(card!.back).toBe(`${v.reference}\n${v.text}`);
    expect(reverse!.front).toBe(v.text);
  });

  test('a reversed card asks "What verse is this?" over part of the verse, the reference on the back', () => {
    const v = map.verses.find((x) => x.reference === 'Psalm 27:1')!;
    const built = buildPile(v.reference, v.text);
    const faces = pileFaces(built.reference, built.text, built.pile);
    const reversed = built.pile.flatMap((item, i) => (item.pile === 'reversed' ? [{ item, face: faces[i]![0]! }] : []));
    expect(reversed.length).toBe(2);
    for (const { item, face } of reversed) {
      expect(face.front.startsWith(`${REVERSED_PROMPT}\n\n`)).toBe(true);
      expect(face.front).toContain(spanText(built.text, item.shows));
      expect(face.back.endsWith(`\n${v.reference}`)).toBe(true);
    }
    expect(reversed.map((r) => spanText(built.text, r.item.shows))).toEqual([
      'The LORD is my light and my salvation; whom shall I fear',
      'the LORD is the strength of my life; of whom shall I be afraid',
    ]);
  });

  test('a cloze card blanks its words as [...] on the front and gives the whole verse back', () => {
    const v = {
      reference: '2 Corinthians 5:17',
      text: 'Therefore if any man be in Christ, he is a new creature: old things are passed away; behold, all things are become new.',
    };
    const built = buildPile(v.reference, v.text);
    const words = pileFaces(built.reference, built.text, built.pile)[0]!;
    expect(words.length).toBe((built.pile[0] as { blanks: unknown[] }).blanks.length);
    for (const face of words) {
      expect(face.front).toContain('[...]');
      expect(face.back).toBe(`${v.reference}\n\n${v.text}\n`);
    }
    expect(words[0]!.front).toBe(`${v.reference}\n\n[...] if any man be in Christ, he is a new creature: old things are passed away; behold, all things are become new.`);
  });

  test('the same verse always builds the same pile', () => {
    for (const { reference, text } of VERSES.slice(0, 10)) expect(buildPile(reference, text)).toEqual(buildPile(reference, `  ${text.replace(/ /g, '\n ')} `));
  });
});

describe('the build route proposes and writes nothing', () => {
  test('POST /study/piles/build returns the pile, its words and every card\'s faces, and writes no card', async () => {
    const h = routeHouse();
    const before = studyRowCounts(h.db);
    const v = map.verses[1]!;
    for (const who of [ALEX, MAYA]) {
      const { status, body } = await h.call(who, 'POST', '/study/piles/build', { reference: v.reference, text: v.text });
      expect(status).toBe(200);
      const built = buildPile(v.reference, v.text);
      expect(body.pile).toEqual(built.pile);
      expect(body.words).toEqual(built.words);
      expect(body.faces).toEqual(pileFaces(built.reference, built.text, built.pile));
      expect(body.picture).toEqual({ status: 'not_asked', media_id: null, choices: ['accept', 'repaint', 'remove'] });
    }
    expect(studyRowCounts(h.db)).toEqual(before);
    expect(h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'scriptorium.study.pile.build'").get()!.n).toBe(2);
  });

  test('a verse of one word is refused with a reason', async () => {
    const h = routeHouse();
    const { status, body } = await h.call(ALEX, 'POST', '/study/piles/build', { reference: 'John 11:35', text: 'Wept.' });
    expect(status).toBe(400);
    expect(body.message).toBe('a verse needs at least two words');
  });
});
