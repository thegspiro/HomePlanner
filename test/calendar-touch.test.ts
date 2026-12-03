import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MOBILE_PINNED_HREFS,
  MobileNavigation,
  mobileNavigationModel,
} from '../client/src/App.tsx';
import type { NavItem } from '../client/src/api.ts';
import { CHRISTMAS_THEMES, themeBlock, tokenThemes } from './fixtures/christmas-looks.ts';

const ROOT = join(import.meta.dir, '..');

function source(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

/** Every rule body for a selector — the narrow lane redeclares some of them. */
function bodies(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`(^|[,{}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
    .map((match) => match[2] ?? '');
}

/** A phone-sized nav so the six slots are the ones a child actually taps. */
const NAV: NavItem[] = [
  { href: '/', label: 'Home', glyph: '🏠', order: 0 },
  { href: '/remembrall', label: 'The Remembrall', glyph: '📖', order: 1 },
  { href: '/prayer', label: 'Prayer', glyph: '🙏', order: 2 },
  { href: '/owlery', label: 'The Owlery', glyph: '🦉', order: 3 },
  { href: '/training', label: 'Training Grounds', glyph: '⚔', order: 4 },
  { href: '/calendar', label: 'The Calendar', glyph: '🗓', order: 5 },
  { href: '/tasks', label: 'Tasks', glyph: '✅', order: 6 },
];

/** Everything a finger can land on in The Calendar, and its declared floor. */
const TARGET_RULES = [
  '.cal-cell',
  '.cal-step',
  '.cal-view',
  '.cal-today-btn',
  '.cal-wk-day',
  '.cal-detail-close',
  '.cal-keeper-action',
  '.cal-keeper-link',
] as const;

/** Everything a reader reads inside or beside a control. */
const LABEL_RULES = [
  '.cal-cell-date',
  '.cal-chip',
  '.cal-cell-more',
  '.cal-weekday',
  '.cal-wk-head',
  '.cal-wk-chip',
  '.cal-wk-time',
  '.cal-view',
  '.cal-today-btn',
  '.cal-legend-label',
  '.cal-legend-note',
  '.cal-detail-time',
  '.cal-detail-where',
  '.cal-keeper-state',
  '.cal-keeper-action',
  '.cal-keeper-link',
] as const;

describe('The Calendar on glass', () => {
  test('the phone bar has four pinned destinations and five rendered slots, none of them the Calendar', () => {
    const html = renderToStaticMarkup(
      createElement(MobileNavigation, {
        nav: NAV,
        path: '/calendar',
        open: false,
        onOpenChange: () => undefined,
        onNavigate: () => undefined,
      }),
    );

    expect(NAV.length).toBeGreaterThan(0);
    expect(html.length).toBeGreaterThan(0);
    expect(MOBILE_PINNED_HREFS).toEqual([
      '/',
      '/remembrall',
      '/tasks',
      '/owlery',
    ]);
    expect(MOBILE_PINNED_HREFS).not.toContain('/calendar');
    // Five slots since 2026-09-26: four pinned plus More, the same for everyone.
    expect(html.match(/class="family-mobile-nav-item/g) ?? []).toHaveLength(5);
    expect(html).not.toContain('href="/calendar" class="family-mobile-nav-item');
    // The Calendar is reached from the sheet, where the server's nav puts it.
    expect(mobileNavigationModel(NAV).sheetOnly.map(({ href }) => href)).toContain('/calendar');
    expect(mobileNavigationModel(NAV).sheet.map(({ href }) => href)).toContain('/calendar');
  });

  test('every tappable rule declares at least a 44px box', () => {
    const css = source('client/src/calendar.css');

    expect(css.length).toBeGreaterThan(0);
    expect(TARGET_RULES.length).toBeGreaterThan(0);
    for (const selector of TARGET_RULES) {
      const rules = bodies(css, selector);
      expect(rules.length, `${selector} has at least one rule`).toBeGreaterThan(0);
      const floors = rules.flatMap((body) => [
        ...(body.match(/min-height\s*:\s*([\d.]+)px/g) ?? []),
        ...(body.match(/(?<!min-|max-)\bheight\s*:\s*([\d.]+)px/g) ?? []),
      ]);
      expect(floors.length, `${selector} declares a height floor`).toBeGreaterThan(0);
      for (const declaration of floors) {
        const value = Number(declaration.match(/([\d.]+)px/)![1]);
        expect(value, `${selector} keeps a 44px floor (${declaration})`).toBeGreaterThanOrEqual(44);
      }
    }
  });

  test('every label a control carries keeps an 11px source floor', () => {
    const css = source('client/src/calendar.css');

    expect(css.length).toBeGreaterThan(0);
    expect(LABEL_RULES.length).toBeGreaterThan(0);
    for (const selector of LABEL_RULES) {
      const rules = bodies(css, selector);
      expect(rules.length, `${selector} has at least one rule`).toBeGreaterThan(0);
      const sizes = rules.flatMap((body) => body.match(/font-size\s*:\s*([\d.]+)px/g) ?? []);
      expect(sizes.length, `${selector} declares a pixel font size`).toBeGreaterThan(0);
      for (const declaration of sizes) {
        const value = Number(declaration.match(/([\d.]+)px/)![1]);
        expect(value, `${selector} stays at or above 11px (${declaration})`).toBeGreaterThanOrEqual(11);
      }
    }
  });

  test('a chip’s words leave the screen but never the accessibility tree', () => {
    const css = source('client/src/calendar.css');
    const chipText = bodies(css, '.cal-chip-text');

    expect(chipText.length).toBeGreaterThan(1);
    for (const body of chipText) {
      expect(body.length).toBeGreaterThan(0);
      expect(body, 'the chip text is clipped, never display:none').not.toMatch(/display\s*:\s*none/i);
      expect(body, 'the chip text is never visibility:hidden').not.toMatch(/visibility\s*:\s*hidden/i);
    }
    // Clipped below the text breakpoint; printed above it.
    expect(chipText[0]).toMatch(/clip-path\s*:\s*inset\(50%\)/);
    expect(css).toMatch(/@media \(min-width: 700px\) \{[\s\S]*clip-path:\s*none/);
  });

  test('seven columns clear 44px on a 320px phone by arithmetic, not by hope', () => {
    const css = source('client/src/calendar.css');
    const narrowStart = css.indexOf('@media (max-width: 430px) {');
    const narrowEnd = css.indexOf('\n}', narrowStart);
    const narrow = css.slice(narrowStart, narrowEnd);

    expect(narrowStart).toBeGreaterThanOrEqual(0);
    expect(narrow.length).toBeGreaterThan(0);
    // 320 − 8px of rail − 2px of grid border = 310; 310 / 7 = 44.28.
    expect(narrow).toMatch(/\.cal-stack\s*\{\s*padding:\s*0 var\(--sp-1\);/);
    expect(source('design/tokens.css')).toMatch(/--sp-1:\s*4px/);
    expect(bodies(css, '.cal-weekdays,\n.cal-week')[0] ?? bodies(css, '.cal-week')[0])
      .toMatch(/gap:\s*0/);
    expect(bodies(css, '.cal-grid')[0]).toMatch(/border:\s*1px solid var\(--line-soft\)/);
    // The narrow lane is module-scoped: it never reaches outside the Calendar.
    for (const selector of narrow.match(/^\s{2}\.[\w-]+/gm) ?? []) {
      expect(selector.trim(), 'the narrow lane only touches Calendar classes')
        .toMatch(/^\.cal-/);
    }
  });

  test('the day detail is a sheet on glass and a column at the desk', () => {
    const css = source('client/src/calendar.css');

    expect(css).toMatch(/@media \(max-width: 1099px\) \{[\s\S]*\.card\.cal-detail\s*\{[\s\S]*position:\s*fixed/);
    expect(css).toMatch(/@media \(min-width: 1100px\) \{[\s\S]*\.cal-body\[data-open="true"\]/);
    // 100dvh, never a percentage against a min-height ancestor.
    expect(css).toContain('100dvh');
    expect(css).not.toMatch(/min-height:\s*100%/);
    // clip, never hidden — hidden makes a scroll container and kills sticky.
    expect(css).toContain('overflow-x: clip');
    expect(css).not.toMatch(/overflow-x:\s*hidden/);
    expect(css).toMatch(/env\(safe-area-inset-bottom\)/);
  });

  test('the non-empty style corpus carries no colour literal and no background transition', () => {
    const requested = ['client/src/calendar.css'];
    const styles = requested
      .filter((path) => existsSync(join(ROOT, path)))
      .map((path) => ({ path, content: source(path) }));

    expect(requested.length).toBeGreaterThan(0);
    expect(styles).toHaveLength(requested.length);
    for (const { path, content } of styles) {
      expect(content.length, `${path} is a non-empty sweep target`).toBeGreaterThan(0);
      expect(content, `${path} holds no colour literal`).not.toMatch(
        /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i,
      );
      expect(content, `${path} never transitions a background`).not.toMatch(
        /transition\s*:[^;]*background/i,
      );
      expect(content, `${path} never transitions a colour at all`).not.toMatch(
        /transition\s*:[^;]*colou?r/i,
      );
      // --ink-3 measures 3.43:1 on --surface-3 (the days outside the month)
      // and 3.93:1 on the --surface-2 half of a card gradient. Both are below
      // the project's floor, so the lightest ink on a card is --ink-2.
      expect(content, `${path} never reaches for the lightest card ink`).not.toMatch(
        /var\(--ink-3\)/,
      );
    }
  });

  test('the two feed inks exist in EVERY theme and in BOTH ink scales', () => {
    const tokens = source('design/tokens.css');
    // Christmas ISC-50: every theme in design/tokens.css, each block bounded by
    // its own closing brace, so a later block is never read as Halloween.
    expect(tokenThemes(tokens)).toEqual(expect.arrayContaining(['base', 'halloween', ...CHRISTMAS_THEMES]));
    const themes = tokenThemes(tokens).map((theme) => themeBlock(theme, tokens));
    const names = [
      '--cal-family',
      '--cal-work',
      '--cal-today',
      '--on-cal-family',
      '--on-cal-work',
      '--on-cal-today',
    ];

    expect(tokens.length).toBeGreaterThan(0);
    expect(themes.length).toBeGreaterThan(2);
    for (const block of themes) {
      expect(block.length).toBeGreaterThan(200);
      for (const name of names) {
        expect(block, `${name} is declared in this theme`).toContain(`${name}:`);
      }
    }
    // The screen only ever reaches them through var(); no literal escapes.
    const css = source('client/src/calendar.css');
    for (const name of names) expect(css).toContain(`var(${name})`);
  });
});
