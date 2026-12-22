// The house's name follows the house theme and the household's own choice everywhere it is shown: Bag End in
// Middle-earth, The Burrow by default, and a chosen name always (shared/lexicon.ts).
import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { withHouseWords } from '../client/src/api.ts';
import { Masthead } from '../client/src/ui.tsx';
import { Masthead as FrontMasthead } from '../client/src/wall/front/Masthead.tsx';
import { WallHeader } from '../client/src/wall/home/WallHeader.tsx';
import { setWords, stampedTheme, words } from '../client/src/words.ts';
import { openDb } from '../server/db.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { houseWords } from '../server/lib/house-words.ts';
import { allMigrations } from '../server/modules/index.ts';

afterEach(() => setWords({}));

const header = () => renderToStaticMarkup(<WallHeader now={new Date('2026-12-21T23:00:00Z')} lost={null} />);

describe('the house name on screen', () => {
  test('by default every surface reads as it shipped', () => {
    expect(header()).toContain('<div class="wall-word">THE BURROW<small>');
    expect(renderToStaticMarkup(<Masthead />)).toContain('The <span class="drop">Burrow</span>');
    expect(renderToStaticMarkup(<FrontMasthead />)).toContain('alt="The Daily Burrow"');
  });

  test('Middle-earth is Bag End, from the same answer the wall and the session read', () => {
    withHouseWords({ house: { theme: 'middle-earth', kids: 'on', pin: 'on' }, branding: { houseName: 'The Burrow', dailyTitle: 'The Daily Burrow', coinName: 'Burrow Koin' } });
    expect(words().house.name).toBe('Bag End');
    expect(words().mapTitle).toBe('Map of Bag End');
    expect(header()).toContain('<div class="wall-word">BAG END<small>');
    expect(renderToStaticMarkup(<Masthead />)).toContain('<span class="drop">Bag End</span>');
    // The painted front-page title spells The Daily Burrow, so another title is set in type.
    expect(renderToStaticMarkup(<FrontMasthead />)).toBe('<h1 class="wall-front-title">The Shire Chronicle</h1>');
  });

  test('a longer chosen name is set smaller on the wall, in the room THE BURROW takes', () => {
    setWords({ branding: { houseName: 'Rosewood Cottage' } });
    expect(header()).toContain('<span class="wall-word-long" style="font-size:0.625em">ROSEWOOD COTTAGE</span>');
  });

  test('an answer that carries no words leaves them alone', () => {
    setWords({ theme: 'middle-earth' });
    withHouseWords({});
    expect(words().house.name).toBe('Bag End');
  });

  test('before any answer the stamped look says which theme the house wears', () => {
    expect(stampedTheme('shire-christmas')).toBe('middle-earth');
    for (const word of [undefined, 'base', 'christmas', 'winter']) expect(stampedTheme(word)).toBe('wizarding');
  });

  test('the wall takes its words from each read of the panel', () => {
    expect(readFileSync(join(import.meta.dir, '../client/src/wall/WallPage.tsx'), 'utf8')).toContain("call<WallPanel>('/api/panel', { signal }).then(withHouseWords)");
  });

  test('no screen spells the name itself', () => {
    const root = join(import.meta.dir, '../client/src');
    const spelled = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name))
      .flatMap((name) => {
        const code = readFileSync(join(root, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
        return /\bthe (?:<[^>]+>)?burrow\b(?! Koin)/i.test(code) ? [name] : [];
      });
    expect(spelled).toEqual([]);
  });
});

test('the server says the same name', () => {
  const db = openDb(':memory:', allMigrations());
  expect(houseWords(db).house.name).not.toBe('Bag End');
  setHouseSettings(db, { theme: 'middle-earth' });
  expect(houseWords(db).theme).toBe('middle-earth');
  db.close();
});
