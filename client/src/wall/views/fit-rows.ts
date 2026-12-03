/**
 * Rows that never scroll (run ISA burrow-wall-command-center, ISC-2): a list
 * drawn in a box of fixed height shows the whole rows that fit, and the rest
 * go to the next page, or are counted in words ("+12 more"). A row is never
 * cut in half and nothing waits behind a scrollbar.
 *
 * The caller names what can be paged with three selectors (`FitSelectors`):
 * the items (rows and headings), which of them are headings, and the groups
 * that hold items (a section with its heading), so a group whose items are
 * all on another page is hidden with them. A heading is never the last thing
 * on a page: it moves to the next page with the rows it heads. A row is never
 * shown without its heading: a page that goes on with a section's rows opens
 * with that section's heading again (`headingsOf`). A heading and its first
 * row are never parted, even when the two together are taller than the box:
 * then they are one page shown a window at a time (`windowStarts`), the
 * heading at the top of the first window, so she meets the task under the
 * name of its part of the day and turns to the rest of it, nothing cut and
 * no screen of a heading with nothing under it. Naming them by selector
 * leaves the list's own markup exactly as every other screen draws it.
 *
 * `pageBreaks` is the pure arithmetic; `useFitRows` measures the real rows
 * before paint and hides what is not on the page shown.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * One pageable item, measured with every item shown: its top and bottom in one
 * coordinate space, whether it is a heading, the groups (by index) that hold
 * it (none given: no group holds it), and for a heading the kind of heading
 * it is drawn as (none given: every heading is one kind).
 */
export type FitItem = { top: number; bottom: number; label: boolean; groups?: readonly number[]; kind?: string };

/**
 * What a list pages: its items, which items are headings, the groups that hold
 * items, which rows are done, and the parts an item pages by when it alone is
 * taller than the box (a task's steps): the rest of that item shows on every
 * page of it, with as many of its parts as fit.
 */
export type FitSelectors = { item: string; label: string; group: string; done?: string; part?: string };

/**
 * The headings each row sits under, by index, at every depth. A heading heads
 * a row when every one of its groups holds the row too, so one section's
 * heading never heads the next section's rows. Headings of one kind held by
 * the same groups are one depth: of those, only the last run of them before
 * the row heads it (a later "Afternoon" takes over from "Morning"; two
 * headings with nothing between them both head). A heading of every other
 * depth above the row heads it, however many rows part it from the row
 * ("Done today" over "Afternoon"'s rows, though "Morning"'s come between; a
 * section's title over the rows under a smaller heading beside it). None for
 * a heading itself, or for a row with no heading before it.
 */
export function headingsOf(items: readonly FitItem[]): number[][] {
  const depth = (item: FitItem) => `${[...(item.groups ?? [])].sort((a, b) => a - b).join(' ')}|${item.kind ?? ''}`;
  return items.map((item, k) => {
    if (item.label) return [];
    const over = (j: number) => items[j]!.label && (items[j]!.groups ?? []).every((group) => (item.groups ?? []).includes(group));
    const run: number[] = [];
    const closed = new Set<string>();
    for (let j = k - 1; j >= 0; j--) {
      if (!over(j) || closed.has(depth(items[j]!))) continue;
      run.unshift(j);
      // The run at this depth ends where the item before it is not a heading of the same depth.
      const before = items[j - 1];
      if (!before?.label || depth(before) !== depth(items[j]!)) closed.add(depth(items[j]!));
    }
    return run;
  });
}

/**
 * Split items into pages that each fit `available` (the box's height, in the
 * items' coordinates). A page opens with every heading its first row sits
 * under again above it (headingsOf), and it is measured from theirs: each
 * takes the room it took above the item after it. A row taller than the
 * box has a page to itself (with its headings). A heading never ends a page
 * that has a row before it, and a page never holds headings alone while a row
 * comes after them: it takes the first row too, even when the two together are
 * taller than the box (layoutFitRows then shows that page in windows). Every
 * row is on exactly one page, in order; a heading is on the page it opens and
 * on each page after it that goes on with its rows.
 */
export function pageBreaks(items: readonly FitItem[], available: number): number[][] {
  const heads = headingsOf(items);
  const pages: number[][] = [];
  let i = 0;
  while (i < items.length) {
    // The page's first row, and the headings it sits under that come before the page (a page that opens with
    // "Afternoon" still opens with "Done today" above it).
    let row = i;
    while (row < items.length && items[row]!.label) row++;
    const lead = row < items.length ? heads[row]!.filter((index) => index < i) : [];
    // ...each with the room it took above the item after it.
    const above = lead.reduce((sum, index) => sum + items[index + 1]!.top - items[index]!.top, 0);
    const start = items[i]!.top - above;
    let end = i;
    while (end < items.length && items[end]!.bottom - start <= available + 1) end++;
    if (end === i) end = i + 1;
    // A heading is not left at the foot of a page with its rows on the next.
    while (end - 1 > i && end < items.length && items[end - 1]!.label) end--;
    // ...nor alone on a page: headings with nothing under them take the first row after them.
    while (end < items.length && items.slice(i, end).every((own) => own.label)) end++;
    const page: number[] = [...lead];
    for (let k = i; k < end; k++) page.push(k);
    pages.push(page);
    i = end;
  }
  return pages.length ? pages : [[]];
}

/** How far two windows into one part overlap, so a line cut at one window's foot is whole at the next one's head. */
export const FIT_WINDOW_OVERLAP = 64;

/**
 * Where each window into content `length` px long starts, for a box `room` px
 * long: [0] when it fits; otherwise steps of the box less the overlap, the
 * last ending exactly at the content's end, so every pixel of it is in some
 * window. This is the last resort for a part no page can hold whole (a row, a
 * step, a drawing taller than the box): it is shown a window at a time, each
 * window a page the paging button turns to, never clipped and never scrolled.
 */
export function windowStarts(length: number, room: number): number[] {
  if (!(room > 0) || !(length > room + 1)) return [0];
  const step = Math.max(1, room - Math.min(FIT_WINDOW_OVERLAP, Math.floor(room / 4)));
  const last = length - room;
  const starts: number[] = [];
  for (let at = 0; at < last; at += step) starts.push(at);
  starts.push(last);
  return starts;
}

/** What a finger or a key can land on. */
const CONTROLS = 'a, button, input, select, textarea, summary, [tabindex]';
/** Marks the controls fenceToWindow made inert, so it lifts only its own. */
const FENCED = 'data-wall-fenced';

/**
 * Keep focus in the window on screen: every control drawn wholly outside
 * `box` (below or beside the window shown) is made inert until a page shows
 * it, so Tab and a tap can only land where the page's label says it is.
 * Called after each page is shown; the boxes clip (`overflow: clip`), so a
 * control half in the window takes focus without anything scrolling.
 */
export function fenceToWindow(box: HTMLElement): void {
  for (const el of Array.from(box.querySelectorAll<HTMLElement>(`[${FENCED}]`))) {
    el.removeAttribute(FENCED);
    el.removeAttribute('inert');
  }
  const room = box.getBoundingClientRect();
  for (const el of Array.from(box.querySelectorAll<HTMLElement>(CONTROLS))) {
    if (el.hasAttribute('inert')) continue;
    const r = el.getBoundingClientRect();
    if (r.height === 0 || r.width === 0) continue;
    if (r.bottom <= room.top || r.top >= room.bottom || r.right <= room.left || r.left >= room.right) {
      el.setAttribute('inert', '');
      el.setAttribute(FENCED, '');
    }
  }
}

/** The words on a list's paging button. */
export function fitPageWords(page: number, pages: number): string {
  return page < pages - 1 ? `More · page ${page + 1} of ${pages}` : `Back to the start · page ${pages} of ${pages}`;
}

/**
 * The words for rows a box could not show, to do and done told apart, so a
 * girl with three left never reads "+15 more" as fifteen more to do:
 * "+12 more to do", "+12 more to do · 3 done", "+15 done". Empty when every row shows.
 */
export function moreWords(hiddenToDo: number, hiddenDone = 0): string {
  const parts: string[] = [];
  if (hiddenToDo > 0) parts.push(`${hiddenToDo} more to do`);
  if (hiddenDone > 0) parts.push(`${hiddenDone} done`);
  return parts.length ? `+${parts.join(' · ')}` : '';
}

export type FitRows = {
  /** How many pages the list needs (1 when it fits). */
  pages: number;
  /** Rows (not headings) that are not on the page shown. */
  hiddenRows: number;
  /** Of those, the rows that are done (when the list names its done rows). */
  hiddenDone: number;
  /**
   * The page shown is a window into a part no page holds whole, and that part
   * goes on below the box. A list that pages turns to the rest; one that does
   * not (her card on the board) says so in words.
   */
  more: boolean;
};

const NOTHING_HIDDEN: FitRows = { pages: 1, hiddenRows: 0, hiddenDone: 0, more: false };

/** A box's pages: the items on each, the parts each leaves off, and where each is windowed to. */
export type FitRowsLayout = {
  pages: number[][];
  items: HTMLElement[];
  off: HTMLElement[][];
  /** How far up each page's content is moved: 0, or the start of its window (windowStarts). */
  shift: number[];
  /** Whether each page's window stops short of the end of what it shows. */
  below: boolean[];
};

type Box = HTMLElement;

/** Every part the list pages by, in order. */
function partsIn(el: Box, sel: FitSelectors): HTMLElement[] {
  return sel.part ? Array.from(el.querySelectorAll<HTMLElement>(sel.part)) : [];
}

/** Move everything the box shows up by `shift` px (a window into it), or back to where it is laid out. */
function setShift(box: Box, shift: number): void {
  for (const child of Array.from(box.children) as HTMLElement[]) child.style.translate = shift > 0 ? `0px ${-shift}px` : '';
}

/** Show every item, part and group, so they can be measured where they would sit. */
function showAll(box: Box, sel: FitSelectors): HTMLElement[] {
  setShift(box, 0);
  for (const group of box.querySelectorAll<HTMLElement>(sel.group)) {
    group.hidden = false;
    group.style.display = '';
  }
  for (const part of partsIn(box, sel)) part.hidden = false;
  const items = Array.from(box.querySelectorAll<HTMLElement>(sel.item));
  for (const item of items) item.hidden = false;
  return items;
}

/** Restore a box when paging turns off or unmounts: show everything and lift our focus fence. */
function restoreBox(box: Box, sel: FitSelectors): void {
  showAll(box, sel);
  for (const el of Array.from(box.querySelectorAll<HTMLElement>(`[${FENCED}]`))) {
    el.removeAttribute(FENCED);
    el.removeAttribute('inert');
  }
}

/** Hide every item not in `shown` and every part in `off`, then every group left with nothing shown. */
function apply(box: Box, sel: FitSelectors, items: readonly HTMLElement[], shown: ReadonlySet<number>, off: readonly HTMLElement[] = []): void {
  items.forEach((item, index) => { item.hidden = !shown.has(index); });
  for (const part of partsIn(box, sel)) part.hidden = false;
  for (const part of off) part.hidden = true;
  for (const group of box.querySelectorAll<HTMLElement>(sel.group)) {
    const inside = items.filter((item) => group.contains(item));
    group.hidden = inside.length > 0 && inside.every((item) => item.hidden);
    group.style.display = group.hidden ? 'none' : '';
  }
}

/** The parts of `item` that are drawn: a task's steps while it is open, none while it is closed. */
function drawnParts(item: HTMLElement, sel: FitSelectors): HTMLElement[] {
  return partsIn(item, sel).filter((part) => part.getBoundingClientRect().height > 0);
}

/**
 * The pages of the item `onPage` ends with, paged by its `parts` (a task's
 * steps). It keeps its place on that page, with the items before it and as
 * many of its parts as fit there (none, when only its own row does); the
 * rest go on the pages after, each showing `again` (the item with its
 * headings, so her task keeps the heading of its part of the day on every
 * page of it), at least one part a page. Each page is the parts it leaves off.
 * A page that holds only what the later pages hold takes a part too, since a
 * page with none would add nothing. An item with at most one part (and only
 * its headings before it) has nothing to page by and is one page. A page that
 * still does not fit (one part and the row together taller than the box) is
 * shown in windows by layoutFitRows.
 */
function splitItem(box: Box, sel: FitSelectors, items: readonly HTMLElement[], onPage: readonly number[], parts: readonly HTMLElement[], again: readonly number[]): HTMLElement[][] {
  const pages: HTMLElement[][] = [];
  let shown = new Set(onPage);
  let least = onPage.length > again.length ? 0 : 1;
  let start = 0;
  while (start < parts.length) {
    let end = start + least;
    while (end < parts.length) {
      apply(box, sel, items, shown, [...parts.slice(0, start), ...parts.slice(end + 1)]);
      if (!fits(box)) break;
      end++;
    }
    pages.push([...parts.slice(0, start), ...parts.slice(end)]);
    start = end;
    shown = new Set(again);
    least = 1;
  }
  return pages.length ? pages : [[]];
}

/** True when the box holds what it shows: nothing taller than the box. */
function fits(box: Box): boolean {
  return box.scrollHeight <= box.clientHeight + 1;
}

/**
 * Measure the box's items and split them into pages (before paint), then
 * show page `page`. A page that goes on with a section's rows shows its
 * heading again above them, and a heading is never left alone on a page
 * (pageBreaks). The items are measured with no part drawn, so an item
 * lands on the page it is on with its parts closed: a task opened to its
 * steps stays on the page the child opened it on, with its heading (ISC-195).
 * A page that does not fit with its parts drawn gives up its last items to
 * the next page until it fits, so the page shown always fits whole, the
 * headings of the first row moved on going with it, and a heading left last
 * going too. An item that does not fit (the page's one row, under only its
 * headings, or last on its page with its own row fitting there) is paged by
 * its parts (splitItem), never moved on alone: it keeps its place with the parts
 * that fit and fills a page for each further share of them, and `off` holds,
 * page by page, the parts that page leaves off. Last, every page is measured
 * as it will be shown, and one that still does not fit becomes a page for
 * each window into it (windowStarts), so no result of "does not fit" is ever
 * left to clip.
 */
export function layoutFitRows(box: Box, sel: FitSelectors, page: number): FitRowsLayout {
  const items = showAll(box, sel);
  if (items.length === 0 || box.clientHeight <= 0) {
    fenceToWindow(box);
    return { pages: [items.map((_, index) => index)], items, off: [[]], shift: [0], below: [false] };
  }
  const outer = box.getBoundingClientRect();
  // Stage pixels to the box's own: the wall's stage may be scaled to its window.
  const scale = box.offsetHeight > 0 ? outer.height / box.offsetHeight : 1;
  const style = getComputedStyle(box);
  const available = box.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
  for (const part of partsIn(box, sel)) part.hidden = true;
  const first = items[0]!.getBoundingClientRect().top;
  const groups = Array.from(box.querySelectorAll<HTMLElement>(sel.group));
  const measured: FitItem[] = items.map((item) => {
    const r = item.getBoundingClientRect();
    const holders = groups.flatMap((group, index) => (group.contains(item) ? [index] : []));
    return { top: (r.top - first) / scale, bottom: (r.bottom - first) / scale, label: item.matches(sel.label), groups: holders };
  });
  const heads = headingsOf(measured);
  /** Items for a page, in order, with the headings of its first row above it. */
  const withHeads = (onPage: readonly number[]): number[] => {
    const row = onPage.find((index) => !measured[index]!.label);
    return [...new Set([...(row === undefined ? [] : heads[row]!), ...onPage])].sort((a, b) => a - b);
  };
  const pages = pageBreaks(measured, available);
  const off: HTMLElement[][] = pages.map(() => []);
  // Settle each page in turn: move items that do not fit on to the next page.
  for (let p = 0; p < pages.length; p++) {
    for (;;) {
      const onPage = new Set(pages[p]);
      apply(box, sel, items, onPage);
      if (fits(box)) break;
      const last = pages[p]!.at(-1)!;
      const parts = drawnParts(items[last]!, sel);
      const rowFits = () => { apply(box, sel, items, onPage, parts); return fits(box); };
      // Nothing but headings above the last item: moving it on would leave them alone, so it stays.
      const onlyRow = pages[p]!.slice(0, -1).every((index) => measured[index]!.label);
      if (onlyRow || (parts.length > 0 && rowFits())) {
        // The last item keeps its place with the parts that fit; a page for each further share of them.
        const again = withHeads([last]);
        const shares = splitItem(box, sel, items, pages[p]!, parts, again);
        pages.splice(p, 1, pages[p]!, ...shares.slice(1).map(() => [...again]));
        off.splice(p, 1, ...shares);
        p += shares.length - 1;
        break;
      }
      const moved = [pages[p]!.pop()!];
      // ...and a heading left last goes with its rows (a row stays: one came before the last).
      while (measured[pages[p]!.at(-1)!]!.label) moved.unshift(pages[p]!.pop()!);
      // The next page takes them, with the headings of its new first row above it.
      if (p + 1 < pages.length) pages[p + 1] = withHeads([...moved, ...pages[p + 1]!]);
      else { pages.push(withHeads(moved)); off.push([]); }
    }
  }
  // Every page as it will be shown: one that still overflows is shown a window at a time.
  const layout: FitRowsLayout = { pages: [], items, off: [], shift: [], below: [] };
  pages.forEach((onPage, p) => {
    apply(box, sel, items, new Set(onPage), off[p]);
    const starts = fits(box) ? [0] : windowStarts(box.scrollHeight, box.clientHeight);
    starts.forEach((start, w) => {
      layout.pages.push(onPage);
      layout.off.push(off[p]!);
      layout.shift.push(start);
      layout.below.push(w < starts.length - 1);
    });
  });
  const shown = Math.min(Math.max(0, page), layout.pages.length - 1);
  apply(box, sel, items, new Set(layout.pages[shown]), layout.off[shown]);
  setShift(box, layout.shift[shown] ?? 0);
  fenceToWindow(box);
  return layout;
}

/** What the box shows of its list on page `page`: how many pages, what is counted in words, and whether a part goes on below. */
export function fitRowsState(layout: FitRowsLayout, page: number, sel: FitSelectors): FitRows {
  const at = Math.min(Math.max(0, page), layout.pages.length - 1);
  const shown = new Set(layout.pages[at]);
  const hidden = layout.items.filter((item, index) => !shown.has(index) && !item.matches(sel.label));
  return {
    pages: layout.pages.length,
    hiddenRows: hidden.length,
    hiddenDone: sel.done ? hidden.filter((item) => item.matches(sel.done!)).length : 0,
    more: layout.below[at] ?? false,
  };
}

/**
 * Keep `box`'s items paged: re-measured after every render, whenever the box
 * changes size (the fonts arriving, the stage resizing) and when a row opens
 * or closes its steps. With `enabled` false nothing is touched, so the same
 * list elsewhere draws as it always has.
 */
export function useFitRows(box: RefObject<HTMLElement | null>, sel: FitSelectors, enabled: boolean, page = 0): FitRows {
  const [state, setState] = useState<FitRows>(NOTHING_HIDDEN);
  const [, remeasure] = useState(0);
  const selRef = useRef(sel);
  selRef.current = sel;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!enabled) {
      restoreBox(el, sel);
      return;
    }
    const next = fitRowsState(layoutFitRows(el, sel, page), page, sel);
    setState((current) => current.pages === next.pages && current.hiddenRows === next.hiddenRows
      && current.hiddenDone === next.hiddenDone && current.more === next.more ? current : next);
  });
  useEffect(() => {
    const el = box.current;
    if (!enabled || !el) return;
    let live = true;
    void document.fonts?.ready.then(() => { if (live) remeasure((n) => n + 1); });
    // A row that opens or closes its steps grows inside the box: page again.
    const toggled = () => remeasure((n) => n + 1);
    el.addEventListener('toggle', toggled, true);
    let frame = 0, observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      let last = `${el.clientWidth}x${el.clientHeight}`;
      observer = new ResizeObserver(() => {
        const size = `${el.clientWidth}x${el.clientHeight}`;
        if (size === last) return;
        last = size;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => remeasure((n) => n + 1));
      });
      observer.observe(el);
    }
    return () => {
      live = false;
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      el.removeEventListener('toggle', toggled, true);
      restoreBox(el, selRef.current);
    };
  }, [enabled]);
  return enabled ? state : NOTHING_HIDDEN;
}
