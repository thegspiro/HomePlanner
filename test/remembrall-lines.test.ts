import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { CardFace } from '../client/src/CardFace.tsx';
import { renderCard, type NoteRow } from '../server/modules/scriptorium/content.ts';

const poem =
  "She walks in beauty, like the night\nOf cloudless climes and starry skies;\nAnd all that's best of dark and bright\nMeet in her aspect and her eyes;\nThus mellowed to that tender light\nWhich heaven to gaudy day denies.";

function verse(text: string, mask: number[]): NoteRow {
  return {
    id: 'poem',
    deck_id: 'family-verses',
    kind: 'verse',
    reference: 'She Walks in Beauty',
    text,
    prompt: null,
    masks: JSON.stringify([mask]),
    source: null,
    sort: 0,
  };
}

describe('a verse keeps its lines through study', () => {
  test('a masked poem keeps all six lines and hides the same indexed word', () => {
    const card = renderCard(verse(poem, [18]), 'cloze:1');
    expect(card.prompt).toBe(
      "She walks in beauty, like the night\nOf cloudless climes and starry skies;\nAnd all that's best of ———— and bright\nMeet in her aspect and her eyes;\nThus mellowed to that tender light\nWhich heaven to gaudy day denies.",
    );
    expect(card.hidden).toEqual(['dark']);
    expect(card.answer).toBe(poem);
  });

  test('punctuation and the newline after a masked line-ending word survive', () => {
    const end = renderCard(verse(poem, [39]), 'cloze:1');
    expect(end.prompt).toEndWith('Which heaven to gaudy day ————.');
    expect(end.hidden).toEqual(['denies.']);

    const middle = renderCard(verse(poem, [12]), 'cloze:1');
    expect(middle.prompt).toContain('Of cloudless climes and starry ————;\nAnd all');
    expect(middle.hidden).toEqual(['skies;']);
  });

  test('a blank stanza line and the stored leading-space index survive', () => {
    const stanza = renderCard(verse('a b c d\n\ne f g h', [4]), 'cloze:1');
    expect(stanza.prompt).toBe('a b c d\n\n———— f g h');
    expect(stanza.hidden).toEqual(['e']);

    const leading = renderCard(verse(' alpha beta', [1]), 'cloze:1');
    expect(leading.prompt).toBe(' ———— beta');
    expect(leading.hidden).toEqual(['alpha']);
  });

  test('read-through, masked steps, and reveal give the six source lines their own blocks', () => {
    const cards = [renderCard(verse(poem, [18]), 'read'), renderCard(verse(poem, [18]), 'cloze:1')];
    const html = [
      renderToStaticMarkup(createElement(CardFace, { card: cards[0]!, shown: false })),
      renderToStaticMarkup(createElement(CardFace, { card: cards[1]!, shown: false })),
      renderToStaticMarkup(createElement(CardFace, { card: cards[1]!, shown: true })),
    ];
    expect(html).toHaveLength(3);
    expect(html[0]).toContain('class="verse poem"');
    expect(html[1]).toContain('class="cloze poem"');
    expect(html[2]).toContain('class="verse poem"');
    const starts = ['She walks', 'Of cloudless', 'And all that&#x27;s', 'Meet in her', 'Thus mellowed', 'Which heaven'];
    for (const rendered of html) {
      expect(rendered).toMatch(/class="(?:verse|cloze) poem"/);
      expect(rendered.match(/class="poem-line"/g)).toHaveLength(6);
      const blocks = rendered.split('<span class="poem-line">').slice(1);
      expect(blocks).toHaveLength(6);
      for (let index = 0; index < blocks.length; index++) {
        expect(blocks[index]!.replace(/<[^>]+>/g, '')).toContain(starts[index]!);
      }
    }
    const maskedThird = html[1]!.split('<span class="poem-line">')[3]!;
    expect(maskedThird).toContain("And all that&#x27;s best of");
    expect(maskedThird).toContain('class="blank"');
    expect(maskedThird).toContain(' and bright');
    expect(html[1]!.match(/class="blank"/g)).toHaveLength(1);
    expect(html[2]).toContain('<mark>dark</mark>');

    const css = readFileSync(new URL('../client/src/app.css', import.meta.url), 'utf8');
    for (const selector of ['verse', 'cloze']) {
      const rule = css.match(new RegExp(`\\.work \\.${selector}\\s*\\{([^}]*)\\}`))?.[1];
      expect(rule, `${selector} study rule exists`).toBeDefined();
      expect(rule).toMatch(/white-space\s*:\s*pre-line\s*;/);
    }
    const poemRule = css.match(/\.work \.poem\s*\{([^}]*)\}/)?.[1];
    const lineRule = css.match(/\.work \.poem-line\s*\{([^}]*)\}/)?.[1];
    expect(poemRule).toMatch(/text-align:\s*left/);
    expect(poemRule).toMatch(/font-size:\s*15px/);
    expect(poemRule).toMatch(/color:\s*var\(--ink\)/);
    expect(lineRule).toMatch(/display:\s*block/);
    expect(lineRule).toMatch(/padding-left:\s*1\.25em/);
    expect(lineRule).toMatch(/text-indent:\s*-1\.25em/);
  });

  test('a stanza break is one gap between four line blocks', () => {
    const card = renderCard(verse('a b\nc d\n\ne f\ng h', []), 'read');
    const html = renderToStaticMarkup(createElement(CardFace, { card, shown: false }));
    expect(html.match(/class="poem-line"/g)).toHaveLength(4);
    expect(html.match(/class="poem-gap"/g)).toHaveLength(1);
    expect(html).toMatch(/c d<\/span><span class="poem-gap"[^>]*><\/span><span class="poem-line">e f/);
  });

  test('a pasted CRLF stanza break is still one gap, without stray carriage returns', () => {
    const card = renderCard(verse('a b\r\nc d\r\n\r\ne f\r\ng h', []), 'read');
    const html = renderToStaticMarkup(createElement(CardFace, { card, shown: false }));
    expect(html.match(/class="poem-line"/g)).toHaveLength(4);
    expect(html.match(/class="poem-gap"/g)).toHaveLength(1);
    expect(html).toMatch(/c d<\/span><span class="poem-gap"[^>]*><\/span><span class="poem-line">e f/);
    expect(html).not.toContain('\r');
  });

  test('a carriage-return-only stanza also gets source lines and a gap', () => {
    const card = renderCard(verse('a b\rc d\r\re f\rg h', []), 'read');
    const html = renderToStaticMarkup(createElement(CardFace, { card, shown: false }));
    expect(html.match(/class="poem-line"/g)).toHaveLength(4);
    expect(html.match(/class="poem-gap"/g)).toHaveLength(1);
    expect(html).toMatch(/c d<\/span><span class="poem-gap"[^>]*><\/span><span class="poem-line">e f/);
  });

  test('spaces and tabs on an otherwise blank stanza line still make one gap', () => {
    const card = renderCard(verse('a b\nc d\n \t \ne f\ng h', []), 'read');
    const html = renderToStaticMarkup(createElement(CardFace, { card, shown: false }));
    expect(html.match(/class="poem-line"/g)).toHaveLength(4);
    expect(html.match(/class="poem-gap"/g)).toHaveLength(1);
    expect(html).toMatch(/c d<\/span><span class="poem-gap"[^>]*><\/span><span class="poem-line">e f/);
  });

  test('a blank at the end of a poem line retains its punctuation after the blank', () => {
    const card = renderCard(verse(poem, [12]), 'cloze:1');
    const html = renderToStaticMarkup(createElement(CardFace, { card, shown: false }));
    expect(html.match(/class="poem-line"/g)).toHaveLength(6);
    expect(html).toMatch(/starry <span class="blank"[^>]*><\/span><\/span><span>;<\/span><\/span><span class="poem-line"><span>And all/);
  });

  test('one-line verses retain the target markup exactly', () => {
    const card = renderCard(verse('Remember Scripture faithfully', [1]), 'cloze:1');
    const read = renderToStaticMarkup(createElement(CardFace, { card: renderCard(verse('Remember Scripture faithfully', [1]), 'read'), shown: false }));
    const masked = renderToStaticMarkup(createElement(CardFace, { card, shown: false }));
    const answer = renderToStaticMarkup(createElement(CardFace, { card, shown: true }));
    expect(read).toBe('<p class="ref">She Walks in Beauty</p><p class="verse">Remember Scripture faithfully</p><p class="read-aloud">read it out loud</p>');
    expect(masked).toBe('<p class="ref">She Walks in Beauty</p><p class="cloze"><span>Remember <span class="blank" aria-label="blank" role="img"></span></span><span> faithfully</span></p>');
    expect(answer).toBe('<p class="ref">She Walks in Beauty</p><p class="verse"><span>Remember</span><span> </span><mark>Scripture</mark><span> </span><span>faithfully</span></p>');
    for (const rendered of [read, masked, answer]) expect(rendered).not.toContain('poem');
  });
});
