/**
 * How the Month page's day card holds its rows with no scroll (run ISA
 * burrow-wall-command-center, ISC-105, ISC-172): the first step of
 * DAY_CARD_STEPS that holds every row, larger type first, then more columns.
 * A day too full even for the last step is split into pages at that step, each
 * the whole rows that fit above the wall's paging button, so every event of
 * the day can be read on the wall.
 *
 * The whole layout is planned in ONE measured pass (`planSheet`), however many
 * pages the day needs: the card measures in the face the wall really draws
 * through a `SheetProbe` (WallMonth.tsx lays the rows out in a hidden copy of
 * the card), so opening a day costs two renders, the first draw and the
 * planned one, whatever the day holds. A page measured per render would be one
 * nested React update per page, and a day of 60 events would pass React's
 * nested-update limit before the card could be used.
 *
 * No part of an event's words is ever out of reach. A row too tall for its
 * column alone is drawn on a page across the whole card, with the long rows
 * after it that fit there, where a title has five times a column's width
 * (measured at 1920 by 1080: a 228 character title is 857 px tall in a 621 px
 * card at three columns, 201 px drawn wide). A row too tall even wide is shown
 * a window at a time (`windowStarts`, the wall's last resort in fit-rows.ts),
 * each window a page, overlapping so a line cut at one window's foot is whole
 * at the next one's head. No title is ever cut with an ellipsis: the card is the one place the
 * wall shows an event's whole title, so there is nowhere else to reach it.
 */
import { DAY_CARD_STEPS } from './month.ts';

/**
 * One page of a paged card: rows [from, to). `wide`: its rows are drawn
 * across the whole card, in one column. `shift`: how far its one row is moved
 * up, when the page is a window into a row no page holds whole (0 otherwise).
 */
export type SheetPage = { from: number; to: number; wide: boolean; shift: number };

/**
 * A step of DAY_CARD_STEPS and, once the last step cannot hold every row,
 * its pages (none: one page of every row). Until it is `settled`, the card
 * draws every row at `step`, which is what the plan is measured from.
 */
export type SheetLayout = { step: number; pages: SheetPage[]; settled: boolean };

export const SHEET_START: SheetLayout = { step: 0, pages: [], settled: false };

/**
 * The layout in force for the rows the card has now (ISC-173): the one measured
 * for them, or a fresh start when the calendar changed them, so an open day is
 * fitted again from its whole list and never keeps a fit made for other rows.
 */
export function layoutFor(held: { rows: string; layout: SheetLayout }, rows: string): SheetLayout {
  return held.rows === rows ? held.layout : SHEET_START;
}

/** What page `page` draws, and how many pages there are. Unsettled, or not paged: every row, in one page. */
export function sheetPage(at: SheetLayout, total: number, page: number): SheetPage & { page: number; pages: number } {
  if (!at.settled || at.pages.length === 0) return { from: 0, to: total, wide: false, shift: 0, page: 0, pages: 1 };
  const shown = Math.min(Math.max(0, page), at.pages.length - 1);
  return { ...at.pages[shown]!, page: shown, pages: at.pages.length };
}

/** What the card can measure, in the face the wall draws. Each answer is a real layout, never arithmetic. */
export type SheetProbe = {
  /** Every row drawn at `step`, not paged: they all lie whole inside the card. */
  holdsAll: (step: number) => boolean;
  /** Rows [from, to) drawn as one page of the paged card at the last step, wide or in its columns: they lie whole. */
  holdsPage: (from: number, to: number, wide: boolean) => boolean;
  /** Where each window into row `at`, drawn wide alone on a page of the paged card, starts (fit-rows.ts windowStarts). */
  windows: (at: number) => number[];
};

/**
 * The card's whole layout for `total` rows, always settled. The first step
 * that holds every row; otherwise the last step's pages, each the most whole
 * rows from where the last page ended (at least one). A row its column cannot
 * hold alone starts a page drawn wide, which takes the next rows as long while
 * they fit, and a row too tall even wide is a page per window into it, so
 * every row is on some page and every page lies whole.
 */
export function planSheet(total: number, probe: SheetProbe): SheetLayout {
  const last = DAY_CARD_STEPS.length - 1;
  for (let step = 0; step <= last; step += 1) {
    if (probe.holdsAll(step)) return { step, pages: [], settled: true };
  }
  const pages: SheetPage[] = [];
  let from = 0;
  const narrow = (at: number) => probe.holdsPage(at, at + 1, false);
  while (from < total) {
    if (!narrow(from)) {
      if (!probe.holdsPage(from, from + 1, true)) {
        for (const shift of probe.windows(from)) pages.push({ from, to: from + 1, wide: true, shift });
        from += 1;
        continue;
      }
      // A wide page takes the rows after it that are as long, while they fit; a row its column holds goes back to columns.
      let to = from + 1;
      while (to < total && !narrow(to) && probe.holdsPage(from, to + 1, true)) to += 1;
      pages.push({ from, to, wide: true, shift: 0 });
      from = to;
      continue;
    }
    let to = from + 1;
    while (to < total && probe.holdsPage(from, to + 1, false)) to += 1;
    pages.push({ from, to, wide: false, shift: 0 });
    from = to;
  }
  return { step: last, pages, settled: true };
}
