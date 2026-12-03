// A cloze card on the new Remembrall's study screen (P8a, ISC-29): the front shows
// "[...]" where the card's own words are hidden, the back shows those words in bold, and the other
// clozes of the note read as plain words on both sides, as Anki's stock Cloze type renders them.
// Bold carries the answer, never colour alone (Alex is colourblind). Card text is invented.
import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CardFace } from '../client/src/screens/remembrall/CardFace.tsx';
import type { StudyCard } from '../client/src/api.ts';
import { MAYA } from './fixtures/remembrall-routes.ts';
import { field, studyHouse, textOf } from './fixtures/remembrall-client.ts';

const houses: Array<ReturnType<typeof studyHouse>> = [];
afterEach(() => {
  for (const h of houses.splice(0)) h.restore();
});

type Face = Pick<StudyCard, 'id' | 'ord' | 'note'>;
const face = (card: Face, side: 'front' | 'back') => renderToStaticMarkup(createElement(CardFace, { card, side }));

const TEXT = '{{c1::The Lord}} is my {{c2::shepherd::who}}; I shall not {{c3::want}}.';

function cloze(ord: number, extra = ''): Face {
  return { id: `card-${ord}`, ord, note: { kind: 'cloze', fields: { text: field(TEXT), extra: field(extra) }, pile_kind: null } };
}

describe('ISC-29 · the cloze marker and the bold answer', () => {
  test('cloze front shows [...] and the back shows the hidden words in bold', async () => {
    // Card 1 hides c1: [...] on the front, its words bold on the back; c2 and c3 read as words.
    const front = face(cloze(0), 'front');
    expect(front).toContain('<b class="cloze">[...]</b>');
    expect(textOf(front)).toBe('[...] is my shepherd ; I shall not want .');
    expect(front).not.toContain('The Lord');
    const back = face(cloze(0), 'back');
    expect(back).toContain('<b class="cloze">The Lord</b>');
    expect(back.match(/<b class="cloze">/g)).toHaveLength(1);
    expect(textOf(back)).toBe('The Lord is my shepherd ; I shall not want .');

    // A hint shows in the brackets, as Anki shows it: [who].
    expect(face(cloze(1), 'front')).toContain('<b class="cloze">[who]</b>');
    expect(face(cloze(1), 'back')).toContain('<b class="cloze">shepherd</b>');

    // Back Extra sits beneath the text on the back only.
    expect(textOf(face(cloze(2, 'Psalm 23:1'), 'back'))).toBe('The Lord is my shepherd ; I shall not want . Psalm 23:1');
    expect(face(cloze(2, 'Psalm 23:1'), 'front')).not.toContain('Psalm 23:1');

    // The same through the real server and the real study screen.
    const h = studyHouse();
    houses.push(h);
    const deck = h.deck('Clozes', [MAYA], 'plain', { newPerDay: 5 });
    h.note(deck.id, 'cloze', { text: field(TEXT), extra: field('') }, 0, 3);
    h.signIn(MAYA);
    const s = await h.study(deck.slug);
    expect(s.view().props.view.card.ord).toBe(0);
    expect(s.html()).toContain('<b class="cloze">[...]</b>');
    s.view().props.onReveal();
    await s.settle();
    expect(s.html()).toContain('<b class="cloze">The Lord</b>');
  });

  test('a Basic card shows its front, then the front over the answer line and the back; a reversed card the other way round', () => {
    const note = { kind: 'basic_reversed' as const, fields: { front: field('<b>Psalm 23:1</b>'), back: field('The Lord is my shepherd') }, pile_kind: null };
    expect(face({ id: 'a', ord: 0, note }, 'front')).toBe('<div class="ak-card" data-side="front"><b>Psalm 23:1</b></div>');
    expect(face({ id: 'a', ord: 0, note }, 'back')).toBe(
      '<div class="ak-card" data-side="back"><b>Psalm 23:1</b><hr id="answer"/>The Lord is my shepherd</div>',
    );
    expect(face({ id: 'b', ord: 1, note }, 'front')).toBe('<div class="ak-card" data-side="front">The Lord is my shepherd</div>');
  });

  test('pictures and recordings render where the field has them, as elements, never as HTML', () => {
    const img = 'a'.repeat(32);
    const snd = 'b'.repeat(32);
    const note = {
      kind: 'basic' as const,
      fields: { front: ['Psalm 27:1', { t: 'img' as const, m: img }, { t: 'sound' as const, m: snd }], back: ['The Lord is my light', { t: 'sound' as const, m: snd }] },
      pile_kind: null,
    };
    const front = face({ id: 'p', ord: 0, note }, 'front');
    expect(front).toContain(`<img src="/api/media/${img}" alt=""/>`);
    expect(front).toContain(`<audio controls="" preload="auto" src="/api/media/${snd}" data-autoplay="1"></audio>`);
    // On the back the question's recording is not played again; the answer's is (Anki's autoplay).
    const back = face({ id: 'p', ord: 0, note }, 'back');
    expect(back.match(/data-autoplay="1"/g)).toHaveLength(1);
    expect(back.indexOf('data-autoplay')).toBeGreaterThan(back.indexOf('<hr id="answer"/>'));
    // Text that looks like markup stays text.
    const sly = { kind: 'basic' as const, fields: { front: ['<img src=x onerror=alert(1)>'], back: [] }, pile_kind: null };
    expect(face({ id: 's', ord: 0, note: sly }, 'front')).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
