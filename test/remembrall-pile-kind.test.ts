// ISC-62's deterministic half (P7a): for ten verses Alex piled by hand in the Family Verses
// deck file, the pile the Burrow builds is the same kind of pile as his for at least eight. The cases
// are test/fixtures/remembrall-pile-kind.json (drawn from the deck file, read only); the judged half
// is test/assay/remembrall-pile-kind.yaml, the same ten cases put to a judge.
//
// "The same kind" here, card kind by card kind, against what Alex's pile holds (his first-letters
// card is not built, ISA Decisions 11:40; meaning cards are P7b's):
//   - a words note whose every blank is one word, with between half and twice his number of blanks;
//   - a phrases note with a blank of two or more words, between half and twice his number of blanks;
//   - when he has a second, bigger-piece note (the clause pass), one of those too, of two or more blanks;
//   - the reference-and-verse card with its reverse;
//   - at least one "What verse is this?" card, within one of his count.
import { describe, expect, test } from 'bun:test';
import { buildPile, spanText, type Pile } from '../server/modules/scriptorium/study/pile.ts';

type AlexNote =
  | { pile: 'words' | 'phrases'; kind: 'cloze'; hides: string[] }
  | { pile: 'whole'; kind: string; shape: 'first-letters' | 'reference-and-verse' }
  | { pile: 'reversed'; kind: 'basic'; shows: string; back: string }
  | { pile: 'meaning'; kind: 'basic' };
type Case = { reference: string; text: string; alex: AlexNote[] };

const fixture = (await Bun.file(new URL('./fixtures/remembrall-pile-kind.json', import.meta.url)).json()) as { verses: Case[] };

const within = (ours: number, his: number) => ours >= Math.ceil(his / 2) && ours <= his * 2;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Every way the built pile is not the same kind as Alex's; empty when it is. */
export function kindDifferences(c: Case, built: Pile, text: string): string[] {
  const out: string[] = [];
  const his = (pile: string) => c.alex.filter((n) => n.pile === pile);
  const hisCloze = his('words').concat(his('phrases')) as Extract<AlexNote, { kind: 'cloze' }>[];
  const ourCloze = built.filter((i): i is Extract<Pile[number], { blanks: unknown }> => 'blanks' in i);
  const hisWords = hisCloze.find((n) => n.pile === 'words');
  const ourWords = ourCloze.find((i) => i.pile === 'words');
  if (hisWords) {
    if (!ourWords) out.push('no words note');
    else {
      if (!ourWords.blanks.every((b) => b.from === b.to)) out.push('a words blank of more than one word');
      if (!within(ourWords.blanks.length, hisWords.hides.length)) out.push(`words: ${ourWords.blanks.length} blanks, his ${hisWords.hides.length}`);
    }
  }
  const hisPhrases = hisCloze.filter((n) => n.pile === 'phrases');
  const ourPhrases = ourCloze.filter((i) => i.pile === 'phrases');
  if (hisPhrases[0]) {
    const ours = ourPhrases[0];
    if (!ours) out.push('no phrases note');
    else {
      if (!ours.blanks.some((b) => words(spanText(text, b)) >= 2)) out.push('no phrase of two or more words');
      if (!within(ours.blanks.length, hisPhrases[0].hides.length)) out.push(`phrases: ${ours.blanks.length} blanks, his ${hisPhrases[0].hides.length}`);
    }
  }
  if (hisPhrases[1] && !(ourPhrases[1] && ourPhrases[1].blanks.length >= 2)) out.push('no clause note');
  const hisWhole = (his('whole') as Extract<AlexNote, { pile: 'whole' }>[]).some((n) => n.shape === 'reference-and-verse');
  const ourWhole = built.some((i) => i.pile === 'whole' && i.reverse);
  if (hisWhole && !ourWhole) out.push('no reference-and-verse card with its reverse');
  const hisReversed = his('reversed').length;
  const ourReversed = built.filter((i) => i.pile === 'reversed').length;
  if (hisReversed > 0 && (ourReversed === 0 || Math.abs(ourReversed - hisReversed) > 1)) out.push(`reversed: ${ourReversed}, his ${hisReversed}`);
  return out;
}

describe('ISC-62 · the built pile is the same kind of pile as Alex\'s hand-made one', () => {
  test('the ten cases are ten of his verses, each with a hand-made words, phrases, whole and reversed card', () => {
    // Audit the audit: the corpus is the ten verses, each a full hand-made pile.
    expect(fixture.verses).toHaveLength(10);
    for (const c of fixture.verses) {
      for (const pile of ['words', 'phrases', 'whole', 'reversed']) expect(c.alex.some((n) => n.pile === pile), `${c.reference} ${pile}`).toBe(true);
    }
  });

  test('at least eight of the ten built piles are the same kind as his', () => {
    const verdicts = fixture.verses.map((c) => {
      const built = buildPile(c.reference, c.text);
      return { reference: c.reference, differences: kindDifferences(c, built.pile, built.text) };
    });
    const same = verdicts.filter((v) => v.differences.length === 0);
    // The differences are printed for the reader; the criterion is the count.
    for (const v of verdicts) if (v.differences.length) console.log(`  ${v.reference}: ${v.differences.join('; ')}`);
    expect(same.length).toBeGreaterThanOrEqual(8);
  });

  test('the check can tell a different kind of pile: a pile of whole-verse cards only fails every case', () => {
    for (const c of fixture.verses) {
      const lone: Pile = [{ pile: 'whole', picture: null, reverse: true }];
      expect(kindDifferences(c, lone, c.text).length, c.reference).toBeGreaterThan(0);
    }
  });
});
