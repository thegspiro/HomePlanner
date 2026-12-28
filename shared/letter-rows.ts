/**
 * The ruled lines of an Owlery letter's paper. Placed words are drawn on the line their stored place falls on
 * (client/src/owlery-canvas.css), so whatever depends on which line that is asks here: the reading order on screen
 * and on the printed slip, the arrow keys, and where a new box goes.
 */
/** The height of the paper words are placed on, inside its border: `.ow-parch` is 240px with 1px edges. */
const PAPER = 238;
const LINE = 28;

/** The line, from 0, that a place `y` thousandths down the page is drawn on. The half pixel is the CSS's own. */
export function letterRow(y: number): number {
  return Math.floor(((y / 1000) * PAPER + 0.5) / LINE);
}

/** The place at the start of a line. */
export function rowTop(row: number): number {
  return Math.ceil(((Math.max(0, row) * LINE) / PAPER) * 1000);
}

type Placed = { id: string; x: number; y: number };

/** Reading order: line by line, left to right along each. */
export function byRow(a: Placed, b: Placed): number {
  return letterRow(a.y) - letterRow(b.y) || a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
