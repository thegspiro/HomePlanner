/**
 * The family's note, its ink (run ISA wall-kit F6, ISC-53):
 * what a line is, the pens, the note's stated size, and how a line is painted.
 * No React and no DOM, so the rules are proven with plain values.
 *
 * A line is the Owlery's ink (D7, screens/owlery-ink.ts): points from 0 to
 * 1000 across and down the sheet, with its pen beside it: `c`, an ink by name
 * or the eraser, and `w`, the width (1 fine, 2 medium, 3 bold). The server
 * checks the same shape (server/modules/owlery/note.ts) and holds the same
 * limits; test/wall-note.test.ts holds the two to each other.
 */
import type { InkStroke, OwleryNote } from '../../api.ts';

/** The inks, each told apart by its name as well as its colour (ISC-53). `token` is its colour in design/tokens.css. */
export const NOTE_INKS = [
  { id: 'black', label: 'Black', token: '--kit-note-black' },
  { id: 'blue', label: 'Blue', token: '--kit-note-blue' },
  { id: 'red', label: 'Red', token: '--kit-note-red' },
  { id: 'green', label: 'Green', token: '--kit-note-green' },
  { id: 'gold', label: 'Gold', token: '--kit-note-gold' },
] as const;
export type NoteInkId = (typeof NOTE_INKS)[number]['id'];
/** A pen: one of the inks, or the eraser, which rubs out the ink drawn before it. */
export type NotePen = NoteInkId | 'erase';
export const NOTE_ERASER = 'erase';

export const NOTE_WIDTHS = [
  { id: 1, label: 'Fine' },
  { id: 2, label: 'Medium' },
  { id: 3, label: 'Bold' },
] as const;
export type NoteWidth = (typeof NOTE_WIDTHS)[number]['id'];

/** The writing sheet on the full-screen board, in CSS px. A smaller sheet (the home board's slip) draws in proportion. */
export const NOTE_SHEET = { width: 1296, height: 792 } as const;
/** A pen's line on the full sheet, in CSS px, by width. */
export const PEN_PX: Readonly<Record<NoteWidth, number>> = { 1: 5, 2: 10, 3: 20 };
/** The eraser's swath on the full sheet, in CSS px, by width. */
export const ERASER_PX: Readonly<Record<NoteWidth, number>> = { 1: 28, 2: 56, 3: 104 };

/** The note's stated size, the server's own (server/modules/owlery/note.ts). */
export const MAX_NOTE_STROKES = 400;
export const MAX_STROKE_POINTS = 2_000;
export const MAX_NOTE_BYTES = 160 * 1024;

/** One line of the note as the wall holds it. */
export type NoteStroke = InkStroke & { id: string; c: NotePen; w: NoteWidth };
/** The note as the house last said it, with its revision (a newer answer has a higher one). */
export type NoteState = { strokes: NoteStroke[]; rev: number; updated_at: string | null };

const PENS: readonly string[] = [...NOTE_INKS.map((ink) => ink.id), NOTE_ERASER];
const isPoint = (point: unknown): point is [number, number] =>
  Array.isArray(point) && point.length === 2 && point.every((n) => Number.isInteger(n) && n >= 0 && n <= 1000);

/** One line as the server sent it, checked; null when it is not one. */
export function readStroke(raw: unknown): NoteStroke | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, p, c, w } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !id) return null;
  if (!Array.isArray(p) || p.length === 0 || !p.every(isPoint)) return null;
  if (typeof c !== 'string' || !PENS.includes(c)) return null;
  if (w !== 1 && w !== 2 && w !== 3) return null;
  return { id, p: p.map(([x, y]) => [x, y] as [number, number]), c: c as NotePen, w };
}

/**
 * The note in the panel's Owlery block, or a note route's answer. Its lines
 * carry their id and pen, and the note its revision, beside the Owlery ink
 * type's fields; a line that is not a line is left out.
 */
export function readNote(raw: OwleryNote | null | undefined): NoteState | null {
  if (!raw || typeof raw !== 'object' || !raw.ink || !Array.isArray(raw.ink.strokes)) return null;
  const rev = (raw as { rev?: unknown }).rev;
  return {
    strokes: raw.ink.strokes.map(readStroke).filter((stroke): stroke is NoteStroke => stroke !== null),
    rev: typeof rev === 'number' && Number.isInteger(rev) ? rev : 0,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
  };
}

/** A line's stored size in bytes, as the server measures it (its pen and points, ASCII). */
export function strokeBytes(stroke: Pick<NoteStroke, 'p' | 'c' | 'w'>): number {
  return JSON.stringify({ p: stroke.p, c: stroke.c, w: stroke.w }).length;
}

export function noteBytes(strokes: readonly NoteStroke[]): number {
  let total = 0;
  for (const stroke of strokes) total += strokeBytes(stroke);
  return total;
}

/** Whether one more line can start on the note: a line count left, and room for a dot. */
export function noteHasRoom(strokes: readonly NoteStroke[]): boolean {
  return strokes.length < MAX_NOTE_STROKES && noteBytes(strokes) + strokeBytes({ p: [[1000, 1000]], c: 'black', w: 1 }) <= MAX_NOTE_BYTES;
}

/** A new line's id: the wall's own, so a save sent twice is one line. Random, from the page's crypto (no secure context needed). */
export function newNoteId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(12));
  return `n${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * A line growing under a finger: its points so far and their bytes. A point
 * the line already ends on adds nothing; the line stops growing at its
 * point limit or when the note would pass its size, and says so.
 */
export type LiveLine = { pen: NotePen; width: NoteWidth; p: [number, number][]; full: boolean };

export function startLine(pen: NotePen, width: NoteWidth, point: [number, number]): LiveLine {
  return { pen, width, p: [point], full: false };
}

/** Add a point; true when it was added (and so should be painted). `room` is the bytes the note has left for this line. */
export function growLine(line: LiveLine, point: [number, number], room: number): boolean {
  if (line.full) return false;
  const last = line.p[line.p.length - 1];
  if (last && last[0] === point[0] && last[1] === point[1]) return false;
  // A point costs at most 12 bytes ("[1000,1000],").
  if (line.p.length >= MAX_STROKE_POINTS || strokeBytes({ p: line.p, c: line.pen, w: line.width }) + 12 > room) {
    line.full = true;
    return false;
  }
  line.p.push(point);
  return true;
}

// ── painting ──────────────────────────────────────────────────────────────────

/** The parts of a canvas's 2D context the note uses, so a test can hand in a recorder. */
export type InkContext = {
  globalCompositeOperation: string;
  strokeStyle: string;
  fillStyle: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, start: number, end: number): void;
  stroke(): void;
  fill(): void;
  clearRect(x: number, y: number, width: number, height: number): void;
};
/** A sheet's size in the canvas's own units. */
export type InkSize = { width: number; height: number };
/** The colour of an ink, read from its token by the caller (the page reads design/tokens.css through getComputedStyle). */
export type InkColour = (ink: NoteInkId) => string;

/** A line's width on a sheet of this size: the full sheet's pixels, in proportion. */
export function lineWidthOn(size: InkSize, pen: NotePen, width: NoteWidth): number {
  const px = pen === NOTE_ERASER ? ERASER_PX[width] : PEN_PX[width];
  return (px * size.width) / NOTE_SHEET.width;
}

const at = (size: InkSize, [x, y]: readonly [number, number]): [number, number] => [(x / 1000) * size.width, (y / 1000) * size.height];

/**
 * Paint one line, or its newest part: the points from `from` on, joined to
 * the point before. A pen paints over; the eraser takes ink away beneath it.
 * A single point is a dot.
 */
export function paintLine(
  ctx: InkContext,
  line: { p: readonly [number, number][]; c: NotePen; w: NoteWidth },
  size: InkSize,
  colour: InkColour,
  from = 0,
): void {
  if (line.p.length === 0 || from >= line.p.length) return;
  const width = lineWidthOn(size, line.c, line.w);
  ctx.save();
  if (line.c === NOTE_ERASER) {
    // Only the eraser's own opacity counts here: any solid ink takes the same ink away.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = colour('black');
    ctx.fillStyle = colour('black');
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = colour(line.c);
    ctx.fillStyle = colour(line.c);
  }
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (line.p.length === 1) {
    const [x, y] = at(size, line.p[0]!);
    ctx.beginPath();
    ctx.arc(x, y, width / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const start = Math.max(0, from - 1);
    ctx.beginPath();
    const [x0, y0] = at(size, line.p[start]!);
    ctx.moveTo(x0, y0);
    for (let i = start + 1; i < line.p.length; i++) {
      const [x, y] = at(size, line.p[i]!);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** Paint the whole note on a clean sheet, in the order it was written, so an eraser takes only what came before it. */
export function paintNote(ctx: InkContext, strokes: readonly NoteStroke[], size: InkSize, colour: InkColour): void {
  ctx.clearRect(0, 0, size.width, size.height);
  for (const stroke of strokes) paintLine(ctx, stroke, size, colour);
}
