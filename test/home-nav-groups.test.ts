import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MobileNavigation, SideGroup, mobileNavigationModel, navHrefIsActive } from '../client/src/App.tsx';
import type { NavItem } from '../client/src/api.ts';
import {
  BAR_LABELS,
  KEEPER_HREF,
  MOBILE_PINNED_HREFS,
  NAV_GROUPS,
  groupNavigation,
  navIcon,
  navLabel,
} from '../client/src/nav.ts';
import { MODULES, navigation } from '../server/modules/index.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const ADMIN_NAV: NavItem[] = navigation(MODULES, { admin: true, family: true });
const MEMBER_NAV: NavItem[] = navigation(MODULES, { admin: false, family: true });
const EMOJI = /\p{Extended_Pictographic}/u;

describe('ISC-18 the desk sidebar, grouped', () => {
  test('the Pensieve has its own basin icon and hangs in Together', () => {
    expect(navIcon('/pensieve')).toBe('basin');
    expect(NAV_GROUPS.find((group) => group.id === 'together')!.hrefs).toEqual(['/owlery', '/pensieve', '/family']);
    const door: NavItem = { label: 'Pensieve', glyph: '', href: '/pensieve', order: 0 };
    const together = groupNavigation([...ADMIN_NAV.filter(({ href }) => href !== '/pensieve'), door]).groups.find((group) => group.title === 'Together')!;
    expect(together.items.map(({ href }) => href)).toEqual(['/owlery', '/pensieve', '/family']);
  });
  test('Today on top, then the family groups in order, Keeper apart for admins', () => {
    const { groups, keeper } = groupNavigation(ADMIN_NAV);
    expect(groups.map((group) => group.title)).toEqual([null, 'Scripture & memory', 'The house', 'Together']);
    expect(groups[0]!.items.map(navLabel)).toEqual(['Today']);
    expect(groups[1]!.items.map(({ href }) => href)).toEqual(['/remembrall']);
    expect(groups[2]!.items.map(({ href }) => href)).toEqual(['/calendar', '/map', '/music', '/tasks', '/grocery', '/wall-settings']);
    expect(groups[3]!.items.map(({ href }) => href)).toEqual(['/owlery', '/pensieve', '/family']);
    expect(keeper?.href).toBe(KEEPER_HREF);
    expect(groups.flatMap((group) => group.items).some(({ href }) => href === KEEPER_HREF)).toBe(false);
  });

  test('a member gets the same groups and no Keeper door at all', () => {
    const { groups, keeper } = groupNavigation(MEMBER_NAV);
    expect(keeper).toBeNull();
    expect(groups.map((group) => group.title)).toEqual([null, 'Scripture & memory', 'The house', 'Together']);
    expect(MEMBER_NAV.some(({ href }) => href === '/wall-settings')).toBe(false);
    expect(navIcon('/wall-settings')).toBe('tv');
    expect(navHrefIsActive('/wall-settings', '/wall-settings')).toBe(true);
    expect(navHrefIsActive('/wall-settings', '/wall-settings/asks')).toBe(true);
  });

  test('an empty group is dropped rather than drawn as a bare heading', () => {
    const onlyHome = groupNavigation([{ label: 'Home', glyph: 'x', href: '/', order: 10 }]);
    expect(onlyHome.groups.map((group) => group.title)).toEqual([null]);
  });

  test('each group renders its heading and a drawn icon per door, never an emoji', () => {
    const { groups } = groupNavigation(ADMIN_NAV);
    const html = groups
      .map((group) => renderToStaticMarkup(createElement(SideGroup, { group, active: (href: string) => href === '/', go: () => undefined })))
      .join('');
    expect(html.length).toBeGreaterThan(0);
    for (const title of ['Scripture &amp; memory', 'The house', 'Together']) {
      expect(html).toContain(`<p class="navgroup-title" aria-hidden="true">${title}</p>`);
    }
    const doors = groups.flatMap((group) => group.items);
    expect(html.match(/<svg class="i ico"/g)?.length).toBe(doors.length);
    expect(html).not.toMatch(EMOJI);
    expect(html).toContain('href="/" class="on" aria-current="page"');
  });

  test('App hangs the Keeper door in the sidebar foot, not among the family groups', () => {
    const app = source('client/src/App.tsx');
    expect(app).toContain('const { groups: navGroups, keeper: keeperNav } = groupNavigation(visibleNav);');
    expect(app).toMatch(/<div className="side-foot">\s*\{keeperNav \?/);
    expect(app.indexOf('<SideGroup')).toBeLessThan(app.indexOf('<div className="side-foot">'));
  });
});

describe('ISC-19 the phone bar: five slots, short words, the same for everyone', () => {
  test('Today, Anki, Tasks, Letters and More', () => {
    expect([...MOBILE_PINNED_HREFS]).toEqual(['/', '/remembrall', '/tasks', '/owlery']);
    expect(MOBILE_PINNED_HREFS.map((href) => BAR_LABELS[href])).toEqual(['Today', 'Anki', 'Tasks', 'Letters']);
    const html = renderToStaticMarkup(createElement(MobileNavigation, {
      nav: MEMBER_NAV, path: '/', open: false, onOpenChange: () => undefined, onNavigate: () => undefined,
    }));
    expect(html.match(/class="family-mobile-nav-item/g)).toHaveLength(5);
    expect([...html.matchAll(/<span class="nm">([^<]*)<\/span>/g)].map((m) => m[1])).toEqual(['Today', 'Anki', 'Tasks', 'Letters', 'More']);
    expect(html).toContain('href="/" class="family-mobile-nav-item on" aria-current="page"');
    expect(html).not.toMatch(EMOJI);
  });

  test('the retired School-student swap is gone: App passes no school flag to the bar', () => {
    const app = source('client/src/App.tsx');
    expect(app).not.toContain('pinnedHrefsFor');
    expect(app).not.toContain('isSchoolStudent={');
    expect(mobileNavigationModel(ADMIN_NAV).pinned.map(({ href }) => href)).toEqual([...MOBILE_PINNED_HREFS]);
  });

  test('no label can be cut short at 320px: a static bound, checked again on real glass (ISC-24)', () => {
    const css = source('client/src/family-shell.css');
    const nm = css.match(/\.family-mobile-nav \.nm\s*\{([^}]*)\}/)?.[1] ?? '';
    const item = css.match(/\.family-mobile-nav \.family-mobile-nav-item\s*\{([^}]*)\}/)?.[1] ?? '';
    const bar = css.match(/\.family-mobile-nav\s*\{([^}]*)\}/)?.[1] ?? '';
    const fontPx = Number(nm.match(/font-size:\s*([\d.]+)px/)?.[1]);
    const trackEm = Number(nm.match(/letter-spacing:\s*([\d.]+)em/)?.[1]);
    const barPadX = Number(bar.match(/padding:\s*[\d.]+px\s+([\d.]+)px/)?.[1]);
    const itemPadX = Number(item.match(/padding:\s*[\d.]+px\s+([\d.]+)px/)?.[1]);
    expect([fontPx, trackEm, barPadX, itemPadX].every(Number.isFinite)).toBe(true);
    const column = (320 - 2 * barPadX) / 5 - 2 * itemPadX;
    const widest = Math.max(...[...Object.values(BAR_LABELS), 'More'].map((label) => label.length));
    expect(widest).toBeLessThanOrEqual(7);
    const sevenCaps = 'LETTERS'.split('').reduce((sum, ch) => sum + (ch === 'W' || ch === 'M' ? 0.9 : 0.72) * fontPx + trackEm * fontPx, 0);
    expect(sevenCaps).toBeLessThan(column);
  });
});

describe('ISC-20 every module in the registry keeps a door', () => {
  test('every registry module hangs in the sidebar groups, and in the More sheet', () => {
    expect(MODULES.length).toBe(8);
    const desk = groupNavigation(ADMIN_NAV);
    const deskHrefs = new Set([...desk.groups.flatMap((group) => group.items), ...(desk.keeper ? [desk.keeper] : [])].map(({ href }) => href));
    const sheet = renderToStaticMarkup(createElement(MobileNavigation, {
      nav: ADMIN_NAV, path: '/', open: true, onOpenChange: () => undefined, onNavigate: () => undefined,
    }));
    for (const module of MODULES) {
      expect(deskHrefs.has(module.nav.href), `${module.id} has a sidebar door`).toBe(true);
      expect(sheet, `${module.id} has a More-sheet door`).toContain(`href="${module.nav.href}"`);
    }
    for (const item of ADMIN_NAV) expect(deskHrefs.has(item.href), item.href).toBe(true);
    expect(deskHrefs.size).toBe(ADMIN_NAV.length);
  });

  test('a module the grouping has never heard of still gets a door, at the end', () => {
    const future: NavItem = { label: 'Future Room', glyph: '✦', href: '/future', order: 999 };
    const { groups } = groupNavigation([...MEMBER_NAV, future]);
    expect(groups.at(-1)!.items.at(-1)).toEqual(future);
    expect(navIcon('/future')).toBe('dot');
  });

  test('the grouping names each registry door exactly once', () => {
    const named = NAV_GROUPS.flatMap((group) => group.hrefs);
    expect(new Set(named).size).toBe(named.length);
    for (const module of MODULES) expect(named, module.id).toContain(module.nav.href);
  });
});
