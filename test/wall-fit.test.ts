import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement, useRef } from 'react';
import { applyWallFit, fitZoom, WALL_MIN_ZOOM } from '../client/src/wall-fit.ts';
import { layoutFitRows, useFitRows, type FitSelectors } from '../client/src/wall/views/fit-rows.ts';
import { installTinyDom, TinyElement } from './fixtures/tiny-dom.ts';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/**
 * A stand-in page whose height follows the zoom the way the real wall's does:
 * the header and blocks shrink with it, the 1920 px panel floor does not.
 */
function page(natural: number, screen: number, rewrap = 0) {
  const style: Record<string, string> = {};
  const inner = {
    style: {
      get zoom() { return style.zoom ?? ''; },
      set zoom(value: string) { style.zoom = value; },
      removeProperty(name: string) { delete style[name]; },
    },
  } as unknown as HTMLElement;
  const zoomOf = () => Number(style.zoom ?? '1') || 1;
  const doc = {
    documentElement: {
      get scrollHeight() {
        const z = zoomOf();
        // `rewrap` px come back when the page narrows by less than 10% (text reflows).
        return Math.max(screen, Math.ceil(natural * z + (z < 1 && z > 0.9 ? rewrap : 0)));
      },
    },
  } as unknown as Document;
  const win = { innerHeight: screen } as unknown as Window;
  return { inner, doc, win, style };
}

describe('C30 the kitchen wall fits its 1200×1920 screen whatever the day holds', () => {
  test('fitZoom: 1 when it fits, the exact shrink when it does not, never below the floor', () => {
    expect(fitZoom(1920, 1920)).toBe(1);
    expect(fitZoom(1500, 1920)).toBe(1);
    expect(fitZoom(2205, 1920)).toBe(0.87);
    expect(fitZoom(2205, 1920) * 2205).toBeLessThanOrEqual(1920);
    expect(fitZoom(10_000, 1920)).toBe(WALL_MIN_ZOOM);
    expect(fitZoom(0, 1920)).toBe(1);
    expect(fitZoom(Number.NaN, 1920)).toBe(1);
  });

  test('a day that fits keeps zoom 1 and no inline zoom at all', () => {
    const p = page(1700, 1920);
    expect(applyWallFit(p.inner, p.doc, p.win)).toBe(1);
    expect(p.style.zoom).toBeUndefined();
  });

  test('10/31 live (2,205 px of page) fits exactly in 1,920 after the fit', () => {
    const p = page(2205, 1920);
    const zoom = applyWallFit(p.inner, p.doc, p.win);
    expect(zoom).toBeLessThan(1);
    expect(p.doc.documentElement.scrollHeight).toBe(1920);
  });

  test('when the narrower page rewraps taller, the second measure still lands it inside the screen', () => {
    const p = page(2050, 1920, 40);
    applyWallFit(p.inner, p.doc, p.win);
    expect(p.doc.documentElement.scrollHeight).toBe(1920);
  });

  test('a grown day re-fits from zoom 1, so an old shrink never sticks after content gets shorter', () => {
    const p = page(2205, 1920);
    applyWallFit(p.inner, p.doc, p.win);
    const shorter = page(1800, 1920);
    shorter.style.zoom = p.style.zoom!;
    expect(applyWallFit(shorter.inner, shorter.doc, shorter.win)).toBe(1);
    expect(shorter.style.zoom).toBeUndefined();
  });

  // Retired pin, by the run ISA burrow-wall-command-center decision of
  // 2026-11-21 15:30: the whole-page 1200x1920 zoom fit (Pensieve C30) left
  // with the tall layout. The wall is now one fixed 1920x1080 stage scaled to
  // the window; the zoom rule above lives on per pane behind the doors.
  test('the whole-page zoom fit is replaced by the fixed 1920x1080 stage, and the rule fits panes behind the doors', () => {
    const panel = source('client/src/screens/Panel.tsx');
    const shell = source('client/src/wall/WallPage.tsx');
    expect(panel).toContain('return <WallPage />;');
    expect(panel).not.toContain('applyWallFit');
    expect(shell).not.toContain('applyWallFit');
    expect(shell).toContain('Math.min(window.innerWidth / WALL_W, window.innerHeight / WALL_H)');
    expect(source('client/src/wall/contract.ts')).toContain('export const WALL_W = 1920;');
    expect(source('client/src/wall/contract.ts')).toContain('export const WALL_H = 1080;');
    expect(source('client/src/wall/views/WallFit.tsx')).toContain("import { fitZoom } from '../../wall-fit.ts';");
  });
});

describe('ISC-8: fit-rows hides empty groups with display: none and useFitRows restores on disable/unmount', () => {
  const SEL: FitSelectors = { item: '.row', label: '.head', group: '.grp' };

  function makeBox() {
    const dom = installTinyDom();
    const origGetComputedStyle = globalThis.getComputedStyle;
    const origQsa = TinyElement.prototype.querySelectorAll;
    const origMatches = (TinyElement.prototype as unknown as { matches?: (s: string) => boolean }).matches;
    (globalThis as unknown as { getComputedStyle: (el: unknown) => CSSStyleDeclaration }).getComputedStyle = () =>
      ({ paddingTop: '0px', paddingBottom: '0px' }) as CSSStyleDeclaration;
    TinyElement.prototype.querySelectorAll = function (selector: string): TinyElement[] {
      if (!selector.includes(',')) return origQsa.call(this, selector);
      const seen = new Set<TinyElement>();
      for (const part of selector.split(',')) {
        const s = part.trim();
        if (!s) continue;
        for (const el of origQsa.call(this, s)) seen.add(el);
      }
      return [...seen];
    };
    (TinyElement.prototype as unknown as { matches?: (s: string) => boolean }).matches = function (this: TinyElement, selector: string): boolean {
      const parent = this.parentNode as TinyElement | null;
      if (!parent) return false;
      return parent.querySelectorAll(selector).includes(this);
    };
    const mk = (tag: string, cls?: string) => {
      const el = new TinyElement(tag, dom.document) as TinyElement & { hidden?: boolean };
      if (cls) el.className = cls;
      return el;
    };
    const box = mk('div');
    const g1 = mk('section', 'grp');
    const r1 = mk('div', 'row');
    const btn1 = mk('button');
    r1.appendChild(btn1);
    g1.appendChild(r1);
    const g2 = mk('section', 'grp');
    const r2 = mk('div', 'row');
    g2.appendChild(r2);
    box.appendChild(g1);
    box.appendChild(g2);

    const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON: () => ({}) });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 100 });
    Object.defineProperty(box, 'offsetHeight', { configurable: true, get: () => 100 });
    Object.defineProperty(box, 'scrollHeight', {
      configurable: true,
      get: () => ([r1, r2].filter((r) => !r.hidden).length) * 80,
    });
    box.getBoundingClientRect = () => rect(0, 100) as DOMRect;
    r1.getBoundingClientRect = () => rect(0, 80) as DOMRect;
    r2.getBoundingClientRect = () => rect(80, 80) as DOMRect;
    btn1.getBoundingClientRect = () => rect(120, 40) as DOMRect;

    const restore = () => {
      TinyElement.prototype.querySelectorAll = origQsa;
      globalThis.getComputedStyle = origGetComputedStyle;
      if (origMatches) (TinyElement.prototype as unknown as { matches?: (s: string) => boolean }).matches = origMatches;
      else delete (TinyElement.prototype as unknown as { matches?: unknown }).matches;
      dom.restore();
    };
    return { dom, box, g1, g2, r1, r2, btn1, restore };
  }

  test('empty groups on continuation pages get both hidden=true and style.display="none", cleared when shown', () => {
    const { box, g1, g2, restore } = makeBox();
    try {
      const layout = layoutFitRows(box as unknown as HTMLElement, SEL, 1);
      expect(layout.pages.length).toBe(2);
      expect(g1.hidden).toBe(true);
      expect(g1.style.display).toBe('none');
      expect(g2.hidden).toBe(false);
      expect(g2.style.display).toBe('');

      layoutFitRows(box as unknown as HTMLElement, SEL, 0);
      expect(g1.hidden).toBe(false);
      expect(g1.style.display).toBe('');
      expect(g2.hidden).toBe(true);
      expect(g2.style.display).toBe('none');
    } finally {
      restore();
    }
  });

  test('useFitRows restores hidden groups, style.display, shift, and fenced inert controls when disabled or unmounted', async () => {
    const { dom, box, g1, g2, r1, r2, btn1, restore } = makeBox();
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(dom.container as unknown as HTMLElement);
    function Harness({ enabled }: { enabled: boolean }) {
      const ref = useRef<HTMLElement | null>(box as unknown as HTMLElement);
      ref.current = box as unknown as HTMLElement;
      useFitRows(ref, SEL, enabled, 1);
      return null;
    }
    try {
      await act(async () => { root.render(createElement(Harness, { enabled: true })); });
      expect(g1.hidden).toBe(true);
      expect(g1.style.display).toBe('none');
      expect(btn1.hasAttribute('inert')).toBe(true);
      expect(btn1.hasAttribute('data-wall-fenced')).toBe(true);

      await act(async () => { root.render(createElement(Harness, { enabled: false })); });
      expect(g1.hidden).toBe(false);
      expect(g1.style.display).toBe('');
      expect(g2.hidden).toBe(false);
      expect(g2.style.display).toBe('');
      expect(r1.hidden).toBe(false);
      expect(r2.hidden).toBe(false);
      expect(btn1.hasAttribute('inert')).toBe(false);
      expect(btn1.hasAttribute('data-wall-fenced')).toBe(false);
      expect(g1.style.translate).toBe('');
    } finally {
      await act(async () => { root.unmount(); });
      restore();
    }
  });
});
