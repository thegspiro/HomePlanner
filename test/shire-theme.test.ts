// The Shire, the look of the Middle-earth house theme (shared/christmas.ts dressSeason): which word each
// house day paints, that the document, the session and the wall agree on it, and that its six token blocks
// (design/tokens.css), its artwork and its stylesheet are whole, readable and kept to themselves.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paintSeason } from '../client/src/painted-season.ts';
import { houseSeason, staticFile } from '../server/app.ts';
import { openDb } from '../server/db.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { allMigrations } from '../server/modules/index.ts';
import { dressSeason, SHIRE_THEMES, seasonForDay, seasonFromTheme } from '../shared/christmas.ts';
import { themeHex, themeTokens, tokensCss } from './fixtures/christmas-looks.ts';

const ROOT = join(import.meta.dir, '..');
const viewer = (iso: string) => ({ userId: null, family: true, today: new Date(iso) });

describe('the season in the house theme\'s look', () => {
  const days: [string, string, string][] = [
    ['2026-02-10', 'base', 'shire-winter'],
    ['2026-04-10', 'base', 'shire-spring'],
    ['2026-07-04', 'base', 'shire-summer'],
    ['2026-10-14', 'base', 'shire-fall'],
    ['2026-10-15', 'halloween', 'shire-halloween'],
    ['2026-10-31', 'halloween', 'shire-halloween'],
    ['2026-11-01', 'base', 'shire-fall'],
    ['2026-12-01', 'christmas', 'shire-christmas'],
    ['2027-01-06', 'christmas', 'shire-christmas'],
    ['2027-01-07', 'base', 'shire-winter'],
  ];
  for (const [day, name, theme] of days) {
    test(`Middle-earth on ${day} is ${theme}`, () => {
      expect(dressSeason(seasonForDay(day), 'middle-earth')).toEqual({ name, theme } as never);
      expect(dressSeason(seasonForDay(day), 'wizarding')).toEqual(seasonForDay(day));
    });
  }

  test('a season with no Shire drawing keeps its own look', () => {
    expect(dressSeason({ name: 'base', theme: 'base' }, 'middle-earth')).toEqual({ name: 'base', theme: 'base' });
    expect(dressSeason({ name: 'christmas', theme: 'christmas-evergreen' }, 'middle-earth')).toEqual({ name: 'christmas', theme: 'christmas-evergreen' });
  });

  test('a stamped Shire word reads back as its season', () => {
    for (const theme of SHIRE_THEMES) {
      const name = theme === 'shire-halloween' ? 'halloween' : theme === 'shire-christmas' ? 'christmas' : 'base';
      expect(seasonFromTheme(theme)).toEqual({ name, theme });
    }
    expect(seasonFromTheme('shire-monsoon')).toEqual({ name: 'base', theme: 'base' });
  });
});

describe('the served look', () => {
  let dist: string;
  beforeAll(() => {
    dist = mkdtempSync(join(tmpdir(), 'shire-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html lang="en" data-theme="base"><body></body></html>');
  });
  afterAll(() => rmSync(dist, { recursive: true, force: true }));

  test('switching the house theme switches the look, and switching back restores it', async () => {
    const db = openDb(':memory:', allMigrations());
    const at = () => houseSeason(db, viewer('2026-12-21T22:00:00Z'), []);
    expect(at()).toEqual({ name: 'christmas', theme: 'christmas' });
    setHouseSettings(db, { theme: 'middle-earth' });
    expect(at()).toEqual({ name: 'christmas', theme: 'shire-christmas' });
    const html = await staticFile('/panel', dist, () => at().theme).text();
    expect(html).toContain('data-theme="shire-christmas"');
    setHouseSettings(db, { theme: 'wizarding' });
    expect(at()).toEqual({ name: 'christmas', theme: 'christmas' });
    db.close();
  });

  test('a module that answers a season still wins', () => {
    const db = openDb(':memory:', allMigrations());
    setHouseSettings(db, { theme: 'middle-earth' });
    const answering = [{ id: 'x', season: () => ({ name: 'christmas', look: 'christmas-evergreen' }) }] as never;
    expect(houseSeason(db, viewer('2026-12-21T22:00:00Z'), answering)).toEqual({ name: 'christmas', theme: 'christmas-evergreen' });
    db.close();
  });
});

describe('design/tokens.css, the Shire', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const CARD = ['--surface', '--surface-2', '--surface-3'];
  const GROUND = ['--bg', '--bg-2'];
  const PAIRS: [string, string][] = [
    ...['--ink', '--ink-2', '--accent-ink', '--gold-ink', '--cal-family', '--cal-work'].flatMap((ink) => CARD.map((bg): [string, string] => [ink, bg])),
    ...['--on-bg', '--on-bg-2', '--on-accent', '--on-ok'].flatMap((ink) => GROUND.map((bg): [string, string] => [ink, bg])),
    ['--on-bg-3', '--bg'], ['--accent-2', '--surface'], ['--surface', '--accent'], ['--disabled-ink', '--disabled-bg'],
    ['--on-bg-2', '--shire-door-1'], ['--on-bg-2', '--pat-door-1'],
  ];

  for (const theme of SHIRE_THEMES) {
    test(`${theme} carries every token BASE does, and the same ones as every other Shire season`, () => {
      const names = [...themeTokens(theme).keys()];
      expect([...themeTokens('base').keys()].filter((name) => !names.includes(name))).toEqual([]);
      expect(names.sort()).toEqual([...themeTokens('shire-summer').keys()].sort());
    });
    test(`${theme} text meets WCAG AA (4.5:1) on every painted pairing`, () => {
      const low = PAIRS
        .map(([ink, bg]) => [`${ink} on ${bg}`, contrast(themeHex(theme, ink), themeHex(theme, bg))] as const)
        .filter(([, ratio]) => ratio < 4.5);
      expect(low).toEqual([]);
    });
    test(`${theme} artwork is in the build and fetches nothing`, () => {
      const art = [...themeTokens(theme)].filter(([name]) => name.startsWith('--shire-art-'));
      expect(art).toHaveLength(6);
      for (const [, value] of art) {
        const path = /^url\('(\/shire\/[a-z-]+\.svg)'\)$/.exec(value)?.[1];
        expect(path, value).toBeDefined();
        const svg = readFileSync(join(ROOT, 'client', 'public', path!), 'utf8');
        expect(svg).toContain('viewBox=');
        expect(svg).not.toMatch(/<script|<foreignObject|\bon[a-z]+=|href=/i);
      }
    });
  }
});

describe('client/src/shire.css', () => {
  const css = readFileSync(join(ROOT, 'client', 'src', 'shire.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  test('every rule waits for a Shire theme, so no other look changes', () => {
    const selectors = [...css.matchAll(/(?:^|[{}])\s*([^{}]+?)\s*\{/g)].map((m) => m[1]!).filter((s) => !s.startsWith('@'));
    expect(selectors.length).toBeGreaterThan(10);
    expect(selectors.filter((s) => !s.startsWith(':root[data-theme^="shire-"] '))).toEqual([]);
  });

  test('the heading face is served by the house', () => {
    const url = /@font-face\s*\{[^}]*url\('([^']+)'\)/.exec(css)?.[1];
    expect(url).toBe('/shire/fondamento.woff2');
    expect(existsSync(join(ROOT, 'client', 'public', url!))).toBe(true);
    expect(tokensCss()).not.toMatch(/url\('https?:/);
  });
});

describe('an open screen follows the house', () => {
  test('a new season repaints the document, and the same one leaves it alone', () => {
    let writes = 0;
    const dataset = new Proxy({ theme: 'christmas' } as DOMStringMap, { set(on, key, value) { writes += 1; on[String(key)] = value; return true; } });
    paintSeason({ name: 'christmas', theme: 'christmas' }, { dataset });
    expect(writes).toBe(0);
    paintSeason({ name: 'christmas', theme: 'shire-christmas' }, { dataset });
    expect(dataset.theme).toBe('shire-christmas');
  });

  test('the wall paints the season each read of the panel brings', () => {
    const wall = readFileSync(join(ROOT, 'client', 'src', 'wall', 'WallPage.tsx'), 'utf8');
    expect(wall).toContain('setSeason(next.season ?? BASE_SEASON);');
    expect(wall).toContain('  usePaintedSeason(season);');
  });
});
