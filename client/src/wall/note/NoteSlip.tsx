/**
 * The family's note pinned beside the photo on the home board (run ISA
 * wall-kit F6, ISC-52, ISC-56; approved mockup beats-1-home):
 * lane E's file, in the note place (home/places.ts, WALL_PLACES.note).
 *
 * The note small, in its own ink, and a tap anywhere on the slip opens the
 * note board full screen (WallNote.tsx). With no note it says so in words and
 * invites one ("No note yet", "Leave a note"); it never shows an empty box.
 *
 * It reads the wall's one note store (board.ts), so a line written on the
 * board is here the moment the board closes; until the store has heard the
 * house, the panel's copy is the note. While a change is still owed to the
 * house the slip holds the wall, so a new build never reloads it away.
 *
 * With no note, the note's mark is the kit's painted `mark/note` for a cream
 * card, drawn by KitPicture in its 52 px box; when the kit holds no such
 * picture the box stays empty, never a glyph, and "No note yet" says it.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { OwleryNote } from '../../api.ts';
import { useWallHold } from '../hold.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import type { KitLists } from '../kit/kit.ts';
import { wallNoteBoard, type NoteBoard } from './board.ts';
import { readNote } from './ink.ts';
import { NoteSheet } from './NoteSheet.tsx';
import { NoteMark } from './marks.tsx';
import './wall-note.css';

export const READY: boolean = true;

export type NoteSlipProps = {
  note: OwleryNote | null | undefined;
  onOpen: () => void;
  /** The note store; the wall's own unless a test hands one in. */
  board?: NoteBoard;
  /** The kit's lists: KIT on the wall, a test's own lists in a test. */
  kit?: KitLists;
};

export function NoteSlip({ note, onOpen, board: given, kit }: NoteSlipProps) {
  const board = given ?? wallNoteBoard();
  const state = useSyncExternalStore(board.subscribe, board.state, board.state);
  useEffect(() => { board.adopt(note); }, [board, note]);
  useWallHold(state.owed > 0, 'the note has changes not yet saved');
  const strokes = state.known ? state.strokes : readNote(note)?.strokes ?? [];
  const has = strokes.length > 0;
  return (
    <button
      type="button"
      className="wall-note-slip"
      data-note-open=""
      data-note={has ? 'written' : 'none'}
      aria-label={has ? 'The note: tap to read it full screen' : 'No note yet: tap to leave one'}
      onClick={onOpen}
    >
      <span className="wall-note-slip-pin" aria-hidden="true" />
      <span className="wall-note-slip-label">THE NOTE</span>
      {has ? (
        <span className="wall-note-slip-sheet"><NoteSheet strokes={strokes} className="wall-note-slip-ink" /></span>
      ) : (
        <span className="wall-note-slip-none">
          <span className="wall-note-slip-mark" aria-hidden="true"><KitPicture place="mark" name="note" on="card" size={52} kit={kit} /></span>
          <b>No note yet</b>
        </span>
      )}
      <span className="wall-note-slip-foot">
        <NoteMark kind={has ? 'arrow' : 'plus'} />
        {has ? 'Tap to read' : 'Leave a note'}
      </span>
    </button>
  );
}
