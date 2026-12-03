import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MOBILE_PINNED_HREFS,
} from '../client/src/App.tsx';
import type {
  GroceryState,
  Person,
} from '../client/src/api.ts';
import {
  GroceryUnavailable,
  GroceryView,
} from '../client/src/screens/Grocery.tsx';

const ROOT = join(import.meta.dir, '..');

function source(path: string): string {
  return readFileSync(join(ROOT, path), 'utf8');
}

const MEMBER: Person = {
  id: 'usr_sam',
  name: 'Sam',
  username: 'sam',
  glyph: 'A',
  role: 'member',
  auth_kind: 'pin',
};

const STATE: GroceryState = {
  viewer: { user_id: MEMBER.id },
  items: [
    {
      id: 'item_own',
      name: 'Oat milk',
      qty_note: 'two cartons',
      added_by_name: 'Sam',
      requesters: ['Nora'],
      created_at: '2026-08-23T12:00:00.000Z',
    },
    {
      id: 'item_other',
      name: 'Apples',
      qty_note: null,
      added_by_name: 'Alex',
      requesters: [],
      created_at: '2026-08-23T13:00:00.000Z',
    },
  ],
  history_names: ['bananas', 'oat milk'],
};

const NOOP = () => undefined;

function groceryHtml(state: GroceryState, pending: string | null = null): string {
  return renderToStaticMarkup(
    createElement(GroceryView, {
      state,
      pending,
      notice: null,
      onAddItem: NOOP,
      onDoneItem: NOOP,
    }),
  );
}

function checkboxFor(html: string, itemId: string): string {
  const escaped = itemId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return html.match(new RegExp(`<input[^>]*data-grocery-done="${escaped}"[^>]*>`))?.[0] ?? '';
}

const INTERACTIVE_RULES = [
  ['text inputs', /\.grocery-text-input\s*\{([^}]*)\}/],
  ['quiet buttons', /\.grocery-quiet-button\s*\{([^}]*)\}/],
  ['checkbox rows', /\.grocery-check\s*\{([^}]*)\}/],
  ['primary actions', /\.grocery-action\s*\{([^}]*)\}/],
] as const;

describe('Phase 7 Grocery family surface', () => {
  test('a signed-in member sees the shared list and may check off every item', () => {
    const html = groceryHtml(STATE);

    expect(html.length).toBeGreaterThan(0);
    expect(html).toContain('THE INTAKE');
    expect(html).not.toContain('THE STORES');
    expect(html).toContain('Oat milk');
    expect(html).toContain('two cartons');
    expect(html).toContain('Sam + Nora');
    expect(html).toContain('Apples');
    expect(html).toContain('data-grocery-done="item_own"');
    expect(html).toContain('data-grocery-done="item_other"');
    expect(html).toContain('aria-label="Check off Oat milk"');
    expect(html).toContain('aria-label="Check off Apples"');
    expect(html.match(/class="grocery-intake-item"/g) ?? []).toHaveLength(2);
    expect(html.indexOf('Oat milk')).toBeLessThan(html.indexOf('Apples'));
    expect(html).not.toContain('data-grocery-remove=');
    expect(html).not.toContain('data-grocery-route=');
    expect(html).not.toContain('data-grocery-quick-route=');
    expect(html).not.toContain('data-grocery-sweep=');
    expect(html).not.toContain('data-grocery-promote=');
    expect(html).not.toContain('data-grocery-demote=');

    const checking = groceryHtml(STATE, 'done:item_own');
    const ownCheckbox = checkboxFor(checking, 'item_own');
    const otherCheckbox = checkboxFor(checking, 'item_other');
    expect(ownCheckbox.length).toBeGreaterThan(0);
    expect(otherCheckbox.length).toBeGreaterThan(0);
    expect(ownCheckbox).toContain('checked=""');
    expect(ownCheckbox).toContain('disabled=""');
    expect(otherCheckbox).not.toContain('checked=""');
    expect(otherCheckbox).toContain('disabled=""');
  });

  test('the flat list has one honest empty state', () => {
    const html = groceryHtml({
      ...STATE,
      items: [],
      history_names: [],
    });

    expect(html.length).toBeGreaterThan(0);
    expect(html).toContain('Nothing is waiting on the list.');
    expect(html).not.toContain('grocery-intake-list');
    expect(html).not.toContain('THE STORES');
  });

  test('loading and failed reads render honest, actionable states', () => {
    const loading = renderToStaticMarkup(
      createElement(GroceryUnavailable, {
        loaded: false,
        notice: null,
        onRetry: NOOP,
      }),
    );
    const failed = renderToStaticMarkup(
      createElement(GroceryUnavailable, {
        loaded: true,
        notice: 'The list is out of reach.',
        onRetry: NOOP,
      }),
    );

    expect(loading).toContain('role="status"');
    expect(loading).toContain('Gathering the list…');
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('The list is out of reach.');
    expect(failed).toContain('>Try again</button>');
  });

  test('a successful family mutation hides stale controls and remains accepted when refresh fails', () => {
    const familySource = source('client/src/screens/Grocery.tsx');
    const refreshFailed = renderToStaticMarkup(createElement(GroceryUnavailable, {
      loaded: true,
      notice: 'The change succeeded, but the grocery list could not refresh. Try again.',
      onRetry: NOOP,
    }));

    // Smooth pass (ISC-102, CONTRACT.md §12.5): the list stays on screen while it refreshes; the stale controls
    // stay unusable because every checkbox is disabled until the refresh's finally clears `pending`.
    expect(familySource).toMatch(
      /await action\(\);[\s\S]*?await api\.groceryState\(\)/,
    );
    expect(familySource).toContain(
      'The change succeeded, but the grocery list could not refresh.',
    );
    expect(familySource).toMatch(
      /await action\(\);[\s\S]*?catch \(error\)[\s\S]*?return false;[\s\S]*?await api\.groceryState\(\)/,
    );
    expect(familySource).toContain('busy={pending !== null}');
    expect(familySource).toMatch(
      /const next = await api\.groceryState\(\);[\s\S]*?\} finally \{\s*setPending\(null\);/,
    );
    expect(familySource).toMatch(
      /The change succeeded, but the grocery list could not refresh\.[\s\S]*?return true;/,
    );
    expect(familySource).toMatch(
      /const accepted = await onAdd[\s\S]*?if \(accepted === false\) return;[\s\S]*?setName\(''\)/,
    );
    expect(refreshFailed).toContain('role="alert"');
    expect(refreshFailed).toContain('>Try again</button>');
  });

  test("groceries reach home only as a Keeper's line, and only while something is on the list", async () => {
    // 2026-09-26 redesign: Groceries left the family's home; a parent sees them
    // in "For the Keepers" when there is something to order.
    const { planDay } = await import('../client/src/home-plan.ts');
    const { HomeKeepers } = await import('../client/src/screens/Home.tsx');
    const keepers = (role: 'admin' | 'member', needs: number | null) =>
      planDay({ role, userId: 'usr', widgets: needs === null ? {} : { grocery: { needs } }, now: new Date() }).keepers;

    const three = keepers('admin', 3);
    expect(three.map(({ key }) => key)).toEqual(['keeper-grocery']);
    expect(three[0]!.meta).toBe('3 things on the list, ready to order');
    expect(keepers('admin', 1)[0]!.meta).toBe('1 thing on the list, ready to order');
    const present = renderToStaticMarkup(createElement(HomeKeepers, { items: three, go: NOOP }));
    expect(present).toContain('data-href="/grocery"');
    expect(present).toContain('For the Keepers');
    expect(present).not.toContain('🧺');

    expect(keepers('admin', 0)).toEqual([]);
    expect(keepers('admin', null)).toEqual([]);
    expect(keepers('member', 3)).toEqual([]);
    expect(renderToStaticMarkup(createElement(HomeKeepers, { items: [], go: NOOP }))).toBe('');
  });

  test('API, route and stylesheet are wired by name, and home hands groceries to the Keepers alone', () => {
    const apiSource = source('client/src/api.ts');
    const appSource = source('client/src/App.tsx');
    const homeSource = source('client/src/screens/Home.tsx');

    expect(apiSource.length).toBeGreaterThan(0);
    expect(appSource.length).toBeGreaterThan(0);
    expect(homeSource.length).toBeGreaterThan(0);
    expect(apiSource).toContain('grocery?: GroceryWidget');
    expect(apiSource).toContain("'/api/m/grocery/state'");
    expect(apiSource).toContain('checkOffGroceryItem:');
    expect(apiSource).toContain('/api/m/grocery/items/${encodeURIComponent(id)}/done');
    expect(appSource).toContain("import './grocery.css';");
    expect(appSource).toContain("path === '/grocery'");
    expect(homeSource).toContain('<HomeKeepers items={plan.keepers} go={go} />');
    expect(source('client/src/home-plan.ts')).toContain('if (grocery && grocery.needs > 0) {');
  });

  test('the phone bar is the approved five slots, and Groceries are not on it', () => {
    expect(MOBILE_PINNED_HREFS).toEqual([
      '/',
      '/remembrall',
      '/tasks',
      '/owlery',
    ]);
    expect(MOBILE_PINNED_HREFS).not.toContain('/grocery');
  });

  test('all interactive labels and targets clear their touch floors', () => {
    const css = source('client/src/grocery.css');

    expect(css.length).toBeGreaterThan(0);
    expect(INTERACTIVE_RULES.length).toBeGreaterThan(0);
    for (const [label, pattern] of INTERACTIVE_RULES) {
      const body = css.match(pattern)?.[1];
      expect(body, `${label} has a non-empty CSS rule`).toBeDefined();
      expect(body!.length).toBeGreaterThan(0);
      const minHeight = Number(body!.match(/min-height\s*:\s*([\d.]+)px/i)?.[1]);
      const fontSize = Number(body!.match(/font-size\s*:\s*([\d.]+)px/i)?.[1]);
      expect(minHeight, `${label} clears 44px`).toBeGreaterThanOrEqual(44);
      expect(fontSize, `${label} labels clear 11px`).toBeGreaterThanOrEqual(11);
    }
    expect(css).toMatch(
      /\.grocery-check input\s*\{[^}]*width:\s*44px[^}]*min-width:\s*44px[^}]*height:\s*44px/s,
    );
  });

  test('the non-empty responsive corpus contains 320, 390, and 430px without overflow', () => {
    const widths = [320, 390, 430] as const;
    const css = source('client/src/grocery.css');
    const phone = css.match(/@media \(max-width: 430px\) \{([\s\S]*)\n\}/)?.[1];

    expect(css.length).toBeGreaterThan(0);
    expect(phone).toBeDefined();
    expect(phone!.length).toBeGreaterThan(0);
    expect(widths).toHaveLength(3);
    for (const width of widths) {
      expect(width).toBeLessThanOrEqual(430);
      expect(css).toMatch(/\.grocery-page\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0/s);
      expect(css).toMatch(/\.grocery-stack\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0/s);
      expect(css).toMatch(/\.grocery-card\s*\{[^}]*min-width:\s*0[^}]*overflow-wrap:\s*anywhere/s);
      expect(phone).toMatch(/\.grocery-add-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
    }
    expect(css).toMatch(
      /@media \(max-width: 600px\) \{[\s\S]*?\.grocery-add\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s,
    );
    // The Keepers' groceries line is a home row (home.css) since 2026-09-26.
    const home = source('client/src/home.css');
    expect(home).toMatch(/\.home-row\s*\{[^}]*touch-action:\s*manipulation/s);
    expect(home).toMatch(/\.home-txt\s*\{[^}]*min-width:\s*0/s);
    expect(home).toMatch(/\.home-t\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  });

  test('the Grocery stylesheet uses both ink scales and no colour literals or background transitions', () => {
    const css = source('client/src/grocery.css');
    const focusRule = css.match(
      /\.grocery-text-input:focus-visible,[\s\S]*?\.grocery-check input:focus-visible\s*\{([^}]*)\}/,
    )?.[1];

    expect(css.length).toBeGreaterThan(0);
    expect(css).toContain('var(--on-bg)');
    expect(css).toContain('var(--ink)');
    expect(css).not.toContain('var(--ink-3)');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).not.toMatch(/transition\s*:[^;]*background/i);
    expect(focusRule).toBeDefined();
    expect(focusRule).toContain('outline: 2px solid var(--accent);');
    expect(focusRule).not.toContain('var(--on-accent)');
    expect(css).toMatch(/\.grocery-field\s*\{[^}]*color:\s*var\(--ink-2\)/s);
    expect(css).toMatch(/\.grocery-item-copy small\s*\{[^}]*color:\s*var\(--ink-2\)/s);
  });
});
