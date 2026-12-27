/**
 * The family's note board, full screen (run ISA wall-kit F6,
 * ISC-52 to ISC-58, ISC-115, ISC-116; approved mockup beats-4-note): lane E's.
 *
 * The shell's `note` view, opened from the note on the home board
 * (NoteSlip.tsx). A finger writes on the sheet in one of five inks, each named
 * on its pen, at one of three widths, or rubs ink out with the eraser. Close,
 * Send (SendNote.tsx), Undo and Clear sit in the bar and the pens in their own panel, all outside
 * the sheet, so nothing drawn can cover a control (ISC-58).
 *
 * How it writes with no lag (ISC-53): the line under the finger is painted
 * straight onto the canvas from each pointer event, every coalesced point
 * included, with no React render in between (pad.ts); React hears of the line
 * once, when the finger lifts. The pad is an HTML element and the canvas under
 * it only shows (repo CLAUDE.md: touch surfaces are HTML). Everything a
 * handler needs from its event (the sheet's box, the places) is read at event
 * time into locals; no state updater reads an event or a ref (the Owlery ink
 * pad's trap).
 *
 * Each line is handed to the wall's note store the moment the finger lifts
 * (board.ts), which owes it to the house until the house has it; a line still
 * under a finger when the board closes (the idle return, Zone Mode) is
 * finished and handed over the same way (ISC-115). While a finger is down, for
 * HOLD_AFTER_LINE after the last line, while a clear can be undone and while a
 * change is owed, the board holds the wall (hold.ts, ISC-116). It tells the
 * wall's note-in-use (use.ts) as a finger lands and a line is finished: the
 * idle return reads that before it leaves the board, and its renewals touch the
 * hold, which would otherwise lapse four minutes into a long sitting.
 *
 * Its name mark is the kit's painted `mark/note` for the jewel ground, drawn
 * by KitPicture in its 64 px box; with no such picture the box stays empty,
 * never a glyph, and THE NOTE says what the page is.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { WallPanel } from '../contract.ts';
import { useWallHold } from '../hold.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import type { KitLists } from '../kit/kit.ts';
import { wallNoteBoard, type NoteBoard } from './board.ts';
import {
  newNoteId,
  NOTE_ERASER,
  NOTE_INKS,
  NOTE_WIDTHS,
  paintLine,
  paintNote,
  type InkColour,
  type InkSize,
  type NotePen,
  type NoteWidth,
} from './ink.ts';
import { NoteMark } from './marks.tsx';
import { fitCanvas, inkContext, tokenColours } from './NoteSheet.tsx';
import { SendNote } from './SendNote.tsx';
import { createNotePad, type NotePad } from './pad.ts';
import { byKids } from '../../words.ts';
import { clearWords, HOLD_AFTER_LINE, noteHolds, savingWords, undoLeftWords, undoWords } from './words.ts';
import { wallNoteUse, type NoteUse } from './use.ts';
import './wall-note.css';

export const READY: boolean = true;

export type WallNoteProps = {
  panel: WallPanel;
  /** Read /api/panel again now; resolves once the shell holds the answer. */
  reload: () => Promise<void>;
  /** Close: back to the home board. */
  onHome: () => void;
  /** The note store; the wall's own unless a test hands one in. */
  board?: NoteBoard;
  /** The note-in-use the idle return reads; the wall's own unless a test hands one in. */
  use?: NoteUse;
  /** The kit's lists: KIT on the wall, a test's own lists in a test. */
  kit?: KitLists;
};

export function WallNote({ panel, onHome, board: given, use: givenUse, kit }: WallNoteProps) {
  const board = given ?? wallNoteBoard();
  const use = givenUse ?? wallNoteUse();
  const state = useSyncExternalStore(board.subscribe, board.state, board.state);
  const [pen, setPen] = useState<NotePen>('blue');
  const [width, setWidth] = useState<NoteWidth>(2);
  const [fingerDown, setFingerDown] = useState(false);
  const [lastLineAt, setLastLineAt] = useState<number | null>(null);
  const [noRoom, setNoRoom] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  /** The note-in-use's renewal count (use.ts): each new one touches the hold. */
  const [renewal, setRenewal] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** The ids of the lines on the canvas now, in order, so a line just lifted is not painted twice. */
  const painted = useRef<string[]>([]);
  /** The line a finger just lifted, painted already as it was written. */
  const lifted = useRef<string | null>(null);
  const size = useRef<InkSize | null>(null);
  const colour = useRef<InkColour | null>(null);

  // The pad paints each new piece of a line straight onto the canvas.
  const [pad] = useState<NotePad>(() => createNotePad({
    board,
    newId: () => newNoteId(),
    paint: (line, from) => {
      const ctx = inkContext(canvasRef.current);
      if (ctx && size.current && colour.current) paintLine(ctx, line, size.current, colour.current, from);
    },
  }));

  // The house's note as the panel carries it, and a fresh read on opening.
  const panelNote = panel.blocks.owlery?.note;
  useEffect(() => { board.adopt(panelNote); }, [board, panelNote]);
  useEffect(() => { void board.refresh(); }, [board]);

  // ISC-116: the board holds the wall while it is being written on.
  const holding = noteHolds({ fingerDown, lastLineAt, now: Date.now(), offered: state.cleared !== null, owed: state.owed });
  useWallHold(holding, 'the note board is being written on', renewal);
  // A finger landing, a line finished, and every half minute a finger stays down touch the hold (use.ts).
  useEffect(() => use.onRenew(setRenewal), [use]);
  // The board closed (Close, the idle return, Zone Mode): nothing of it is in use any more.
  useEffect(() => () => { use.end(); }, [use]);
  useEffect(() => {
    if (lastLineAt === null) return;
    const timer = window.setTimeout(() => setLastLineAt(null), Math.max(0, lastLineAt + HOLD_AFTER_LINE - Date.now()));
    return () => window.clearTimeout(timer);
  }, [lastLineAt]);

  // The Undo offered after a clear counts down in words.
  useEffect(() => {
    if (!state.cleared) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [state.cleared]);

  /** Paint the whole note, and the line under a finger on top of it. */
  const repaint = () => {
    const canvas = canvasRef.current;
    const ctx = inkContext(canvas);
    if (!canvas || !ctx) return;
    size.current = fitCanvas(canvas);
    colour.current ??= tokenColours(canvas);
    if (!size.current) return;
    paintNote(ctx, state.strokes, size.current, colour.current);
    const under = pad.live();
    if (under) paintLine(ctx, under, size.current, colour.current);
    painted.current = state.strokes.map((stroke) => stroke.id);
  };

  // After every render: repaint only when the note's lines changed, and not for the line just lifted.
  useLayoutEffect(() => {
    const ids = state.strokes.map((stroke) => stroke.id);
    const before = painted.current;
    const same = ids.length === before.length && ids.every((id, index) => before[index] === id);
    const justLifted = lifted.current !== null && ids.at(-1) === lifted.current
      && ids.length === before.length + 1 && before.every((id, index) => ids[index] === id);
    lifted.current = null;
    if (size.current && (same || justLifted)) painted.current = ids;
    else repaint();
  });

  useEffect(() => {
    window.addEventListener('resize', repaint);
    return () => window.removeEventListener('resize', repaint);
  });

  // Closed with a finger still down (the idle return, Zone Mode): the line so far is a finished line (ISC-115).
  useEffect(() => () => { pad.finishAny(); }, [pad]);

  /** A line was finished: the wall stays on the board for HOLD_AFTER_LINE. */
  const finished = (id: string) => {
    lifted.current = id;
    use.lifted();
    setFingerDown(false);
    setLastLineAt(Date.now());
  };

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.currentTarget;
    const writing = pad.pointer();
    // A second finger while the first still writes is not a line; a first finger the browser lost is finished first.
    if (writing !== null && writing !== event.pointerId && target.hasPointerCapture(writing)) return;
    const bounds = target.getBoundingClientRect();
    const at = { clientX: event.clientX, clientY: event.clientY };
    const pointer = event.pointerId;
    const before = pad.pointer();
    const started = pad.down(pointer, bounds, at, pen, width);
    if (before !== null) {
      use.lifted();
      setLastLineAt(Date.now());
    }
    if (started === 'full') {
      setNoRoom(true);
      return;
    }
    event.preventDefault();
    try {
      target.setPointerCapture(pointer);
    } catch {
      // Capture is a convenience: a touch is captured by the browser itself.
    }
    use.down();
    setNoRoom(false);
    setFingerDown(true);
  };

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = event.pointerId;
    if (pad.pointer() !== pointer) return;
    event.preventDefault();
    const native = event.nativeEvent;
    const coalesced = typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [];
    const places = (coalesced.length ? coalesced : [native]).map((one) => ({ clientX: one.clientX, clientY: one.clientY }));
    if (pad.move(pointer, places) === 'full') setNoRoom(true);
  };

  const up = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = event.pointerId;
    const target = event.currentTarget;
    const at = event.type === 'pointercancel' ? undefined : { clientX: event.clientX, clientY: event.clientY };
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
    if (at && pad.move(pointer, [at]) === 'full') setNoRoom(true);
    const line = pad.up(pointer);
    if (line) finished(line.id);
  };

  const lost = (event: ReactPointerEvent<HTMLDivElement>) => {
    const line = pad.up(event.pointerId);
    if (line) finished(line.id);
  };

  const undo = undoWords(state);
  const clear = clearWords(state);
  const saving = savingWords(state);
  const empty = state.strokes.length === 0 && !fingerDown;
  const choose = (next: NotePen) => setPen(next);

  return (
    <div className="wall-note" data-wall-note="">
      <header className="wall-note-bar">
        <button type="button" className="wall-home-btn" data-wall-home="" aria-label="Close the note: back to the board" onClick={onHome}>
          <NoteMark kind="close" />
          <span>CLOSE</span>
        </button>
        <div className="wall-note-name">
          <span className="wall-note-name-mark" aria-hidden="true"><KitPicture place="mark" name="note" on="ground" size={64} kit={kit} /></span>
          <div>
            <h1>THE NOTE</h1>
            <p>IT STAYS UNTIL IT IS CLEARED</p>
          </div>
        </div>
        <SendNote note={state} />
        <button type="button" className="wall-note-act" data-note-undo="" disabled={!undo.can} onClick={() => board.undo()}>
          <NoteMark kind="undo" />
          <span><b>UNDO</b><small>{undo.sub}</small></span>
        </button>
        <button type="button" className="wall-note-act" data-note-clear="" disabled={!clear.can} onClick={() => board.clear()}>
          <NoteMark kind="clear" />
          <span><b>CLEAR</b><small>{clear.sub}</small></span>
        </button>
      </header>

      <div className="wall-note-body">
        <section className="wall-note-paper" aria-label="The note">
          <span className="wall-note-pin wall-note-pin-l" aria-hidden="true" />
          <span className="wall-note-pin wall-note-pin-r" aria-hidden="true" />
          <p className="wall-note-head" aria-hidden="true">THE FAMILY&rsquo;S NOTE</p>
          <div
            className="wall-note-pad"
            data-note-pad=""
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onLostPointerCapture={lost}
          >
            <canvas ref={canvasRef} className="wall-note-ink" aria-hidden="true" />
            {empty && !state.cleared ? (
              <div className="wall-note-clean" aria-hidden="true">
                <p className="wall-note-clean-head">A clean sheet.</p>
                <p>Write with a finger. It stays until someone clears it.</p>
              </div>
            ) : null}
          </div>
          {state.cleared ? (
            <div className="wall-note-cleared" role="status" data-note-cleared="">
              <NoteMark kind="clear" />
              <div className="wall-note-cleared-words">
                <p className="wall-note-cleared-head">The note was cleared.</p>
                <p>{undoLeftWords(state.cleared.until, now)}</p>
                <p>{byKids('After that, a parent can bring it back from a phone today.', 'After that, a Keeper can bring it back from a phone today.')}</p>
              </div>
              <button type="button" className="wall-note-unclear" data-note-unclear="" onClick={() => board.undo()}>
                <NoteMark kind="undo" />
                <span>UNDO</span>
              </button>
              <span className="wall-note-left" aria-hidden="true" key={state.cleared.op} />
            </div>
          ) : null}
        </section>

        <aside className="wall-note-tools" aria-label="Pens" style={{ '--pen-now': `var(${NOTE_INKS.find((ink) => ink.id === pen)?.token ?? '--ink-2'})` } as CSSProperties}>
          <p className="wall-note-tools-label"><span>INK</span><em>pick a pen</em></p>
          <div className="wall-note-inks">
            {NOTE_INKS.map((ink) => (
              <button
                key={ink.id}
                type="button"
                className="wall-note-pen"
                data-note-pen={ink.id}
                aria-pressed={pen === ink.id}
                style={{ '--pen': `var(${ink.token})` } as CSSProperties}
                onClick={() => choose(ink.id)}
              >
                <NoteMark kind="pen" />
                <span className="wall-note-pen-name"><b>{ink.label}</b>{pen === ink.id ? <small>in hand</small> : null}</span>
                {pen === ink.id ? <NoteMark kind="tick" /> : null}
              </button>
            ))}
          </div>
          <p className="wall-note-tools-label"><span>PEN SIZE</span></p>
          <div className="wall-note-widths">
            {NOTE_WIDTHS.map((one) => (
              <button
                key={one.id}
                type="button"
                className="wall-note-width"
                data-note-width={one.id}
                aria-pressed={width === one.id}
                onClick={() => setWidth(one.id)}
              >
                <svg className="wall-note-sample" viewBox="0 0 80 24" aria-hidden="true" focusable="false">
                  <path d="M6 15c10-9 18 3 28-3s18-6 26 0 10 2 14-2" style={{ strokeWidth: [0, 3, 6, 11][one.id] }} />
                </svg>
                <b>{one.label}</b>
                {width === one.id ? <NoteMark kind="tick" /> : null}
              </button>
            ))}
          </div>
          <button type="button" className="wall-note-pen wall-note-eraser" data-note-pen={NOTE_ERASER} aria-pressed={pen === NOTE_ERASER} onClick={() => choose(NOTE_ERASER)}>
            <NoteMark kind="eraser" />
            <span className="wall-note-pen-name"><b>Eraser</b><small>{pen === NOTE_ERASER ? 'in hand · rubs out ink' : 'rubs out ink'}</small></span>
            {pen === NOTE_ERASER ? <NoteMark kind="tick" /> : null}
          </button>
          <div className="wall-note-saving" role="status" data-note-saving={state.saving}>
            <NoteMark kind={saving.saved ? 'saved' : 'owed'} />
            <p><b>{noRoom && state.strokes.length > 0 && state.saving !== 'full' ? 'The note is full' : saving.line}</b><span>{noRoom && state.strokes.length > 0 && state.saving !== 'full' ? 'clear it to write more' : saving.sub}</span></p>
          </div>
        </aside>
      </div>
    </div>
  );
}
