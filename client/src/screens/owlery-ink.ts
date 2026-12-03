/**
 * The Owlery's ink pad, its pure rules (D7): where a finger is on a sheet, in
 * whole numbers from 0 to 1000 across and down, and how a stroke grows point
 * by point. A letter's drawing (Owlery.tsx) and the family's note on the
 * kitchen wall (wall/note/) are both written with these, so a point means the
 * same on either sheet and the server reads both through one check
 * (server/modules/owlery/ink.ts).
 *
 * No React and no DOM: a caller reads the sheet's box and the pointer's place
 * at event time and hands the numbers in, never an event (repo CLAUDE.md, the
 * ink pad's trap: React releases its event before a state updater runs).
 */
import type { InkStroke } from '../api.ts';

/** A letter's drawing holds at most this much ink. */
export const MAX_INK_BYTES = 100 * 1024;

export type InkBounds = { left: number; top: number; width: number; height: number };
export type PointerPosition = { clientX: number; clientY: number };

/** Where the pointer is on the sheet, from 0 to 1000 across and down, clamped to the sheet. */
export function normalizeInkPoint(
  bounds: InkBounds,
  pointer: PointerPosition,
): [number, number] {
  const x = bounds.width > 0 ? ((pointer.clientX - bounds.left) / bounds.width) * 1000 : 0;
  const y = bounds.height > 0 ? ((pointer.clientY - bounds.top) / bounds.height) * 1000 : 0;
  return [
    Math.max(0, Math.min(1000, Math.round(x))),
    Math.max(0, Math.min(1000, Math.round(y))),
  ];
}

/** A point the stroke already ends on adds nothing: a finger at rest is not a longer line. */
export function sameInkPoint(a: readonly [number, number] | undefined, b: readonly [number, number]): boolean {
  return a?.[0] === b[0] && a?.[1] === b[1];
}

function inkFits(strokes: readonly InkStroke[]): boolean {
  return (
    new TextEncoder().encode(JSON.stringify({ strokes })).byteLength <= MAX_INK_BYTES
  );
}

export function beginInkStroke(
  strokes: readonly InkStroke[],
  point: [number, number],
): InkStroke[] {
  const next = [...strokes, { p: [point] }];
  return inkFits(next) ? next : (strokes as InkStroke[]);
}

export function addInkPoint(
  strokes: readonly InkStroke[],
  point: [number, number],
): InkStroke[] {
  const last = strokes.at(-1);
  if (!last) return strokes as InkStroke[];
  if (sameInkPoint(last.p.at(-1), point)) {
    return strokes as InkStroke[];
  }
  const next = [
    ...strokes.slice(0, -1),
    { p: [...last.p, point] },
  ];
  return inkFits(next) ? next : (strokes as InkStroke[]);
}

export type InkGesture = { strokes: InkStroke[]; accepted: boolean };

export function beginInkGesture(
  strokes: readonly InkStroke[],
  point: [number, number],
): InkGesture {
  const next = beginInkStroke(strokes, point);
  return { strokes: next, accepted: next !== strokes };
}

export function moveInkGesture(
  gesture: InkGesture,
  point: [number, number],
): InkGesture {
  if (!gesture.accepted) return gesture;
  if (sameInkPoint(gesture.strokes.at(-1)?.p.at(-1), point)) return gesture;
  const next = addInkPoint(gesture.strokes, point);
  return next === gesture.strokes
    ? { strokes: gesture.strokes, accepted: false }
    : { strokes: next, accepted: true };
}
