/**
 * The note's line marks (run ISA wall-kit F6): small pictures
 * drawn as hidden SVG in the ink of the control they sit in. The Pi has no
 * emoji font, so none is a glyph, and none says anything alone: the words
 * beside each say what it is.
 */
import type { ReactElement } from 'react';

export type NoteMarkKind = 'close' | 'undo' | 'clear' | 'pen' | 'eraser' | 'tick' | 'saved' | 'owed' | 'plus' | 'arrow' | 'send';

const PATHS: Record<NoteMarkKind, ReactElement> = {
  close: <path d="M13 13l22 22M35 13L13 35" />,
  undo: <><path d="M18 14L9 23l9 9" /><path d="M10 23h18a10 10 0 0 1 0 20h-6" /></>,
  clear: <><path d="M12 6h18l8 8v28H12z" /><path d="M30 6v8h8M17 33c3-6 6 2 9-3s5-1 6 1" /></>,
  pen: <><path className="wall-note-pen-body" d="M10 30l26-14 5 6-26 14z" /><path d="M10 30l-6 7 9-1M28 20l5 6" /></>,
  eraser: <><path className="wall-note-eraser-body" d="M8 30l18-18 12 12-18 18H14z" /><path d="M17 21l12 12M10 44h28" /></>,
  tick: <><circle cx="24" cy="24" r="18" /><path d="M15 24l6 6 12-13" /></>,
  saved: <path d="M10 25l9 9 19-20" />,
  owed: <><circle cx="24" cy="24" r="16" /><path d="M24 14v11l7 5" /></>,
  plus: <path d="M24 10v28M10 24h28" />,
  send: <><path d="M6 23L42 7 32 41 22 28z" /><path d="M42 7L22 28" /></>,
  arrow: <path d="M8 24h30M28 14l10 10-10 10" />,
};

export function NoteMark({ kind }: { kind: NoteMarkKind }) {
  return (
    <svg className={`wall-note-mark wall-note-mark-${kind}`} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      {PATHS[kind]}
    </svg>
  );
}
