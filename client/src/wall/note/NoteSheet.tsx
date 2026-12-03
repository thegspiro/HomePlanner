/**
 * The family's note painted on a sheet (run ISA wall-kit
 * F6): a canvas that only shows, never a control. The board paints its live
 * line on top of it itself (WallNote.tsx); the slip on the home board shows
 * the whole note small (NoteSlip.tsx).
 *
 * The canvas is drawn in the screen's own pixels, the stage's scale included,
 * and the inks are read from their tokens (design/tokens.css), never written
 * here, so a look that changed them would change the note with it.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { NOTE_INKS, paintNote, type InkColour, type InkContext, type InkSize, type NoteInkId, type NoteStroke } from './ink.ts';

/** Each ink's colour from its token, read off the element the note is painted in. */
export function tokenColours(el: Element): InkColour {
  const style = getComputedStyle(el);
  const colours = new Map<NoteInkId, string>(NOTE_INKS.map((ink) => [ink.id, style.getPropertyValue(ink.token).trim()]));
  return (ink) => colours.get(ink) ?? style.getPropertyValue('--ink').trim();
}

/** Size the canvas to the screen pixels it covers; returns that size, or null while it covers none. */
export function fitCanvas(canvas: HTMLCanvasElement): InkSize | null {
  const box = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(box.width * ratio);
  const height = Math.round(box.height * ratio);
  if (width <= 0 || height <= 0) return null;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  return { width, height };
}

/** The canvas's context as the note's painter uses it, or null where there is none. */
export function inkContext(canvas: HTMLCanvasElement | null): InkContext | null {
  return (canvas?.getContext('2d') as InkContext | null | undefined) ?? null;
}

/** Repaint on every change of the note and of the stage's size. */
function usePainted(ref: RefObject<HTMLCanvasElement | null>, strokes: readonly NoteStroke[]): void {
  useLayoutEffect(() => {
    const paint = () => {
      const canvas = ref.current;
      const ctx = inkContext(canvas);
      const size = canvas ? fitCanvas(canvas) : null;
      if (canvas && ctx && size) paintNote(ctx, strokes, size, tokenColours(canvas));
    };
    paint();
    window.addEventListener('resize', paint);
    return () => window.removeEventListener('resize', paint);
  }, [ref, strokes]);
}

export function NoteSheet({ strokes, className }: { strokes: readonly NoteStroke[]; className?: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  usePainted(ref, strokes);
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
