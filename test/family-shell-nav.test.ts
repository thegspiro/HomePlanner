import { describe, expect, test } from 'bun:test';
import { createElement, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MOBILE_PINNED_HREFS,
  MobileNavigation,
  lockBodyScroll,
  mobileNavigationModel,
} from '../client/src/App.tsx';
import type { NavItem } from '../client/src/api.ts';
import { navLabel } from '../client/src/nav.ts';
import { navigation } from '../server/modules/index.ts';

const NAV: NavItem[] = navigation();

function renderMobileNav(path: string, open = false, nav = NAV): string {
  return renderToStaticMarkup(
    createElement(MobileNavigation, {
      nav,
      path,
      open,
      onOpenChange: () => undefined,
      onNavigate: () => undefined,
    }),
  );
}

describe('ISC-357 pinned mobile navigation (five slots since the 2026-09-26 redesign, ISC-19)', () => {
  test('the phone bar renders exactly five slots: Today, Verses, Tasks, Letters and More', () => {
    const html = renderMobileNav('/');
    expect(html.match(/class="family-mobile-nav-item/g)?.length).toBe(5);
    const labels = [...html.matchAll(/<span class="nm">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(labels).toEqual(['Today', 'Anki', 'Tasks', 'Letters', 'More']);
    // Every slot carries a drawn icon, not an emoji glyph.
    expect(html.match(/<svg class="i ico"/g)?.length).toBe(5);
    for (const item of NAV) expect(html).not.toContain(item.glyph);
    expect(html).not.toContain('<section class="family-more-sheet"');
  });

  test('the open sheet lists every server navigation entry, each with a drawn icon', () => {
    const html = renderMobileNav('/', true);
    expect(html).toContain('class="family-more-backdrop"');
    expect(html).toContain('aria-label="Swipe down or tap to close the More menu"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    const sheet = html.slice(html.indexOf('class="family-more-nav"'));
    expect(NAV.length).toBeGreaterThanOrEqual(8);
    for (const item of NAV) {
      expect(sheet).toContain(`href="${item.href}"`);
      expect(sheet).toContain(renderToStaticMarkup(createElement('span', null, navLabel(item))));
      expect(sheet).not.toContain(item.glyph);
    }
    expect(sheet.match(/<svg class="i ico"/g)?.length).toBe(NAV.length);
  });

  test('active state moves between pinned routes and the More button', () => {
    const pinned = renderMobileNav('/tasks');
    expect(pinned).toContain('href="/tasks" class="family-mobile-nav-item on" aria-current="page"');
    expect(pinned).toContain('family-mobile-more-trigger" type="button"');
    expect(pinned).toContain('data-active="false"');

    const sheetOnly = renderMobileNav('/map', true);
    expect(sheetOnly).toContain('family-mobile-more-trigger on" type="button"');
    expect(sheetOnly).toContain('data-active="true"');
    expect(sheetOnly).toContain('href="/map" class="on" aria-current="page"');
  });

  test('a synthetic future module enters the sheet without changing the bar', () => {
    const future = { label: 'Future Room', glyph: '✦', href: '/future', order: 999 };
    const model = mobileNavigationModel([...NAV, future]);
    expect(model.pinned.map((item) => item.href)).toEqual([...MOBILE_PINNED_HREFS]);
    expect(model.sheet.at(-1)).toEqual(future);
    expect(model.sheetOnly.at(-1)).toEqual(future);

    const html = renderMobileNav('/future', true, [...NAV, future]);
    expect(html.match(/class="family-mobile-nav-item/g)?.length).toBe(5);
    expect(html).toContain('<span>Future Room</span>');
  });

  test('opening uses the fixed-body iOS scroll lock and restores the exact position', async () => {
    const style = {
      position: 'relative',
      top: '7px',
      left: '2px',
      right: '3px',
      width: '80%',
    };
    let restoredTo = -1;
    const unlock = lockBodyScroll({ style }, 128, (top) => { restoredTo = top; });

    expect(style).toEqual({
      position: 'fixed',
      top: '-128px',
      left: '0px',
      right: '0px',
      width: '100%',
    });
    unlock();
    expect(style).toEqual({
      position: 'relative',
      top: '7px',
      left: '2px',
      right: '3px',
      width: '80%',
    });
    expect(restoredTo).toBe(128);

    const source = await Bun.file('client/src/App.tsx').text();
    expect(source).toContain('if (!moreOpen) return;');
    expect(source).toContain('return lockBodyScroll(document.body, scrollY');
  });

  test('the modal keyboard loop contains focus and Escape still closes after Tab traversal', async () => {
    const app = await import('../client/src/App.tsx') as typeof import('../client/src/App.tsx') & {
      familyMoreDialogKey?: (
        event: ReactKeyboardEvent<HTMLElement>,
        onClose: () => void,
      ) => void;
    };
    expect(typeof app.familyMoreDialogKey).toBe('function');
    if (!app.familyMoreDialogKey) return;

    let focused = '';
    let prevented = 0;
    let closed = 0;
    const first = { focus: () => { focused = 'first'; } };
    const last = { focus: () => { focused = 'last'; } };
    const ownerDocument: { activeElement: unknown } = { activeElement: last };
    const dialog = {
      ownerDocument,
      querySelectorAll: () => [first, last],
      focus: () => { focused = 'dialog'; },
    };
    const event = (key: string, shiftKey = false) => ({
      key,
      shiftKey,
      defaultPrevented: false,
      currentTarget: dialog,
      preventDefault: () => { prevented += 1; },
    }) as unknown as ReactKeyboardEvent<HTMLElement>;

    app.familyMoreDialogKey(event('Tab'), () => { closed += 1; });
    expect(focused).toBe('first');
    ownerDocument.activeElement = first;
    app.familyMoreDialogKey(event('Tab', true), () => { closed += 1; });
    expect(focused).toBe('last');
    app.familyMoreDialogKey(event('Escape'), () => { closed += 1; });
    expect(prevented).toBe(3);
    expect(closed).toBe(1);
  });

  test('closing restores the More trigger and a desktop breakpoint crossing closes the sheet', async () => {
    const source = await Bun.file('client/src/App.tsx').text();
    expect(source).toContain('ref={moreTriggerRef}');
    expect(source).toMatch(
      /wasMoreOpen\.current\s*&&\s*!open[\s\S]{0,220}moreTriggerRef\.current\?\.focus\(\)/,
    );
    expect(source).toContain("window.matchMedia('(min-width: 1100px)')");
    expect(source).toContain("media.addEventListener('change', closeForDesktop)");
    expect(source).toContain("media.removeEventListener('change', closeForDesktop)");
    expect(source).toContain('if (event.matches) onOpenChange(false);');
  });

  test('the phone layout gives every destination an equal column with safe-area padding', async () => {
    const css = await Bun.file('client/src/family-shell.css').text();
    expect(css).toContain('grid-auto-flow: column;');
    expect(css).toContain('grid-auto-columns: minmax(0, 1fr);');
    expect(css).toContain('env(safe-area-inset-bottom)');
    expect(css).toContain('max-width: 100%;');
  });
});
