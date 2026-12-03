// The house's words (shared/lexicon.ts and client/src/words.ts): the default theme with the default
// branding reads exactly as the app shipped; a household's chosen name flows into every sentence
// form; and the Middle-earth defaults stand in only for values nobody chose.
import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { lexicon, THEME_BRANDING, isThemeId } from '../shared/lexicon.ts';
import { setWords, words } from '../client/src/words.ts';
import { LOST_WORDS } from '../client/src/wall/views/add-event/flow.ts';
import { FAILURE_WORDS } from '../client/src/screens/remembrall/Study.tsx';
import { WALL_MAP_WORDS } from '../client/src/wall/map/contract.ts';
import { ruleLine } from '../client/src/screens/remembrall/MeaningApproval.tsx';
import { ImpersonationBanner } from '../client/src/App.tsx';

afterEach(() => setWords({}));

describe('lexicon()', () => {
  test('defaults reproduce the shipped words', () => {
    const w = lexicon();
    expect(w.theme).toBe('wizarding');
    expect(w.house).toEqual({ name: 'The Burrow', mid: 'the Burrow', article: 'The', bare: 'Burrow' });
    expect(w.dailyTitle).toBe('The Daily Burrow');
    expect(w.coinName).toBe('Burrow Koin');
    expect(w.mapTitle).toBe('Map of the Burrow');
    expect(lexicon({ branding: { ...THEME_BRANDING.wizarding } })).toEqual(w);
  });

  test('a chosen house name without an article is used as-is in every form', () => {
    const w = lexicon({ branding: { houseName: 'Rosewood' } });
    expect(w.house).toEqual({ name: 'Rosewood', mid: 'Rosewood', article: '', bare: 'Rosewood' });
    expect(w.mapTitle).toBe('Map of Rosewood');
  });

  test('a chosen name with "The" lowercases only mid-sentence', () => {
    const w = lexicon({ branding: { houseName: '  The Lantern House ' } });
    expect(w.house).toEqual({ name: 'The Lantern House', mid: 'the Lantern House', article: 'The', bare: 'Lantern House' });
  });

  test('Middle-earth replaces unchosen values and keeps chosen ones', () => {
    const unchosen = lexicon({ theme: 'middle-earth', branding: { ...THEME_BRANDING.wizarding } });
    expect(unchosen.house.name).toBe('Bag End');
    expect(unchosen.dailyTitle).toBe('The Shire Chronicle');
    expect(unchosen.coinName).toBe('Silver Pennies');
    expect(unchosen.mapTitle).toBe('Map of Bag End');
    const chosen = lexicon({ theme: 'middle-earth', branding: { houseName: 'Rosewood', dailyTitle: 'Morning Post', coinName: 'Stars' } });
    expect([chosen.house.name, chosen.dailyTitle, chosen.coinName]).toEqual(['Rosewood', 'Morning Post', 'Stars']);
  });

  test('an unknown theme falls back to the default', () => {
    expect(isThemeId('middle-earth')).toBe(true);
    expect(isThemeId('narnia')).toBe(false);
    expect(lexicon({ theme: 'narnia' }).theme).toBe('wizarding');
  });
});

describe('client words store', () => {
  test('starts at the shipped defaults', () => {
    expect(words()).toEqual(lexicon());
    expect(LOST_WORDS.add).toBe("The wall lost the Burrow's answer, so it may be on the calendar. Check again: it is never added twice.");
    expect(FAILURE_WORDS.act).toBe('Not saved: that did not reach the Burrow.');
    expect(WALL_MAP_WORDS.cartoucheTitle).toBe('Map of the Burrow');
    expect(ruleLine().startsWith('The Burrow drafted these')).toBe(true);
  });

  test('a household name reaches tables, constants and rendered components', () => {
    setWords({ branding: { houseName: 'Rosewood', dailyTitle: 'The Daily Burrow', coinName: 'Burrow Koin' } });
    expect(LOST_WORDS.remove).toBe("The wall lost Rosewood's answer, so it may be off the calendar. Check again.");
    expect(FAILURE_WORDS.undo).toBe('Undo did not reach Rosewood.');
    expect(WALL_MAP_WORDS.cartoucheTitle).toBe('Map of Rosewood');
    expect(ruleLine().startsWith('Rosewood drafted these')).toBe(true);
    const html = renderToStaticMarkup(
      createElement(ImpersonationBanner, { as: { id: 'u', name: 'Guest', glyph: '🙂', role: 'guest' } as never, onExit: () => {} }),
    );
    expect(html).toContain('seeing Rosewood as');
  });
});
