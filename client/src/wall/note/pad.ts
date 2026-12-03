/**
 * The note board's pad: a finger's line from landing to lifting (run ISA
 * wall-kit F6: ISC-53, ISC-115). No React and no DOM: the
 * board's handlers read the sheet's box and the pointer's places at event
 * time and hand the numbers in, so nothing here ever sees an event, and no
 * state updater anywhere reads one (repo CLAUDE.md, the Owlery ink pad's trap).
 *
 * - A line starts where the finger lands, in the Owlery's points
 *   (normalizeInkPoint, screens/owlery-ink.ts), against the box the sheet had
 *   at that moment, and grows by every point the browser reports, the
 *   coalesced ones included, each painted the moment it is added.
 * - A line that cannot start (the note is full) or cannot grow (its point
 *   limit, the note's size) says so; nothing is ever half-saved.
 * - The moment the finger lifts, or the browser loses it, or the board closes
 *   under it, the line as it stands is finished and handed to the note store,
 *   which owes it to the house until the house has it.
 */
import { normalizeInkPoint, type InkBounds, type PointerPosition } from '../../screens/owlery-ink.ts';
import type { NoteBoard } from './board.ts';
import {
  growLine,
  MAX_NOTE_BYTES,
  noteBytes,
  noteHasRoom,
  startLine,
  type LiveLine,
  type NotePen,
  type NoteStroke,
  type NoteWidth,
} from './ink.ts';

/** A line under a finger: which finger, the sheet's box when it landed, and the bytes the note had left. */
type Live = { pointer: number; id: string; line: LiveLine; bounds: InkBounds; room: number };

export type NotePad = {
  /** A finger lands: 'started', or 'full' when the note has no room for another line. A line already under a finger is finished first. */
  down: (pointer: number, bounds: InkBounds, at: PointerPosition, pen: NotePen, width: NoteWidth) => 'started' | 'full';
  /** The finger moves through these places: 'grew', 'still' (nothing new), or 'full' (the line can grow no more). */
  move: (pointer: number, at: readonly PointerPosition[]) => 'grew' | 'still' | 'full';
  /** The finger lifts (or the browser lost it): the finished line, handed to the store, or null when it was not this finger's. */
  up: (pointer: number, at?: PointerPosition) => NoteStroke | null;
  /** The board closes: whatever is under a finger is finished as it stands. */
  finishAny: () => NoteStroke | null;
  /** The line under a finger now, if any. */
  live: () => NoteStroke | null;
  /** The finger writing now, if any. */
  pointer: () => number | null;
};

export type NotePadDeps = {
  board: Pick<NoteBoard, 'state' | 'draw'>;
  newId: () => string;
  /** Paint a line's points from `from` on, joined to the one before (ink.ts, paintLine). */
  paint: (line: NoteStroke, from: number) => void;
};

const asStroke = (live: Live): NoteStroke => ({ id: live.id, p: live.line.p, c: live.line.pen, w: live.line.width });

export function createNotePad(deps: NotePadDeps): NotePad {
  let live: Live | null = null;

  const finish = (): NoteStroke | null => {
    const under = live;
    if (!under) return null;
    live = null;
    const stroke = asStroke(under);
    deps.board.draw(stroke);
    return stroke;
  };

  return {
    down(pointer, bounds, at, pen, width) {
      finish();
      const strokes = deps.board.state().strokes;
      if (!noteHasRoom(strokes)) return 'full';
      const point = normalizeInkPoint(bounds, at);
      live = { pointer, id: deps.newId(), line: startLine(pen, width, point), bounds, room: MAX_NOTE_BYTES - noteBytes(strokes) };
      deps.paint(asStroke(live), 0);
      return 'started';
    },
    move(pointer, at) {
      const under = live;
      if (!under || under.pointer !== pointer) return 'still';
      const from = under.line.p.length;
      for (const place of at) growLine(under.line, normalizeInkPoint(under.bounds, place), under.room);
      if (under.line.p.length > from) deps.paint(asStroke(under), from);
      if (under.line.full) return 'full';
      return under.line.p.length > from ? 'grew' : 'still';
    },
    up(pointer, at) {
      if (!live || live.pointer !== pointer) return null;
      if (at) {
        const from = live.line.p.length;
        if (growLine(live.line, normalizeInkPoint(live.bounds, at), live.room)) {
          deps.paint(asStroke(live), from);
        }
      }
      return finish();
    },
    finishAny: finish,
    live: () => (live ? asStroke(live) : null),
    pointer: () => live?.pointer ?? null,
  };
}
