import './notice.css';

/**
 * The page notice (smooth pass): the words Tasks, Groceries, the Margins and Prayer show when a tick does
 * not save, or when the page's own read or action fails. notice.css floats it above the phone bar (the window's foot at
 * desk), so it is in view wherever the page is scrolled. This file keeps it off the row that was just tapped: when that
 * row sits where the notice would land, the notice goes to the top edge instead (`data-edge="top"`).
 *
 * A host renders `<p ref={(el) => placeNotice(el)} className="… page-notice">{words}</p>` while it has words.
 */

/** How tall a row may be when the pressed control sits in no list item or card: two tick rows (a tick row is 84 px,
 *  tick.ts). Climbing from the control, the row is the largest box around it no taller than this, so a list that holds
 *  many rows is never "the row". */
export const ROW_REACH_PX = 168;

/** The house's rows: a list item (a task, a grocery item) or an article (a Margins note, a prayer card). One taller
 *  than half the window is a whole list, not a row. */
const ROW_ELEMENTS = 'li, article';

/** The last element a finger, a pointer or a key pressed, anywhere on the page. */
let pressed: Element | null = null;
let listening = false;

function note(event: Event): void {
  if (event.target instanceof Element) pressed = event.target;
}

function noteKey(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ' ') note(event);
}

/** Starts watching presses, once per page, when this module loads (before any tap). Capture phase, so a handler that
 *  stops propagation cannot hide a press. Without a document (a server render, a test) it does nothing. */
function listen(): void {
  if (listening || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  listening = true;
  document.addEventListener('pointerdown', note, { capture: true, passive: true });
  document.addEventListener('keydown', noteKey, { capture: true, passive: true });
}

type Box = { readonly top: number; readonly bottom: number; readonly left: number; readonly right: number };

/** The box of the row last pressed, as it sits now; null when nothing was pressed or it has left the page. */
export function tappedRow(from: Element | null = pressed): Box | null {
  if (!from || !from.isConnected) return null;
  const item = from.closest(ROW_ELEMENTS);
  if (item && item.getBoundingClientRect().height <= window.innerHeight / 2) return item.getBoundingClientRect();
  let row: Element = from;
  for (let up = row.parentElement; up && up !== document.body; up = up.parentElement) {
    if (up.getBoundingClientRect().height > ROW_REACH_PX) break;
    row = up;
  }
  return row.getBoundingClientRect();
}

/** How many square px two boxes share (0 when they only touch). */
export function sharedArea(a: Box, b: Box): number {
  const tall = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  return tall > 0 && wide > 0 ? tall * wide : 0;
}

/** The room kept above and below the row just tapped: --sp-3, the same 12 px the card keeps from the phone bar, so it
 *  never sits flush against the row. */
export const ROW_CLEARANCE_PX = 12;

/** Puts the notice at its foot place unless that covers `row` or comes within ROW_CLEARANCE_PX of it; then at the top
 *  edge, unless that is worse. */
export function placeClearOf(notice: HTMLElement, tapped: Box | null): void {
  delete notice.dataset.edge;
  if (!tapped) return;
  // Named one by one: a DOMRect's sides are getters on its prototype, so spreading one copies nothing.
  const row = { top: tapped.top - ROW_CLEARANCE_PX, bottom: tapped.bottom + ROW_CLEARANCE_PX, left: tapped.left, right: tapped.right };
  const atFoot = sharedArea(notice.getBoundingClientRect(), row);
  if (atFoot === 0) return;
  notice.dataset.edge = 'top';
  if (sharedArea(notice.getBoundingClientRect(), row) >= atFoot) delete notice.dataset.edge;
}

/** The ref callback for a page notice. Hosts pass it fresh on every render (`ref={(el) => placeNotice(el)}`), so React
 *  calls it at every commit, before the paint: a second failure with the same words, after a tap on another row, is
 *  placed against that row too. A ref, not a hook, so it asks nothing of a host's hooks. */
export function placeNotice(notice: HTMLElement | null): void {
  if (notice) placeClearOf(notice, tappedRow());
}

listen();
