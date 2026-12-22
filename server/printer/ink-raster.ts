/**
 * The wall's handwriting as printer dots (pure; no I/O).
 *
 * The note's lines are drawn the way the wall paints them (client/src/wall/note/ink.ts:
 * round pens on a 1296 by 792 sheet, the eraser taking only what came before it), but
 * in one ink, cropped to what is written and scaled to the paper. A small note is
 * enlarged at most to MAX_SCALE, so two words do not fill a hand's length of paper.
 */
import { NOTE_ERASER, type NoteStroke } from '../modules/owlery/note.ts';

/** One bit a dot, rows top to bottom, the leftmost dot in each byte's high bit: the printer's own order. */
export type InkImage = { width: number; height: number; rows: Uint8Array };

const SHEET = { width: 1296, height: 792 } as const;
const PEN: Record<number, number> = { 1: 5, 2: 10, 3: 20 };
const ERASER: Record<number, number> = { 1: 28, 2: 56, 3: 104 };
/** Dots per sheet pixel, at most. */
const MAX_SCALE = 0.6;
/** The thinnest printed line, in dots: thinner breaks up on thermal paper. */
const MIN_LINE = 2.4;
/** The sheet's scale while looking for where the ink is. */
const LOOK = 0.5;

type Line = Pick<NoteStroke, 'p' | 'c' | 'w'>;
type Place = { scale: number; left: number; top: number; width: number; height: number };

/** Every line drawn in order, one byte a dot, no pen thinner than `thinnest` dots. */
function draw(lines: readonly Line[], place: Place, thinnest: number): Uint8Array {
  const { scale, left, top, width, height } = place;
  const dots = new Uint8Array(width * height);
  const segment = (ax: number, ay: number, bx: number, by: number, r: number, ink: 0 | 1) => {
    const dx = bx - ax;
    const dy = by - ay;
    const long = dx * dx + dy * dy;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + r));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + r));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax;
        const py = y + 0.5 - ay;
        const t = long === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / long));
        const ex = px - t * dx;
        const ey = py - t * dy;
        if (ex * ex + ey * ey <= r * r) dots[y * width + x] = ink;
      }
    }
  };
  for (const line of lines) {
    const rubs = line.c === NOTE_ERASER;
    const px = (rubs ? ERASER : PEN)[line.w]! * scale;
    const r = (rubs ? px : Math.max(thinnest, px)) / 2;
    const at = line.p.map(([x, y]) => [(x / 1000) * SHEET.width * scale - left, (y / 1000) * SHEET.height * scale - top] as const);
    at.forEach(([x, y], i) => {
      const [fromX, fromY] = at[Math.max(0, i - 1)]!;
      if (i > 0 || at.length === 1) segment(fromX, fromY, x, y, r, rubs ? 0 : 1);
    });
  }
  return dots;
}

/** The note as dots at most `width` across, or null when nothing written on it would print. */
export function inkImage(lines: readonly Line[], width: number): InkImage | null {
  const look = { scale: LOOK, left: 0, top: 0, width: Math.ceil(SHEET.width * LOOK), height: Math.ceil(SHEET.height * LOOK) };
  const found = draw(lines, look, 0);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
  for (let y = 0; y < look.height; y++) {
    for (let x = 0; x < look.width; x++) {
      if (!found[y * look.width + x]) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return null;
  // A dot's margin on each side, for what the look rounded away and a fine line's extra printed width.
  const box = { left: (x0 - 1) / LOOK, top: (y0 - 1) / LOOK, right: (x1 + 2) / LOOK, bottom: (y1 + 2) / LOOK };
  const scale = Math.min(MAX_SCALE, width / (box.right - box.left));
  const place = {
    scale, left: box.left * scale, top: box.top * scale,
    width: Math.min(width, Math.ceil((box.right - box.left) * scale)), height: Math.ceil((box.bottom - box.top) * scale),
  };
  const dots = draw(lines, place, MIN_LINE);
  // A sliver the eraser left can fall between the paper's dots.
  if (!dots.includes(1)) return null;
  const across = Math.ceil(place.width / 8);
  const rows = new Uint8Array(across * place.height);
  dots.forEach((dot, i) => {
    if (!dot) return;
    const x = i % place.width;
    const at = Math.floor(i / place.width) * across + (x >> 3);
    rows[at] = rows[at]! | (0x80 >> (x & 7));
  });
  return { width: place.width, height: place.height, rows };
}
