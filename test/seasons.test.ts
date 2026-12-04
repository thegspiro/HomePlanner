// The house's season by date (shared/christmas.ts seasonForDay), the first-paint reader
// (seasonFromTheme), the server's fallback when no module answers a season (houseSeason), and the
// four everyday palettes in design/tokens.css: the same token set as BASE, and AA contrast on the
// pairings the app paints.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVERYDAY_THEMES, THEME_NAMES, seasonForDay, seasonFromTheme, type SeasonPayload } from '../shared/christmas.ts';
import { houseSeason } from '../server/app.ts';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';

describe('seasonForDay', () => {
  const cases: [string, SeasonPayload['name'], SeasonPayload['theme']][] = [
    ['2026-01-06', 'christmas', 'christmas'],
    ['2026-01-07', 'base', 'winter'],
    ['2028-02-29', 'base', 'winter'],
    ['2026-03-01', 'base', 'spring'],
    ['2026-05-31', 'base', 'spring'],
    ['2026-06-01', 'base', 'summer'],
    ['2026-08-31', 'base', 'summer'],
    ['2026-09-01', 'base', 'fall'],
    ['2026-10-14', 'base', 'fall'],
    ['2026-10-15', 'halloween', 'halloween'],
    ['2026-10-31', 'halloween', 'halloween'],
    ['2026-11-01', 'base', 'fall'],
    ['2026-11-30', 'base', 'fall'],
    ['2026-12-01', 'christmas', 'christmas'],
    ['2026-12-31', 'christmas', 'christmas'],
  ];
  for (const [day, name, theme] of cases) {
    test(`${day} is ${theme}`, () => expect(seasonForDay(day)).toEqual({ name, theme }));
  }

  test('anything that is not a day key paints Everyday', () => {
    for (const bad of ['', '2026-13-01', '2026-00-10', '2026-12-32', 'December 3', '2026-12-03T10:00']) {
      expect(seasonForDay(bad)).toEqual({ name: 'base', theme: 'base' });
    }
  });
});

describe('seasonFromTheme', () => {
  test('every known theme word paints itself, under its season', () => {
    expect(seasonFromTheme('winter')).toEqual({ name: 'base', theme: 'winter' });
    expect(seasonFromTheme('halloween')).toEqual({ name: 'halloween', theme: 'halloween' });
    expect(seasonFromTheme('christmas-evergreen')).toEqual({ name: 'christmas', theme: 'christmas-evergreen' });
    expect(seasonFromTheme('base')).toEqual({ name: 'base', theme: 'base' });
  });

  test('an unknown or missing word is Everyday', () => {
    for (const bad of [undefined, null, '', 'narnia', 'WINTER']) expect(seasonFromTheme(bad)).toEqual({ name: 'base', theme: 'base' });
  });
});

describe('houseSeason with no module answering', () => {
  test('the house day decides, in the house time zone', () => {
    const db = openDb(':memory:', allMigrations());
    const at = (iso: string) => houseSeason(db, { userId: null, family: true, today: new Date(iso) }, []);
    expect(at('2026-07-04T16:00:00Z')).toEqual({ name: 'base', theme: 'summer' });
    expect(at('2026-10-20T16:00:00Z')).toEqual({ name: 'halloween', theme: 'halloween' });
    expect(at('2026-12-03T16:00:00Z')).toEqual({ name: 'christmas', theme: 'christmas' });
    db.close();
  });

  test('a module that answers still wins', () => {
    const db = openDb(':memory:', allMigrations());
    const answering = [{ id: 'x', season: () => ({ name: 'base', look: 'base' }) }] as never;
    expect(houseSeason(db, { userId: null, family: true, today: new Date('2026-12-03T16:00:00Z') }, answering)).toEqual({ name: 'base', theme: 'base' });
    db.close();
  });
});

describe('design/tokens.css everyday palettes', () => {
  const css = readFileSync(join(import.meta.dir, '..', 'design', 'tokens.css'), 'utf8');
  function block(theme: string): Map<string, string> {
    const start = css.indexOf(`:root[data-theme="${theme}"]`);
    expect(start, `${theme} block`).toBeGreaterThan(-1);
    const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
    return new Map([...body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
  }
  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  }
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const TEXT_PAIRS: [string, string][] = [
    ['--ink', '--surface'], ['--ink', '--surface-3'], ['--ink-2', '--surface'], ['--ink-2', '--surface-3'],
    ['--accent-ink', '--surface'], ['--accent-ink', '--surface-3'], ['--gold-ink', '--surface-3'], ['--accent-2', '--surface'],
    ['--on-bg', '--bg'], ['--on-bg-2', '--bg'], ['--on-bg-2', '--bg-2'], ['--on-accent', '--bg'], ['--on-ok', '--bg'],
    ['--surface', '--accent'], ['--disabled-ink', '--disabled-bg'],
  ];

  test('every everyday theme is a known theme word', () => {
    for (const theme of EVERYDAY_THEMES) expect(THEME_NAMES as readonly string[]).toContain(theme);
  });

  for (const theme of EVERYDAY_THEMES) {
    test(`${theme} carries exactly BASE's tokens`, () => {
      expect([...block(theme).keys()].sort()).toEqual([...block('base').keys()].sort());
    });
    test(`${theme} text meets WCAG AA (4.5:1) on every painted pairing`, () => {
      const tokens = block(theme);
      const low = TEXT_PAIRS
        .map(([fg, bg]) => [`${fg} on ${bg}`, contrast(tokens.get(fg)!, tokens.get(bg)!)] as const)
        .filter(([, ratio]) => ratio < 4.5);
      expect(low).toEqual([]);
    });
  }
});
