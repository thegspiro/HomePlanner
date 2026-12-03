/**
 * A pane behind a door that never scrolls (ISC-2). Its box is fixed by the
 * view's grid; what it hosts is a short stack of the Burrow's existing wall
 * sections, each one a block.
 *
 * The pane first zooms its blocks down just enough to fit, the rule the old
 * wall used for the whole page (`wall-fit.ts`, Pensieve C30), but never below
 * the readable floor. Past the floor it pages instead (the spec's "what does
 * not fit is paged"): the blocks are split into pages of whole blocks, only
 * the page shown is drawn, and a button across the pane's foot says which
 * page is up and turns to the next, then back to the start. Nothing is cut,
 * nothing waits behind a scrollbar, and nothing is drawn outside the pane.
 * A single block taller than the pane even at the floor (a long grocery list)
 * is paged within itself: its heading on every page and as many of its rows
 * as fit, never drawn under the floor. Only a page with no words on it (a
 * photo, a drawing alone) is drawn smaller than that to be seen whole, and a
 * pane drawn whole (the Map's plan) is scaled to fit; whatever carries words
 * anywhere else keeps reading size and is read a window at a time.
 *
 * The zoom in use is published to the blocks as `--wall-pane-zoom`, so a
 * hosted control can keep its 64 px for a finger however small the section
 * around it is drawn (ISC-4).
 *
 * The hosted sections are drawn for the jewel ground, so a pane paints the
 * deeper ground and takes the --on-* scale.
 */
import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fitZoom } from '../../wall-fit.ts';
import { fenceToWindow, headingsOf, windowStarts } from './fit-rows.ts';

/** The smallest a pane draws its sections before it pages instead: 24 px type stays over 20 px. */
export const WALL_PANE_MIN_ZOOM = 0.85;
/** A single block that cannot fit even so is drawn no smaller than this. */
export const WALL_PANE_LAST_ZOOM = 0.3;

/** The parts of a pane's view fitPage reads: a real HTMLElement, or a test's stand-in. */
export type PaneBox = Pick<HTMLElement, 'clientHeight' | 'clientWidth' | 'scrollHeight' | 'scrollWidth'>;
export type PaneInner = { style: Pick<CSSStyleDeclaration, 'zoom' | 'translate' | 'setProperty' | 'removeProperty'> };

function setZoom(inner: PaneInner, zoom: number): void {
  if (zoom === 1) {
    inner.style.removeProperty('zoom');
    inner.style.removeProperty('--wall-pane-zoom');
  } else {
    inner.style.zoom = String(zoom);
    inner.style.setProperty('--wall-pane-zoom', String(zoom));
  }
}

function overflows(box: PaneBox): boolean {
  return box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1;
}

/**
 * Zoom what `inner` shows until `box` holds it, down to `floor`. Measures again
 * after each step, because a narrower page rewraps and a control that keeps its
 * size for a finger grows as the zoom falls. Returns the zoom applied and
 * whether the box now holds everything.
 */
export function fitPage(box: PaneBox, inner: PaneInner, floor = WALL_PANE_MIN_ZOOM): { zoom: number; fits: boolean } {
  setZoom(inner, 1);
  const height = box.clientHeight, width = box.clientWidth;
  if (!(height > 0) || !(width > 0)) return { zoom: 1, fits: true };
  let zoom = 1;
  for (let step = 0; step < 6 && overflows(box); step++) {
    // Shrink by what the last measure still overflows (the old wall's rule), never below the floor.
    const next = Math.max(floor, Math.floor(zoom * Math.min(fitZoom(box.scrollHeight, height, 0), fitZoom(box.scrollWidth, width, 0)) * 1000) / 1000);
    if (!(next < zoom)) break;
    zoom = next;
    setZoom(inner, zoom);
  }
  return { zoom, fits: !overflows(box) };
}

/** The words on the paging button. */
export function panePageWords(page: number, pages: number): string {
  return page < pages - 1 ? `More · page ${page + 1} of ${pages}` : `Back to the start · page ${pages} of ${pages}`;
}

/**
 * What a section is never split inside: a drawing marked whole (a drawn
 * letter), a picture, and a control. One of these alone too big for the pane
 * at the floor is shown a window at a time (settle), never cut unseen, or,
 * when it has no words, drawn smaller to fit.
 */
export const WALL_PANE_WHOLE = '[data-wall-whole], svg, canvas, img, picture, video, button, a, input, select, textarea';
/** A heading inside a section: it shows on every page of the parts it heads, and a heading never ends a page. */
export const WALL_PANE_HEAD = '.label, h1, h2, h3, h4, h5, h6, legend, summary';
/** Takes a part of a split section off the page shown (`.wall-pane [data-wall-off]` draws it as nothing). */
const OFF = 'data-wall-off';
const TEXT_NODE = 3, ELEMENT_NODE = 1;
/** What shows words without a text node of its own: a field shows what is typed in it. */
const FIELDS = 'input, select, textarea';

/** Whether anything `el` draws (leaving out what is hidden or off the page) is words. */
function drawsWords(el: Element): boolean {
  if ((el as HTMLElement).hidden || el.hasAttribute(OFF)) return false;
  if (el.matches(FIELDS)) return true;
  return Array.from(el.childNodes).some((node) => (node.nodeType === TEXT_NODE ? Boolean(node.textContent?.trim())
    : node.nodeType === ELEMENT_NODE && drawsWords(node as Element)));
}

/** Where a page's window starts, in the view's pixels: 0, 0 unless it is a window into something too big for any page. */
export type PaneShift = { x: number; y: number };
const NO_SHIFT: PaneShift = { x: 0, y: 0 };

/**
 * One page of a pane: the blocks on it, the zoom it is drawn at, the parts of
 * a split block that wait for other pages, and its window (`shift`).
 */
export type PanePage = { blocks: number[]; zoom: number; off: HTMLElement[]; shift: PaneShift };
export type PaneLayout = { pages: PanePage[] };

function clearOff(inner: HTMLElement): void {
  for (const el of Array.from(inner.querySelectorAll(`[${OFF}]`))) el.removeAttribute(OFF);
}

/** Move what the pane shows to a window's start. A translate on the zoomed inner counts in its own pixels, so it is divided by the zoom. */
function setShift(inner: PaneInner, shift: PaneShift, zoom: number): void {
  inner.style.translate = shift.x > 0 || shift.y > 0 ? `${-shift.x / zoom}px ${-shift.y / zoom}px` : '';
}

/** Show page `page`: its blocks only, at its zoom, of a split block only its share, and at its window. */
export function showPanePage(inner: HTMLElement, layout: PaneLayout, page: number): void {
  const at = layout.pages[page] ?? layout.pages[0];
  const on = new Set(at?.blocks ?? []);
  (Array.from(inner.children) as HTMLElement[]).forEach((block, index) => { block.hidden = !on.has(index); });
  clearOff(inner);
  for (const el of at?.off ?? []) el.setAttribute(OFF, '');
  const zoom = at?.zoom ?? 1;
  setZoom(inner, zoom);
  setShift(inner, at?.shift ?? NO_SHIFT, zoom);
}

/**
 * The page or pages for what the view shows now (its blocks and parts are
 * already set): the largest zoom down to `floor` that holds it, as one page.
 * A page with no words on it (a photo, a drawing alone) may go on down to
 * WALL_PANE_LAST_ZOOM to be seen whole; a page with any words keeps them at
 * reading size. When even that does not hold it (a part no page can hold
 * whole), it is a page for each window into it, down and across, at that
 * zoom: every pixel is on a page the paging button reaches, and nothing is
 * clipped unseen. This is the one place a fit result is decided, for every
 * kind of page in a pane.
 */
function settle(view: HTMLElement, inner: HTMLElement, blocks: number[], off: HTMLElement[], floor: number): PanePage[] {
  const fit = fitPage(view, inner, drawsWords(inner) ? floor : Math.min(floor, WALL_PANE_LAST_ZOOM));
  if (fit.fits) return [{ blocks, zoom: fit.zoom, off, shift: NO_SHIFT }];
  const down = windowStarts(view.scrollHeight, view.clientHeight);
  const across = windowStarts(view.scrollWidth, view.clientWidth);
  return down.flatMap((y) => across.map((x) => ({ blocks, zoom: fit.zoom, off, shift: { x, y } })));
}

/**
 * A box that draws nothing of its own between the boxes inside it, so it can
 * be opened into them: it holds boxes and no words of its own. A paragraph
 * with links in it has words of its own, so it is one part: taking a link off
 * a page would leave its words on every page, and the sentence without it.
 */
function onlyBoxes(el: Element): boolean {
  return el.children.length > 0 && Array.from(el.childNodes).every((node) => node.nodeType !== TEXT_NODE || !node.textContent?.trim());
}

/**
 * The parts a block pages by, in reading order: each descendant no taller
 * than `available` (the view's pixels at the zoom in force), found by opening
 * every box that is taller, the block first, except what WALL_PANE_WHOLE
 * names. A box that is not only boxes (one with nothing inside it, or with
 * words of its own) is a part however tall it is, read a window at a time
 * when it is taller than any page; a box drawn as nothing is never in the way
 * and is left alone.
 */
function partsOf(block: HTMLElement, available: number, scale: number): HTMLElement[] {
  const parts: HTMLElement[] = [];
  const walk = (node: Element) => {
    for (const child of Array.from(node.children) as HTMLElement[]) {
      const height = child.getBoundingClientRect().height / scale;
      if (!(height > 0)) continue;
      if (height <= available + 1 || !onlyBoxes(child) || child.matches(WALL_PANE_WHOLE)) parts.push(child);
      else walk(child);
    }
  };
  // The block is opened by the same rule: one with words of its own between its sections is one part.
  if (onlyBoxes(block)) walk(block);
  else parts.push(block);
  return parts;
}

/**
 * The pages of one block too tall for the pane even at `floor` (the view
 * already shows only it): as many of its parts as the view holds, in order,
 * each page opening with every heading its first part sits under, at every
 * depth (headingsOf, with the boxes around each part as its groups: the
 * block's title and a subsection's own heading over that subsection's rows on
 * its second page, never another subsection's). A heading is never left last
 * and never alone: it goes with the part after it, though the two together may
 * need windows. Each page is then settled. With at most one part that is not
 * a heading there is nothing to split, and the block is settled whole.
 */
function splitBlock(view: HTMLElement, inner: HTMLElement, index: number, floor: number, scale: number): PanePage[] {
  const block = inner.children[index] as HTMLElement;
  const parts = partsOf(block, view.clientHeight, scale);
  const isHead = (part: HTMLElement) => part.matches(WALL_PANE_HEAD);
  if (parts.filter((part) => !isHead(part)).length <= 1) return settle(view, inner, [index], [], floor);
  const boxes = new Map<Element, number>();
  const groupsOf = (part: HTMLElement): number[] => {
    const groups: number[] = [];
    for (let box = part.parentElement; box && box !== block; box = box.parentElement) {
      if (!boxes.has(box)) boxes.set(box, boxes.size);
      groups.push(boxes.get(box)!);
    }
    return groups;
  };
  // A smaller heading beside a section's title (an h3 after its label) heads beside it, never in place of it.
  const kindOf = (part: HTMLElement) => `${part.tagName}${part.matches('.label') ? '.label' : ''}`;
  const heads = headingsOf(parts.map((part) => ({ top: 0, bottom: 0, label: isHead(part), groups: groupsOf(part), kind: kindOf(part) })));
  const pages: PanePage[] = [];
  let start = 0;
  while (start < parts.length) {
    let row = start;
    while (row < parts.length && isHead(parts[row]!)) row++;
    const above = row < parts.length ? heads[row]!.filter((at) => at < start) : [];
    // Draw the headings above this page and parts start..end-1; take every other part off it.
    const show = (end: number) => parts.forEach((part, at) => {
      if (above.includes(at) || (at >= start && at < end)) part.removeAttribute(OFF);
      else part.setAttribute(OFF, '');
    });
    setZoom(inner, floor);
    let end = start + 1;
    while (end < parts.length) {
      show(end + 1);
      if (overflows(view)) break;
      end++;
    }
    while (end - 1 > start && end < parts.length && isHead(parts[end - 1]!)) end--;
    // ...nor alone: headings with nothing under them take the next part, and a page too tall for that is settled into windows.
    while (end < parts.length && parts.slice(start, end).every(isHead)) end++;
    show(end);
    pages.push(...settle(view, inner, [index], parts.filter((part) => part.hasAttribute(OFF)), floor));
    start = end;
  }
  return pages;
}

/**
 * Measure the pane and split it into pages (before paint). Everything fits at
 * the floor or above: one page. Otherwise pages of whole blocks, filled while
 * the view holds them at the floor; a block too tall alone is paged within
 * itself (splitBlock), or, in a pane of drawings (`whole`), drawn whole and
 * scaled to fit down to WALL_PANE_LAST_ZOOM. Every page goes through settle,
 * so whatever does not fit even so is shown in windows: every block and every
 * part of one is on some page.
 */
export function layoutPane(view: HTMLElement, inner: HTMLElement, floor = WALL_PANE_MIN_ZOOM, whole = false): PaneLayout {
  const blocks = Array.from(inner.children) as HTMLElement[];
  for (const block of blocks) block.hidden = false;
  clearOff(inner);
  setShift(inner, NO_SHIFT, 1);
  const all = fitPage(view, inner, floor);
  if (all.fits) return { pages: [{ blocks: blocks.map((_, index) => index), zoom: all.zoom, off: [], shift: NO_SHIFT }] };
  const scale = view.offsetHeight > 0 ? view.getBoundingClientRect().height / view.offsetHeight : 1;
  const only = (ids: readonly number[]) => blocks.forEach((block, index) => { block.hidden = !ids.includes(index); });
  const pages: PanePage[] = [];
  let i = 0;
  while (i < blocks.length) {
    setZoom(inner, floor);
    only([i]);
    if (overflows(view)) {
      // The one exception to the floor: the `whole` path, a pane that is one drawing shown entire, is scaled to fit and
      // the drawing's own labels scale with it. Every split or paged pane holds 0.85 for anything with words. Measured
      // 2026-11-22 at 1920x1080, the one such pane (THE HOUSE's whole-house plan) fits only at about 0.575, its labels
      // 6 to 11 px; held to 0.85 it would put rooms off screen behind a paging button.
      pages.push(...(whole ? settle(view, inner, [i], [], WALL_PANE_LAST_ZOOM) : splitBlock(view, inner, i, floor, scale)));
      clearOff(inner);
      i++;
      continue;
    }
    const page = [i];
    let j = i + 1;
    while (j < blocks.length) {
      only([...page, j]);
      if (overflows(view)) break;
      page.push(j++);
    }
    only(page);
    pages.push(...settle(view, inner, page, [], floor));
    i = j;
  }
  return { pages };
}

/**
 * Fit the pane and show page `page` of it, or its last page when it now has
 * fewer, with focus fenced to the window shown. Returns how many pages it has
 * and which one shows. A pane that is not drawn (its door's tab is hidden)
 * measures nothing, so it says nothing about its pages: it is left as it is
 * and the answer is null, and it keeps its page until it is drawn again (its
 * ResizeObserver sees it come back and fits it then).
 */
export function fitPane(view: HTMLElement, inner: HTMLElement, page: number, floor = WALL_PANE_MIN_ZOOM, whole = false): { pages: number; page: number } | null {
  if (!(view.clientHeight > 0) || !(view.clientWidth > 0)) return null;
  const layout = layoutPane(view, inner, floor, whole);
  const shown = Math.min(page, layout.pages.length - 1);
  showPanePage(inner, layout, shown);
  // Tab and a tap land only in the window on screen, so focus, the window and the label agree.
  fenceToWindow(view);
  return { pages: layout.pages.length, page: shown };
}

/** The part of ResizeObserver the pane uses: a real one, or a test's stand-in. */
export type PaneObserver = new (callback: () => void) => { observe(target: Element): void; disconnect(): void };

/**
 * Call `onResize` whenever the pane's box changes size (the stage resizing,
 * its door's tab shown again) or what it holds does (a photo decoding, a
 * letter the post brings after the first fit). What it holds is watched as
 * one box, the inner, whose height is all its blocks', so a block added later
 * is watched as surely as one there at the start.
 */
export function watchPane(view: Element, inner: Element, onResize: () => void, Observer: PaneObserver): () => void {
  const observer = new Observer(onResize);
  observer.observe(view);
  observer.observe(inner);
  return () => observer.disconnect();
}

/**
 * `whole`: the pane holds a drawing that is never split (the Map's plan); one
 * taller than the pane at the floor is drawn whole, scaled to fit.
 */
export function WallFit({ className = '', label, floor = WALL_PANE_MIN_ZOOM, whole = false, children }: { className?: string; label?: string; floor?: number; whole?: boolean; children: ReactNode }) {
  const view = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [, remeasure] = useState(0);
  const shown = useRef(0);
  shown.current = Math.min(page, pages - 1);
  // Re-fit after every render, before paint, then show the page that is up.
  useLayoutEffect(() => {
    const v = view.current, i = inner.current;
    if (!v || !i) return;
    const fitted = fitPane(v, i, shown.current, floor, whole);
    if (!fitted) return;
    if (fitted.pages !== pages) setPages(fitted.pages);
    if (fitted.page !== page) setPage(fitted.page);
  });
  // ...and when the content changes size on its own (a photo decoding, the fonts arriving).
  useEffect(() => {
    const v = view.current, i = inner.current;
    if (!v || !i) return;
    let live = true;
    void document.fonts?.ready.then(() => { if (live) remeasure((n) => n + 1); });
    if (typeof ResizeObserver === 'undefined') return () => { live = false; };
    let frame = 0;
    const stop = watchPane(v, i, () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (live) remeasure((n) => n + 1); });
    }, ResizeObserver);
    return () => { live = false; cancelAnimationFrame(frame); stop(); };
  }, []);
  const turn = () => setPage((current) => (current + 1) % Math.max(1, pages));
  const blocks = Children.toArray(children);
  return (
    <div className={`wall-pane ${className}`.trim()} aria-label={label} role={label ? 'region' : undefined} data-wall-pane="">
      <div className="wall-pane-view" ref={view}>
        <div className="wall-pane-inner" ref={inner}>
          {blocks.map((block, index) => <div className="wall-pane-block" key={index}>{block}</div>)}
        </div>
      </div>
      {pages > 1 ? (
        <button type="button" className="wall-pane-more" data-wall-pane-more="" onClick={turn}>
          {panePageWords(shown.current, pages)}
        </button>
      ) : null}
    </div>
  );
}
